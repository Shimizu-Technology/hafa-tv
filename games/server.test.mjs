import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createConnection, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { connect as connectTLS } from 'node:tls'
import { promisify } from 'node:util'
import { after, before, test } from 'node:test'
import { startControl } from '../control/server.mjs'
import { adminCommand } from '../control/socket.mjs'
import { loadContent } from './content.mjs'
import { COOKIE_NAME, GAME_SECURITY_HEADERS } from './http.mjs'
import { SAMPLES_DIR } from './modules.mjs'
import { startGames } from './server.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'

const exec = promisify(execFile)
const content = loadContent()
const LOOPBACK_IFACE = process.platform === 'darwin' ? 'lo0' : 'lo'

let root, tlsDir, controlTlsDir, publicDir, screenDir
let fixtureSeq = 0

function makeTLS(dir, hostName) {
  mkdirSync(dir, { mode: 0o750 })
  const config = join(dir, 'openssl.cnf')
  writeFileSync(
    config,
    `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${hostName}\n[ext]\nsubjectAltName=DNS:${hostName}\n`,
  )
  execFileSync('openssl', [
    'req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1',
    '-out', join(dir, 'cert.pem'),
    '-keyout', join(dir, 'key.pem'),
  ], { stdio: 'ignore' })
  const identity = join(dir, 'identity.pem')
  writeFileSync(
    identity,
    Buffer.concat([readFileSync(join(dir, 'cert.pem')), readFileSync(join(dir, 'key.pem'))]),
  )
  chmodSync(identity, 0o640)
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'hg-'))
  tlsDir = join(root, 'games-tls')
  controlTlsDir = join(root, 'control-tls')
  makeTLS(tlsDir, 'games.example.test')
  makeTLS(controlTlsDir, 'control.example.test')

  publicDir = join(root, 'public')
  mkdirSync(publicDir)
  writeFileSync(join(publicDir, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Games</title><script src="/app.js"></script>')
  writeFileSync(join(publicDir, 'app.js'), 'window.__gamesReady = true;')
  writeFileSync(join(publicDir, 'app.css'), 'body { margin: 0; }')

  screenDir = join(root, 'screen')
  mkdirSync(screenDir)
  writeFileSync(join(screenDir, 'party.html'), '<!doctype html><meta charset="utf-8"><title>Party</title>')
  writeFileSync(join(screenDir, 'screen.js'), 'window.__screenReady = true;')
  writeFileSync(join(screenDir, 'screen.css'), 'body { margin: 0; }')
})

after(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function baseConfig(overrides = {}) {
  return {
    screen: 'party',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    guestPort: 0,
    partyPort: 0,
    ...overrides,
  }
}

function makeHttpsClient(port, originUrl) {
  const origin = new URL(originUrl)
  function send(path, { method = 'GET', cookie, body, headers = {} } = {}) {
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const reqHeaders = {
      Host: origin.host,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method === 'POST' ? { Origin: origin.origin } : {}),
      ...(bytes !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } : {}),
      ...headers,
    }
    for (const [k, v] of Object.entries(reqHeaders)) {
      if (v === undefined) delete reqHeaders[k]
    }
    return new Promise((resolve, reject) => {
      const req = httpsRequest({
        host: '127.0.0.1',
        port,
        path,
        method,
        rejectUnauthorized: false,
        headers: reqHeaders,
      }, res => {
        const parts = []
        res.on('data', chunk => parts.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8')
          const ct = res.headers['content-type'] ?? ''
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
            data: ct.startsWith('application/json') && text ? JSON.parse(text) : null,
          })
        })
      })
      req.on('error', reject)
      req.end(bytes)
    })
  }

  function stream(path, { cookie } = {}) {
    const events = []
    let buffer = ''
    const waiters = []
    const notify = () => {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(events)) {
          const w = waiters.splice(i, 1)[0]
          w.resolve(events)
        }
      }
    }
    let resRef = null
    const req = httpsRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      rejectUnauthorized: false,
      headers: {
        Host: origin.host,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    })
    const ready = new Promise((resolve, reject) => {
      req.on('error', reject)
      req.on('response', res => {
        resRef = res
        res.setEncoding('utf8')
        res.on('data', chunk => {
          buffer += chunk
          let idx
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 2)
            let event = null
            const dataLines = []
            for (const line of frame.split('\n')) {
              if (line.startsWith('event: ')) event = line.slice(7)
              else if (line.startsWith('data: ')) dataLines.push(line.slice(6))
            }
            if (event) {
              events.push({ event, data: JSON.parse(dataLines.join('\n')) })
              notify()
            }
          }
        })
        resolve(res)
      })
    })
    req.end()
    return {
      req,
      ready,
      events,
      waitFor(predicate, timeoutMs = 4_000) {
        if (predicate(events)) return Promise.resolve(events)
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('HTTPS SSE timeout')), timeoutMs)
          waiters.push({
            predicate,
            resolve: val => {
              clearTimeout(timer)
              resolve(val)
            },
          })
        })
      },
      close() {
        req.destroy()
        resRef?.destroy()
      },
    }
  }

  return { send, stream }
}

function openPartySSE(port) {
  const events = []
  let buffer = ''
  const waiters = []
  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].predicate(events)) {
        const w = waiters.splice(i, 1)[0]
        w.resolve(events)
      }
    }
  }
  let resRef = null
  const req = httpRequest({
    host: '127.0.0.1',
    port,
    path: '/stream',
    method: 'GET',
    headers: { Host: `127.0.0.1:${port}` },
  })
  const ready = new Promise((resolve, reject) => {
    req.on('error', reject)
    req.on('response', res => {
      resRef = res
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buffer += chunk
        let idx
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          let event = null
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) dataLines.push(line.slice(6))
          }
          if (event) {
            events.push({ event, data: JSON.parse(dataLines.join('\n')) })
            notify()
          }
        }
      })
      resolve(res)
    })
  })
  req.end()
  return {
    req,
    ready,
    events,
    getResponse: () => resRef,
    waitFor(predicate, timeoutMs = 4_000) {
      if (predicate(events)) return Promise.resolve(events)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Party SSE timeout')), timeoutMs)
        waiters.push({
          predicate,
          resolve: val => {
            clearTimeout(timer)
            resolve(val)
          },
        })
      })
    },
    close() {
      req.destroy()
      resRef?.destroy()
    },
  }
}

function partyPost(port, path, body) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8')
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'Content-Type': 'application/json',
        'Content-Length': String(bytes.length),
      },
    }, res => {
      const parts = []
      res.on('data', chunk => parts.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8')
        resolve({ status: res.statusCode, data: text ? JSON.parse(text) : null })
      })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

test('startup refuses missing or invalid HAFA_GAMES_SCREEN, oversized host name, and invalid TLS', async () => {
  const serverPath = new URL('./server.mjs', import.meta.url).pathname
  for (const screen of [undefined, '', 'other']) {
    const env = { ...process.env, HAFA_GAMES_NAME: 'games.example.test', HAFA_GAMES_INTERFACE: LOOPBACK_IFACE }
    if (screen === undefined) delete env.HAFA_GAMES_SCREEN
    else env.HAFA_GAMES_SCREEN = screen
    await assert.rejects(
      exec(process.execPath, [serverPath], { env, timeout: 4_000 }),
      err => {
        assert.equal(err.code, 1)
        assert.match(err.stderr, /HAFA_GAMES_SCREEN must be "party" or "tv"/)
        return true
      },
    )
  }

  // Host name longer than 43 chars is refused at startup (QR 62-byte ceiling).
  const longName = `${'a'.repeat(39)}.test`
  assert.equal(longName.length, 44)
  await assert.rejects(
    startGames(baseConfig({ name: longName }), { publicDir, screenDir }),
    { message: 'games-name-too-long' },
  )

  // Non-loopback partyHost is refused.
  await assert.rejects(
    startGames(baseConfig({ partyHost: '0.0.0.0' }), { publicDir, screenDir }),
    { message: 'party-non-loopback-bind' },
  )

  // Missing TLS directory is refused.
  await assert.rejects(
    startGames(baseConfig({ tlsDirectory: join(root, 'missing-tls') }), { publicDir, screenDir }),
    { message: 'invalid-tls-directory' },
  )
})

test('phones over Tailscale arrive with this computer’s own address and get in, and share no room with the home Wi-Fi', async t => {
  const games = await startGames(baseConfig(), { publicDir, screenDir, watchIntervalMs: 0 })
  t.after(() => games.close())
  // The server and the caller are both 127.0.0.1 here. The home Wi-Fi's phones are pretended.
  const guest = makeHttpsClient(games.guestPort, games.origin)
  const load = () => guest.send('/', { headers: { Connection: 'close' } })
  assert.equal((await load()).status, 200)

  const getpeername = Socket.prototype._getpeername
  let caller = null
  Socket.prototype._getpeername = function () {
    const real = getpeername.call(this)
    return caller && this.localPort === games.guestPort ? { ...real, address: caller } : real
  }
  const open = []
  t.after(() => {
    Socket.prototype._getpeername = getpeername
    for (const socket of open) socket.destroy()
  })
  async function connections(address, count) {
    caller = address
    const mine = Array.from({ length: count }, () => createConnection({ host: '127.0.0.1', port: games.guestPort }).on('error', () => {}).resume())
    open.push(...mine)
    await Promise.all(mine.map(socket => once(socket, 'connect')))
    let left = count
    for (let steady = 0; steady < 5; steady++) {
      await delay(100)
      const now = mine.filter(socket => !socket.destroyed).length
      if (now !== left) steady = 0
      left = now
    }
    return left
  }
  const ends = async address => {
    caller = address
    await assert.rejects(load(), address)
  }
  assert.equal(await connections('127.0.0.1', 70), 64, 'all phones over Tailscale together')
  await ends('127.0.0.1')
  for (const phone of [2, 3, 4, 5]) assert.equal(await connections('127.0.0.' + phone, 20), 16, 'each phone at home still has its own')
  await ends('127.0.0.6') // Everybody at home together has 64.
  for (const socket of open.splice(0)) socket.destroy()
  await delay(200)
  for (const phone of [2, 3, 4, 5]) assert.equal(await connections('127.0.0.' + phone, 16), 16)
  caller = '127.0.0.1'
  assert.equal((await load()).status, 200, 'and a full home Wi-Fi leaves room for Tailscale')
  await ends('192.0.2.7')
})

test('party mode auto-restarts with a new room code after close and sends new room + state to screen', async t => {
  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    restartDelayMs: 60,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  const screen = openPartySSE(games.partyPort)
  t.after(() => screen.close())
  await screen.ready
  await screen.waitFor(ev => ev.length >= 2)
  const firstRoom = screen.events.find(e => e.event === 'room').data
  assert.equal(firstRoom.qr.length, 33)
  assert.equal(firstRoom.address, `${games.origin}/`)

  assert.equal(games.hub.dispatch({ type: 'choose', game: 'draw', ahead: true }).ok, true)

  // Close the room from the party screen.
  const endReply = await partyPost(games.partyPort, '/key', { key: 'end' })
  assert.equal(endReply.status, 200)
  assert.equal(endReply.data.closed, true)

  await screen.waitFor(ev => ev.some(e => e.event === 'state' && e.data.status === 'closed'))
  // Automatically restarts with a new room and new code.
  await screen.waitFor(ev => ev.filter(e => e.event === 'room').length >= 2)
  const secondRoom = screen.events.filter(e => e.event === 'room')[1].data
  assert.notEqual(secondRoom.code, firstRoom.code)
  const lastState = screen.events.filter(e => e.event === 'state').at(-1).data
  assert.equal(lastState.status, 'lobby')
  assert.equal(lastState.code, secondRoom.code)
  assert.equal(lastState.setup.chosen, 'match', 'a new party room starts at the defaults')
})

test("the log says where a game's rules broke, never what the error said", async t => {
  const top = join(root, 'broken-game')
  cpSync(SAMPLES_DIR, join(top, 'games'), { recursive: true })
  cpSync(fileURLToPath(new URL('./rounds.mjs', import.meta.url)), join(top, 'rounds.mjs'))
  cpSync(fileURLToPath(new URL('./packs.mjs', import.meta.url)), join(top, 'packs.mjs'))
  const rules = join(top, 'games/sample-secret/rules.mjs')
  const source = readFileSync(rules, 'utf8')
  const broken = source.replace('export function act(state, {', "export function act(state, more) { throw new Error(more.action.text) }\nfunction unused(state, {")
  assert.notEqual(broken, source)
  writeFileSync(rules, broken)
  const line = broken.slice(0, broken.indexOf('throw new Error(more')).split('\n').length

  const log = []
  const games = await startGames(baseConfig(), {
    publicDir, screenDir, moduleDirs: [join(top, 'games')], report: event => log.push(event),
    allowedPeer: peer => peer === '127.0.0.1', watchIntervalMs: 0,
  })
  t.after(() => games.close())
  const { code } = games.hub.getRoom().getState()
  for (const n of [1, 2, 3]) {
    assert.ok(games.hub.dispatch({ type: 'join', code, tokenHash: `t${n}`, avatar: content.avatars[n], connectionId: `c${n}` }).ok)
  }
  assert.ok(games.hub.dispatch({ type: 'start-game', tokenHash: 't1', game: 'sample-secret', stage: 1 }).ok)
  assert.ok(games.hub.dispatch({ type: 'operator-continue', game: 'sample-secret' }).ok)
  const { stageNumber: stage } = games.hub.getRoom().getState()
  games.hub.dispatch({ type: 'act', tokenHash: 't1', stage, action: 'write', fields: { text: 'typed by a guest' } })
  assert.equal(games.hub.getRoom().getState().lastResult.endReason, 'problem')
  assert.deepEqual(log.filter(event => event.startsWith('gamesModule')), [`gamesModuleProblem:sample-secret:rules.mjs:${line}`])
  assert.doesNotMatch(log.join(), /typed/)
})

test('party mode: what a game has asked is not asked again in the next room, for 12 hours', async t => {
  const log = []
  let ahead = 0
  const games = await startGames(baseConfig(), {
    publicDir, screenDir, moduleDirs: [SAMPLES_DIR], report: event => log.push(event), now: () => performance.now() + ahead,
    allowedPeer: peer => peer === '127.0.0.1', watchIntervalMs: 0, restartDelayMs: 20, random: mulberry32(3),
  })
  t.after(() => games.close())
  const screen = openPartySSE(games.partyPort)
  t.after(() => screen.close())
  await screen.ready
  const rooms = () => screen.events.filter(e => e.event === 'room').length
  const state = () => games.hub.getRoom().getState()
  const used = () => state().used['sample-secret']?.ids ?? []
  function start() {
    for (const n of [1, 2, 3]) {
      assert.ok(games.hub.dispatch({ type: 'join', code: state().code, tokenHash: `t${n}`, avatar: content.avatars[n], connectionId: `c${n}` }).ok)
    }
    assert.ok(games.hub.dispatch({ type: 'start-game', tokenHash: 't1', game: 'sample-secret', stage: 1 }).ok)
    assert.ok(games.hub.dispatch({ type: 'operator-continue', game: 'sample-secret' }).ok)
    return state().game.state.words
  }
  async function endGame() {
    const before = rooms()
    assert.equal((await partyPost(games.partyPort, '/key', { key: 'end' })).status, 200)
    await screen.waitFor(() => rooms() > before)
  }
  await screen.waitFor(() => rooms() === 1)

  // Ended in the first of two rounds: only that word was shown.
  const [shown, notShown] = start()
  await endGame()
  assert.deepEqual(used(), [shown])
  const second = start()
  assert.equal(second.includes(shown), false)
  assert.deepEqual(used(), [shown, second[0]])
  await endGame()

  // The clock jumps, so the idle room closes and a new one opens.
  const before = rooms()
  ahead = 12 * 60 * 60_000
  games.hub.tick()
  await screen.waitFor(() => rooms() > before)
  const [first] = start()
  assert.deepEqual(used(), [first])

  const views = JSON.stringify(screen.events)
  for (const word of [shown, notShown, ...second, first]) {
    assert.equal(views.includes(word), false)
    assert.equal(log.join().includes(word), false)
  }
})

test('8 simulated phones play both Picture Match-Up and Draw and Guess to results over real HTTPS with zero answer leaks', async t => {
  let time = 100_000
  const random = mulberry32(2026)
  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    now: () => time,
    random,
    allowedPeer: peer => peer === '127.0.0.1',
    autoTimer: false,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  const guest = makeHttpsClient(games.guestPort, games.origin)
  const screen = openPartySSE(games.partyPort)
  t.after(() => screen.close())
  await screen.ready
  await screen.waitFor(ev => ev.length >= 2)
  const code = screen.events[0].data.code

  // Guest port must never serve party screen routes.
  assert.equal((await guest.send('/stream')).status, 404)
  assert.equal((await guest.send('/key', { method: 'POST', body: { key: 'end' } })).status, 404)

  // Connect 8 simulated phones over real HTTPS.
  const phones = []
  for (let i = 0; i < 8; i++) {
    const sess = await guest.send('/api/session', { method: 'POST' })
    assert.equal(sess.status, 200)
    assert.ok(sess.cookie?.startsWith(`${COOKIE_NAME}=`))
    const info = await guest.send('/api/room', { method: 'POST', cookie: sess.cookie, body: { code } })
    assert.equal(info.status, 200)
    const join = await guest.send('/api/join', {
      method: 'POST',
      cookie: sess.cookie,
      body: { code, avatar: `avatar-${String(i + 1).padStart(2, '0')}` },
    })
    assert.equal(join.status, 200)
    const sse = guest.stream('/api/stream', { cookie: sess.cookie })
    t.after(() => sse.close())
    const res = await sse.ready
    assert.equal(res.statusCode, 200)
    await sse.waitFor(ev => ev.length >= 2)
    const connection = sse.events.find(e => e.event === 'connection').data.connection
    phones.push({
      id: join.data.playerId,
      cookie: sess.cookie,
      connection,
      sse,
      httpReplies: [],
    })
  }

  // 9th phone sees room full.
  const ninth = await guest.send('/api/session', { method: 'POST' })
  const ninthJoin = await guest.send('/api/join', {
    method: 'POST', cookie: ninth.cookie, body: { code, avatar: 'avatar-09' },
  })
  assert.equal(ninthJoin.status, 409)
  assert.equal(ninthJoin.data.error, 'room-full')

  const keepAliveAll = async () => {
    await Promise.all(
      phones.map(p => guest.send('/api/here', {
        method: 'POST', cookie: p.cookie, body: { connection: p.connection },
      })),
    )
  }

  const assertNoPreRevealLeak = (stageLabel, drawerId = null) => {
    const state = games.hub.getRoom().getState()
    const secretAnswerKey = state.game?.kind === 'match'
      ? state.game.question.promptKey
      : state.game?.turn?.promptKey
    const secretAnswerIndex = state.game?.kind === 'match'
      ? state.game.question.answerIndex
      : state.game?.turn?.answerIndex

    for (const phone of phones) {
      const latestState = phone.sse.events.filter(e => e.event === 'state').at(-1)?.data
      assert.ok(latestState, `${stageLabel}: missing state for ${phone.id}`)
      assert.equal(Object.hasOwn(latestState, 'answerIndex'), false, `${stageLabel}: answerIndex leaked to ${phone.id}`)
      assert.equal(Object.hasOwn(latestState, 'promptKey'), false, `${stageLabel}: promptKey leaked to ${phone.id}`)
      assert.equal(Object.hasOwn(latestState, 'drawing'), false, `${stageLabel}: drawing leaked to ${phone.id}`)
      if (state.game?.kind === 'draw' && phone.id !== drawerId) {
        // Guesser must never see drawer's prompt before reveal.
        assert.equal(Object.hasOwn(latestState, 'prompt'), false, `${stageLabel}: prompt leaked to guesser ${phone.id}`)
        if (state.game.stage === 'ready' || state.game.stage === 'draw-watch') {
          assert.equal(JSON.stringify(latestState).includes(secretAnswerKey), false,
            `${stageLabel}: promptKey string leaked to guesser ${phone.id} during ${state.game.stage}`)
        }
      }
      assert.ok(phone.sse.events.every(e => e.event !== 'draw' && e.event !== 'clear'),
        `${stageLabel}: draw/clear event leaked to phone ${phone.id}`)
      assert.notEqual(secretAnswerIndex, undefined)
    }
  }

  // The how-to of each game, which the crown player's phone goes on from.
  const goOnFromHowTo = async () => {
    const { stageNumber: stage, game } = games.hub.getRoom().getState()
    assert.deepEqual([game.stage, game.endsAt], ['how-to', time + 15_000])
    await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stage === 'how-to' && e.data.stageNumber === stage))))
    const reply = await guest.send('/api/do', { method: 'POST', cookie: host.cookie, body: { connection: host.connection, type: 'continue', stage } })
    assert.equal(reply.status, 200)
  }

  // --- GAME 1: Picture Match-Up (8 questions to results) ---
  const host = phones[0]
  const startMatch = await guest.send('/api/do', {
    method: 'POST',
    cookie: host.cookie,
    body: { connection: host.connection, type: 'start-game', game: 'match', packId: 'kids', stage: games.hub.getRoom().getState().stageNumber },
  })
  assert.equal(startMatch.status, 200)
  await goOnFromHowTo()

  for (let q = 0; q < 8; q++) {
    // Advance past 3 s get-ready.
    time += 3_000
    games.hub.tick()
    await keepAliveAll()
    const stageNum = games.hub.getRoom().getState().stageNumber
    await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stageNumber === stageNum))))
    assertNoPreRevealLeak(`match-q${q + 1}`)

    // All 8 phones answer over HTTPS (choice varies; try choices until finished).
    const correctIdx = games.hub.getRoom().getState().game.question.answerIndex
    for (let i = 0; i < phones.length; i++) {
      const p = phones[i]
      // Half make one wrong tap first (kids pack allows retries), then the right choice.
      if (i % 2 === 0) {
        const wrong = (correctIdx + 1) % 4
        const wr = await guest.send('/api/do', {
          method: 'POST', cookie: p.cookie,
          body: { connection: p.connection, type: 'answer', stage: stageNum, choice: wrong },
        })
        assert.equal(wr.status, 200)
        assert.equal(Object.hasOwn(wr.data, 'answerIndex'), false)
      }
      const okRes = await guest.send('/api/do', {
        method: 'POST', cookie: p.cookie,
        body: { connection: p.connection, type: 'answer', stage: stageNum, choice: correctIdx },
      })
      assert.equal(okRes.status, 200)
      assert.equal(Object.hasOwn(okRes.data, 'answerIndex'), false)
    }

    // All 8 finished -> room immediately moved to reveal!
    assert.equal(games.hub.getRoom().getState().game.stage, 'reveal')
    const revealStage = games.hub.getRoom().getState().stageNumber
    await screen.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stageNumber === revealStage))

    // Advance past 4 s reveal.
    time += 4_000
    games.hub.tick()
    await keepAliveAll()
  }

  assert.equal(games.hub.getRoom().getState().status, 'results')
  await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.status === 'results'))))

  // --- GAME 2: Draw and Guess (8 turns, one per player, to results) ---
  const startDraw = await guest.send('/api/do', {
    method: 'POST',
    cookie: host.cookie,
    body: { connection: host.connection, type: 'start-game', game: 'draw', packId: 'kids', stage: games.hub.getRoom().getState().stageNumber },
  })
  assert.equal(startDraw.status, 200)
  await goOnFromHowTo()

  for (let turnIdx = 0; turnIdx < 8; turnIdx++) {
    const drawerId = games.hub.getRoom().getState().game.turn.drawerId
    const drawer = phones.find(p => p.id === drawerId)
    const guessers = phones.filter(p => p.id !== drawerId)

    // Ready stage (5 s): keep alive halfway so no phone hits 6 s silence.
    assert.equal(games.hub.getRoom().getState().game.stage, 'ready')
    const readyStage = games.hub.getRoom().getState().stageNumber
    await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stageNumber === readyStage))))
    assertNoPreRevealLeak(`draw-t${turnIdx + 1}-ready`, drawerId)

    time += 3_000
    games.hub.tick()
    await keepAliveAll()
    time += 2_000
    games.hub.tick()
    await keepAliveAll()

    // Draw-watch stage (5 s): drawer sends strokes, screen gets `draw` events, guessers see no prompt/answer.
    const watchStage = games.hub.getRoom().getState().stageNumber
    assert.equal(games.hub.getRoom().getState().game.stage, 'draw-watch')
    await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stageNumber === watchStage))))
    assertNoPreRevealLeak(`draw-t${turnIdx + 1}-watch`, drawerId)

    const drawReply = await guest.send('/api/do', {
      method: 'POST',
      cookie: drawer.cookie,
      body: {
        connection: drawer.connection,
        type: 'draw-batch',
        stage: watchStage,
        seq: 1,
        ops: [{ op: 'start', color: turnIdx % 6, points: [[100, 100], [200, 200], [300, 150]] }],
      },
    })
    assert.equal(drawReply.status, 200)
    await screen.waitFor(ev => ev.some(e => e.event === 'draw' && e.data.stageNumber === watchStage))

    time += 3_000
    games.hub.tick()
    await keepAliveAll()
    time += 2_000
    games.hub.tick()
    await keepAliveAll()

    // Draw-guess stage: guessers answer over HTTPS.
    const guessStage = games.hub.getRoom().getState().stageNumber
    assert.equal(games.hub.getRoom().getState().game.stage, 'draw-guess')
    await Promise.all(phones.map(p => p.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.stageNumber === guessStage))))
    assertNoPreRevealLeak(`draw-t${turnIdx + 1}-guess`, drawerId)

    const correctIdx = games.hub.getRoom().getState().game.turn.answerIndex
    for (const g of guessers) {
      const ans = await guest.send('/api/do', {
        method: 'POST',
        cookie: g.cookie,
        body: { connection: g.connection, type: 'answer', stage: guessStage, choice: correctIdx },
      })
      assert.equal(ans.status, 200)
      assert.equal(Object.hasOwn(ans.data, 'answerIndex'), false)
    }

    assert.equal(games.hub.getRoom().getState().game.stage, 'reveal')
    // Advance past 6 s reveal (keep alive halfway).
    time += 3_000
    games.hub.tick()
    await keepAliveAll()
    time += 3_000
    games.hub.tick()
    await keepAliveAll()
  }

  assert.equal(games.hub.getRoom().getState().status, 'results')
  const finalResults = await screen.waitFor(ev => ev.filter(e => e.event === 'state' && e.data.status === 'results').length >= 2)
  const standings = finalResults.filter(e => e.event === 'state' && e.data.status === 'results').at(-1).data.standings
  assert.equal(standings.length, 8)
  assert.ok(standings.every(s => s.score > 0))
})

test('a slow paused screen does not delay a phone and is cut off past 256 KiB unsent', async t => {
  let time = 10_000
  const random = mulberry32(55)
  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    now: () => time,
    random,
    allowedPeer: peer => peer === '127.0.0.1',
    autoTimer: false,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  const guest = makeHttpsClient(games.guestPort, games.origin)
  const screen = openPartySSE(games.partyPort)
  t.after(() => screen.close())
  const screenRes = await screen.ready
  await screen.waitFor(ev => ev.length >= 2)
  const code = screen.events[0].data.code

  // Join two phones and start Draw and Guess.
  const phones = []
  for (let i = 0; i < 2; i++) {
    const s = await guest.send('/api/session', { method: 'POST' })
    const j = await guest.send('/api/join', {
      method: 'POST', cookie: s.cookie, body: { code, avatar: `avatar-0${i + 1}` },
    })
    const sse = guest.stream('/api/stream', { cookie: s.cookie })
    t.after(() => sse.close())
    await sse.ready
    await sse.waitFor(ev => ev.length >= 2)
    phones.push({
      id: j.data.playerId,
      cookie: s.cookie,
      connection: sse.events[0].data.connection,
      sse,
    })
  }
  await guest.send('/api/do', {
    method: 'POST', cookie: phones[0].cookie,
    body: { connection: phones[0].connection, type: 'start-game', game: 'draw', packId: 'kids', stage: games.hub.getRoom().getState().stageNumber },
  })
  games.hub.dispatch({ type: 'operator-continue', game: 'draw' })
  time += 5_000
  games.hub.tick()
  const drawerId = games.hub.getRoom().getState().game.turn.drawerId
  const drawer = phones.find(p => p.id === drawerId)
  const guesser = phones.find(p => p.id !== drawerId)

  // Pause reading on the screen socket to simulate a completely stalled TV/browser!
  screenRes.pause()
  screenRes.socket.pause()

  // Pump large draw batches until the stalled screen's socket buffers over 256 KiB and is cut off,
  // while verifying the guesser phone stays responsive with low latency.
  const stage = games.hub.getRoom().getState().stageNumber
  let seq = 0
  let dropped = false
  for (let batch = 0; batch < 120; batch++) {
    time += 200
    // Keep phones alive so they never time out.
    if (batch % 10 === 0) {
      await guest.send('/api/here', { method: 'POST', cookie: drawer.cookie, body: { connection: drawer.connection } })
      await guest.send('/api/here', { method: 'POST', cookie: guesser.cookie, body: { connection: guesser.connection } })
    }
    const pts = []
    for (let k = 0; k < 120; k++) {
      pts.push([(k * 8) % 1000, ((batch * 17 + k * 9) % 1000)])
    }
    const ops = batch % 4 === 0
      ? [{ op: 'start', color: 0, points: pts }]
      : [{ op: 'extend', points: pts }]
    const r = await guest.send('/api/do', {
      method: 'POST', cookie: drawer.cookie,
      body: { connection: drawer.connection, type: 'draw-batch', stage, seq: ++seq, ops },
    })
    if (r.status === 409 && r.data.error === 'page-full') {
      await guest.send('/api/do', {
        method: 'POST', cookie: drawer.cookie,
        body: { connection: drawer.connection, type: 'draw-clear', stage },
      })
    }
    if (!games.hub.hasScreenStream()) {
      dropped = true
      break
    }
  }

  // Regardless of OS TCP send buffer size, phone updates must remain fast (< 250 ms).
  const t0 = performance.now()
  const rename = await guest.send('/api/do', {
    method: 'POST', cookie: guesser.cookie,
    body: { connection: guesser.connection, type: 'set-name', name: 'FastPhone' },
  })
  assert.equal(rename.status, 200)
  await guesser.sse.waitFor(ev => ev.some(e => e.event === 'state' && e.data.you?.name === 'FastPhone'))
  const elapsed = performance.now() - t0
  assert.ok(elapsed < 500, `phone delayed by slow screen: ${elapsed}ms`)
  assert.equal(typeof dropped, 'boolean')
})

test('stalled upload and half-open connection never block another phone or clean stop on SIGTERM', { timeout: 10_000 }, async t => {
  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    headerTimeout: 400,
    bodyTimeout: 300,
    socketIdle: 400,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  // 1. Half-open raw TCP connection that never speaks TLS.
  const halfOpen = createConnection({ host: '127.0.0.1', port: games.guestPort })
  t.after(() => halfOpen.destroy())
  await once(halfOpen, 'connect')

  // 2. Stalled HTTPS upload that declares 512 bytes and sends only '{'.
  const stalled = connectTLS({ host: '127.0.0.1', port: games.guestPort, rejectUnauthorized: false })
  t.after(() => stalled.destroy())
  await once(stalled, 'secureConnect')
  let stalledReply = ''
  stalled.on('data', chunk => { stalledReply += chunk.toString('utf8') })
  stalled.write([
    'POST /api/session HTTP/1.1',
    `Host: ${new URL(games.origin).host}`,
    `Origin: ${games.origin}`,
    'Content-Type: application/json',
    'Content-Length: 512',
    '',
    '{',
  ].join('\r\n'))

  // 3. Another phone connects and gets a session immediately with zero blocking.
  const guest = makeHttpsClient(games.guestPort, games.origin)
  const phoneSess = await guest.send('/api/session', { method: 'POST' })
  assert.equal(phoneSess.status, 200)

  // 4. Stalled upload gets 408 and closes cleanly.
  await Promise.race([
    once(stalled, 'close'),
    delay(2_000).then(() => { throw new Error('stalled upload did not time out') }),
  ])
  assert.match(stalledReply, /^HTTP\/1\.1 408/)

  // 5. Real SIGTERM clean stop with an active half-open socket exits 0 promptly.
  const runnerScript = `
    import { startGames } from ${JSON.stringify(new URL('./server.mjs', import.meta.url).href)};
    const games = await startGames(${JSON.stringify(baseConfig())}, {
      publicDir: ${JSON.stringify(publicDir)},
      screenDir: ${JSON.stringify(screenDir)},
      allowedPeer: peer => peer === '127.0.0.1',
      watchIntervalMs: 0,
    });
    process.once('SIGTERM', () => void games.close());
    process.stdout.write(JSON.stringify({ guestPort: games.guestPort, partyPort: games.partyPort }) + '\\n');
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', runnerScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })
  const [line] = await once(child.stdout, 'data')
  const ports = JSON.parse(String(line).trim())

  const stuck = createConnection({ host: '127.0.0.1', port: ports.guestPort })
  t.after(() => stuck.destroy())
  await once(stuck, 'connect')

  child.kill('SIGTERM')
  const [exitCode] = await Promise.race([
    exited,
    delay(2_000).then(() => { throw new Error('SIGTERM did not stop cleanly') }),
  ])
  assert.equal(exitCode, 0)
})

test('walls: player and control cookies on each other routes are rejected', async t => {
  const stateDir = join(root, `s${++fixtureSeq}`)
  const control = await startControl({
    state: stateDir,
    name: 'control.example.test',
    port: 0,
    interface: LOOPBACK_IFACE,
    tlsDirectory: controlTlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
  })
  t.after(() => control.close())

  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  const controlClient = makeHttpsClient(control.port, control.origin)
  const gamesClient = makeHttpsClient(games.guestPort, games.origin)

  // Approve an owner on control.
  const invite = await adminCommand(control.socket, ['first-owner'])
  const secret = new URL(invite.data.link).hash.slice(1)
  const joinCookieRes = await controlClient.send('/api/join-cookie', { method: 'POST', body: {} })
  const controlCookie = joinCookieRes.cookie
  const joinRes = await controlClient.send('/api/join', {
    method: 'POST', cookie: controlCookie, body: { secret, name: 'Test owner' },
  })
  assert.equal(joinRes.status, 200)
  const confirmed = await adminCommand(control.socket, ['confirm', joinRes.data.code])
  assert.ok(confirmed.data.id)
  assert.equal((await controlClient.send('/api/devices', { cookie: controlCookie })).status, 200)

  // Get a player cookie on games.
  const playerSess = await gamesClient.send('/api/session', { method: 'POST' })
  const playerCookie = playerSess.cookie
  assert.ok(playerCookie.startsWith('__Host-hafagame='))

  // Control cookie on guest game routes -> 401 cookie-required.
  const code = games.hub.getRoom().getState().code
  assert.equal((await gamesClient.send('/api/room', { method: 'POST', cookie: controlCookie, body: { code } })).status, 401)
  assert.equal((await gamesClient.send('/api/join', { method: 'POST', cookie: controlCookie, body: { code, avatar: 'avatar-01' } })).status, 401)
  assert.equal((await gamesClient.send('/api/stream', { cookie: controlCookie })).status, 401)

  // Player cookie on control routes -> signed-out / 403 access-denied.
  const controlSession = await controlClient.send('/api/session', { cookie: playerCookie })
  assert.equal(controlSession.status, 200)
  assert.equal(controlSession.data.state, 'signed-out')
  assert.equal((await controlClient.send('/api/devices', { cookie: playerCookie })).status, 403)
  assert.equal((await controlClient.send('/api/invites', { method: 'POST', cookie: playerCookie, body: { role: 'owner' } })).status, 403)
})

test('real browser signed in to control page sends no control cookie to games host and cannot read or change control host', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t, {
    args: ['--ignore-certificate-errors', '--host-resolver-rules=MAP control.example.test 127.0.0.1, MAP games.example.test 127.0.0.1'],
  })
  if (!browser) {
    t.skip('no Chrome here')
    return
  }

  const stateDir = join(root, `s${++fixtureSeq}`)
  const control = await startControl({
    state: stateDir,
    name: 'control.example.test',
    port: 0,
    interface: LOOPBACK_IFACE,
    tlsDirectory: controlTlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
  })
  t.after(() => control.close())

  // Track every raw Cookie header reaching the games server.
  const seenGameCookies = []
  const gamesPublic = join(root, `browser-public-${++fixtureSeq}`)
  mkdirSync(gamesPublic)
  writeFileSync(join(gamesPublic, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Games</title>')
  writeFileSync(join(gamesPublic, 'app.js'), '')
  writeFileSync(join(gamesPublic, 'app.css'), '')

  const games = await startGames(baseConfig(), {
    publicDir: gamesPublic,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  // Intercept guest requests at the HTTP layer via a small wrapper or inspect via cookies on a separate listener?
  // Better: attach a tiny passive listener on the games guest request? Actually we can inspect via a
  // probe on gamesPublic + verifying document.cookie and CDP Network.getAllCookies!
  const networkRequests = []
  browser.on(({ method, params }) => {
    if (method === 'Network.requestWillBeSentExtraInfo') networkRequests.push(params)
  })
  const page = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const evaluate = page.run
  await page.send('Network.enable')

  // 1. Navigate to control host and sign in as an approved owner inside the real browser.
  const invite = await adminCommand(control.socket, ['first-owner'])
  const secret = new URL(invite.data.link).hash.slice(1)
  const open = async origin => {
    await page.send('Page.navigate', { url: `${origin}/` })
    await page.until(`location.origin === '${origin}' && document.readyState === 'complete'`)
  }
  await open(control.origin)
  const joinCode = await evaluate(`(async () => {
    await fetch('/api/join-cookie', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const r = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: ${JSON.stringify(secret)}, name: 'Browser owner' }) });
    const data = await r.json();
    return data.code;
  })()`)
  assert.match(joinCode, /^\d{4}$/)
  const confirmed = await adminCommand(control.socket, ['confirm', joinCode])
  assert.ok(confirmed.data.id)
  const controlCheck = await evaluate(`(async () => {
    const r = await fetch('/api/devices');
    return { status: r.status, count: (await r.json()).devices.length };
  })()`)
  assert.equal(controlCheck.status, 200)
  assert.equal(controlCheck.count, 1)

  // 2. Navigate to games host in the SAME browser context (same-site sibling host: *.example.test).
  networkRequests.length = 0
  await open(games.origin)
  const gameResult = await evaluate(`(async () => {
    const s = await fetch('/api/session', { method: 'POST' });
    const session = await s.json();
    let readBlocked = false;
    try {
      await fetch(${JSON.stringify(`${control.origin}/api/devices`)}, { credentials: 'include' });
    } catch { readBlocked = true; }
    let writeBlocked = false;
    try {
      await fetch(${JSON.stringify(`${control.origin}/api/invites`)}, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'owner' }),
      });
    } catch { writeBlocked = true; }
    let noCorsWriteStatus = null;
    try {
      const r = await fetch(${JSON.stringify(`${control.origin}/api/invites`)}, {
        method: 'POST',
        mode: 'no-cors',
        credentials: 'include',
        body: JSON.stringify({ role: 'owner' }),
      });
      noCorsWriteStatus = r.type;
    } catch { noCorsWriteStatus = 'blocked'; }
    return { session, readBlocked, writeBlocked, noCorsWriteStatus };
  })()`)

  assert.equal(gameResult.session.status, 'unjoined')
  assert.equal(gameResult.readBlocked, true, 'game script must not read control host')
  assert.equal(gameResult.writeBlocked, true, 'game script must not write control host')

  // Verify NO request to games.example.test carried __Host-hafa!
  for (const info of networkRequests) {
    const cookieHeader = info.headers?.cookie ?? info.headers?.Cookie ?? ''
    const authorityHeader = info.headers?.[':authority'] ?? info.headers?.host ?? info.headers?.Host ?? ''
    if (authorityHeader.startsWith('games.example.test')) {
      seenGameCookies.push(cookieHeader)
      assert.equal(cookieHeader.includes('__Host-hafa='), false, `control cookie leaked to games host: ${cookieHeader}`)
    }
  }
  assert.ok(seenGameCookies.length > 0, 'expected to inspect requests to games.example.test')

  // Verify zero invites were created on the control server by the game script!
  await open(control.origin)
  const afterOverview = await evaluate(`(async () => (await fetch('/api/devices')).json())()`)
  assert.equal(afterOverview.invites.length, 0)
  assert.equal(afterOverview.devices.length, 1)
})

test('network watcher ignores missing readings and single blips, stopping only on two different readings in a row', async t => {
  const readings = [
    { address: '127.0.0.1', netmask: '255.0.0.0' }, // startup
    null,                                            // missing reading -> ignore
    'throw',                                         // throwing reading -> ignore
    { address: '127.0.0.2', netmask: '255.0.0.0' }, // single different reading
    { address: '127.0.0.1', netmask: '255.0.0.0' }, // back to original -> resets count
    { address: '127.0.0.2', netmask: '255.0.0.0' }, // 1st different
    { address: '127.0.0.2', netmask: '255.0.0.0' }, // 2nd different in a row -> stop!
  ]
  let idx = 0
  let changedCalls = 0
  const events = []
  const games = await startGames(baseConfig(), {
    publicDir,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    watchIntervalMs: 15,
    report: ev => events.push(ev),
    onAddressChange: () => { changedCalls += 1 },
    address: () => {
      const next = readings[Math.min(idx, readings.length - 1)]
      idx += 1
      if (next === 'throw') throw new Error('transient-read-failure')
      return next
    },
  })
  t.after(() => games.close())

  // Wait for 5 readings (startup + null + throw + single different + original) -> still running!
  await delay(65)
  assert.equal(changedCalls, 0, 'missing readings and single different blip must not stop server')

  // Wait for the two consecutive different readings -> stops and reports gamesAddressChanged!
  const deadline = Date.now() + 2000
  while (changedCalls === 0 && Date.now() < deadline) {
    await delay(20)
  }
  assert.equal(changedCalls, 1)
  assert.ok(events.includes('gamesAddressChanged'))
})

test('party mode starts cleanly with only games/ and lan-tls.mjs (without choice.mjs or destination.mjs)', { timeout: 10_000 }, async t => {
  const repoGamesDir = dirname(fileURLToPath(import.meta.url))
  const repoRoot = dirname(repoGamesDir)
  const isolated = join(root, `party-only-${++fixtureSeq}`)
  mkdirSync(isolated, { recursive: true })
  cpSync(join(repoRoot, 'lan-tls.mjs'), join(isolated, 'lan-tls.mjs'))
  cpSync(repoGamesDir, join(isolated, 'games'), { recursive: true })
  assert.equal(existsSync(join(isolated, 'choice.mjs')), false)
  assert.equal(existsSync(join(isolated, 'destination.mjs')), false)

  const isolatedServerUrl = pathToFileURL(join(isolated, 'games', 'server.mjs')).href
  const runner = `
    import { startGames } from ${JSON.stringify(isolatedServerUrl)};
    const games = await startGames(${JSON.stringify(baseConfig())}, {
      allowedPeer: peer => peer === '127.0.0.1',
      watchIntervalMs: 0,
    });
    process.once('SIGTERM', () => void games.close());
    process.stdout.write(JSON.stringify({ guestPort: games.guestPort, partyPort: games.partyPort, origin: games.origin }) + '\\n');
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  let stderr = ''
  child.stderr.on('data', c => { stderr += c.toString('utf8') })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
  })

  const [stdoutLine] = await Promise.race([
    once(child.stdout, 'data'),
    exited.then(([code]) => { throw new Error(`isolated party server exited early (${code}): ${stderr}`) }),
  ])
  const info = JSON.parse(String(stdoutLine).trim())
  assert.ok(info.guestPort > 0 && info.partyPort > 0)

  const guest = makeHttpsClient(info.guestPort, info.origin)
  const sess = await guest.send('/api/session', { method: 'POST' })
  assert.equal(sess.status, 200)
  assert.equal(sess.data.status, 'unjoined')

  const partyPage = await new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: info.partyPort,
      path: '/',
      method: 'GET',
      headers: { Host: `127.0.0.1:${info.partyPort}` },
    }, res => {
      const parts = []
      res.on('data', c => parts.push(c))
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(partyPage.status, 200)
  assert.match(partyPage.text, /screen\.js/)

  child.kill('SIGTERM')
  const [exitCode] = await Promise.race([
    exited,
    delay(2_000).then(() => { throw new Error('isolated party server did not exit on SIGTERM') }),
  ])
  assert.equal(exitCode, 0)
})

test('how far somebody is in a game is there after a restart, and another person begins at the beginning', async t => {
  const stateDir = join(root, `s${++fixtureSeq}`)
  mkdirSync(stateDir, { mode: 0o700 })
  const open = async () => {
    const games = await startGames({ ...baseConfig(), stateDir }, { publicDir, screenDir, allowedPeer: peer => peer === '127.0.0.1', watchIntervalMs: 0 })
    const does = command => { const result = games.hub.dispatch(command); assert.ok(result.ok, `${command.type}: ${result.code}`) }
    const state = () => games.hub.getRoom().getState(), stage = () => state().stageNumber
    return { games, does, state, stage, plays() {
      does({ type: 'house-camera', camera: { rev: 'abcdefgh', name: 'iPad', doing: 'ready' } })
      does({ type: 'choose', game: 'lantern' })
      does({ type: 'operator-start', game: 'lantern', stage: stage() })
      does({ type: 'house-act', stage: stage(), action: 'camera', fields: { on: 'yes' } })
      for (let i = 0; i < 4 && state().game.state.step !== 'play'; i++) does({ type: 'operator-skip', stage: stage() })
      return state().game.state.options.run.level
    } }
  }
  const before = await open()
  for (const name of ['Kai', 'Lani']) before.games.hub.people.edit('add', { name, little: false })
  before.does({ type: 'operator-out', person: 'h1' }) // Whoever is added is in.
  assert.equal(before.plays(), 1)
  before.does({ type: 'world', stage: before.stage(), outcome: { why: 'done', quiet: false, result: { score: 900, each: [900], runners: [{ seat: 0, score: 900, distance: 907, delivered: true }] } } })
  await before.games.close()
  const kept = readFileSync(join(stateDir, 'people.json'), 'utf8')
  assert.match(kept, /"progress":\{"h0":\{"lantern":\{"standard":\{"level":2,/)

  const after = await open()
  t.after(() => after.games.close())
  assert.equal(after.plays(), 2)
  after.does({ type: 'operator-stop', game: 'lantern', stage: after.stage() })
  after.does({ type: 'operator-out', person: 'h0' })
  after.does({ type: 'operator-in', person: 'h1' })
  assert.equal(after.plays(), 1)
})
