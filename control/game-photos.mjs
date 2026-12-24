import { createHash, randomBytes, randomInt } from 'node:crypto'
import { closeSync, constants, fsyncSync, openSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { gameNameKey } from '../game-names.mjs'
import {
  GAME_KINDS, GAME_LIST_FILENAME, GAME_LIST_LIFE_MS, GAME_PHOTO_SIDES, gamePhotoFile, gamePhotoSides, isGameYear,
  MAX_GAME_LIST_BYTES, MAX_GAME_PHOTOS, normalizeGameName, parseGameList, serializeGameList
} from '../games-photos.mjs'
import { SHARED_DIR_MODE, SHARED_FILE_MODE } from '../published-manifest.mjs'
import { checkJpegOutput } from './convert.mjs'
import { ControlError } from './devices.mjs'
import { atomicPhotoFile, directory, discardFile, ownDirectory, readPhotoFile, syncDirectory } from './photo-files.mjs'

const CHECK_EVERY_MS = 5_000
const RETRY_MS = [30_000, 120_000, 600_000]
const MANAGED = /^(?:\.(?:[0-9a-f]{32}-[0-4]\.jpg|list\.json)\.[0-9a-f]{16}\.tmp|[0-9a-f]{32}-[0-4]\.jpg|list\.json)$/
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const guamYear = time => new Date(time + 10 * 60 * 60_000).getUTCFullYear()

// Both settings or neither, never inside the folders that hold the whole library, and never with the
// library's own group: everyone who may read the library could then read the names and years.
export function validGamePhotosConfig({ gamePhotosDir: dir, gamePhotosGid: gid, publishedDir, statusDir, state, sharedGid }) {
  if (dir === undefined && gid === undefined) return true
  if (typeof dir !== 'string' || !isAbsolute(dir) || !publishedDir ||
      !Number.isInteger(gid) || gid < 0 || gid >= 0xffffffff || gid === sharedGid) return false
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
      version INTEGER NOT NULL CHECK (version >= 1),
      source TEXT -- The file its pictures are drawn from: the photo's own, or that of its turn.
    ) STRICT;
    -- An older version of the server deletes and restores photos without knowing this table.
    DELETE FROM game_photos WHERE photo IN (SELECT id FROM photos WHERE state = 'deleted') OR photo IN (
      SELECT photo FROM events GROUP BY photo HAVING MAX(CASE WHEN action = 'delete' THEN id END) >
        COALESCE(MAX(CASE WHEN action IN ('game-photo-use', 'game-photo-edit') THEN id END), 0)
    );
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
  now, photoStatus, photoFile, photoPath, convert, hasFreeSpace = () => true, report = () => {}, checkpoint = () => {}
}) {
  createGamePhotoTable(db)
  const rows = db.prepare('SELECT photo, id, kind, name, year, version, source FROM game_photos ORDER BY id')
  const byPhoto = db.prepare('SELECT photo, id, kind, name, year, version FROM game_photos WHERE photo = ?')
  const count = db.prepare('SELECT COUNT(*) AS count FROM game_photos')
  const insert = db.prepare('INSERT INTO game_photos (photo, id, kind, name, year, version, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const respell = db.prepare('UPDATE game_photos SET name = ?, version = version + 1 WHERE photo = ?')
  const update = db.prepare('UPDATE game_photos SET kind = ?, name = ?, year = ?, version = version + 1 WHERE photo = ?')
  const redraw = db.prepare('UPDATE game_photos SET id = ?, source = ? WHERE photo = ?')
  const remove = db.prepare('DELETE FROM game_photos WHERE photo = ?')
  const event = db.prepare('INSERT INTO events(actor, action, photo, created) VALUES (?, ?, ?, ?)')
  const takenRows = db.prepare('SELECT photo, MIN(taken) AS taken FROM review_items WHERE photo IS NOT NULL AND taken IS NOT NULL GROUP BY photo')

  const enabled = dir !== undefined
  const uid = process.geteuid()
  const shared = { uid, gid, permissions: SHARED_FILE_MODE }
  const stopped = new AbortController()
  const made = new Map() // Game ID to its five sizes, while all five files are in the folder.
  const failures = new Map()
  let unchecked = [] // Photos from the last run whose files haven't been read again yet.
  let list = null // What list.json says now, or null when the games can't read one.
  let rewrite = false // The last attempt failed, perhaps halfway.
  let healthy = true
  let leftBehind = false // Pictures the games may not have are still in the folder.
  let checkedAt = null
  let changed = false
  let working = null

  const newId = () => randomBytes(16).toString('hex')

  // Only photos the TV may play: shown, in a chosen album if there are any, and with a good file.
  const playing = () => rows.all().filter(row => photoStatus(row.photo)?.plays)
  const upToDate = row => row.source === photoFile(row.photo)

  // The same without photos that were turned after their pictures were drawn, here or by an older version.
  const usable = () => playing().filter(upToDate)

  // Those get a new ID, so the old pictures leave at once, also ones being drawn just now.
  function renewTurned() {
    for (const row of playing()) if (!upToDate(row)) redraw.run(newId(), photoFile(row.photo), row.photo)
  }

  // What the games may be told now: the one answer to which photos, under which name and year.
  const allowed = () => usable().filter(({ id }) => made.has(id))
    .map(({ id, kind, name, year }) => ({ id, kind, name, year, sizes: made.get(id) }))

  const listed = () => new Set(list?.photos.map(photo => JSON.stringify(photo)))

  // The same, but nothing once the list ran out, because the reader refuses it then.
  function inGamesNow() {
    const left = list ? list.until - now() : 0
    return left > 0 && left <= GAME_LIST_LIFE_MS ? listed() : new Set()
  }

  // Does the list hold a photo, name or year that it may not? Only a broken disk leaves it that way.
  function listBehind() {
    if (!list) return false
    const may = new Set(allowed().map(photo => JSON.stringify(photo)))
    return [...listed()].some(photo => !may.has(photo))
  }

  const behind = () => leftBehind || listBehind()

  function dropList() {
    const path = join(dir, GAME_LIST_FILENAME)
    try { discardFile(path) } catch {
      // Not even that. A list with nothing in it is unreadable, and so are no photos.
      const fd = openSync(path, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try { fsyncSync(fd) } finally { closeSync(fd) }
    }
    list = null
    checkpoint('list-removed')
    syncDirectory(dir)
  }

  function putList(photos) {
    if (!photos.length) {
      if (list || rewrite) dropList()
      return
    }
    const time = now()
    const left = list ? list.until - time : 0
    const fresh = left > GAME_LIST_LIFE_MS / 2 && left <= GAME_LIST_LIFE_MS
    if (fresh && !rewrite && JSON.stringify(list.photos) === JSON.stringify(photos)) return
    const next = { until: time + GAME_LIST_LIFE_MS, photos }
    atomicPhotoFile(dir, GAME_LIST_FILENAME, serializeGameList(next), shared, () => {
      list = next
      checkpoint('list-renamed')
    })
  }

  // If the right list can't be written, for example on a full disk, a wrong one doesn't stay.
  function updateList() {
    try {
      directory(dir, SHARED_DIR_MODE, uid, gid)
      putList(allowed())
    } catch (error) {
      rewrite = true
      if (listBehind()) dropList()
      throw error
    }
  }

  // Before a change is saved. A broken folder never stops someone from hiding a photo.
  function withdraw() {
    if (!enabled) return
    try { updateList() } catch { unhealthy() }
  }

  function unhealthy() {
    if (healthy) report('controlGamePhotosFailed')
    healthy = false
  }

  function cleanup() {
    const keep = new Set([...made.keys()].flatMap(id => GAME_PHOTO_SIDES.map((_, step) => gamePhotoFile(id, step))))
    if (list) keep.add(GAME_LIST_FILENAME)
    const leftovers = () => readdirSync(dir).filter(name => MANAGED.test(name) && !keep.has(name))
    const pictures = names => names.some(name => name.includes('.jpg'))
    let left
    try { left = leftovers() } catch (error) {
      leftBehind = error.code !== 'ENOENT' // Nobody can say what's in there.
      throw error
    }
    leftBehind = pictures(left)
    ownDirectory(dir, uid) // With a wrong mode or group nothing is written, but files still go.
    if (!left.length) return
    let failure = null
    for (const name of left) {
      try { discardFile(join(dir, name)) } catch (error) { failure = error } // The others still go.
      checkpoint('file-removed')
    }
    leftBehind = pictures(leftovers())
    syncDirectory(dir)
    if (failure) throw failure
  }

  function settle() {
    if (!enabled) return
    checkedAt = now()
    // Each step runs even if the one before it failed: a full disk doesn't keep a deleted photo's files.
    let failed = false
    const attempt = step => { try { step() } catch { failed = true } }
    attempt(renewTurned)
    const ids = new Set(usable().map(({ id }) => id))
    for (const known of [made, failures]) {
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id)
    }
    attempt(() => {
      const present = new Set(readdirSync(dir))
      for (const id of made.keys()) {
        if (!GAME_PHOTO_SIDES.every((_, step) => present.has(gamePhotoFile(id, step)))) made.delete(id)
      }
    })
    attempt(updateList)
    attempt(cleanup)
    if (failed) return unhealthy()
    rewrite = false
    healthy = true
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
  // sizes that keep the first four blurred, and nothing hidden inside.
  function checkPictures(pictures) {
    if (!Array.isArray(pictures) || pictures.length !== GAME_PHOTO_SIDES.length) return null
    const longest = ({ width, height }) => Math.max(width, height)
    const sides = gamePhotoSides(longest(checkJpegOutput(pictures.at(-1))))
    const sizes = []
    for (const [step, bytes] of pictures.entries()) {
      const { ok, width, height } = checkJpegOutput(bytes)
      if (!ok || longest({ width, height }) !== sides[step]) return null
      sizes.push({ width, height, bytes: bytes.length, sha256: sha256(bytes) })
    }
    return sizes
  }

  // Returns false if it should be tried again later.
  function save(id, pictures) {
    // Hidden, deleted or taken out meanwhile. Its pictures mustn't touch the folder, not even briefly.
    if (!usable().some(row => row.id === id)) return true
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
      const waits = id => {
        const left = failures.get(id)?.retryAt - time
        return left > 0 && left <= RETRY_MS.at(-1) // More than that means the clock was set back.
      }
      const next = usable().find(({ id }) => !made.has(id) && !waits(id))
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

  function view(row, inGames = inGamesNow()) {
    if (!row) return null
    const { photo, id, kind, name, year, version } = row
    const ready = made.has(id) && inGames.has(JSON.stringify({ id, kind, name, year, sizes: made.get(id) }))
    const state = !photoStatus(photo)?.plays ? 'resting' : ready ? 'ready'
      : !convert || !healthy || failures.has(id) ? 'stuck' : 'preparing'
    return { kind, name, year, version, state }
  }

  // The reply reads `gamesBehind` when it's sent, so after the folder was updated for this change.
  const reply = (photo, game) => ({ id: photo, game, get gamesBehind() { return behind() || undefined } })

  function requireRow(photo, version, least) {
    if (!enabled) throw new ControlError(503, 'game-photos-unavailable')
    if (!Number.isSafeInteger(version) || version < least) throw new ControlError(400, 'invalid-version')
    const row = byPhoto.get(photo)
    if ((row?.version ?? 0) !== version) {
      throw new ControlError(409, 'game-photo-changed', { current: view(row), gamesBehind: behind() || undefined })
    }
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
    marks() {
      const inGames = inGamesNow()
      return new Map(rows.all().map(row => [row.photo, view(row, inGames)]))
    },
    behind: () => enabled && behind(),
    // Deleting a photo ends its place in the games. If the photo comes back, somebody chooses it again.
    forget(photo) {
      if (remove.run(photo).changes) changed = true
    },
    takenYears: () => new Map(takenRows.all().map(({ photo, taken }) => [photo, new Date(taken).getUTCFullYear()])
      .filter(([, year]) => isGameYear(year) && year <= guamYear(now()))),
    use(photo, { version, kind, name: rawName, year }, actor) {
      const row = requireRow(photo, version, 0)
      let name = normalizeGameName(rawName)
      if (!GAME_KINDS.includes(kind)) throw new ControlError(400, 'invalid-game-kind')
      if (name === null) throw new ControlError(400, 'invalid-game-name')
      if (year !== null && (!isGameYear(year) || year > guamYear(now()))) throw new ControlError(400, 'invalid-game-year')
      if (photoStatus(photo)?.state !== 'shown') throw new ControlError(409, 'photo-not-shown', { current: view(row) })
      // Names that differ only in capitals, spaces or punctuation are one, with one spelling. A photo that gets
      // such a name takes the spelling that's there. Writing the same name anew on a photo changes it on all.
      const key = gameNameKey(name)
      const same = rows.all().filter(other => other.photo !== photo && other.kind === kind && gameNameKey(other.name) === key)
      if (row?.kind === kind && gameNameKey(row.name) === key) {
        for (const other of same) if (other.name !== name) respell.run(name, other.photo)
      } else name = same[0]?.name ?? name
      if (row) update.run(kind, name, year, photo)
      else {
        if (count.get().count >= MAX_GAME_PHOTOS) throw new ControlError(409, 'too-many-game-photos', { current: null })
        // A random first version, so an old page can't change a photo that was taken out and added again.
        insert.run(photo, newId(), kind, name, year, randomInt(1, 2 ** 48 - 1), photoFile(photo))
      }
      event.run(actor, row ? 'game-photo-edit' : 'game-photo-use', photo, now())
      changed = true
      return reply(photo, view(byPhoto.get(photo)))
    },
    stopUsing(photo, version, actor) {
      requireRow(photo, version, 1)
      remove.run(photo)
      event.run(actor, 'game-photo-remove', photo, now())
      changed = true
      return reply(photo, null)
    }
  }
}
