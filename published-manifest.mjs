// Shared published-set manifest and "On TV now" status format.
// Imported by the TV host for reading and by the control server for writing.
import { createHash } from 'node:crypto'
import homePage from './home.cjs'

export const MANIFEST_VERSION = 1
export const MANIFEST_FILENAME = 'manifest.json'
export const PHOTOS_SUBDIR = 'photos'
export const NOW_VERSION = 1
export const NOW_FILENAME = 'now.json'
export const MAX_MANIFEST_BYTES = 64 * 1024
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024
export const MAX_NOW_BYTES = 4096
export const MAX_PHOTOS = homePage.MAX_PHOTOS
export const SHARED_DIR_MODE = 0o750
export const SHARED_FILE_MODE = 0o640

export const PHOTO_ID = /^[0-9a-f]{32}$/
export const SET_ID = /^[0-9a-f]{64}$/

const utf8 = new TextDecoder('utf-8', { fatal: true })

export function isPhotoId(value) {
  return typeof value === 'string' && PHOTO_ID.test(value)
}

export function isSetId(value) {
  return typeof value === 'string' && SET_ID.test(value)
}

// Everyone identifies a published set by the SHA-256 of its manifest bytes, not by revision.
export function manifestSetId(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected manifest bytes')
  }
  return createHash('sha256').update(bytes).digest('hex')
}

// Parse and validate manifest bytes. Unknown fields are ignored so later phases can extend it.
// Returns null for any malformed, oversized or invalid manifest.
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
  return Object.freeze({
    v: MANIFEST_VERSION,
    revision: parsed.revision,
    photos: Object.freeze(photos),
    setId: manifestSetId(bytes)
  })
}

// Serialize a valid manifest to UTF-8 JSON bytes.
export function serializeManifest({ revision, photos }) {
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
  const bytes = Buffer.from(JSON.stringify({ v: MANIFEST_VERSION, revision, photos: list }), 'utf8')
  if (bytes.byteLength > MAX_MANIFEST_BYTES) throw new RangeError('Manifest exceeds size limit')
  return bytes
}

// Parse and validate "On TV now" status bytes.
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
  if (keys.length !== 4 || keys.join(',') !== 'photos,setId,updatedAt,v') return null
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
  return Object.freeze({
    v: NOW_VERSION,
    setId: parsed.setId,
    photos: Object.freeze(photos),
    updatedAt: parsed.updatedAt
  })
}

export function serializeNowStatus({ setId, photos, updatedAt }) {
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
  const bytes = Buffer.from(JSON.stringify({ v: NOW_VERSION, setId, photos: list, updatedAt }), 'utf8')
  if (bytes.byteLength > MAX_NOW_BYTES) throw new RangeError('Status exceeds size limit')
  return bytes
}
