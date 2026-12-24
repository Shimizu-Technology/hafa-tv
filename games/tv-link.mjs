// Game server end of the private Unix domain socket (`games.sock`).
//
// Connects to the TV daemon's socket after verifying folder and socket
// ownership and permissions, speaks the six fixed JSON-line messages
// (<= 256 bytes each), closes the socket on any framing violation, and
// reconnects every 2 s.

import { lstatSync } from 'node:fs'
import { createConnection, isIP } from 'node:net'
import { dirname, isAbsolute } from 'node:path'
import { StartupError } from '../lan-tls.mjs'

export const MAX_MESSAGE_BYTES = 256
export const RECONNECT_MS = 2_000
export const SOCKET_DIR_MODE = 0o750
export const SOCKET_FILE_MODE = 0o660

const ATTEMPT_RE = /^[0-9a-f]{32}$/
const OUTBOUND_TYPES = new Set(['armed', 'shown', 'finish'])
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

const modeOf = stat => stat.mode & 0o7777

export function isAttemptId(value) {
  return typeof value === 'string' && ATTEMPT_RE.test(value)
}

export function isCanonicalIPv4(value) {
  if (typeof value !== 'string' || isIP(value) !== 4) return false
  const parts = value.split('.')
  if (parts.length !== 4) return false
  return parts.every(part => /^\d{1,3}$/.test(part) && String(Number(part)) === part && Number(part) <= 255)
}

export function parseDaemonMessage(lineBuffer) {
  if (!Buffer.isBuffer(lineBuffer) || lineBuffer.length === 0 || lineBuffer.length >= MAX_MESSAGE_BYTES) {
    return null
  }
  if (lineBuffer.includes(0x0d) || lineBuffer.includes(0x0a)) {
    return null
  }
  let parsed
  try {
    const text = UTF8_DECODER.decode(lineBuffer)
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const keys = Object.keys(parsed)
  const type = parsed.type
  if (type === 'open') {
    if (keys.length !== 3 || !Object.hasOwn(parsed, 'type') || !Object.hasOwn(parsed, 'attempt') || !Object.hasOwn(parsed, 'tv')) {
      return null
    }
    if (!isAttemptId(parsed.attempt) || !isCanonicalIPv4(parsed.tv)) {
      return null
    }
    return { type: 'open', attempt: parsed.attempt, tv: parsed.tv }
  }
  if (type === 'matched' || type === 'gone') {
    if (keys.length !== 2 || !Object.hasOwn(parsed, 'type') || !Object.hasOwn(parsed, 'attempt')) {
      return null
    }
    if (!isAttemptId(parsed.attempt)) {
      return null
    }
    return { type, attempt: parsed.attempt }
  }
  return null
}

export function formatGameMessage(type, attempt) {
  if (!OUTBOUND_TYPES.has(type)) {
    throw new RangeError(`Unsupported game socket message type: ${type}`)
  }
  if (!isAttemptId(attempt)) {
    throw new RangeError('Invalid attempt identifier')
  }
  const line = `${JSON.stringify({ type, attempt })}\n`
  if (Buffer.byteLength(line, 'utf8') > MAX_MESSAGE_BYTES) {
    throw new RangeError('Game socket message exceeds size limit')
  }
  return line
}

export function checkSocketOwnership(socketPath, expectedUid, expectedGid, statFn = lstatSync) {
  let parent
  try {
    parent = statFn(dirname(socketPath))
  } catch (error) {
    return { ok: false, reason: error?.code === 'ENOENT' ? 'missing-dir' : 'unreadable-dir' }
  }
  if (!parent.isDirectory() || parent.uid !== expectedUid || parent.gid !== expectedGid || modeOf(parent) !== SOCKET_DIR_MODE) {
    return { ok: false, reason: 'invalid-dir-owner' }
  }

  let sock
  try {
    sock = statFn(socketPath)
  } catch (error) {
    return { ok: false, reason: error?.code === 'ENOENT' ? 'missing-socket' : 'unreadable-socket' }
  }
  if (!sock.isSocket() || sock.uid !== expectedUid || sock.gid !== expectedGid || modeOf(sock) !== SOCKET_FILE_MODE) {
    return { ok: false, reason: 'invalid-socket-owner' }
  }

  return { ok: true }
}

export function createTvLink({
  socketPath,
  expectedUid,
  expectedGid,
  reconnectMs = RECONNECT_MS,
  onMessage = () => {},
  onConnect = () => {},
  onDisconnect = () => {},
  report = () => {},
  statFn = lstatSync,
  connectFn = createConnection,
} = {}) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath)) {
    throw new StartupError('invalid-games-socket')
  }
  if (!Number.isInteger(expectedUid) || expectedUid < 0 || !Number.isInteger(expectedGid) || expectedGid < 0) {
    throw new StartupError('invalid-games-socket-owner')
  }

  let socket = null
  let connected = false
  let started = false
  let closed = false
  let reconnectTimer = null
  let lastOwnerWarning = null

  function clearReconnect() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function scheduleReconnect() {
    if (closed || !started || reconnectTimer !== null) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!closed && started) attemptConnect()
    }, reconnectMs)
    reconnectTimer.unref?.()
  }

  function attemptConnect() {
    if (closed || !started || socket !== null) return
    const check = checkSocketOwnership(socketPath, expectedUid, expectedGid, statFn)
    if (!check.ok) {
      if (check.reason === 'invalid-dir-owner' || check.reason === 'invalid-socket-owner') {
        if (lastOwnerWarning !== check.reason) {
          lastOwnerWarning = check.reason
          report(`tvLink:${check.reason}`)
        }
      }
      scheduleReconnect()
      return
    }
    lastOwnerWarning = null

    let active
    try {
      active = connectFn(socketPath)
    } catch {
      scheduleReconnect()
      return
    }
    socket = active
    let buffer = Buffer.alloc(0)
    let didConnect = false
    let tornDown = false

    const teardown = () => {
      if (tornDown) return
      tornDown = true
      if (socket === active) socket = null
      const wasConnected = didConnect && connected
      connected = false
      if (wasConnected) {
        report('tvLinkDisconnected')
        onDisconnect()
      }
      scheduleReconnect()
    }

    active.on('connect', () => {
      if (closed || socket !== active) {
        active.destroy()
        return
      }
      didConnect = true
      connected = true
      report('tvLinkConnected')
      onConnect()
    })

    active.on('data', chunk => {
      if (closed || socket !== active) return
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      buffer = buffer.length === 0 ? piece : Buffer.concat([buffer, piece])
      while (true) {
        const nl = buffer.indexOf(0x0a)
        if (nl === -1) {
          if (buffer.length >= MAX_MESSAGE_BYTES) {
            report('tvLinkBadFrame')
            active.destroy()
            return
          }
          break
        }
        if (nl + 1 > MAX_MESSAGE_BYTES) {
          report('tvLinkBadFrame')
          active.destroy()
          return
        }
        const line = buffer.subarray(0, nl)
        buffer = buffer.subarray(nl + 1)
        const msg = parseDaemonMessage(line)
        if (!msg) {
          report('tvLinkBadFrame')
          active.destroy()
          return
        }
        onMessage(msg)
        if (closed || socket !== active || active.destroyed) return
      }
    })

    active.on('error', () => {
      active.destroy()
    })

    active.on('close', teardown)
  }

  function start() {
    if (closed || started) return
    started = true
    attemptConnect()
  }

  function send(type, attempt) {
    if (closed || !connected || !socket || socket.destroyed || !socket.writable) {
      return false
    }
    const frame = formatGameMessage(type, attempt)
    try {
      socket.write(frame)
      return true
    } catch {
      return false
    }
  }

  function close() {
    if (closed) return
    closed = true
    clearReconnect()
    if (socket) {
      const s = socket
      socket = null
      connected = false
      s.destroy()
    }
  }

  return {
    start,
    send,
    close,
    isConnected: () => connected,
  }
}
