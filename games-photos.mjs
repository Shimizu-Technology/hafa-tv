// Family photos an owner chose for the games. The control server writes them to a folder of their
// own (control/game-photos.mjs). The game server reads them with createGamePhotosReader.
//
//   list.json                 which photos there are, each with the size and hash of its five files
//   ID-0.jpg to ID-4.jpg      the same picture, from a blur to sharp, at most 1280 pixels a side
//
// The ID is random and made for the games. It is never the photo's own ID in the library.
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createReadLimiter, readSharedFile } from './published.mjs'
import { isPhotoId, MAX_PHOTO_BYTES } from './published-manifest.mjs'

export const GAME_LIST_FILENAME = 'list.json'
// The longest side of each picture. The first four are blurs people can only guess at.
export const GAME_PHOTO_SIDES = Object.freeze([12, 24, 48, 96, 1280])
export const GAME_KINDS = Object.freeze(['person', 'place', 'event'])
export const MAX_GAME_PHOTOS = 300
export const MAX_GAME_NAME = 30
export const MAX_GAME_LIST_BYTES = 256 * 1024
export const MIN_GAME_YEAR = 1800
const MAX_GAME_YEAR = 2199
// A list is good for ten minutes and the control server keeps renewing it. If that server stops, or
// goes back to a version that doesn't know this folder, hiding a photo no longer changes the list.
// Then the list runs out, and the games have no family photos instead of a hidden one.
export const GAME_LIST_LIFE_MS = 10 * 60_000

const SHA256 = /^[0-9a-f]{64}$/
const VISIBLE = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u
// Nothing that breaks the line, turns it around or can't be seen, so two answers never look the same.
// Emoji need some of those inside. Four accents on one letter is no name either.
const FORBIDDEN = /[\p{Cc}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\u2028\u2029]|\p{M}{4}/u
const EMOJI = /\p{RGI_Emoji}/gv
const utf8 = new TextDecoder('utf-8', { fatal: true })
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max

// The longest sides for one photo. A smaller photo isn't enlarged. Below 288 pixels the first four
// shrink with it, so the fourth is never more than a third of the sharp one and gives no answer away.
export function gamePhotoSides(longestSide) {
  const sharp = Math.min(longestSide, GAME_PHOTO_SIDES.at(-1))
  const full = 3 * GAME_PHOTO_SIDES.at(-2)
  return GAME_PHOTO_SIDES.map((side, step) => step === GAME_PHOTO_SIDES.length - 1 ? sharp
    : Math.max(1, Math.floor(side * Math.min(sharp, full) / full)))
}

export const gamePhotoFile = (id, step) => id + '-' + step + '.jpg'
export const isGameYear = value => integer(value, MIN_GAME_YEAR, MAX_GAME_YEAR)

// One line of 1 to 30 characters with something to see in it. Returns null for anything else.
export function normalizeGameName(raw) {
  if (typeof raw !== 'string' || !raw.isWellFormed() || FORBIDDEN.test(raw.normalize('NFC').replace(EMOJI, '.'))) return null
  const name = raw.normalize('NFC').replace(/\p{White_Space}+/gu, ' ').trim()
  return VISIBLE.test(name) && [...name].length <= MAX_GAME_NAME ? name : null
}

function parseSizes(raw) {
  if (!Array.isArray(raw) || raw.length !== GAME_PHOTO_SIDES.length) return null
  const largest = GAME_PHOTO_SIDES.at(-1)
  if (!raw.every(size => integer(size?.width, 1, largest) && integer(size.height, 1, largest))) return null
  const longest = raw.map(({ width, height }) => Math.max(width, height))
  const sides = gamePhotoSides(longest.at(-1))
  const sizes = []
  for (const [step, size] of raw.entries()) {
    if (longest[step] !== sides[step] || !integer(size.bytes, 1, MAX_PHOTO_BYTES) ||
        typeof size.sha256 !== 'string' || !SHA256.test(size.sha256)) return null
    const { width, height, bytes, sha256 } = size
    sizes.push(Object.freeze({ width, height, bytes, sha256 }))
  }
  return Object.freeze(sizes)
}

function parseList(raw) {
  if (raw?.v !== 1 || !integer(raw.until, 0, Number.MAX_SAFE_INTEGER) ||
      !Array.isArray(raw.photos) || raw.photos.length > MAX_GAME_PHOTOS) return null
  const seen = new Set()
  const photos = []
  for (const photo of raw.photos) {
    const sizes = parseSizes(photo?.sizes)
    if (!sizes || !isPhotoId(photo.id) || seen.has(photo.id) || !GAME_KINDS.includes(photo.kind) ||
        typeof photo.name !== 'string' || normalizeGameName(photo.name) !== photo.name || (photo.year !== null && !isGameYear(photo.year))) return null
    const { id, kind, name, year } = photo
    seen.add(id)
    photos.push(Object.freeze({ id, kind, name, year, sizes }))
  }
  return Object.freeze({ until: raw.until, photos: Object.freeze(photos) })
}

// Returns { until, photos }, or null if anything at all is wrong with it.
export function parseGameList(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_GAME_LIST_BYTES) return null
  try { return parseList(JSON.parse(utf8.decode(bytes))) } catch { return null }
}

export function serializeGameList({ until, photos }) {
  const list = parseList({ v: 1, until, photos })
  if (!list) throw new TypeError('invalid-game-list')
  const bytes = Buffer.from(JSON.stringify({ v: 1, ...list }))
  if (bytes.length > MAX_GAME_LIST_BYTES) throw new RangeError('game-list-too-large')
  return bytes
}

/**
 * Reads the folder for the game server. It keeps no picture, and a list that is missing, damaged,
 * too old, or in a folder or file with another owner, group or mode counts as no photos.
 *
 * list()           [{ id, kind, name, year }], read from the disk each time
 * photo(id, step)  the JPEG bytes, or null if that photo isn't in the list now, its file is wrong, or
 *                  two pictures are being read already
 * watch(changed)   calls changed({ photos, removed }) now and after every change, and returns a
 *                  function that stops it. `removed` has the IDs to forget. A photo taken out of
 *                  the list is noticed after at most `every` plus `timeout`. If changed() throws, the
 *                  same change is told again at the next look. It must not return a promise.
 *
 * Names and years are answers. They must not reach a phone, the TV or a log before the reveal.
 * The same goes for step 4, the sharp picture, in a game that starts with a blur. This reader gives
 * any step to the game server, so that server must refuse step 4 until the reveal.
 *
 * A list that ran out counts as no photos, so watch() reports every ID as removed. A game that
 * needs photos then ends kindly, as it does when an owner takes them all away.
 */
export function createGamePhotosReader({
  dir, ownerUid, groupGid, now = Date.now, every = 2_000, timeout = 3_000, read = readSharedFile
}) {
  // A read that takes too long gives null, and nothing more is read until it ends.
  const limitList = createReadLimiter(timeout, setTimeout, clearTimeout)
  const limitPicture = createReadLimiter(timeout, setTimeout, clearTimeout)
  let reading = null

  async function readList() {
    // A list that was replaced while being read counts as unreadable, so look again.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(20)
      const bytes = await read([dir], GAME_LIST_FILENAME, { ownerUid, groupGid, maxBytes: MAX_GAME_LIST_BYTES })
      const list = bytes && parseGameList(bytes)
      if (!list) continue
      const left = list.until - now()
      return left > 0 && left <= GAME_LIST_LIFE_MS ? list.photos : []
    }
    return []
  }

  // Everyone who asks at the same moment shares one read of the list.
  async function entries() {
    reading ??= limitList(readList).finally(() => { reading = null })
    return await reading ?? []
  }

  // A read that began after this was asked. The one that's running may have seen the list from before.
  async function entriesFromNow() {
    await reading
    return entries()
  }

  const list = async () => (await entries()).map(({ id, kind, name, year }) => ({ id, kind, name, year }))

  async function photo(id, step) {
    if (!isPhotoId(id) || !integer(step, 0, GAME_PHOTO_SIDES.length - 1)) return null
    const sizeIn = photos => photos.find(entry => entry.id === id)?.sizes[step]
    const size = sizeIn(await entries())
    if (!size) return null
    const bytes = await limitPicture(() => read([dir], gamePhotoFile(id, step), { ownerUid, groupGid, maxBytes: size.bytes }))
    if (bytes?.length !== size.bytes || createHash('sha256').update(bytes).digest('hex') !== size.sha256) return null
    // Reading can take a few seconds. The photo may have been hidden meanwhile, or the list run out.
    return sizeIn(await entriesFromNow())?.sha256 === size.sha256 ? bytes : null
  }

  function watch(changed) {
    let stopped = false
    let timer
    let known = []
    let shown = null
    async function look() {
      const photos = await list()
      if (stopped) return
      timer = setTimeout(look, every)
      const text = JSON.stringify(photos)
      if (text === shown) return
      const ids = new Set(photos.map(({ id }) => id))
      const removed = known.filter(id => !ids.has(id))
      try { changed({ photos, removed }) } catch { return } // Not told yet, so the next look tells it.
      known = [...ids]
      shown = text
    }
    void look()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }

  return Object.freeze({ list, photo, watch })
}
