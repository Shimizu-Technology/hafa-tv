import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { request } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { hash, token } from './devices.mjs'
import {
  createGamesClient, GAME_REFUSALS, MAX_RESPONSE_BYTES,
  parseGameRefusal, parseGameState
} from './games.mjs'
import { startControl, StartupError } from './server.mjs'
import { TV_APPS } from './tv.mjs'

let root, tlsDirectory
let fixtureIndex = 0

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ht-games-')))
  tlsDirectory = join(root, 'tls')
  mkdirSync(tlsDirectory, { mode: 0o750 })
  const config = join(tlsDirectory, 'openssl.cnf')
  writeFileSync(config, '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
  execFileSync('openssl', ['req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-out', join(tlsDirectory, 'cert.pem'), '-keyout', join(tlsDirectory, 'key.pem')],
  { stdio: 'ignore' })
  const identity = join(tlsDirectory, 'identity.pem')
  writeFileSync(identity, Buffer.concat(['cert.pem', 'key.pem'].map(name => readFileSync(join(tlsDirectory, name)))))
  chmodSync(identity, 0o640)
})

after(() => { if (root) rmSync(root, { recursive: true, force: true }) })

function gamesConfiguration(overrides = {}) {
  const index = ++fixtureIndex
  const publishedDir = join(root, 'pub-' + index)
  const statusDir = join(root, 'st-' + index)
  const gamesDir = join(root, 'gm-' + index)
  for (const dir of [publishedDir, statusDir, gamesDir]) {
    mkdirSync(dir)
    chmodSync(dir, 0o750)
  }
  return {
    state: join(root, 'db-' + index),
    name: 'localhost',
    port: 0,
    interface: process.platform === 'darwin' ? 'lo0' : 'lo',
    tlsDirectory,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    publishedDir,
    statusDir,
    sharedGid: process.getegid(),
    statusUid: process.geteuid(),
    gamesHost: 'games.example.test',
    gamesDir,
    gamesUid: process.geteuid(),
    gamesGid: process.getegid(),
    ...overrides
  }
}

function actor() {
  return { id: randomUUID(), browser: '__Host-hafa=' + token() }
}

function client(control) {
  const origin = new URL(control.origin)
  function http(path, { method = 'GET', cookie, body, headers = {} } = {}) {
    const bytes = body === undefined ? undefined : JSON.stringify(body)
    const req = request({
      host: '127.0.0.1',
      port: control.port,
      path,
      method,
      rejectUnauthorized: false,
      headers: Object.fromEntries(Object.entries({
        Host: origin.host,
        ...(cookie && { Cookie: cookie }),
        ...(method === 'POST' && { Origin: origin.origin, 'Content-Type': 'application/json' }),
        ...(bytes !== undefined && { 'Content-Length': Buffer.byteLength(bytes) }),
        ...headers
      }).filter(([, value]) => value !== undefined))
    })
    return new Promise((resolve, reject) => {
      req.on('error', reject)
      req.on('response', async response => {
        try {
          const parts = []
          for await (const part of response) parts.push(part)
          const text = Buffer.concat(parts).toString()
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
            data: text && response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null
          })
        } catch (error) { reject(error) }
      })
      req.end(bytes)
    })
  }
  const post = (path, body, cookie, headers) => http(path, { method: 'POST', cookie, body, headers })
  return { http, post }
}

async function seed(config, { owner, secondOwner, member, member2, now } = {}) {
  const initial = await startControl({ ...config, private: true }, { now })
  await initial.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    const time = now ? now() : Date.now()
    for (const [device, role] of [[owner, 'owner'], [secondOwner, 'owner'], [member, 'member'], [member2, 'member']]) {
      if (!device) continue
      db.prepare("INSERT INTO devices VALUES (?, 'Test device', ?, ?, 'active', ?, ?)")
        .run(device.id, role, hash(device.browser.slice('__Host-hafa='.length)), time, time)
    }
  } finally {
    db.close()
  }
}

function defaultGameState(overrides = {}) {
  return structuredClone({
    v: 1,
    settings: {
      game: 'match',
      pack: 'kids',
      matchLength: 'normal',
      drawLength: 'once',
      time: 'normal'
    },
    packs: [
      { id: 'kids', title: 'Pictures', kind: 'kids' },
      { id: 'words', title: 'Words', kind: 'words' }
    ],
    room: null,
    ...overrides
  })
}

// Fake game server over plain HTTP/1.1 on a Unix socket.
export async function createFakeGameServer(gamesDir, { mode = 0o660, initialState } = {}) {
  const sockPath = join(gamesDir, 'control.sock')
  const state = defaultGameState(initialState)
  const calls = []
  let onRequest = null
  const sockets = new Set()

  function neededFor(game) {
    return game === 'draw' ? 2 : 1
  }

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj)
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      Connection: 'close'
    })
    res.end(body)
  }

  const server = createHttpServer((req, res) => {
    const chunks = []
    let received = 0
    req.on('data', chunk => {
      received += chunk.length
      if (received > 1024) {
        req.socket.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', async () => {
      let body = null
      if (req.method === 'POST') {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          sendJson(res, 400, { error: 'bad-json' })
          return
        }
      }
      const entry = { method: req.method, path: req.url, body }
      calls.push(entry)

      if (onRequest) {
        const custom = await onRequest(entry, req, res, state)
        if (custom === 'HANDLED') return
        if (custom !== undefined) {
          sendJson(res, custom.status ?? 200, custom.body ?? custom)
          return
        }
      }

      if (req.method === 'GET' && req.url === '/state') {
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST' && req.url === '/set') {
        const keys = body && typeof body === 'object' ? Object.keys(body) : []
        if (keys.length !== 2 || !Object.hasOwn(body, 'key') || !Object.hasOwn(body, 'value')) {
          sendJson(res, 400, { error: 'bad-keys' })
          return
        }
        const { key, value } = body
        const allowed = {
          game: ['match', 'draw'],
          pack: state.packs.map(p => p.id),
          matchLength: ['normal', 'short', 'long'],
          drawLength: ['once', 'twice'],
          time: ['normal', 'relaxed']
        }
        if (!Object.hasOwn(allowed, key) || !allowed[key].includes(value)) {
          sendJson(res, 409, { error: 'unknown-setting' })
          return
        }
        state.settings[key] = value
        if (state.room && state.room.status === 'lobby') {
          state.room.needed = neededFor(state.settings.game)
        }
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST' && req.url === '/start') {
        if (!state.room) { sendJson(res, 409, { error: 'no-room' }); return }
        if (state.room.status !== 'lobby' && state.room.status !== 'results') {
          sendJson(res, 409, { error: 'not-now' })
          return
        }
        if (body?.stage !== state.room.stage) { sendJson(res, 409, { error: 'stage-changed' }); return }
        const connected = state.room.players.filter(p => p.connected).length
        const need = neededFor(state.settings.game)
        if (connected < need) { sendJson(res, 409, { error: 'needs-players' }); return }
        state.room.status = 'playing'
        state.room.game = state.settings.game
        state.room.stage += 1
        state.room.needed = need
        state.room.canSkip = state.settings.game === 'draw'
        state.room.turnPlayerId = state.settings.game === 'draw' ? (state.room.players[0]?.id ?? null) : null
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST' && req.url === '/skip') {
        if (!state.room) { sendJson(res, 409, { error: 'no-room' }); return }
        if (state.room.status !== 'playing' || !state.room.canSkip) {
          sendJson(res, 409, { error: 'not-now' })
          return
        }
        if (body?.stage !== state.room.stage) { sendJson(res, 409, { error: 'stage-changed' }); return }
        state.room.stage += 1
        const idx = state.room.players.findIndex(p => p.id === state.room.turnPlayerId)
        const nextPlayer = state.room.players[(idx + 1) % state.room.players.length]
        state.room.turnPlayerId = nextPlayer?.id ?? null
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST' && req.url === '/remove') {
        if (!state.room) { sendJson(res, 409, { error: 'no-room' }); return }
        if (body?.stage !== state.room.stage) { sendJson(res, 409, { error: 'stage-changed' }); return }
        const idx = state.room.players.findIndex(p => p.id === body?.playerId)
        if (idx === -1) { sendJson(res, 409, { error: 'unknown-player' }); return }
        state.room.players.splice(idx, 1)
        state.room.stage += 1
        sendJson(res, 200, state)
        return
      }
      if (req.method === 'POST' && req.url === '/end') {
        if (!state.room) { sendJson(res, 409, { error: 'no-room' }); return }
        if (body?.stage !== state.room.stage) { sendJson(res, 409, { error: 'stage-changed' }); return }
        state.room = null
        sendJson(res, 200, state)
        return
      }
      sendJson(res, 400, { error: 'unknown-route' })
    })
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(sockPath)
  await once(server, 'listening')
  chmodSync(sockPath, mode)

  return {
    sockPath,
    state,
    calls,
    setHandler(fn) { onRequest = fn },
    close() {
      for (const s of sockets) s.destroy()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

// Extended fake TV service supporting `game` action, `reading.on === 'game'`, and `state.game`.
async function createExtendedFakeTvSocket(statusDir, { initialState } = {}) {
  const sockPath = join(statusDir, 'tv.sock')
  const state = structuredClone(initialState ?? {
    reading: { on: 'hafaTV', app: null, age: 50 },
    live: true,
    busy: false,
    actions: ['return', 'game', ...TV_APPS],
    pause: null,
    last: null,
    game: 'ready'
  })
  const calls = []
  const tickets = new Map()
  const expiredTickets = new Map()
  let sends = 0
  const sockets = new Set()

  const server = createNetServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    let buf = Buffer.alloc(0)
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length > 1024) { socket.destroy(); return }
      const nl = buf.indexOf(0x0a)
      if (nl === -1) return
      let msg
      try { msg = JSON.parse(buf.subarray(0, nl).toString('utf8')) } catch { socket.destroy(); return }
      calls.push(msg)

      if (msg.command === 'state') {
        socket.end(JSON.stringify({ state }) + '\n')
        return
      }
      if (msg.command === 'ask') {
        if (!state.actions.includes(msg.what)) { socket.end(JSON.stringify({ refused: 'notListed' }) + '\n'); return }
        if (state.busy) { socket.end(JSON.stringify({ refused: 'busy' }) + '\n'); return }
        if (['off', 'otherInput', 'unreachable', 'needsPairing'].includes(state.reading.on)) {
          socket.end(JSON.stringify({ refused: state.reading.on }) + '\n')
          return
        }
        if (msg.what === 'game') {
          if (state.game === 'down') { socket.end(JSON.stringify({ refused: 'gamesDown' }) + '\n'); return }
          if (state.reading.on === 'game' || state.game === 'on') { socket.end(JSON.stringify({ refused: 'alreadyOpen' }) + '\n'); return }
          if (!(state.reading.on === 'hafaTV' && state.live)) { socket.end(JSON.stringify({ refused: 'notLive' }) + '\n'); return }
        }
        const id = randomBytes(16).toString('hex')
        const ticket = {
          id,
          what: msg.what,
          question: !(state.reading.on === 'hafaTV' && state.live),
          on: state.reading.on,
          app: state.reading.app,
          left: 15_000
        }
        tickets.set(id, ticket)
        socket.end(JSON.stringify({ ticket }) + '\n')
        return
      }
      if (msg.command === 'go') {
        if (state.last && state.last.id === msg.ticket) {
          socket.end(JSON.stringify({ result: state.last }) + '\n')
          return
        }
        if (state.busy) {
          socket.end(JSON.stringify({ result: { id: msg.ticket, what: null, outcome: 'busy', pauseEnded: false, age: 0 } }) + '\n')
          return
        }
        const ticket = tickets.get(msg.ticket)
        if (ticket) {
          tickets.delete(msg.ticket)
          for (const [otherId, other] of tickets) expiredTickets.set(otherId, other)
          tickets.clear()
          sends += 1
          const pauseEnded = (ticket.what === 'return' || ticket.what === 'game') && state.pause !== null
          if (pauseEnded) state.pause = null
          const outcome = ticket.what === 'return' && state.reading.on === 'hafaTV' && state.live
            ? 'alreadyLive'
            : 'working'
          const result = { id: ticket.id, what: ticket.what, outcome, pauseEnded, age: 0 }
          state.last = result
          if (outcome === 'working') state.busy = true
          socket.end(JSON.stringify({ result }) + '\n')
          return
        }
        const expired = expiredTickets.get(msg.ticket)
        if (expired) {
          socket.end(JSON.stringify({ result: { id: msg.ticket, what: expired.what, outcome: 'expired', pauseEnded: false, age: 0 } }) + '\n')
          return
        }
        socket.end(JSON.stringify({ result: { id: msg.ticket, what: null, outcome: 'mayHaveSent', pauseEnded: false, age: 0 } }) + '\n')
        return
      }
      socket.destroy()
    })
  })
  server.listen(sockPath)
  await once(server, 'listening')
  chmodSync(sockPath, 0o660)

  return {
    sockPath,
    state,
    calls,
    get sends() { return sends },
    completeLast(outcome, { on, app, live, game } = {}) {
      if (!state.last) return
      state.busy = false
      state.last = { ...state.last, outcome, age: 10 }
      if (on !== undefined) state.reading = { on, app: app ?? null, age: 10 }
      if (live !== undefined) state.live = live
      if (game !== undefined) state.game = game
    },
    close() {
      for (const s of sockets) s.destroy()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

test('parseGameState and parseGameRefusal enforce exact schema and reject forbidden fields and extra keys', () => {
  const good = defaultGameState({
    room: {
      status: 'playing',
      game: 'draw',
      stage: 5,
      needed: 2,
      canSkip: true,
      turnPlayerId: 'p1',
      players: [
        { id: 'p1', avatar: 'avatar-03', name: '<img src=x onerror=alert(1)>', score: 120, isHost: true, connected: true, away: false }
      ]
    }
  })
  const parsed = parseGameState(good)
  assert.equal(parsed.room.players[0].name, '<img src=x onerror=alert(1)>')

  // Reject extra/secret keys at every level (code, token, answer, prompt, drawing, extra).
  assert.throws(() => parseGameState({ ...good, extra: 1 }))
  assert.throws(() => parseGameState({ ...good, v: 2 }))
  assert.throws(() => parseGameState({ ...good, settings: { ...good.settings, extra: 1 } }))
  assert.throws(() => parseGameState({ ...good, settings: { ...good.settings, pack: 'unknown' } }))
  assert.throws(() => parseGameState({ ...good, packs: [{ id: '__proto__', title: 'Bad', kind: 'kids' }] }))
  assert.throws(() => parseGameState({ ...good, room: { ...good.room, code: 'BCFG' } }))
  assert.throws(() => parseGameState({ ...good, room: { ...good.room, answer: 'dog' } }))
  assert.throws(() => parseGameState({ ...good, room: { ...good.room, prompt: 'cat' } }))
  assert.throws(() => parseGameState({ ...good, room: { ...good.room, drawing: [] } }))
  assert.throws(() => parseGameState({
    ...good,
    room: { ...good.room, players: [{ ...good.room.players[0], tokenHash: 'abc' }] }
  }))
  assert.throws(() => parseGameState({
    ...good,
    room: { ...good.room, players: [{ ...good.room.players[0], avatar: 'avatar-13' }] }
  }))

  for (const word of GAME_REFUSALS) {
    assert.deepEqual(parseGameRefusal({ error: word }), { error: word })
  }
  assert.throws(() => parseGameRefusal({ error: 'unknown-word' }))
  assert.throws(() => parseGameRefusal({ error: 'needs-players', needed: 2 }))
  assert.throws(() => parseGameRefusal({ error: 'no-room', extra: true }))
})

test('startup config requires both games host and socket directory or neither', async t => {
  const base = gamesConfiguration()
  // Neither configured -> starts cleanly, /api/session omits games, /api/games reports configured: false.
  const withoutGames = { ...base, gamesHost: undefined, gamesDir: undefined, gamesUid: undefined, gamesGid: undefined }
  const owner = actor()
  await seed(withoutGames, { owner })
  const control = await startControl(withoutGames)
  t.after(() => control.close())
  const f = client(control)
  const sess = await f.http('/api/session', { cookie: owner.browser })
  assert.equal(sess.status, 200)
  assert.equal(sess.data.games, undefined)
  const gm = await f.http('/api/games', { cookie: owner.browser })
  assert.deepEqual(gm.data, { configured: false, available: false, state: null, guestUrl: null, canManage: true })
  assert.equal((await f.post('/api/games/set', { key: 'game', value: 'draw' }, owner.browser)).status, 503)

  // Partial or invalid games settings refuse to start.
  for (const bad of [
    { gamesDir: undefined, gamesUid: undefined, gamesGid: undefined },
    { gamesHost: undefined },
    { gamesUid: undefined },
    { gamesHost: 'bad host!' },
    { gamesDir: 'relative/path' },
    { gamesUid: -1 },
    { gamesGid: -1 }
  ]) {
    await assert.rejects(
      async () => {
        const started = await startControl(gamesConfiguration(bad))
        await started.close()
      },
      err => err instanceof StartupError
    )
  }
})

test('games.mjs verifies socket owner, mode and symlinks, shares 1 s cache, and drops stale polls', async t => {
  const config = gamesConfiguration()
  let time = 10_000
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())

  // Wrong owner UID -> refuses without connecting.
  const wrongUid = createGamesClient({ ...config, gamesUid: process.geteuid() + 1 }, { now: () => time })
  t.after(() => wrongUid.close())
  assert.equal((await wrongUid.readState()).available, false)
  await assert.rejects(() => wrongUid.set('game', 'draw'), { status: 503, message: 'games-unavailable' })
  assert.equal(srv.calls.length, 0)

  // Wrong GID -> refuses without connecting.
  const wrongGid = createGamesClient({ ...config, gamesGid: process.getegid() + 1 }, { now: () => time })
  t.after(() => wrongGid.close())
  assert.equal((await wrongGid.readState()).available, false)
  assert.equal(srv.calls.length, 0)

  // Wrong socket mode (0666) -> refuses without connecting.
  chmodSync(srv.sockPath, 0o666)
  const good = createGamesClient(config, { now: () => time, pollMs: 1000 })
  t.after(() => good.close())
  assert.equal((await good.readState()).available, false)
  assert.equal(srv.calls.length, 0)
  chmodSync(srv.sockPath, 0o660)

  // Symlinked gamesDir -> refuses without connecting.
  const symDir = join(root, 'sym-games-' + (++fixtureIndex))
  symlinkSync(config.gamesDir, symDir)
  const symDirClient = createGamesClient({ ...config, gamesDir: symDir }, { now: () => time })
  t.after(() => symDirClient.close())
  assert.equal((await symDirClient.readState()).available, false)
  assert.equal(srv.calls.length, 0)

  // Symlinked control.sock inside a valid 0750 dir -> refuses without connecting.
  const altDir = join(root, 'alt-games-' + (++fixtureIndex))
  mkdirSync(altDir)
  chmodSync(altDir, 0o750)
  symlinkSync(srv.sockPath, join(altDir, 'control.sock'))
  const symSockClient = createGamesClient({ ...config, gamesDir: altDir }, { now: () => time })
  t.after(() => symSockClient.close())
  assert.equal((await symSockClient.readState()).available, false)
  assert.equal(srv.calls.length, 0)

  // Concurrent reads share ONE socket call within 1 s.
  const [a, b, c] = await Promise.all([good.readState(), good.readState(), good.readState()])
  assert.equal(srv.calls.length, 1)
  assert.equal(a.available, true)
  assert.equal(b.available, true)
  assert.equal(c.guestUrl, 'https://games.example.test:8756/')

  time += 500
  const cached = await good.readState()
  assert.equal(srv.calls.length, 1)
  assert.equal(cached.stateAge, 500)

  // Slow state poll started before POST /set MUST NOT overwrite the newer setting!
  time += 600
  let releaseOldPoll = null
  srv.setHandler((entry, _req, res, st) => {
    if (entry.method === 'GET' && entry.path === '/state' && !releaseOldPoll) {
      const snap = structuredClone(st)
      releaseOldPoll = () => {
        const body = JSON.stringify(snap)
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
        res.end(body)
      }
      return 'HANDLED'
    }
  })
  const slowPoll = good.readState()
  for (let i = 0; i < 40 && !releaseOldPoll; i++) await delay(5)
  assert.ok(releaseOldPoll)

  const updated = await good.set('game', 'draw')
  assert.equal(updated.settings.game, 'draw')
  releaseOldPoll()
  await slowPoll
  const afterSet = await good.readState()
  assert.equal(afterSet.state.settings.game, 'draw')
})

test('HTTP routes enforce owner vs member roles, validate settings and __proto__, handle 409 refusals, and log events', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const srv = await createFakeGameServer(config.gamesDir, {
    initialState: {
      room: {
        status: 'lobby',
        game: null,
        stage: 4,
        needed: 1,
        canSkip: false,
        turnPlayerId: null,
        players: [
          { id: 'p1', avatar: 'avatar-03', name: '<b>Kid</b>', score: 0, isHost: true, connected: true, away: false },
          { id: 'p2', avatar: 'avatar-07', name: '', score: 0, isHost: false, connected: true, away: false }
        ]
      }
    }
  })
  t.after(() => srv.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  // /api/session reports games: true for both owner and member.
  assert.equal((await f.http('/api/session', { cookie: owner.browser })).data.games, true)
  assert.equal((await f.http('/api/session', { cookie: member.browser })).data.games, true)

  // Member can read state, change settings, and start a game.
  const memberState = await f.http('/api/games', { cookie: member.browser })
  assert.equal(memberState.status, 200)
  assert.equal(memberState.data.canManage, false)
  assert.equal(memberState.data.guestUrl, 'https://games.example.test:8756/')
  assert.equal(memberState.data.state.room.players[0].name, '<b>Kid</b>')

  const setDraw = await f.post('/api/games/set', { key: 'game', value: 'draw' }, member.browser)
  assert.equal(setDraw.status, 200)
  assert.equal(setDraw.data.settings.game, 'draw')

  // Member is refused on EVERY owner route (403, 0 socket calls!).
  const callsBeforeMemberOwnerRoutes = srv.calls.length
  assert.deepEqual([
    (await f.post('/api/games/skip', { stage: 4 }, member.browser)).status,
    (await f.post('/api/games/remove', { playerId: 'p2', stage: 4 }, member.browser)).status,
    (await f.post('/api/games/end', { stage: 4 }, member.browser)).status
  ], [403, 403, 403])
  assert.equal(srv.calls.length, callsBeforeMemberOwnerRoutes)

  // Cross-site / wrong Origin refused before touching socket.
  assert.equal((await f.post('/api/games/set', { key: 'time', value: 'relaxed' }, owner.browser, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await f.post('/api/games/end', { stage: 4 }, owner.browser, { Origin: 'https://evil.test' })).status, 403)
  assert.equal(srv.calls.length, callsBeforeMemberOwnerRoutes)

  // Unknown key, value, __proto__, constructor, invalid stage/playerId refused with 400 (0 socket calls).
  for (const bad of [
    { key: '__proto__', value: 'polluted' },
    { key: 'constructor', value: 'bad' },
    { key: 'unknown', value: 'normal' },
    { key: 'game', value: 'chess' },
    { key: 'matchLength', value: 'huge' },
    { key: 'drawLength', value: 'thrice' },
    { key: 'time', value: 'fast' },
    { key: 'pack', value: '__proto__' },
    { key: 'game', value: 'match', extra: 1 }
  ]) {
    const r = await f.post('/api/games/set', bad, owner.browser)
    assert.equal(r.status, 400, JSON.stringify(bad))
  }
  assert.equal((await f.post('/api/games/start', { stage: -1 }, owner.browser)).status, 400)
  assert.equal((await f.post('/api/games/start', { stage: 4, extra: 1 }, owner.browser)).status, 400)
  assert.equal((await f.post('/api/games/remove', { playerId: '__proto__', stage: 4 }, owner.browser)).status, 400)
  assert.equal(srv.calls.length, callsBeforeMemberOwnerRoutes)

  // Unknown pack ID reaches game server and returns 409 unknown-setting.
  const badPack = await f.post('/api/games/set', { key: 'pack', value: 'missing-pack' }, owner.browser)
  assert.deepEqual([badPack.status, badPack.data], [409, { error: 'unknown-setting' }])

  // Member starts the game (stage 4 -> 5, Draw and Guess).
  const started = await f.post('/api/games/start', { stage: 4 }, member.browser)
  assert.equal(started.status, 200)
  assert.equal(started.data.room.status, 'playing')
  assert.equal(started.data.room.stage, 5)
  assert.equal(started.data.room.canSkip, true)

  // Late skip/remove/end with stale stage 4 -> 409 stage-changed, stage 5 untouched!
  assert.deepEqual((await f.post('/api/games/skip', { stage: 4 }, owner.browser)).data, { error: 'stage-changed' })
  assert.deepEqual((await f.post('/api/games/remove', { playerId: 'p2', stage: 4 }, owner.browser)).data, { error: 'stage-changed' })
  assert.deepEqual((await f.post('/api/games/end', { stage: 4 }, owner.browser)).data, { error: 'stage-changed' })
  assert.equal(srv.state.room.stage, 5)

  // Owner skips turn, removes player, and ends game with exact current stages.
  const skipped = await f.post('/api/games/skip', { stage: 5 }, owner.browser)
  assert.equal(skipped.status, 200)
  assert.equal(skipped.data.room.stage, 6)

  const removed = await f.post('/api/games/remove', { playerId: 'p2', stage: 6 }, owner.browser)
  assert.equal(removed.status, 200)
  assert.equal(removed.data.room.players.length, 1)
  assert.equal(removed.data.room.stage, 7)

  const unknownP = await f.post('/api/games/remove', { playerId: 'p9', stage: 7 }, owner.browser)
  assert.deepEqual([unknownP.status, unknownP.data], [409, { error: 'unknown-player' }])

  const ended = await f.post('/api/games/end', { stage: 7 }, owner.browser)
  assert.equal(ended.status, 200)
  assert.equal(ended.data.room, null)

  // After room ends, start/skip/remove/end return 409 no-room.
  assert.deepEqual((await f.post('/api/games/start', { stage: 7 }, member.browser)).data, { error: 'no-room' })

  // Verify SQLite events logged for all games actions.
  await control.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  try {
    const actions = db.prepare("SELECT DISTINCT action FROM events WHERE action LIKE 'games-%' ORDER BY action").all().map(r => r.action)
    assert.deepEqual(actions, ['games-end', 'games-remove', 'games-set', 'games-skip', 'games-start'])
  } finally {
    db.close()
  }
})

test('device removed mid-request (before socket connect and before reply) is refused', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  const owner2 = actor()
  const member = actor()
  await seed(config, { owner, secondOwner: owner2, member })
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())

  let hookBeforeConnect = null
  let hookBeforeReply = null
  const control = await startControl(config, {
    gamesOptions: {
      beforeConnect: async path => {
        if (hookBeforeConnect) {
          const fn = hookBeforeConnect
          hookBeforeConnect = null
          await fn(path)
        }
      }
    },
    beforeReply: async url => {
      if (hookBeforeReply) {
        const fn = hookBeforeReply
        hookBeforeReply = null
        await fn(url)
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)

  // 1. Removed right before socket connect -> 403 and NEVER touches game server socket!
  const callsBefore = srv.calls.length
  hookBeforeConnect = async path => {
    assert.equal(path, '/set')
    const r = await f.post('/api/devices/remove', { id: member.id }, owner.browser)
    assert.equal(r.status, 200)
  }
  const deniedBeforeConnect = await f.post('/api/games/set', { key: 'time', value: 'relaxed' }, member.browser)
  assert.deepEqual([deniedBeforeConnect.status, deniedBeforeConnect.data], [403, { error: 'access-denied' }])
  assert.equal(srv.calls.length, callsBefore)

  // 2. Removed after socket call but before HTTP reply -> 403, reply withheld!
  hookBeforeReply = async url => {
    if (url === '/api/games/set') {
      const r = await f.post('/api/devices/remove', { id: owner2.id }, owner.browser)
      assert.equal(r.status, 200)
    }
  }
  const deniedBeforeReply = await f.post('/api/games/set', { key: 'time', value: 'relaxed' }, owner2.browser)
  assert.deepEqual([deniedBeforeReply.status, deniedBeforeReply.data], [403, { error: 'access-denied' }])
})

test('misbehaving game server: hang, 9 KiB body (content-length & chunked), extra keys, invalid JSON return 503', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const control = await startControl(config, {
    gamesOptions: { commandTimeoutMs: 80, pollMs: 1000 }
  })
  t.after(() => control.close())
  const f = client(control)

  // 1. Server hangs -> GET /api/games returns available: false, POST returns 503 games-unavailable (1 call, no retry).
  srv.setHandler(() => 'HANDLED')
  const hungGet = await f.http('/api/games', { cookie: owner.browser })
  assert.equal(hungGet.status, 200)
  assert.equal(hungGet.data.configured, true)
  assert.equal(hungGet.data.available, false)

  const setCallsBefore = srv.calls.filter(c => c.path === '/set').length
  const hungPost = await f.post('/api/games/set', { key: 'game', value: 'draw' }, owner.browser)
  assert.deepEqual([hungPost.status, hungPost.data], [503, { error: 'games-unavailable' }])
  assert.equal(srv.calls.filter(c => c.path === '/set').length, setCallsBefore + 1)

  // 2. Exact 8192-byte JSON succeeds; 8193-byte and 9 KiB (both Content-Length and chunked) are rejected with 503.
  const baseJson = JSON.stringify(defaultGameState())
  const exact8k = baseJson + ' '.repeat(MAX_RESPONSE_BYTES - Buffer.byteLength(baseJson, 'utf8'))
  assert.equal(Buffer.byteLength(exact8k, 'utf8'), MAX_RESPONSE_BYTES)
  srv.setHandler((_e, _req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(exact8k, 'utf8') })
    res.end(exact8k)
    return 'HANDLED'
  })
  const ok8k = await f.post('/api/games/set', { key: 'game', value: 'match' }, owner.browser)
  assert.equal(ok8k.status, 200)

  const over9k = baseJson + ' '.repeat(9216 - Buffer.byteLength(baseJson, 'utf8'))
  srv.setHandler((_e, _req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(over9k, 'utf8') })
    res.end(over9k)
    return 'HANDLED'
  })
  assert.deepEqual(
    (await f.post('/api/games/set', { key: 'game', value: 'match' }, owner.browser)).status,
    503
  )

  // Chunked 9 KiB without Content-Length header.
  srv.setHandler((_e, _req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' })
    res.write(over9k.slice(0, 5000))
    res.end(over9k.slice(5000))
    return 'HANDLED'
  })
  assert.deepEqual(
    (await f.post('/api/games/set', { key: 'game', value: 'match' }, owner.browser)).status,
    503
  )

  // 3. Extra keys (room code leaked), invalid JSON, wrong content-type -> 503.
  srv.setHandler(() => ({ status: 200, body: { ...defaultGameState(), code: 'BCFG' } }))
  assert.equal((await f.post('/api/games/set', { key: 'game', value: 'match' }, owner.browser)).status, 503)

  srv.setHandler((_e, _req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('not-json')
    return 'HANDLED'
  })
  assert.equal((await f.post('/api/games/set', { key: 'game', value: 'match' }, owner.browser)).status, 503)
})

test('two devices starting a game on the TV at once produce one send', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const tvSock = await createExtendedFakeTvSocket(config.statusDir)
  t.after(() => tvSock.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const [askA, askB] = await Promise.all([
    f.post('/api/tv/game', {}, owner.browser),
    f.post('/api/tv/game', {}, member.browser)
  ])
  assert.equal(askA.status, 200)
  assert.equal(askB.status, 200)

  const goA = await f.post('/api/tv/go', { ticket: askA.data.ticket.id }, owner.browser)
  assert.equal(goA.status, 200)
  assert.equal(goA.data.result.outcome, 'working')
  assert.equal(tvSock.sends, 1)

  const goB = await f.post('/api/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goB.status, 200)
  assert.equal(goB.data.result.outcome, 'busy')
  assert.equal(tvSock.sends, 1)

  tvSock.completeLast('opened', { on: 'game', live: false, game: 'on' })
  const goBLate = await f.post('/api/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goBLate.status, 200)
  assert.equal(goBLate.data.result.outcome, 'expired')
  assert.equal(tvSock.sends, 1)
})

test('games.mjs enforces max 4 concurrent connections and reserves a slot for state reads', async t => {
  const config = gamesConfiguration()
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const held = []
  srv.setHandler((entry, _req, res, st) => {
    if (entry.path === '/set') {
      held.push(() => {
        const body = JSON.stringify(st)
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
        res.end(body)
      })
      return 'HANDLED'
    }
  })
  const clientCap = createGamesClient(config, { commandTimeoutMs: 1000, maxConnections: 4 })
  t.after(() => clientCap.close())

  // 3 concurrent POST /set calls take the 3 action slots; 4th is refused while 1 slot stays reserved for GET /state.
  const p1 = clientCap.set('game', 'draw')
  const p2 = clientCap.set('time', 'relaxed')
  const p3 = clientCap.set('matchLength', 'short')
  for (let i = 0; i < 40 && held.length < 3; i++) await delay(5)
  assert.equal(held.length, 3)

  await assert.rejects(() => clientCap.set('drawLength', 'twice'), { status: 503, message: 'games-unavailable' })
  const st = await clientCap.readState()
  assert.equal(st.available, true)

  for (const release of held) release()
  await Promise.all([p1, p2, p3])
})
