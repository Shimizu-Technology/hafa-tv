// Party screen HTTP server (part 1).
// Plain HTTP on 127.0.0.1:8757, nowhere else, sharing the SSE stream hub.

import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { StartupError } from '../lan-tls.mjs'
import {
  BODY_TIMEOUT_MS,
  GAME_SECURITY_HEADERS,
  HEADER_TIMEOUT_MS,
  HttpError,
  MAX_BODY_BYTES,
  PANEL_HOST,
  addModuleFiles,
  applySecurityHeaders,
  attachServerGuards,
  readJsonBody,
  writeError,
  writeJson,
} from './http.mjs'
import { WENT_MAX_BYTES, createWent, gameOf } from './went.mjs'

export const PARTY_BIND_HOST = '127.0.0.1'
export const PARTY_DEFAULT_PORT = 8757
export const PARTY_RESTART_DELAY_MS = 5_000

const KEY_FIELDS = new Set(['key'])

export function assertLoopbackBind(host) {
  if (host !== PARTY_BIND_HOST) {
    throw new StartupError('party-non-loopback-bind')
  }
}

export function loadPartyAssets({ screenDir, art, modules = [] }) {
  const assets = new Map()
  const files = [
    ['/', 'party.html', 'text/html; charset=utf-8'],
    ['/screen/screen.js', 'screen.js', 'text/javascript; charset=utf-8'],
    ['/screen/screen.css', 'screen.css', 'text/css; charset=utf-8'],
  ]
  for (const [route, file, type] of files) {
    const bytes = readFileSync(join(screenDir, file))
    assets.set(route, { type, bytes })
  }
  if (art) {
    for (const [key, svg] of art) {
      const bytes = Buffer.isBuffer(svg) ? svg : Buffer.from(svg, 'utf8')
      assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes })
    }
  }
  assets.set('/screen/panel-host.js', PANEL_HOST)
  return addModuleFiles(assets, modules, 'tv')
}

function allowedPartyHosts(port) {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`])
}

function checkNoBody(req) {
  const len = req.headers['content-length']
  if (req.headers['transfer-encoding'] || Number(len) > 0) {
    throw new HttpError(400, 'unexpected-body')
  }
}

export function createPartyHandler({
  hub,
  getPort,
  assets = new Map(),
  bodyTimeout = BODY_TIMEOUT_MS,
  allowMissingOrigin = false,
  report = () => {},
} = {}) {
  const went = createWent({ report })
  return async function handle(req, res, { peer = req.socket?.remoteAddress, expect = false } = {}) {
    applySecurityHeaders(res)
    try {
      const port = typeof getPort === 'function' ? getPort() : getPort
      const host = req.headers.host
      if (!Number.isInteger(port) || !allowedPartyHosts(port).has(host)) {
        throw new HttpError(421, 'wrong-host')
      }
      if (peer !== PARTY_BIND_HOST) {
        throw new HttpError(403, 'peer-denied')
      }

      const path = req.url
      const asset = assets.get(path)
      if (asset) {
        if (req.method !== 'GET') throw new HttpError(405, 'method-denied')
        checkNoBody(req)
        res.writeHead(200, { 'Content-Type': asset.type })
        res.end(asset.bytes)
        return { isStream: false }
      }

      if (path === '/stream') {
        if (req.method !== 'GET') throw new HttpError(405, 'method-denied')
        const site = req.headers['sec-fetch-site']
        if (site !== undefined && site !== 'same-origin') {
          throw new HttpError(403, 'site-denied')
        }
        checkNoBody(req)
        hub.openScreenStream(req, res, { closeOnRoomClose: false })
        return { isStream: true }
      }

      if (path === '/key' || path === '/went') {
        if (req.method !== 'POST') throw new HttpError(405, 'method-denied')
        const site = req.headers['sec-fetch-site']
        if (site !== undefined && site !== 'same-origin') {
          throw new HttpError(403, 'site-denied')
        }
        const reqOrigin = req.headers.origin
        if (!(allowMissingOrigin && reqOrigin === undefined) && reqOrigin !== `http://${host}`) {
          throw new HttpError(403, 'origin-denied')
        }
        if (expect) res.writeContinue?.()
        const isWent = path === '/went' // How a game went on this screen: went.mjs.
        const wentGame = isWent ? gameOf(hub.getRoom()) : null // Now: the next game can begin before the numbers are here.
        const data = await readJsonBody(req, {
          allowEmpty: false,
          ...(isWent && { allowAnyJson: true }),
          maxBytes: isWent ? WENT_MAX_BYTES : MAX_BODY_BYTES,
          timeoutMs: bodyTimeout,
        })
        if (res.destroyed || req.socket?.destroyed) return { isStream: false }
        if (isWent) {
          if (!went(wentGame, data)) throw new HttpError(400, 'invalid-numbers')
          writeJson(res, 200, {})
          return { isStream: false }
        }
        for (const field of Object.keys(data)) {
          if (!KEY_FIELDS.has(field)) {
            throw new HttpError(400, 'unexpected-field', { field })
          }
        }
        if (data.key !== 'end') {
          throw new HttpError(400, 'invalid-key')
        }
        const closed = hub.closeRoom('party-end')
        writeJson(res, 200, { closed: true, alreadyClosed: Boolean(closed?.alreadyClosed) })
        return { isStream: false }
      }

      throw new HttpError(404, 'not-found')
    } catch (error) {
      writeError(req, res, error, { expect, report, reportCode: 'partyRequestFailed' })
      return { isStream: false }
    }
  }
}

export function createPartyServer({
  hub,
  assets,
  host = PARTY_BIND_HOST,
  getPort,
  sockets = new Set(),
  headerTimeout = HEADER_TIMEOUT_MS,
  bodyTimeout = BODY_TIMEOUT_MS,
  socketIdle = HEADER_TIMEOUT_MS,
  report = () => {},
} = {}) {
  assertLoopbackBind(host)
  const pending = new WeakMap()
  const streamSockets = new WeakSet()

  let boundPort = null
  const resolvePort = () => (typeof getPort === 'function' ? getPort() : boundPort)

  const handler = createPartyHandler({
    hub,
    getPort: resolvePort,
    assets,
    bodyTimeout,
    report,
  })

  async function onRequest(req, res, expect = false) {
    const socket = req.socket
    pending.set(socket, (pending.get(socket) ?? 0) + 1)
    try {
      const outcome = await handler(req, res, { peer: socket.remoteAddress, expect })
      if (outcome?.isStream) {
        streamSockets.add(socket)
      }
    } finally {
      const left = (pending.get(socket) ?? 1) - 1
      if (left > 0) pending.set(socket, left)
      else pending.delete(socket)
    }
  }

  const server = createServer({
    headersTimeout: headerTimeout,
    requestTimeout: 0,
    connectionsCheckingInterval: 250,
  }, (req, res) => void onRequest(req, res, false))

  server.on('listening', () => {
    boundPort = server.address()?.port ?? null
  })
  server.on('checkContinue', (req, res) => void onRequest(req, res, true))
  attachServerGuards(server, {
    allowedPeer: peer => peer === PARTY_BIND_HOST,
    sockets,
    socketLimit: 16,
    peerLimit: 16,
    socketIdle,
    streamSockets,
    pending,
  })

  return Object.assign(server, { handler, headers: GAME_SECURITY_HEADERS })
}
