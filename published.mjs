// Shared-file contract reader for the published photo set and atomic writer for "On TV now".
// Separate from private 0600/0700 checks: shared directories are 0750 and files are 0640.
// createPhotoOrder at the end keeps the one private file, with those stricter modes.
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { isJpeg } from './photos.mjs'
import {
  isPhotoId, isSetId, MANIFEST_FILENAME, MAX_MANIFEST_BYTES, MAX_PHOTO_BYTES, MAX_PHOTOS,
  NOW_FILENAME, parseManifest, PHOTOS_SUBDIR, serializeNowStatus,
  SHARED_DIR_MODE, SHARED_FILE_MODE
} from './published-manifest.mjs'

const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const DIR_FLAGS = READ_FLAGS | constants.O_DIRECTORY
const WRITE_TMP_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW
const READ_CHUNK = 64 * 1024

const defaultFs = Object.freeze({ lstat, open, realpath, rename, unlink })

function validId(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
}

function validDirPath(dir) {
  return typeof dir === 'string' && dir.length > 0 && isAbsolute(dir) && !dir.includes('\0')
}

function validEntryName(name) {
  return typeof name === 'string' && name.length > 0 && !name.includes('/') && !name.includes('\0') &&
    name !== '.' && name !== '..'
}

function sameNode(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino
}

function safeDirStat(stat, ownerUid, groupGid) {
  return !!stat && stat.isDirectory() &&
    stat.uid === ownerUid && stat.gid === groupGid &&
    (stat.mode & 0o7777) === SHARED_DIR_MODE
}

function safeFileStat(stat, ownerUid, groupGid, maxBytes) {
  return !!stat && stat.isFile() &&
    stat.uid === ownerUid && stat.gid === groupGid &&
    (stat.mode & 0o7777) === SHARED_FILE_MODE &&
    stat.nlink === 1 &&
    stat.size >= 0 && stat.size <= maxBytes
}

async function openVerifiedDir(dir, ownerUid, groupGid, fs) {
  if (!validDirPath(dir) || !validId(ownerUid) || !validId(groupGid)) return null
  const expected = resolve(dir)
  if (await fs.realpath(expected) !== expected) return null
  const handle = await fs.open(expected, DIR_FLAGS)
  try {
    const stat = await handle.stat()
    if (!safeDirStat(stat, ownerUid, groupGid)) {
      await handle.close()
      return null
    }
    return { handle, stat, path: expected }
  } catch {
    await handle.close().catch(() => {})
    return null
  }
}

async function readBounded(handle, maxBytes) {
  const chunks = []
  let total = 0
  let position = 0
  for (;;) {
    const step = Math.min(READ_CHUNK, maxBytes - total + 1)
    const buffer = Buffer.allocUnsafe(step)
    const { bytesRead } = await handle.read(buffer, 0, step, position)
    if (bytesRead === 0) break
    total += bytesRead
    if (total > maxBytes) return null
    chunks.push(bytesRead === step ? buffer : buffer.subarray(0, bytesRead))
    position += bytesRead
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
}

// Read a single regular file under a verified chain of shared directories.
// Opens with O_NOFOLLOW and validates owner, group, mode 0640, single link, size limit,
// and that neither the file nor any checked parent directory was swapped during the read.
export async function readSharedFile(dirs, filename, { ownerUid, groupGid, maxBytes, fs = defaultFs }) {
  if (!Array.isArray(dirs) || dirs.length === 0 || !validEntryName(filename)) return null
  if (!validId(ownerUid) || !validId(groupGid) || !Number.isInteger(maxBytes) || maxBytes < 1) return null
  const openedDirs = []
  let file
  try {
    for (const dir of dirs) {
      const checked = await openVerifiedDir(dir, ownerUid, groupGid, fs)
      if (!checked) return null
      openedDirs.push(checked)
    }
    const parent = openedDirs.at(-1)
    const target = join(parent.path, filename)
    file = await fs.open(target, READ_FLAGS)
    const before = await file.stat()
    if (!safeFileStat(before, ownerUid, groupGid, maxBytes)) return null
    for (const dir of openedDirs) {
      const cur = await fs.lstat(dir.path)
      if (!sameNode(cur, dir.stat) || !safeDirStat(cur, ownerUid, groupGid)) return null
    }
    const bytes = await readBounded(file, maxBytes)
    if (!bytes) return null
    const after = await file.stat()
    if (!safeFileStat(after, ownerUid, groupGid, maxBytes) || !sameNode(before, after) || after.size !== bytes.length) {
      return null
    }
    const currentFile = await fs.lstat(target)
    if (!currentFile.isFile() || !sameNode(currentFile, after) || !safeFileStat(currentFile, ownerUid, groupGid, maxBytes)) {
      return null
    }
    for (const dir of openedDirs) {
      const cur = await fs.lstat(dir.path)
      if (!sameNode(cur, dir.stat) || !safeDirStat(cur, ownerUid, groupGid)) return null
    }
    return bytes
  } catch {
    return null
  } finally {
    await file?.close().catch(() => {})
    for (let i = openedDirs.length - 1; i >= 0; i--) {
      await openedDirs[i].handle.close().catch(() => {})
    }
  }
}

// Atomically write a shared file beside the target, explicitly setting group and mode 0640
// (safe under umask 077), syncing the file, renaming into place, and syncing the directory.
export async function writeSharedFile(dir, filename, bytes, { ownerUid, groupGid, fs = defaultFs }) {
  if (!validEntryName(filename) || (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array))) return false
  let openedDir
  let tmpPath = null
  let tmpHandle = null
  let renamed = false
  try {
    openedDir = await openVerifiedDir(dir, ownerUid, groupGid, fs)
    if (!openedDir) return false
    const target = join(openedDir.path, filename)
    tmpPath = join(openedDir.path, '.' + filename + '.' + randomBytes(8).toString('hex') + '.tmp')
    tmpHandle = await fs.open(tmpPath, WRITE_TMP_FLAGS, 0o600)
    await tmpHandle.chown(ownerUid, groupGid)
    await tmpHandle.chmod(SHARED_FILE_MODE)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await tmpHandle.write(bytes, offset, bytes.byteLength - offset, offset)
      if (bytesWritten <= 0) return false
      offset += bytesWritten
    }
    await tmpHandle.sync()
    const stat = await tmpHandle.stat()
    if (!safeFileStat(stat, ownerUid, groupGid, Math.max(1, bytes.byteLength))) return false
    await tmpHandle.close()
    tmpHandle = null
    const curDir = await fs.lstat(openedDir.path)
    if (!sameNode(curDir, openedDir.stat) || !safeDirStat(curDir, ownerUid, groupGid)) return false
    await fs.rename(tmpPath, target)
    renamed = true
    await openedDir.handle.sync()
    return true
  } catch {
    return false
  } finally {
    await tmpHandle?.close().catch(() => {})
    if (tmpPath && !renamed) await fs.unlink(tmpPath).catch(() => {})
    await openedDir?.handle.close().catch(() => {})
  }
}

// Safely remove a shared file from a verified shared directory. Missing target counts as cleared.
export async function removeSharedFile(dir, filename, { ownerUid, groupGid, fs = defaultFs }) {
  if (!validEntryName(filename)) return false
  let openedDir
  try {
    openedDir = await openVerifiedDir(dir, ownerUid, groupGid, fs)
    if (!openedDir) return false
    const target = join(openedDir.path, filename)
    let info
    try {
      info = await fs.lstat(target)
    } catch (error) {
      return error?.code === 'ENOENT'
    }
    if (!info.isFile() || info.uid !== ownerUid) return false
    const curDir = await fs.lstat(openedDir.path)
    if (!sameNode(curDir, openedDir.stat) || !safeDirStat(curDir, ownerUid, groupGid)) return false
    try {
      await fs.unlink(target)
    } catch (error) {
      if (error?.code !== 'ENOENT') return false
    }
    await openedDir.handle.sync()
    return true
  } catch {
    return false
  } finally {
    await openedDir?.handle.close().catch(() => {})
  }
}

const MANIFEST_READ_TIMEOUT_MS = 2000
const PHOTO_READ_TIMEOUT_MS = 5000
const MAX_INFLIGHT_READS = 2

// At most two reads at a time, and none while one is stuck. Gives null when it can't read in time.
export function createReadLimiter(limitMs, schedule, cancel) {
  let inFlight = 0
  let stuck = 0
  return function run(fn) {
    if (stuck > 0 || inFlight >= MAX_INFLIGHT_READS) return Promise.resolve(null)
    inFlight++
    let timedOut = false
    let settled = false
    return new Promise(resolve => {
      const timer = schedule(() => {
        if (settled) return
        timedOut = true
        settled = true
        stuck++
        resolve(null)
      }, limitMs)
      timer?.unref?.()
      Promise.resolve().then(fn).then(
        value => {
          inFlight--
          if (timedOut) {
            stuck--
            return
          }
          if (settled) return
          settled = true
          cancel(timer)
          resolve(value)
        },
        () => {
          inFlight--
          if (timedOut) {
            stuck--
            return
          }
          if (settled) return
          settled = true
          cancel(timer)
          resolve(null)
        }
      )
    })
  }
}

// Published-set reader used by the TV host on every heartbeat and every photo request.
// Anything missing, malformed, unsafe or timed out returns null ("no photos").
export function createPublishedReader({
  dir, ownerUid, groupGid, fs = defaultFs,
  manifestTimeoutMs = MANIFEST_READ_TIMEOUT_MS, photoTimeoutMs = PHOTO_READ_TIMEOUT_MS,
  schedule = setTimeout, cancel = clearTimeout
}) {
  const valid = validDirPath(dir) && validId(ownerUid) && validId(groupGid)
  const root = valid ? resolve(dir) : null
  const photosDir = root ? join(root, PHOTOS_SUBDIR) : null
  const limitManifest = createReadLimiter(manifestTimeoutMs, schedule, cancel)
  const limitPhoto = createReadLimiter(photoTimeoutMs, schedule, cancel)
  return Object.freeze({
    readManifest() {
      if (!valid) return Promise.resolve(null)
      return limitManifest(async () => {
        const bytes = await readSharedFile([root], MANIFEST_FILENAME, {
          ownerUid, groupGid, maxBytes: MAX_MANIFEST_BYTES, fs
        })
        return bytes ? parseManifest(bytes) : null
      })
    },
    readPhoto(id) {
      if (!valid || !isPhotoId(id)) return Promise.resolve(null)
      return limitPhoto(async () => {
        const bytes = await readSharedFile([root, photosDir], id + '.jpg', {
          ownerUid, groupGid, maxBytes: MAX_PHOTO_BYTES, fs
        })
        return bytes && isJpeg(bytes) ? bytes : null
      })
    }
  })
}

// Best-effort atomic writer for status/now.json ("On TV now").
// Keeps at most one write in progress and one pending (latest wins), never blocks callers.
export function createNowStatusWriter({ dir, ownerUid = process.geteuid?.(), groupGid, fs = defaultFs }) {
  const valid = validDirPath(dir) && validId(ownerUid) && validId(groupGid)
  let active = false
  let pending = null
  let idle = Promise.resolve()
  let resolveIdle = null

  function pump() {
    if (active || !pending) return
    active = true
    const work = pending
    pending = null
    Promise.resolve().then(work).catch(() => false).finally(() => {
      active = false
      if (pending) {
        pump()
      } else if (resolveIdle) {
        const done = resolveIdle
        resolveIdle = null
        done()
      }
    })
  }

  function schedule(work) {
    pending = work
    if (!resolveIdle) {
      idle = new Promise(resolve => { resolveIdle = resolve })
    }
    pump()
  }

  return Object.freeze({
    update(setId, photos, updatedAt, front) {
      if (!valid || !isSetId(setId) || !Array.isArray(photos) || photos.length === 0) {
        this.clear()
        return
      }
      let bytes
      try {
        bytes = serializeNowStatus({ setId, photos: photos.slice(-2), updatedAt, front })
      } catch {
        return
      }
      schedule(() => writeSharedFile(dir, NOW_FILENAME, bytes, { ownerUid, groupGid, fs }))
    },
    clear() {
      if (!valid) return
      schedule(() => removeSharedFile(dir, NOW_FILENAME, { ownerUid, groupGid, fs }))
    },
    flush() {
      return idle
    }
  })
}

export const PHOTO_ORDER_FILENAME = 'PhotoOrder.json'
// Room for a full set of 5,000 IDs plus the resting ones.
const MAX_ORDER_BYTES = 256 * 1024
const MAX_RESTING = 50
const ORDER_SAVE_MS = 30000

// Picks each photo so that every one is shown before any repeats, across page loads and sessions.
// Remembers only the IDs shown this round. What is left is worked out from the live set each time,
// so added photos join the round and removed ones are never picked. When none are left a new round
// starts, and the last photos of the old round wait until as many others have been shown.
// Given a private directory (0700, own account), the round also survives a restart. The file is
// written at most every 30 seconds and on flush. A missing, damaged or unwritable file only costs
// that memory: next() never waits for the disk, and a failed save is tried again later.
export function createPhotoOrder({
  dir, random = Math.random, fs = defaultFs, saveMs = ORDER_SAVE_MS, schedule = setTimeout, cancel = clearTimeout
} = {}) {
  const shown = new Set()
  const failed = new Set()
  let resting = []
  let dirty = false, timer = null, saving = null
  const owner = process.geteuid?.()
  const kept = validDirPath(dir) && validId(owner)
  const target = kept ? join(resolve(dir), PHOTO_ORDER_FILENAME) : null
  const ready = kept ? load().catch(() => {}) : Promise.resolve()

  async function openDir() {
    if (await fs.realpath(dir) !== resolve(dir)) throw Error()
    const handle = await fs.open(resolve(dir), DIR_FLAGS)
    try {
      const stat = await handle.stat()
      if (!stat.isDirectory() || stat.uid !== owner || (stat.mode & 0o7777) !== 0o700) throw Error()
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async function load() {
    const folder = await openDir()
    let file
    try {
      file = await fs.open(target, READ_FLAGS)
      const stat = await file.stat()
      if (!stat.isFile() || stat.uid !== owner || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1) return
      const bytes = await readBounded(file, MAX_ORDER_BYTES)
      const saved = bytes && JSON.parse(bytes.toString('utf8'))
      if (saved?.v !== 1 || ![saved.shown, saved.resting].every(ids => Array.isArray(ids) && ids.every(isPhotoId))) return
      // A photo can be shown before a slow read finishes. Keep both, oldest first.
      const early = [...shown]
      shown.clear()
      for (const id of [...saved.shown.slice(-MAX_PHOTOS), ...early]) {
        shown.delete(id)
        shown.add(id)
      }
      if (!resting.length) resting = saved.resting.slice(-MAX_RESTING)
    } finally {
      await file?.close().catch(() => {})
      await folder.close().catch(() => {})
    }
  }

  async function write() {
    const bytes = JSON.stringify({ v: 1, shown: [...shown], resting })
    const folder = await openDir()
    // The same steps as writeSharedFile, with private modes.
    const tmp = join(resolve(dir), '.' + PHOTO_ORDER_FILENAME + '.' + randomBytes(8).toString('hex') + '.tmp')
    let renamed = false
    try {
      const file = await fs.open(tmp, WRITE_TMP_FLAGS, 0o600)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      await fs.rename(tmp, target)
      renamed = true
      await folder.sync()
    } finally {
      if (!renamed) await fs.unlink(tmp).catch(() => {})
      await folder.close().catch(() => {})
    }
  }

  function changed() {
    if (!kept) return
    dirty = true
    if (timer !== null) return
    timer = schedule(save, saveMs)
    timer?.unref?.()
  }

  async function save() {
    cancel(timer)
    timer = null
    await ready
    if (saving || !dirty) return saving
    dirty = false
    saving = write().catch(() => { dirty = true }).then(() => {
      saving = null
      if (dirty) changed()
    })
    return saving
  }

  const without = (ids, avoid) => {
    const rest = ids.filter(id => !avoid.has(id))
    return rest.length ? rest : ids
  }

  return Object.freeze({
    // `busy` holds photos already being read for another request. `front` is on screen now, and doesn't come
    // right after itself while there is another one left.
    next(photos, busy = new Set(), front = null) {
      if (!photos.length) return undefined
      const current = new Set(photos)
      // Removed photos stay remembered in case they return, but never past the size of a full set.
      if (shown.size >= MAX_PHOTOS) for (const id of shown) if (!current.has(id)) shown.delete(id)
      let left = photos.filter(id => !shown.has(id) && !busy.has(id))
      if (!left.length) {
        const round = [...shown].filter(id => current.has(id))
        resting = round.slice(round.length - Math.min(MAX_RESTING, Math.floor(photos.length / 2)))
        shown.clear()
        failed.clear()
        left = without(photos, busy)
        changed()
      }
      // The photo shown longest ago rests least, so each one waits for the same number of others.
      const pool = without(without(without(left, failed), new Set(resting.slice(shown.size))), new Set([front]))
      return pool[Math.floor(random() * pool.length)]
    },
    // True if that was news.
    shown(id) {
      if (shown.has(id)) return false
      shown.add(id)
      if (shown.size > MAX_PHOTOS) shown.delete(shown.values().next().value)
      changed()
      return true
    },
    // What was on screen this round, and the last of the round before, oldest first.
    earlier: () => [...new Set([...resting, ...shown])].filter(id => !failed.has(id)),
    // An unreadable photo gets one more try at the end of the round, then sits the round out.
    failed(id) {
      if (failed.has(id)) this.shown(id)
      else failed.add(id)
    },
    // Counted as shown because the page went on, and then the page said that it never came up.
    missed(id) {
      if (shown.delete(id)) changed()
      this.failed(id)
    },
    // Saves now. A stuck disk never holds up a stop for longer than the limit.
    async flush(limitMs = 1000) {
      let wait
      const late = new Promise(done => { wait = setTimeout(done, limitMs) })
      await Promise.race([save().then(() => dirty ? save() : undefined), late])
      clearTimeout(wait)
    }
  })
}
