import { createHash, randomBytes } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, readFileSync, readSync, openSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import {
  DEFAULT_SECONDS, DEFAULT_THEME, isPhotoId, MANIFEST_FILENAME, MAX_MANIFEST_BYTES, MAX_NOW_BYTES, MAX_PHOTOS, NOW_FILENAME,
  PHOTOS_SUBDIR, parseManifest, parseNowStatus, serializeManifest, MAX_PHOTO_BYTES, SHARED_DIR_MODE, SHARED_FILE_MODE
} from '../published-manifest.mjs'
import { createAlbumTables } from './albums.mjs'
import { ControlError } from './devices.mjs'
import { can } from './public/rights.js'
import {
  atomicPhotoFile, directory, discardFile, preparedJpeg, readPhotoFile, syncDirectory
} from './photo-files.mjs'

import { uploadRecords } from './upload-records.mjs'

const retention = 90 * 24 * 60 * 60 * 1_000
const warmUpBatch = 10
const nextTurn = signal => yieldTurn(undefined, { signal })

function waitStep(step, signal) {
  if (signal?.aborted) return Promise.resolve()
  const pending = Promise.resolve(step(signal))
  if (!signal) return pending
  return new Promise((resolve, reject) => {
    const stop = () => {
      pending.catch(() => {})
      resolve()
    }
    signal.addEventListener('abort', stop, { once: true })
    pending.then(
      () => { signal.removeEventListener('abort', stop); resolve() },
      error => {
        signal.removeEventListener('abort', stop)
        if (signal.aborted) resolve()
        else reject(error)
      }
    )
  })
}
const date = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Pacific/Guam', year: 'numeric', month: '2-digit', day: '2-digit'
})
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fullName = id => id + '.jpg'
const thumbName = id => id + '.thumb.jpg'
const canSee = (identity, state) => state === 'shown' || can(identity, 'photos')
const missing = () => new ControlError(404, 'not-found')

// Every shown photo plays. Only a library too big for one published set takes turns by day.
export function tvSet(shown, guamDate, limit = MAX_PHOTOS) {
  if (shown.length <= limit) return shown.map(photo => photo.id)
  const newest = shown.slice(0, 50).map(photo => photo.id)
  const daily = shown.slice(50).map(({ id }) => [digest(guamDate + id), id])
  daily.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return [...newest, ...daily.slice(0, limit - newest.length).map(([, id]) => id)]
}

export function photoStore(db, { state, publishedDir, sharedGid, statusDir, statusUid }, now, checkpoint, { readSettings, maxPhotos } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('shown', 'hidden', 'waiting', 'skipped')),
      source TEXT NOT NULL, source_hash TEXT NOT NULL, added INTEGER NOT NULL,
      version INTEGER NOT NULL, changed_by TEXT, changed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photo_order ON photos(state, added DESC, id DESC);
    CREATE TABLE IF NOT EXISTS digests (
      hash TEXT PRIMARY KEY, photo TEXT REFERENCES photos(id),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
      CHECK ((deleted = 1) = (photo IS NULL))
    );
    CREATE INDEX IF NOT EXISTS digest_photo ON digests(photo);
    CREATE INDEX IF NOT EXISTS event_age ON events(created);
  `)
  createAlbumTables(db)
  const select = db.prepare('SELECT id, state, version FROM photos WHERE id = ?')
  const shown = db.prepare("SELECT id, state, version, added FROM photos WHERE state = 'shown' ORDER BY added DESC, id DESC")
  const tvPhotos = db.prepare('SELECT id, added FROM tv_photos ORDER BY added DESC, id DESC')
  const inTv = db.prepare('SELECT 1 FROM tv_photos WHERE id = ?')
  const hidden = db.prepare("SELECT id, state, version, added FROM photos WHERE state = 'hidden' ORDER BY added DESC, id DESC")
  const warmable = db.prepare("SELECT id FROM photos WHERE state IN ('shown', 'hidden') ORDER BY added DESC, id DESC")
  const review = db.prepare("SELECT id, state, version, added FROM photos WHERE state = ? ORDER BY added, id")
  const known = db.prepare('SELECT photo FROM digests WHERE hash = ?')
  const add = db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
  const remember = db.prepare(`
    INSERT INTO digests(hash, photo, deleted) VALUES (?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET photo = excluded.photo, deleted = excluded.deleted
    WHERE ? AND digests.deleted = 1
  `)
  const update = db.prepare('UPDATE photos SET state = ?, version = version + 1, changed_by = ?, changed_at = ? WHERE id = ?')
  const tombstone = db.prepare('UPDATE digests SET deleted = 1, photo = NULL WHERE photo = ?')
  const remove = db.prepare('DELETE FROM photos WHERE id = ?')
  const event = db.prepare('INSERT INTO events(actor, action, photo, created) VALUES (?, ?, ?, ?)')
  const prune = db.prepare('DELETE FROM events WHERE created <= ?')

  const uid = process.geteuid()
  const privateFile = { uid, permissions: 0o600 }
  const shared = { uid, gid: sharedGid, permissions: SHARED_FILE_MODE }
  const assets = join(realpathSync(state), 'photos')
  directory(assets, 0o700, uid, undefined, true)
  const output = publishedDir && join(publishedDir, PHOTOS_SUBDIR)
  if (publishedDir) {
    if (!Number.isInteger(sharedGid) || sharedGid < 0 || sharedGid >= 0xffffffff) throw Error('invalid-photo-group')
    directory(publishedDir, SHARED_DIR_MODE, uid, sharedGid)
    directory(output, SHARED_DIR_MODE, uid, sharedGid, true)
  } else if (statusDir || sharedGid !== undefined) throw Error('invalid-published-directory')

  function discardPrepared(id) {
    discardFile(join(assets, fullName(id)))
    discardFile(join(assets, thumbName(id)))
  }

  function savePrepared(jpeg, thumb) {
    const id = randomBytes(16).toString('hex')
    try {
      atomicPhotoFile(assets, fullName(id), jpeg, privateFile)
      atomicPhotoFile(assets, thumbName(id), thumb, privateFile)
      return id
    } catch (error) {
      discardPrepared(id)
      throw error
    }
  }

  // The caller owns the transaction. The first two digests identify the
  // original and full JPEG, in that order. Later digests may be matching aliases.
  function addPhoto({ state, source, actor, digests, photo, thumbnail }) {
    const importing = source === 'import'
    const uploading = source === 'upload'
    const matchDigests = uploading ? digests.slice(0, 2) : digests
    // Uploads stage both files even on repeats so disk failures during
    // preparation are independent of whether the photo is already known.
    let candidate = uploading ? savePrepared(photo, thumbnail) : null
    let keep = false
    try {
      const matches = matchDigests.flatMap(hash => known.get(hash) ?? [])
      const existing = matches.find(row => importing || row.photo !== null)
      const id = existing ? existing.photo : (candidate ??= savePrepared(photo, thumbnail))
      if (!existing) {
        const time = now()
        add.run(id, state, source, digests[0], time, actor, time)
        event.run(actor, source, id, time)
      }
      for (const hash of new Set(digests)) remember.run(hash, id, Number(id === null), Number(!importing))

      if (!existing && (importing || state === 'shown')) changed = true
      keep = !existing
      if (keep) written.push(id)
      return {
        id, alreadyKnown: !!existing,
        ...(importing && {
          matchedStates: matches.map(row => row.photo && select.get(row.photo)?.state),
          fileMissing: matches.some(row => row.photo && !available(row.photo))
        })
      }
    } finally {
      if (candidate && !keep) discardPrepared(candidate)
    }
  }

  const uploads = uploadRecords(db, { select, addPhoto, event, now })
  const checkedAssets = new Map()
  function validAsset(name) {
    const path = join(assets, name)
    try {
      const { dev, ino, size, ctimeMs, mtimeMs, uid, mode, nlink } = lstatSync(path)
      const signature = [dev, ino, size, ctimeMs, mtimeMs, uid, mode, nlink].join(':')
      const previous = checkedAssets.get(name)
      if (previous?.signature === signature) return previous.valid
      const bytes = readPhotoFile(path, privateFile)
      if (!bytes) throw Error('unreadable') // It may be readable next time, so don't remember it.
      const valid = preparedJpeg(bytes)
      checkedAssets.set(name, { signature, valid })
      return valid
    } catch {
      checkedAssets.delete(name)
      return false
    }
  }
  const available = id => validAsset(fullName(id)) && validAsset(thumbName(id))

  function readManifest() {
    const bytes = readPhotoFile(join(publishedDir, MANIFEST_FILENAME), { ...shared, limit: MAX_MANIFEST_BYTES })
    return bytes && parseManifest(bytes)
  }

  let manifest = publishedDir ? readManifest() : null
  let revision = manifest?.revision ?? -1
  let publishedDate
  let purgeDate
  let leftOut = [] // Shown photos whose files couldn't be used last time.
  let renamed = false
  let changed = false
  const written = []
  const currentSettings = (time = now()) => readSettings ? readSettings(time) : { seconds: DEFAULT_SECONDS, message: null, theme: DEFAULT_THEME }
  const sameMessage = (a, b) => a === b || (!!a && !!b && a.text === b.text && a.until === b.until)
  const sameSet = (photos, settings) => !!manifest &&
    manifest.photos.length === photos.length &&
    photos.every((id, index) => manifest.photos[index] === id) &&
    manifest.seconds === settings.seconds &&
    manifest.theme === settings.theme &&
    sameMessage(manifest.message, settings.message)

  function isSettingsPublished(settings, time = now()) {
    if (!publishedDir || !manifest) return false
    const live = manifest.message && manifest.message.until > time ? manifest.message : null
    return manifest.seconds === settings.seconds && manifest.theme === settings.theme && sameMessage(live, settings.message)
  }

  function publish(photos, settings = currentSettings()) {
    revision = Math.max(revision + 1, now())
    const bytes = serializeManifest({
      revision,
      photos,
      seconds: settings.seconds,
      theme: settings.theme,
      ...(settings.message ? { message: settings.message } : {})
    })
    atomicPhotoFile(publishedDir, MANIFEST_FILENAME, bytes, shared, () => {
      renamed = true
      manifest = parseManifest(bytes)
      checkpoint('manifest-renamed')
    })
  }

  function cleanup(dir, keep, managed) {
    for (const name of readdirSync(dir)) {
      if (managed.test(name) && !keep(name)) discardFile(join(dir, name))
    }
    syncDirectory(dir)
  }

  function finish({ recovering = false, starting = false, mutation = false } = {}) {
    const time = now()
    const today = date.format(time)
    if (publishedDir) {
      const all = tvPhotos.all()
      const usable = all.filter(({ id }) => available(id))
      let selected
      for (;;) {
        selected = tvSet(usable, today, maxPhotos)
        const unavailable = new Set()
        for (const id of selected) {
          const name = fullName(id)
          const target = join(output, name)
          if (starting || recovering) {
            if (preparedJpeg(readPhotoFile(target, shared))) continue
          } else {
            try {
              const stat = lstatSync(target)
              if (stat.isFile() && stat.nlink === 1 && stat.uid === uid && stat.gid === sharedGid &&
                  (stat.mode & 0o7777) === SHARED_FILE_MODE && stat.size > 0 && stat.size <= MAX_PHOTO_BYTES) continue
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
            }
          }
          const bytes = readPhotoFile(join(assets, name), privateFile)
          if (preparedJpeg(bytes)) atomicPhotoFile(output, name, bytes, shared)
          else unavailable.add(id)
        }
        if (!unavailable.size) break
        for (let i = usable.length - 1; i >= 0; i--) {
          if (unavailable.has(usable[i].id)) usable.splice(i, 1)
        }
      }
      leftOut = all.filter(photo => !usable.includes(photo)).map(({ id }) => id)
      const settings = currentSettings(time)
      // A previous attempt may have renamed a JPEG or manifest before its directory sync failed.
      if (recovering || starting) syncDirectory(output)
      if (!sameSet(selected, settings)) publish(selected, settings)
      else if (recovering || starting) syncDirectory(publishedDir)
      if (mutation) checkpoint(4)
      const names = new Set(selected.map(fullName))
      cleanup(output, name => names.has(name), /^(?:[0-9a-f]{32}\.jpg|\.[0-9a-f]{32}\.jpg\.[0-9a-f]{16}\.tmp)$/)
      cleanup(publishedDir, () => false, /^\.manifest\.json\.[0-9a-f]{16}\.tmp$/)
    }
    cleanup(assets, name => isPhotoId(name.split('.')[0]) && !!select.get(name.split('.')[0]),
      /^(?:[0-9a-f]{32}(?:\.thumb)?\.jpg|\.[0-9a-f]{32}(?:\.thumb)?\.jpg\.[0-9a-f]{16}\.tmp)$/)
    if (purgeDate !== today) {
      prune.run(time - retention)
      uploads.prune(time - retention)
      purgeDate = today
    }
    publishedDate = today
    if (mutation) checkpoint(5)
  }

  function list(identity) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    const inRotation = new Set(manifest?.photos)
    let onTV = []
    if (statusDir && manifest && Number.isInteger(statusUid)) {
      try {
        directory(statusDir, SHARED_DIR_MODE, statusUid, sharedGid)
        const bytes = readPhotoFile(join(statusDir, NOW_FILENAME), { ...shared, uid: statusUid, limit: MAX_NOW_BYTES })
        const status = bytes && parseNowStatus(bytes)
        const age = status ? now() - status.updatedAt : Infinity
        if (status?.setId === manifest.setId && age >= 0 && age < 15_000 &&
            status.photos.every(id => inRotation.has(id))) onTV = status.photos
      } catch { /* The status is advisory. */ }
    }
    const editor = can(identity, 'photos')
    const visible = photos => photos.flatMap(photo => {
      if (available(photo.id)) return [photo]
      return editor ? [{ ...photo, fileMissing: true }] : []
    })
    const resent = editor ? uploads.resends() : new Set()
    const marked = photos => visible(photos).map(photo => resent.has(photo.id) ? { ...photo, sentAgain: true } : photo)
    return {
      shown: marked(shown.all()).map(photo => ({
        ...photo,
        inRotation: !photo.fileMissing && inRotation.has(photo.id),
        onTV: !photo.fileMissing && onTV.includes(photo.id)
      })),
      ...(editor && { hidden: marked(hidden.all()), waiting: marked(review.all('waiting')), skipped: marked(review.all('skipped')) })
    }
  }

  return {
    begin() { renamed = changed = false; written.length = 0 },
    markChanged() { changed = true },
    playable() {
      return tvPhotos.all().map(({ id }) => id).filter(available)
    },
    photoStatus(id) {
      if (!isPhotoId(id)) return null
      const row = select.get(id)
      if (!row) return null
      const plays = Boolean(inTv.get(id)) && available(id)
      return {
        id: row.id,
        state: row.state,
        version: row.version,
        plays,
        inRotation: plays && Boolean(manifest?.photos.includes(id))
      }
    },
    get renamed() { return renamed },
    get changed() { return changed },
    isSettingsPublished,
    needsMaintenance: () => publishedDate !== date.format(now()) || manifest?.photos.some(id => !available(id)) ||
      leftOut.some(available),
    beforeCommit() {
      if (!changed) return
      checkpoint(1)
      if (manifest) {
        const remaining = manifest.photos.filter(id => Boolean(inTv.get(id)))
        if (remaining.length !== manifest.photos.length) publish(remaining, currentSettings(now()))
      }
      checkpoint(2)
    },
    committed() {
      written.length = 0
      if (!changed) return
      checkpoint(3)
      finish({ mutation: true })
    },
    rolledBack() {
      let removed = false
      for (const id of written.splice(0)) {
        if (select.get(id)) continue
        try { discardPrepared(id); removed = true } catch { /* Start-up cleanup retries. */ }
      }
      if (removed) {
        try { syncDirectory(assets) } catch { /* Start-up cleanup retries. */ }
      }
    },
    finish,
    async warmUp(signal, step = nextTurn) {
      if (!publishedDir || signal?.aborted) return
      const queue = []
      for (const { id } of warmable.all()) {
        if (checkedAssets.has(fullName(id)) && checkedAssets.has(thumbName(id))) continue
        queue.push(id)
      }
      if (!queue.length) return
      await waitStep(step, signal)
      let checked = 0
      for (const id of queue) {
        if (signal?.aborted) return
        if (!select.get(id)) continue
        const full = fullName(id)
        let ok = checkedAssets.get(full)?.valid ?? false
        if (!checkedAssets.has(full)) {
          if (checked >= warmUpBatch) {
            checked = 0
            await waitStep(step, signal)
            if (signal?.aborted) return
            if (!select.get(id)) continue
          }
          ok = validAsset(full)
          checked++
        }
        if (!ok) continue
        const thumb = thumbName(id)
        if (!checkedAssets.has(thumb)) {
          if (checked >= warmUpBatch) {
            checked = 0
            await waitStep(step, signal)
            if (signal?.aborted) return
            if (!select.get(id)) continue
          }
          validAsset(thumb)
          checked++
        }
      }
    },
    listPhotos: list,
    addPhoto,
    uploadPhoto(id, identity, prepared) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      return uploads.upload(id, identity, { ...prepared, preparedHash: digest(prepared.photo) })
    },
    uploadReceipt(id, identity) {
      return uploads.receipt(id, identity) ?? { received: false }
    },
    visiblePhoto(id, identity) {
      if (!isPhotoId(id)) return false
      const photo = select.get(id)
      return !!photo && canSee(identity, photo.state) && (can(identity, 'photos') || available(id))
    },
    confirmPhotoResult(result) {
      const current = select.get(result.id)
      if (result.state === 'deleted') return !current
      if (!current) return false
      if (current.version !== result.version) throw new ControlError(409, 'photo-changed', { current })
      return true
    },
    photoBytes(id, thumbnail) {
      const bytes = readPhotoFile(join(assets, (thumbnail ? thumbName : fullName)(id)), privateFile)
      if (!preparedJpeg(bytes)) throw missing()
      return bytes
    },
    changePhoto(id, action, version, actor) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      if (!Number.isSafeInteger(version) || version < 1) throw new ControlError(400, 'invalid-version')
      const current = select.get(id)
      const [from, state] = {
        hide: ['shown', 'hidden'], restore: ['hidden', 'shown'], show: ['waiting', 'shown'],
        skip: ['waiting', 'skipped'], reconsider: ['skipped', 'waiting'], delete: []
      }[action]
      if (current.version !== version || (action !== 'delete' && current.state !== from)) {
        throw new ControlError(409, 'photo-changed', { current })
      }
      const time = now()
      if (action === 'delete') {
        checkedAssets.delete(fullName(id))
        checkedAssets.delete(thumbName(id))
        tombstone.run(id)
        remove.run(id)
      } else {
        update.run(state, actor, time, id)
        uploads.clearResend(id)
      }
      event.run(actor, action, id, time)
      changed = true
      return action === 'delete' ? { id, state: 'deleted' } : select.get(id)
    },
    importPhoto(sourceHash, photo, thumbnail, state) {
      const { alreadyKnown, matchedStates, fileMissing } = addPhoto({
        state, source: 'import', actor: null, digests: [sourceHash, digest(photo)], photo, thumbnail
      })
      if (!alreadyKnown) return { duplicate: false }
      return {
        duplicate: true, fileMissing,
        hidden: matchedStates.includes('hidden'), shown: matchedStates.includes('shown'), deleted: matchedStates.includes(null)
      }
    }
  }
}

function importPaths(args) {
  const paths = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const [flag, path] = args.slice(i, i + 2)
    if (!['--shown', '--hidden', '--expect-hidden', '--accept-missing-hidden'].includes(flag) || paths.has(flag) ||
        typeof path !== 'string' || !isAbsolute(path)) throw new ControlError(400, 'invalid-import-arguments')
    paths.set(flag, path)
  }
  if (!['--shown', '--hidden', '--expect-hidden'].every(flag => paths.has(flag))) throw new ControlError(400, 'invalid-import-arguments')
  return paths
}

function sourceDigest(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const limit = 40 * 1024 * 1024
    const info = fstatSync(fd)
    if (!info.isFile()) throw Error('not-a-regular-file')
    if (info.size > limit) throw Error('source-too-large')
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(64 * 1024)
    let total = 0
    for (let count; (count = readSync(fd, chunk, 0, chunk.length, null));) {
      total += count
      if (total > limit) throw Error('source-too-large')
      hash.update(chunk.subarray(0, count))
    }
    if (total !== info.size) throw Error('source-changed')
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

function readNames(path, errorCode) {
  try {
    const names = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean)
    if (names.some(name => basename(name) !== name || name.startsWith('.') || name.includes('\0'))) {
      throw Error('invalid-list')
    }
    return new Set(names)
  } catch { throw new ControlError(400, errorCode) }
}

// The same name can differ in letter case or in how accents are stored.
const comparableName = name => name.normalize('NFD').toLowerCase().normalize('NFC')

export async function importPhotos(args, convert, insert) {
  const paths = importPaths(args)
  const expected = readNames(paths.get('--expect-hidden'), 'invalid-hidden-list')
  const accepted = paths.has('--accept-missing-hidden')
    ? readNames(paths.get('--accept-missing-hidden'), 'invalid-accepted-missing-list') : new Set()
  if ([...accepted].some(name => !expected.has(name))) throw new ControlError(400, 'invalid-accepted-missing-list')
  const acceptedNames = new Set([...accepted].map(comparableName))
  const summary = () => ({ added: 0, duplicate: 0, skipped: 0, failed: [] })
  const result = { hidden: summary(), shown: summary(), missingHidden: [], acceptedMissingHidden: [], keptHidden: [] }

  async function importSide(state) {
    const folder = paths.get('--' + state)
    const { failed } = result[state]
    let entries
    try { entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1) }
    catch (error) {
      failed.push({ reason: 'folder-unavailable', code: error.code })
      return
    }
    if (state === 'hidden') {
      const present = new Set(entries.map(entry => entry.name))
      for (const name of expected) {
        if (!present.has(name)) (accepted.has(name) ? result.acceptedMissingHidden : result.missingHidden).push(name)
      }
    }
    for (const entry of entries) {
      const { name } = entry
      if (name.startsWith('.')) {
        result[state].skipped++
        continue
      }
      if (state === 'shown' && acceptedNames.has(comparableName(name))) {
        failed.push({ name, reason: 'accepted-missing-hidden-name' })
        continue
      }
      if (!entry.isFile()) {
        failed.push({ name, reason: entry.isDirectory() ? 'subfolder' : entry.isSymbolicLink() ? 'symlink' : 'not-a-regular-file' })
        continue
      }
      const source = join(folder, name)
      let sourceHash
      try { sourceHash = sourceDigest(source) } catch (error) {
        failed.push({ name, reason: error.code ?? error.message })
        continue
      }
      if (!convert) {
        failed.push({ name, reason: 'converter-unavailable' })
        continue
      }
      let converted
      try { converted = await convert(source) } catch {
        failed.push({ name, reason: 'converter-failed' })
        continue
      }
      if (converted?.ok !== true) {
        failed.push({ name, reason: converted?.reason ?? 'converter-failed' })
        continue
      }
      const { photo, thumbnail } = converted
      const invalid = !preparedJpeg(photo) ? 'invalid-prepared-photo' :
        !preparedJpeg(thumbnail) ? 'invalid-thumbnail' : null
      if (invalid) {
        failed.push({ name, reason: invalid })
        continue
      }
      try {
        if (sourceDigest(source) !== sourceHash) throw Error('source-changed')
      } catch (error) {
        failed.push({ name, reason: 'source-changed', code: error.code })
        continue
      }
      try {
        const receipt = await insert(sourceHash, photo, thumbnail, state)
        if (receipt.duplicate) {
          result[state].duplicate++
          if (receipt.fileMissing) failed.push({ name, reason: 'stored-file-missing' })
          if (state === 'hidden' && receipt.shown) failed.push({ name, reason: 'already-shown' })
          // It matches two photos, and the shown one is still on the TV. A person has to look.
          if (state === 'shown' && receipt.shown && (receipt.hidden || receipt.deleted)) {
            failed.push({ name, reason: 'shown-but-also-hidden-or-deleted' })
          } else if (state === 'shown' && receipt.hidden) result.keptHidden.push(name)
        } else result[state].added++
      } catch (error) {
        failed.push({ name, reason: error instanceof ControlError ? error.message : error.code ?? 'could-not-store-photo' })
      }
    }
  }

  await importSide('hidden')
  result.shownBlocked = !!(result.hidden.failed.length || result.missingHidden.length)
  if (!result.shownBlocked) await importSide('shown')
  return result
}
