import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { Agent, request as httpRequest } from 'node:http'

export const REQUIRED_PERMISSIONS = Object.freeze(['asset.read', 'asset.view', 'asset.download'])

export const DEFAULT_LIMITS = Object.freeze({
  maxConcurrent: 4,
  maxQueue: 16,
  checkTimeoutMs: 5_000,
  searchTimeoutMs: 20_000,
  imageTimeoutMs: 12_000,
  downloadTimeoutMs: 60_000,
  maxImageBytes: 8 * 1024 * 1024,
  maxOriginalBytes: 40 * 1024 * 1024,
  maxJsonBytes: 8 * 1024 * 1024,
  pageSize: 250,
  maxPages: 400
})

const ADDRESS_RE = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/
const KEY_RE = /^[\x21-\x7e]+$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE64_SHA1_RE = /^[A-Za-z0-9+/]{27}=$/
const SHA1_DIGEST_RE = /^sha1:[0-9a-f]{40}$/
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/
const HTTP_DATE_RE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/
const SCREENSHOT_RE = /^screen\s?shot/i
const JSON_CONTENT_TYPE_RE = /^application\/json(?:\s*;|$)/i
const DIGITS_RE = /^[1-9]\d*$/
const CONTENT_LENGTH_RE = /^\d+$/

const MONTHS = Object.freeze({
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12
})

const KNOWN_ASSET_TYPES = new Set(['IMAGE', 'VIDEO', 'AUDIO', 'OTHER'])
const KNOWN_VISIBILITIES = new Set(['timeline', 'archive', 'hidden', 'locked'])
const ELIGIBLE_MIME_TYPES = new Set(['image/jpeg', 'image/heic', 'image/heif'])
const GUAM_OFFSET_MS = 10 * 60 * 60 * 1000
const MAX_TIMER_MS = 2 ** 31 - 1
const utf8 = new TextDecoder('utf-8', { fatal: true })

export class ImmichError extends Error {
  constructor(code, reason = null) {
    super(code)
    this.name = 'ImmichError'
    this.code = code
    if (reason !== null) this.reason = reason
    if (Error.captureStackTrace) Error.captureStackTrace(this, ImmichError)
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

// With `wall`, the clock as it's written, whatever offset stands behind it.
function parseIsoDateTime(value, wall = false) {
  if (typeof value !== 'string') return null
  const match = ISO_DATETIME_RE.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const frac = match[7] ? Number(match[7].slice(0, 3).padEnd(3, '0')) : 0
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null

  let offsetMs = 0
  if (match[8] !== 'Z') {
    const sign = match[9] === '+' ? 1 : -1
    const offH = Number(match[10])
    const offM = Number(match[11])
    if (offH > 23 || offM > 59) return null
    offsetMs = sign * (offH * 60 + offM) * 60_000
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second, frac) - (wall ? 0 : offsetMs)
  return Number.isFinite(ms) ? ms : null
}

function parseHttpDate(value) {
  if (typeof value !== 'string') return null
  const match = HTTP_DATE_RE.exec(value.trim())
  if (!match) return null
  const day = Number(match[1])
  const month = MONTHS[match[2]]
  const year = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (!month || day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const expected = new Date(ms).toUTCString()
  if (expected !== value.trim()) return null
  return ms
}

/**
 * Parses a start date:
 * - 'YYYY-MM-DD' is read as midnight in Guam (UTC+10)
 * - ISO 8601 datetime with explicit timezone
 * - Date instance or finite epoch ms integer
 */
export function parseStartDate(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new ImmichError('invalid-start')
    return value
  }
  if (value instanceof Date) {
    const ms = value.getTime()
    if (!Number.isFinite(ms)) throw new ImmichError('invalid-start')
    return ms
  }
  if (typeof value === 'string') {
    const dayMatch = DAY_RE.exec(value)
    if (dayMatch) {
      const year = Number(dayMatch[1])
      const month = Number(dayMatch[2])
      const day = Number(dayMatch[3])
      if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
        throw new ImmichError('invalid-start')
      }
      return Date.UTC(year, month - 1, day, 0, 0, 0) - GUAM_OFFSET_MS
    }
    const isoMs = parseIsoDateTime(value)
    if (isoMs !== null) return isoMs
  }
  throw new ImmichError('invalid-start')
}

function parseTimestampInput(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new ImmichError('invalid-date')
    return value
  }
  if (value instanceof Date) {
    const ms = value.getTime()
    if (!Number.isFinite(ms)) throw new ImmichError('invalid-date')
    return ms
  }
  if (typeof value === 'string') {
    const ms = parseIsoDateTime(value)
    if (ms !== null) return ms
  }
  throw new ImmichError('invalid-date')
}

export function parseAddress(address) {
  if (typeof address !== 'string') throw new ImmichError('invalid-address')
  const match = ADDRESS_RE.exec(address)
  if (!match) throw new ImmichError('invalid-address')
  const port = Number(match[1])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ImmichError('invalid-address')
  }
  let parsed
  try {
    parsed = new URL(address)
  } catch {
    throw new ImmichError('invalid-address')
  }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' ||
      parsed.port !== String(port) || parsed.username !== '' || parsed.password !== '' ||
      parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' ||
      parsed.origin !== address) {
    throw new ImmichError('invalid-address')
  }
  return { host: '127.0.0.1', port }
}

export function parseKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 4096 || !KEY_RE.test(key)) {
    throw new ImmichError('invalid-key')
  }
  return key
}

function parseUuid(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new ImmichError('invalid-id')
  }
  return id.toLowerCase()
}

function parseLimits(overrides) {
  if (overrides === undefined) return DEFAULT_LIMITS
  if (!isPlainObject(overrides)) throw new ImmichError('invalid-limits')
  const merged = { ...DEFAULT_LIMITS }
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, name)) throw new ImmichError('invalid-limits')
    if (name === 'maxQueue') {
      if (!Number.isInteger(value) || value < 0 || value > 10_000) throw new ImmichError('invalid-limits')
    } else if (name === 'pageSize') {
      if (!Number.isInteger(value) || value < 1 || value > 1000) throw new ImmichError('invalid-limits')
    } else if (name.endsWith('TimeoutMs')) {
      if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_MS) throw new ImmichError('invalid-limits')
    } else {
      if (!Number.isSafeInteger(value) || value < 1) throw new ImmichError('invalid-limits')
    }
    merged[name] = value
  }
  return Object.freeze(merged)
}

function decodeBase64Sha1(value) {
  if (typeof value !== 'string' || !BASE64_SHA1_RE.test(value)) {
    throw new ImmichError('bad-response')
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length !== 20 || bytes.toString('base64') !== value) {
    throw new ImmichError('bad-response')
  }
  return `sha1:${bytes.toString('hex')}`
}

/**
 * Validates all Immich fields we rely on and returns only the normalized photo fields.
 * A missing or unexpected field throws ImmichError('bad-response').
 */
export function normalizeAsset(raw) {
  if (!isPlainObject(raw)) throw new ImmichError('bad-response')

  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) throw new ImmichError('bad-response')
  const id = raw.id.toLowerCase()
  const sha1 = decodeBase64Sha1(raw.checksum)

  const added = parseIsoDateTime(raw.createdAt)
  const changed = parseIsoDateTime(raw.updatedAt)
  const taken = parseIsoDateTime(raw.localDateTime, true)
  if (added === null || changed === null || taken === null) throw new ImmichError('bad-response')

  if (typeof raw.isEdited !== 'boolean') throw new ImmichError('bad-response')
  if (typeof raw.type !== 'string' || !KNOWN_ASSET_TYPES.has(raw.type)) throw new ImmichError('bad-response')
  if (typeof raw.visibility !== 'string' || !KNOWN_VISIBILITIES.has(raw.visibility)) throw new ImmichError('bad-response')
  if (typeof raw.isArchived !== 'boolean') throw new ImmichError('bad-response')
  if (typeof raw.isTrashed !== 'boolean') throw new ImmichError('bad-response')
  if (typeof raw.isOffline !== 'boolean') throw new ImmichError('bad-response')
  if (raw.libraryId !== null && typeof raw.libraryId !== 'string') throw new ImmichError('bad-response')
  if (typeof raw.originalFileName !== 'string') throw new ImmichError('bad-response')
  if (typeof raw.originalMimeType !== 'string' || raw.originalMimeType.length === 0) {
    throw new ImmichError('bad-response')
  }

  if (raw.exifInfo !== undefined && raw.exifInfo !== null) {
    if (!isPlainObject(raw.exifInfo)) throw new ImmichError('bad-response')
    if (raw.exifInfo.make !== undefined && raw.exifInfo.make !== null && typeof raw.exifInfo.make !== 'string') {
      throw new ImmichError('bad-response')
    }
  }

  return {
    id,
    sha1,
    added,
    changed,
    taken,
    edited: raw.isEdited
  }
}

/**
 * Single eligibility rule used by search passes, previews and approvals.
 * Accepts a raw Immich asset object and a start date/timestamp.
 */
export function eligible(asset, start) {
  const startMs = parseStartDate(start)
  if (!isPlainObject(asset)) return { ok: false, reason: 'invalid-asset' }
  if (asset.type !== 'IMAGE') return { ok: false, reason: 'not-image' }
  if (asset.isTrashed !== false) return { ok: false, reason: 'trashed' }
  if (asset.visibility === 'locked') return { ok: false, reason: 'locked' }
  if (asset.isArchived === true || asset.visibility === 'archive') return { ok: false, reason: 'archived' }
  if (asset.visibility !== 'timeline') return { ok: false, reason: 'not-timeline' }
  if (asset.isOffline !== false) return { ok: false, reason: 'offline' }
  // For files in an external library Immich's checksum is a hash of the path, not of the file,
  // so an unfinished crop could never be told from a finished one.
  if (asset.libraryId !== null) return { ok: false, reason: 'external-library' }

  const addedMs = parseIsoDateTime(asset.createdAt)
  if (addedMs === null || addedMs < startMs) return { ok: false, reason: 'before-start' }

  const mime = typeof asset.originalMimeType === 'string' ? asset.originalMimeType.toLowerCase() : ''
  if (!ELIGIBLE_MIME_TYPES.has(mime)) return { ok: false, reason: 'unsupported-type' }

  const fileName = typeof asset.originalFileName === 'string' ? asset.originalFileName.trim() : ''
  if (SCREENSHOT_RE.test(fileName)) return { ok: false, reason: 'screenshot' }

  const make = typeof asset.exifInfo?.make === 'string' ? asset.exifInfo.make.trim() : ''
  if (!make) return { ok: false, reason: 'no-camera-make' }

  return { ok: true }
}

/**
 * Sniffs JPEG or WebP purely from magic bytes. Never trusts Content-Type.
 * Returns 'image/jpeg', 'image/webp', null (need more bytes), or false (definitely neither).
 */
function sniffImageBytes(buf, final) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  if (buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return 'image/webp'
  }
  if (final || buf.length >= 12) return false
  return null
}

function parseDeclaredLength(header) {
  if (header === undefined) return null
  if (typeof header !== 'string' || !CONTENT_LENGTH_RE.test(header.trim())) {
    throw new ImmichError('bad-response')
  }
  const value = Number(header.trim())
  if (!Number.isSafeInteger(value) || value < 0) throw new ImmichError('bad-response')
  return value
}

function validateSignal(signal) {
  if (signal === undefined) return undefined
  if (!signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') {
    throw new ImmichError('invalid-signal')
  }
  return signal
}

function checkPermissions(permissions) {
  if (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string')) {
    throw new ImmichError('bad-response')
  }
  if (permissions.includes('all')) {
    throw new ImmichError('key-permissions', 'has-all')
  }
  const unique = new Set(permissions)
  const required = new Set(REQUIRED_PERMISSIONS)
  for (const p of unique) {
    if (!required.has(p)) throw new ImmichError('key-permissions', 'extra-permissions')
  }
  for (const p of required) {
    if (!unique.has(p)) throw new ImmichError('key-permissions', 'missing-permissions')
  }
  if (permissions.length !== REQUIRED_PERMISSIONS.length) {
    throw new ImmichError('key-permissions', 'extra-permissions')
  }
}

function parseVersion(body) {
  if (!isPlainObject(body)) throw new ImmichError('bad-response')
  const { major, minor, patch, prerelease = null } = body
  if (!Number.isSafeInteger(major) || major < 0 ||
      !Number.isSafeInteger(minor) || minor < 0 ||
      !Number.isSafeInteger(patch) || patch < 0 ||
      (prerelease !== null && (!Number.isSafeInteger(prerelease) || prerelease < 0))) {
    throw new ImmichError('bad-response')
  }
  const version = prerelease === null ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch}-${prerelease}`
  return { version, major, minor, patch, prerelease }
}

function parseJsonBuffer(buf, contentType) {
  if (typeof contentType !== 'string' || !JSON_CONTENT_TYPE_RE.test(contentType)) {
    throw new ImmichError('bad-response')
  }
  let text
  try {
    text = utf8.decode(buf)
  } catch {
    throw new ImmichError('bad-response')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ImmichError('bad-response')
  }
}

export function createImmichClient({ address, key, start, limits: limitOverrides } = {}) {
  const endpoint = parseAddress(address)
  const apiKey = parseKey(key)
  const startMs = parseStartDate(start)
  const startIso = new Date(startMs).toISOString()
  const limits = parseLimits(limitOverrides)

  // Dedicated non-keep-alive agent so sockets close immediately after each reply or failure.
  const agent = new Agent({ keepAlive: false })

  let active = 0
  let closed = false
  let closePromise = null
  const queue = []
  const activeCalls = new Set()
  const pendingCleanups = new Set()

  function trackCleanup(promise) {
    pendingCleanups.add(promise)
    promise.finally(() => pendingCleanups.delete(promise))
    return promise
  }

  function pump() {
    while (!closed && active < limits.maxConcurrent && queue.length > 0) {
      const entry = queue.shift()
      if (entry.settled) continue
      entry.start()
    }
  }

  /**
   * Acquires a concurrency slot, enforces the per-call deadline across queueing + I/O,
   * handles external AbortSignal (freeing queue/active slots immediately), and wires close().
   */
  function runWithSlot(timeoutMs, externalSignal, task) {
    validateSignal(externalSignal)
    if (closed) return Promise.reject(new ImmichError('closed'))
    if (externalSignal?.aborted) return Promise.reject(new ImmichError('aborted'))
    if (active >= limits.maxConcurrent && queue.length >= limits.maxQueue) {
      return Promise.reject(new ImmichError('busy'))
    }

    return new Promise((resolve, reject) => {
      const controller = new AbortController()
      const call = {
        settled: false,
        inQueue: false,
        hasSlot: false,
        timer: null,
        cancelError: null,
        releaseSlot() {
          if (!call.hasSlot) return
          call.hasSlot = false
          active--
          pump()
        },
        cleanupListeners() {
          if (call.timer) {
            clearTimeout(call.timer)
            call.timer = null
          }
          if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort)
          }
        },
        abort(error) {
          if (call.cancelError) return
          call.cancelError = error
          call.cleanupListeners()
          if (call.inQueue) {
            call.inQueue = false
            const idx = queue.indexOf(call)
            if (idx !== -1) queue.splice(idx, 1)
            call.settled = true
            reject(error)
            return
          }
          controller.abort(error)
          // Free the concurrency slot immediately when aborted/timed-out/closed.
          call.releaseSlot()
        },
        start() {
          call.inQueue = false
          if (call.settled || call.cancelError) return
          if (closed) {
            call.settled = true
            call.cleanupListeners()
            reject(new ImmichError('closed'))
            return
          }
          call.hasSlot = true
          active++
          activeCalls.add(call)
          const running = Promise.resolve()
            .then(() => task(controller.signal))
            .then(
              value => {
                call.settled = true
                activeCalls.delete(call)
                call.cleanupListeners()
                call.releaseSlot()
                resolve(value)
              },
              err => {
                call.settled = true
                activeCalls.delete(call)
                call.cleanupListeners()
                call.releaseSlot()
                if (call.cancelError) {
                  reject(call.cancelError)
                } else if (err instanceof ImmichError) {
                  reject(err)
                } else {
                  reject(new ImmichError('unreachable', 'network'))
                }
              }
            )
          trackCleanup(running)
        }
      }

      const onExternalAbort = () => call.abort(new ImmichError('aborted'))
      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
      call.timer = setTimeout(() => {
        // Still in our own queue: Immich was never asked, so this says nothing about it.
        call.abort(call.inQueue ? new ImmichError('busy') : new ImmichError('unreachable', 'timeout'))
      }, timeoutMs)

      if (active < limits.maxConcurrent) {
        call.start()
      } else {
        call.inQueue = true
        queue.push(call)
      }
    })
  }

  /**
   * Opens a single HTTP request to 127.0.0.1:<port>, sending x-api-key only when requested.
   * Resolves with `{ req, res }` on response headers or rejects with ImmichError.
   */
  function sendRequest({ method, path, body, auth = true, accept = 'application/json', signal }) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
        return
      }

      let settled = false
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
      const reqHeaders = { Accept: accept }
      if (auth) reqHeaders['x-api-key'] = apiKey
      if (payload !== null) {
        reqHeaders['Content-Type'] = 'application/json'
        reqHeaders['Content-Length'] = String(payload.length)
      }

      const req = httpRequest({
        host: endpoint.host,
        port: endpoint.port,
        method,
        path,
        headers: reqHeaders,
        agent
      })

      const finish = (err, value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        if (err) {
          req.destroy()
          reject(err)
        } else {
          resolve(value)
        }
      }

      const onAbort = () => {
        const reason = signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted')
        finish(reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })

      req.on('error', () => {
        if (signal.aborted) {
          finish(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
        } else {
          finish(new ImmichError('unreachable', 'network'))
        }
      })

      req.on('close', () => {
        if (!settled) {
          if (signal.aborted) {
            finish(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
          } else {
            finish(new ImmichError('unreachable', 'network'))
          }
        }
      })

      req.on('response', res => {
        if (settled || signal.aborted) {
          res.resume()
          res.destroy()
          req.destroy()
          return
        }
        // Attach a no-op error listener right away so destroyed responses never throw unhandled errors.
        res.on('error', () => {})
        finish(null, { req, res })
      })

      if (payload !== null) req.end(payload)
      else req.end()
    })
  }

  function mapStatusError(statusCode, { on400 = 'bad-response', on404 = 'bad-response' } = {}) {
    if (statusCode >= 300 && statusCode < 400) return new ImmichError('redirect')
    if (statusCode === 401 || statusCode === 403) return new ImmichError('key-refused')
    if (statusCode === 400) return new ImmichError(on400)
    if (statusCode === 404) return new ImmichError(on404)
    if (statusCode >= 500 && statusCode < 600) return new ImmichError('unreachable', 'server-error')
    return new ImmichError('bad-response')
  }

  function readBuffer(req, res, { maxBytes, signal, sniffImage = false }) {
    return new Promise((resolve, reject) => {
      let settled = false
      const chunks = []
      let total = 0
      let sniffedType = null

      const finish = (err, value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        res.removeListener('data', onData)
        res.removeListener('end', onEnd)
        res.removeListener('error', onError)
        res.removeListener('close', onClose)
        if (err) {
          res.destroy()
          req.destroy()
          reject(err)
        } else {
          resolve(value)
        }
      }

      const onAbort = () => {
        finish(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
      }

      const onData = chunk => {
        total += chunk.length
        if (total > maxBytes) {
          finish(new ImmichError('too-big'))
          return
        }
        chunks.push(chunk)
        if (sniffImage && sniffedType === null) {
          const head = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
          const detected = sniffImageBytes(head, false)
          if (detected === false) {
            finish(new ImmichError('wrong-type'))
            return
          }
          if (typeof detected === 'string') sniffedType = detected
        }
      }

      const onEnd = () => {
        if (!res.complete) {
          finish(new ImmichError('unreachable', 'truncated'))
          return
        }
        const buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
        if (sniffImage) {
          const detected = sniffedType ?? sniffImageBytes(buffer, true)
          if (typeof detected !== 'string') {
            finish(new ImmichError('wrong-type'))
            return
          }
          finish(null, { bytes: buffer, type: detected })
          return
        }
        finish(null, buffer)
      }

      const onError = () => {
        if (signal.aborted) {
          finish(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
        } else {
          finish(new ImmichError('unreachable', 'network'))
        }
      }

      const onClose = () => {
        if (!settled) {
          if (signal.aborted) {
            finish(signal.reason instanceof ImmichError ? signal.reason : new ImmichError('aborted'))
          } else {
            finish(new ImmichError('unreachable', 'truncated'))
          }
        }
      }

      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      res.on('data', onData)
      res.on('end', onEnd)
      res.on('error', onError)
      res.on('close', onClose)
    })
  }

  async function requestJson({ method, path, body, auth = true, signal, on400, on404, requireDate = false }) {
    const { req, res } = await sendRequest({ method, path, body, auth, accept: 'application/json', signal })
    const statusCode = res.statusCode ?? 0
    if (statusCode !== 200) {
      res.destroy()
      req.destroy()
      throw mapStatusError(statusCode, { on400, on404 })
    }
    let serverTime = null
    if (requireDate) {
      serverTime = parseHttpDate(res.headers.date)
      if (serverTime === null) {
        res.destroy()
        req.destroy()
        throw new ImmichError('bad-response')
      }
    }
    let declaredLength
    try {
      declaredLength = parseDeclaredLength(res.headers['content-length'])
    } catch (err) {
      res.destroy()
      req.destroy()
      throw err
    }
    if (declaredLength !== null && declaredLength > limits.maxJsonBytes) {
      res.destroy()
      req.destroy()
      throw new ImmichError('too-big')
    }
    const buf = await readBuffer(req, res, { maxBytes: limits.maxJsonBytes, signal })
    const data = parseJsonBuffer(buf, res.headers['content-type'])
    return { data, serverTime }
  }

  async function checkKey({ signal } = {}) {
    return runWithSlot(limits.checkTimeoutMs, signal, async callSignal => {
      const { data: keyInfo } = await requestJson({
        method: 'GET',
        path: '/api/api-keys/me',
        auth: true,
        signal: callSignal
      })
      if (!isPlainObject(keyInfo)) throw new ImmichError('bad-response')
      checkPermissions(keyInfo.permissions)

      const { data: versionBody } = await requestJson({
        method: 'GET',
        path: '/api/server/version',
        auth: false,
        signal: callSignal
      })
      const versionInfo = parseVersion(versionBody)
      return {
        ...versionInfo,
        permissions: [...REQUIRED_PERMISSIONS]
      }
    })
  }

  async function searchPage({ page = 1, updatedAfter, signal } = {}) {
    if (!Number.isSafeInteger(page) || page < 1) throw new ImmichError('invalid-page')
    if (page > limits.maxPages) throw new ImmichError('too-many-pages')
    const updatedAfterIso = updatedAfter !== undefined ? new Date(parseTimestampInput(updatedAfter)).toISOString() : undefined

    return runWithSlot(limits.searchTimeoutMs, signal, async callSignal => {
      const payload = {
        type: 'IMAGE',
        visibility: 'timeline',
        withExif: true,
        order: 'asc',
        size: limits.pageSize,
        page,
        createdAfter: startIso
      }
      if (updatedAfterIso !== undefined) payload.updatedAfter = updatedAfterIso

      const { data, serverTime } = await requestJson({
        method: 'POST',
        path: '/api/search/metadata',
        body: payload,
        auth: true,
        signal: callSignal,
        requireDate: true
      })

      if (!isPlainObject(data) || !isPlainObject(data.assets) || !Array.isArray(data.assets.items)) {
        throw new ImmichError('bad-response')
      }

      let nextPage = null
      if (data.assets.nextPage !== null) {
        if (typeof data.assets.nextPage !== 'string' || !DIGITS_RE.test(data.assets.nextPage)) {
          throw new ImmichError('bad-response')
        }
        const parsedNext = Number(data.assets.nextPage)
        if (!Number.isSafeInteger(parsedNext)) throw new ImmichError('bad-response')
        if (parsedNext <= page) throw new ImmichError('page-stalled')
        if (parsedNext > limits.maxPages) throw new ImmichError('too-many-pages')
        nextPage = parsedNext
      }

      const items = data.assets.items.map(raw => {
        const photo = normalizeAsset(raw)
        const check = eligible(raw, startMs)
        return {
          ...photo,
          eligible: check.ok,
          reason: check.ok ? null : check.reason
        }
      })

      return { serverTime, items, nextPage }
    })
  }

  async function checkPhoto(id, { signal } = {}) {
    const normalizedId = parseUuid(id)

    try {
      return await runWithSlot(limits.checkTimeoutMs, signal, async callSignal => {
      let response
      try {
        response = await sendRequest({
          method: 'GET',
          path: `/api/assets/${normalizedId}`,
          auth: true,
          accept: 'application/json',
          signal: callSignal
        })
      } catch (err) {
        if (err instanceof ImmichError && err.code === 'unreachable') {
          return { status: 'unreachable' }
        }
        throw err
      }

      const { req, res } = response
      const statusCode = res.statusCode ?? 0

      if (statusCode === 200) {
        let declaredLength
        try {
          declaredLength = parseDeclaredLength(res.headers['content-length'])
        } catch (err) {
          res.destroy()
          req.destroy()
          throw err
        }
        if (declaredLength !== null && declaredLength > limits.maxJsonBytes) {
          res.destroy()
          req.destroy()
          throw new ImmichError('too-big')
        }
        let buf
        try {
          buf = await readBuffer(req, res, { maxBytes: limits.maxJsonBytes, signal: callSignal })
        } catch (err) {
          if (err instanceof ImmichError && err.code === 'unreachable') {
            return { status: 'unreachable' }
          }
          throw err
        }
        const raw = parseJsonBuffer(buf, res.headers['content-type'])
        const photo = normalizeAsset(raw)
        if (photo.id !== normalizedId) throw new ImmichError('bad-response')
        const check = eligible(raw, startMs)
        if (check.ok) return { status: 'ok', photo }
        return { status: 'not-eligible', reason: check.reason, photo }
      }

      res.destroy()
      req.destroy()

      if (statusCode === 401 || statusCode === 403) return { status: 'key-refused' }
      if (statusCode >= 500 && statusCode < 600) return { status: 'unreachable' }
      if (statusCode >= 300 && statusCode < 400) throw new ImmichError('redirect')

      if (statusCode === 400) {
        // Distinguish a missing/unshared individual photo from partner sharing being turned off.
        try {
          const { data } = await requestJson({
            method: 'POST',
            path: '/api/search/metadata',
            body: {
              type: 'IMAGE',
              visibility: 'timeline',
              withExif: true,
              order: 'asc',
              size: 1,
              page: 1
            },
            auth: true,
            signal: callSignal
          })
          if (!isPlainObject(data) || !isPlainObject(data.assets) || !Array.isArray(data.assets.items)) {
            throw new ImmichError('bad-response')
          }
          return { status: data.assets.items.length > 0 ? 'gone' : 'sharing-off' }
        } catch (err) {
          if (err instanceof ImmichError) {
            if (err.code === 'key-refused') return { status: 'key-refused' }
            if (err.code === 'unreachable') return { status: 'unreachable' }
          }
          throw err
        }
      }

      throw new ImmichError('bad-response')
      })
    } catch (err) {
      if (err instanceof ImmichError && err.code === 'unreachable') {
        return { status: 'unreachable' }
      }
      throw err
    }
  }

  async function fetchImage(id, size, { signal } = {}) {
    const normalizedId = parseUuid(id)
    if (size !== 'preview' && size !== 'thumbnail') throw new ImmichError('invalid-size')

    return runWithSlot(limits.imageTimeoutMs, signal, async callSignal => {
      const { req, res } = await sendRequest({
        method: 'GET',
        path: `/api/assets/${normalizedId}/thumbnail?size=${size}&edited=true`,
        auth: true,
        accept: 'image/webp,image/jpeg',
        signal: callSignal
      })
      const statusCode = res.statusCode ?? 0
      if (statusCode !== 200) {
        res.destroy()
        req.destroy()
        // A 400 can also mean sharing was switched off, so only checkPhoto() may say 'gone'.
        throw mapStatusError(statusCode, { on400: 'photo-refused', on404: 'not-ready' })
      }
      let declaredLength
      try {
        declaredLength = parseDeclaredLength(res.headers['content-length'])
      } catch (err) {
        res.destroy()
        req.destroy()
        throw err
      }
      if (declaredLength !== null && declaredLength > limits.maxImageBytes) {
        res.destroy()
        req.destroy()
        throw new ImmichError('too-big')
      }
      return readBuffer(req, res, { maxBytes: limits.maxImageBytes, signal: callSignal, sniffImage: true })
    })
  }

  function getPreview(id, options) {
    return fetchImage(id, 'preview', options)
  }

  function getThumbnail(id, options) {
    return fetchImage(id, 'thumbnail', options)
  }

  async function downloadOriginal(id, destPath, { checksum, edited, signal } = {}) {
    const normalizedId = parseUuid(id)
    if (typeof destPath !== 'string' || destPath.length === 0 || destPath.includes('\0')) {
      throw new ImmichError('invalid-path')
    }
    if (typeof checksum !== 'string' || !SHA1_DIGEST_RE.test(checksum)) {
      throw new ImmichError('invalid-checksum')
    }
    // No default: guessing 'not edited' would let the uncropped original of a cropped photo through.
    if (typeof edited !== 'boolean') {
      throw new ImmichError('invalid-options')
    }

    return runWithSlot(limits.downloadTimeoutMs, signal, async callSignal => {
      const { req, res } = await sendRequest({
        method: 'GET',
        path: `/api/assets/${normalizedId}/original?edited=true`,
        auth: true,
        accept: '*/*',
        signal: callSignal
      })

      const statusCode = res.statusCode ?? 0
      if (statusCode !== 200) {
        res.destroy()
        req.destroy()
        throw mapStatusError(statusCode, { on400: 'photo-refused', on404: 'original-missing' })
      }

      let declaredLength
      try {
        declaredLength = parseDeclaredLength(res.headers['content-length'])
      } catch (err) {
        res.destroy()
        req.destroy()
        throw err
      }
      if (declaredLength !== null && declaredLength > limits.maxOriginalBytes) {
        res.destroy()
        req.destroy()
        throw new ImmichError('too-big')
      }
      if (declaredLength === 0) {
        res.destroy()
        req.destroy()
        throw new ImmichError('damaged')
      }

      const writeFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
      let fh = null
      let created = false

      const onAbort = () => {
        res.destroy()
        req.destroy()
      }
      callSignal.addEventListener('abort', onAbort, { once: true })

      try {
        if (callSignal.aborted) {
          throw callSignal.reason instanceof ImmichError ? callSignal.reason : new ImmichError('aborted')
        }

        try {
          fh = await open(destPath, writeFlags, 0o600)
          created = true
          await fh.chmod(0o600)
        } catch {
          res.destroy()
          req.destroy()
          throw new ImmichError('cannot-write')
        }
        if (callSignal.aborted) {
          throw callSignal.reason instanceof ImmichError ? callSignal.reason : new ImmichError('aborted')
        }

        const sha1 = createHash('sha1')
        const sha256 = createHash('sha256')
        let bytes = 0

        try {
          for await (const chunk of res) {
            if (callSignal.aborted) {
              throw callSignal.reason instanceof ImmichError ? callSignal.reason : new ImmichError('aborted')
            }
            bytes += chunk.length
            if (bytes > limits.maxOriginalBytes) {
              res.destroy()
              req.destroy()
              throw new ImmichError('too-big')
            }
            sha1.update(chunk)
            sha256.update(chunk)
            let written = 0
            while (written < chunk.length) {
              try {
                const writeRes = await fh.write(chunk, written, chunk.length - written, null)
                written += writeRes.bytesWritten
              } catch {
                res.destroy()
                req.destroy()
                throw new ImmichError('cannot-write')
              }
            }
          }
        } catch (err) {
          if (err instanceof ImmichError) throw err
          if (callSignal.aborted) {
            throw callSignal.reason instanceof ImmichError ? callSignal.reason : new ImmichError('aborted')
          }
          throw new ImmichError('unreachable', 'network')
        }

        if (callSignal.aborted) {
          throw callSignal.reason instanceof ImmichError ? callSignal.reason : new ImmichError('aborted')
        }
        if (!res.complete) {
          throw new ImmichError('unreachable', 'truncated')
        }
        if (bytes === 0) {
          throw new ImmichError('damaged')
        }

        const actualSha1 = `sha1:${sha1.digest('hex')}`
        const actualSha256 = `sha256:${sha256.digest('hex')}`

        if (edited) {
          if (actualSha1 === checksum) {
            throw new ImmichError('edit-not-ready')
          }
        } else if (actualSha1 !== checksum) {
          throw new ImmichError('damaged')
        }

        await fh.close()
        fh = null
        return { sha1: actualSha1, sha256: actualSha256, bytes }
      } catch (err) {
        res.destroy()
        req.destroy()
        if (fh) {
          await fh.close().catch(() => {})
          fh = null
        }
        if (created) {
          await unlink(destPath).catch(() => {})
        }
        throw err
      } finally {
        callSignal.removeEventListener('abort', onAbort)
        if (fh) {
          await fh.close().catch(() => {})
        }
      }
    })
  }

  function close() {
    if (closePromise) return closePromise
    closed = true
    const err = new ImmichError('closed')

    while (queue.length > 0) {
      const entry = queue[0]
      entry.abort(err)
    }
    for (const call of [...activeCalls]) {
      call.abort(err)
    }

    closePromise = Promise.allSettled([...pendingCleanups]).then(() => {
      agent.destroy()
    })
    return closePromise
  }

  function stats() {
    return {
      active,
      queued: queue.length,
      maxConcurrent: limits.maxConcurrent,
      maxQueue: limits.maxQueue,
      closed
    }
  }

  return {
    checkKey,
    searchPage,
    checkPhoto,
    getPreview,
    getThumbnail,
    downloadOriginal,
    eligible: asset => eligible(asset, startMs),
    close,
    stats
  }
}
