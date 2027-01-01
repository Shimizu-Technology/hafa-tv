import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { hash, token } from './devices.mjs'
import { loadModules, MODULES_DIR } from '../games/modules.mjs'
import { createGames } from '../games/registry.mjs'
import { GAMES_DIR, isPlainDrawing, markOf, readGameIcons } from './game-icons.mjs'
import { createFakeGameServer, fakeFar, fakeGames, largestState, player, sendJson } from './games.fixture.mjs'
import {
  createGamesClient, GAME_REFUSALS, MAX_RESPONSE_BYTES, SHELF_MS,
  messengerOrigin, parseCamera, parseFar, parseGameRefusal, parseGameState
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
    gamesMessenger: 'https://play.example.test',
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

async function seed(config, { owner, secondOwner, member, member2, now, rights = 'games' } = {}) {
  const initial = await startControl({ ...config, private: true }, { now })
  await initial.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'))
  try {
    const time = now ? now() : Date.now()
    for (const [device, role] of [[owner, 'owner'], [secondOwner, 'owner'], [member, 'member'], [member2, 'member']]) {
      if (!device) continue
      db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen, rights) VALUES (?, 'Test device', ?, ?, 'active', ?, ?, ?)")
        .run(device.id, role, hash(device.browser.slice('__Host-hafa='.length)), time, time, device.rights ?? rights)
    }
  } finally {
    db.close()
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

function playingState() {
  const games = fakeGames({ chosen: 'draw' })
  games.openRoom([player(1), player(2)])
  games.handle('start', { game: 'draw', room: games.room.id, stage: games.room.stage })
  return games.state()
}

test('a game state must have exactly the agreed keys, and nothing secret can ride along', () => {
  const good = playingState()
  assert.deepEqual(parseGameState(good), good)
  assert.deepEqual(parseGameState(fakeGames().state()).room, null)

  const wrong = {
    'an extra key': state => { state.code = 'BCFG' },
    'a missing key': state => { delete state.options },
    'a room code': state => { state.room.code = 'BCFG' },
    'an answer': state => { state.room.answer = 'dog' },
    'a drawing': state => { state.room.drawing = [] },
    'no room id': state => { delete state.room.id },
    'an odd room id': state => { state.room.id = '../x' },
    'a player token': state => { state.room.players[0].token = 'abc' },
    'points below zero': state => { state.room.players[0].score = -1 },
    'points in words': state => { state.room.players[0].score = '5' },
    'no points field': state => { delete state.room.players[0].score },
    'place zero': state => { state.room.players[0].place = 0 },
    'half a place': state => { state.room.players[0].place = 1.5 },
    'a place in words': state => { state.room.players[0].place = 'first' },
    'an unknown avatar': state => { state.room.players[0].avatar = 'avatar-13' },
    'the same player twice': state => { state.room.players[1].id = 'p1' },
    'nine players': state => { state.room.players = Array.from({ length: 9 }, (_, n) => player(n + 1, { avatar: 'avatar-01' })) },
    'an unknown group': state => { state.games[0].group = 'babies' },
    'a grey card with no reason': state => { Object.assign(state.games[0], { ok: false, why: null }) },
    'a reason on a ready card': state => { state.games[0].why = 'photos' },
    'an unknown reason': state => { Object.assign(state.games[0], { ok: false, why: 'mood' }) },
    'how many photos for a game that has enough': state => { state.games[0].short = { more: 1, what: '1 more photo' } },
    'no more photos': state => { Object.assign(state.games[0], { ok: false, why: 'photos', short: { more: 0, what: 'photos' } }) },
    'half of what is missing': state => { Object.assign(state.games[0], { ok: false, why: 'photos', short: { more: 1 } }) },
    'a name beside what is missing': state => { Object.assign(state.games[0], { ok: false, why: 'photos', short: { more: 1, what: '1 more photo', names: [] } }) },
    'the same game twice': state => { state.games[1].id = state.games[0].id },
    'a game with an odd id': state => { state.games[0].id = '__proto__' },
    'a chosen game nobody listed': state => { state.chosen = 'chess' },
    'a value nobody listed': state => { state.options[0].value = 'huge' },
    'four settings': state => { state.options = Array.from({ length: 4 }, (_, n) => ({ ...state.options[0], key: 'k' + n })) },
    'a game being played with no name': state => { state.room.game = null }
  }
  for (const [what, change] of Object.entries(wrong)) {
    const state = structuredClone(good)
    change(state)
    assert.throws(() => parseGameState(state), /^Error: invalid-/, what)
  }
  for (const v of [1, 3, 0]) assert.throws(() => parseGameState({ ...good, v }), { message: 'games-outdated' })
  // A version this page doesn't speak may hold anything at all.
  assert.throws(() => parseGameState({ v: 3, everything: 'new' }), { message: 'games-outdated' })
  for (const v of ['2', null, 2.5]) assert.throws(() => parseGameState({ ...good, v }), /invalid-game-state/)
})

test('a game that needs photos may say how many more', () => {
  const state = playingState()
  const short = { more: 2, what: 'photos of 2 more people' }
  Object.assign(state.games[0], { ok: false, why: 'photos' })
  assert.equal(Object.hasOwn(parseGameState(state).games[0], 'short'), false)
  state.games[0].short = short
  assert.deepEqual(parseGameState(state).games[0].short, short)
})

test('results come in the order of their places, also when points say otherwise, and a server without places still works', () => {
  const state = playingState()
  Object.assign(state.room, { status: 'results', turnPlayerId: null, canSkip: false })
  const names = value => parseGameState(value).room.players.map(({ id, place }) => [id, place])
  state.room.players = [
    player(3, { score: 10, place: 1 }), player(1, { score: 90, place: 2 }), player(5, { place: 2 }),
    player(2, { score: 400, place: 4 }), player(4, { score: 500 })
  ]
  assert.deepEqual(names(state), [['p3', 1], ['p1', 2], ['p5', 2], ['p2', 4], ['p4', null]])

  // Nobody has a place, but the game still chose the order.
  for (const item of state.room.players) item.place = null
  assert.deepEqual(names(state).map(([id]) => id), ['p3', 'p1', 'p5', 'p2', 'p4'])

  // An older game server sends no places at all: the most points first, as before.
  for (const item of state.room.players) delete item.place
  assert.deepEqual(names(state), [['p4', null], ['p2', null], ['p1', null], ['p3', null], ['p5', null]])
  state.room.status = 'playing'
  assert.deepEqual(names(state).map(([id]) => id), ['p3', 'p1', 'p5', 'p2', 'p4'])
})

test('a game without points sends no scores, and its order stays', () => {
  const state = playingState()
  state.room.players = [2, 1, 3].map(n => player(n, { score: null }))
  assert.deepEqual(parseGameState(state).room.players, state.room.players)
  Object.assign(state.room, { status: 'results', turnPlayerId: null, canSkip: false })
  assert.deepEqual(parseGameState(state).room.players, state.room.players)
})

test('markup and control letters in a name or title are shown as plain text or left out', () => {
  const state = playingState()
  state.room.players[0].name = '<img src=x onerror=alert(1)>'
  state.room.players[1].name = 'A\u202eb\u0000c\u2066\nd'
  state.games[0].title = '<b>Coco</b>\u202e\u0007'
  state.options[0].label = 'Cards\u2028'
  const parsed = parseGameState(state)
  assert.equal(parsed.room.players[0].name, '<img src=x onerror=alert(1)>')
  assert.equal(parsed.room.players[1].name, 'Abcd')
  assert.equal(parsed.games[0].title, '<b>Coco</b>')
  assert.equal(parsed.options[0].label, 'Cards')

  // A name can't take the page away: too long is cut, and half a letter is mended.
  state.room.players[0].name = '𞤀'.repeat(500)
  state.room.players[1].name = 'x\ud800'
  const cut = parseGameState(state).room.players
  assert.equal(cut[0].name, '𞤀'.repeat(64))
  assert.ok(cut[1].name.isWellFormed())
  // A title that's nothing but control letters is no title.
  state.games[0].title = '\u202e'
  assert.throws(() => parseGameState(state), /invalid-game/)
})

test("nobody's turn when the player whose turn it was has left", () => {
  const state = playingState()
  assert.equal(parseGameState(state).room.turnPlayerId, 'p1')
  state.room.players.shift()
  assert.equal(parseGameState(state).room.turnPlayerId, null)
})

test('the largest possible state is under 7 KiB and gets through', async t => {
  const config = gamesConfiguration()
  const state = largestState()
  const size = Buffer.byteLength(JSON.stringify(state))
  assert.ok(size < 7 * 1024, 'largest state is ' + size + ' bytes')
  assert.ok(size > 3 * 1024, 'largest state is only ' + size + ' bytes, so it proves little')
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  srv.setHandler((_entry, res) => { sendJson(res, 200, state); return true })
  const games = createGamesClient(config)
  t.after(() => games.close())
  assert.deepEqual((await games.readState()).state, state)
})

test('a refusal is one word, and a word this page does not know still means nothing changed', () => {
  for (const word of GAME_REFUSALS) assert.deepEqual(parseGameRefusal({ error: word }), { error: word })
  assert.deepEqual(parseGameRefusal({ error: 'too-loud' }), { error: 'not-now' })
  for (const bad of [{ error: 'needs-players', needed: 2 }, { error: '<b>' }, { error: 7 }, {}, null, []]) {
    assert.throws(() => parseGameRefusal(bad))
  }
})

test('startup config requires both games host and socket directory or neither', async t => {
  const base = gamesConfiguration()
  // Neither configured -> starts cleanly, /api/session omits games, /api/games reports configured: false.
  const withoutGames = { ...base, gamesHost: undefined, gamesDir: undefined, gamesUid: undefined, gamesGid: undefined, gamesMessenger: undefined }
  const owner = actor()
  await seed(withoutGames, { owner })
  const control = await startControl(withoutGames)
  t.after(() => control.close())
  const f = client(control)
  const sess = await f.http('/api/session', { cookie: owner.browser })
  assert.equal(sess.status, 200)
  assert.equal(sess.data.games, undefined)
  const gm = await f.http('/api/games', { cookie: owner.browser })
  assert.deepEqual(gm.data, { configured: false, available: false, state: null, guestUrl: null })
  assert.equal((await f.post('/api/games/choose', { game: 'draw' }, owner.browser)).status, 503)

  // Partial or invalid games settings refuse to start.
  for (const bad of [
    { gamesDir: undefined, gamesUid: undefined, gamesGid: undefined },
    { gamesHost: undefined },
    { gamesHost: undefined, gamesDir: undefined, gamesUid: undefined, gamesGid: undefined }, // Only the messenger.
    { gamesMessenger: 'http://play.example.test' },
    { gamesMessenger: '' },
    { gamesUid: undefined },
    { gamesHost: 'bad host!' },
    { gamesHost: 'away.example.test', awayName: 'away.example.test' }, // Phones join at home only.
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

test('games.mjs checks the socket\'s owner, mode and links, shares one read a second, and drops a read an action overtook', async t => {
  const config = gamesConfiguration()
  let time = 10_000
  const srv = await createFakeGameServer(config.gamesDir, { now: () => time })
  t.after(() => srv.close())

  // Wrong owner UID -> refuses without connecting.
  const wrongUid = createGamesClient({ ...config, gamesUid: process.geteuid() + 1 }, { now: () => time })
  t.after(() => wrongUid.close())
  assert.equal((await wrongUid.readState()).available, false)
  await assert.rejects(() => wrongUid.send('choose', { game: 'draw' }), { status: 503, message: 'games-unavailable' })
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
  srv.setHandler((entry, res) => {
    if (entry.path !== '/state' || releaseOldPoll) return false
    const old = srv.games.state()
    releaseOldPoll = () => sendJson(res, 200, old)
    return true
  })
  const slowPoll = good.readState()
  for (let i = 0; i < 40 && !releaseOldPoll; i++) await delay(5)
  assert.ok(releaseOldPoll)

  const updated = await good.send('choose', { game: 'draw' })
  assert.equal(updated.chosen, 'draw')
  releaseOldPoll()
  await slowPoll
  const afterChoose = await good.readState()
  assert.equal(afterChoose.state.chosen, 'draw')

  // Two phones choose at once, and the older answer comes last. Nobody sees the older choice come back.
  let releaseFirst = null
  srv.setHandler((entry, res) => {
    if (entry.path !== '/choose' || releaseFirst) return false
    const { body } = srv.games.handle('choose', entry.body)
    releaseFirst = () => sendJson(res, 200, body)
    return true
  })
  const first = good.send('choose', { game: 'sumo' })
  for (let i = 0; i < 40 && !releaseFirst; i++) await delay(5)
  await good.send('choose', { game: 'canoe' })
  releaseFirst()
  assert.equal((await first).chosen, 'sumo')
  assert.equal((await good.readState()).state.chosen, 'canoe')
  // An action on its own still saves the next look a question.
  await good.send('choose', { game: 'match' })
  const asked = srv.calls.length
  assert.equal((await good.readState()).state.chosen, 'match')
  assert.equal(srv.calls.length, asked)
})

test('a folder that belongs to someone else is refused even when the socket in it is right', async t => {
  const config = gamesConfiguration()
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  let strange = {}
  const games = createGamesClient(config, {
    lstat: path => Object.assign(lstatSync(path), path === config.gamesDir && strange)
  })
  t.after(() => games.close())
  for (strange of [{ uid: process.geteuid() + 1 }, { gid: process.getegid() + 1 }]) {
    assert.equal((await games.readState()).available, false)
    await assert.rejects(() => games.send('end', { room: 'room-1' }), { message: 'games-unavailable' })
  }
  assert.equal(srv.calls.length, 0)
  strange = {}
  assert.equal((await games.readState()).available, true)
})

test('the last good answer is shown for 5 seconds and no longer', async t => {
  const config = gamesConfiguration()
  let time = 10_000
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const reports = []
  const games = createGamesClient(config, { now: () => time, commandTimeoutMs: 50, report: word => reports.push(word) })
  t.after(() => games.close())
  assert.equal((await games.readState()).available, true)

  srv.setHandler((_entry, res) => { res.destroy(); return true })
  time += 5_000
  const old = await games.readState()
  assert.deepEqual([old.available, old.stateAge], [true, 5_000])
  time += 1
  assert.deepEqual(await games.readState(), {
    configured: true, available: false, outdated: false, state: null, guestUrl: 'https://games.example.test:8756/'
  })
  assert.deepEqual(reports, ['controlGamesUnavailable'])
})

test('a game server that speaks another version asks for an update and shows nothing old', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const control = await startControl(config, { gamesOptions: { pollMs: 1 } })
  t.after(() => control.close())
  const f = client(control)
  assert.equal((await f.http('/api/games', { cookie: owner.browser })).data.available, true)

  for (const v of [1, 3]) {
    srv.games.v = v
    await delay(5)
    const { data } = await f.http('/api/games', { cookie: owner.browser })
    assert.deepEqual([data.configured, data.available, data.outdated, data.state], [true, false, true, null])
    const write = await f.post('/api/games/choose', { game: 'draw' }, owner.browser)
    assert.deepEqual([write.status, write.data], [503, { error: 'games-outdated' }])
  }
  srv.games.v = 2
  await delay(5)
  const { data } = await f.http('/api/games', { cookie: owner.browser })
  assert.deepEqual([data.available, data.outdated], [true, undefined])
})

test('a member with “Start games” does all of it, one without does none of it, and bad requests never reach the game server', async t => {
  const config = gamesConfiguration()
  const [owner, member] = [actor(), actor()]
  const other = { ...actor(), rights: 'photos uploads tv' }
  await seed(config, { owner, member, member2: other })
  let time = 0
  const srv = await createFakeGameServer(config.gamesDir, { now: () => time })
  t.after(() => srv.close())
  const room = srv.games.openRoom([player(1, { name: '<b>Kid</b>' }), player(2)]).id
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const post = async (command, body, who = owner, headers) => {
    const { status, data } = await f.post('/api/games/' + command, body, who.browser, headers)
    return status === 200 ? data : [status, data?.error]
  }

  for (const who of [owner, member]) {
    assert.equal((await f.http('/api/session', { cookie: who.browser })).data.games, true)
  }
  const seen = (await f.http('/api/games', { cookie: member.browser })).data
  assert.equal(seen.guestUrl, 'https://games.example.test:8756/')
  assert.equal(seen.state.room.players[0].name, '<b>Kid</b>')

  // Refused before anything is sent on.
  const before = srv.calls.length
  assert.equal((await f.http('/api/games', { cookie: other.browser })).status, 403)
  for (const [command, body] of [
    ['choose', { game: 'draw' }], ['set', { game: 'match', key: 'time', value: 'relaxed' }], ['start', { game: 'match', room, stage: 1 }],
    ['skip', { room, stage: 1 }], ['remove', { room, playerId: 'p2' }], ['end', { room }]
  ]) assert.deepEqual(await post(command, body, other), [403, 'access-denied'], command)
  assert.equal((await post('choose', { game: 'draw' }, owner, { 'Sec-Fetch-Site': 'cross-site' }))[0], 403)
  assert.equal((await post('end', { room }, owner, { Origin: 'https://evil.test' }))[0], 403)
  for (const [command, body] of [
    ['choose', {}], ['choose', { game: '__proto__' }], ['choose', { game: 'draw', extra: 1 }], ['choose', { game: ['draw'] }],
    ['set', { key: 'time', value: 'relaxed' }], ['set', { game: 'match', key: '__proto__', value: 'x' }],
    ['set', { game: 'match', key: 'time', value: 'a b' }], ['set', { game: 'match', key: 'time', value: 1 }],
    ['start', { game: 'match', room, stage: -1 }], ['start', { room, stage: 1 }], ['start', { stage: 1 }],
    ['skip', { stage: 1 }], ['skip', { room, stage: '1' }], ['skip', { room: '', stage: 1 }],
    ['remove', { room, playerId: '__proto__' }], ['remove', { playerId: 'p1', stage: 1 }], ['remove', { room, playerId: 'p1', stage: 1 }],
    ['end', { stage: 1 }], ['end', { room, stage: 1 }], ['end', { room: '../x' }]
  ]) assert.deepEqual(await post(command, body), [400, 'invalid-request'], command + ' ' + JSON.stringify(body))
  assert.equal(srv.calls.length, before)

  // A setting names its game, so a slow tap can't change the game someone else just picked.
  const draw = await post('choose', { game: 'draw' }, member)
  assert.equal(draw.chosen, 'draw')
  const late = await post('set', { game: 'match', key: 'time', value: 'relaxed' }, member)
  assert.deepEqual([late.chosen, late.options], ['draw', draw.options])
  assert.deepEqual(await post('set', { game: 'draw', key: 'pack', value: 'kids' }, member), [409, 'unknown-setting'])
  assert.equal((await post('set', { game: 'draw', key: 'length', value: 'twice' }, member)).options[0].value, 'twice')
  assert.deepEqual((await post('choose', { game: 'match' })).options.map(row => row.value), ['normal', 'relaxed'])
  assert.deepEqual(await post('choose', { game: 'chess' }), [409, 'unknown-setting'])
  await post('choose', { game: 'draw' })

  assert.deepEqual(await post('start', { game: 'match', room, stage: 1 }, member), [409, 'game-changed'])
  const started = await post('start', { game: 'draw', room, stage: 1 }, member)
  assert.deepEqual([started.room.status, started.room.stage, started.room.turnPlayerId], ['playing', 2, 'p1'])

  // The game moves on by itself while the owner reads. Skip was about the old turn; Remove and End were not.
  time += 9_000
  assert.deepEqual(await post('skip', { room, stage: 2 }), [409, 'stage-changed'])
  assert.equal(srv.games.room.stage, 4)
  const removed = await post('remove', { room, playerId: 'p2' }, member)
  assert.deepEqual(removed.room.players.map(item => item.id), ['p1'])
  assert.deepEqual(await post('remove', { room, playerId: 'p2' }), [409, 'unknown-player'])
  assert.equal((await post('skip', { room, stage: srv.games.room.stage }, member)).room.status, 'playing')
  time += 9_000
  assert.equal((await post('end', { room }, member)).room, null)
  assert.deepEqual(await post('end', { room }), [409, 'no-room'])

  // The next room counts its stages and players from the start again, so only its id tells it apart.
  const next = srv.games.openRoom([player(1, { name: 'Somebody else' })]).id
  for (const [command, body] of [
    ['remove', { room, playerId: 'p1' }], ['end', { room }], ['skip', { room, stage: 1 }], ['start', { game: 'draw', room, stage: 1 }]
  ]) assert.deepEqual(await post(command, body), [409, 'stage-changed'], command)
  assert.deepEqual([srv.games.room.id, srv.games.room.players.length], [next, 1])

  await control.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const actions = db.prepare("SELECT DISTINCT action FROM events WHERE action LIKE 'games-%' ORDER BY action").all()
  assert.deepEqual(actions.map(row => row.action), ['choose', 'end', 'remove', 'set', 'skip', 'start'].map(word => 'games-' + word))
})

test('everybody who is signed in gets a way into the room that is open, at home only, and nothing of it is written down', async t => {
  const config = gamesConfiguration()
  const [owner, member] = [actor(), actor()]
  const other = { ...actor(), rights: 'photos' }
  await seed(config, { owner, member, member2: other })
  const passes = []
  const srv = await createFakeGameServer(config.gamesDir, { passes })
  t.after(() => srv.close())
  const control = await startControl(config, { gamesOptions: { pollMs: 1 } })
  t.after(() => control.close())
  const f = client(control)
  const look = async who => { await delay(5); return (await f.http('/api/games/room', { cookie: who.browser })).data }
  const ask = async (body, who, headers) => {
    const { status, data } = await f.post('/api/games/pass', body, who.browser, headers)
    return status === 200 ? data : [status, data?.error]
  }
  const guestUrl = 'https://games.example.test:8756/'
  assert.deepEqual(await look(other), { configured: true, available: true, room: null, guestUrl, passes: true, seat: null })
  assert.deepEqual(await ask({ room: 'r1', guest: false }, other), [409, 'no-room'])
  const room = srv.games.openRoom([player(1, { name: 'Secret name' })]).id

  // Whoever may not run games hears only that there's a room.
  assert.deepEqual(await look(other), {
    configured: true, available: true, room: { id: room, status: 'lobby', game: 'match', title: 'Picture Match-Up' }, guestUrl, passes: true, seat: null
  })
  for (const who of [owner, member, other]) {
    const answer = await ask({ room, guest: false }, who)
    assert.deepEqual(answer, { pass: passes.at(-1).pass })
    assert.equal(passes.at(-1).home, new URL(control.origin).origin + '/')
  }
  const holders = passes.map(({ holder }) => holder)
  assert.equal(new Set(holders).size, 3)
  for (const { id } of [owner, member, other]) assert.ok(!JSON.stringify(passes).includes(id), 'the game server hears no ids')
  assert.deepEqual(await ask({ room, guest: false }, other), { pass: passes.at(-1).pass })
  assert.equal(passes.at(-1).holder, holders[2], 'the same phone is the same holder')

  // A code for somebody else is for whoever runs the games.
  assert.deepEqual(await ask({ room, guest: true }, other), [403, 'access-denied'])
  assert.deepEqual(await ask({ room, guest: true }, member), { pass: passes.at(-1).pass })
  assert.equal(passes.at(-1).holder, null)
  for (const body of [{}, { room }, { guest: false }, { room, guest: 1 }, { room: '../x', guest: false }, { room, guest: false, home: 'https://evil.test/' }]) {
    assert.deepEqual(await ask(body, owner), [400, 'invalid-request'], JSON.stringify(body))
  }
  assert.equal((await ask({ room, guest: false }, owner, { Origin: 'https://evil.test' }))[0], 403)

  assert.deepEqual(passes.map(({ runs }) => runs), [true, true, false, false, false], 'who may run games chooses')

  // It knows this phone again.
  srv.games.seats = { [holders[2]]: 'p1' }
  assert.equal((await look(other)).seat, 'p1')
  assert.equal((await look(owner)).seat, null)

  await control.close()
  const kept = readFileSync(join(config.state, 'control.sqlite')).toString('latin1')
  for (const { pass } of passes) assert.ok(!kept.includes(pass))
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE action LIKE 'games-%'").get().n, 0)
})

test('a pass is never kept for a repeat, and whoever loses “Start games” meanwhile gets none', async t => {
  const config = gamesConfiguration()
  const [owner, member] = [actor(), actor()]
  await seed(config, { owner, member })
  const passes = []
  const srv = await createFakeGameServer(config.gamesDir, { passes })
  t.after(() => srv.close())
  const room = srv.games.openRoom([player(1)]).id
  let before = {}
  const meanwhile = async at => { const run = before[at]; delete before[at]; await run?.() }
  const control = await startControl(config, {
    gamesOptions: { pollMs: 1, beforeConnect: () => meanwhile('asking') },
    beforeReply: url => url === '/api/games/pass' ? meanwhile('answering') : undefined
  })
  t.after(() => control.close())
  const f = client(control)
  const right = async on => assert.equal((await f.post('/api/devices/right', { id: member.id, right: 'games', on }, owner.browser)).status, 200)
  const ask = (guest, number) => f.post('/api/games/pass', { room, guest }, member.browser, { 'Hafa-Change': number })

  for (const [guest, digit] of [[true, 'a'], [false, 'b']]) {
    const number = digit.repeat(32)
    const first = await ask(guest, number)
    const again = await ask(guest, number)
    assert.deepEqual([first.status, again.status], [200, 200])
    assert.notEqual(again.data.pass, first.data.pass, 'a repeat gets another pass')

    // The switch goes off between the request and the game server, and between its answer and this one.
    for (const [at, asked] of [['asking', 0], ['answering', 1]]) {
      const had = passes.length
      before = { [at]: () => right(false) }
      const refused = await ask(guest, digit.repeat(31) + asked)
      assert.deepEqual([refused.status, refused.data], [403, { error: 'access-denied' }], `${guest} ${at}`)
      assert.equal(refused.headers['hafa-access'], 'member', 'what this device may do now')
      assert.equal(passes.length, had + asked)
      await right(true)
    }

    await right(false)
    const late = await ask(guest, number)
    if (guest) assert.deepEqual([late.status, late.data], [403, { error: 'access-denied' }])
    else {
      // Anybody signed in may join. This pass just doesn't choose.
      assert.equal(late.status, 200)
      assert.ok(![first.data.pass, again.data.pass].includes(late.data.pass))
      assert.equal(passes.at(-1).runs, false)
    }
    await right(true)
  }
})

test('with a game server from before the passes everything else works, and it is not asked about them all the time', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const room = srv.games.openRoom([player(1)]).id
  const control = await startControl(config, { gamesOptions: { pollMs: 1 } })
  t.after(() => control.close())
  const f = client(control)
  const { data } = await f.http('/api/games', { cookie: owner.browser })
  assert.deepEqual([data.available, data.passes, data.seat, data.state.room.id], [true, false, null, room])
  const refused = await f.post('/api/games/pass', { room, guest: false }, owner.browser)
  assert.deepEqual([refused.status, refused.data], [503, { error: 'games-unavailable' }])
  assert.equal((await f.post('/api/games/choose', { game: 'draw' }, owner.browser)).data.chosen, 'draw')
})

test('a page may change the game, pause it and stop it, and hears whether the game server can do that', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir, { remote: true, moveMs: Infinity })
  t.after(() => srv.close())
  const room = srv.games.openRoom([player(1), player(2)]).id
  const control = await startControl(config, { gamesOptions: { pollMs: 1 } })
  t.after(() => control.close())
  const f = client(control)
  const look = async () => (await f.http('/api/games', { cookie: owner.browser })).data
  const post = (command, body) => f.post('/api/games/' + command, body, owner.browser)
  assert.deepEqual((await look()).now, { camera: false, asleep: false, paused: null, rest: false })
  const { data: first } = await post('play', { game: 'match', room, stage: 1 })
  assert.deepEqual([first.room.status, first.room.game], ['playing', 'match'])
  assert.equal((await post('pause', { game: 'match', room })).status, 200)
  assert.equal((await look()).now.paused, 'asked')
  assert.equal((await post('go-on', { game: 'match', room })).status, 200)
  assert.equal((await look()).now.paused, null)
  // What's said is what is, and not what somebody asked for.
  srv.games.goesOnAs = 'away'
  assert.equal((await post('pause', { game: 'match', room })).status, 200)
  assert.equal((await post('go-on', { game: 'match', room })).status, 200)
  assert.equal((await look()).now.paused, 'away')
  assert.deepEqual([(await post('go-on', { game: 'match', room })).status, (await look()).now.paused], [409, 'away'])
  const { data: next } = await post('play', { game: 'draw', room, stage: first.room.stage })
  assert.deepEqual([next.room.status, next.chosen], ['lobby', 'draw'], 'the screen before it')
  assert.equal((await post('play', { game: 'draw', room, stage: next.room.stage })).data.room.game, 'draw')
  assert.equal((await post('stop', { game: 'draw', room, stage: 9 })).data.room.status, 'lobby')
  assert.equal((await post('play', { game: 'draw', room })).status, 400)
})

test('a game server from before that is asked about it only now and then, and the page hears that it cannot', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  srv.games.openRoom([player(1)])
  const control = await startControl(config, { gamesOptions: { pollMs: 1 } })
  t.after(() => control.close())
  const { data } = await client(control).http('/api/games', { cookie: owner.browser })
  assert.deepEqual([data.available, data.now], [true, null])
})

test('what each game is played with, by how many and its picture come from the game server, and are asked for apart from the state', async t => {
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0"/></svg>'
  const icons = readGameIcons()
  const about = (id, picture, more) => ({ id, uses: 'phones', count: '1 to 8', plays: '1 to 8 players', alone: true, picture: picture && markOf(Buffer.from(picture)), ...more })
  const phones = { min: 1, max: 8, options: [] }
  const srvOptions = {
    chosen: 'kites',
    catalog: ['coconut', 'match', 'sumo', 'kites', 'broken'].map(id => [id, 'Game ' + id, 'everyone', phones.min, phones.max, phones.options]),
    // The same picture as here, an older game without one there, another picture, a new game, and one that isn't a plain drawing.
    shelf: [
      about('coconut', icons.get('coconut'), { goal: 'Crack the coconuts!' }), about('match', null, { alone: false, later: 'more to say' }), about('sumo', drawing),
      about('kites', drawing, { uses: 'camera', count: '1 or 2', plays: '1 or 2 at a time' }), about('broken', drawing + '<script/>')
    ],
    pictures: { sumo: drawing, kites: drawing, broken: drawing + '<script/>' }
  }
  const config = gamesConfiguration()
  const [owner, stranger] = [actor(), { browser: '0'.repeat(64) }]
  await seed(config, { owner })
  const srv = await createFakeGameServer(config.gamesDir, srvOptions)
  t.after(() => srv.close())
  let wait = 0
  const control = await startControl(config, { gamesOptions: { pollMs: 1, now: () => performance.now() + wait } })
  t.after(() => control.close())
  const f = client(control)
  const look = async () => {
    // Right after the clock jumps, what it knew is too old to say, until the next answer.
    for (const end = performance.now() + 5_000; performance.now() < end;) {
      await delay(5)
      const { state } = (await f.http('/api/games', { cookie: owner.browser })).data
      if (state) return Object.fromEntries(state.games.map(game => [game.id, game]))
    }
    assert.fail('never came: the state of the games')
  }
  const asked = path => srv.calls.filter(call => call.path === path).length

  // The state doesn't wait for it, so it may come a moment later.
  const lookFor = async (what, there) => {
    for (const end = performance.now() + 5_000; performance.now() < end;) {
      const games = await look()
      if (there(games)) return games
    }
    assert.fail('never came: ' + what)
  }
  const first = await lookFor('what it says about each game', games => games.coconut.uses)
  assert.deepEqual(first.coconut, { id: 'coconut', title: 'Game coconut', group: 'everyone', min: 1, max: 8, ok: false, why: 'players', uses: 'phones', plays: '1 to 8 players', alone: true, goal: 'Crack the coconuts!', again: false, picture: '/game-icons/coconut.svg' })
  assert.deepEqual([first.match.picture, first.match.alone, first.kites.uses, first.kites.plays], ['/game-icons/match.svg', false, 'camera', '1 or 2 at a time'])

  // The new pictures are on their way. A drawing that isn't plain never gets to a page.
  const games = await lookFor('the new pictures', ({ kites, sumo }) => kites.picture && sumo.picture.startsWith('/api/') && asked('/picture/broken'))
  const path = '/api/games/picture/kites?v=' + markOf(Buffer.from(drawing))
  assert.deepEqual([games.kites.picture, games.sumo.picture, games.broken.picture], [path, path.replace('kites', 'sumo'), null])
  const reply = await f.http(path, { cookie: owner.browser })
  assert.deepEqual([reply.status, reply.headers['content-type'], reply.text], [200, 'image/svg+xml; charset=utf-8', drawing])
  assert.equal((await f.http(path, { cookie: stranger.browser })).status, 403)
  for (const id of ['coconut', 'broken', 'chess']) assert.equal((await f.http('/api/games/picture/' + id, { cookie: owner.browser })).status, 404, id)
  assert.equal((await f.post('/api/games/choose', { game: 'sumo' }, owner.browser)).data.games.find(game => game.id === 'kites').picture, path, 'an answer to a tap says the same')

  await look()
  assert.deepEqual(['/shelf', '/picture/kites', '/picture/broken', '/picture/coconut'].map(asked), [1, 1, 1, 0])
  wait = SHELF_MS
  srvOptions.shelf[3].plays = '1 to 6, take turns'
  await lookFor('the next shelf', ({ kites }) => kites.plays === '1 to 6, take turns')
  assert.deepEqual(['/shelf', '/picture/kites'].map(asked), [2, 1])
  assert.deepEqual([(await look()).kites.goal, (await look()).kites.again], ['', false], 'an older game server says neither')

  // Kites has begun, so it comes first now. Nobody waits a minute for the words above it.
  srvOptions.shelf[3].again = true
  srv.games.list.unshift(...srv.games.list.splice(3, 1))
  const again = await lookFor('the next shelf, at once', ({ kites }) => kites.again)
  assert.equal(Object.keys(again)[0], 'kites')
  assert.equal(asked('/shelf'), 3)
})

// A client alone, on a game server with these games on its shelf. `later()` is when it asks about them again.
async function shelfClient(t, pictures, { marks = {}, icons = new Map(), commandTimeoutMs = 1_000 } = {}) {
  const config = gamesConfiguration()
  const ids = Object.keys(pictures)
  const about = id => ({ id, uses: 'phones', count: '1 to 8', plays: '1 to 8 players', alone: true, picture: marks[id] ?? markOf(Buffer.from(pictures[id])) })
  const shelf = ids.map(about)
  const srv = await createFakeGameServer(config.gamesDir, { chosen: ids[0], catalog: ids.map(id => [id, 'A game', 'everyone', 1, 8, []]), shelf, pictures })
  t.after(() => srv.close())
  let wait = 0
  const games = createGamesClient(config, { commandTimeoutMs, pollMs: 1, icons, now: () => performance.now() + wait })
  t.after(() => games.close())
  const addresses = async () => Object.fromEntries((await games.readState()).state.games.map(({ id, picture }) => [id, picture]))
  return {
    srv, games, shelf, addresses,
    later: () => { wait += SHELF_MS },
    asked: path => srv.calls.filter(call => call.path === path).length,
    async until(what, check) {
      for (const end = performance.now() + 5_000; performance.now() < end; await delay(5)) if (await check()) return
      assert.fail('never came: ' + what)
    }
  }
}
const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0"/></svg>'
const drawn = n => DRAWING.replace('M0 0', 'M0 ' + n)
const addressOf = (id, svg) => '/api/games/picture/' + id + '?v=' + markOf(Buffer.from(svg))

test('the state and every command go on while the shelf or a picture gets no answer, and the next picture still comes', { timeout: 20_000 }, async t => {
  const pictures = { kites: drawn(1), reef: drawn(2) }
  const f = await shelfClient(t, pictures)
  let dead = '/shelf'
  f.srv.setHandler(({ path }) => path === dead)

  let began = performance.now()
  assert.equal((await f.games.readState()).available, true)
  assert.ok(performance.now() - began < 500, 'the state waited for the shelf')
  await f.until('the shelf being asked for', () => f.asked('/shelf') === 1)

  await delay(1_100) // It gives up, and asks again later.
  dead = '/picture/kites'
  f.later()
  await f.until('a picture being asked for', async () => { await f.games.readState(); return f.asked('/picture/kites') })
  // All three places for commands and the one for the state are free, while that picture hangs.
  const held = []
  f.srv.setHandler((entry, res) => {
    if (entry.path === '/choose') held.push(() => sendJson(res, 200, f.srv.games.state()))
    return entry.path === '/choose' || entry.path === dead
  })
  const commands = ['kites', 'reef', 'kites'].map(game => f.games.send('choose', { game }))
  await f.until('all three commands', () => held.length === 3)
  began = performance.now()
  assert.equal((await f.games.readState()).available, true)
  assert.ok(performance.now() - began < 500, 'the state waited for a picture')
  for (const release of held) release()
  await Promise.all(commands)

  // It is passed over, and tried again with a later look.
  await f.until('the next picture', async () => (await f.addresses()).reef === addressOf('reef', pictures.reef))
  assert.deepEqual([(await f.addresses()).kites, f.asked('/picture/kites')], [null, 1])
  f.srv.setHandler(null)
  f.later()
  await f.until('the picture that failed', async () => (await f.addresses()).kites === addressOf('kites', pictures.kites))
  assert.equal(f.asked('/picture/reef'), 1)
})

test('the first game a house ever starts is under “Again?” at once, also when it was the first on the list already', { timeout: 20_000 }, async t => {
  const f = await shelfClient(t, { kites: drawn(1), reef: drawn(2) })
  const again = async () => (await f.games.readState()).state.games.filter(game => game.again).map(({ id }) => id)
  await f.until('what it says about each game', async () => (await f.games.readState()).state.games[0].uses)
  f.srv.games.openRoom()
  await f.until('the room', async () => (await f.games.readState()).state.room)
  assert.deepEqual([await again(), f.asked('/shelf')], [[], 1], 'a room alone is no game')

  Object.assign(f.srv.games.room, { status: 'playing', game: 'kites' })
  f.shelf[0].again = true
  await f.until('the game above the others', async () => (await again()).join() === 'kites')
  for (let i = 0; i < 20; i++) await f.games.readState()
  assert.equal(f.asked('/shelf'), 2, 'asked once for it')
})

test('only a drawing with something in it and the very mark the shelf names is used, and the own one until it is here', { timeout: 20_000 }, async t => {
  const empty = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g fill="#fff"></g></svg>'
  const own = Buffer.from(drawn(9))
  const pictures = { other: drawn(1), empty, reef: drawn(2), kites: drawn(3) }
  const f = await shelfClient(t, pictures, { marks: { other: '0'.repeat(16) }, icons: new Map(['other', 'empty', 'reef'].map(id => [id, own])) })
  const reef = f.shelf.find(game => game.id === 'reef')
  await f.until('the pictures', async () => (await f.addresses()).kites === addressOf('kites', pictures.kites))
  assert.deepEqual([f.asked('/picture/other'), f.asked('/picture/empty')], [1, 1])
  assert.deepEqual(await f.addresses(), {
    other: '/game-icons/other.svg', empty: '/game-icons/empty.svg', reef: addressOf('reef', pictures.reef), kites: addressOf('kites', pictures.kites)
  })
  assert.deepEqual([f.games.picture('other'), f.games.picture('empty')], [null, null])

  // Another one there: the own copy, or none, until it's here.
  let release
  f.srv.setHandler(({ path }, res) => path === '/picture/reef' && new Promise(resolve => {
    release = () => { sendJson(res, 200, { svg: pictures.reef }); resolve(true) }
  }))
  pictures.reef = drawn(4)
  reef.picture = markOf(Buffer.from(pictures.reef))
  f.later()
  await f.until('the new one being asked for', async () => { await f.games.readState(); return release })
  assert.deepEqual([(await f.addresses()).reef, f.games.picture('reef')], ['/game-icons/reef.svg', null])
  release()
  await f.until('the new one', async () => (await f.addresses()).reef === addressOf('reef', pictures.reef))

  // None there any more.
  reef.picture = f.shelf.find(game => game.id === 'kites').picture = null
  f.later()
  await f.until('the next shelf', async () => (await f.addresses()).kites === null)
  assert.deepEqual([(await f.addresses()).reef, f.games.picture('reef'), f.games.picture('kites')], ['/game-icons/reef.svg', null, null])
})

test('whatever a page asks for first, the games’ facts are asked for at once', { timeout: 20_000 }, async t => {
  const f = await shelfClient(t, { kites: DRAWING })
  f.srv.setHandler(({ path }, res) => path === '/camera' && (sendJson(res, 200, { off: true }), true))
  await Promise.all([f.games.readCamera(), f.games.readState()])
  assert.equal(f.asked('/shelf'), 1)
  await f.until('the shelf', async () => (await f.games.readState()).state.games[0].uses === 'phones')
})

test('a shelf of 64 games with the longest names is read', { timeout: 20_000 }, async t => {
  const f = await shelfClient(t, Object.fromEntries(Array.from({ length: 64 }, (_, n) => ['g'.repeat(18) + String(n).padStart(2, '0'), DRAWING])))
  assert.ok(Buffer.byteLength(JSON.stringify({ games: f.shelf })) > MAX_RESPONSE_BYTES)
  f.srv.setHandler(({ path }, res) => path.startsWith('/picture/') && (sendJson(res, 400, {}), true))
  await f.until('the shelf', async () => (await f.games.readState()).state.games.every(game => game.uses === 'phones'))
})

test('a game in the list always has a picture on the family page', async () => {
  const { modules } = await loadModules([MODULES_DIR])
  const icons = readGameIcons()
  const ids = [...createGames({ modules }).keys()]
  assert.ok(ids.length > 30)
  assert.deepEqual(ids.filter(id => !icons.has(id)), [])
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
    assert.equal(path, '/choose')
    const r = await f.post('/api/devices/remove', { id: member.id }, owner.browser)
    assert.equal(r.status, 200)
  }
  const deniedBeforeConnect = await f.post('/api/games/choose', { game: 'draw' }, member.browser)
  assert.deepEqual([deniedBeforeConnect.status, deniedBeforeConnect.data], [403, { error: 'access-denied' }])
  assert.equal(srv.calls.length, callsBefore)

  // 2. Removed after socket call but before HTTP reply -> 403, reply withheld!
  hookBeforeReply = async url => {
    if (url === '/api/games/choose') {
      const r = await f.post('/api/devices/remove', { id: owner2.id }, owner.browser)
      assert.equal(r.status, 200)
    }
  }
  const deniedBeforeReply = await f.post('/api/games/choose', { game: 'draw' }, owner2.browser)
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
  srv.setHandler(() => true)
  const hungGet = await f.http('/api/games', { cookie: owner.browser })
  assert.equal(hungGet.status, 200)
  assert.equal(hungGet.data.configured, true)
  assert.equal(hungGet.data.available, false)

  const chooseCallsBefore = srv.calls.filter(c => c.path === '/choose').length
  const hungPost = await f.post('/api/games/choose', { game: 'draw' }, owner.browser)
  assert.deepEqual([hungPost.status, hungPost.data], [503, { error: 'games-unavailable' }])
  assert.equal(srv.calls.filter(c => c.path === '/choose').length, chooseCallsBefore + 1)

  // 2. Exact 8192-byte JSON succeeds; 8193-byte and 9 KiB (both Content-Length and chunked) are rejected with 503.
  const baseJson = JSON.stringify(fakeGames().state())
  const exact8k = baseJson + ' '.repeat(MAX_RESPONSE_BYTES - Buffer.byteLength(baseJson, 'utf8'))
  assert.equal(Buffer.byteLength(exact8k, 'utf8'), MAX_RESPONSE_BYTES)
  srv.setHandler((_entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(exact8k, 'utf8') })
    res.end(exact8k)
    return true
  })
  const ok8k = await f.post('/api/games/choose', { game: 'match' }, owner.browser)
  assert.equal(ok8k.status, 200)

  const over9k = baseJson + ' '.repeat(9216 - Buffer.byteLength(baseJson, 'utf8'))
  srv.setHandler((_entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(over9k, 'utf8') })
    res.end(over9k)
    return true
  })
  assert.deepEqual(
    (await f.post('/api/games/choose', { game: 'match' }, owner.browser)).status,
    503
  )

  // Chunked 9 KiB without Content-Length header.
  srv.setHandler((_entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' })
    res.write(over9k.slice(0, 5000))
    res.end(over9k.slice(5000))
    return true
  })
  assert.deepEqual(
    (await f.post('/api/games/choose', { game: 'match' }, owner.browser)).status,
    503
  )

  // 3. Extra keys (room code leaked), invalid JSON, wrong content-type -> 503.
  srv.setHandler((_entry, res) => { sendJson(res, 200, { ...fakeGames().state(), code: 'BCFG' }); return true })
  assert.equal((await f.post('/api/games/choose', { game: 'match' }, owner.browser)).status, 503)

  srv.setHandler((_entry, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('not-json')
    return true
  })
  assert.equal((await f.post('/api/games/choose', { game: 'match' }, owner.browser)).status, 503)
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

  const goA = await f.post('/api/games/tv/go', { ticket: askA.data.ticket.id }, owner.browser)
  assert.equal(goA.status, 200)
  assert.equal(goA.data.result.outcome, 'working')
  assert.equal(tvSock.sends, 1)

  const goB = await f.post('/api/games/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goB.status, 200)
  assert.equal(goB.data.result.outcome, 'busy')
  assert.equal(tvSock.sends, 1)

  tvSock.completeLast('opened', { on: 'game', live: false, game: 'on' })
  const goBLate = await f.post('/api/games/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goBLate.status, 200)
  assert.equal(goBLate.data.result.outcome, 'expired')
  assert.equal(tvSock.sends, 1)
})

test('“Start games” alone sees the TV, brings it back from an app and opens a game, and sends nothing else', async t => {
  const config = gamesConfiguration()
  const [starter, both] = [actor(), { ...actor(), rights: 'tv games' }]
  await seed(config, { member: starter, member2: both })
  const tvSock = await createExtendedFakeTvSocket(config.statusDir, { initialState: {
    reading: { on: 'app', app: 'Netflix', age: 50 }, live: false, busy: false, actions: ['return', 'game', ...TV_APPS], pause: null, last: null, game: 'ready'
  } })
  t.after(() => tvSock.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const post = (path, body = {}, who = starter) => f.post(path, body, who.browser)

  const seen = await f.http('/api/games/tv', { cookie: starter.browser })
  assert.deepEqual([seen.status, seen.data.state.reading.app], [200, 'Netflix'])
  for (const [path, body] of [['/api/tv/open', { app: 'YouTube' }], ['/api/tv/return'], ['/api/tv/go', { ticket: '0'.repeat(32) }], ['/api/tv/pause', { minutes: 15 }]]) {
    assert.equal((await post(path, body)).status, 403, path)
  }

  const back = (await post('/api/games/tv/return')).data.ticket
  assert.deepEqual([back.what, back.question], ['return', true])
  assert.equal((await post('/api/games/tv/go', { ticket: back.id }, both)).status, 404, "somebody else's ticket")
  assert.equal(tvSock.sends, 0)
  assert.equal((await post('/api/games/tv/go', { ticket: back.id })).data.result.outcome, 'working')
  tvSock.completeLast('throughHome', { on: 'hafaTV', live: true })
  const game = (await post('/api/tv/game')).data.ticket
  assert.equal((await post('/api/games/tv/go', { ticket: game.id })).data.result.outcome, 'working')
  assert.equal(tvSock.sends, 2)
  tvSock.completeLast('opened', { on: 'hafaTV', live: true })

  // An app's ticket goes only where the switch for the TV is asked for.
  const app = (await post('/api/tv/open', { app: 'YouTube' }, both)).data.ticket
  const wrong = await post('/api/games/tv/go', { ticket: app.id }, both)
  assert.deepEqual([wrong.status, wrong.data], [404, { error: 'invalid-ticket' }])
  assert.equal(tvSock.sends, 2)
  assert.equal((await post('/api/tv/go', { ticket: app.id }, both)).status, 200)
  assert.equal(tvSock.sends, 3)
})

test('repeating a change with its number, or its TV ticket with another one, does it once', async t => {
  const config = gamesConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const tvSock = await createExtendedFakeTvSocket(config.statusDir)
  t.after(() => tvSock.close())
  const gamesSock = await createFakeGameServer(config.gamesDir)
  t.after(() => gamesSock.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)
  const number = () => randomBytes(16).toString('hex')
  const send = (path, body, change) => f.post(path, body, owner.browser, { 'Hafa-Change': change })

  // Asking again with the same number gives the same ticket, so there's only one that can be sent.
  const asking = number()
  const [first, second] = await Promise.all([send('/api/tv/game', {}, asking), send('/api/tv/game', {}, asking)])
  const ticket = first.data.ticket.id
  assert.equal(second.data.ticket.id, ticket)
  const going = number()
  const replies = [
    ...await Promise.all([send('/api/tv/go', { ticket }, going), send('/api/tv/go', { ticket }, going)]),
    await send('/api/tv/go', { ticket }, number())
  ]
  for (const { status, data } of replies) assert.deepEqual([status, data.result.id, data.result.outcome], [200, ticket, 'working'])
  assert.equal(tvSock.sends, 1)

  // The game server did it and its answer got lost. The repeat gets that answer, and the game server hears nothing more.
  const room = gamesSock.games.openRoom([player(1), player(2)])
  const removes = () => gamesSock.calls.filter(call => call.path === '/remove').length
  gamesSock.setHandler((entry, res) => {
    if (entry.path !== '/remove') return false
    gamesSock.games.handle('remove', entry.body)
    res.destroy()
    return true
  })
  const removing = number()
  for (let i = 0; i < 2; i++) {
    const reply = await send('/api/games/remove', { room: room.id, playerId: 'p2' }, removing)
    assert.deepEqual([reply.status, reply.data], [503, { error: 'games-unavailable' }])
  }
  assert.equal(removes(), 1)
  assert.deepEqual(room.players.map(item => item.id), ['p1'])
})

test('games.mjs enforces max 4 concurrent connections and reserves a slot for state reads', async t => {
  const config = gamesConfiguration()
  const srv = await createFakeGameServer(config.gamesDir)
  t.after(() => srv.close())
  const held = []
  srv.setHandler((entry, res) => {
    if (entry.path !== '/choose') return false
    held.push(() => sendJson(res, 200, srv.games.state()))
    return true
  })
  const clientCap = createGamesClient(config, { commandTimeoutMs: 1000, maxConnections: 4 })
  t.after(() => clientCap.close())

  // 3 concurrent writes take the 3 action slots; 4th is refused while 1 slot stays reserved for GET /state.
  const p1 = clientCap.send('choose', { game: 'draw' })
  const p2 = clientCap.send('choose', { game: 'sumo' })
  const p3 = clientCap.send('choose', { game: 'year' })
  for (let i = 0; i < 40 && held.length < 3; i++) await delay(5)
  assert.equal(held.length, 3)

  await assert.rejects(() => clientCap.send('choose', { game: 'photo' }), { status: 503, message: 'games-unavailable' })
  const st = await clientCap.readState()
  assert.equal(st.available, true)

  for (const release of held) release()
  await Promise.all([p1, p2, p3])
})

test("the games' pictures are served as they are in the repo, and only plain drawings are", async t => {
  const control = await startControl(gamesConfiguration())
  t.after(() => control.close())
  const f = client(control)
  const icons = readGameIcons()
  for (const { id } of fakeGames().list) assert.ok(icons.has(id), id)
  for (const [id, bytes] of icons) {
    const reply = await f.http(`/game-icons/${id}.svg`)
    assert.deepEqual([reply.status, reply.headers['content-type'], reply.text],
      [200, 'image/svg+xml; charset=utf-8', bytes.toString()])
  }
  for (const path of ['/game-icons/', '/game-icons/chess.svg', '/game-icons/../control.js', '/game-icons/%2e%2e/control.js']) {
    assert.equal((await f.http(path)).status, 404, path)
  }

  const dir = join(root, 'icons-' + (++fixtureIndex))
  mkdirSync(dir)
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g fill="#fff"><path d="M0 0"/></g></svg>\n'
  const files = {
    'good.svg': drawing,
    'script.svg': drawing.replace('<path d="M0 0"/>', '<script>alert(1)</script>'),
    'handler.svg': drawing.replace('<path', '<path onload="alert(1)"'),
    'root-handler.svg': drawing.replace('viewBox', 'onload="alert(1)" viewBox'),
    'link.svg': drawing.replace('<path', '<path href="https://example.test/"'),
    'root-link.svg': drawing.replace('viewBox', 'href="https://example.test/" viewBox'),
    'root-xlink.svg': drawing.replace('viewBox', 'xlink:href="https://example.test/" viewBox'),
    'outside.svg': drawing.replace('#fff', 'url(https://example.test/)'),
    'style.svg': drawing.replace('fill=', 'style='),
    'text.svg': drawing.replace('<path', 'words<path'),
    'doctype.svg': '<!DOCTYPE svg [<!ENTITY a "b">]>' + drawing,
    'large.svg': drawing.replace('M0 0', 'M0 0'.repeat(20_000)),
    'UPPER.svg': drawing,
    'page.html': drawing
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  symlinkSync(join(dir, 'good.svg'), join(dir, 'linked.svg'))
  mkdirSync(join(dir, 'folder.svg'))
  const none = join(dir, 'missing')
  assert.deepEqual([...readGameIcons(dir, none).keys()], ['good'])
  assert.equal(readGameIcons(none, none).size, 0)

  // Every game in the repo has one that can be shown.
  for (const id of readdirSync(GAMES_DIR, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)) {
    assert.ok(isPlainDrawing(readFileSync(join(GAMES_DIR, id, 'icon.svg'))), id)
  }

  // A game's own picture, the one on the TV and the play page, goes before one drawn for the shelf.
  const games = join(dir, 'games')
  for (const [id, text] of [['reef', drawing], ['good', drawing.replace('#fff', '#000')], ['odd', files['script.svg']], ['Shout', drawing]]) {
    mkdirSync(join(games, id), { recursive: true })
    writeFileSync(join(games, id, 'icon.svg'), text)
  }
  const both = readGameIcons(dir, games)
  assert.deepEqual([...both.keys()], ['good', 'reef'])
  assert.equal(both.get('good').toString(), drawing.replace('#fff', '#000'))
  const own = readGameIcons()
  for (const id of readdirSync(GAMES_DIR, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)) {
    assert.equal(own.get(id).toString(), readFileSync(join(GAMES_DIR, id, 'icon.svg'), 'utf8'), id)
  }
})

// ---- Family off island

async function farHouse(t, options = {}) {
  const { far = fakeFar(), settings, ...more } = options
  const config = gamesConfiguration(settings)
  const [owner, second, member] = [actor(), actor(), actor()]
  const other = { ...actor(), rights: 'photos' }
  await seed(config, { owner, secondOwner: second, member, member2: other })
  const srv = await createFakeGameServer(config.gamesDir, { passes: [], far })
  t.after(() => srv.close())
  const lines = []
  const control = await startControl(config, { gamesOptions: { pollMs: 1 }, report: line => lines.push(String(line)), ...more })
  t.after(() => control.close())
  const f = client(control)
  return {
    config, srv, far, f, control, lines, owner, second, member, other,
    look: async who => {
      await delay(5)
      return f.http('/api/games/far', { cookie: who.browser })
    },
    post: (command, body, who, headers) => f.post('/api/games/far/' + command, body, who.browser, headers)
  }
}

const farPosts = [['open', { names: true }], ['close', {}], ['new-link', {}], ['names', { show: true }], ['let-in', { id: 'g1' }], ['remove', { id: 'g1' }], ['link', {}]]

test('off island: the family hears that it is open and until when, and nothing else in any state', async t => {
  const { far, f, srv, control, config, lines, owner, member, other, look, post } = await farHouse(t)
  const states = [
    () => {}, () => { far.at.phase = 'opening' }, () => { far.at.phase = 'waiting' }, () => far.opens(),
    () => far.knock({ name: 'Secretname', place: 'Secretplace', zone: 'Asia/Tokyo' }), () => far.knock({ name: 'Secretname' }), () => far.knock({ name: 'Secretname' }),
    () => far.letIn('g1'), () => { far.at.names = true }, () => far.line(false), () => far.line(true), () => far.ends('no-line')
  ]
  for (const next of states) {
    next()
    const { status, data, text } = await look(member)
    assert.equal(status, 200)
    assert.deepEqual(Object.keys(data), ['phase', 'msLeft'])
    assert.equal(data.phase, far.at.phase)
    assert.doesNotMatch(text, /Secret|Tokyo|#|play\.example|g1/)
    // Not anywhere else they can ask either.
    for (const path of ['/api/games', '/api/games/room', '/api/session', '/api/now']) {
      assert.doesNotMatch((await f.http(path, { cookie: member.browser })).text, /Secret|Tokyo|play\.example/, path)
    }
    // Every button is refused, and nothing of it reaches the game server.
    const before = srv.calls.length
    for (const [command, body] of farPosts) {
      for (const who of [member, other]) {
        const refused = await post(command, body, who)
        assert.deepEqual([refused.status, refused.data], [403, { error: 'access-denied' }], command)
      }
      assert.equal((await f.post('/api/games/far/' + command, body)).status, 403, command + ' signed out')
    }
    assert.equal(srv.calls.slice(before).filter(call => call.method === 'POST').length, 0)
    assert.equal((await look(other)).status, 403, 'without Games there is nothing to hear')
  }
  assert.equal((await f.http('/api/games/far')).status, 403)
  // What an owner does is in the log, without who it was about and without the link.
  far.opens()
  const id = far.knock({ name: 'Secretname', place: 'Secretplace' })
  assert.equal((await post('let-in', { id }, owner)).status, 200)
  const { link } = (await post('link', {}, owner)).data
  assert.match(link, /^https:\/\/play\.example\.test\/#[0-9a-f]{32}$/)
  await control.close()
  const kept = readFileSync(join(config.state, 'control.sqlite')).toString('latin1') + lines.join('\n')
  for (const word of ['Secret', 'play.example', link.slice(-32)]) assert.ok(!kept.includes(word), word)
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(db.prepare("SELECT action FROM events WHERE action LIKE 'games-far-%'").all().map(row => row.action), ['games-far-let-in'])
})

test('off island: whoever can manage opens it, gets the link, lets people in and out, and closes it', async t => {
  const { far, owner, second, look, post } = await farHouse(t)
  const closed = { phase: 'closed', msLeft: null, names: false, hasLink: false, linkNo: 0, noLinkMs: null, doorIsFull: false, knocks: [], guests: [], ended: null }
  assert.deepEqual((await look(owner)).data, closed)
  const opened = await post('open', { names: false }, owner)
  assert.deepEqual([opened.status, opened.data.phase, opened.data.hasLink, opened.data.linkNo], [200, 'open', true, 1])
  assert.doesNotMatch(opened.text, /play\.example/, 'the link is no part of the state')
  assert.deepEqual((await post('open', { names: false }, second)).data, { error: 'already' })
  const first = (await post('link', {}, second)).data.link
  assert.equal(first, far.at.link)

  const [a, b] = [far.knock({ name: 'Isa' }), far.knock({ name: 'Bea', place: null, zone: null })]
  const inside = await post('let-in', { id: a }, owner)
  assert.deepEqual([inside.data.knocks.map(({ name }) => name), inside.data.guests.map(({ name }) => name)], [['Bea'], ['Isa']])
  assert.deepEqual((await post('let-in', { id: a }, second)).data, { error: 'unknown' }, 'somebody else was quicker')
  assert.deepEqual((await post('remove', { id: b }, second)).data.knocks, [])
  assert.equal((await post('link', {}, owner)).data.link, first, 'Not now leaves the link as it is')
  const out = await post('remove', { id: a }, owner)
  assert.deepEqual([out.data.guests, out.data.linkNo], [[], 2])
  const next = (await post('link', {}, owner)).data.link
  assert.notEqual(next, first)
  assert.equal((await post('names', { show: true }, owner)).data.names, true)
  assert.equal((await post('new-link', {}, owner)).data.linkNo, 3)

  far.at.guests = [1, 2, 3, 4].map(n => ({ id: 'x' + n, name: 'Guest', place: null, zone: null, playerId: 'p' + n, line: true }))
  assert.deepEqual((await post('let-in', { id: far.knock() }, owner)).data, { error: 'full' })
  assert.deepEqual([(await post('close', {}, owner)).data.phase, (await look(second)).data.ended], ['closed', 'owner'])
  assert.deepEqual((await post('link', {}, owner)).data, { error: 'not-now' })
  assert.deepEqual((await post('new-link', {}, owner)).data, { error: 'not-now' })
  for (const [command, body] of farPosts) {
    for (const bad of [{ ...body, extra: 1 }, ...Object.keys(body).flatMap(key => [{}, { [key]: 1 }, { [key]: '../x' }])]) {
      const { status, data } = await post(command, bad, owner)
      assert.deepEqual([status, data], [400, { error: 'invalid-request' }], command + JSON.stringify(bad))
    }
    assert.equal((await post(command, body, owner, { Origin: 'https://evil.test' })).status, 403)
  }
})

test('off island: a right that goes meanwhile takes the answer along, and a repeat does nothing twice', async t => {
  let meanwhile = null
  const { far, f, owner, second, look, post } = await farHouse(t, { beforeReply: async url => {
    if (!url.startsWith('/api/games/far')) return
    const run = meanwhile
    meanwhile = null
    await run?.()
  } })
  far.opens()
  const id = far.knock({ name: 'Secretname' })
  const role = async word => assert.equal((await f.post('/api/devices/role', { id: second.id, role: word }, owner.browser)).status, 200)
  meanwhile = () => role('member')
  const late = await look(second)
  assert.doesNotMatch(late.text, /Secret/)
  await role('owner')
  meanwhile = () => role('member')
  const refused = await post('link', {}, second)
  assert.deepEqual([refused.status, refused.data], [403, { error: 'access-denied' }])

  const number = { 'Hafa-Change': 'c'.repeat(32) }
  const first = await post('let-in', { id }, owner, number)
  const again = await post('let-in', { id }, owner, number)
  assert.deepEqual([again.status, again.data], [200, first.data], 'a lost answer comes again, and is no “somebody else was quicker”')
})

test('off island: a house without it is off, also with an older game server, and nothing that answers wrong gets through', async t => {
  for (const far of [null, undefined]) {
    const house = await farHouse(t, { far })
    if (far === undefined) house.srv.setHandler(({ path }, res) => path.startsWith('/far') && (sendJson(res, 400, { error: 'bad-request' }), true))
    for (const who of [house.owner, house.member]) assert.deepEqual((await house.look(who)).data, { phase: 'off', msLeft: null })
  }
  const good = { phase: 'open', msLeft: 1, names: false, hasLink: true, linkNo: 1, noLinkMs: null, doorIsFull: false, knocks: [], guests: [], ended: null }
  const somebody = { id: 'g1', name: 'Isa', place: null, zone: null, playerId: null, line: true }
  assert.deepEqual(parseFar(good), good)
  for (const bad of [null, {}, { ...good, link: 'x' }, { ...good, phase: 'broken' }, { ...good, msLeft: -1 }, { ...good, names: 1 }, { ...good, ended: 'x' }, { ...good, linkNo: '1' },
    { ...good, knocks: [somebody, somebody] }, { ...good, knocks: [{ ...somebody, id: '../x' }] }, { ...good, guests: [{ ...somebody, name: 3 }] }, { ...good, guests: [{ ...somebody, more: 1 }] },
    { ...good, knocks: Array.from({ length: 17 }, (_, n) => ({ ...somebody, id: 'g' + n })) }]) assert.throws(() => parseFar(bad), undefined, JSON.stringify(bad))
  const odd = parseFar({ ...good, knocks: [{ ...somebody, name: '\u202eI\u0000sa\n<b>', place: '\u2066 \u2069', zone: '../../etc' }] }).knocks[0]
  assert.deepEqual([odd.name, odd.place, odd.zone], ['Isa<b>', null, null])

  const { srv, far, look, post, owner } = await farHouse(t)
  far.opens()
  srv.setHandler(({ path }, res) => path === '/far/link' && (sendJson(res, 200, { link: 7 }), true))
  assert.deepEqual([(await post('link', {}, owner)).status, (await look(owner)).status], [503, 200])
  srv.setHandler(({ path }, res) => path === '/far' && (sendJson(res, 200, { phase: 'open' }), true))
  await delay(10)
  assert.equal((await look(owner)).data.phase, 'open', 'what was heard last stays for a few seconds')
})

test('off island: with an evening open the games answer as ever, with a reason for those that wait', () => {
  const state = fakeGames().state()
  Object.assign(state.games.find(game => game.id === 'photo'), { ok: false, why: 'far' })
  assert.equal(parseGameState(state).games.find(game => game.id === 'photo').why, 'far')
  assert.deepEqual(parseGameRefusal({ error: 'needs-far' }), { error: 'needs-far' })
  assert.deepEqual(parseGameRefusal({ error: 'full' }), { error: 'not-now' })
})

test('off island: a link leads to the messenger of this server\'s own settings, and nowhere else', async t => {
  for (const good of ['https://play.example.test', 'https://a-b.c1.test', 'http://127.0.0.1:8787']) assert.equal(messengerOrigin(good), good)
  for (const bad of [undefined, null, 7, '', 'play.example.test', 'http://play.example.test', 'http://localhost:8787', 'http://127.0.0.1', 'http://127.0.0.1:80', 'http://127.0.0.1:99999',
    'https://play.example.test/', 'https://play.example.test:444', 'https://Play.example.test', 'https://me@play.example.test', 'https://localhost', 'https://play..test', 'https://play.example.test#x',
    'https://play.example.test\n']) assert.equal(messengerOrigin(bad), null, String(bad))

  const { srv, far, look, post, owner, member, lines } = await farHouse(t)
  far.opens()
  const signs = '#' + 'a'.repeat(32)
  const says = link => srv.setHandler(({ path }, res) => path === '/far/link' && (sendJson(res, 200, { link }), true))
  const word = () => lines.filter(line => line === 'controlWrongMessenger').length
  for (const link of ['https://evil.test/' + signs, 'https://play.example.test.evil.test/' + signs, 'https://x@play.example.test/' + signs, 'https://play.example.test:444/' + signs,
    'http://play.example.test/' + signs, 'http://127.0.0.1:8787/' + signs, 'https://play.example.test/x' + signs, 'https://play.example.test/?x' + signs, 'javascript:alert(1)//' + signs,
    'https://play.example.test/', 'https://play.example.test/#', 'https://play.example.test/#undefined', 'https://play.example.test/#a' + 'a'.repeat(32)]) {
    says(link)
    const { status, data } = await post('link', {}, owner)
    assert.deepEqual([status, data, (await look(owner)).status], [503, { error: 'wrong-messenger' }, 200], link)
  }
  assert.equal(word(), 1, 'one word, however often a page asks')
  assert.doesNotMatch(lines.join(), /evil/)
  says('https://play.example.test/' + signs)
  assert.equal((await post('link', {}, owner)).data.link, 'https://play.example.test/' + signs)
  says('https://evil.test/' + signs)
  await post('link', {}, owner)
  assert.equal(word(), 2, 'and again when it goes wrong again')

  // Without the setting there's no evening, whatever the game server says, and it isn't even asked.
  const none = await farHouse(t, { settings: { gamesMessenger: undefined } })
  none.far.opens()
  for (const who of [none.owner, none.member]) assert.deepEqual((await none.look(who)).data, { phase: 'off', msLeft: null })
  for (const [command, body] of farPosts) {
    const { status, data } = await none.post(command, body, none.owner)
    assert.deepEqual([status, data], [409, { error: 'not-set-up' }], command)
  }
  assert.equal(none.srv.calls.filter(({ path }) => path.startsWith('/far')).length, 0)
  assert.equal((await look(member)).data.phase, 'open')
})

// ---- The house's camera

// The part of the game server's answers that's about the camera (games/control-link.mjs).
function fakeCamera(srv) {
  const at = { off: false, rev: null, name: null, doing: null, wanted: false }
  const code = 'aB3_-' + 'x'.repeat(7)
  srv.setHandler(({ method, path }, res) => {
    if (!path.startsWith('/camera')) return false
    if (path === '/camera/remove') Object.assign(at, { rev: null, name: null, doing: null })
    if (path !== '/camera/code' && method !== (path === '/camera' ? 'GET' : 'POST')) return false
    sendJson(res, 200, path === '/camera/code' ? { code } : at)
    return true
  })
  return { at, code }
}

test('the camera: whoever may run games sees, adds and removes it, and nobody else reaches the game server', async t => {
  const { srv, f, control, config, owner, member, other, lines } = await farHouse(t)
  const { at, code } = fakeCamera(srv)
  const look = who => delay(5).then(() => f.http('/api/games/camera', { cookie: who.browser }))
  const post = (command, body, who, headers) => f.post('/api/games/camera/' + command, body, who.browser, headers)
  const { url: page, ...nobody } = (await look(member)).data
  assert.deepEqual(nobody, { off: false, rev: null, name: null, doing: null, wanted: false })
  const { url } = (await post('code', { of: null }, member)).data
  assert.match(url, /^https:\/\/[^/]+\/camera#/)
  assert.equal(url, page + '#' + code)
  Object.assign(at, { rev: 'iPad-1_a', name: 'iPad', doing: 'ready' })
  assert.deepEqual((await look(owner)).data, { off: false, rev: 'iPad-1_a', name: 'iPad', doing: 'ready', wanted: false, url: page })

  const posted = () => srv.calls.filter(({ method, path }) => method === 'POST' && path.startsWith('/camera')).length
  const before = posted()
  for (const who of [other, { browser: undefined }]) {
    assert.equal((await look(who)).status, 403)
    for (const command of ['code', 'remove']) assert.equal((await post(command, { of: null }, who)).status, 403, command)
  }
  for (const command of ['code', 'remove']) {
    for (const body of [{}, { of: 'x' }, { of: null, extra: 1 }]) assert.equal((await post(command, body, member)).status, 400, command)
    assert.equal((await post(command, { of: null }, member, { Origin: 'https://evil.test' })).status, 403, command)
  }
  assert.equal(posted(), before)

  // Which one they mean goes along, and why not comes back.
  for (const error of ['changed', 'not-saved']) {
    srv.setHandler(({ path }, res) => path.startsWith('/camera') && (sendJson(res, 409, { error }), true))
    for (const command of ['code', 'remove']) {
      const { status, data } = await post(command, { of: 'iPad-1_a' }, member)
      assert.deepEqual([status, data.error], [409, error], command)
      assert.deepEqual(srv.calls.findLast(({ method }) => method === 'POST').body, { of: 'iPad-1_a' })
    }
  }
  fakeCamera(srv)
  assert.deepEqual((await post('remove', { of: 'iPad-1_a' }, member)).data, { ...nobody, url: page })
  // Who removed it is in the log. The code is nowhere.
  await control.close()
  const kept = readFileSync(join(config.state, 'control.sqlite')).toString('latin1') + lines.join('\n')
  assert.ok(!kept.includes(code))
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(db.prepare("SELECT action FROM events WHERE action LIKE 'games-camera%'").all().map(row => row.action), Array(3).fill('games-camera-remove'))
})

test('the camera: an older game server has none, a house without games neither, and a wrong answer never gets through', async t => {
  const { srv, f, member } = await farHouse(t)
  const look = () => delay(5).then(() => f.http('/api/games/camera', { cookie: member.browser }))
  srv.setHandler(({ path }, res) => path.startsWith('/camera') && (sendJson(res, 400, { error: 'bad-request' }), true))
  assert.deepEqual([(await look()).status, (await look()).data], [200, { off: true }])
  const none = createGamesClient({})
  t.after(() => none.close())
  assert.deepEqual(await none.readCamera(), { off: true })

  const good = { off: false, rev: 'iPad-1_a', name: 'iPad', doing: 'on', wanted: true }
  assert.deepEqual([parseCamera(good), parseCamera({ off: true })], [good, { off: true }])
  for (const bad of [null, {}, { ...good, name: 'Somebody\u2019s iPad' }, { ...good, doing: 'x' }, { ...good, name: null }, { ...good, rev: null }, { ...good, rev: 'no' }, { ...good, doing: null }, { ...good, digest: 'x' }, { ...good, off: 0 }, { ...good, wanted: 1 }]) {
    assert.throws(() => parseCamera(bad), undefined, JSON.stringify(bad))
  }
  for (const code of [7, '', 'short', '"><script>12', 'a'.repeat(13)]) {
    srv.setHandler(({ path }, res) => path === '/camera/code' && (sendJson(res, 200, { code }), true))
    assert.equal((await f.post('/api/games/camera/code', { of: null }, member.browser)).status, 503, String(code))
  }
})

// ---- The people of the house

test('the people of the house: whoever may run games sees them and says who is in, nobody else does, and no name is written down', async t => {
  const { srv, f, control, config, owner, member, other, lines } = await farHouse(t)
  const kai = { person: 'h0', name: 'Kaimana', avatar: 'avatar-01', colorSlot: 0, little: false, in: true, last: false }
  const at = { off: false, people: [kai], guests: ['g0'], medals: true }
  srv.setHandler(({ path }, res) => path.startsWith('/people') && (sendJson(res, 200, at), true))
  const look = who => delay(5).then(() => f.http('/api/games/people', { cookie: who.browser }))
  const post = (command, body, who, headers) => f.post('/api/games/people/' + command, body, who.browser, headers)
  for (const who of [owner, member]) assert.deepEqual((await look(who)).data, at)
  const commands = {
    in: { person: 'h0' }, out: { person: 'g0' }, guest: {}, add: { name: 'Leilani', little: true },
    change: { person: 'h0', name: 'Leilani', avatar: 'avatar-02', little: false }, remove: { person: 'h0' }, medals: { on: false },
  }
  const posted = () => srv.calls.filter(({ method, path }) => method === 'POST' && path.startsWith('/people')).length
  for (const [command, body] of Object.entries(commands)) {
    const before = posted()
    for (const who of [other, { browser: undefined }]) assert.equal((await post(command, body, who)).status, 403, command)
    assert.equal((await post(command, body, member, { Origin: 'https://evil.test' })).status, 403, command)
    assert.equal((await post(command, { ...body, extra: 1 }, member)).status, 400, command)
    assert.equal(posted(), before)
    assert.deepEqual((await post(command, body, member)).data, at, command)
    assert.deepEqual(srv.calls.findLast(({ method }) => method === 'POST').body, body)
  }
  assert.equal((await look(other)).status, 403)
  for (const error of ['room-full', 'house-full', 'bad-person', 'name-taken', 'unknown-person', 'not-saved']) {
    srv.setHandler(({ path }, res) => path.startsWith('/people') && (sendJson(res, 409, { error }), true))
    const { status, data } = await post('add', commands.add, member)
    assert.deepEqual([status, data.error], [409, error])
  }
  await control.close()
  const kept = readFileSync(join(config.state, 'control.sqlite')).toString('latin1') + lines.join('\n')
  for (const name of ['Kaimana', 'Leilani']) assert.ok(!kept.includes(name), name)
})

test('the people of the house: an older game server has none, and a wrong answer never gets through', async t => {
  const { srv, f, member } = await farHouse(t)
  const look = () => delay(5).then(() => f.http('/api/games/people', { cookie: member.browser }))
  srv.setHandler(({ path }, res) => path.startsWith('/people') && (sendJson(res, 400, { error: 'bad-request' }), true))
  assert.deepEqual((await look()).data, { off: true })
  const kai = { person: 'h0', name: 'Kai', avatar: 'avatar-01', colorSlot: 0, little: false, in: true, last: false }
  srv.setHandler(({ path }, res) => path.startsWith('/people') && (sendJson(res, 200, { off: false, people: [kai], guests: [] }), true))
  assert.equal((await f.post('/api/games/people/guest', {}, member.browser)).data.medals, null, 'one that counts no medals')
  for (const wrong of [{}, { off: false }, { off: false, people: [{ ...kai, person: 'x' }], guests: [] }, { off: false, people: [{ ...kai, secret: 1 }], guests: [] },
    { off: false, people: [], guests: [], medals: 1 }, { off: false, people: [], guests: ['h0'] }, { off: false, people: [kai, kai], guests: [] }]) {
    srv.setHandler(({ path }, res) => path.startsWith('/people') && (sendJson(res, 200, wrong), true))
    const { status, data } = await f.post('/api/games/people/guest', {}, member.browser)
    assert.ok(status >= 500 && !JSON.stringify(data).includes('Kai'), JSON.stringify(wrong))
  }
})
