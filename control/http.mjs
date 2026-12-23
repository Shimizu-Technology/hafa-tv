import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { METHODS } from 'node:http'
import { ControlError, hash, isToken, token } from './devices.mjs'

const json = 'application/json'
const cookieName = '__Host-hafa'
const participant = ['signed-out', 'waiting', 'declined', 'cancelled', 'expired', 'removed']
const sessionRoles = [...participant, 'member', 'owner']
const owner = ['owner']
const methods = new Set(METHODS.filter(method => method !== 'CONNECT'))
const noBody = { kind: 'none', size: 0 }
const jsonBody = { kind: 'json', size: 2048 }
const mediaType = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/i
const routeKeys = new Set(['method', 'public', 'roles', 'body', 'type', 'handler', 'visible', 'allowSelfRemoval'])
const headerDeadline = 10_000
const requestDeadline = 15_000
const socketLimit = 128
const peerLimit = 16
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
}

function readAsset(file, type) {
  const bytes = readFileSync(new URL(`./public/${file}`, import.meta.url))
  return { method: 'GET', public: true, body: noBody, type, handler: () => bytes }
}

function read(roles, handler) {
  return { method: 'GET', roles, body: noBody, type: json, handler }
}

function write(roles, handler) {
  return { method: 'POST', roles, body: jsonBody, type: json, handler }
}

const shell = readAsset('index.html', 'text/html; charset=utf-8')
export const controlRoutes = new Map(Object.entries({
  '/': shell,
  '/join': shell,
  '/devices': shell,
  '/control.js': readAsset('control.js', 'text/javascript; charset=utf-8'),
  '/control.css': readAsset('control.css', 'text/css; charset=utf-8'),
  '/api/session': read(sessionRoles, ({ identity }) => {
    if (identity.state !== 'active') return identity
    const { id, name, role, state } = identity
    return { id, name, role, state }
  }),
  '/api/join-cookie': write(participant, ({ identity, session }) => {
    if (!session.token || (identity.state !== 'signed-out' && identity.state !== 'waiting')) {
      session.token = token()
    }
    return {}
  }),
  '/api/join': write(participant, ({ data, session, store }) => store.join(data.secret, data.name, session.hash)),
  '/api/devices': read(owner, ({ store }) => store.overview()),
  '/api/invites': write(owner, ({ data, identity, store }) => store.createInvite(data.role, identity.id)),
  '/api/invites/cancel': write(owner, ({ data, store }) => store.cancelInvite(id(data))),
  '/api/joins/confirm': write(owner, ({ data, identity, store }) =>
    store.confirm(id(data), data.code, data.name, identity.id)),
  '/api/devices/rename': write(owner, ({ data, identity, store }) => store.rename(id(data), data.name, identity.id)),
  '/api/devices/remove': {
    ...write(owner, ({ data, identity, store }) => store.remove(id(data), identity.id)),
    allowSelfRemoval: true
  }
}))

function validateRoutes(routes) {
  for (const [path, route] of routes) {
    if (!route || Object.keys(route).some(key => !routeKeys.has(key)) ||
        !path.startsWith('/') || !methods.has(route.method) ||
        typeof route.handler !== 'function' ||
        typeof route.type !== 'string' || !mediaType.test(route.type.split(';')[0]) || /[^ -~]/.test(route.type) ||
        ('visible' in route && typeof route.visible !== 'function') ||
        (route.public !== true && route.type !== json && !route.visible) ||
        ('allowSelfRemoval' in route && (route.allowSelfRemoval !== true || route.method === 'GET'))) {
      throw Error('invalid-route')
    }
    if ('public' in route
      ? route.public !== true || 'roles' in route
      : !Array.isArray(route.roles) || !route.roles.length || [...route.roles].some(role => !sessionRoles.includes(role))) {
      throw Error('invalid-route-access')
    }
    const rule = route.body
    if (!rule || !Number.isSafeInteger(rule.size) || !['none', 'json', 'raw'].includes(rule.kind) ||
        Object.keys(rule).some(key => !['kind', 'size', 'type', 'read'].includes(key)) ||
        (rule.kind === 'none' ? rule.size !== 0 : rule.size <= 0 || route.method === 'GET') ||
        (rule.kind === 'raw'
          ? typeof rule.read !== 'function' || typeof rule.type !== 'string' || !mediaType.test(rule.type)
          : 'read' in rule || 'type' in rule)) {
      throw Error('invalid-route-body')
    }
  }
}

function id(data) {
  if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/.test(data.id)) {
    throw new ControlError(400, 'invalid-id')
  }
  return data.id
}

function authorize(route, identity) {
  if (route.public === true) return
  const role = identity.state === 'active' ? identity.role : identity.state
  if (route.roles.includes(role)) return
  if (route.roles === participant && identity.state === 'active') throw new ControlError(409, 'already-approved')
  throw new ControlError(403, 'access-denied')
}

function sessionCookie(req) {
  const values = (req.headers.cookie ?? '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(`${cookieName}=`))
  const raw = values.length === 1 ? values[0].slice(cookieName.length + 1) : null
  return isToken(raw) ? { token: raw, hash: hash(raw) } : { token: null, hash: null }
}

function setCookie(response, raw) {
  response.setHeader('Set-Cookie', `${cookieName}=${raw}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000`)
}

function checkBody(req, rule) {
  const length = req.headers['content-length']
  if (rule.kind === 'none') {
    if (req.headers['transfer-encoding'] || Number(length) > 0) throw new ControlError(400, 'unexpected-body')
    return
  }
  const contentType = req.headers['content-type'] ?? ''
  const compatible = rule.kind === 'json'
    ? /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(contentType)
    : contentType.toLowerCase() === rule.type.toLowerCase()
  if (!compatible || req.headers['content-encoding']) {
    throw new ControlError(415, rule.kind === 'json' ? 'json-required' : 'unsupported-content-type')
  }
  if (length && Number(length) > rule.size) throw new ControlError(413, 'body-too-large')
}

async function* bodyChunks(req, limit, progress) {
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) {
      progress.exceeded = true
      throw new ControlError(413, 'body-too-large')
    }
    yield chunk
  }
}

async function readBody(req, rule, onCleanup) {
  if (rule.kind === 'none') return null
  const progress = { exceeded: false }
  const chunks = bodyChunks(req, rule.size, progress)
  if (rule.kind === 'raw') {
    // Keep ownership of the iterator so returning early from a reader cannot bypass the ceiling.
    const stream = { [Symbol.asyncIterator]: () => ({ next: () => chunks.next() }) }
    const result = await rule.read(stream, onCleanup)
    for await (const _ of chunks) { /* drain and validate the remainder */ }
    if (progress.exceeded) throw new ControlError(413, 'body-too-large')
    if (!req.complete) throw new ControlError(400, 'incomplete-body')
    return result
  }
  const parts = []
  for await (const chunk of chunks) parts.push(chunk)
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    throw new ControlError(400, 'invalid-json')
  }
  throw new ControlError(400, 'invalid-json')
}

function rateLimits(now) {
  const minute = 60_000
  const counts = new Map()
  let nextSweep = 0
  function recent(key) {
    const time = now()
    if (time >= nextSweep) {
      for (const [entry, hits] of counts) if (hits.at(-1) <= time - minute) counts.delete(entry)
      nextSweep = time + minute
    }
    return (counts.get(key) ?? []).filter(hit => hit > time - minute)
  }
  return {
    check(key, limit) {
      if (recent(key).length >= limit) throw new ControlError(429, 'slow-down')
    },
    take(key) {
      counts.set(key, [...recent(key), now()])
    }
  }
}

export function controlHTTP({
  tls, getOrigin, allowedPeer, store, transaction, now, report, beforeReply,
  routes = controlRoutes, sockets = new Set()
}) {
  validateRoutes(routes)
  const limits = rateLimits(now)

  function gate(req) {
    const origin = getOrigin()
    if (req.headers.host !== origin.host) throw new ControlError(421, 'wrong-host')
    if (!allowedPeer(req.socket.remoteAddress)) throw new ControlError(403, 'peer-denied')
    const route = routes.get(req.url)
    if (!route) throw new ControlError(404, 'not-found')
    if (req.method !== route.method) throw new ControlError(405, 'method-denied')
    const session = sessionCookie(req)
    const identity = route.public ? { state: 'signed-out' } : store.identity(session.hash)
    authorize(route, identity)
    const site = req.headers['sec-fetch-site']
    if (!route.public && site !== undefined && site !== 'same-origin') {
      throw new ControlError(403, 'site-denied')
    }
    if (req.method !== 'GET' && req.headers.origin !== origin.origin) throw new ControlError(403, 'origin-denied')
    checkBody(req, route.body)
    return { route, session }
  }

  function mutate(req, route, session, data) {
    return transaction(() => {
      const identity = store.identity(session.hash)
      authorize(route, identity)
      const peer = req.socket.remoteAddress
      const joining = req.url === '/api/join'
      if (joining) {
        if (!session.hash) throw new ControlError(409, 'cookie-required')
        const state = store.joinInviteState(data.secret)
        if (state === 'invalid-invite') {
          limits.check(`failed:${peer}`, 5)
          limits.take(`failed:${peer}`)
          throw new ControlError(404, state)
        }
        if (state === 'open') {
          limits.check(`join:${peer}`, 10)
          limits.check('join-all', 30)
          limits.take(`join:${peer}`)
          limits.take('join-all')
        }
      }
      if (identity.state === 'active') {
        const bucket = `device:${identity.id}`
        limits.check(bucket, 120)
        limits.take(bucket)
      }
      const result = route.handler({ identity, session, data, store })
      if (identity.state === 'active' && store.identity(session.hash).state === 'active') store.touch(identity.id)
      return { result, selfRemoval: route.allowSelfRemoval && identity.id === data?.id }
    })
  }

  async function handle(req, response, expect = false) {
    const cleanup = []
    for (const [key, value] of Object.entries(headers)) response.setHeader(key, value)
    try {
      const { route, session } = gate(req)
      if (expect) response.writeContinue()
      const data = await readBody(req, route.body, dispose => cleanup.push(dispose))
      if (response.destroyed) return
      const result = req.method !== 'GET' ? mutate(req, route, session, data) : null

      if (beforeReply) await beforeReply(req.url)
      if (response.destroyed) return
      let identity = route.public ? { state: 'signed-out' } : store.identity(session.hash)
      if (result?.selfRemoval && identity.state === 'removed') {
        response.writeHead(204)
        response.end()
        return
      }
      authorize(route, identity)
      if (req.method === 'GET' && identity.state === 'active' && identity.last_seen <= now() - 60_000) {
        transaction(() => {
          const current = store.identity(session.hash)
          authorize(route, current)
          if (current.state === 'active') store.touch(current.id)
        })
        identity = store.identity(session.hash)
        authorize(route, identity)
      }
      // Both reads and serialization are synchronous after this check.
      let payload = result ? result.result : route.handler({ identity, session, store })
      if (req.url === '/api/join') payload = identity
      if (route.visible && route.visible({ identity, session, store, data, payload }) !== true) {
        throw new ControlError(403, 'access-denied')
      }
      if (!route.public && session.token && (identity.state === 'active' || identity.state === 'waiting' ||
        req.url === '/api/join-cookie' || req.url === '/api/join')) setCookie(response, session.token)
      if (route.type !== json && !Buffer.isBuffer(payload)) throw Error('invalid-byte-response')
      response.setHeader('Content-Type', route.type)
      response.end(route.type === json ? JSON.stringify(payload) : payload)
    } catch (error) {
      if (response.destroyed) return
      const known = error instanceof ControlError
      if (!known) report('controlRequestFailed')
      const status = known ? error.status : 500
      if (!req.complete || expect || status === 400) response.setHeader('Connection', 'close')
      response.writeHead(status, { 'Content-Type': json })
      response.end(JSON.stringify({ error: known ? error.message : 'try-again' }),
        status === 400 ? () => req.socket.destroy() : undefined)
    } finally {
      for (const dispose of cleanup.reverse()) {
        try { await dispose() } catch { report('controlRequestCleanupFailed') }
      }
    }
  }

  const server = createServer({
    ...tls, handshakeTimeout: headerDeadline, requestTimeout: requestDeadline,
    headersTimeout: headerDeadline, connectionsCheckingInterval: 250
  }, handle)
  const peers = new Map()
  server.prependListener('connection', socket => {
    const peer = socket.remoteAddress
    const count = peers.get(peer) ?? 0
    if (!allowedPeer(peer) || count >= peerLimit || sockets.size >= socketLimit) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    peers.set(peer, count + 1)
    socket.once('close', () => {
      sockets.delete(socket)
      const remaining = peers.get(peer) - 1
      if (remaining) peers.set(peer, remaining)
      else peers.delete(peer)
    })
  })
  server.setTimeout(requestDeadline, socket => socket.destroy())
  server.on('checkContinue', (req, response) => void handle(req, response, true))
  server.on('checkExpectation', (_req, response) => {
    response.writeHead(417, { ...headers, Connection: 'close' })
    response.end()
  })
  server.on('tlsClientError', (_error, socket) => socket.destroy())
  server.on('clientError', (error, socket) => {
    const fields = Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')
    const status = error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout' : '400 Bad Request'
    if (!socket.writable || socket.writableEnded) {
      socket.destroy()
      return
    }
    socket.end(`HTTP/1.1 ${status}\r\n${fields}Connection: close\r\nContent-Length: 0\r\n\r\n`,
      () => socket.destroy())
  })
  return server
}
