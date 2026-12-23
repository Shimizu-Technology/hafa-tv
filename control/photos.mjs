import { createHash, randomBytes } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, readFileSync, readSync, openSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import {
  isPhotoId, MANIFEST_FILENAME, MAX_MANIFEST_BYTES, MAX_NOW_BYTES, MAX_PHOTOS, NOW_FILENAME,
  PHOTOS_SUBDIR, parseManifest, parseNowStatus, serializeManifest, MAX_PHOTO_BYTES, SHARED_DIR_MODE, SHARED_FILE_MODE
} from '../published-manifest.mjs'
import { ControlError } from './devices.mjs'
import {
  atomicPhotoFile, directory, discardFile, preparedJpeg, readPhotoFile, syncDirectory
} from './photo-files.mjs'

const retention = 90 * 24 * 60 * 60 * 1_000
const date = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Pacific/Guam', year: 'numeric', month: '2-digit', day: '2-digit'
})
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fullName = id => id + '.jpg'
const thumbName = id => id + '.thumb.jpg'
const canSee = (identity, state) => identity.role === 'owner' || state === 'shown'
const missing = () => new ControlError(404, 'not-found')

export function tvSet(shown, guamDate) {
  if (shown.length <= MAX_PHOTOS) return shown.map(photo => photo.id)
  const newest = shown.slice(0, 50).map(photo => photo.id)
  const daily = shown.slice(50).map(({ id }) => [digest(guamDate + id), id])
  daily.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return [...newest, ...daily.slice(0, MAX_PHOTOS - newest.length).map(([, id]) => id)]
}

export function photoStore(db, { state, publishedDir, sharedGid, statusDir, statusUid }, now, checkpoint) {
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
  const select = db.prepare('SELECT id, state, version FROM photos WHERE id = ?')
  const shown = db.prepare("SELECT id, state, version FROM photos WHERE state = 'shown' ORDER BY added DESC, id DESC")
  const hidden = db.prepare("SELECT id, state, version FROM photos WHERE state = 'hidden' ORDER BY added DESC, id DESC")
  const known = db.prepare('SELECT hash, photo FROM digests WHERE hash IN (?, ?)')
  const add = db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?, 1, NULL, ?)')
  const remember = db.prepare('INSERT INTO digests(hash, photo) VALUES (?, ?)')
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

  function readManifest() {
    const bytes = readPhotoFile(join(publishedDir, MANIFEST_FILENAME), { ...shared, limit: MAX_MANIFEST_BYTES })
    return bytes && parseManifest(bytes)
  }

  let manifest = publishedDir ? readManifest() : null
  let revision = manifest?.revision ?? -1
  let publishedDate
  let purgeDate
  let renamed = false
  let changed = false
  const sameSet = photos => manifest?.photos.length === photos.length &&
    photos.every((id, index) => manifest.photos[index] === id)

  function publish(photos) {
    revision = Math.max(revision + 1, now())
    const bytes = serializeManifest({ revision, photos })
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
      const selected = tvSet(shown.all(), today)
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
        if (!preparedJpeg(bytes)) throw Error('missing-prepared-photo')
        atomicPhotoFile(output, name, bytes, shared)
      }
      // A previous attempt may have renamed a JPEG or manifest before its directory sync failed.
      if (recovering || starting) syncDirectory(output)
      if (!sameSet(selected)) publish(selected)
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
    return {
      shown: shown.all().map(photo => ({
        ...photo, inRotation: inRotation.has(photo.id), onTV: onTV.includes(photo.id)
      })),
      ...(canSee(identity, 'hidden') && { hidden: hidden.all() })
    }
  }

  return {
    begin() { renamed = changed = false },
    get renamed() { return renamed },
    get changed() { return changed },
    hasDateChanged: () => publishedDate !== date.format(now()),
    beforeCommit() {
      if (!changed) return
      checkpoint(1)
      if (manifest) {
        const remaining = manifest.photos.filter(id => select.get(id)?.state === 'shown')
        if (remaining.length !== manifest.photos.length) publish(remaining)
      }
      checkpoint(2)
    },
    committed() {
      if (!changed) return
      checkpoint(3)
      finish({ mutation: true })
    },
    finish,
    listPhotos: list,
    visiblePhoto(id, identity) {
      if (!isPhotoId(id)) return false
      const photo = select.get(id)
      return !!photo && canSee(identity, photo.state)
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
      const state = action === 'hide' ? 'hidden' : 'shown'
      if (current.version !== version || (action !== 'delete' && current.state !== (state === 'shown' ? 'hidden' : 'shown'))) {
        throw new ControlError(409, 'photo-changed', { current })
      }
      const time = now()
      if (action === 'delete') {
        tombstone.run(id)
        remove.run(id)
      } else update.run(state, actor, time, id)
      event.run(actor, action, id, time)
      changed = true
      return action === 'delete' ? { id, state: 'deleted' } : select.get(id)
    },
    importPhoto(sourceHash, jpeg, thumb, state) {
      const preparedHash = digest(jpeg)
      const existing = known.all(sourceHash, preparedHash)
      if (existing.length) {
        return { duplicate: true, hidden: existing.some(row => row.photo && select.get(row.photo)?.state === 'hidden') }
      }
      const id = randomBytes(16).toString('hex')
      const time = now()
      atomicPhotoFile(assets, fullName(id), jpeg, privateFile)
      atomicPhotoFile(assets, thumbName(id), thumb, privateFile)
      add.run(id, state, 'import', sourceHash, time, time)
      for (const hash of new Set([sourceHash, preparedHash])) remember.run(hash, id)
      event.run(null, 'import', id, time)
      changed = true
      return { duplicate: false }
    }
  }
}

function importPaths(args) {
  const paths = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const [flag, path] = args.slice(i, i + 2)
    if (!['--shown', '--hidden', '--expect-hidden'].includes(flag) || paths.has(flag) ||
        typeof path !== 'string' || !isAbsolute(path)) throw new ControlError(400, 'invalid-import-arguments')
    paths.set(flag, path)
  }
  if (paths.size !== 3) throw new ControlError(400, 'invalid-import-arguments')
  return paths
}

function sourceDigest(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const limit = 40 * 1024 * 1024
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > limit) throw Error('invalid-source-photo')
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(64 * 1024)
    let total = 0
    for (let count; (count = readSync(fd, chunk, 0, chunk.length, null));) {
      total += count
      if (total > limit) throw Error('invalid-source-photo')
      hash.update(chunk.subarray(0, count))
    }
    if (total !== info.size) throw Error('invalid-source-photo')
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

export async function importPhotos(args, convert, insert) {
  const paths = importPaths(args)
  let expected
  try {
    expected = readFileSync(paths.get('--expect-hidden'), 'utf8').split(/\r?\n/).filter(Boolean)
    if (expected.some(name => basename(name) !== name || name === '.' || name === '..' || name.includes('\0'))) {
      throw Error('invalid-list')
    }
  } catch { throw new ControlError(400, 'invalid-hidden-list') }
  const result = { hidden: { added: 0, duplicate: 0, failed: [] }, shown: { added: 0, duplicate: 0, failed: [] },
    missingHidden: [], keptHidden: [] }
  for (const state of ['hidden', 'shown']) {
    const summary = result[state]
    const folder = paths.get('--' + state)
    let entries
    try { entries = readdirSync(folder).sort() } catch {
      summary.failed.push({ reason: 'folder-unavailable' })
      entries = []
    }
    if (state === 'hidden') result.missingHidden = [...new Set(expected)].filter(name => !entries.includes(name))
    for (const name of entries) {
      const source = join(folder, name)
      try {
        const sourceHash = sourceDigest(source)
        if (!convert) throw Error('converter-unavailable')
        const { jpeg, thumbnail } = await convert(source)
        if (!preparedJpeg(jpeg) || !preparedJpeg(thumbnail) || sourceDigest(source) !== sourceHash) {
          throw Error('invalid-prepared-photo')
        }
        const receipt = await insert(sourceHash, jpeg, thumbnail, state)
        if (receipt.duplicate) {
          summary.duplicate++
          if (state === 'shown' && receipt.hidden) result.keptHidden.push(name)
        } else summary.added++
      } catch {
        summary.failed.push({ name, reason: convert ? 'photo-refused' : 'converter-unavailable' })
      }
    }
  }
  return result
}
