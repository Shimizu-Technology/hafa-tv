import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isJpeg } from '../photos.mjs'

export const MAX_INPUT_BYTES = 40 * 1024 * 1024
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024
export const MAX_PHOTO_DIMENSION = 1920
export const MAX_THUMB_DIMENSION = 480
export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_QUEUE = 30

export const EXIT_REASONS = Object.freeze({
  2: 'unsupported',
  3: 'too_large',
  4: 'damaged',
  5: 'cannot_write'
})

const JFIF_PREFIX = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00]) // "JFIF\0"
const ICC_PREFIX = Buffer.from([0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00]) // "ICC_PROFILE\0"
const ADOBE_PREFIX = Buffer.from([0x41, 0x64, 0x6f, 0x62, 0x65]) // "Adobe"

function markerLabel(marker) {
  if (marker >= 0xe0 && marker <= 0xef) return `APP${marker - 0xe0}`
  if (marker === 0xfe) return 'COM'
  return `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`
}

function isAllowedMetadataSegment(marker, data, offset, length) {
  // APP0: JFIF only, exact 16-byte header with zero thumbnail dimensions (no JFXX or embedded thumbnail).
  if (marker === 0xe0) {
    if (length !== 16) return false
    const p = offset + 4
    return data.subarray(p, p + 5).equals(JFIF_PREFIX) && data[p + 12] === 0 && data[p + 13] === 0
  }
  // APP2: ICC_PROFILE\0 only, with valid 1-based chunk index and total count.
  if (marker === 0xe2) {
    if (length <= 16) return false
    const p = offset + 4
    if (!data.subarray(p, p + 12).equals(ICC_PREFIX)) return false
    const seq = data[p + 12]
    const total = data[p + 13]
    return seq >= 1 && total >= 1 && seq <= total
  }
  // APP14: Adobe only (exact 12-byte payload).
  if (marker === 0xee) {
    if (length !== 14) return false
    const p = offset + 4
    return data.subarray(p, p + 5).equals(ADOBE_PREFIX)
  }
  return false
}

function isStructuralMarker(marker) {
  return (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) ||
    marker === 0xdb || marker === 0xdc || marker === 0xdd || marker === 0xde || marker === 0xdf
}

/**
 * Independently inspects a JPEG buffer for structural validity, pixel dimensions,
 * and disallowed metadata segments.
 *
 * Allows only JFIF APP0 (without thumbnail), ICC_PROFILE APP2, Adobe APP14,
 * and standard JPEG coding/frame markers. Rejects APP1 (EXIF/XMP), APP13 (IPTC),
 * COM (comments), and any other APP/reserved metadata segments anywhere in the stream.
 *
 * Exported for both conversion verification (#50) and existing-photo import (#49).
 */
export function inspectJpeg(data) {
  if (!isJpeg(data)) {
    return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
  }

  let end = data.length
  while (end > 2 && data[end - 1] === 0) end--

  let i = 2
  let width = 0
  let height = 0
  const disallowed = []

  while (i + 2 <= end) {
    if (data[i] !== 0xff) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }
    const marker = data[i + 1]
    if (marker === 0xff) { i++; continue }
    if (marker === 0xd9) break

    const length = data.readUInt16BE(i + 2)
    const segmentEnd = i + 2 + length

    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = data.readUInt16BE(i + 5)
      width = data.readUInt16BE(i + 7)
    }

    if (marker === 0xda) {
      let j = segmentEnd
      while (j < end) {
        if (data[j] !== 0xff) { j++; continue }
        const next = data[j + 1]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { j += 2; continue }
        if (next === 0xff) { j++; continue }
        break
      }
      i = j
      continue
    }

    if (!isStructuralMarker(marker) && !isAllowedMetadataSegment(marker, data, i, length)) {
      disallowed.push(markerLabel(marker))
    }

    i = segmentEnd
  }

  if (width < 1 || height < 1) {
    return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
  }

  if (disallowed.length > 0) {
    return { ok: false, clean: false, reason: 'metadata', width, height, size: data.length, disallowed }
  }

  return { ok: true, clean: true, width, height, size: data.length, disallowed: [] }
}

/**
 * Convenience predicate for photo import: returns true iff `data` is a valid JPEG
 * containing only allowed segments (JFIF APP0, ICC APP2, Adobe APP14, coding markers).
 */
export function hasOnlyAllowedMetadata(data) {
  return inspectJpeg(data).ok
}

export function checkJpegOutput(data, {
  maxBytes = MAX_PHOTO_BYTES,
  maxDimension = MAX_PHOTO_DIMENSION
} = {}) {
  if (!Buffer.isBuffer(data) || data.length === 0) {
    return { ok: false, reason: 'invalid_output' }
  }
  if (data.length > maxBytes) {
    return { ok: false, reason: 'too_large' }
  }
  const info = inspectJpeg(data)
  if (!info.ok) {
    if (info.reason === 'metadata') {
      return { ok: false, reason: 'metadata_present', disallowed: info.disallowed }
    }
    return { ok: false, reason: 'invalid_output' }
  }
  if (info.width > maxDimension || info.height > maxDimension) {
    return { ok: false, reason: 'invalid_output' }
  }
  return { ok: true, width: info.width, height: info.height, size: info.size }
}

async function copySafeInput(sourcePath, destPath, maxInputBytes) {
  if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) {
    return { ok: false, reason: 'damaged' }
  }
  const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const writeFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
  let src
  let dst
  try {
    src = await open(sourcePath, readFlags)
    const st = await src.stat()
    if (!st.isFile()) return { ok: false, reason: 'damaged' }
    if (st.size === 0) return { ok: false, reason: 'damaged' }
    if (st.size > maxInputBytes) return { ok: false, reason: 'too_large' }

    dst = await open(destPath, writeFlags, 0o600)
    await dst.chmod(0o600)

    const chunk = Buffer.allocUnsafe(64 * 1024)
    let total = 0
    while (true) {
      const { bytesRead } = await src.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxInputBytes) return { ok: false, reason: 'too_large' }
      let written = 0
      while (written < bytesRead) {
        const res = await dst.write(chunk, written, bytesRead - written, null)
        written += res.bytesWritten
      }
    }
    if (total === 0) return { ok: false, reason: 'damaged' }
    return { ok: true }
  } catch (err) {
    if (err && (err.code === 'ELOOP' || err.code === 'ENOENT' || err.code === 'EISDIR' || err.code === 'EACCES')) {
      return { ok: false, reason: 'damaged' }
    }
    return { ok: false, reason: 'cannot_write' }
  } finally {
    await dst?.close().catch(() => {})
    await src?.close().catch(() => {})
  }
}

async function readSafeOutput(filePath, maxBytes) {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  let fh
  try {
    fh = await open(filePath, flags)
    const st = await fh.stat()
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) !== 0) {
      return { ok: false, reason: 'invalid_output' }
    }
    if (st.size === 0) {
      return { ok: false, reason: 'invalid_output' }
    }
    if (st.size > maxBytes) {
      return { ok: false, reason: 'too_large' }
    }
    const buf = Buffer.alloc(st.size)
    let offset = 0
    while (offset < st.size) {
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset !== st.size) {
      return { ok: false, reason: 'invalid_output' }
    }
    return { ok: true, data: buf }
  } catch {
    return { ok: false, reason: 'invalid_output' }
  } finally {
    await fh?.close().catch(() => {})
  }
}

function hardKill(child) {
  if (!child || child.pid == null) return
  try {
    // Detached child is its own process group leader; kill the whole group.
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

function runTool(toolPath, args, timeoutMs) {
  return new Promise(resolve => {
    let settled = false
    let timedOut = false
    let child
    let timer

    const finish = result => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }

    try {
      child = spawn(toolPath, args, {
        env: {},
        shell: false,
        stdio: ['ignore', 'ignore', 'ignore'],
        detached: true
      })
    } catch {
      finish({ ok: false, reason: 'converter_failed' })
      return
    }

    timer = setTimeout(() => {
      timedOut = true
      hardKill(child)
    }, timeoutMs)

    child.on('error', () => {
      finish({ ok: false, reason: 'converter_failed' })
    })

    child.on('close', (code, signal) => {
      if (timedOut) {
        finish({ ok: false, reason: 'timeout' })
        return
      }
      if (signal) {
        finish({ ok: false, reason: 'converter_failed' })
        return
      }
      if (code === 0) {
        finish({ ok: true })
        return
      }
      finish({ ok: false, reason: EXIT_REASONS[code] ?? 'converter_failed' })
    })
  })
}

export function createConverter({
  toolPath,
  workDir,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxQueue = DEFAULT_MAX_QUEUE,
  maxInputBytes = MAX_INPUT_BYTES,
  maxPhotoBytes = MAX_PHOTO_BYTES,
  maxPhotoDimension = MAX_PHOTO_DIMENSION,
  maxThumbDimension = MAX_THUMB_DIMENSION
}) {
  if (typeof toolPath !== 'string' || !toolPath) {
    throw new TypeError('toolPath is required')
  }
  if (typeof workDir !== 'string' || !workDir) {
    throw new TypeError('workDir is required')
  }
  if (!Number.isInteger(maxQueue) || maxQueue < 0) {
    throw new RangeError('maxQueue must be a non-negative integer')
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive number')
  }

  let running = false
  const queue = []

  async function executeJob(inputPath) {
    let jobDir
    try {
      await mkdir(workDir, { recursive: true, mode: 0o700 })
      jobDir = await mkdtemp(join(workDir, 'conv-'))
      await chmod(jobDir, 0o700)

      const tag = randomBytes(12).toString('hex')
      const jobInput = join(jobDir, `in-${tag}`)
      const jobPhoto = join(jobDir, `photo-${tag}.jpg`)
      const jobThumb = join(jobDir, `thumb-${tag}.jpg`)

      const staged = await copySafeInput(inputPath, jobInput, maxInputBytes)
      if (!staged.ok) return staged

      const run = await runTool(toolPath, [jobInput, jobPhoto, jobThumb], timeoutMs)
      if (!run.ok) return run

      const photoRead = await readSafeOutput(jobPhoto, maxPhotoBytes)
      if (!photoRead.ok) return photoRead
      const thumbRead = await readSafeOutput(jobThumb, maxPhotoBytes)
      if (!thumbRead.ok) return thumbRead

      const photoCheck = checkJpegOutput(photoRead.data, {
        maxBytes: maxPhotoBytes,
        maxDimension: maxPhotoDimension
      })
      if (!photoCheck.ok) return photoCheck

      const thumbCheck = checkJpegOutput(thumbRead.data, {
        maxBytes: maxPhotoBytes,
        maxDimension: maxThumbDimension
      })
      if (!thumbCheck.ok) return thumbCheck

      return {
        ok: true,
        photo: photoRead.data,
        thumbnail: thumbRead.data,
        width: photoCheck.width,
        height: photoCheck.height,
        thumbWidth: thumbCheck.width,
        thumbHeight: thumbCheck.height
      }
    } catch {
      return { ok: false, reason: 'converter_failed' }
    } finally {
      if (jobDir) {
        await rm(jobDir, { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  function drain() {
    if (running || queue.length === 0) return
    running = true
    const item = queue.shift()
    executeJob(item.inputPath)
      .then(item.resolve, () => item.resolve({ ok: false, reason: 'converter_failed' }))
      .finally(() => {
        running = false
        drain()
      })
  }

  function convert(inputPath) {
    if (running && queue.length >= maxQueue) {
      return Promise.resolve({ ok: false, reason: 'queue_full' })
    }
    return new Promise(resolve => {
      queue.push({ inputPath, resolve })
      drain()
    })
  }

  function stats() {
    return { running, queued: queue.length, maxQueue }
  }

  return { convert, stats }
}
