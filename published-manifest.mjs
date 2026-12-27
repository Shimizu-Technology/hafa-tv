// Shared published-set manifest and "On TV now" status format.
// Imported by the TV host for reading and by the control server for writing.
import { createHash } from 'node:crypto'
import homePage from './home.cjs'

export const MANIFEST_VERSION = 1
export const MANIFEST_FILENAME = 'manifest.json'
export const PHOTOS_SUBDIR = 'photos'
export const NOW_VERSION = 1
export const NOW_FILENAME = 'now.json'
export const MAX_MANIFEST_BYTES = 256 * 1024
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024
export const MAX_NOW_BYTES = 4096
export const MAX_PHOTOS = homePage.MAX_PHOTOS
export const THEMES = Object.freeze([...homePage.THEMES])
export const DEFAULT_THEME = 'auto'
export const DEFAULT_SECONDS = 8
export const MIN_SECONDS = 5
export const MAX_SECONDS = 60
export const MAX_MESSAGE_LENGTH = 120
export const MAX_MESSAGE_AHEAD_MS = 8 * 24 * 60 * 60 * 1000
export const SHARED_DIR_MODE = 0o750
export const SHARED_FILE_MODE = 0o640

// "Show on the TV now". The manifest may name one photo to show at once, with a request ID and the
// time it was asked for. The TV takes it only while it is fresh, shows it for SHOW_MS, or as long as
// the other photos when they stay longer, and then goes on. The control server takes it out of the manifest again after SHOW_LIFE_MS, and reports it as
// missed when the TV hasn't listed it in now.json after SHOW_MISSED_MS.
export const SHOW_MS = 30_000
export const SHOW_FRESH_MS = 5_000
export const SHOW_MISSED_MS = 15_000
export const SHOW_LIFE_MS = 80_000 // Longer than the slowest speed and SHOW_MISSED_MS together.

export const PHOTO_ID = /^[0-9a-f]{32}$/
export const SET_ID = /^[0-9a-f]{64}$/

const utf8 = new TextDecoder('utf-8', { fatal: true })
// Refuse C0 controls other than CR/LF, DEL/C1 controls, and Unicode text-direction overrides/marks.
const FORBIDDEN_MESSAGE_CHARS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/
// Something people can see, not only spaces, joiners or combining marks.
const VISIBLE_CHAR = /[^\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{M}]/u

export function isPhotoId(value) {
  return typeof value === 'string' && PHOTO_ID.test(value)
}

export function isSetId(value) {
  return typeof value === 'string' && SET_ID.test(value)
}

export function isValidSeconds(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_SECONDS && value <= MAX_SECONDS
}

export function isTheme(value) {
  return typeof value === 'string' && THEMES.includes(value)
}

// Trim, collapse line breaks and runs of spaces to one space, normalize to NFC,
// refuse other control characters and text-direction overrides, and require 1..120 code points
// with at least one that shows.
export function normalizeMessageText(raw) {
  if (typeof raw !== 'string') return null
  if (FORBIDDEN_MESSAGE_CHARS.test(raw)) return null
  const normalized = raw
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .normalize('NFC')
  if (FORBIDDEN_MESSAGE_CHARS.test(normalized)) return null
  if (!VISIBLE_CHAR.test(normalized) || [...normalized].length > MAX_MESSAGE_LENGTH) return null
  return normalized
}

function parseManifestMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = normalizeMessageText(raw.text)
  if (text === null) return null
  if (typeof raw.until !== 'number' || !Number.isSafeInteger(raw.until) || raw.until < 0) return null
  return Object.freeze({ text, until: raw.until })
}

// An older TV ignores the field, and a bad one only costs the request, never the photos.
function parseManifestShow(raw) {
  if (!hasExactShape(raw)) return null
  if (!isPhotoId(raw.photo) || !isPhotoId(raw.request)) return null
  if (typeof raw.at !== 'number' || !Number.isSafeInteger(raw.at) || raw.at < 0) return null
  return Object.freeze({ photo: raw.photo, request: raw.request, at: raw.at })
}

function hasExactShape(raw) {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) &&
    Object.keys(raw).sort().join(',') === 'at,photo,request'
}

// When a photo is from, as exact as it is known, a day at most: '2019-06-14', '2019-06' or '1994'.
export function isTaken(value) {
  return homePage.dateParts(value) !== null
}

// The dates belong to the photos in order, '' for a photo without one. While the manifest asks for a photo
// that isn't among them, that photo's date comes last. A list that doesn't fit, or a bad date in it, only
// costs dates. An older TV ignores the field. Gives a map from photo to date, or null without any.
const datedPhotos = (photos, show) => show && !photos.includes(show.photo) ? [...photos, show.photo] : photos
function parseManifestTaken(raw, photos, show) {
  const dated = datedPhotos(photos, show)
  if (!Array.isArray(raw) || raw.length !== dated.length) return null
  const taken = new Map()
  raw.forEach((date, index) => { if (isTaken(date)) taken.set(dated[index], date) })
  return taken.size ? taken : null
}

// Everyone identifies a published set by the SHA-256 of its manifest bytes, not by revision.
export function manifestSetId(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected manifest bytes')
  }
  return createHash('sha256').update(bytes).digest('hex')
}

// Identify the ordered photo list alone so speed or message changes do not rotate the photo key.
export function manifestPhotosId(photos) {
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS) {
    throw new RangeError('Manifest photos must be an array of at most ' + MAX_PHOTOS + ' IDs')
  }
  const seen = new Set()
  for (const id of photos) {
    if (!isPhotoId(id) || seen.has(id)) throw new TypeError('Manifest photo IDs must be unique 32-hex strings')
    seen.add(id)
  }
  return createHash('sha256').update(JSON.stringify(photos)).digest('hex')
}

// Parse and validate manifest bytes. Unknown fields are ignored so later phases can extend it.
// A bad speed, message, theme or date never costs the photos. Returns null for any malformed, oversized or invalid manifest.
export function parseManifest(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) return null
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_MANIFEST_BYTES) return null
  let parsed
  try {
    parsed = JSON.parse(utf8.decode(bytes))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.v !== MANIFEST_VERSION) return null
  if (typeof parsed.revision !== 'number' || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0) return null
  if (!Array.isArray(parsed.photos) || parsed.photos.length > MAX_PHOTOS) return null
  const seen = new Set()
  const photos = []
  for (const id of parsed.photos) {
    if (!isPhotoId(id) || seen.has(id)) return null
    seen.add(id)
    photos.push(id)
  }
  const seconds = isValidSeconds(parsed.seconds) ? parsed.seconds : DEFAULT_SECONDS
  const message = parseManifestMessage(parsed.message)
  const show = parseManifestShow(parsed.show)
  return Object.freeze({
    v: MANIFEST_VERSION,
    revision: parsed.revision,
    photos: Object.freeze(photos),
    seconds,
    message,
    theme: isTheme(parsed.theme) ? parsed.theme : DEFAULT_THEME,
    show,
    taken: parseManifestTaken(parsed.taken, photos, show),
    setId: manifestSetId(bytes),
    photosId: manifestPhotosId(photos)
  })
}

// Serialize a valid manifest to UTF-8 JSON bytes. `taken` is a map from photo to date.
export function serializeManifest({ revision, photos, seconds, message, theme = DEFAULT_THEME, show = null, taken = null }) {
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError('Manifest revision must be a non-negative safe integer')
  }
  if (!Array.isArray(photos) || photos.length > MAX_PHOTOS) {
    throw new RangeError('Manifest photos must be an array of at most ' + MAX_PHOTOS + ' IDs')
  }
  const seen = new Set()
  const list = []
  for (const id of photos) {
    if (!isPhotoId(id) || seen.has(id)) throw new TypeError('Manifest photo IDs must be unique 32-hex strings')
    seen.add(id)
    list.push(id)
  }
  const payload = { v: MANIFEST_VERSION, revision, photos: list }
  if (seconds !== undefined) {
    if (!isValidSeconds(seconds)) {
      throw new RangeError('Manifest seconds must be an integer from ' + MIN_SECONDS + ' to ' + MAX_SECONDS)
    }
    payload.seconds = seconds
  }
  if (message !== undefined && message !== null) {
    const parsedMessage = parseManifestMessage(message)
    if (!parsedMessage) {
      throw new TypeError('Manifest message must have valid text (1-120 code points) and epoch ms until')
    }
    payload.message = { text: parsedMessage.text, until: parsedMessage.until }
  }
  if (!isTheme(theme)) throw new TypeError('Manifest theme must be one of ' + THEMES.join(', '))
  if (theme !== DEFAULT_THEME) payload.theme = theme
  if (show !== null) {
    const parsedShow = parseManifestShow(show)
    if (!parsedShow) throw new TypeError('Manifest show must have a photo ID, a request ID and epoch ms at')
    payload.show = { photo: parsedShow.photo, request: parsedShow.request, at: parsedShow.at }
  }
  const encode = value => Buffer.from(JSON.stringify(value), 'utf8')
  const dates = datedPhotos(list, payload.show).map(id => taken?.get(id) ?? '')
  if (dates.some(Boolean)) {
    if (!dates.every(date => date === '' || isTaken(date))) throw new TypeError('Manifest taken must have dates such as 2019-06-14, 2019-06 or 1994')
    // 5,000 photos with a date each fit. Should they ever not, the photos matter more.
    const bytes = encode({ ...payload, taken: dates })
    if (bytes.byteLength <= MAX_MANIFEST_BYTES) return bytes
  }
  const bytes = encode(payload)
  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new RangeError('Manifest exceeds size limit')
  return bytes
}

// Parse and validate "On TV now" status bytes. A newer TV service says itself which photo is in front (`front`, one of
// `photos`). An older one doesn't, and then the result has no `front` either.
export function parseNowStatus(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) return null
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_NOW_BYTES) return null
  let parsed
  try {
    parsed = JSON.parse(utf8.decode(bytes))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const keys = Object.keys(parsed).sort()
  const saysFront = keys.join(',') === 'front,photos,setId,updatedAt,v'
  if (!saysFront && keys.join(',') !== 'photos,setId,updatedAt,v') return null
  if (parsed.v !== NOW_VERSION) return null
  if (!isSetId(parsed.setId)) return null
  if (typeof parsed.updatedAt !== 'number' || !Number.isSafeInteger(parsed.updatedAt) || parsed.updatedAt < 0) return null
  if (!Array.isArray(parsed.photos) || parsed.photos.length < 1 || parsed.photos.length > 2) return null
  const seen = new Set()
  const photos = []
  for (const id of parsed.photos) {
    if (!isPhotoId(id) || seen.has(id)) return null
    seen.add(id)
    photos.push(id)
  }
  if (saysFront && !seen.has(parsed.front)) return null
  return Object.freeze({
    v: NOW_VERSION,
    setId: parsed.setId,
    photos: Object.freeze(photos),
    updatedAt: parsed.updatedAt,
    ...(saysFront && { front: parsed.front })
  })
}

// `front` is the photo really on screen, as the TV's page says it. Without it nobody knows which of the two it is.
export function serializeNowStatus({ setId, photos, updatedAt, front }) {
  if (!isSetId(setId)) throw new TypeError('Status setId must be a 64-hex SHA-256')
  if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
    throw new TypeError('Status updatedAt must be a non-negative safe integer')
  }
  if (!Array.isArray(photos) || photos.length < 1 || photos.length > 2) {
    throw new RangeError('Status photos must contain 1 or 2 photo IDs')
  }
  const seen = new Set()
  const list = []
  for (const id of photos) {
    if (!isPhotoId(id) || seen.has(id)) throw new TypeError('Status photo IDs must be unique 32-hex strings')
    seen.add(id)
    list.push(id)
  }
  if (front !== undefined && !seen.has(front)) throw new TypeError('Status front must be one of its photos')
  const bytes = Buffer.from(JSON.stringify({ v: NOW_VERSION, setId, photos: list, updatedAt, ...(front !== undefined && { front }) }), 'utf8')
  if (bytes.byteLength > MAX_NOW_BYTES) throw new RangeError('Status exceeds size limit')
  return bytes
}
