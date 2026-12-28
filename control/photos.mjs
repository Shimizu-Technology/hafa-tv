import { createHash, randomBytes } from 'node:crypto'
import { constants, closeSync, fstatSync, lstatSync, readFileSync, readSync, openSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import {
  DEFAULT_SECONDS, DEFAULT_THEME, isPhotoId, MANIFEST_FILENAME, MAX_MANIFEST_BYTES, MAX_NOW_BYTES, MAX_PHOTOS, NOW_FILENAME,
  PHOTOS_SUBDIR, parseManifest, parseNowStatus, serializeManifest, MAX_PHOTO_BYTES, SHARED_DIR_MODE, SHARED_FILE_MODE,
  SHOW_LIFE_MS, SHOW_MISSED_MS
} from '../published-manifest.mjs'
import { createAlbumTables } from './albums.mjs'
import { ControlError } from './devices.mjs'
import { can } from './public/rights.js'
import {
  atomicPhotoFile, directory, discardFile, preparedJpeg, readPhotoFile, syncDirectory
} from './photo-files.mjs'

import { photoDates } from './photo-dates.mjs'
import { createPhotoTables } from './photo-tables.mjs'
import { playedPhotos } from './played.mjs'
import { uploadRecords } from './upload-records.mjs'

const day = 24 * 60 * 60 * 1_000
const retention = 90 * day
export const DELETED_DAYS = 30
// How many of the photos that just played go along every few seconds. The row on TV has twelve. The others are for a row
// that's held still for a while: a photo it has that isn't among these is gone.
const PLAYED_ALONG = 24
const countEvery = 60 * 60 * 1_000
const warmUpBatch = 10
// How long one pass may copy photos to the TV's folder before it lets other requests through.
const copyBudget = 400
const copyAtLeast = 20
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

export function photoStore(db, { state, publishedDir, sharedGid, statusDir, statusUid }, now, checkpoint, {
  readSettings, maxPhotos, ran = () => performance.now(), photoGone = () => {}
} = {}) {
  createPhotoTables(db)
  createAlbumTables(db)
  const dates = photoDates(db, now)
  const select = db.prepare('SELECT id, state, version FROM photos WHERE id = ?')
  const shown = db.prepare("SELECT id, state, version, added FROM photos WHERE state = 'shown' ORDER BY added DESC, id DESC")
  const tvPhotos = db.prepare('SELECT id, added FROM tv_photos ORDER BY added DESC, id DESC')
  const inTv = db.prepare('SELECT 1 FROM tv_photos WHERE id = ?')
  const hidden = db.prepare("SELECT id, state, version, added FROM photos WHERE state = 'hidden' ORDER BY added DESC, id DESC")
  const warmable = db.prepare(`
    SELECT photos.id, COALESCE(photo_turns.file, photos.id) AS file
    FROM photos LEFT JOIN photo_turns ON photo_turns.photo = photos.id
    WHERE state IN ('shown', 'hidden', 'deleted') ORDER BY state = 'deleted', added DESC, photos.id DESC
  `)
  const deletedPhotos = db.prepare(`
    SELECT photos.id, state, version, added, was, kept
    FROM photos JOIN deleted_photos ON deleted_photos.photo = photos.id
    WHERE state = 'deleted' ORDER BY deleted_at DESC, added DESC, photos.id DESC
  `)
  const expired = db.prepare(`
    SELECT photos.id, state FROM photos JOIN deleted_photos ON deleted_photos.photo = photos.id
    WHERE state = 'deleted' AND kept >= ?
  `)
  const addKept = db.prepare('UPDATE deleted_photos SET kept = kept + ?')
  const stateBefore = db.prepare('SELECT was FROM deleted_photos WHERE photo = ?')
  const noteDeleted = db.prepare('INSERT OR REPLACE INTO deleted_photos (photo, was, deleted_at, kept) VALUES (?, ?, ?, ?)')
  const forgetDeleted = db.prepare('DELETE FROM deleted_photos WHERE photo = ?')
  const noteSender = db.prepare('INSERT OR IGNORE INTO photo_senders (photo, device) VALUES (?, ?)')
  const sentBy = db.prepare('SELECT photo FROM photo_senders WHERE device = ?')
  const origins = db.prepare(`
    SELECT photos.id, photos.source, devices.name FROM photos
    LEFT JOIN photo_senders ON photo_senders.photo = photos.id
    LEFT JOIN devices ON devices.id = photo_senders.device
  `)
  // A turned photo has files of its own under another name, so nothing keeps showing the old ones.
  const turnOf = db.prepare('SELECT quarters, file FROM photo_turns WHERE photo = ?')
  const turnedPhoto = db.prepare('SELECT photo FROM photo_turns WHERE file = ?')
  const noteTurn = db.prepare('INSERT OR REPLACE INTO photo_turns (photo, quarters, file) VALUES (?, ?, ?)')
  const forgetTurn = db.prepare('DELETE FROM photo_turns WHERE photo = ?')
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
  function addPhoto({ state, source, actor, digests, photo, thumbnail, taken, savedAt, keepDeleted = false }) {
    const importing = source === 'import'
    const uploading = source === 'upload'
    const matchDigests = uploading ? digests.slice(0, 2) : digests
    // Uploads stage both files even on repeats so disk failures during
    // preparation are independent of whether the photo is already known.
    let candidate = uploading ? savePrepared(photo, thumbnail) : null
    let keep = false
    try {
      const matches = matchDigests.flatMap(hash => known.get(hash) ?? [])
      const deleted = row => select.get(row.photo)?.state === 'deleted'
      const existing = importing ? matches[0] : matches.find(row => row.photo !== null && !deleted(row)) ??
        matches.find(row => row.photo !== null)
      const id = existing ? existing.photo : (candidate ??= savePrepared(photo, thumbnail))
      if (!existing) {
        const time = now()
        add.run(id, state, source, digests[0], time, actor, time)
        if (actor) noteSender.run(id, actor)
        event.run(actor, source, id, time)
      }
      // A photo that has a date keeps it, whoever sends it again.
      // A date found only now goes to the TV too, though the photo itself was here already.
      if (id && (dates.found(id, taken, 'camera') || dates.found(id, savedAt, 'saved'))) changed = true
      for (const hash of new Set(digests)) remember.run(hash, id, Number(id === null), Number(!importing))
      if (uploading && existing && deleted(existing)) {
        if (!validFiles(id)) { // The new ones are of the same photo.
          atomicPhotoFile(assets, fullName(id), photo, privateFile)
          atomicPhotoFile(assets, thumbName(id), thumbnail, privateFile)
        }
        return keepDeleted ? { id, alreadyKnown: true } : bringBack(id, state, actor)
      }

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

  // Somebody sent a recently deleted photo again. One that was hidden goes back to being hidden.
  // When it needs a check first, it waits, and whoever checks it decides whether it's shown.
  function bringBack(id, state, actor) {
    const next = state === 'shown' && stateBefore.get(id)?.was === 'hidden' ? 'hidden' : state
    const time = now()
    if (next === 'hidden') photoLeaves({ id, state: 'deleted' }, next, 'upload', actor, time)
    else {
      update.run(next, actor, time, id)
      forgetDeleted.run(id)
      event.run(actor, 'upload', id, time)
      changed = true
    }
    return { id, alreadyKnown: next !== 'shown' }
  }

  // The only way a photo gets hidden, deleted or removed for good, always inside the change's
  // transaction. `to` is 'hidden', 'deleted' or null for good. Whatever else uses a photo lets go of it here.
  function photoLeaves({ id, state }, to, action, actor, time) {
    if (to === null) {
      for (const file of filesOf(id)) {
        checkedAssets.delete(fullName(file))
        checkedAssets.delete(thumbName(file))
      }
      tombstone.run(id)
      remove.run(id)
      forgotten.push(id)
    } else {
      update.run(to, actor, time, id)
      // Its albums keep the photo's place. Only shown and hidden photos count there.
      if (to === 'deleted') noteDeleted.run(id, state, time, -Math.ceil(notCounted()))
      else forgetDeleted.run(id)
    }
    // A hidden photo keeps its place in the games and rests. Deleting ends it, so if the photo comes
    // back, somebody chooses it for the games again.
    if (to !== 'hidden') photoGone(id)
    // One somebody asked to see on the TV leaves the TV with the same change.
    if (show?.id === id) show.ended = true
    event.run(actor, action, id, time)
    changed = true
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
  // The 30 days count while the server is on, the Mac's sleep included, with a clock nobody can set.
  // The Mac's own clock may jump by a year, and that must never remove a photo early.
  let counted = ran()
  const notCounted = () => ran() - counted
  const validFiles = file => validAsset(fullName(file)) && validAsset(thumbName(file))
  const filesOf = id => [id, turnOf.get(id)?.file].filter(Boolean)
  // Without its turned files a photo is shown as it was added.
  function fileOf(id) {
    const turned = turnOf.get(id)?.file
    return turned && validFiles(turned) ? turned : id
  }
  // How far a photo is turned now: not at all when its turned files are gone.
  const turnedBy = id => fileOf(id) === id ? 0 : turnOf.get(id).quarters
  const available = id => validFiles(fileOf(id))
  const keptFile = file => !!select.get(file) || !!turnedPhoto.get(file)
  // True while the TV may show the photo this published file belongs to. A photo that was just turned
  // stays in the list with its old file until the new one is there.
  const replaced = new Map() // Old turned file to photo.
  const mayPlay = file => !!inTv.get(turnedPhoto.get(file)?.photo ?? replaced.get(file) ?? file)

  function readManifest() {
    const bytes = readPhotoFile(join(publishedDir, MANIFEST_FILENAME), { ...shared, limit: MAX_MANIFEST_BYTES })
    return bytes && parseManifest(bytes)
  }

  // The TV's own report of what it shows, while it is recent. It is advisory: anything odd is null.
  const readNow = (time = now()) => recent(readReport(), time)
  function recent(status, time) {
    const age = status ? time - status.updatedAt : Infinity
    return age >= 0 && age < 15_000 ? status : null
  }
  function readReport() { // However old it is.
    if (!statusDir || !Number.isInteger(statusUid)) return null
    try {
      directory(statusDir, SHARED_DIR_MODE, statusUid, sharedGid)
      const bytes = readPhotoFile(join(statusDir, NOW_FILENAME), { ...shared, uid: statusUid, limit: MAX_NOW_BYTES })
      return bytes ? parseNowStatus(bytes) : null
    } catch {
      return null
    }
  }

  const photoOf = file => turnedPhoto.get(file)?.photo ?? replaced.get(file) ?? file
  const frontOf = status => status.front ? photoOf(status.front) : null // Only a newer TV service says it.

  // What was in front on the TV, and when. The server looks by itself, also while no page is open.
  const played = playedPhotos({ ran })
  function hearPlayed() {
    const time = now()
    const report = readReport()
    const status = recent(report, time)
    played.hear(status ? {
      photos: [...new Set(status.photos.map(photoOf))], told: frontOf(status), list: listOf(status.setId), age: time - status.updatedAt, stays: (manifest?.seconds ?? DEFAULT_SECONDS) * 1_000,
      asked: show && { id: show.id, request: show.request, heard: !show.ended && status.setId === manifest?.setId && manifest.show?.request === show.request }
    } : undefined)
    return report
  }
  // Which list of photos a report is about. The same photos in the same order are the same list for the TV, whatever else
  // the manifest says, such as a photo somebody asked for.
  let named = null // { setId, list } of the last report.
  function listOf(setId) {
    if ([manifest?.setId, ...setsBefore].includes(setId)) named = { setId, list: manifest.photosId }
    else if (named?.setId !== setId) named = { setId, list: setId }
    return named.list
  }
  // Newest first, and only photos this person sees in the library: a hidden or deleted one is gone with the same change,
  // for everybody, and comes back with it. `on` is the one that's in front now. `all` leaves nothing out.
  // When the TV itself says that something else is on (`showing: false`), nothing is in front, though its report is still new.
  function justPlayed({ all = false, showing = null } = {}) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    const on = showing === false ? null : played.front()
    const photos = []
    for (const { id, ago } of played.list()) {
      if (!all && (id === on || photos.length === PLAYED_ALONG)) continue
      if (select.get(id)?.state !== 'shown' || !available(id)) continue
      const turned = turnedBy(id)
      photos.push({ id, ago, ...(turned && { turned }) })
    }
    return { on: on && select.get(on)?.state === 'shown' && available(on) ? on : null, photos }
  }

  // "Show on the TV now". Only in memory, so a restart of this server never asks again. The request
  // stays in the manifest for SHOW_LIFE_MS at most, by both clocks, and ends sooner when the photo
  // leaves the TV, is turned, another one is asked for, or the TV hasn't shown it by SHOW_MISSED_MS.
  let show = null // { id, file, request, at, started, on, wasOn, ended }
  let showBefore = null
  let endedBefore = false
  let showUndone = false // A request that wasn't saved may have left a file in the TV's folder.
  function observeShow(record, time) {
    const status = record.ended ? null : readNow(time)
    // Only a report about the manifest that asks for it counts. Until the TV has caught up, nothing changes.
    if (status && status.setId === manifest?.setId && manifest.show?.request === record.request) {
      record.on = status.photos.includes(record.file)
      if (record.on) record.wasOn = true
    }
    if (record.ended) record.on = false
  }
  function liveShow(time = now()) {
    if (!show || show.ended) return null
    const age = time - show.at
    const elapsed = ran() - show.started
    if (!show.wasOn) observeShow(show, time)
    if (age < 0 || age >= SHOW_LIFE_MS || elapsed >= SHOW_LIFE_MS || (!show.wasOn && elapsed >= SHOW_MISSED_MS)) {
      show.ended = true
      show.on = false
    }
    return show.ended ? null : show
  }
  const manifestShow = (time = now()) => {
    const live = liveShow(time)
    return live ? { photo: live.file, request: live.request, at: live.at } : null
  }
  const sameShow = (a, b) => a === b || (!!a && !!b && a.photo === b.photo && a.request === b.request && a.at === b.at)
  function showView(record, time = now()) {
    liveShow(time)
    observeShow(record, time)
    const state = record.on ? 'on' : record.wasOn ? 'over' : record.ended ? 'missed' : 'sent'
    return { request: record.request, photo: record.id, state, age: Math.max(0, Math.round(ran() - record.started)) }
  }
  // The TV reads only files in its folder. A photo outside what plays gets its file there for the
  // show, and the next clean-up after the show takes it away again.
  function publishedFile(file) {
    const name = fullName(file)
    if (preparedJpeg(readPhotoFile(join(output, name), shared))) return true
    const bytes = readPhotoFile(join(assets, name), privateFile)
    if (!preparedJpeg(bytes)) return false
    atomicPhotoFile(output, name, bytes, shared)
    return true
  }

  let manifest = publishedDir ? readManifest() : null
  // The TV names the manifest it last read. For a heartbeat after a change that leaves the photos alone
  // (a message, a request to show one) that's an earlier one, and what it says is on the screen still holds.
  let setsBefore = []
  let revision = manifest?.revision ?? -1
  let publishedDate
  let purgeDate
  let leftOut = [] // Shown photos whose files couldn't be used last time.
  let renamed = false
  let changed = false
  let copying = false // More photos are on their way to the TV's folder.
  const written = []
  const forgotten = [] // Gone for good, once the change is through.
  const currentSettings = (time = now()) => readSettings ? readSettings(time) : { seconds: DEFAULT_SECONDS, message: null, theme: DEFAULT_THEME, dates: true }
  const sameMessage = (a, b) => a === b || (!!a && !!b && a.text === b.text && a.until === b.until)
  // When each photo is from, for the TV. The one somebody asked for may be outside what plays.
  function takenFor(photos, settings, asked) {
    const taken = new Map()
    if (settings.dates) for (const file of asked ? [...photos, asked.photo] : photos) {
      const date = dates.forFile(file) ?? dates.forFile(replaced.get(file))
      if (date) taken.set(file, date)
    }
    return taken
  }
  const sameTaken = (taken, wanted) => (taken?.size ?? 0) === wanted.size && [...wanted].every(([file, date]) => taken.get(file) === date)
  const sameSet = (photos, settings, time = now()) => !!manifest &&
    manifest.photos.length === photos.length &&
    photos.every((id, index) => manifest.photos[index] === id) &&
    manifest.seconds === settings.seconds &&
    manifest.theme === settings.theme &&
    sameMessage(manifest.message, settings.message) &&
    sameShow(manifest.show, manifestShow(time)) &&
    sameTaken(manifest.taken, takenFor(photos, settings, manifest.show))

  function isSettingsPublished(settings, time = now()) {
    if (!publishedDir || !manifest) return false
    const live = manifest.message && manifest.message.until > time ? manifest.message : null
    return manifest.seconds === settings.seconds && manifest.theme === settings.theme && sameMessage(live, settings.message) &&
      sameTaken(manifest.taken, takenFor(manifest.photos, settings, manifest.show))
  }

  function publish(photos, settings = currentSettings()) {
    revision = Math.max(revision + 1, now())
    const asked = manifestShow()
    const bytes = serializeManifest({
      revision,
      photos,
      seconds: settings.seconds,
      theme: settings.theme,
      ...(settings.message ? { message: settings.message } : {}),
      show: asked,
      taken: takenFor(photos, settings, asked)
    })
    atomicPhotoFile(publishedDir, MANIFEST_FILENAME, bytes, shared, () => {
      renamed = true
      const before = manifest
      manifest = parseManifest(bytes)
      setsBefore = before?.photosId === manifest.photosId ? [before.setId, ...setsBefore].slice(0, 8) : []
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
      const began = performance.now()
      let copied = 0
      let left
      for (;;) {
        left = new Set()
        selected = tvSet(usable, today, maxPhotos).map(id => ({ id, file: fileOf(id) }))
        const unavailable = new Set()
        for (const { id, file } of selected) {
          const name = fullName(file)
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
          if (!starting && !recovering && copied >= copyAtLeast && performance.now() - began > copyBudget) {
            left.add(file)
            continue
          }
          const bytes = readPhotoFile(join(assets, name), privateFile)
          if (preparedJpeg(bytes)) {
            atomicPhotoFile(output, name, bytes, { ...shared, sync: false })
            copied++
          } else unavailable.add(id)
        }
        if (!unavailable.size) break
        for (let i = usable.length - 1; i >= 0; i--) {
          if (unavailable.has(usable[i].id)) usable.splice(i, 1)
        }
      }
      leftOut = all.filter(photo => !usable.includes(photo)).map(({ id }) => id)
      const files = selected.map(({ file }) => file)
      // Until every copy is there, the TV goes on with what it had, or starts with what's ready.
      copying = left.size > 0
      let ready = files
      if (copying) {
        const had = new Set(manifest?.photos)
        ready = files.filter(file => had.has(file) && !left.has(file))
        if (!ready.length) ready = files.filter(file => !left.has(file))
      }
      const settings = currentSettings(time)
      // A previous attempt may have renamed a JPEG or manifest before its directory sync failed.
      if (copied || recovering || starting) syncDirectory(output)
      if (!sameSet(ready, settings, time)) publish(ready, settings)
      else if (recovering || starting) syncDirectory(publishedDir)
      if (mutation) checkpoint(4)
      const names = new Set(files.map(fullName))
      const asked = liveShow(time)
      if (asked) names.add(fullName(asked.file))
      cleanup(output, name => names.has(name), /^(?:[0-9a-f]{32}\.jpg|\.[0-9a-f]{32}\.jpg\.[0-9a-f]{16}\.tmp)$/)
      showUndone = false
      cleanup(publishedDir, () => false, /^\.manifest\.json\.[0-9a-f]{16}\.tmp$/)
    }
    cleanup(assets, name => isPhotoId(name.split('.')[0]) && keptFile(name.split('.')[0]),
      /^(?:[0-9a-f]{32}(?:\.thumb)?\.jpg|\.[0-9a-f]{32}(?:\.thumb)?\.jpg\.[0-9a-f]{16}\.tmp)$/)
    if (purgeDate !== today) {
      prune.run(time - retention)
      uploads.prune(time - retention)
      purgeDate = today
    }
    publishedDate = today
    if (mutation) checkpoint(5)
  }

  // The picture of the TV on the page: the one photo that's in front, and how old the TV's own report about it is. It's
  // left out for whoever may not see it. The report may be about an earlier list, such as right after a change. Then the
  // TV still shows what it says. `next` is the photo the TV has loaded to come after it, and is only there when that's known.
  function onTvNow(identity) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    const nothing = { photos: [], age: null }
    try {
      const status = hearPlayed()
      const age = status ? now() - status.updatedAt : -1
      if (age < 0) return nothing
      const photo = select.get(played.lastOf(status.photos.map(photoOf), frontOf(status)))
      const next = select.get(played.next())
      const asSeen = photo => {
        const turned = turnedBy(photo.id)
        return { ...photo, ...(turned && { turned }) }
      }
      return {
        photos: photo && canSee(identity, photo.state) && available(photo.id) ? [asSeen(photo)] : [],
        ...(next?.state === 'shown' && available(next.id) && { next: asSeen(next) }),
        age
      }
    } catch { return nothing } // The report is advisory.
  }

  function list(identity) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    const inRotation = new Set(manifest?.photos)
    let onTV = null // Only the photo in front, not the one the TV has loaded for next.
    if (manifest) {
      const status = recent(hearPlayed(), now())
      // The photo somebody asked for may be outside what plays.
      const allowed = new Set(manifest.show ? [...inRotation, manifest.show.photo] : inRotation)
      if (status && [manifest.setId, ...setsBefore].includes(status.setId) && status.photos.every(id => allowed.has(id))) onTV = played.front()
    }
    const editor = can(identity, 'photos')
    const visible = photos => photos.flatMap(photo => {
      if (available(photo.id)) return [photo]
      return editor ? [{ ...photo, fileMissing: true }] : []
    })
    const resent = editor ? uploads.resends() : new Set()
    const mine = new Set(sentBy.all(identity.id).map(row => row.photo))
    const from = new Map(editor ? origins.all().map(row => [row.id, row]) : [])
    const marked = photos => visible(photos).map(photo => {
      const { source, name } = from.get(photo.id) ?? {}
      const turned = turnedBy(photo.id)
      return {
        ...photo,
        ...(turned && { turned }),
        ...dates.of(photo.id),
        ...(resent.has(photo.id) && { sentAgain: true }),
        ...(name && { addedBy: name }),
        ...(mine.has(photo.id) && { mine: true }),
        ...(source === 'immich' && { fromLibrary: true })
      }
    })
    const daysLeft = kept => Math.min(DELETED_DAYS, Math.max(0, Math.ceil(DELETED_DAYS - (kept + notCounted()) / day)))
    return {
      shown: marked(shown.all()).map(photo => {
        const file = fileOf(photo.id)
        return {
          ...photo,
          inRotation: !photo.fileMissing && inRotation.has(file),
          onTV: !photo.fileMissing && onTV === photo.id
        }
      }),
      ...(editor && {
        hidden: marked(hidden.all()), waiting: marked(review.all('waiting')), skipped: marked(review.all('skipped')),
        deleted: marked(deletedPhotos.all()).map(({ kept, ...photo }) => ({ ...photo, daysLeft: daysLeft(kept) }))
      })
    }
  }

  const changes = {
    hide: { from: ['shown'], to: 'hidden' },
    restore: { from: ['hidden'], to: 'shown' },
    show: { from: ['waiting'], to: 'shown' },
    skip: { from: ['waiting'], to: 'skipped' },
    reconsider: { from: ['skipped'], to: 'waiting' },
    delete: { from: ['shown', 'hidden', 'waiting', 'skipped'], to: 'deleted' },
    undelete: { from: ['deleted'] } // Back to where it was.
  }

  function apply({ id, state }, action, actor, time) {
    const to = changes[action].to ?? stateBefore.get(id)?.was ?? 'hidden'
    if (to === 'hidden' || to === 'deleted') photoLeaves({ id, state }, to, action, actor, time)
    else {
      update.run(to, actor, time, id)
      forgetDeleted.run(id)
      event.run(actor, action, id, time)
      changed = true
    }
    uploads.clearResend(id)
    return select.get(id)
  }

  const withDate = photo => ({ ...photo, ...dates.of(photo.id) })
  function requireUnchanged(id, version) {
    if (!Number.isSafeInteger(version) || version < 1) throw new ControlError(400, 'invalid-version')
    const current = select.get(id)
    if (!current) throw missing()
    if (current.version !== version || current.state === 'deleted') throw new ControlError(409, 'photo-changed', { current: withDate(current) })
  }

  const anyPlayable = () => tvPhotos.all().some(({ id }) => available(id))

  function refuseShow(id, identity) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    const row = isPhotoId(id) ? select.get(id) : null
    if (!row || (identity && !canSee(identity, row.state))) throw missing()
    if (row.state === 'deleted') return 'photoDeleted'
    if (row.state === 'hidden') return 'photoHidden'
    if (row.state !== 'shown') return 'photoWaiting'
    if (!available(id)) return 'photoMissing'
    return null
  }

  function forEach(photos, done, from, act) {
    if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
    if (!Array.isArray(photos) || !photos.length || photos.length > MAX_PHOTOS ||
        !photos.every(photo => isPhotoId(photo?.id) && Number.isSafeInteger(photo.version) && photo.version > 0) ||
        new Set(photos.map(({ id }) => id)).size !== photos.length) throw new ControlError(400, 'invalid-photo-list')
    const result = { changed: [], already: [], failed: [] }
    const time = now()
    for (const { id, version } of photos) {
      const current = select.get(id)
      if (done(current)) result.already.push(current ?? { id })
      else if (!current) result.failed.push({ id })
      else if (current.version !== version || !from.includes(current.state)) result.failed.push(current)
      else result.changed.push(act(current, time))
    }
    return result
  }

  return {
    begin() { renamed = changed = false; written.length = forgotten.length = 0; showBefore = show; endedBefore = !!show?.ended },
    markChanged() { changed = true },
    playable() {
      return tvPhotos.all().map(({ id }) => id).filter(available)
    },
    photoStatus(id) {
      if (!isPhotoId(id)) return null
      const row = select.get(id)
      if (!row || row.state === 'deleted') return null
      const plays = Boolean(inTv.get(id)) && available(id)
      return {
        id: row.id,
        state: row.state,
        version: row.version,
        plays,
        inRotation: plays && Boolean(manifest?.photos.includes(fileOf(id)))
      }
    },
    get renamed() { return renamed },
    get changed() { return changed },
    isSettingsPublished,
    needsMaintenance: () => copying || showUndone || publishedDate !== date.format(now()) || manifest?.photos.some(file => !validFiles(file)) ||
      leftOut.some(available) || (!!manifest && !sameShow(manifest.show, manifestShow())),
    beforeCommit() {
      if (!changed) return
      checkpoint(1)
      if (manifest) {
        const remaining = manifest.photos.filter(mayPlay)
        if (remaining.length !== manifest.photos.length || !sameShow(manifest.show, manifestShow())) {
          publish(remaining, currentSettings(now()))
        }
      }
      checkpoint(2)
    },
    committed() {
      written.length = 0
      for (const id of forgotten.splice(0)) played.forget(id)
      if (!changed) return
      checkpoint(3)
      finish({ mutation: true })
    },
    rolledBack() {
      forgotten.length = 0
      dates.forget()
      if (show !== showBefore) {
        if (show) show.ended = true
        show = showBefore
        showUndone = true
      }
      if (show) show.ended = endedBefore
      let removed = false
      for (const id of written.splice(0)) {
        if (keptFile(id)) continue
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
      for (const { id, file } of warmable.all()) {
        if (checkedAssets.has(fullName(file)) && checkedAssets.has(thumbName(file))) continue
        queue.push({ id, file })
      }
      if (!queue.length) return
      await waitStep(step, signal)
      let checked = 0
      for (const { id, file } of queue) {
        if (signal?.aborted) return
        if (!select.get(id)) continue
        const full = fullName(file)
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
        const thumb = thumbName(file)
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
    onTvNow, hearPlayed, justPlayed,
    playingCount: () => manifest?.photos.length ?? 0,
    addPhoto,
    uploadPhoto(id, identity, prepared, options) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      return uploads.upload(id, identity, { ...prepared, preparedHash: digest(prepared.photo) }, options)
    },
    uploadReceipt(id, identity) {
      return uploads.receipt(id, identity) ?? { received: false }
    },
    photoFile: fileOf,
    photoPath: id => join(assets, fullName(fileOf(id))),
    visiblePhoto(id, identity) {
      if (!isPhotoId(id)) return false
      const photo = select.get(id)
      return !!photo && canSee(identity, photo.state) && (can(identity, 'photos') || available(id))
    },
    confirmPhotoResult(result) {
      const current = select.get(result.id)
      if (!current) return false
      if (current.version !== result.version) throw new ControlError(409, 'photo-changed', { current: withDate(current) })
      return true
    },
    photoBytes(id, thumbnail) {
      const bytes = readPhotoFile(join(assets, (thumbnail ? thumbName : fullName)(fileOf(id))), privateFile)
      if (!preparedJpeg(bytes)) throw missing()
      return bytes
    },
    changePhoto(id, action, version, actor) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      if (!Number.isSafeInteger(version) || version < 1) throw new ControlError(400, 'invalid-version')
      const current = select.get(id)
      if (current.version !== version || !changes[action].from.includes(current.state)) {
        throw new ControlError(409, 'photo-changed', { current })
      }
      return apply(current, action, actor, now())
    },
    // One request for many photos, all in one transaction. A photo somebody else changed
    // meanwhile stays as it is and comes back in "failed".
    changePhotos(action, photos, actor, { allowEmpty } = {}) {
      const { from, to } = changes[action]
      // Restored means shown or hidden. One that somebody sent again meanwhile may still wait for a check.
      const done = current => current && (to ? [to] : ['shown', 'hidden']).includes(current.state)
      const before = ['hidden', 'deleted'].includes(to) && allowEmpty !== true && anyPlayable()
      const result = forEach(photos, done, from, (current, time) => apply(current, action, actor, time))
      if (before && !anyPlayable()) throw new ControlError(409, 'nothing-to-show')
      return result
    },
    removePhotos(photos, actor) {
      return forEach(photos, current => !current, ['deleted'], (current, time) => {
        photoLeaves(current, null, 'remove', actor, time)
        return { id: current.id }
      })
    },
    planTurn(id, version, to) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      if (!['left', 'right'].includes(to)) throw new ControlError(400, 'invalid-turn')
      requireUnchanged(id, version)
      const quarters = (turnedBy(id) + (to === 'right' ? 1 : 3)) % 4
      const original = readPhotoFile(join(assets, fullName(id)), privateFile)
      if (!preparedJpeg(original)) throw missing()
      return { quarters, original }
    },
    turnPhoto(id, version, { quarters, photo, thumbnail }, actor) {
      requireUnchanged(id, version)
      const { state } = select.get(id)
      const old = turnOf.get(id)?.file
      if (old) replaced.set(old, id)
      if (quarters) {
        const file = savePrepared(photo, thumbnail)
        written.push(file)
        noteTurn.run(id, quarters, file)
        remember.run(digest(photo), id, 0, 0)
      } else forgetTurn.run(id)
      dates.forget()
      const time = now()
      update.run(state, actor, time, id)
      event.run(actor, 'turn', id, time)
      // A request for the photo was for the way it looked. The new file shows next time it's asked for.
      if (show?.id === id) show.ended = true
      changed = true
      return select.get(id)
    },
    // As exact as somebody knows: a day, a month or a year, or null for no date.
    // With `undo` instead, what was there before the last person's change comes back.
    setTaken(id, { version, taken, undo }, actor) {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      if (undo !== undefined && (undo !== true || taken !== undefined)) throw new ControlError(400, 'invalid-taken')
      requireUnchanged(id, version)
      if (!undo) dates.set(id, taken, actor)
      else if (!dates.undo(id, actor)) throw new ControlError(409, 'photo-changed', { current: withDate(select.get(id)) })
      const time = now()
      update.run(select.get(id).state, actor, time, id)
      event.run(actor, 'taken', id, time)
      changed = true
      return withDate(select.get(id))
    },
    fillDates(entries) {
      const result = dates.fill(entries)
      if (result.set) changed = true
      return result
    },
    keptTimeDue: () => notCounted() >= countEvery,
    // Whether a photo may go on the TV right now, or why not. Runs inside the change's transaction.
    showRefusal: refuseShow,
    // Asks the TV for the photo, replacing any earlier request. The same photo asked for again while it
    // is still on its way or on the TV is the same request.
    showOnTv(id, identity) {
      const why = refuseShow(id, identity)
      if (why) return { refused: why }
      const time = now()
      if (!manifest?.photos.length || !readNow(time)) return { refused: 'notShowing' }
      const current = liveShow(time)
      if (current?.id === id && showView(current, time).state !== 'over') return { sent: showView(current, time) }
      const file = fileOf(id)
      if (!publishedFile(file)) return { refused: 'photoMissing' }
      if (current) current.ended = true
      show = { id, file, request: randomBytes(16).toString('hex'), at: time, started: ran(), on: false, wasOn: false, ended: false }
      event.run(identity.id, 'tv-show', id, time)
      changed = true
      return { sent: showView(show, time) }
    },
    showing() {
      if (!publishedDir) throw new ControlError(503, 'photos-unavailable')
      return { show: show ? showView(show) : null }
    },
    // If saving this fails, the hour doesn't count, so a photo is only ever kept longer.
    countKeptTime() {
      const passed = Math.floor(notCounted())
      counted += passed
      addKept.run(passed)
      const time = now()
      for (const photo of expired.all(DELETED_DAYS * day)) photoLeaves(photo, null, 'expired', null, time)
    },
    importPhoto(sourceHash, photo, thumbnail, state, taken) {
      const { alreadyKnown, matchedStates, fileMissing } = addPhoto({
        state, source: 'import', actor: null, digests: [sourceHash, digest(photo)], photo, thumbnail, taken
      })
      if (!alreadyKnown) return { duplicate: false }
      return {
        duplicate: true, fileMissing,
        hidden: matchedStates.includes('hidden'), shown: matchedStates.includes('shown'), deleted: matchedStates.includes(null) || matchedStates.includes('deleted')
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
        const receipt = await insert(sourceHash, photo, thumbnail, state, converted.taken)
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
