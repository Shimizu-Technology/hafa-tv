// Small test helper that writes a valid published photo set (manifest + JPEGs)
// to a temporary folder under the 0750/0640 shared-file contract.
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isPhotoId, MANIFEST_FILENAME, manifestPhotosId, manifestSetId, PHOTOS_SUBDIR,
  serializeManifest, SHARED_DIR_MODE, SHARED_FILE_MODE
} from './published-manifest.mjs'

// Minimal valid 16x16 JPEG with no camera data. Tests can tag copies in a comment segment.
const BASE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8SEhISEhISEhUVFRUVFRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQAAf/aAAwDAQACEQMRAD8A7G38V9Pnret/FfT5/wBa+S7fxX0+et238V9PnqeBeGPg906MTwd/dP/Z',
  'base64'
)

export function syntheticJpeg(tag = '') {
  if (!tag) return Buffer.from(BASE_JPEG)
  const body = Buffer.from(String(tag), 'latin1')
  const comment = Buffer.alloc(4)
  comment.writeUInt16BE(0xfffe, 0)
  comment.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([BASE_JPEG.subarray(0, 2), comment, body, BASE_JPEG.subarray(2)])
}

export function syntheticPhotoId(seed) {
  if (seed === undefined) return randomBytes(16).toString('hex')
  const hex = typeof seed === 'number' ? seed.toString(16) : String(seed)
  const id = hex.padStart(32, '0').slice(-32)
  if (!isPhotoId(id)) throw new TypeError('Photo ID seed must produce 32 lowercase hex characters')
  return id
}

function writeAtomic(dir, filename, bytes) {
  const tmp = join(dir, '.' + filename + '.' + randomBytes(6).toString('hex') + '.tmp')
  writeFileSync(tmp, bytes, { mode: SHARED_FILE_MODE })
  chmodSync(tmp, SHARED_FILE_MODE)
  renameSync(tmp, join(dir, filename))
}

/**
 * Create a temporary published-set directory (and optional sibling status directory)
 * using the 0750/0640 shared-file contract.
 *
 * Each entry in `photos` may be a 32-hex ID string (a tagged synthetic JPEG is written)
 * or `{ id, data }` where `data` is a Buffer (defaulting to a tagged synthetic JPEG).
 *
 * Returns `{ dir, photosDir, statusDir, manifestPath, ownerUid, groupGid, revision,
 * photos, setId, publish, cleanup }`.
 */
export function createPublishedFixture({
  photos = [],
  revision = 1,
  seconds,
  message,
  withStatus = false,
  ownerUid = process.geteuid(),
  groupGid = process.getegid()
} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hafa-published-')))
  const dir = join(root, 'published')
  const photosDir = join(dir, PHOTOS_SUBDIR)
  mkdirSync(dir, { mode: SHARED_DIR_MODE })
  chmodSync(dir, SHARED_DIR_MODE)
  mkdirSync(photosDir, { mode: SHARED_DIR_MODE })
  chmodSync(photosDir, SHARED_DIR_MODE)

  let statusDir = null
  if (withStatus) {
    statusDir = join(root, 'status')
    mkdirSync(statusDir, { mode: SHARED_DIR_MODE })
    chmodSync(statusDir, SHARED_DIR_MODE)
  }

  const state = {
    root,
    dir,
    photosDir,
    statusDir,
    manifestPath: join(dir, MANIFEST_FILENAME),
    ownerUid,
    groupGid,
    revision: 0,
    photos: [],
    seconds: undefined,
    message: undefined,
    setId: '',
    photosId: ''
  }

  function publish(nextPhotos, {
    revision: nextRevision = state.revision + 1,
    seconds: nextSeconds,
    message: nextMessage,
    show = null,
    taken = null,
    theme,
    extra = [],
    prune = false
  } = {}) {
    const ids = []
    // Files in the folder that the list doesn't name, as for a photo somebody asked to see.
    for (const id of extra) writeAtomic(photosDir, id + '.jpg', syntheticJpeg(id))
    for (const entry of nextPhotos) {
      const id = typeof entry === 'string' ? entry : entry.id
      if (!isPhotoId(id)) throw new TypeError('Invalid photo ID: ' + id)
      const data = typeof entry === 'object' && entry.data !== undefined ? entry.data : syntheticJpeg(id)
      writeAtomic(photosDir, id + '.jpg', data)
      ids.push(id)
    }
    const bytes = serializeManifest({
      revision: nextRevision,
      photos: ids,
      ...(nextSeconds !== undefined ? { seconds: nextSeconds } : {}),
      ...(nextMessage !== undefined && nextMessage !== null ? { message: nextMessage } : {}),
      show,
      taken,
      ...(theme !== undefined && { theme })
    })
    writeAtomic(dir, MANIFEST_FILENAME, bytes)
    if (prune) {
      const keep = new Set([...ids, ...extra].map(id => id + '.jpg'))
      for (const name of readdirSync(photosDir)) {
        if (!keep.has(name)) rmSync(join(photosDir, name), { force: true })
      }
    }
    state.revision = nextRevision
    state.photos = ids
    state.seconds = nextSeconds
    state.message = nextMessage ?? null
    state.setId = manifestSetId(bytes)
    state.photosId = manifestPhotosId(ids)
    return {
      revision: state.revision,
      photos: [...ids],
      seconds: state.seconds,
      message: state.message,
      setId: state.setId,
      photosId: state.photosId,
      bytes
    }
  }

  publish(photos, { revision, seconds, message })

  return Object.assign(state, {
    publish,
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
