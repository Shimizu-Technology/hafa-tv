import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants, lstatSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { chmod, mkdir, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { anonymousInput } from './photo-files.mjs'
import { GAME_PHOTO_SIDES } from '../games-photos.mjs'
import { isJpeg } from '../photos.mjs'

export const MAX_INPUT_BYTES = 40 * 1024 * 1024
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024
export const MAX_PHOTO_DIMENSION = 1920
export const MAX_THUMB_DIMENSION = 480
export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_QUEUE = 30

export const EXIT_REASONS = Object.freeze({
  2: 'unsupported',
  3: 'too_many_pixels',
  4: 'damaged',
  5: 'cannot_write',
  6: 'cannot_read',
  7: 'result_too_big'
})

const JFIF_PREFIX = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00]) // "JFIF\0"

function markerLabel(marker) {
  if (marker >= 0xe0 && marker <= 0xef) return `APP${marker - 0xe0}`
  if (marker === 0xfe) return 'COM'
  if (marker === 0xcc) return 'DAC'
  if (marker === 0xdc) return 'DNL'
  if (marker === 0xde) return 'DHP'
  if (marker === 0xdf) return 'EXP'
  return `0xFF${marker.toString(16).toUpperCase().padStart(2, '0')}`
}

function validateJfifApp0(data, offset, length) {
  if (length !== 16) return false
  const p = offset + 4
  if (!data.subarray(p, p + 5).equals(JFIF_PREFIX)) return false
  const major = data[p + 5]
  const minor = data[p + 6]
  const units = data[p + 7]
  const xDensity = data.readUInt16BE(p + 8)
  const yDensity = data.readUInt16BE(p + 10)
  const xThumb = data[p + 12]
  const yThumb = data[p + 13]
  return major === 1 && minor <= 2 && units <= 2 && xDensity >= 1 && yDensity >= 1 && xThumb === 0 && yThumb === 0
}

function validateDqt(data, offset, segmentEnd) {
  let pos = offset + 4
  let tableCount = 0
  while (pos < segmentEnd) {
    const pqTq = data[pos]
    const pq = pqTq >> 4
    const tq = pqTq & 0x0f
    if (pq > 1 || tq > 3) return false
    const entryBytes = 1 + (pq === 0 ? 64 : 128)
    if (pos + entryBytes > segmentEnd) return false
    pos += entryBytes
    tableCount++
  }
  return tableCount > 0 && pos === segmentEnd
}

function validateDht(data, offset, segmentEnd) {
  let pos = offset + 4
  let tableCount = 0
  while (pos < segmentEnd) {
    if (pos + 17 > segmentEnd) return false
    const tcTh = data[pos]
    const tc = tcTh >> 4
    const th = tcTh & 0x0f
    if (tc > 1 || th > 3) return false
    let symbolCount = 0
    for (let k = 1; k <= 16; k++) {
      symbolCount += data[pos + k]
    }
    if (symbolCount > 256 || pos + 17 + symbolCount > segmentEnd) return false
    pos += 17 + symbolCount
    tableCount++
  }
  return tableCount > 0 && pos === segmentEnd
}

/**
 * Independently verifies converter output JPEGs against the exact segment set the
 * converter writes: JFIF APP0 (exact 16-byte header, zero thumbnail), DQT, SOF0,
 * DHT, DRI (exact 4-byte length), SOS + coded scan data, and EOI at the exact end
 * of the buffer. Each allowed segment's length is checked against its contents.
 *
 * Refuses ICC (APP2), Adobe (APP14), DHP, EXP, DNL, DAC, comments (COM), every
 * other APP segment, hidden trailing bytes inside segments, and any byte after EOI.
 */
export function inspectConverterJpeg(data) {
  if (!Buffer.isBuffer(data) || data.length < 128 || data[0] !== 0xff || data[1] !== 0xd8 || !isJpeg(data)) {
    return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
  }

  const end = data.length
  let i = 2
  let width = 0
  let height = 0
  let frame = null
  let sawDqt = false
  let sawDht = false
  let sawJfif = false
  let sawEoi = false
  let scans = 0
  const disallowed = []

  while (i + 2 <= end) {
    if (data[i] !== 0xff) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }
    const marker = data[i + 1]
    // Converter output never emits extra 0xFF fill bytes between markers.
    if (marker === 0xff) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }
    if (marker === 0xd9) {
      // Nothing may appear after EOI (not even trailing zero bytes).
      if (scans === 0 || i + 2 !== end) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      sawEoi = true
      break
    }
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }
    if (i + 4 > end) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }
    const length = data.readUInt16BE(i + 2)
    const segmentEnd = i + 2 + length
    if (length < 2 || segmentEnd > end) {
      return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
    }

    if (marker === 0xe0) {
      if (sawJfif || scans > 0 || !validateJfifApp0(data, i, length)) {
        disallowed.push('APP0')
      } else {
        sawJfif = true
      }
      i = segmentEnd
      continue
    }

    if (marker === 0xdb) {
      if (!validateDqt(data, i, segmentEnd)) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      sawDqt = true
      i = segmentEnd
      continue
    }

    if (marker === 0xc4) {
      if (!validateDht(data, i, segmentEnd)) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      sawDht = true
      i = segmentEnd
      continue
    }

    if (marker === 0xdd) {
      // ImageIO emits DRI with exact length 4 (2 length bytes + 2-byte restart interval).
      if (length !== 4) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      i = segmentEnd
      continue
    }

    if (marker === 0xc0) {
      if (frame !== null || length < 11) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      const precision = data[i + 4]
      const h = data.readUInt16BE(i + 5)
      const w = data.readUInt16BE(i + 7)
      const components = data[i + 9]
      if (precision !== 8 || h < 1 || w < 1 || (components !== 1 && components !== 3) || length !== 8 + 3 * components) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      const ids = new Set()
      for (let c = 0; c < components; c++) {
        const compOffset = i + 10 + 3 * c
        ids.add(data[compOffset])
        const sampling = data[compOffset + 1]
        const hFactor = sampling >> 4
        const vFactor = sampling & 0x0f
        const quantId = data[compOffset + 2]
        if (hFactor < 1 || hFactor > 4 || vFactor < 1 || vFactor > 4 || quantId > 3) {
          return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
        }
      }
      if (ids.size !== components) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      frame = ids
      width = w
      height = h
      i = segmentEnd
      continue
    }

    if (marker === 0xda) {
      if (!frame || !sawDqt || !sawDht) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      const count = data[i + 4]
      if (count < 1 || count > 4 || count > frame.size || length !== 6 + 2 * count) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      const named = new Set()
      for (let c = 0; c < count; c++) {
        const id = data[i + 5 + 2 * c]
        if (!frame.has(id)) {
          return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
        }
        named.add(id)
        const tdTa = data[i + 6 + 2 * c]
        if ((tdTa >> 4) > 3 || (tdTa & 0x0f) > 3) {
          return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
        }
      }
      if (named.size !== count) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      const ss = data[i + 5 + 2 * count]
      const se = data[i + 6 + 2 * count]
      const ahAl = data[i + 7 + 2 * count]
      if (ss !== 0 || se !== 63 || ahAl !== 0) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }

      let j = segmentEnd
      let coded = 0
      while (j < end) {
        if (data[j] !== 0xff) { coded++; j++; continue }
        if (j + 1 >= end) {
          return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
        }
        const next = data[j + 1]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { coded++; j += 2; continue }
        if (next === 0xff) { j++; continue }
        break
      }
      if (coded === 0 || j + 2 > end) {
        return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
      }
      scans++
      i = j
      continue
    }

    // Any other marker (APP1..APP15 including ICC APP2 & Adobe APP14, COM, DHP, EXP, DNL, DAC, non-baseline SOF, etc.)
    disallowed.push(markerLabel(marker))
    i = segmentEnd
  }

  if (!sawEoi || width < 1 || height < 1) {
    return { ok: false, clean: false, reason: 'invalid_jpeg', disallowed: [] }
  }

  if (disallowed.length > 0) {
    return { ok: false, clean: false, reason: 'disallowed_segment', width, height, size: data.length, disallowed }
  }

  return { ok: true, clean: true, width, height, size: data.length, disallowed: [] }
}

/**
 * Convenience predicate: returns true iff `data` is a valid converter output JPEG
 * with only strict allowed segments and exact segment lengths.
 */
export function isCleanConverterJpeg(data) {
  return inspectConverterJpeg(data).ok
}

export function checkJpegOutput(data, {
  maxBytes = MAX_PHOTO_BYTES,
  maxDimension = MAX_PHOTO_DIMENSION
} = {}) {
  if (!Buffer.isBuffer(data) || data.length === 0) {
    return { ok: false, reason: 'invalid_output' }
  }
  if (data.length > maxBytes) {
    return { ok: false, reason: 'result_too_big' }
  }
  const info = inspectConverterJpeg(data)
  if (!info.ok) {
    if (info.reason === 'disallowed_segment') {
      return { ok: false, reason: 'disallowed_segment', disallowed: info.disallowed }
    }
    return { ok: false, reason: 'invalid_output' }
  }
  if (info.width > maxDimension || info.height > maxDimension) {
    return { ok: false, reason: 'invalid_output' }
  }
  return { ok: true, width: info.width, height: info.height, size: info.size }
}

function cleanupStaleWorkDirs(workDir) {
  let entries
  try {
    entries = readdirSync(workDir)
  } catch {
    return
  }
  for (const name of entries) {
    if (!name.startsWith('conv-')) continue
    const fullPath = join(workDir, name)
    let st
    try {
      st = lstatSync(fullPath)
    } catch {
      continue
    }
    try {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        unlinkSync(fullPath)
      } else {
        rmSync(fullPath, { recursive: true, force: true })
      }
    } catch {
      // Best-effort cleanup; if workDir is unwritable, convert() will report cannot_write.
    }
  }
}

async function copySafeInput(sourcePath, destPath, maxInputBytes, job, allocate) {
  if (typeof sourcePath !== 'string' || !sourcePath || sourcePath.includes('\0')) {
    return { ok: false, reason: 'cannot_read' }
  }
  const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const writeFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
  let src
  let dst
  try {
    try {
      src = await open(sourcePath, readFlags)
      const st = await src.stat()
      if (!st.isFile()) return { ok: false, reason: 'cannot_read' }
      if (st.size === 0) return { ok: false, reason: 'damaged' }
      if (st.size > maxInputBytes) return { ok: false, reason: 'file_too_big' }
    } catch {
      return { ok: false, reason: 'cannot_read' }
    }

    if (job.cancelled) return { ok: false, reason: 'closed' }

    try {
      dst = await (allocate?.() ?? open(destPath, writeFlags, 0o600))
      await dst.chmod(0o600)
    } catch {
      return { ok: false, reason: 'cannot_write' }
    }

    const chunk = Buffer.allocUnsafe(64 * 1024)
    let total = 0
    while (true) {
      if (job.cancelled) return { ok: false, reason: 'closed' }
      let bytesRead
      try {
        ({ bytesRead } = await src.read(chunk, 0, chunk.length, null))
      } catch {
        return { ok: false, reason: 'cannot_read' }
      }
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxInputBytes) return { ok: false, reason: 'file_too_big' }
      let written = 0
      try {
        while (written < bytesRead) {
          const res = await dst.write(chunk, written, bytesRead - written, null)
          written += res.bytesWritten
        }
      } catch {
        return { ok: false, reason: 'cannot_write' }
      }
    }
    if (total === 0) return { ok: false, reason: 'damaged' }
    if (allocate) {
      const input = dst
      dst = undefined
      return { ok: true, input }
    }
    return { ok: true }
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
      return { ok: false, reason: 'result_too_big' }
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

function runTool(toolPath, args, timeoutMs, job, input) {
  return new Promise(resolve => {
    if (job.cancelled) {
      resolve({ ok: false, reason: 'closed' })
      return
    }

    let settled = false
    let timedOut = false
    let child
    let timer

    const finish = result => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (job.child === child) job.child = null
      resolve(result)
    }

    try {
      child = spawn(toolPath, args, {
        env: {},
        shell: false,
        stdio: input ? [input.fd, 'ignore', 'ignore', 'pipe'] : ['ignore', 'ignore', 'ignore'],
        detached: true
      })
    } catch {
      finish({ ok: false, reason: 'converter_failed' })
      return
    }

    job.child = child

    if (job.cancelled) {
      hardKill(child)
    }

    timer = setTimeout(() => {
      timedOut = true
      hardKill(child)
    }, timeoutMs)

    child.on('error', () => {
      finish({ ok: false, reason: job.cancelled ? 'closed' : 'converter_failed' })
    })

    child.on('close', (code, signal) => {
      if (job.cancelled) {
        finish({ ok: false, reason: 'closed' })
        return
      }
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

/**
 * Creates a queued photo converter backed by `toolPath`.
 *
 * Ownership contract: `workDir` belongs exclusively to this single converter
 * instance in a single process. At creation, every existing `conv-*` entry in
 * `workDir` is removed without following symlinks.
 */
export function createConverter({
  toolPath,
  workDir,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxQueue = DEFAULT_MAX_QUEUE,
  maxInputBytes = MAX_INPUT_BYTES,
  maxPhotoBytes = MAX_PHOTO_BYTES,
  maxPhotoDimension = MAX_PHOTO_DIMENSION,
  useAnonymousInput = false,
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

  cleanupStaleWorkDirs(workDir)

  let running = false
  let closed = false
  let activeJob = null
  let closePromise = null
  const queue = []

  async function executeJob(inputPath, job, games) {
    let jobDir, stagedInput
    try {
      if (job.cancelled) return { ok: false, reason: 'closed' }

      try {
        await mkdir(workDir, { recursive: true, mode: 0o700 })
      } catch {
        return { ok: false, reason: 'cannot_write' }
      }

      if (job.cancelled) return { ok: false, reason: 'closed' }

      const tag = randomBytes(12).toString('hex')
      const candidateDir = join(workDir, `conv-${tag}`)
      try {
        await mkdir(candidateDir, { mode: 0o700 })
        await chmod(candidateDir, 0o700)
        jobDir = candidateDir
      } catch {
        return { ok: false, reason: 'cannot_write' }
      }

      if (job.cancelled) return { ok: false, reason: 'closed' }

      const jobInput = join(jobDir, `in-${tag}`)
      const names = games ? GAME_PHOTO_SIDES.map((_, step) => `game-${step}`) : ['photo', 'thumb']
      const outputs = names.map(name => join(jobDir, `${name}-${tag}.jpg`))

      const received = typeof inputPath !== 'string' && useAnonymousInput ? inputPath : null
      if (!received) {
        const staged = await copySafeInput(inputPath, jobInput, maxInputBytes, job,
          useAnonymousInput ? () => anonymousInput(jobDir) : undefined)
        if (!staged.ok) return staged
        stagedInput = staged.input
      }
      const input = received ?? stagedInput
      const args = [...(games ? ['--games'] : []), input ? '--input-fd' : jobInput, ...outputs]
      const run = await runTool(toolPath, args, timeoutMs, job, input)
      if (!run.ok) return run

      if (job.cancelled) return { ok: false, reason: 'closed' }

      const reads = []
      for (const output of outputs) {
        const read = await readSafeOutput(output, maxPhotoBytes)
        if (!read.ok) return read
        reads.push(read)
      }
      if (games) return { ok: true, pictures: reads.map(({ data }) => data) }
      const [photoRead, thumbRead] = reads

      const photoCheck = checkJpegOutput(photoRead.data, {
        maxBytes: maxPhotoBytes,
        maxDimension: maxPhotoDimension
      })
      if (!photoCheck.ok) return photoCheck

      // The camera's date comes in a small file of its own, so the picture stays free of it. Without one, or
      // with a converter from before this, the photo just has no date.
      const note = await readSafeOutput(outputs[0] + '.taken', 16)
      const taken = note.ok && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(note.data.toString('latin1')) ? note.data.toString('latin1') : null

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
        thumbHeight: thumbCheck.height,
        ...(taken && { taken })
      }
    } catch {
      return { ok: false, reason: job.cancelled ? 'closed' : 'converter_failed' }
    } finally {
      await stagedInput?.close().catch(() => {})
      if (jobDir) {
        await rm(jobDir, { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  function drain() {
    if (closed || running || queue.length === 0) return
    running = true
    const item = queue.shift()
    const job = { cancelled: false, child: null, done: null }
    item.job = job
    activeJob = job
    job.done = (async () => {
      let result
      try {
        result = await executeJob(item.inputPath, job, item.games)
      } catch {
        result = { ok: false, reason: job.cancelled ? 'closed' : 'converter_failed' }
      }
      if (job.cancelled) {
        result = { ok: false, reason: 'closed' }
      }
      running = false
      activeJob = null
      drain()
      item.finish(result)
    })()
  }

  function cancelJob(job) {
    job.cancelled = true
    if (job.child) hardKill(job.child)
  }

  function convert(inputPath, { signal, games = false } = {}) {
    if (closed || signal?.aborted) {
      return Promise.resolve({ ok: false, reason: 'closed' })
    }
    if (running && queue.length >= maxQueue) {
      return Promise.resolve({ ok: false, reason: 'queue_full' })
    }
    return new Promise(resolve => {
      const item = { inputPath, games, finish(result) {
        signal?.removeEventListener('abort', cancel)
        resolve(result)
      } }
      function cancel() {
        if (item.job) cancelJob(item.job)
        else {
          queue.splice(queue.indexOf(item), 1)
          item.finish({ ok: false, reason: 'closed' })
        }
      }
      signal?.addEventListener('abort', cancel, { once: true })
      queue.push(item)
      drain()
    })
  }

  function close() {
    if (closePromise) return closePromise
    closed = true
    while (queue.length > 0) {
      const waiting = queue.shift()
      waiting.finish({ ok: false, reason: 'closed' })
    }
    const job = activeJob
    if (!job) {
      closePromise = Promise.resolve()
      return closePromise
    }
    cancelJob(job)
    closePromise = job.done.then(() => {})
    return closePromise
  }

  function stats() {
    return { running, queued: queue.length, maxQueue, closed }
  }

  // The same photo in the games' five sizes, smallest first. The caller checks the pictures.
  const convertForGames = (inputPath, options) => convert(inputPath, { ...options, games: true })

  return { convert, convertForGames, close, stats }
}
