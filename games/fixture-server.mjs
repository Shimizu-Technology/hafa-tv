// Local fixture server for building and testing Hafa TV game pages (part 1).
//
// Wraps the real `games/room.mjs` and `games/content.mjs` (never mocks rules or art),
// exposing both the guest (phone) HTTP server and the party screen HTTP server on
// 127.0.0.1 with port 0 by default. Supports simulated players and manual clock
// stepping for fast, deterministic tests and browser visual checks.

import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRoom } from './room.mjs'
import { loadContent } from './content.mjs'
import { drawingSnapshot } from './drawing.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(MODULE_DIR, 'public')
const SCREEN_DIR = path.join(MODULE_DIR, 'screen')

const ALLOWED_DO_TYPES = new Set([
  'set-name',
  'start-game',
  'answer',
  'draw-batch',
  'draw-clear',
  'skip-drawing',
  'remove-player',
  'leave',
])

const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
})

const MAX_BODY_BYTES = 4096
const STREAM_BEAT_MS = 3000
const HERE_TIMEOUT_MS = 6000
const JOIN_STREAM_TIMEOUT_MS = 10_000
const RESTART_DELAY_MS = 5000
const COOKIE_NAME = 'hafagame'

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function cryptoRandom() {
  return crypto.randomBytes(4).readUInt32BE(0) / 0x1_0000_0000
}

function parseCookies(header) {
  const map = new Map()
  if (typeof header !== 'string' || header.trim() === '') return map
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) map.set(key, val)
  }
  return map
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let settled = false
    const fail = (status, code) => {
      if (settled) return
      settled = true
      const err = new Error(code)
      err.status = status
      err.code = code
      reject(err)
    }
    req.on('data', chunk => {
      if (settled) return
      total += chunk.length
      if (total > limit) {
        req.destroy()
        fail(413, 'body-too-large')
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('invalid-json')
          err.status = 400
          err.code = 'invalid-json'
          reject(err)
          return
        }
        resolve(parsed)
      } catch {
        const err = new Error('invalid-json')
        err.status = 400
        err.code = 'invalid-json'
        reject(err)
      }
    })
    req.on('error', () => fail(400, 'read-error'))
  })
}

function sendBytes(res, status, contentType, body, extraHeaders = null) {
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    ...(extraHeaders || {}),
  }
  res.writeHead(status, headers)
  res.end(body)
}

function sendJson(res, status, data, extraHeaders = null) {
  const payload = JSON.stringify(data)
  sendBytes(res, status, 'application/json; charset=utf-8', payload, extraHeaders)
}

function sendSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return false
  const payload = data === undefined ? '' : typeof data === 'string' ? data : JSON.stringify(data)
  try {
    res.write(`event: ${event}\ndata: ${payload}\n\n`)
    return true
  } catch {
    return false
  }
}

// Deterministic 33x33 version-4-shaped QR pattern for fixture rendering & visual inspection.
export function makeFixtureQr(text) {
  const size = 33
  const grid = Array.from({ length: size }, () => Array(size).fill(-1))

  function placeFinder(r0, c0) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr
        const c = c0 + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        if (dr === -1 || dr === 7 || dc === -1 || dc === 7) {
          grid[r][c] = 0
        } else if (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        ) {
          grid[r][c] = 1
        } else {
          grid[r][c] = 0
        }
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // Version 4 alignment pattern at (26, 26)
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = 26 + dr
      const c = 26 + dc
      const edge = Math.abs(dr) === 2 || Math.abs(dc) === 2
      const center = dr === 0 && dc === 0
      grid[r][c] = edge || center ? 1 : 0
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (grid[6][i] === -1) grid[6][i] = i % 2 === 0 ? 1 : 0
    if (grid[i][6] === -1) grid[i][6] = i % 2 === 0 ? 1 : 0
  }

  // Dark module
  grid[size - 8][8] = 1

  // Fill remaining modules deterministically from text hash
  const digest = crypto.createHash('sha256').update(String(text)).digest()
  let bit = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] !== -1) continue
      const b = digest[(bit >> 3) % digest.length]
      const v = ((b >> (bit & 7)) ^ ((r * 7 + c * 13) & 1)) & 1
      grid[r][c] = v
      bit++
    }
  }

  return grid.map(row => row.join(''))
}

function safeReadAsset(dir, filename) {
  const full = path.join(dir, filename)
  try {
    return fs.readFileSync(full)
  } catch {
    return null
  }
}

function checkOrigin(req, expectedOrigin) {
  const origin = req.headers.origin
  if (!origin) return true // allow direct non-browser test clients without Origin
  return origin === expectedOrigin
}

function checkHost(req, expectedPort) {
  const host = req.headers.host
  if (!host) return false
  return host === `127.0.0.1:${expectedPort}` || host === `localhost:${expectedPort}`
}

export async function startFixtureServer({
  guestPort = 0,
  screenPort = 0,
  random = cryptoRandom,
  extraPacks = [],
  restartDelayMs = RESTART_DELAY_MS,
  beatMs = STREAM_BEAT_MS,
  hereTimeoutMs = HERE_TIMEOUT_MS,
  joinStreamTimeoutMs = JOIN_STREAM_TIMEOUT_MS,
  manualClock = false,
  publicDir = PUBLIC_DIR,
  screenDir = SCREEN_DIR,
} = {}) {
  const content = loadContent()
  const packs = [...content.packs, ...extraPacks]
  const avatars = content.avatars

  let timeOffsetMs = 0
  const baseMono = performance.now()
  function nowMs() {
    if (manualClock) return timeOffsetMs
    return Math.floor(performance.now() - baseMono) + timeOffsetMs
  }

  let room = null
  let guestUrl = ''
  let screenUrl = ''
  let guestBoundPort = 0
  let screenBoundPort = 0

  // Active streams
  let screenStream = null // { res }
  const playerStreams = new Map() // tokenHash -> { res, connectionId, lastHereAt }
  const pendingJoinTimeouts = new Map() // tokenHash -> timer
  let deadlineTimer = null
  let beatTimer = null
  let silenceTimer = null
  let restartTimer = null
  let closedServer = false

  // Track last sent view JSON per viewer to avoid redundant pushes
  let lastTvViewJson = null
  const lastPlayerViewJson = new Map()

  function readPublicFile(name) {
    return safeReadAsset(publicDir, name)
  }
  function readScreenFile(name) {
    return safeReadAsset(screenDir, name)
  }

  function currentRoomPayload() {
    const state = room.getState()
    const code = state.code
    const address = `${guestUrl}/`
    return {
      address,
      code,
      qr: makeFixtureQr(`${address}#${code}`),
    }
  }

  function tvStatePayload(now = nowMs()) {
    const view = room.view({ role: 'tv' }, now)
    // Section 7: "For the TV, `drawing` is taken out first"
    if (view && Object.hasOwn(view, 'drawing')) {
      const copy = { ...view }
      delete copy.drawing
      return copy
    }
    return view
  }

  function currentDrawingSnapshot() {
    const state = room.getState()
    if (
      state.status === 'playing' &&
      state.game?.kind === 'draw' &&
      state.game.turn?.drawing
    ) {
      return drawingSnapshot(state.game.turn.drawing)
    }
    return null
  }

  function scheduleDeadline() {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer)
      deadlineTimer = null
    }
    if (closedServer || manualClock || !room) return
    const next = room.nextDeadline()
    if (next === null) return
    const delay = Math.max(5, Math.min(60_000, Math.ceil(next - nowMs())))
    deadlineTimer = setTimeout(() => {
      deadlineTimer = null
      if (closedServer || !room) return
      const res = room.tick(nowMs(), random)
      afterStep(res)
    }, delay)
    deadlineTimer.unref?.()
  }

  function scheduleRestartIfClosed() {
    const state = room?.getState()
    if (!state || state.status !== 'closed' || closedServer) return
    if (restartTimer || restartDelayMs === null || restartDelayMs < 0) return
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (closedServer) return
      startFreshRoom()
    }, restartDelayMs)
    restartTimer.unref?.()
  }

  function endAllPlayerStreams() {
    for (const [, entry] of playerStreams) {
      try {
        entry.res.end()
      } catch {}
    }
    playerStreams.clear()
    for (const timer of pendingJoinTimeouts.values()) clearTimeout(timer)
    pendingJoinTimeouts.clear()
    lastPlayerViewJson.clear()
  }

  function broadcastState(now = nowMs()) {
    if (!room) return
    // TV stream
    if (screenStream && !screenStream.res.writableEnded) {
      const tvView = tvStatePayload(now)
      const json = JSON.stringify(tvView)
      if (json !== lastTvViewJson) {
        lastTvViewJson = json
        sendSse(screenStream.res, 'state', json)
      }
    }
    // Player streams
    for (const [tokenHash, entry] of [...playerStreams.entries()]) {
      if (entry.res.writableEnded || entry.res.destroyed) {
        playerStreams.delete(tokenHash)
        lastPlayerViewJson.delete(tokenHash)
        continue
      }
      const pView = room.view({ role: 'player', tokenHash }, now)
      const json = JSON.stringify(pView)
      if (json !== lastPlayerViewJson.get(tokenHash)) {
        lastPlayerViewJson.set(tokenHash, json)
        sendSse(entry.res, 'state', json)
      }
      if (pView.status === 'closed' || pView.status === 'removed') {
        try {
          entry.res.end()
        } catch {}
        playerStreams.delete(tokenHash)
        lastPlayerViewJson.delete(tokenHash)
      }
    }
  }

  function afterStep(result, now = nowMs()) {
    const events = result?.events || []
    for (const ev of events) {
      if (ev.type === 'draw-batch' && screenStream && !screenStream.res.writableEnded) {
        sendSse(screenStream.res, 'draw', ev)
      } else if (ev.type === 'draw-cleared' && screenStream && !screenStream.res.writableEnded) {
        sendSse(screenStream.res, 'clear', ev)
      } else if (ev.type === 'tab-replaced') {
        const state = room.getState()
        const player = state.players.find(p => p.id === ev.playerId)
        if (player) {
          const prev = playerStreams.get(player.tokenHash)
          if (prev && prev.connectionId === ev.previousConnectionId) {
            sendSse(prev.res, 'replaced', '')
            try {
              prev.res.end()
            } catch {}
            playerStreams.delete(player.tokenHash)
            lastPlayerViewJson.delete(player.tokenHash)
          }
        }
      }
    }

    broadcastState(now)

    if (room.getState().status === 'closed') {
      endAllPlayerStreams()
      scheduleRestartIfClosed()
    } else {
      scheduleDeadline()
    }
  }

  function startFreshRoom() {
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    endAllPlayerStreams()
    lastTvViewJson = null
    room = createRoom({ now: nowMs(), random, packs, avatars })
    if (screenStream && !screenStream.res.writableEnded) {
      sendSse(screenStream.res, 'room', currentRoomPayload())
      const tvView = tvStatePayload()
      lastTvViewJson = JSON.stringify(tvView)
      sendSse(screenStream.res, 'state', lastTvViewJson)
    }
    scheduleDeadline()
    return room
  }

  function ensureCookieToken(req) {
    const cookies = parseCookies(req.headers.cookie)
    const existing = cookies.get(COOKIE_NAME)
    if (existing && /^[a-f0-9]{64}$/.test(existing)) {
      return { token: existing, tokenHash: sha256Hex(existing), isNew: false }
    }
    const fresh = crypto.randomBytes(32).toString('hex')
    return { token: fresh, tokenHash: sha256Hex(fresh), isNew: true }
  }

  function readCookieToken(req) {
    const cookies = parseCookies(req.headers.cookie)
    const existing = cookies.get(COOKIE_NAME)
    if (existing && /^[a-f0-9]{64}$/.test(existing)) {
      return { token: existing, tokenHash: sha256Hex(existing) }
    }
    return null
  }

  function cookieHeader(token) {
    return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=14400`
  }

  function handleGuestRequest(req, res) {
    if (!checkHost(req, guestBoundPort)) {
      sendJson(res, 400, { code: 'bad-host' })
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${guestBoundPort}`)
    const pathname = url.pathname

    if (req.method === 'GET') {
      if (pathname === '/') {
        const bytes = readPublicFile('index.html')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/html; charset=utf-8', bytes)
      }
      if (pathname === '/app.js') {
        const bytes = readPublicFile('app.js')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/javascript; charset=utf-8', bytes)
      }
      if (pathname === '/app.css') {
        const bytes = readPublicFile('app.css')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/css; charset=utf-8', bytes)
      }
      if (pathname.startsWith('/art/') && pathname.endsWith('.svg')) {
        const key = pathname.slice(5, -4)
        const svg = content.art.get(key)
        if (!svg) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'image/svg+xml; charset=utf-8', svg)
      }
      if (pathname === '/api/stream') {
        const auth = readCookieToken(req)
        if (!auth) return sendJson(res, 401, { code: 'no-session' })
        if (!room || room.getState().status === 'closed') {
          return sendJson(res, 410, { code: 'room-closed' })
        }
        const preView = room.view({ role: 'player', tokenHash: auth.tokenHash }, nowMs())
        if (preView.status === 'removed') {
          return sendJson(res, 403, { code: 'player-removed' })
        }
        if (preView.status === 'unjoined') {
          return sendJson(res, 409, { code: 'not-joined' })
        }

        const pendingTimer = pendingJoinTimeouts.get(auth.tokenHash)
        if (pendingTimer) {
          clearTimeout(pendingTimer)
          pendingJoinTimeouts.delete(auth.tokenHash)
        }

        const connId = `c-${crypto.randomBytes(8).toString('hex')}`
        const result = room.dispatch(
          { type: 'connect', tokenHash: auth.tokenHash, connectionId: connId },
          nowMs(),
          random,
        )
        if (!result.ok) {
          return sendJson(res, result.status, {
            code: result.code,
            ...(result.message ? { message: result.message } : {}),
          })
        }

        // Notify any replaced tab BEFORE storing the new stream entry.
        afterStep(result)

        req.socket?.setNoDelay?.(true)
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Connection': 'keep-alive',
        })
        res.flushHeaders?.()

        const entry = { res, connectionId: connId, lastHereAt: nowMs() }
        playerStreams.set(auth.tokenHash, entry)

        sendSse(res, 'connection', JSON.stringify({ connection: connId }))
        const pView = room.view({ role: 'player', tokenHash: auth.tokenHash }, nowMs())
        const viewJson = JSON.stringify(pView)
        lastPlayerViewJson.set(auth.tokenHash, viewJson)
        sendSse(res, 'state', viewJson)

        req.on('close', () => {
          const cur = playerStreams.get(auth.tokenHash)
          if (cur && cur.connectionId === connId) {
            playerStreams.delete(auth.tokenHash)
            lastPlayerViewJson.delete(auth.tokenHash)
            if (room && room.getState().status !== 'closed') {
              const disc = room.dispatch(
                { type: 'disconnect', tokenHash: auth.tokenHash, connectionId: connId },
                nowMs(),
                random,
              )
              afterStep(disc)
            }
          }
        })
        return
      }
      return sendJson(res, 404, { code: 'not-found' })
    }

    if (req.method === 'POST') {
      if (!checkOrigin(req, guestUrl)) {
        return sendJson(res, 403, { code: 'bad-origin' })
      }
      readJsonBody(req)
        .then(body => {
          if (pathname === '/api/session') {
            const auth = ensureCookieToken(req)
            const extra = auth.isNew ? { 'Set-Cookie': cookieHeader(auth.token) } : null
            if (!room || room.getState().status === 'closed') {
              return sendJson(res, 200, { open: false }, extra)
            }
            const view = room.view({ role: 'player', tokenHash: auth.tokenHash }, nowMs())
            return sendJson(res, 200, view, extra)
          }

          const auth = readCookieToken(req)
          if (!auth) return sendJson(res, 401, { code: 'no-session' })
          if (!room || room.getState().status === 'closed') {
            return sendJson(res, 410, { code: 'room-closed' })
          }

          if (pathname === '/api/room') {
            const resRoom = room.dispatch({ type: 'room-info', code: body.code }, nowMs(), random)
            afterStep(resRoom)
            if (!resRoom.ok) {
              return sendJson(res, resRoom.status, {
                code: resRoom.code,
                ...(resRoom.message ? { message: resRoom.message } : {}),
                ...(resRoom.details ? { details: resRoom.details } : {}),
              })
            }
            return sendJson(res, 200, resRoom.reply)
          }

          if (pathname === '/api/join') {
            const existingStream = playerStreams.get(auth.tokenHash)
            const joinConnId = existingStream ? undefined : `j-${crypto.randomBytes(8).toString('hex')}`
            const cmd = {
              type: 'join',
              code: body.code,
              tokenHash: auth.tokenHash,
              avatar: body.avatar,
              ...(joinConnId ? { connectionId: joinConnId } : {}),
            }
            const resJoin = room.dispatch(cmd, nowMs(), random)
            afterStep(resJoin)
            if (!resJoin.ok) {
              return sendJson(res, resJoin.status, {
                code: resJoin.code,
                ...(resJoin.message ? { message: resJoin.message } : {}),
                ...(resJoin.details ? { details: resJoin.details } : {}),
              })
            }
            if (joinConnId && !manualClock) {
              const prev = pendingJoinTimeouts.get(auth.tokenHash)
              if (prev) clearTimeout(prev)
              const t = setTimeout(() => {
                pendingJoinTimeouts.delete(auth.tokenHash)
                if (closedServer || playerStreams.has(auth.tokenHash) || !room) return
                const disc = room.dispatch(
                  { type: 'disconnect', tokenHash: auth.tokenHash, connectionId: joinConnId },
                  nowMs(),
                  random,
                )
                afterStep(disc)
              }, joinStreamTimeoutMs)
              t.unref?.()
              pendingJoinTimeouts.set(auth.tokenHash, t)
            }
            return sendJson(res, 200, resJoin.reply)
          }

          if (pathname === '/api/here') {
            const active = playerStreams.get(auth.tokenHash)
            if (!active || typeof body.connection !== 'string' || body.connection !== active.connectionId) {
              return sendJson(res, 409, { code: 'replaced' })
            }
            active.lastHereAt = nowMs()
            return sendJson(res, 200, { ok: true })
          }

          if (pathname === '/api/do') {
            const active = playerStreams.get(auth.tokenHash)
            if (!active || typeof body.connection !== 'string' || body.connection !== active.connectionId) {
              return sendJson(res, 409, { code: 'replaced' })
            }
            if (typeof body.type !== 'string' || !ALLOWED_DO_TYPES.has(body.type)) {
              return sendJson(res, 400, { code: 'unknown-command' })
            }
            const cmd = { ...body, tokenHash: auth.tokenHash }
            delete cmd.connection
            const resDo = room.dispatch(cmd, nowMs(), random)
            afterStep(resDo)
            if (!resDo.ok) {
              return sendJson(res, resDo.status, {
                code: resDo.code,
                ...(resDo.message ? { message: resDo.message } : {}),
                ...(resDo.details ? { details: resDo.details } : {}),
              })
            }
            return sendJson(res, 200, resDo.reply || { ok: true })
          }

          return sendJson(res, 404, { code: 'not-found' })
        })
        .catch(err => {
          sendJson(res, err.status || 400, { code: err.code || 'bad-request' })
        })
      return
    }

    sendJson(res, 405, { code: 'method-not-allowed' })
  }

  function handleScreenRequest(req, res) {
    if (!checkHost(req, screenBoundPort)) {
      sendJson(res, 400, { code: 'bad-host' })
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${screenBoundPort}`)
    const pathname = url.pathname

    if (req.method === 'GET') {
      if (pathname === '/') {
        const bytes = readScreenFile('party.html')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/html; charset=utf-8', bytes)
      }
      if (pathname === '/screen/screen.js') {
        const bytes = readScreenFile('screen.js')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/javascript; charset=utf-8', bytes)
      }
      if (pathname === '/screen/screen.css') {
        const bytes = readScreenFile('screen.css')
        if (!bytes) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'text/css; charset=utf-8', bytes)
      }
      if (pathname.startsWith('/art/') && pathname.endsWith('.svg')) {
        const key = pathname.slice(5, -4)
        const svg = content.art.get(key)
        if (!svg) return sendJson(res, 404, { code: 'not-found' })
        return sendBytes(res, 200, 'image/svg+xml; charset=utf-8', svg)
      }
      if (pathname === '/stream') {
        // A new stream replaces the old one.
        if (screenStream && !screenStream.res.writableEnded) {
          try {
            screenStream.res.end()
          } catch {}
        }
        req.socket?.setNoDelay?.(true)
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Connection': 'keep-alive',
        })
        res.flushHeaders?.()

        const entry = { res }
        screenStream = entry

        sendSse(res, 'room', currentRoomPayload())
        const tvView = tvStatePayload()
        lastTvViewJson = JSON.stringify(tvView)
        sendSse(res, 'state', lastTvViewJson)

        const snap = currentDrawingSnapshot()
        if (snap) {
          sendSse(res, 'drawing', snap)
        }

        req.on('close', () => {
          if (screenStream === entry) {
            screenStream = null
          }
        })
        return
      }
      return sendJson(res, 404, { code: 'not-found' })
    }

    if (req.method === 'POST') {
      if (!checkOrigin(req, screenUrl)) {
        return sendJson(res, 403, { code: 'bad-origin' })
      }
      if (pathname === '/key') {
        readJsonBody(req)
          .then(body => {
            if (!body || body.key !== 'end') {
              return sendJson(res, 400, { code: 'invalid-key' })
            }
            if (!room) return sendJson(res, 200, { closed: true })
            const resKey = room.dispatch({ type: 'remote-key', key: 'end-game' }, nowMs(), random)
            afterStep(resKey)
            return sendJson(res, 200, resKey.reply || { closed: true })
          })
          .catch(err => {
            sendJson(res, err.status || 400, { code: err.code || 'bad-request' })
          })
        return
      }
      return sendJson(res, 404, { code: 'not-found' })
    }

    sendJson(res, 405, { code: 'method-not-allowed' })
  }

  const guestServer = http.createServer(handleGuestRequest)
  const screenServer = http.createServer(handleScreenRequest)

  await new Promise((resolve, reject) => {
    guestServer.once('error', reject)
    guestServer.listen(guestPort, '127.0.0.1', () => {
      guestServer.off('error', reject)
      resolve()
    })
  })
  guestBoundPort = guestServer.address().port
  guestUrl = `http://127.0.0.1:${guestBoundPort}`

  await new Promise((resolve, reject) => {
    screenServer.once('error', reject)
    screenServer.listen(screenPort, '127.0.0.1', () => {
      screenServer.off('error', reject)
      resolve()
    })
  })
  screenBoundPort = screenServer.address().port
  screenUrl = `http://127.0.0.1:${screenBoundPort}`

  startFreshRoom()

  if (!manualClock) {
    beatTimer = setInterval(() => {
      if (closedServer) return
      if (screenStream && !screenStream.res.writableEnded) {
        sendSse(screenStream.res, 'beat', '')
      }
      for (const [, entry] of playerStreams) {
        if (!entry.res.writableEnded) {
          sendSse(entry.res, 'beat', '')
        }
      }
    }, beatMs)
    beatTimer.unref?.()

    silenceTimer = setInterval(() => {
      if (closedServer || !room || room.getState().status === 'closed') return
      const now = nowMs()
      for (const [tokenHash, entry] of [...playerStreams.entries()]) {
        if (now - entry.lastHereAt >= hereTimeoutMs) {
          playerStreams.delete(tokenHash)
          lastPlayerViewJson.delete(tokenHash)
          try {
            entry.res.end()
          } catch {}
          const disc = room.dispatch(
            { type: 'disconnect', tokenHash, connectionId: entry.connectionId },
            now,
            random,
          )
          afterStep(disc, now)
        }
      }
    }, 1000)
    silenceTimer.unref?.()
  }

  let botSeq = 0
  function addBotPlayer({ avatar, name = null, connected = true } = {}) {
    const state = room.getState()
    const taken = new Set(state.players.map(p => p.avatar))
    const chosenAvatar = avatar || avatars.find(a => !taken.has(a))
    if (!chosenAvatar) throw new Error('No free avatar for bot player')
    const token = `bot-${++botSeq}-${crypto.randomBytes(8).toString('hex')}`
    const tokenHash = sha256Hex(token)
    const connId = `bot-c-${botSeq}`
    const joinRes = room.dispatch(
      { type: 'join', code: state.code, tokenHash, avatar: chosenAvatar, connectionId: connId },
      nowMs(),
      random,
    )
    afterStep(joinRes)
    if (!joinRes.ok) throw new Error(`Bot join failed: ${joinRes.code}`)
    if (name !== null) {
      const nameRes = room.dispatch({ type: 'set-name', tokenHash, name }, nowMs(), random)
      afterStep(nameRes)
      if (!nameRes.ok) throw new Error(`Bot set-name failed: ${nameRes.code}`)
    }
    if (!connected) {
      const discRes = room.dispatch(
        { type: 'disconnect', tokenHash, connectionId: connId },
        nowMs(),
        random,
      )
      afterStep(discRes)
    }
    return {
      playerId: joinRes.reply.playerId,
      avatar: chosenAvatar,
      tokenHash,
      connectionId: connId,
    }
  }

  function botDispatch(bot, command) {
    const res = room.dispatch({ ...command, tokenHash: bot.tokenHash }, nowMs(), random)
    afterStep(res)
    return res
  }

  function advanceTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new RangeError('advanceTime requires a non-negative finite number')
    }
    timeOffsetMs += ms
    const res = room.tick(nowMs(), random)
    afterStep(res)
    return res
  }

  function closeRoom(reason = 'fixture-close') {
    const res = room.dispatch({ type: 'close', reason }, nowMs(), random)
    afterStep(res)
    return res
  }

  async function close() {
    closedServer = true
    if (deadlineTimer) clearTimeout(deadlineTimer)
    if (beatTimer) clearInterval(beatTimer)
    if (silenceTimer) clearInterval(silenceTimer)
    if (restartTimer) clearTimeout(restartTimer)
    if (screenStream && !screenStream.res.writableEnded) {
      try {
        screenStream.res.end()
      } catch {}
    }
    screenStream = null
    endAllPlayerStreams()
    guestServer.closeAllConnections?.()
    screenServer.closeAllConnections?.()
    await Promise.all([
      new Promise(resolve => guestServer.close(() => resolve())),
      new Promise(resolve => screenServer.close(() => resolve())),
    ])
  }

  return {
    guestUrl,
    screenUrl,
    guestPort: guestBoundPort,
    screenPort: screenBoundPort,
    content,
    getRoom: () => room,
    getCode: () => room.getState().code,
    now: nowMs,
    addBotPlayer,
    botDispatch,
    advanceTime,
    closeRoom,
    restartRoom: startFreshRoom,
    close,
  }
}

// CLI entry point for manual local play / debugging
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let guestPort = 0
  let screenPort = 0
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--guest-port' && args[i + 1]) guestPort = Number(args[++i])
    else if (args[i] === '--screen-port' && args[i + 1]) screenPort = Number(args[++i])
  }
  const srv = await startFixtureServer({ guestPort, screenPort })
  console.log(`Hafa TV games fixture server`)
  console.log(`  Big screen: ${srv.screenUrl}/`)
  console.log(`  Phones:     ${srv.guestUrl}/#${srv.getCode()}`)
  console.log(`  Room code:  ${srv.getCode()}`)
  const shutdown = async () => {
    await srv.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
