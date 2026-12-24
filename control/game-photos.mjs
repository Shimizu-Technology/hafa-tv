import { createHash, randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import {
  GAME_KINDS, GAME_LIST_FILENAME, GAME_LIST_LIFE_MS, GAME_PHOTO_WIDTHS, gamePhotoFile, gamePhotoWidths, isGameYear,
  MAX_GAME_LIST_BYTES, MAX_GAME_PHOTOS, normalizeGameName, parseGameList, serializeGameList
} from '../games-photos.mjs'
import { SHARED_DIR_MODE, SHARED_FILE_MODE } from '../published-manifest.mjs'
import { checkJpegOutput } from './convert.mjs'
import { ControlError } from './devices.mjs'
import { atomicPhotoFile, directory, discardFile, readPhotoFile, syncDirectory } from './photo-files.mjs'

const CHECK_EVERY_MS = 5_000
const RETRY_MS = [30_000, 120_000, 600_000]
const MANAGED = /^(?:\.(?:[0-9a-f]{32}-[0-4]\.jpg|list\.json)\.[0-9a-f]{16}\.tmp|[0-9a-f]{32}-[0-4]\.jpg|list\.json)$/
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const guamYear = time => new Date(time + 10 * 60 * 60_000).getUTCFullYear()

// Both settings or neither, and never inside the folders that hold the whole library.
export function validGamePhotosConfig({ gamePhotosDir: dir, gamePhotosGid: gid, publishedDir, statusDir, state }) {
  if (dir === undefined && gid === undefined) return true
  if (typeof dir !== 'string' || !isAbsolute(dir) || !publishedDir ||
      !Number.isInteger(gid) || gid < 0 || gid >= 0xffffffff) return false
  const inside = (parent, child) => {
    const path = relative(parent, child)
    return !isAbsolute(path) && path.split('/')[0] !== '..'
  }
  return [publishedDir, statusDir, state].every(other => !other || (!inside(other, dir) && !inside(dir, other)))
}

export function createGamePhotoTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS game_photos (
      photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('person', 'place', 'event')),
      name TEXT NOT NULL,
      year INTEGER,
      version INTEGER NOT NULL CHECK (version >= 1)
    ) STRICT;
  `)
}

/**
 * Which photos the games may use, and the folder the game server reads them from.
 *
 * The rows are the truth. settle() makes the folder match them, however far an earlier attempt got:
 * the list first when a photo leaves, its files first when one arrives. It runs after every change
 * and every few seconds. Checking a row and writing for it happen in one turn, so a photo can't be
 * hidden in between.
 */
export function gamePhotoStore(db, { gamePhotosDir: dir, gamePhotosGid: gid }, {
  now, photoStatus, photoPath, convert, hasFreeSpace = () => true, report = () => {}, checkpoint = () => {}
}) {
  createGamePhotoTable(db)
  const rows = db.prepare('SELECT photo, id, kind, name, year, version FROM game_photos ORDER BY id')
  const byPhoto = db.prepare('SELECT photo, id, kind, name, year, version FROM game_photos WHERE photo = ?')
  const count = db.prepare('SELECT COUNT(*) AS count FROM game_photos')
  const insert = db.prepare('INSERT INTO game_photos (photo, id, kind, name, year, version) VALUES (?, ?, ?, ?, ?, 1)')
  const update = db.prepare('UPDATE game_photos SET kind = ?, name = ?, year = ?, version = version + 1 WHERE photo = ?')
  const remove = db.prepare('DELETE FROM game_photos WHERE photo = ?')
  const event = db.prepare('INSERT INTO events(actor, action, photo, created) VALUES (?, ?, ?, ?)')
  const takenRows = db.prepare('SELECT photo, MIN(taken) AS taken FROM review_items WHERE photo IS NOT NULL AND taken IS NOT NULL GROUP BY photo')

  const enabled = dir !== undefined
  const uid = process.geteuid()
  const shared = { uid, gid, permissions: SHARED_FILE_MODE }
  const stopped = new AbortController()
  const made = new Map() // Game ID to its five sizes, once all five files are in the folder.
  const failures = new Map()
  let unchecked = [] // Photos from the last run whose files haven't been read again yet.
  let list = null // What list.json says now.
  let rewrite = false
  let healthy = true
  let checkedAt = null
  let changed = false
  let working = null

  // Only photos the TV may play: shown, in a chosen album if there are any, and with a good file.
  const usable = () => rows.all().filter(row => photoStatus(row.photo)?.plays)

  function putList(next) {
    atomicPhotoFile(dir, GAME_LIST_FILENAME, serializeGameList(next), shared, () => {
      list = next
      checkpoint('list-renamed')
    })
  }

  function dropList() {
    discardFile(join(dir, GAME_LIST_FILENAME))
    list = null
    checkpoint('list-removed')
    syncDirectory(dir)
  }

  // Takes photos that may no longer be used out of the list. If the smaller list can't be written,
  // for example on a full disk, the whole list goes. This never stops someone from hiding a photo.
  function withdraw() {
    if (!list) return
    const allowed = new Set(usable().map(({ id }) => id))
    const photos = list.photos.filter(({ id }) => allowed.has(id))
    if (photos.length === list.photos.length) return
    try {
      if (photos.length) putList({ until: list.until, photos })
      else dropList()
    } catch {
      rewrite = true
      try { dropList() } catch { unhealthy() }
    }
  }

  function unhealthy() {
    if (healthy) report('controlGamePhotosFailed')
    healthy = false
  }

  function updateList(photos) {
    if (!photos.length) {
      if (list || rewrite) dropList()
      return
    }
    const time = now()
    const left = list ? list.until - time : 0
    const fresh = left > GAME_LIST_LIFE_MS / 2 && left <= GAME_LIST_LIFE_MS
    if (fresh && !rewrite && JSON.stringify(list.photos) === JSON.stringify(photos)) return
    putList({ until: time + GAME_LIST_LIFE_MS, photos })
  }

  function cleanup(names) {
    const keep = new Set([...made.keys()].flatMap(id => GAME_PHOTO_WIDTHS.map((_, step) => gamePhotoFile(id, step))))
    if (list) keep.add(GAME_LIST_FILENAME)
    const leftover = names.filter(name => MANAGED.test(name) && !keep.has(name))
    for (const name of leftover) {
      discardFile(join(dir, name))
      checkpoint('file-removed')
    }
    if (leftover.length) syncDirectory(dir)
  }

  function settle() {
    if (!enabled) return
    checkedAt = now()
    try {
      const wanted = usable()
      const ids = new Set(wanted.map(({ id }) => id))
      for (const known of [made, failures]) {
        for (const id of known.keys()) if (!ids.has(id)) known.delete(id)
      }
      directory(dir, SHARED_DIR_MODE, uid, gid)
      const names = readdirSync(dir)
      const present = new Set(names)
      for (const id of made.keys()) {
        if (!GAME_PHOTO_WIDTHS.every((_, step) => present.has(gamePhotoFile(id, step)))) made.delete(id)
      }
      updateList(wanted.filter(({ id }) => made.has(id))
        .map(({ id, kind, name, year }) => ({ id, kind, name, year, sizes: made.get(id) })))
      cleanup(names)
      rewrite = false
      healthy = true
    } catch {
      rewrite = true
      unhealthy()
      try { withdraw() } catch { /* The next check tries again, and the list runs out by itself. */ }
      return
    }
    if (convert && !working && !stopped.signal.aborted) {
      working = work().catch(unhealthy).finally(() => { working = null })
    }
  }

  function goodFiles(id, sizes) {
    return sizes.every((size, step) => {
      const bytes = readPhotoFile(join(dir, gamePhotoFile(id, step)), shared)
      return bytes?.length === size.bytes && sha256(bytes) === size.sha256
    })
  }

  // The last check before a picture goes to the games: only what the converter draws, in exactly the
  // widths that keep the first four blurred, and nothing hidden inside.
  function checkPictures(pictures) {
    if (!Array.isArray(pictures) || pictures.length !== GAME_PHOTO_WIDTHS.length) return null
    const widths = gamePhotoWidths(checkJpegOutput(pictures.at(-1)).width)
    const sizes = []
    for (const [step, bytes] of pictures.entries()) {
      const { ok, width, height } = checkJpegOutput(bytes)
      if (!ok || width > GAME_PHOTO_WIDTHS[step] || width !== widths[step]) return null
      sizes.push({ width, height, bytes: bytes.length, sha256: sha256(bytes) })
    }
    return sizes
  }

  // Returns false if it should be tried again later.
  function save(id, pictures) {
    if (!usable().some(row => row.id === id)) return true // Hidden, deleted or taken out meanwhile.
    const sizes = checkPictures(pictures)
    if (!sizes) return false
    try {
      directory(dir, SHARED_DIR_MODE, uid, gid)
      for (const [step, bytes] of pictures.entries()) {
        atomicPhotoFile(dir, gamePhotoFile(id, step), bytes, shared)
        checkpoint('file-written')
      }
      made.set(id, sizes)
    } catch {
      settle() // Removes what was written.
      return false
    }
    settle()
    return true
  }

  async function work() {
    while (unchecked.length) {
      await yieldTurn()
      if (stopped.signal.aborted) return
      const id = unchecked.pop()
      if (!made.has(id) || goodFiles(id, made.get(id))) continue
      made.delete(id)
      settle()
    }
    for (;;) {
      const time = now()
      const next = usable().find(({ id }) => !made.has(id) && !(failures.get(id)?.retryAt > time))
      if (!next) return
      const result = hasFreeSpace() ? await convert(photoPath(next.photo), { signal: stopped.signal }) : null
      if (stopped.signal.aborted) return
      if (result?.ok && save(next.id, result.pictures)) {
        failures.delete(next.id)
        continue
      }
      const tries = failures.get(next.id)?.tries ?? 0
      failures.set(next.id, { tries: tries + 1, retryAt: now() + RETRY_MS[Math.min(tries, RETRY_MS.length - 1)] })
    }
  }

  function view(row) {
    if (!row) return null
    const { photo, id, kind, name, year, version } = row
    const state = !photoStatus(photo)?.plays ? 'resting' : made.has(id) ? 'ready'
      : !convert || !healthy || failures.has(id) ? 'stuck' : 'preparing'
    return { kind, name, year, version, state }
  }

  function requireRow(photo, version, least) {
    if (!enabled) throw new ControlError(503, 'game-photos-unavailable')
    if (!Number.isSafeInteger(version) || version < least) throw new ControlError(400, 'invalid-version')
    const row = byPhoto.get(photo)
    if ((row?.version ?? 0) !== version) throw new ControlError(409, 'game-photo-changed', { current: view(row) })
    return row
  }

  return {
    enabled,
    start() {
      if (!enabled) return
      const bytes = readPhotoFile(join(dir, GAME_LIST_FILENAME), { ...shared, limit: MAX_GAME_LIST_BYTES })
      list = bytes && parseGameList(bytes)
      for (const { id, sizes } of list?.photos ?? []) made.set(id, sizes)
      unchecked = [...made.keys()]
      settle()
    },
    begin() { changed = false },
    get changed() { return changed },
    withdraw,
    settle,
    maintain() {
      if (enabled && (checkedAt === null || Math.abs(now() - checkedAt) >= CHECK_EVERY_MS)) settle()
    },
    async close() {
      stopped.abort()
      await working
    },
    marks: () => new Map(rows.all().map(row => [row.photo, view(row)])),
    takenYears: () => new Map(takenRows.all().map(({ photo, taken }) => [photo, new Date(taken).getUTCFullYear()])
      .filter(([, year]) => isGameYear(year) && year <= guamYear(now()))),
    use(photo, { version, kind, name: rawName, year }, actor) {
      const row = requireRow(photo, version, 0)
      const name = normalizeGameName(rawName)
      if (!GAME_KINDS.includes(kind)) throw new ControlError(400, 'invalid-game-kind')
      if (name === null) throw new ControlError(400, 'invalid-game-name')
      if (year !== null && (!isGameYear(year) || year > guamYear(now()))) throw new ControlError(400, 'invalid-game-year')
      if (photoStatus(photo)?.state !== 'shown') throw new ControlError(409, 'photo-not-shown', { current: view(row) })
      if (row) update.run(kind, name, year, photo)
      else {
        if (count.get().count >= MAX_GAME_PHOTOS) throw new ControlError(409, 'too-many-game-photos', { current: null })
        insert.run(photo, randomBytes(16).toString('hex'), kind, name, year)
      }
      event.run(actor, row ? 'game-photo-edit' : 'game-photo-use', photo, now())
      changed = true
      return { id: photo, game: view(byPhoto.get(photo)) }
    },
    stopUsing(photo, version, actor) {
      requireRow(photo, version, 1)
      remove.run(photo)
      event.run(actor, 'game-photo-remove', photo, now())
      changed = true
      return { id: photo, game: null }
    }
  }
}
