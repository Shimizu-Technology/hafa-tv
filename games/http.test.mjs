import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { request } from 'node:https'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { loadContent } from './content.mjs'
import { startTvServer } from './live/tv-server.mjs'
import { createRoom } from './room.mjs'
import { mulberry32 } from './test-helpers.mjs'
import {
  COOKIE_NAME,
  GAME_SECURITY_HEADERS,
  HEADER_TIMEOUT_MS,
  MAX_BODY_BYTES,
  createGuestHandler,
  generateToken,
  loadGuestAssets,
} from './http.mjs'
import { DEFAULT_PUBLIC_DIR } from './server.mjs'

const content = loadContent()
const ORIGIN = new URL('https://games.example.test:8756')

function createAssets() {
  const assets = new Map([
    ['/', { type: 'text/html; charset=utf-8', bytes: Buffer.from('<!doctype html><title>Games</title>') }],
    ['/app.js', { type: 'text/javascript; charset=utf-8', bytes: Buffer.from('console.log(1)') }],
    ['/app.css', { type: 'text/css; charset=utf-8', bytes: Buffer.from('body{}') }],
  ])
  for (const [key, svg] of content.art) {
    assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes: Buffer.from(svg, 'utf8') })
  }
  return assets
}

const HERE = '192.0.2.10' // This computer's own address, with which every phone over Tailscale arrives.

function makeFixture({ allowedPeer = peer => peer.startsWith('192.0.2.'), assets = createAssets() } = {}) {
  let time = 10_000
  let connSeq = 0
  const random = mulberry32(7)
  const room = createRoom({ now: time, random, packs: content.packs })
  const handler = createGuestHandler({
    room,
    now: () => time,
    random,
    nextConnectionId: () => `c-${++connSeq}`,
    getOrigin: () => ORIGIN,
    allowedPeer,
    sharedPeer: HERE,
    assets,
  })

  async function call(path, opts = {}) {
    const {
      method = 'GET',
      peer = '192.0.2.50',
      host = ORIGIN.host,
      cookie,
      body,
      headers = {},
      rawBody,
    } = opts
    const origin = Object.hasOwn(opts, 'origin') ? opts.origin : (method === 'GET' ? undefined : ORIGIN.origin)
    const bodyBuf = rawBody !== undefined
      ? Buffer.from(rawBody)
      : body !== undefined
        ? Buffer.from(JSON.stringify(body), 'utf8')
        : null
    const req = Readable.from(bodyBuf ? [bodyBuf] : [])
    req.method = method
    req.url = path
    req.complete = true
    req.headers = {}
    if (host !== undefined) req.headers.host = host
    if (origin !== undefined) req.headers.origin = origin
    if (cookie !== undefined) req.headers.cookie = cookie
    if (bodyBuf !== null && !('content-type' in headers)) {
      req.headers['content-type'] = 'application/json'
    }
    if (bodyBuf !== null && !('content-length' in headers)) {
      req.headers['content-length'] = String(bodyBuf.length)
    }
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) delete req.headers[k.toLowerCase()]
      else req.headers[k.toLowerCase()] = v
    }
    req.socket = { remoteAddress: peer, destroyed: false, destroy() { this.destroyed = true }, setTimeout() {}, setNoDelay() {} }
    req.setTimeout = () => {}

    const res = new EventEmitter()
    res.socket = req.socket
    res.destroyed = false
    res.writableEnded = false
    res.statusCode = 200
    const resHeaders = {}
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v }
    res.getHeader = k => resHeaders[k.toLowerCase()]
    res.writeHead = (status, extra = {}) => {
      res.statusCode = status
      for (const [k, v] of Object.entries(extra)) resHeaders[k.toLowerCase()] = v
    }
    res.flushHeaders = () => {}
    const chunks = []
    res.write = chunk => { chunks.push(Buffer.from(chunk)); return true }
    res.end = (chunk, cb) => {
      if (chunk) chunks.push(Buffer.from(chunk))
      res.writableEnded = true
      cb?.()
    }
    res.destroy = () => { res.destroyed = true; res.emit('close') }

    const outcome = await handler(req, res, { peer })
    const buf = Buffer.concat(chunks)
    const text = buf.toString('utf8')
    const ct = resHeaders['content-type'] ?? ''
    const setCookie = resHeaders['set-cookie']
    return {
      status: res.statusCode,
      headers: resHeaders,
      text,
      data: ct.startsWith('application/json') && text ? JSON.parse(text) : null,
      cookie: typeof setCookie === 'string' ? setCookie.split(';')[0] : undefined,
      setCookie,
      outcome,
      res,
      req,
    }
  }

  return {
    handler,
    hub: handler.hub,
    room,
    call,
    now: () => time,
    advance: ms => {
      time += ms
      handler.hub.tick()
    },
  }
}

test('guest walls: host, subnet, origin, Sec-Fetch-Site, security headers, and no party routes', async () => {
  const f = makeFixture()

  // Public asset has exact security headers and no CORS headers.
  const index = await f.call('/')
  assert.equal(index.status, 200)
  for (const [key, value] of Object.entries(GAME_SECURITY_HEADERS)) {
    assert.equal(index.headers[key.toLowerCase()], value, key)
  }
  assert.equal(index.headers['access-control-allow-origin'], undefined)

  // Public asset works cross-site (scanning QR or tapping link from control page).
  assert.equal((await f.call('/', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200)
  assert.equal((await f.call('/art/dog.svg')).status, 200)
  assert.equal((await f.call('/art/dog.svg')).headers['content-type'], 'image/svg+xml; charset=utf-8')
  assert.equal((await f.call('/art/../packs/kids.json')).status, 404)

  // Guest port never serves party screen routes.
  assert.equal((await f.call('/stream')).status, 404)
  assert.equal((await f.call('/key', { method: 'POST', body: { key: 'end' } })).status, 404)
  assert.equal((await f.call('/screen/screen.js')).status, 404)

  // Wrong Host -> 421.
  assert.equal((await f.call('/', { host: 'other.example.test:8756' })).status, 421)
  assert.equal((await f.call('/', { host: 'games.example.test' })).status, 421)

  // Outside subnet -> 403. Over Tailscale it's this computer's own address.
  assert.equal((await f.call('/', { peer: '198.51.100.5' })).status, 403)
  assert.equal((await f.call('/', { peer: HERE })).status, 200)

  // Missing, null, or sibling Origin on writes -> 403.
  assert.equal((await f.call('/api/session', { method: 'POST', origin: undefined })).status, 403)
  assert.equal((await f.call('/api/session', { method: 'POST', origin: 'null' })).status, 403)
  assert.equal((await f.call('/api/session', { method: 'POST', origin: 'https://control.example.test:8755' })).status, 403)

  // Cross-site / same-site Sec-Fetch-Site on API routes -> 403.
  assert.equal((await f.call('/api/session', { method: 'POST', headers: { 'sec-fetch-site': 'same-site' } })).status, 403)
  assert.equal((await f.call('/api/stream', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
})

test('cookie rules: set only by POST /api/session, ignores control cookie, rejects missing cookie on API routes', async () => {
  const f = makeFixture()
  const code = f.room.getState().code

  // Control cookie (__Host-hafa) grants nothing on game routes.
  const controlCookie = `__Host-hafa=${generateToken()}`
  assert.equal((await f.call('/api/room', { method: 'POST', cookie: controlCookie, body: { code } })).status, 401)
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: controlCookie, body: { code, avatar: 'avatar-01' } })).status, 401)
  assert.equal((await f.call('/api/stream', { cookie: controlCookie })).status, 401)
  assert.equal((await f.call('/api/here', { method: 'POST', cookie: controlCookie, body: { connection: 'c-1' } })).status, 401)
  assert.equal((await f.call('/api/do', { method: 'POST', cookie: controlCookie, body: { connection: 'c-1', type: 'leave' } })).status, 401)

  // POST /api/session works with empty body or {}, sets Secure HttpOnly SameSite=Strict 4h __Host-hafagame cookie.
  const s1 = await f.call('/api/session', { method: 'POST', cookie: controlCookie })
  assert.equal(s1.status, 200)
  assert.equal(s1.data.status, 'unjoined')
  assert.match(s1.setCookie, new RegExp(`^${COOKIE_NAME}=[A-Za-z0-9_-]{43}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=14400$`))

  // Calling POST /api/session again with valid cookie does NOT rotate or re-set the cookie.
  const s2 = await f.call('/api/session', { method: 'POST', cookie: s1.cookie, body: {} })
  assert.equal(s2.status, 200)
  assert.equal(s2.setCookie, undefined)

  // GET /api/stream before joining returns 409.
  const unjoinedStream = await f.call('/api/stream', { cookie: s1.cookie })
  assert.equal(unjoinedStream.status, 409)
  assert.equal(unjoinedStream.data.error, 'not-joined')
})

test('body limit (4 KiB), command allowlist, rate limits (5/s cmds, 10/min room & join), and removed cookie', async () => {
  const f = makeFixture()
  const code = f.room.getState().code

  const hostSess = await f.call('/api/session', { method: 'POST' })
  const guestSess = await f.call('/api/session', { method: 'POST' })

  // Oversized body (> 4096 bytes) -> 413.
  assert.equal(MAX_BODY_BYTES, 4096)
  const big = await f.call('/api/room', {
    method: 'POST',
    cookie: hostSess.cookie,
    rawBody: JSON.stringify({ code: 'A'.repeat(4096 + 10) }),
  })
  assert.equal(big.status, 413)

  // Join both players and open streams.
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: hostSess.cookie, body: { code, avatar: 'avatar-01' } })).status, 200)
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: guestSess.cookie, body: { code, avatar: 'avatar-02' } })).status, 200)
  const hs = await f.call('/api/stream', { cookie: hostSess.cookie })
  const gs = await f.call('/api/stream', { cookie: guestSess.cookie })
  const hostConn = JSON.parse(hs.text.split('data: ')[1].split('\n')[0]).connection
  const guestConn = JSON.parse(gs.text.split('data: ')[1].split('\n')[0]).connection

  // Disallowed command types on /api/do -> 400.
  for (const badType of ['tick', 'close', 'remote-key', 'join', 'connect', 'disconnect', 'room-info', 'bogus',
    'choose', 'set-up', 'operator-start', 'operator-continue', 'operator-skip', 'operator-remove']) {
    const r = await f.call('/api/do', {
      method: 'POST', cookie: hostSess.cookie, body: { connection: hostConn, type: badType },
    })
    assert.equal(r.status, 400, badType)
  }

  // The crown phone chooses, sets and starts; nobody else does.
  const setup = [
    { type: 'choose-game', game: 'draw' },
    { type: 'set-option', game: 'draw', key: 'time', value: 'relaxed' },
    { type: 'start-game', game: 'draw' },
    { type: 'continue' },
  ]
  const send = (cookie, connection, body) => f.call('/api/do', { method: 'POST', cookie, body: { connection, stage: f.room.getState().stageNumber, ...body } })
  for (const body of setup) assert.deepEqual((await send(guestSess.cookie, guestConn, body)).status, 403, body.type)
  assert.equal(f.room.getState().settings.chosen, 'match')
  // This room has no how-to to go on from.
  for (const body of setup) assert.equal((await send(hostSess.cookie, hostConn, body)).status, body.type === 'continue' ? 409 : 200, body.type)
  assert.deepEqual([f.room.getState().game.stage, f.room.getState().settings.options.draw.time], ['ready', 'relaxed'])
  f.advance(1_000)

  // Smuggled tokenHash -> 400.
  assert.equal((await f.call('/api/do', {
    method: 'POST', cookie: hostSess.cookie,
    body: { connection: hostConn, type: 'set-name', name: 'A', tokenHash: 'evil' },
  })).status, 400)

  // Rate limit: 5/s per player on non-drawing commands; `here` is exempt.
  for (let i = 0; i < 5; i++) {
    assert.equal((await f.call('/api/do', {
      method: 'POST', cookie: hostSess.cookie,
      body: { connection: hostConn, type: 'set-name', name: `P${i}` },
    })).status, 200)
  }
  assert.equal((await f.call('/api/do', {
    method: 'POST', cookie: hostSess.cookie,
    body: { connection: hostConn, type: 'set-name', name: 'P6' },
  })).status, 429)
  // `here` still succeeds immediately.
  assert.equal((await f.call('/api/here', {
    method: 'POST', cookie: hostSess.cookie, body: { connection: hostConn },
  })).status, 200)

  // Advance 1 s -> host can remove guest; removed guest cookie is rejected everywhere.
  f.advance(1_000)
  const rm = await f.call('/api/do', {
    method: 'POST', cookie: hostSess.cookie,
    body: { connection: hostConn, type: 'remove-player', targetPlayerId: 'p2' },
  })
  assert.equal(rm.status, 200)
  assert.equal((await f.call('/api/session', { method: 'POST', cookie: guestSess.cookie })).data.status, 'removed')
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: guestSess.cookie, body: { code, avatar: 'avatar-03' } })).status, 403)
  assert.equal((await f.call('/api/stream', { cookie: guestSess.cookie })).status, 403)
  assert.equal((await f.call('/api/here', { method: 'POST', cookie: guestSess.cookie, body: { connection: guestConn } })).status, 403)
  assert.equal((await f.call('/api/do', { method: 'POST', cookie: guestSess.cookie, body: { connection: guestConn, type: 'leave' } })).status, 403)

  // Room check rate limit: 10/min per address, 100/min global.
  for (let i = 0; i < 10; i++) {
    assert.equal((await f.call('/api/room', { method: 'POST', peer: '192.0.2.60', cookie: hostSess.cookie, body: { code } })).status, 200)
  }
  assert.equal((await f.call('/api/room', { method: 'POST', peer: '192.0.2.60', cookie: hostSess.cookie, body: { code } })).status, 429)
  // Another peer still has its own 10/min budget until global 100/min is reached.
  for (let p = 61; p <= 69; p++) {
    for (let i = 0; i < 10; i++) {
      assert.equal((await f.call('/api/room', { method: 'POST', peer: `192.0.2.${p}`, cookie: hostSess.cookie, body: { code } })).status, 200)
    }
  }
  // 100 total reached across peers -> fresh peer gets 429.
  assert.equal((await f.call('/api/room', { method: 'POST', peer: '192.0.2.99', cookie: hostSess.cookie, body: { code } })).status, 429)

  // Join rate limit: 10/min per address (separate bucket from room checks), and lost join reply is idempotent.
  const retryJoin = await f.call('/api/join', {
    method: 'POST', peer: '192.0.2.60', cookie: hostSess.cookie, body: { code, avatar: 'avatar-01' },
  })
  assert.equal(retryJoin.status, 200)
  assert.equal(retryJoin.data.rejoined, true)
  assert.equal(retryJoin.data.connectionId, hostConn)
  for (let i = 1; i < 10; i++) {
    assert.equal((await f.call('/api/join', {
      method: 'POST', peer: '192.0.2.60', cookie: hostSess.cookie, body: { code, avatar: 'avatar-01' },
    })).status, 200)
  }
  assert.equal((await f.call('/api/join', {
    method: 'POST', peer: '192.0.2.60', cookie: hostSess.cookie, body: { code, avatar: 'avatar-01' },
  })).status, 429)
})

test('one phone’s wrong tries over Tailscale leave another one its own, and all of them together leave half for the home Wi-Fi', async () => {
  for (const [path, body, wrong] of [
    ['/api/room', { code: 'ZZZZ' }, 404],
    ['/api/join', { code: 'ZZZZ', avatar: 'avatar-01' }, 404],
    ['/api/join', { pass: 'x'.repeat(32), avatar: 'avatar-01', name: 'Test' }, 404]
  ]) {
    const f = makeFixture()
    const phone = async () => (await f.call('/api/session', { method: 'POST', peer: HERE })).cookie
    const tries = async (cookie, count, peer = HERE) => {
      const said = []
      for (let i = 0; i < count; i++) said.push((await f.call(path, { method: 'POST', peer, cookie, body })).status)
      return said
    }
    const [first, second] = [await phone(), await phone()]
    assert.deepEqual(await tries(first, 12), [...Array(10).fill(wrong), 429, 429], path)
    assert.deepEqual(await tries(second, 1), [wrong], 'another phone over Tailscale goes on')
    // One that takes a new cookie each time only uses up what Tailscale has.
    let left = 0
    while ((await tries(await phone(), 1))[0] === wrong) left++
    assert.equal(left, 39)
    assert.deepEqual(await tries(first, 1, '192.0.2.50'), [wrong], 'and at home everybody goes on')
    for (let peer = 51; peer <= 54; peer++) assert.deepEqual(await tries(first, 10, `192.0.2.${peer}`), Array(10).fill(wrong), 'home phone ' + peer)
    f.advance(60_001)
    assert.deepEqual(await tries(first, 1), [wrong], 'after a minute it starts again')
  }
})

test('reconnecting joined phone renews its cookie on /api/stream and /api/session, never on refused stream', async () => {
  const f = makeFixture()
  const code = f.room.getState().code

  const sess = await f.call('/api/session', { method: 'POST' })
  assert.equal(sess.status, 200)
  assert.ok(sess.cookie)

  // Unjoined phone refused on /api/stream must NOT receive Set-Cookie
  const refusedStream = await f.call('/api/stream', { cookie: sess.cookie })
  assert.equal(refusedStream.status, 409)
  assert.equal(refusedStream.headers['set-cookie'], undefined)

  // Join and open stream -> cookie life is renewed via Set-Cookie with same token and fresh Max-Age
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: sess.cookie, body: { code, avatar: 'avatar-01' } })).status, 200)
  const s1 = await f.call('/api/stream', { cookie: sess.cookie })
  assert.equal(s1.status, 200)
  assert.ok(String(s1.headers['set-cookie'] || '').startsWith(`${sess.cookie};`))
  assert.match(String(s1.headers['set-cookie'] || ''), /Max-Age=14400/)

  // Reconnect stream -> renews cookie again
  const s2 = await f.call('/api/stream', { cookie: sess.cookie })
  assert.equal(s2.status, 200)
  assert.ok(String(s2.headers['set-cookie'] || '').startsWith(`${sess.cookie};`))
  assert.match(String(s2.headers['set-cookie'] || ''), /Max-Age=14400/)

  // Session probe for joined phone also renews cookie
  const sess2 = await f.call('/api/session', { method: 'POST', cookie: sess.cookie })
  assert.equal(sess2.status, 200)
  assert.ok(String(sess2.headers['set-cookie'] || '').startsWith(`${sess.cookie};`))
  assert.match(String(sess2.headers['set-cookie'] || ''), /Max-Age=14400/)
})

test('phone sending any operator command or set-up key is refused (400) and changes nothing', async () => {
  const f = makeFixture()
  const code = f.room.getState().code

  const sess = await f.call('/api/session', { method: 'POST' })
  assert.equal(sess.status, 200)
  assert.equal((await f.call('/api/join', { method: 'POST', cookie: sess.cookie, body: { code, avatar: 'avatar-01' } })).status, 200)
  const streamRes = await f.call('/api/stream', { cookie: sess.cookie })
  assert.equal(streamRes.status, 200)
  const conn = JSON.parse(streamRes.text.split('event: connection\ndata: ')[1].split('\n')[0]).connection
  const initialSettings = { ...f.room.getState().settings }
  const initialStage = f.room.getState().stageNumber

  // Every operator command is refused with 400 on /api/do.
  const operatorPayloads = [
    { connection: conn, type: 'choose', game: 'draw' },
    { connection: conn, type: 'set-up', game: 'match', key: 'length', value: 'short' },
    { connection: conn, type: 'set-up', game: 'draw', key: 'length', value: 'twice' },
    { connection: conn, type: 'set-up', game: 'match', key: 'time', value: 'relaxed' },
    { connection: conn, type: 'set-up', game: 'match', key: 'pack', value: 'kids' },
    { connection: conn, type: 'operator-start', stage: initialStage },
    { connection: conn, type: 'operator-start', game: 'match', stage: initialStage },
    { connection: conn, type: 'operator-skip', stage: initialStage },
    { connection: conn, type: 'operator-remove', targetPlayerId: 'p1', stage: initialStage },
  ]
  for (const body of operatorPayloads) {
    const res = await f.call('/api/do', { method: 'POST', cookie: sess.cookie, body })
    assert.equal(res.status, 400, `Expected 400 for ${body.type}`)
    assert.equal(res.data.error, 'invalid-command')
  }

  // Smuggling any set-up key on valid commands is refused with 400.
  for (const smuggled of [
    { connection: conn, type: 'set-name', name: 'A', game: 'draw' },
    { connection: conn, type: 'set-name', name: 'A', pack: 'kids' },
    { connection: conn, type: 'set-name', name: 'A', length: 'short' },
    { connection: conn, type: 'set-name', name: 'A', time: 'relaxed' },
    { connection: conn, type: 'start-game', game: 'match', packId: 'kids', stage: initialStage, length: 'short' },
    { connection: conn, type: 'start-game', game: 'match', packId: 'kids', stage: initialStage, time: 'relaxed' },
    { connection: conn, type: 'start-game', game: 'match', packId: 'kids', stage: initialStage, pack: 'kids' },
  ]) {
    f.advance(250)
    const res = await f.call('/api/do', { method: 'POST', cookie: sess.cookie, body: smuggled })
    assert.equal(res.status, 400)
    assert.equal(res.data.error, 'unexpected-field')
  }

  // Nothing changed in room state or settings.
  assert.deepEqual(f.room.getState().settings, initialSettings)
  assert.equal(f.room.getState().stageNumber, initialStage)
  assert.equal(f.room.getState().status, 'lobby')
  assert.equal(f.room.getState().players.length, 1)
})

test('a phone may keep the shared pictures and nothing else', async () => {
  const module = { files: { phone: [['/games/demo/boat.svg', { type: 'image/svg+xml; charset=utf-8', bytes: Buffer.from('<svg/>') }]] } }
  const f = makeFixture({ assets: loadGuestAssets({ publicDir: DEFAULT_PUBLIC_DIR, art: content.art, modules: [module] }) })
  assert.equal((await f.call('/art/dog.svg')).headers['cache-control'], 'private, max-age=14400')
  const list = await f.call('/art/list.json')
  assert.deepEqual(JSON.parse(list.text), [...content.art.keys()])
  for (const path of ['/art/list.json', '/art/nope.svg', '/', '/app.js', '/games/demo/boat.svg', '/api/session']) {
    assert.equal((await f.call(path)).headers['cache-control'], 'no-store', path)
  }
})

test('a big file gets there over a slow line, however long it takes, and a phone that takes nothing is let go', { timeout: 120_000 }, async t => {
  const assets = createAssets()
  const bytes = Buffer.alloc(11_000_000, 'a big file ')
  assets.set('/big', { type: 'application/octet-stream', bytes })
  const server = await startTvServer({ options: { guestAssets: assets } })
  t.after(() => server.close())
  const { host, port } = new URL(server.games.origin)
  // `rest(bytes)`: how long to wait after so many.
  const take = rest => new Promise((done, failed) => {
    const parts = []
    const began = Date.now()
    request({ host: '127.0.0.1', port, path: '/big', agent: false, rejectUnauthorized: false, headers: { Host: host } }, res => {
      res.on('data', part => {
        parts.push(part)
        res.pause()
        setTimeout(() => res.resume(), rest(part.length))
      })
      res.on('error', () => {}).on('close', () => done({ got: Buffer.concat(parts), took: Date.now() - began }))
    }).on('error', failed).end()
  })
  let first = true
  const [slow, stuck] = await Promise.all([
    take(length => length / 400), // 400 KB a second.
    take(() => { const ms = first ? 2.5 * HEADER_TIMEOUT_MS : 0; first = false; return ms })
  ])
  assert.ok(slow.took > 1.2 * HEADER_TIMEOUT_MS, `longer than a quiet connection stays open: ${slow.took} ms`)
  assert.ok(slow.got.equals(bytes), `all of it: ${slow.got.length}`)
  assert.ok(stuck.got.length < bytes.length, 'and the other one was let go')
})
