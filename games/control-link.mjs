// Private HTTP/1.1 Unix domain socket (`control.sock`) for the control server.
//
// Verifies the control folder (owner, mode 0750, no ACLs, not a symlink),
// removes only this account's own stale socket, creates `control.sock` with
// mode 0660 before anyone can connect, and serves plain HTTP/1.1 with one
// request per connection, a 2 s hard deadline, 1 KiB request cap, 8 KiB
// response cap, exact JSON keys, and at most 4 simultaneous connections.

import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { lstatSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { isAbsolute, join, resolve } from 'node:path'
import { StartupError } from '../lan-tls.mjs'
import { readJsonBody } from './http.mjs'
import { neededPlayersForGame } from './room.mjs'

export const CONTROL_SOCKET_NAME = 'control.sock'
export const CONTROL_DIR_MODE = 0o750
export const CONTROL_SOCKET_MODE = 0o660
export const CONTROL_MAX_CONNECTIONS = 4
export const CONTROL_TIMEOUT_MS = 2_000
export const CONTROL_MAX_REQUEST_BYTES = 1024
export const CONTROL_MAX_RESPONSE_BYTES = 8 * 1024

const SOCKET_UMASK = 0o117
const PROBE_TIMEOUT_MS = 500
const ALLOWED_REFUSALS = new Set([
  'no-room',
  'stage-changed',
  'needs-players',
  'not-now',
  'unknown-setting',
  'unknown-player',
])

const modeOf = stat => stat.mode & 0o7777

function hasExactKeys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== expected.length) return false
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) return false
  }
  return true
}

function hasIncomingBody(req) {
  const len = req.headers['content-length']
  return Boolean(req.headers['transfer-encoding']) || (len !== undefined && Number(len) > 0)
}

export function hasNoAcl(dirPath, { execFn = execFileSync, platform = process.platform } = {}) {
  const args = platform === 'darwin' ? ['-lde', '--', dirPath] : ['-ld', '--', dirPath]
  let out
  try {
    out = execFn('/bin/ls', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (error) {
    if (error?.code === 'ENOENT' && platform !== 'darwin') {
      try {
        out = execFn('ls', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        return false
      }
    } else {
      return false
    }
  }
  if (typeof out !== 'string') return false
  const lines = out.split(/\r?\n/).filter(line => line.length > 0)
  if (lines.length !== 1) return false
  const modeField = lines[0].trimStart().split(/\s+/, 1)[0] ?? ''
  if (modeField.length < 10) return false
  if (modeField.slice(0, 10) !== 'drwxr-x---') return false
  if (modeField.includes('+')) return false
  return true
}

export function verifyControlDirectory(controlDir, {
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  checkNoAcl = hasNoAcl,
} = {}) {
  // `link/` and `link/.` would be followed before the link check below.
  if (typeof controlDir !== 'string' || !isAbsolute(controlDir) || resolve(controlDir) !== controlDir) {
    throw new StartupError('invalid-control-directory')
  }
  let stat
  try {
    stat = statFn(controlDir)
  } catch {
    throw new StartupError('invalid-control-directory')
  }
  if (
    stat.isSymbolicLink?.() ||
    !stat.isDirectory() ||
    stat.uid !== expectedUid ||
    modeOf(stat) !== CONTROL_DIR_MODE
  ) {
    throw new StartupError('invalid-control-directory')
  }
  if (!checkNoAcl(controlDir)) {
    throw new StartupError('invalid-control-directory')
  }
}

export function probeSocketLive(socketPath, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    let settled = false
    const finish = outcome => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(outcome)
    }
    const socket = createConnection(socketPath)
    const timer = setTimeout(() => finish('live'), timeoutMs)
    timer.unref?.()
    socket.once('connect', () => finish('live'))
    socket.once('error', error => {
      if (error?.code === 'ECONNREFUSED') finish('stale')
      else if (error?.code === 'ENOENT') finish('missing')
      else finish('error')
    })
  })
}

export async function removeOwnStaleSocket(socketPath, {
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  unlinkFn = unlinkSync,
  probeFn = probeSocketLive,
} = {}) {
  let stat
  try {
    stat = statFn(socketPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new StartupError('invalid-control-socket')
  }
  if (stat.isSymbolicLink?.() || !stat.isSocket() || stat.uid !== expectedUid) {
    throw new StartupError('invalid-control-socket')
  }
  const status = await probeFn(socketPath)
  if (status === 'live') {
    throw new StartupError('control-socket-in-use')
  }
  if (status === 'missing') return
  if (status !== 'stale') {
    throw new StartupError('invalid-control-socket')
  }

  let recheck
  try {
    recheck = statFn(socketPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new StartupError('invalid-control-socket')
  }
  if (recheck.isSymbolicLink?.() || !recheck.isSocket() || recheck.uid !== expectedUid) {
    throw new StartupError('invalid-control-socket')
  }
  try {
    unlinkFn(socketPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new StartupError('invalid-control-socket')
    }
  }
}

export function buildControlState({ settings, packs, room }) {
  const packList = (packs instanceof Map ? [...packs.values()] : packs).map(pack => ({
    id: pack.id,
    title: pack.title,
    kind: pack.kind,
  }))
  const state = room ? room.getState() : null
  let roomSummary = null
  if (state && state.status !== 'closed') {
    const isDraw = state.status === 'playing' && state.game?.kind === 'draw'
    const canSkip = isDraw && (state.game.stage === 'draw-watch' || state.game.stage === 'draw-guess')
    const game = state.status === 'playing'
      ? state.game.kind
      : state.status === 'results'
        ? (state.lastResult?.game ?? null)
        : null
    roomSummary = {
      status: state.status,
      game,
      stage: state.stageNumber,
      needed: neededPlayersForGame(settings.game),
      canSkip,
      turnPlayerId: isDraw && state.players.some(player => player.id === state.game.turn.drawerId)
        ? state.game.turn.drawerId
        : null,
      players: state.players.map(player => ({
        id: player.id,
        avatar: player.avatar,
        name: player.name ?? '',
        score: player.score,
        isHost: player.id === state.hostId,
        connected: player.connected,
        away: player.away,
      })),
    }
  }
  return {
    v: 1,
    settings: {
      game: settings.game,
      pack: settings.pack,
      matchLength: settings.matchLength,
      drawLength: settings.drawLength,
      time: settings.time,
    },
    packs: packList,
    room: roomSummary,
  }
}

function mapRefusalCode(code) {
  if (code === 'room-closed') return 'no-room'
  if (ALLOWED_REFUSALS.has(code)) return code
  return 'not-now'
}

export async function startControlLink({
  controlDir,
  hub,
  packs,
  getSettings,
  setSetting,
  expectedUid = process.geteuid(),
  statFn = lstatSync,
  unlinkFn = unlinkSync,
  checkNoAcl = hasNoAcl,
  probeFn = probeSocketLive,
  maxConnections = CONTROL_MAX_CONNECTIONS,
  timeoutMs = CONTROL_TIMEOUT_MS,
  maxRequestBytes = CONTROL_MAX_REQUEST_BYTES,
  maxResponseBytes = CONTROL_MAX_RESPONSE_BYTES,
  report = () => {},
} = {}) {
  verifyControlDirectory(controlDir, { expectedUid, statFn, checkNoAcl })
  const socketPath = join(controlDir, CONTROL_SOCKET_NAME)
  await removeOwnStaleSocket(socketPath, { expectedUid, statFn, unlinkFn, probeFn })

  const sockets = new Set()
  const timers = new WeakMap()
  const seenRequest = new WeakSet()
  const badSockets = new WeakSet()
  let closed = false

  function sendJson(req, res, status, payload, destroyAfter = false) {
    if (res.destroyed || req.socket?.destroyed) return
    const text = JSON.stringify(payload)
    const byteLength = Buffer.byteLength(text, 'utf8')
    if (byteLength > maxResponseBytes) {
      report('controlResponseOversized')
      const fallback = '{"error":"oversized"}'
      res.writeHead(500, {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(fallback, 'utf8')),
        'Cache-Control': 'no-store',
        Connection: 'close',
      })
      res.end(fallback, () => req.socket?.destroy?.())
      return
    }
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': String(byteLength),
      'Cache-Control': 'no-store',
      Connection: 'close',
    })
    res.end(text, () => {
      if (destroyAfter || !req.complete) {
        req.socket?.destroy?.()
      }
    })
  }

  function currentState() {
    return buildControlState({
      settings: getSettings(),
      packs,
      room: hub.getRoom(),
    })
  }

  async function onRequest(req, res, expect = false) {
    const socket = req.socket
    if (closed || seenRequest.has(socket)) {
      socket?.destroy?.()
      return
    }
    seenRequest.add(socket)

    if (req.httpVersion !== '1.1') {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    const path = req.url
    if (path === '/state') {
      if (req.method !== 'GET' || hasIncomingBody(req)) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      sendJson(req, res, 200, currentState())
      return
    }

    if (
      req.method !== 'POST' ||
      (path !== '/set' && path !== '/start' && path !== '/skip' && path !== '/remove' && path !== '/end')
    ) {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    if (expect) res.writeContinue?.()

    let body
    try {
      body = await readJsonBody(req, {
        allowEmpty: false,
        allowAnyJson: false,
        maxBytes: maxRequestBytes,
        timeoutMs,
      })
    } catch {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }

    // Bytes after the body already got a 400, so nothing in the request may count.
    if (closed || res.destroyed || socket.destroyed || badSockets.has(socket)) return

    if (path === '/set') {
      if (!hasExactKeys(body, ['key', 'value']) || typeof body.key !== 'string' || typeof body.value !== 'string') {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      const resSet = setSetting(body.key, body.value)
      if (!resSet.ok) {
        sendJson(req, res, 409, { error: mapRefusalCode(resSet.code) })
        return
      }
      sendJson(req, res, 200, currentState())
      return
    }

    if (path === '/start') {
      if (!hasExactKeys(body, ['stage']) || !Number.isSafeInteger(body.stage)) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      if (!hub.getRoom()) {
        sendJson(req, res, 409, { error: 'no-room' })
        return
      }
      const result = hub.dispatch({ type: 'operator-start', stage: body.stage })
      if (!result.ok) {
        sendJson(req, res, 409, { error: mapRefusalCode(result.code) })
        return
      }
      sendJson(req, res, 200, currentState())
      return
    }

    if (path === '/skip') {
      if (!hasExactKeys(body, ['stage']) || !Number.isSafeInteger(body.stage)) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      if (!hub.getRoom()) {
        sendJson(req, res, 409, { error: 'no-room' })
        return
      }
      const result = hub.dispatch({ type: 'operator-skip', stage: body.stage })
      if (!result.ok) {
        sendJson(req, res, 409, { error: mapRefusalCode(result.code) })
        return
      }
      sendJson(req, res, 200, currentState())
      return
    }

    if (path === '/remove') {
      if (
        !hasExactKeys(body, ['playerId', 'stage']) ||
        typeof body.playerId !== 'string' ||
        body.playerId === '' ||
        !Number.isSafeInteger(body.stage)
      ) {
        sendJson(req, res, 400, { error: 'bad-request' }, true)
        return
      }
      hub.tick()
      if (!hub.getRoom()) {
        sendJson(req, res, 409, { error: 'no-room' })
        return
      }
      const result = hub.dispatch({
        type: 'operator-remove',
        targetPlayerId: body.playerId,
        stage: body.stage,
      })
      if (!result.ok) {
        sendJson(req, res, 409, { error: mapRefusalCode(result.code) })
        return
      }
      sendJson(req, res, 200, currentState())
      return
    }

    // POST /end
    if (!hasExactKeys(body, ['stage']) || !Number.isSafeInteger(body.stage)) {
      sendJson(req, res, 400, { error: 'bad-request' }, true)
      return
    }
    hub.tick()
    const activeRoom = hub.getRoom()
    if (!activeRoom || activeRoom.getState().status === 'closed') {
      sendJson(req, res, 409, { error: 'no-room' })
      return
    }
    if (activeRoom.getState().stageNumber !== body.stage) {
      sendJson(req, res, 409, { error: 'stage-changed' })
      return
    }
    const result = hub.dispatch({ type: 'remote-key', key: 'end-game' })
    if (!result.ok) {
      sendJson(req, res, 409, { error: mapRefusalCode(result.code) })
      return
    }
    sendJson(req, res, 200, currentState())
  }

  const server = createServer({
    headersTimeout: timeoutMs,
    requestTimeout: timeoutMs,
    keepAliveTimeout: 0,
    maxHeaderSize: maxRequestBytes,
  }, (req, res) => void onRequest(req, res, false))

  server.prependListener('connection', socket => {
    if (closed || sockets.size >= maxConnections) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    const timer = setTimeout(() => socket.destroy(), timeoutMs)
    timer.unref?.()
    timers.set(socket, timer)
    socket.once('close', () => {
      sockets.delete(socket)
      const activeTimer = timers.get(socket)
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer)
        timers.delete(socket)
      }
    })
    socket.on('error', () => socket.destroy())
  })

  server.on('checkContinue', (req, res) => void onRequest(req, res, true))
  server.on('checkExpectation', (req, res) => {
    sendJson(req, res, 400, { error: 'bad-request' }, true)
  })
  server.on('clientError', (_error, socket) => {
    badSockets.add(socket)
    if (!socket.writable || socket.writableEnded) {
      socket.destroy()
      return
    }
    const body = '{"error":"bad-request"}'
    socket.end(
      `HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
      () => socket.destroy(),
    )
  })

  let closing = null
  function close() {
    if (closing) return closing
    closed = true
    closing = new Promise(resolve => {
      for (const socket of sockets) {
        const activeTimer = timers.get(socket)
        if (activeTimer !== undefined) {
          clearTimeout(activeTimer)
          timers.delete(socket)
        }
        socket.destroy()
      }
      sockets.clear()
      if (!server.listening) {
        resolve()
        return
      }
      server.close(() => resolve())
    })
    return closing
  }

  try {
    // listen() makes the socket file before it returns, so no other code ever runs under this mask.
    const prevMask = process.umask(SOCKET_UMASK)
    try {
      server.listen(socketPath)
    } finally {
      process.umask(prevMask)
    }
    await once(server, 'listening')
  } catch (error) {
    await close()
    if (error instanceof StartupError) throw error
    throw new StartupError('invalid-control-socket')
  }

  try {
    const sockStat = statFn(socketPath)
    if (
      sockStat.isSymbolicLink?.() ||
      !sockStat.isSocket() ||
      sockStat.uid !== expectedUid ||
      modeOf(sockStat) !== CONTROL_SOCKET_MODE
    ) {
      throw new StartupError('invalid-control-socket')
    }
  } catch (error) {
    await close()
    if (error instanceof StartupError) throw error
    throw new StartupError('invalid-control-socket')
  }

  return {
    socketPath,
    close,
  }
}
