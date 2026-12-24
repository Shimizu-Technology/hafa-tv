import { randomBytes } from 'node:crypto'
import {
  constants, closeSync, fchmodSync, fchownSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isJpeg } from '../photos.mjs'
import { MAX_PHOTO_BYTES } from '../published-manifest.mjs'

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const mode = info => info.mode & 0o7777

// A real folder of this account at exactly this path, whatever its mode or group.
export function ownDirectory(path, uid) {
  const info = lstatSync(path)
  if (realpathSync(path) !== resolve(path) || !info.isDirectory() || info.uid !== uid) throw Error('invalid-photo-directory')
  return info
}

export function directory(path, permissions, uid, gid, create = false) {
  if (!isAbsolute(path)) throw Error('invalid-photo-directory')
  if (create) {
    try {
      mkdirSync(path, { mode: permissions })
      const fd = openSync(path, readFlags | constants.O_DIRECTORY)
      try {
        if (gid !== undefined) fchownSync(fd, uid, gid)
        fchmodSync(fd, permissions)
      } finally { closeSync(fd) }
      syncDirectory(dirname(path))
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const info = ownDirectory(path, uid)
  if (mode(info) !== permissions || (gid !== undefined && info.gid !== gid)) throw Error('invalid-photo-directory')
}

export function readPhotoFile(path, { permissions, uid, gid, limit = MAX_PHOTO_BYTES }) {
  let fd
  try {
    fd = openSync(path, readFlags)
    const info = fstatSync(fd)
    if (!info.isFile() || info.size < 1 || info.size > limit || info.nlink !== 1 ||
        info.uid !== uid || mode(info) !== permissions || (gid !== undefined && info.gid !== gid)) return null
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!count) return null
      offset += count
    }
    const current = lstatSync(path)
    if (current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size ||
        current.nlink !== info.nlink || current.mode !== info.mode || current.uid !== info.uid ||
        current.gid !== info.gid || current.mtimeMs !== info.mtimeMs) return null
    return bytes
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function syncDirectory(path) {
  const fd = openSync(path, readFlags | constants.O_DIRECTORY)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

export function discardFile(path) {
  try { unlinkSync(path) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// With `sync: false` the caller syncs the folder itself, once after many files.
export function atomicPhotoFile(dir, name, bytes, { permissions, uid, gid, sync = true }, renamed = () => {}) {
  const temporary = join(dir, '.' + name + '.' + randomBytes(8).toString('hex') + '.tmp')
  const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
  try {
    try {
      if (gid !== undefined) fchownSync(fd, uid, gid)
      fchmodSync(fd, permissions)
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temporary, join(dir, name))
    renamed()
    if (sync) syncDirectory(dir)
  } finally {
    discardFile(temporary)
  }
}

export function preparedJpeg(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PHOTO_BYTES ||
      bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9 || !isJpeg(bytes)) return false
  // isJpeg has already verified the segment and scan boundaries. Inspect every
  // application/comment marker, including markers between scans.
  for (let i = 2; i < bytes.length - 2;) {
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++]
    if (marker === 0xd9) return true
    const length = bytes.readUInt16BE(i)
    const kind = bytes.toString('ascii', i + 2, i + 14)
    if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef &&
        !(marker === 0xe0 && length === 16 && kind.startsWith('JFIF\0') &&
          bytes[i + 14] === 0 && bytes[i + 15] === 0) &&
        !(marker === 0xe2 && length >= 16 && kind === 'ICC_PROFILE\0') &&
        !(marker === 0xee && length === 14 && kind.startsWith('Adobe')))) return false
    i += length
    if (marker === 0xda) {
      while (i < bytes.length - 2) {
        if (bytes[i++] !== 0xff) continue
        while (bytes[i] === 0xff) i++
        if (bytes[i] !== 0 && (bytes[i] < 0xd0 || bytes[i] > 0xd7)) {
          i--
          break
        }
        i++
      }
    }
  }
  return true
}

// The same picture with a note for the converter: turn it this many quarters to the right.
export function withQuarterTurns(jpeg, quarters) {
  const orientation = [1, 6, 3, 8][quarters]
  const exif = Buffer.from('ffe10022' + '457869660000' + '4d4d002a00000008' + '0001' + '011200030000000100000000' + '00000000', 'hex')
  exif.writeUInt16BE(orientation, 28)
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
}

export async function anonymousInput(dir) {
  const path = join(dir, 'input-' + randomBytes(16).toString('hex'))
  const file = await open(path, 'wx+', 0o600)
  try {
    // Unlink before writing any bytes. The open descriptor owns the contents.
    await unlink(path)
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}
