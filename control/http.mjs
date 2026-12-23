import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { ControlError, hash, isToken, token } from './devices.mjs'

const json = 'application/json'
const cookieName = '__Host-hafa'
const participant = ['signed-out', 'waiting', 'declined', 'cancelled', 'expired', 'removed']
const sessionRoles = [...participant, 'member', 'owner']
const owner = ['owner']
const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin'
}

function readAsset(file, type) {
  const bytes = readFileSync(new URL(`./public/${file}`, import.meta.url))
  return { method: 'GET', roles: null, body: null, type, handler: () => bytes }
}

function read(roles, handler) {
  return { method: 'GET', roles, body: null, type: json, handler }
}

function write(roles, handler) {
  return { method: 'POST', roles, body: { type: json, size: 2048 }, type: json, handler }
}

const shell = readAsset('index.html', 'text/html; charset=utf-8')
const routes = new Map(Object.entries({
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

function id(data) {
  if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/.test(data.id)) {
    throw new ControlError(400, 'invalid-id')
  }
  return data.id
}

function authorize(route, identity) {
  if (!route.roles) return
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
  if (!rule) {
    if (req.headers['transfer-encoding'] || Number(length) > 0) throw new ControlError(400, 'unexpected-body')
    return
  }
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(req.headers['content-type'] ?? '') ||
      req.headers['content-encoding']) throw new ControlError(415, 'json-required')
  if (length && Number(length) > rule.size) throw new ControlError(413, 'body-too-large')
}

async function readBody(req, limit) {
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) throw new ControlError(413, 'body-too-large')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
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

export function controlHTTP({ tls, getOrigin, allowedPeer, store, transaction, now, report, beforeReply }) {
  const limits = rateLimits(now)

  function gate(req) {
    const origin = getOrigin()
    if (req.headers.host !== origin.host) throw new ControlError(421, 'wrong-host')
    if (!allowedPeer(req.socket.remoteAddress)) throw new ControlError(403, 'peer-denied')
    const route = routes.get(req.url)
    if (!route) throw new ControlError(404, 'not-found')
    if (req.method !== route.method) throw new ControlError(405, 'method-denied')
    const session = sessionCookie(req)
    const identity = route.roles ? store.identity(session.hash) : { state: 'signed-out' }
    authorize(route, identity)
    const site = req.headers['sec-fetch-site']
    if (route.roles && site !== undefined && site !== 'same-origin') {
      throw new ControlError(403, 'site-denied')
    }
    if (route.body && req.headers.origin !== origin.origin) throw new ControlError(403, 'origin-denied')
    checkBody(req, route.body)
    return { route, session }
  }

  function mutate(req, route, session, data) {
    return transaction(() => {
      const identity = store.identity(session.hash)
      authorize(route, identity)
      const peer = req.socket.remoteAddress
      const buckets = []
      if (req.url === '/api/join') {
        buckets.push([`join:${peer}`, 10], ['join-all', 30])
        limits.check(`failed:${peer}`, 5)
      }
      if (identity.state === 'active') buckets.push([`device:${identity.id}`, 120])
      for (const [key, limit] of buckets) limits.check(key, limit)
      for (const [key] of buckets) limits.take(key)
      try {
        const result = route.handler({ identity, session, data, store })
        if (identity.state === 'active' && store.identity(session.hash).state === 'active') store.touch(identity.id)
        return { result, selfRemoval: route.allowSelfRemoval && identity.id === data.id }
      } catch (error) {
        if (req.url === '/api/join' && error.message === 'invalid-invite') limits.take(`failed:${peer}`)
        throw error
      }
    })
  }

  async function handle(req, response, expect = false) {
    for (const [key, value] of Object.entries(headers)) response.setHeader(key, value)
    try {
      const { route, session } = gate(req)
      if (expect) response.writeContinue()
      const data = route.body ? await readBody(req, route.body.size) : null
      const result = route.body ? mutate(req, route, session, data) : null

      if (beforeReply) await beforeReply(req.url)
      if (!route.roles) {
        response.setHeader('Content-Type', route.type)
        response.end(route.handler())
        return
      }
      let identity = store.identity(session.hash)
      if (result?.selfRemoval && identity.state === 'removed') {
        response.writeHead(204)
        response.end()
        return
      }
      authorize(route, identity)
      if (!route.body && identity.state === 'active' && identity.last_seen <= now() - 60_000) {
        transaction(() => {
          const current = store.identity(session.hash)
          authorize(route, current)
          if (current.state === 'active') store.touch(current.id)
        })
        identity = store.identity(session.hash)
        authorize(route, identity)
      }
      // Both reads and serialization are synchronous after this check.
      let payload = route.body ? result.result : route.handler({ identity, session, store })
      if (req.url === '/api/join') payload = identity
      if (session.token && (identity.state === 'active' || identity.state === 'waiting' ||
        req.url === '/api/join-cookie' || req.url === '/api/join')) setCookie(response, session.token)
      response.setHeader('Content-Type', route.type)
      response.end(JSON.stringify(payload))
    } catch (error) {
      if (response.destroyed) return
      const known = error instanceof ControlError
      if (!known) report('controlRequestFailed')
      if (!req.complete || expect) response.setHeader('Connection', 'close')
      response.writeHead(known ? error.status : 500, { 'Content-Type': json })
      response.end(JSON.stringify({ error: known ? error.message : 'try-again' }))
    }
  }

  const server = createServer({ ...tls, requestTimeout: 15_000, headersTimeout: 10_000 }, handle)
  server.setTimeout(15_000, socket => socket.destroy())
  server.on('checkContinue', (req, response) => void handle(req, response, true))
  server.on('checkExpectation', (_req, response) => {
    response.writeHead(417, { ...headers, Connection: 'close' })
    response.end()
  })
  server.on('clientError', (_error, socket) => {
    const fields = Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join('')
    if (socket.writable) socket.end(`HTTP/1.1 400 Bad Request\r\n${fields}Connection: close\r\nContent-Length: 0\r\n\r\n`)
    else socket.destroy()
  })
  return server
}
