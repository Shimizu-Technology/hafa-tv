import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createConnection, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { loadContent } from './content.mjs'
import {
  CONTROL_MAX_CONNECTIONS,
  CONTROL_MAX_REQUEST_BYTES,
  CONTROL_MAX_RESPONSE_BYTES,
  CONTROL_MAX_SHELF_BYTES,
  CONTROL_SOCKET_MODE,
  CONTROL_SOCKET_NAME,
  buildControlState,
  farAnswer,
  hasNoAcl,
  startControlLink,
  verifyControlDirectory,
} from './control-link.mjs'
import { DRAW_READY_MS, DRAW_REVEAL_MS, DRAW_WATCH_MS } from './draw.mjs'
import { createHouseCamera } from './house-camera.mjs'
import { hashToken } from './http.mjs'
import { MATCH_GET_READY_MS, MATCH_REVEAL_MS } from './match.mjs'
import { MODULES_DIR, SAMPLES_DIR, loadModule } from './modules.mjs'
import { createPeople } from './people.mjs'
import { createRoom } from './room.mjs'
import { createGames } from './registry.mjs'
import { configFromEnv, startGames } from './server.mjs'
import { defaultSettings } from './settings.mjs'
import { MAX_PHONE_VIEW_BYTES, MAX_TV_VIEW_BYTES, createRoomHub } from './stream.mjs'
import { makeKidsPack, makeWordsPack, mulberry32 } from './test-helpers.mjs'

const content = loadContent()
const LOOPBACK_IFACE = process.platform === 'darwin' ? 'lo0' : 'lo'
const ATTEMPT_1 = '11111111111111111111111111111111'
const ATTEMPT_2 = '22222222222222222222222222222222'

let root, tlsDir, publicDir, screenDir
let seq = 0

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

function makeControlDir() {
  const dir = join(root, `c${++seq}`)
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  return dir
}

function makeFakeDaemon() {
  const dir = join(root, `d${++seq}`)
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  const socketPath = join(dir, 'games.sock')
  const received = []
  let activeSocket = null
  const waiters = []
  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred()) {
        const w = waiters.splice(i, 1)[0]
        w.resolve()
      }
    }
  }

  const server = createNetServer(socket => {
    activeSocket = socket
    let buf = ''
    socket.on('data', chunk => {
      buf += chunk.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        received.push(JSON.parse(line))
        notify()
      }
    })
    socket.on('close', () => {
      if (activeSocket === socket) activeSocket = null
    })
    notify()
  })

  return {
    socketPath,
    received,
    isConnected: () => activeSocket !== null,
    async start() {
      server.listen(socketPath)
      await once(server, 'listening')
      chmodSync(socketPath, 0o660)
    },
    waitFor(pred, timeoutMs = 4_000) {
      if (pred()) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const poll = setInterval(() => {
          if (pred()) {
            clearInterval(poll)
            clearTimeout(timer)
            resolve()
          }
        }, 10)
        const timer = setTimeout(() => {
          clearInterval(poll)
          reject(new Error('Fake daemon wait timeout'))
        }, timeoutMs)
        waiters.push({
          pred,
          resolve: () => {
            clearInterval(poll)
            clearTimeout(timer)
            resolve()
          },
        })
      })
    },
    send(msg) {
      assert.ok(activeSocket, 'daemon client not connected')
      activeSocket.write(`${JSON.stringify(msg)}\n`)
    },
    async close() {
      activeSocket?.destroy()
      if (server.listening) {
        await new Promise(resolve => server.close(resolve))
      }
    },
  }
}

function controlRequest(socketPath, method, path, body, { headers = {}, rawBody } = {}) {
  const bytes = rawBody !== undefined
    ? Buffer.from(rawBody)
    : body !== undefined
      ? Buffer.from(JSON.stringify(body), 'utf8')
      : undefined
  const reqHeaders = {
    ...(bytes !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } : {}),
    ...headers,
  }
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (v === undefined) delete reqHeaders[k]
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      socketPath,
      method,
      path,
      headers: reqHeaders,
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        const ct = res.headers['content-type'] ?? ''
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text,
          data: ct.startsWith('application/json') && text ? JSON.parse(text) : null,
        })
      })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

// The answer for a room with no server around it.
const answerFor = room => {
  const { games, settings, packs } = room.getState()
  return buildControlState({ games, settings, packs, room })
}
const change = hub => ({ game, key, value }) =>
  hub.dispatch(key === undefined ? { type: 'choose', game } : { type: 'set-up', game, key, value })

// A room, its hub and a real control socket, on a clock the test holds.
async function openLink(t, { players = 0, getFar, pictures, hubOptions, ...options } = {}) {
  let now = 50_000
  const make = id => createRoom({
    now, id, random: mulberry32(314), packs: [makeKidsPack(), makeWordsPack()], ...options,
  })
  let room = make('room-1')
  const hub = createRoomHub({ room, now: () => now, random: mulberry32(315), autoTimer: false, ...hubOptions })
  t.after(() => hub.destroy())
  const link = await startControlLink({
    controlDir: makeControlDir(),
    hub,
    games: room.getState().games,
    packs: room.getState().packs,
    getSettings: () => room.getState().settings,
    changeSetting: change(hub),
    ...(getFar && { getFar }),
    ...(pictures && { pictures }),
  })
  t.after(() => link.close())
  const seat = i => hub.join(hashToken(`tok-${i}`), room.getState().code, `avatar-0${i}`)
  for (let i = 1; i <= players; i++) assert.equal(seat(i).ok, true)
  return {
    hub,
    seat,
    socketPath: link.socketPath,
    room: () => room,
    state: () => room.getState(),
    wait(ms) { now += ms; hub.tick() },
    newRoom(id) { room = make(id); hub.setRoom(room, null) },
    call: (path, body) => controlRequest(link.socketPath, body ? 'POST' : 'GET', path, body),
  }
}

function makeHttpsClient(port, originUrl) {
  const origin = new URL(originUrl)
  return function send(path, { method = 'GET', cookie, body, rawBody, headers = {} } = {}) {
    const bytes = rawBody !== undefined
      ? Buffer.from(rawBody)
      : body !== undefined
        ? Buffer.from(JSON.stringify(body), 'utf8')
        : undefined
    const reqHeaders = {
      Host: origin.host,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(method === 'POST' ? { Origin: origin.origin } : {}),
      ...(bytes !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } : {}),
      ...headers,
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
        res.on('data', c => parts.push(c))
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
}

function makeTvSigner(originStr) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  return {
    signPacket(id, challenge, event) {
      const msg = Buffer.from(JSON.stringify([originStr, id, challenge, event]))
      const sig = sign('sha256', msg, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      return [event, event === 'focus' ? pub : null, sig]
    },
  }
}

async function openTvSession(daemon, screenSend, screenOrigin, attemptId) {
  daemon.send({ type: 'open', attempt: attemptId, tv: '127.0.0.1' })
  await daemon.waitFor(() => daemon.received.some(m => m.type === 'armed' && m.attempt === attemptId))

  const begin = await screenSend('/begin', { method: 'POST', body: null })
  assert.equal(begin.status, 200)
  const signer = makeTvSigner(screenOrigin)

  const focus = await screenSend('/event', {
    method: 'POST',
    body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus'),
  })
  assert.equal(focus.status, 200)
  assert.equal(focus.data.state, 'comparing')

  daemon.send({ type: 'matched', attempt: attemptId })
  await delay(20)

  const active = await screenSend('/event', {
    method: 'POST',
    body: signer.signPacket(begin.data.id, focus.data.challenge, 'pulse'),
  })
  assert.equal(active.status, 200)
  assert.equal(active.data.state, 'active')
  return {
    id: begin.data.id,
    challenge: active.data.challenge,
    signer,
    async sendSignal(eventName) {
      const res = await screenSend('/event', {
        method: 'POST',
        body: signer.signPacket(begin.data.id, this.challenge, eventName),
      })
      if (res.status === 200 && res.data?.challenge) {
        this.challenge = res.data.challenge
      }
      return res
    },
  }
}

async function joinPhone(guestSend, code, avatar) {
  const sess = await guestSend('/api/session', { method: 'POST' })
  assert.equal(sess.status, 200)
  const join = await guestSend('/api/join', {
    method: 'POST',
    cookie: sess.cookie,
    body: { code, avatar },
  })
  assert.equal(join.status, 200)
  // Open SSE stream so player holds a live connection for /api/do.
  const connId = await new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: '127.0.0.1',
      port: Number(new URL(guestSend.origin).port),
      path: '/api/stream',
      method: 'GET',
      rejectUnauthorized: false,
      headers: { Host: new URL(guestSend.origin).host, Cookie: sess.cookie },
    }, res => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buf += chunk
        const m = /event: connection\ndata: (\{[^\n]+\})\n\n/.exec(buf)
        if (m) resolve({ connection: JSON.parse(m[1]).connection, close: () => { req.destroy(); res.destroy() } })
      })
    })
    req.on('error', reject)
    req.end()
  })
  return { cookie: sess.cookie, connection: connId.connection, close: connId.close }
}

before(() => {
  root = mkdtempSync(join(tmpdir(), 'hc-'))
  tlsDir = join(root, 'tls')
  makeTLS(tlsDir, 'games.example.test')

  publicDir = join(root, 'pub')
  mkdirSync(publicDir)
  writeFileSync(join(publicDir, 'index.html'), '<!doctype html><title>G</title>')
  writeFileSync(join(publicDir, 'app.js'), '1')
  writeFileSync(join(publicDir, 'app.css'), '')

  screenDir = join(root, 'scr')
  mkdirSync(screenDir)
  writeFileSync(join(screenDir, 'party.html'), '<!doctype html><title>P</title>')
  writeFileSync(join(screenDir, 'tv.html'), '<!doctype html><title>T</title>')
  writeFileSync(join(screenDir, 'screen.js'), '1')
  writeFileSync(join(screenDir, 'tv.js'), '1')
  writeFileSync(join(screenDir, 'screen.css'), '')
})

after(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

test('configFromEnv reads HAFA_GAMES_CONTROL; party mode refuses it; TV mode without it starts with no control socket', async t => {
  assert.equal(configFromEnv({ HAFA_GAMES_CONTROL: '/tmp/x' }).controlDir, '/tmp/x')
  assert.equal(configFromEnv({}).controlDir, undefined)

  // Party mode refuses HAFA_GAMES_CONTROL at start.
  const controlDir = makeControlDir()
  await assert.rejects(
    () => startGames({
      screen: 'party',
      name: 'games.example.test',
      interface: LOOPBACK_IFACE,
      tlsDirectory: tlsDir,
      tlsUid: process.geteuid(),
      tlsGid: process.getegid(),
      controlDir,
      guestPort: 0,
      partyPort: 0,
    }, { publicDir, screenDir, watchIntervalMs: 0 }),
    /control-socket-in-party-mode/,
  )

  // TV mode without HAFA_GAMES_CONTROL starts normally with no control socket.
  const daemon = makeFakeDaemon()
  await daemon.start()
  t.after(() => daemon.close())
  const srv = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: daemon.socketPath,
    guestPort: 0,
    screenPort: 0,
  }, { publicDir, screenDir, allowedPeer: () => true, watchIntervalMs: 0 })
  t.after(() => srv.close())
  assert.equal(srv.controlSocket, null)
})

test('control folder and socket security: mode 0750, owner, no ACLs, not a link, stale-only removal, mode 0660', async t => {
  const hub = createRoomHub({ autoTimer: false })
  t.after(() => hub.destroy())
  const games = createGames({ packs: content.packsById })
  const baseOpts = {
    hub,
    games,
    packs: content.packsById,
    getSettings: () => defaultSettings(games),
    changeSetting: () => ({ ok: true }),
  }

  // Relative path refused.
  assert.throws(() => verifyControlDirectory('relative/dir'), /invalid-control-directory/)

  // Missing folder refused.
  assert.throws(() => verifyControlDirectory(join(root, 'does-not-exist')), /invalid-control-directory/)

  // Symlink folder refused.
  const realDir = makeControlDir()
  const linkDir = join(root, `lnk${++seq}`)
  symlinkSync(realDir, linkDir)
  assert.throws(() => verifyControlDirectory(linkDir), /invalid-control-directory/)

  // Wrong mode refused (0755, 0770, 0700).
  for (const badMode of [0o755, 0o770, 0o700]) {
    const dir = makeControlDir()
    chmodSync(dir, badMode)
    assert.throws(() => verifyControlDirectory(dir), /invalid-control-directory/)
  }

  // Wrong owner refused.
  assert.throws(
    () => verifyControlDirectory(realDir, { expectedUid: process.geteuid() + 1 }),
    /invalid-control-directory/,
  )

  // A link is refused, also when a slash or a dot after it would follow it.
  const linkedDir = join(root, 'control-link-to-dir')
  symlinkSync(realDir, linkedDir)
  for (const path of [linkedDir, linkedDir + '/', linkedDir + '/.']) {
    assert.throws(() => verifyControlDirectory(path), /invalid-control-directory/, path)
  }

  // ACL rule on folder refused (via injected check AND real macOS chmod +a).
  assert.throws(
    () => verifyControlDirectory(realDir, { checkNoAcl: () => false }),
    /invalid-control-directory/,
  )
  assert.equal(hasNoAcl(realDir, {
    platform: 'darwin',
    execFn: () => 'drwxr-x---+ 2 agent staff 64 Dec 24 11:00 /dir\n 0: group:everyone allow list\n',
  }), false)
  assert.equal(hasNoAcl(realDir, {
    platform: 'linux',
    execFn: () => 'drwxr-x---+ 2 agent agent 4096 Dec 24 11:00 /dir\n',
  }), false)
  assert.equal(hasNoAcl(realDir, {
    platform: 'linux',
    execFn: () => 'drwxr-x--- 2 agent agent 4096 Dec 24 11:00 /dir\n',
  }), true)

  if (process.platform === 'darwin') {
    const aclDir = makeControlDir()
    execFileSync('/bin/chmod', ['+a', 'everyone allow read', aclDir])
    assert.equal(hasNoAcl(aclDir), false)
    assert.throws(() => verifyControlDirectory(aclDir), /invalid-control-directory/)
    execFileSync('/bin/chmod', ['-N', aclDir])
    assert.equal(hasNoAcl(aclDir), true)
  }

  // Existing regular file at control.sock is refused and NOT deleted.
  {
    const dir = makeControlDir()
    const filePath = join(dir, CONTROL_SOCKET_NAME)
    writeFileSync(filePath, 'keep-me')
    await assert.rejects(() => startControlLink({ ...baseOpts, controlDir: dir }), /invalid-control-socket/)
    assert.equal(readFileSync(filePath, 'utf8'), 'keep-me')
  }

  // Existing symlink at control.sock is refused and NOT deleted.
  {
    const dir = makeControlDir()
    const sockPath = join(dir, CONTROL_SOCKET_NAME)
    symlinkSync('/nonexistent', sockPath)
    await assert.rejects(() => startControlLink({ ...baseOpts, controlDir: dir }), /invalid-control-socket/)
    assert.equal(lstatSync(sockPath).isSymbolicLink(), true)
  }

  // Existing socket owned by another uid is refused and NOT deleted.
  {
    const dir = makeControlDir()
    const sockPath = join(dir, CONTROL_SOCKET_NAME)
    const tmpSrv = createNetServer()
    tmpSrv.listen(sockPath)
    await once(tmpSrv, 'listening')
    await new Promise(resolve => tmpSrv.close(resolve))
    // Create a genuine stale Unix socket by binding and letting a child exit without unlink.
    execFileSync(process.execPath, [
      '-e',
      `const net = require('node:net'); const s = net.createServer(); s.listen(${JSON.stringify(sockPath)}, () => process.exit(0));`,
    ])
    assert.equal(lstatSync(sockPath).isSocket(), true)

    await assert.rejects(
      () => startControlLink({
        ...baseOpts,
        controlDir: dir,
        statFn: p => {
          const st = lstatSync(p)
          if (p === sockPath) {
            return {
              isSymbolicLink: () => false,
              isDirectory: () => false,
              isSocket: () => true,
              uid: process.geteuid() + 999,
              mode: st.mode,
            }
          }
          return st
        },
      }),
      /invalid-control-socket/,
    )
    assert.equal(existsSync(sockPath), true)

    // Now start with our own uid: stale socket IS removed and replaced with mode 0660!
    const link = await startControlLink({ ...baseOpts, controlDir: dir })
    t.after(() => link.close())
    const st = lstatSync(sockPath)
    assert.equal(st.isSocket(), true)
    assert.equal(st.mode & 0o7777, CONTROL_SOCKET_MODE)

    // Starting a second instance while the socket is LIVE is refused (control-socket-in-use) and does not unlink it.
    await assert.rejects(() => startControlLink({ ...baseOpts, controlDir: dir }), /control-socket-in-use/)
    const ping = await controlRequest(sockPath, 'GET', '/state')
    assert.equal(ping.status, 200)
  }
})

test('control state holds no code, token, answer, prompt, or drawing in any stage for both games', async () => {
  let time = 1_000
  const packs = [makeKidsPack(), makeWordsPack()]
  const room = createRoom({
    now: time,
    random: mulberry32(123),
    packs,
    settings: { chosen: 'match', options: { match: { pack: 'test-words', length: 'short' } } },
    id: 'room-1',
  })
  const code = room.getState().code
  const rawTok1 = 'secret-raw-token-alpha-1111111111111111111'
  const rawTok2 = 'secret-raw-token-beta-22222222222222222222'
  const hash1 = hashToken(rawTok1)
  const hash2 = hashToken(rawTok2)

  function assertControlStateClean(stateObj, { expectedStatus, expectedGame, expectedCanSkip, expectedTurnPlayerId, secrets }) {
    assert.deepEqual(Object.keys(stateObj).sort(), ['chosen', 'games', 'options', 'room', 'v'])
    assert.equal(stateObj.v, 2)
    for (const row of stateObj.options) assert.deepEqual(Object.keys(row).sort(), ['key', 'label', 'value', 'values'])
    for (const game of stateObj.games) {
      assert.deepEqual(Object.keys(game).sort(), ['group', 'id', 'max', 'min', 'ok', 'title', 'why'])
    }
    if (expectedStatus === null) {
      assert.equal(stateObj.room, null)
    } else {
      assert.deepEqual(
        Object.keys(stateObj.room).sort(),
        ['canSkip', 'game', 'id', 'needed', 'players', 'stage', 'status', 'turnPlayerId'],
      )
      assert.equal(stateObj.room.status, expectedStatus)
      assert.equal(stateObj.room.game, expectedGame)
      assert.equal(stateObj.room.canSkip, expectedCanSkip)
      assert.equal(stateObj.room.turnPlayerId, expectedTurnPlayerId)
      for (const p of stateObj.room.players) {
        assert.deepEqual(
          Object.keys(p).sort(),
          ['avatar', 'away', 'connected', 'id', 'isHost', 'name', 'place', 'score'],
        )
        if (expectedStatus !== 'results') assert.equal(p.place, null)
        assert.equal(typeof p.name, 'string')
      }
    }
    const serialized = JSON.stringify(stateObj)
    assert.ok(Buffer.byteLength(serialized, 'utf8') <= 8 * 1024)
    for (const secret of secrets) {
      if (!secret) continue
      assert.equal(serialized.includes(String(secret)), false, `State leaked "${secret}" in ${serialized}`)
    }
    for (const forbiddenKey of ['"code":', '"tokenHash":', '"answerIndex":', '"promptKey":', '"promptWord":', '"drawing":', '"choices":']) {
      assert.equal(serialized.includes(forbiddenKey), false, `State leaked key ${forbiddenKey}`)
    }
  }

  // No room open.
  assertControlStateClean(
    { ...answerFor(room), room: null },
    { expectedStatus: null, secrets: [code, rawTok1, hash1] },
  )

  // Lobby with unnamed player (name must be "").
  room.dispatch({ type: 'join', code, tokenHash: hash1, avatar: 'avatar-01' }, time)
  room.dispatch({ type: 'join', code, tokenHash: hash2, avatar: 'avatar-02' }, time)
  const lobbyState = answerFor(room)
  assert.equal(lobbyState.room.players[0].name, '')
  assertControlStateClean(lobbyState, {
    expectedStatus: 'lobby',
    expectedGame: null,
    expectedCanSkip: false,
    expectedTurnPlayerId: null,
    secrets: [code, rawTok1, rawTok2, hash1, hash2],
  })

  // Picture Match-Up: get-ready, question, reveal, results (word pack).
  room.dispatch({ type: 'operator-start', stage: room.getState().stageNumber }, time)
  for (const stageCheck of ['get-ready', 'question', 'reveal']) {
    const st = room.getState()
    assert.equal(st.game.stage, stageCheck)
    const secrets = [code, rawTok1, rawTok2, hash1, hash2, st.game.question.promptKey, st.game.question.promptWord]
    assertControlStateClean(
      answerFor(room),
      { expectedStatus: 'playing', expectedGame: 'match', expectedCanSkip: false, expectedTurnPlayerId: null, secrets },
    )
    if (stageCheck === 'get-ready') {
      time += MATCH_GET_READY_MS
      room.tick(time)
    } else if (stageCheck === 'question') {
      const ans = st.game.question.answerIndex
      room.dispatch({ type: 'answer', tokenHash: hash1, stage: st.stageNumber, choice: ans }, time + 100)
      room.dispatch({ type: 'answer', tokenHash: hash2, stage: st.stageNumber, choice: ans }, time + 200)
      time += 200
    } else {
      // Finish remaining 4 questions to reach results.
      for (let i = 0; i < 4; i++) {
        time += MATCH_REVEAL_MS + MATCH_GET_READY_MS
        room.tick(time)
        const s = room.getState()
        const a = s.game.question.answerIndex
        room.dispatch({ type: 'answer', tokenHash: hash1, stage: s.stageNumber, choice: a }, time + 100)
        room.dispatch({ type: 'answer', tokenHash: hash2, stage: s.stageNumber, choice: a }, time + 200)
        time += 200
      }
      time += MATCH_REVEAL_MS
      room.tick(time)
    }
  }
  assertControlStateClean(
    answerFor(room),
    { expectedStatus: 'results', expectedGame: 'match', expectedCanSkip: false, expectedTurnPlayerId: null, secrets: [code, rawTok1, hash1] },
  )

  // Draw and Guess: ready, draw-watch (with strokes), draw-guess, reveal, results.
  room.dispatch({ type: 'start-game', tokenHash: hash1, game: 'draw', packId: 'test-words', stage: room.getState().stageNumber }, time)
  // On the answer screen nobody is drawing any more.
  for (const [stageCheck, expectedCanSkip, expectedTurnPlayerId] of [
    ['ready', false, 'p1'], ['draw-watch', true, 'p1'], ['draw-guess', true, 'p1'], ['reveal', false, null],
  ]) {
    const st = room.getState()
    assert.equal(st.game.stage, stageCheck)
    if (stageCheck === 'draw-watch') {
      room.dispatch({
        type: 'draw-batch',
        tokenHash: hash1,
        stage: st.stageNumber,
        seq: 1,
        ops: [{ op: 'start', color: 2, points: [[123, 456], [789, 321]] }],
      }, time + 100)
      time += 100
    }
    const curSt = room.getState()
    const secrets = [
      code, rawTok1, rawTok2, hash1, hash2,
      curSt.game.turn.promptKey, curSt.game.turn.promptWord,
      '456', '789',
    ]
    assertControlStateClean(
      answerFor(room),
      { expectedStatus: 'playing', expectedGame: 'draw', expectedCanSkip, expectedTurnPlayerId, secrets },
    )
    if (stageCheck === 'ready') {
      time += DRAW_READY_MS
      room.tick(time)
    } else if (stageCheck === 'draw-watch') {
      time += DRAW_WATCH_MS
      room.tick(time)
    } else if (stageCheck === 'draw-guess') {
      room.dispatch({ type: 'answer', tokenHash: hash2, stage: curSt.stageNumber, choice: curSt.game.turn.answerIndex }, time + 100)
      time += 100
    } else {
      time += DRAW_REVEAL_MS
      room.tick(time)
    }
  }
})

test('control socket end-to-end: settings across rooms, restart resets, simultaneous start race, concurrent TV+control sets, late skip/remove/end, and /end sends finish', async t => {
  const daemon = makeFakeDaemon()
  await daemon.start()
  t.after(() => daemon.close())
  const controlDir = makeControlDir()

  const srv = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: daemon.socketPath,
    controlDir,
    guestPort: 0,
    screenPort: 0,
  }, { publicDir, screenDir, allowedPeer: () => true, watchIntervalMs: 0, socketReconnectMs: 50 })
  t.after(() => srv.close())

  const sock = srv.controlSocket
  assert.equal(sock, join(controlDir, CONTROL_SOCKET_NAME))

  // 1. With no room: GET /state has room: null; POST /set works; start/skip/remove/end return 409 no-room.
  const s0 = await controlRequest(sock, 'GET', '/state')
  assert.equal(s0.status, 200)
  assert.equal(s0.data.room, null)
  assert.equal(s0.data.v, 2)
  assert.equal(s0.data.chosen, 'match')

  // What the shelf says, and every game's picture, for a control page that may be from another release.
  const { data: { games: shelf } } = await controlRequest(sock, 'GET', '/shelf')
  assert.deepEqual(shelf.map(game => game.id).sort(), s0.data.games.map(game => game.id).sort())
  assert.equal(shelf[0].id, 'mix')
  assert.deepEqual({ ...shelf[0], picture: null }, { id: 'mix', uses: 'camera', count: '1 or 2', plays: '1 or 2 at a time', alone: true, goal: 'Copy the move and keep your coconuts!', again: false, picture: null })
  for (const { id, picture } of shelf) {
    const reply = await controlRequest(sock, 'GET', `/picture/${id}`)
    if (['match', 'draw'].includes(id)) assert.deepEqual([picture, reply.status], [null, 400])
    else {
      assert.equal(reply.data.svg, readFileSync(join(MODULES_DIR, id, 'icon.svg'), 'utf8'), id)
      assert.equal(picture, createHash('sha256').update(reply.data.svg).digest('hex').slice(0, 16), id)
    }
  }
  for (const [method, path] of [['GET', '/picture/'], ['GET', '/picture/chess'], ['GET', '/picture/../state'], ['POST', '/shelf']]) {
    assert.equal((await controlRequest(sock, method, path)).status, 400, path)
  }

  const optionValue = (answer, key) => answer.data.options.find(row => row.key === key).value

  const preSet = await controlRequest(sock, 'POST', '/set', { game: 'match', key: 'length', value: 'short' })
  assert.equal(preSet.status, 200)
  assert.equal(optionValue(preSet, 'length'), 'short')

  for (const [path, body] of [
    ['/start', { game: 'match', room: 'none', stage: 1 }],
    ['/skip', { room: 'none', stage: 1 }],
    ['/remove', { room: 'none', playerId: 'p1' }],
    ['/end', { room: 'none' }],
  ]) {
    const r = await controlRequest(sock, 'POST', path, body)
    assert.equal(r.status, 409)
    assert.deepEqual(r.data, { error: 'no-room' })
  }

  // Bad framing, extra keys, __proto__, unknown settings.
  const good = { game: 'match', key: 'length', value: 'long' }
  assert.equal((await controlRequest(sock, 'POST', '/set', { ...good, extra: 1 })).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/set', undefined, { rawBody: '{"__proto__":{"polluted":true},"game":"match","key":"length","value":"long"}' })).status, 400)
  for (const bad of [{ key: '__proto__' }, { key: 'nope' }, { value: 'nope' }, { game: '__proto__' }]) {
    const r = await controlRequest(sock, 'POST', '/set', { ...good, ...bad })
    assert.deepEqual([r.status, r.data], [409, { error: 'unknown-setting' }])
  }
  assert.deepEqual((await controlRequest(sock, 'POST', '/choose', { game: 'chess' })).data, { error: 'unknown-setting' })
  assert.equal((await controlRequest(sock, 'GET', '/state?extra=1')).status, 400)
  assert.equal((await controlRequest(sock, 'GET', '/state', {})).status, 400, 'a read has no body')
  assert.equal((await controlRequest(sock, 'POST', '/state', {})).status, 400)
  assert.equal((await controlRequest(sock, 'GET', '/set')).status, 400)
  assert.equal((await controlRequest(sock, 'GET', '/unknown')).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/set', undefined, { rawBody: JSON.stringify({ ...good, value: 'x'.repeat(CONTROL_MAX_REQUEST_BYTES) }) })).status, 400)
  assert.equal(({}).polluted, undefined)

  // 2. Open TV session -> new room inherits the short Picture Match-Up!
  await daemon.waitFor(() => daemon.isConnected() && srv.tvLink.isConnected())
  const screenSend = makeHttpsClient(srv.screenPort, srv.screenOrigin)
  const guestSend = makeHttpsClient(srv.guestPort, srv.origin)
  guestSend.origin = srv.origin

  const tv = await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_1)
  const s1 = await controlRequest(sock, 'GET', '/state')
  assert.equal(s1.status, 200)
  assert.equal(optionValue(s1, 'length'), 'short')
  assert.match(s1.data.room.id, /^[0-9a-f]{16}$/)
  const roomId = s1.data.room.id
  assert.equal(s1.data.room.status, 'lobby')
  assert.equal(srv.hub.getRoom().getState().settings.options.match.length, 'short')

  // 3. Two settings changed at once from the TV and control socket: both land cleanly!
  const [tvSetRes, ctlSetRes] = await Promise.all([
    tv.sendSignal('Set match time relaxed'),
    controlRequest(sock, 'POST', '/set', { game: 'draw', key: 'length', value: 'twice' }),
  ])
  assert.equal(tvSetRes.status, 200)
  assert.equal(ctlSetRes.status, 200)
  const both = srv.hub.getRoom().getState().settings
  assert.deepEqual(both.options.match, { pack: 'kids', length: 'short', time: 'relaxed' })
  assert.deepEqual(both.options.draw, { pack: 'kids', length: 'twice', time: 'normal' })

  // 4. Join 2 phones. Start at the exact same instant from TV, crown player, and control socket -> ONE game!
  const code = srv.hub.getRoom().getState().code
  const p1 = await joinPhone(guestSend, code, 'avatar-01')
  const p2 = await joinPhone(guestSend, code, 'avatar-02')
  t.after(() => { p1.close(); p2.close() })

  const lobbyStage = srv.hub.getRoom().getState().stageNumber
  const [tvStart, phoneStart, ctlStart] = await Promise.all([
    tv.sendSignal('Start match'),
    guestSend('/api/do', {
      method: 'POST',
      cookie: p1.cookie,
      body: { connection: p1.connection, type: 'start-game', game: 'match', packId: 'kids', stage: lobbyStage },
    }),
    controlRequest(sock, 'POST', '/start', { game: 'match', room: roomId, stage: lobbyStage }),
  ])
  assert.equal(tvStart.status, 200)
  assert.equal(srv.hub.getRoom().getState().status, 'playing')
  assert.equal(srv.hub.getRoom().getState().stageNumber, lobbyStage + 1)
  // At most one of phoneStart / ctlStart succeeded (or TV won and both got 409).
  const wins = (phoneStart.status === 200 ? 1 : 0) + (ctlStart.status === 200 ? 1 : 0)
  assert.ok(wins <= 1)
  if (phoneStart.status !== 200) assert.equal(phoneStart.status, 409)
  if (ctlStart.status !== 200) assert.equal(ctlStart.status, 409)

  // 5. A late start is refused, and so is anything about another room.
  const lateStart = await controlRequest(sock, 'POST', '/start', { game: 'match', room: roomId, stage: lobbyStage })
  assert.deepEqual([lateStart.status, lateStart.data], [409, { error: 'stage-changed' }])
  const otherRoom = await controlRequest(sock, 'POST', '/end', { room: 'f'.repeat(16) })
  assert.deepEqual([otherRoom.status, otherRoom.data], [409, { error: 'stage-changed' }])
  assert.equal(srv.hub.getRoom().getState().players.length, 2)
  assert.equal(srv.hub.getRoom().getState().status, 'playing')

  // 6. Remove removes p2, and End closes the room and sends `finish` to the daemon (like the TV's End game).
  const rmOk = await controlRequest(sock, 'POST', '/remove', { room: roomId, playerId: 'p2' })
  assert.equal(rmOk.status, 200)
  assert.equal(rmOk.data.room.players.length, 1)

  const endOk = await controlRequest(sock, 'POST', '/end', { room: roomId })
  assert.equal(endOk.status, 200)
  assert.equal(endOk.data.room, null)
  await daemon.waitFor(() => daemon.received.some(m => m.type === 'finish' && m.attempt === ATTEMPT_1))
  assert.equal(srv.screenController.getAttempt().finishing, true)

  // 7. Settings outlive the closed room and are handed to the next new room!
  daemon.send({ type: 'gone', attempt: ATTEMPT_1 })
  await delay(20)
  await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_2)
  assert.deepEqual(srv.hub.getRoom().getState().settings, both)
  assert.notEqual(srv.hub.getRoom().getState().id, roomId, 'every room has its own id')

  // 8. Restarting the server resets settings to defaults.
  await srv.close()
  const srv2 = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: daemon.socketPath,
    controlDir,
    guestPort: 0,
    screenPort: 0,
  }, { publicDir, screenDir, allowedPeer: () => true, watchIntervalMs: 0, socketReconnectMs: 50 })
  t.after(() => srv2.close())
  const freshState = await controlRequest(srv2.controlSocket, 'GET', '/state')
  assert.equal(optionValue(freshState, 'length'), 'normal')
  const defaults = defaultSettings(createGames({ packs: content.packsById }))
  assert.equal(srv2.getSettings().chosen, defaults.chosen)
  assert.deepEqual(srv2.getSettings().options.match, defaults.options.match)
  assert.deepEqual(srv2.getSettings().options.draw, defaults.options.draw)
})

test('TV mode: what a game has asked is kept for the next room after End game, and the control answers never hold it', async t => {
  const daemon = makeFakeDaemon()
  await daemon.start()
  t.after(() => daemon.close())
  const srv = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: daemon.socketPath,
    controlDir: makeControlDir(),
    guestPort: 0,
    screenPort: 0,
  }, { publicDir, screenDir, moduleDirs: [SAMPLES_DIR], allowedPeer: () => true, watchIntervalMs: 0, socketReconnectMs: 50 })
  t.after(() => srv.close())
  await daemon.waitFor(() => daemon.isConnected() && srv.tvLink.isConnected())
  const screenSend = makeHttpsClient(srv.screenPort, srv.screenOrigin)
  const state = () => srv.hub.getRoom().getState()
  function start() {
    for (const n of [1, 2, 3]) {
      assert.ok(srv.hub.dispatch({ type: 'join', code: state().code, tokenHash: `t${n}`, avatar: content.avatars[n], connectionId: `c${n}` }).ok)
    }
    assert.ok(srv.hub.dispatch({ type: 'start-game', tokenHash: 't1', game: 'sample-secret', stage: 1 }).ok)
    assert.ok(srv.hub.dispatch({ type: 'operator-continue', game: 'sample-secret' }).ok)
    return state().game.state.words
  }
  await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_1)
  const [shown] = start()
  const answers = [await controlRequest(srv.controlSocket, 'GET', '/state')]
  answers.push(await controlRequest(srv.controlSocket, 'POST', '/end', { room: state().id }))
  await daemon.waitFor(() => daemon.received.some(m => m.type === 'finish' && m.attempt === ATTEMPT_1))
  daemon.send({ type: 'gone', attempt: ATTEMPT_1 })
  await delay(20)
  await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_2)
  assert.deepEqual(state().used['sample-secret'].ids, [shown])
  const second = start()
  assert.equal(second.includes(shown), false)
  answers.push(await controlRequest(srv.controlSocket, 'GET', '/state'))
  const text = JSON.stringify(answers.map(({ status, data }) => [status, data]))
  assert.deepEqual(answers.map(({ status }) => status), [200, 200, 200])
  for (const word of [shown, ...second, '"used"']) assert.equal(text.includes(word), false)
})

test('control socket limits: max 5 connections, 1 request per connection, 2 s timeout, 8 KiB response cap, and stuck control clients never delay phones or TV', async t => {
  const daemon = makeFakeDaemon()
  await daemon.start()
  t.after(() => daemon.close())
  const controlDir = makeControlDir()

  const srv = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: daemon.socketPath,
    controlDir,
    guestPort: 0,
    screenPort: 0,
  }, {
    publicDir,
    screenDir,
    allowedPeer: () => true,
    watchIntervalMs: 0,
    socketReconnectMs: 50,
    controlOptions: { timeoutMs: 250 },
  })
  t.after(() => srv.close())

  await daemon.waitFor(() => daemon.isConnected() && srv.tvLink.isConnected())
  const screenSend = makeHttpsClient(srv.screenPort, srv.screenOrigin)
  const guestSend = makeHttpsClient(srv.guestPort, srv.origin)
  const tv = await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_1)

  const sockPath = srv.controlSocket

  // 1. Hold 5 silent/stuck connections open (filling all 5 slots).
  const stuck = []
  for (let i = 0; i < CONTROL_MAX_CONNECTIONS; i++) {
    const s = createConnection(sockPath)
    await once(s, 'connect')
    s.write('POST /set HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 20\r\n\r\n{"key":')
    stuck.push(s)
  }
  t.after(() => { for (const s of stuck) s.destroy() })

  // 2. A 6th connection while 5 are active is closed immediately with no response bytes.
  const sixth = await new Promise(resolve => {
    const s5 = createConnection(sockPath)
    let receivedBytes = 0
    s5.on('data', chunk => { receivedBytes += chunk.length })
    s5.on('close', () => resolve({ closed: true, receivedBytes }))
    s5.on('error', () => {})
    s5.write('GET /state HTTP/1.1\r\nHost: localhost\r\n\r\n')
  })
  assert.equal(sixth.closed, true)
  assert.equal(sixth.receivedBytes, 0)

  // 3. While all 5 control sockets are stuck, phones and TV respond immediately without delay!
  const t0 = performance.now()
  const [phoneRes, tvRes] = await Promise.all([
    guestSend('/api/session', { method: 'POST' }),
    tv.sendSignal('pulse'),
  ])
  const elapsed = performance.now() - t0
  assert.equal(phoneRes.status, 200)
  assert.equal(tvRes.status, 200)
  assert.ok(elapsed < 200, `Phone/TV delayed by stuck control clients (${elapsed} ms)`)

  // 4. All 5 stuck control clients are forcibly closed by the timeout.
  await Promise.all(stuck.map(s => (s.destroyed || s.closed ? Promise.resolve() : once(s, 'close'))))

  // 5. After stuck clients close, control socket serves requests cleanly again, one request per connection.
  const rawReply = await new Promise((resolve, reject) => {
    const s = createConnection(sockPath)
    const chunks = []
    s.on('connect', () => {
      s.write(
        'GET /state HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n' +
        'GET /state HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
      )
    })
    s.on('data', c => chunks.push(c))
    s.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
    s.on('error', reject)
  })
  const responses = rawReply.match(/HTTP\/1\.1 200/g) ?? []
  assert.equal(responses.length, 1, 'Control socket must serve at most one request per connection')
  assert.match(rawReply, /connection:\s*close/i)

  // 6. Oversized response (> maxResponseBytes) is refused.
  const tinyDir = makeControlDir()
  const tinyLink = await startControlLink({
    controlDir: tinyDir,
    hub: srv.hub,
    games: createGames({ packs: content.packsById }),
    packs: content.packsById,
    getSettings: () => srv.getSettings(),
    changeSetting: () => ({ ok: true }),
    maxResponseBytes: 32,
  })
  t.after(() => tinyLink.close())
  const oversizedRes = await controlRequest(tinyLink.socketPath, 'GET', '/state')
  assert.equal(oversizedRes.status, 500)
  assert.deepEqual(oversizedRes.data, { error: 'oversized' })
})

test('control socket POST /skip: skips active drawing turn, refuses not-now and late skip leaving next turn untouched', async t => {
  const { call, state, wait } = await openLink(t, { players: 2, settings: { chosen: 'draw' } })
  const room = 'room-1'

  // In the lobby there is nothing to skip.
  const skipLobby = await call('/skip', { room, stage: state().stageNumber })
  assert.deepEqual([skipLobby.status, skipLobby.data], [409, { error: 'not-now' }])

  const started = await call('/start', { game: 'draw', room, stage: state().stageNumber })
  assert.equal(started.status, 200)
  assert.equal(started.data.room.game, 'draw')
  assert.equal(started.data.room.canSkip, false)
  assert.equal(started.data.room.turnPlayerId, 'p1')

  // Drawing: canSkip becomes true.
  wait(DRAW_READY_MS)
  const sWatch = await call('/state')
  assert.equal(sWatch.data.room.canSkip, true)
  const turn1Stage = sWatch.data.room.stage

  // Skip goes to the answer, where nobody is drawing any more.
  const skipped = await call('/skip', { room, stage: turn1Stage })
  assert.equal(skipped.status, 200)
  assert.equal(skipped.data.room.canSkip, false)
  assert.equal(skipped.data.room.turnPlayerId, null)
  assert.equal(state().game.stage, 'reveal')

  wait(DRAW_REVEAL_MS + DRAW_READY_MS)
  const sTurn2 = await call('/state')
  assert.equal(sTurn2.data.room.turnPlayerId, 'p2')
  assert.equal(sTurn2.data.room.canSkip, true)

  // A late Skip for turn 1 leaves turn 2 alone.
  const lateSkip = await call('/skip', { room, stage: turn1Stage })
  assert.deepEqual([lateSkip.status, lateSkip.data], [409, { error: 'stage-changed' }])
  assert.equal(state().game.stage, 'draw-watch')
  assert.equal(state().game.turn.drawerId, 'p2')

  // The drawer is removed: the answer still shows, but nobody is drawing.
  const gone = await call('/remove', { room, playerId: 'p2' })
  assert.equal(gone.status, 200)
  assert.equal(gone.data.room.turnPlayerId, null)
})

test('control socket: every write takes exactly its own fields of the right kind', async t => {
  const { call, state } = await openLink(t, { players: 1 })
  const before = state()
  const writes = {
    '/choose': { game: 'draw' },
    '/set': { game: 'match', key: 'length', value: 'long' },
    '/start': { game: 'match', room: 'room-1', stage: 1 },
    '/skip': { room: 'room-1', stage: 1 },
    '/play': { game: 'match', room: 'room-1', stage: 1 },
    '/stop': { game: 'match', room: 'room-1', stage: 1 },
    '/pause': { game: 'match', room: 'room-1' },
    '/go-on': { game: 'match', room: 'room-1' },
    '/remove': { room: 'room-1', playerId: 'p1' },
    '/end': { room: 'room-1' },
  }
  for (const [path, body] of Object.entries(writes)) {
    for (const key of Object.keys(body)) {
      const { [key]: _, ...missing } = body
      const wrong = { ...body, [key]: key === 'stage' ? '1' : 1 }
      const empty = { ...body, [key]: key === 'stage' ? 1.5 : '' }
      for (const bad of [missing, wrong, empty]) {
        assert.equal((await call(path, bad)).status, 400, `${path} ${JSON.stringify(bad)}`)
      }
    }
    assert.equal((await call(path, { ...body, stage: 1, extra: 1 })).status, 400, path)
  }
  // The fields of version 1.
  assert.equal((await call('/remove', { playerId: 'p1', stage: 1 })).status, 400)
  assert.equal((await call('/end', { stage: 1 })).status, 400)
  assert.equal((await call('/set', { key: 'game', value: 'draw' })).status, 400)
  assert.deepEqual(state(), before)
})

test('control socket: Remove and End work in every stage of both games, and never reach the next room', async t => {
  const stages = {
    match: ['lobby', 'get-ready', 'question', 'reveal', 'results'],
    draw: ['lobby', 'ready', 'draw-watch', 'draw-guess', 'reveal', 'results'],
  }
  for (const [game, names] of Object.entries(stages)) {
    for (const [i, name] of names.entries()) {
      const { call, hub, seat, state, room, newRoom } = await openLink(t, { players: 3, settings: { chosen: game } })
      const nameNow = () => state().game?.stage ?? state().status
      if (i > 0) assert.equal((await call('/start', { game, room: 'room-1', stage: 1 })).status, 200)
      while (nameNow() !== name) {
        assert.notEqual(state().status, name === 'results' ? 'closed' : 'results', `${game} never got to ${name}`)
        room().tick(room().nextDeadline())
      }

      const remove = { room: 'room-1', playerId: 'p3' }
      const removed = await call('/remove', remove)
      assert.equal(removed.status, 200, `${game} ${name}`)
      assert.deepEqual(removed.data.room.players.map(p => p.id), ['p1', 'p2'])
      assert.equal((await call('/end', { room: 'room-1' })).status, 200, `${game} ${name}`)
      assert.equal(state().status, 'closed')

      // The next room has someone in the same seat. The same two, sent again, change nothing in it.
      newRoom('room-2')
      for (let i = 1; i <= 3; i++) seat(i)
      const before = state()
      for (const [path, body] of [['/remove', remove], ['/end', { room: 'room-1' }]]) {
        const late = await call(path, body)
        assert.deepEqual([late.status, late.data], [409, { error: 'stage-changed' }])
      }
      assert.deepEqual(state(), before)
      hub.destroy()
    }
  }
})

test('control socket: a change is for the game it names, and Start for the game that is still chosen', async t => {
  const { call, state } = await openLink(t, { players: 2 })
  // Someone else picks another game before a slow tap on this one's settings arrives.
  assert.equal((await call('/choose', { game: 'draw' })).data.chosen, 'draw')
  const slow = await call('/set', { game: 'match', key: 'length', value: 'long' })
  assert.equal(slow.status, 200)
  assert.equal(slow.data.chosen, 'draw')
  assert.deepEqual(slow.data.options.map(row => [row.key, row.value]), [['pack', 'test-kids'], ['length', 'once'], ['time', 'normal']])
  assert.equal(state().settings.options.match.length, 'long')

  const before = state()
  const start = await call('/start', { game: 'match', room: 'room-1', stage: 1 })
  assert.deepEqual([start.status, start.data], [409, { error: 'game-changed' }])
  assert.deepEqual(state(), before)
})

test('control socket: another game in the middle of a round, and a pause. What cannot be played stops nothing', async t => {
  const { call, state } = await openLink(t, { players: 2 })
  const now = async () => (await call('/now')).data
  assert.deepEqual(await now(), { room: 'room-1', camera: false, asleep: false, paused: null, rest: false })
  const room = 'room-1'
  const first = (await call('/play', { game: 'match', room, stage: 1 })).data
  assert.deepEqual([first.room.status, first.room.game, first.chosen], ['playing', 'match', 'match'])
  assert.equal((await call('/pause', { game: 'match', room })).status, 200)
  assert.equal((await now()).paused, 'asked')
  assert.equal((await call('/pause', { game: 'draw', room })).data.error, 'not-now', 'it names the game')
  assert.equal((await call('/go-on', { game: 'match', room })).status, 200)
  assert.equal((await now()).paused, null)

  const second = (await call('/play', { game: 'draw', room, stage: first.room.stage })).data
  assert.deepEqual([second.room.status, second.room.game, second.chosen, second.room.players.length], ['lobby', null, 'draw', 2], 'the screen before it')
  const late = await call('/play', { game: 'match', room, stage: first.room.stage })
  assert.deepEqual([late.status, late.data.error], [409, 'stage-changed'], 'the second of two taps stops nothing')
  assert.equal((await call('/play', { game: 'match', room: 'room-2', stage: second.room.stage })).data.error, 'stage-changed')
  await call('/remove', { room, playerId: 'p2' })
  const on = state().status
  if (on === 'playing') assert.equal((await call('/play', { game: 'draw', room, stage: state().stageNumber })).data.error, 'needs-players')
  assert.equal(state().status, on)

  const again = (await call('/play', { game: 'match', room, stage: state().stageNumber })).data
  assert.equal((await call('/stop', { game: 'match', room, stage: again.room.stage })).data.room.status, 'lobby')
  assert.equal((await call('/stop', { game: 'match', room, stage: state().stageNumber })).data.error, 'not-now')
})

const sample = await loadModule(join(SAMPLES_DIR, 'sample-secret'), 'sample-secret')

test('control socket: says what a game needs, and answers when a game is broken', async t => {
  const needing = need => ({ ...sample, manifest: { ...sample.manifest, id: `needs-${need}`, needs: [need] } })
  const broken = { ...sample, manifest: { ...sample.manifest, id: 'broken' }, rules: { ...sample.rules, skip() { throw new Error('no') } } }
  const problems = []
  const { call, state } = await openLink(t, {
    players: 5,
    packs: [makeKidsPack()],
    modules: [needing('photos'), needing('words'), broken],
    onProblem: id => problems.push(id),
  })
  const { games } = (await call('/state')).data
  assert.deepEqual(games.map(({ id, ok, why }) => [id, ok, why]), [
    ['match', true, null], ['draw', true, null], ['needs-photos', false, 'photos'], ['needs-words', false, 'words'], ['broken', true, null],
  ])
  for (const id of ['needs-photos', 'needs-words']) {
    assert.deepEqual((await call('/choose', { game: id })).data, { error: id }) // It stays what somebody else chose.
    assert.equal(state().settings.chosen, 'match')
  }
  assert.equal(state().status, 'lobby')

  await call('/choose', { game: 'broken' })
  const started = await call('/start', { game: 'broken', room: 'room-1', stage: 1 })
  assert.equal(started.status, 200)
  assert.equal(started.data.room.canSkip, false)
  assert.equal((await call('/state')).data.room.status, 'results')
  assert.deepEqual(problems, ['broken'])
})

test('control socket: the results come in the order of their places, also when points say otherwise', async t => {
  const crab = { ...sample, rules: { ...sample.rules,
    start: () => ({ state: { over: false }, points: { p1: 9, p2: 1, p4: 5 } }),
    deadline: () => null,
    seat: state => ({ state }),
    skip: () => ({ state: { over: true } }),
    tv: () => ({}),
    phone: () => ({}),
    finished: ({ over }) => (over
      ? { moment: { text: 'The crab got away' }, standings: [{ id: 'p3', place: 1, note: '12 coconuts' }, { id: 'p5', place: 2 }, { id: 'p2', place: 2 }, { id: 'p1', place: 4 }] }
      : null),
  } }
  const { call, state, room, seat, hub } = await openLink(t, { players: 5, modules: [crab] })
  const rows = ({ data }) => data.room.players.map(({ id, place, score }) => [id, place, score])
  await call('/choose', { game: 'sample-secret' })
  assert.deepEqual(rows(await call('/state')).map(([id, place]) => [id, place]), [1, 2, 3, 4, 5].map(n => [`p${n}`, null]))
  const started = await call('/start', { game: 'sample-secret', room: 'room-1', stage: 1 })
  assert.deepEqual(rows(started), [['p1', null, 9], ['p2', null, 1], ['p3', null, 0], ['p4', null, 5], ['p5', null, 0]])

  const over = await call('/skip', { room: 'room-1', stage: state().stageNumber })
  assert.equal(over.data.room.status, 'results')
  assert.deepEqual(rows(over), [['p3', 1, 0], ['p5', 2, 0], ['p2', 2, 1], ['p1', 4, 9], ['p4', null, 5]])
  for (const [id, place] of rows(over)) {
    const tokenHash = state().players.find(player => player.id === id).tokenHash
    assert.equal(room().view({ role: 'player', tokenHash }).ownPlace, place)
  }
  assert.deepEqual(room().view({ role: 'tv' }).standings.map(({ id, place }) => [id, place]), rows(over).map(([id, place]) => [id, place]))
  assert.doesNotMatch(JSON.stringify(over.data), /coconuts|crab|note|moment/)

  // Whoever left is gone, and whoever joined since comes last, with no place.
  hub.dispatch({ type: 'leave', tokenHash: hashToken('tok-5') })
  assert.ok(seat(6).ok)
  assert.deepEqual(rows(await call('/state')), [['p3', 1, 0], ['p2', 2, 1], ['p1', 4, 9], ['p4', null, 5], ['p6', null, 0]])
})

test('control socket: places by points, Remove in the results, and a game without points', async t => {
  const byPoints = { ...sample, rules: { ...sample.rules,
    start: () => ({ state: { over: false }, points: { p1: 3, p2: 9, p3: 3 }, used: ['secret-id'] }),
    deadline: () => null,
    seat: state => ({ state }),
    skip: () => ({ state: { over: true } }),
    tv: () => ({}),
    phone: () => ({}),
    finished: ({ over }) => (over ? { moment: { text: 'Most coconuts' } } : null),
  } }
  const play = async module => {
    const link = await openLink(t, { players: 4, modules: [module] })
    await link.call('/choose', { game: 'sample-secret' })
    const started = await link.call('/start', { game: 'sample-secret', room: 'room-1', stage: 1 })
    assert.equal(started.data.room.status, 'playing')
    assert.doesNotMatch(JSON.stringify(started.data), /used|secret-id/)
    const over = await link.call('/skip', { room: 'room-1', stage: link.state().stageNumber })
    return { ...link, started, over }
  }
  const rows = ({ data }) => data.room.players.map(({ id, place, score }) => [id, place, score])

  const { over, call, room } = await play(byPoints)
  assert.deepEqual(rows(over), [['p2', 1, 9], ['p1', 2, 3], ['p3', 2, 3], ['p4', 4, 0]])
  const removed = await call('/remove', { room: 'room-1', playerId: 'p1' })
  assert.deepEqual(rows(removed), [['p2', 1, 9], ['p3', 2, 3], ['p4', 4, 0]])
  const tv = room().view({ role: 'tv' })
  assert.deepEqual(tv.standings.map(({ id, place }) => [id, place]), [['p2', 1], ['p3', 2], ['p4', 4]])
  assert.deepEqual(tv.players.map(({ id }) => id), ['p2', 'p3', 'p4'])

  // The same fields, with null for every score and place, in the order people sit.
  const quiet = await play({
    ...byPoints,
    manifest: { ...sample.manifest, points: false },
    rules: { ...byPoints.rules, start: () => ({ state: { over: false } }) },
  })
  const seated = [1, 2, 3, 4].map(n => [`p${n}`, null, null])
  assert.deepEqual([rows(quiet.started), rows(quiet.over)], [seated, seated])
  assert.deepEqual(Object.keys(quiet.over.data.room.players[0]), Object.keys(over.data.room.players[0]))
})

test('control socket: a shelf of 64 games with the longest names fits in its answer', async t => {
  const modules = Array.from({ length: 62 }, (_, i) => ({ ...sample, manifest: { ...sample.manifest, id: `${'g'.repeat(17)}-${10 + i}` } }))
  const link = await openLink(t, { modules, pictures: new Map(modules.map(({ manifest }) => [manifest.id, '<svg/>'])) })
  const { status, data } = await link.call('/shelf')
  assert.deepEqual([status, data.games?.length], [200, 64])
  const size = games => Buffer.byteLength(JSON.stringify({ games }))
  assert.ok(size(data.games) > CONTROL_MAX_RESPONSE_BYTES)
  assert.ok(size(data.games.map(game => ({ ...game, plays: '1 to 6, take turns' }))) < CONTROL_MAX_SHELF_BYTES)
})

test('the largest answer, TV view and phone view there can be, with 12 new games beside the older two', () => {
  const wide = '\u{1F965}'
  const values = Array.from({ length: 4 }, (_, i) => ({ value: `${'v'.repeat(14)}-${i}`, label: wide.repeat(20) }))
  const options = [1, 2, 3].map(i => ({ key: `${'k'.repeat(14)}-${i}`, label: wide.repeat(20), value: values[3].value, values }))
  const ended = { ...sample.rules,
    start: () => ({ state: {} }),
    finished: () => ({
      moment: { text: wide.repeat(40) },
      standings: Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}`, place: 1, note: wide.repeat(40) })),
    }),
  }
  const modules = Array.from({ length: 12 }, (_, i) => ({
    ...sample,
    rules: ended,
    manifest: { ...sample.manifest, id: `${'g'.repeat(17)}-${10 + i}`, title: wide.repeat(24), needs: i ? ['photos'] : [], options },
  }))
  const room = createRoom({
    now: 0, id: 'f'.repeat(16), random: mulberry32(5), packs: [makeKidsPack(), makeWordsPack()], modules,
  })
  const { code } = room.getState()
  for (let i = 1; i <= 8; i++) {
    assert.equal(room.dispatch({ type: 'join', code, tokenHash: `t${i}`, avatar: `avatar-0${i}`, little: true }, 0).ok, true)
    assert.equal(room.dispatch({ type: 'set-name', tokenHash: `t${i}`, name: '\u{20000}'.repeat(12) }, 0).ok, true)
  }
  room.dispatch({ type: 'choose', game: modules[0].manifest.id }, 0)
  const size = value => Buffer.byteLength(JSON.stringify(value), 'utf8')
  assert.equal(CONTROL_MAX_RESPONSE_BYTES, 8 * 1024)
  const sizes = () => ({
    answer: size(answerFor(room)),
    tv: size(room.view({ role: 'tv' })),
    phone: size(room.view({ role: 'player', tokenHash: 't1' })),
  })
  const lobby = sizes()
  assert.ok(room.dispatch({ type: 'start-game', tokenHash: 't1', game: modules[0].manifest.id, stage: 1 }, 0).ok)
  assert.equal(room.view({ role: 'tv' }).standings.filter(entry => entry.note).length, 8)
  const results = sizes()
  for (const { answer, tv, phone } of [lobby, results]) {
    assert.ok(answer < 7 * 1024, `the answer is ${answer} bytes`)
    assert.ok(tv < MAX_TV_VIEW_BYTES - 1024, `the TV's view is ${tv} bytes`)
    assert.ok(phone < MAX_PHONE_VIEW_BYTES - 1024, `the phone's view is ${phone} bytes`)
  }
})

test('control socket: a 400 never changes anything, only the first request on a connection counts, and starting leaves the umask alone', async t => {
  const now = 50_000
  const room = createRoom({ now, random: mulberry32(1), packs: [makeKidsPack(), makeWordsPack()] })
  const hub = createRoomHub({ room, now: () => now, random: mulberry32(2), autoTimer: false })
  t.after(() => hub.destroy())
  const settings = () => room.getState().settings
  const options = {
    controlDir: makeControlDir(), hub, games: room.getState().games, packs: room.getState().packs,
    getSettings: settings,
    changeSetting: change(hub),
  }
  const mask = process.umask()
  const starting = startControlLink(options)
  const masks = new Set()
  const watch = setInterval(() => masks.add(process.umask()), 0)
  for (let i = 0; i < 20; i++) {
    masks.add(process.umask())
    await Promise.resolve()
  }
  const link = await starting
  clearInterval(watch)
  t.after(() => link.close())
  assert.deepEqual([...masks], [mask])
  assert.equal(lstatSync(link.socketPath).mode & 0o777, CONTROL_SOCKET_MODE)

  const raw = text => new Promise((resolve, reject) => {
    const socket = createConnection(link.socketPath, () => socket.write(text))
    const chunks = []
    socket.on('data', chunk => chunks.push(chunk))
    socket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('error', reject)
  })
  const post = (path, fields) => {
    const body = JSON.stringify(fields)
    return `POST ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
  }
  const before = settings()
  assert.match(await raw(post('/choose', { game: 'draw' }) + 'GARBAGE\r\n\r\n'), /^HTTP\/1\.1 400/)
  assert.deepEqual(settings(), before)

  await raw(post('/set', { game: 'match', key: 'time', value: 'relaxed' }) + post('/choose', { game: 'draw' }))
  assert.equal(settings().chosen, 'match', 'a second request on the same connection never counts')
})

// ---- Family off island

const farHouse = () => {
  const asked = []
  const at = { phase: 'closed', msLeft: null, names: false, link: null, linkNo: 0, noLinkMs: null, ended: null, knocks: [], doorIsFull: false, guests: [], secretField: 'x' }
  const answers = {}
  const say = (name, ...args) => {
    asked.push([name, ...args])
    return answers[name] ?? { ok: true }
  }
  return {
    asked, at, answers,
    state: () => at,
    open: options => say('open', options), close: () => say('close'), letIn: id => say('letIn', id), remove: id => say('remove', id),
    newLink: () => say('newLink'), showNames: show => say('showNames', show),
  }
}

test('control socket: /far is off without a relay, and says no to everything', async t => {
  const { call } = await openLink(t)
  assert.deepEqual([(await call('/far')).status, (await call('/far')).data], [200, { phase: 'off' }])
  for (const [path, body] of [['/far/open', { names: false }], ['/far/close', {}], ['/far/link', {}], ['/far/let-in', { id: 'g1' }]]) {
    const { status, data: answer } = await call(path, body)
    assert.deepEqual([status, answer], [409, { error: 'not-set-up' }], path)
  }
})

test('control socket: /far tells everything but the link, which has a request of its own', async t => {
  const far = farHouse()
  const { call, state } = await openLink(t, { getFar: () => far })
  const before = state()
  const link = 'https://play.example.test/#' + 'a'.repeat(32)
  const somebody = { id: 'g1', name: 'Isa', place: 'Seattle', zone: 'America/Los_Angeles', playerId: null, line: true }
  Object.assign(far.at, { phase: 'open', msLeft: 5_000, link, linkNo: 2, knocks: [{ ...somebody, avatar: 'x', key: 'secret' }], guests: [{ ...somebody, id: 'g2', playerId: 'p4' }] })
  const wanted = {
    phase: 'open', msLeft: 5_000, names: false, hasLink: true, linkNo: 2, noLinkMs: null, doorIsFull: false,
    knocks: [somebody], guests: [{ ...somebody, id: 'g2', playerId: 'p4' }], ended: null,
  }
  assert.deepEqual((await call('/far')).data, wanted)
  assert.deepEqual((await call('/far/link', {})).data, { link })
  const writes = [
    ['/far/open', { names: true }, ['open', { names: true }]], ['/far/close', {}, ['close']], ['/far/new-link', {}, ['newLink']],
    ['/far/names', { show: true }, ['showNames', true]], ['/far/let-in', { id: 'g1' }, ['letIn', 'g1']], ['/far/remove', { id: 'g1' }, ['remove', 'g1']],
  ]
  for (const [path, body, asked] of writes) {
    assert.deepEqual((await call(path, body)).data, wanted, path)
    assert.deepEqual(far.asked.pop(), asked)
    for (const bad of [{ ...body, extra: 1 }, ...Object.keys(body).flatMap(key => [{}, { [key]: 1 }, { [key]: 'NOT ONE' }])]) {
      assert.equal((await call(path, bad)).status, 400, path + JSON.stringify(bad))
    }
    assert.equal(far.asked.length, 0)
  }
  for (const [said, heard] of [['unknown', 'unknown'], ['full', 'full'], ['not-now', 'not-now'], ['already', 'already'], ['no-line', 'no-line'], ['invalid', 'not-now']]) {
    far.answers.letIn = { ok: false, code: said }
    const { status, data } = await call('/far/let-in', { id: 'g1' })
    assert.deepEqual([status, data], [409, { error: heard }])
  }
  Object.assign(far.at, { link: null })
  assert.deepEqual((await call('/far/link', {})).data, { error: 'not-now' })
  assert.equal((await call('/far')).data.hasLink, false)
  assert.deepEqual(state(), before, 'the state of the games is another answer')
})

test('control socket: /camera tells which device it is and what it does, and the code only to whoever asks for one', async t => {
  const none = await openLink(t)
  assert.deepEqual((await none.call('/camera')).data, { off: true })
  for (const path of ['/camera/code', '/camera/remove']) assert.equal((await none.call(path, { of: null })).status, 409, path)

  const houseCamera = createHouseCamera({ now: () => 0, newCode: () => 'c'.repeat(12) })
  const { call } = await openLink(t, { hubOptions: { houseCamera } })
  const nobody = { off: false, rev: null, name: null, doing: null, wanted: false }
  assert.deepEqual((await call('/camera')).data, nobody)
  assert.deepEqual((await call('/camera/code', { of: null })).data, { code: 'c'.repeat(12) })
  assert.deepEqual((await call('/camera')).data, nobody, 'the code is no part of the state')
  assert.equal(houseCamera.add('a'.repeat(64), 'c'.repeat(12), 'iPad'), null)
  const { rev, ...ipad } = (await call('/camera')).data
  assert.deepEqual(ipad, { off: false, name: 'iPad', doing: 'asleep', wanted: false })
  for (const path of ['/camera/code', '/camera/remove']) {
    for (const body of [{}, { of: 1 }, { of: rev, extra: 1 }]) assert.equal((await call(path, body)).status, 400, path)
    // Somebody's page still shows none, or the one before.
    for (const of of [null, 'x'.repeat(8)]) {
      const { status, data } = await call(path, { of })
      assert.deepEqual([status, data], [409, { error: 'changed' }], path)
    }
  }
  assert.equal(houseCamera.who().name, 'iPad')
  assert.deepEqual((await call('/camera/code', { of: rev })).data, { code: 'c'.repeat(12) })
  assert.deepEqual((await call('/camera/remove', { of: rev })).data, nobody)
  assert.equal(houseCamera.who(), null)
})

test('control socket: /people says who lives here and who is in, puts them in and out, and keeps the list', async t => {
  const none = await openLink(t)
  assert.deepEqual((await none.call('/people')).data, { off: true })
  assert.equal((await none.call('/people/guest', {})).status, 409)

  const { call, state } = await openLink(t, { hubOptions: { people: createPeople({ now: () => 0 }) } })
  assert.deepEqual((await call('/people')).data, { off: false, people: [], guests: [], medals: true })
  const kai = { person: 'h0', name: 'Kai', avatar: 'avatar-01', colorSlot: 0, little: false, in: true, last: false }
  assert.deepEqual((await call('/people/add', { name: 'Kai', little: false })).data, { off: false, people: [kai], guests: [], medals: true }, 'and is in')
  assert.equal(state().noPhone[0].name, 'Kai')
  assert.deepEqual((await call('/people/guest', {})).data.guests, ['g0'])
  assert.deepEqual((await call('/people/out', { person: 'g0' })).data.guests, [])
  assert.deepEqual((await call('/people/out', { person: 'h0' })).data.people, [{ ...kai, in: false }])
  assert.equal((await call('/people/in', { person: 'h0' })).data.people[0].in, true)
  assert.equal((await call('/people/change', { person: 'h0', name: 'Kaimana', avatar: 'avatar-05', little: true })).data.people[0].name, 'Kaimana')
  for (const [path, body, error] of [
    ['/people/add', { name: 'Kaimana', little: false }, 'name-taken'], ['/people/add', { name: '<b>', little: false }, 'bad-person'],
    ['/people/in', { person: 'h7' }, 'unknown-person'], ['/people/remove', { person: 'h7' }, 'unknown-person'],
  ]) assert.deepEqual(await call(path, body).then(({ status, data }) => [status, data]), [409, { error }], path)
  for (const [path, body] of [
    ['/people/in', { person: 'g0' }], ['/people/in', { person: 'p1' }], ['/people/in', {}], ['/people/guest', { person: 'h0' }], ['/people/add', { name: 'X' }],
    ['/people/add', { name: 1, little: false }], ['/people/medals', {}], ['/people/medals', { on: 1 }], ['/people/change', { person: 'h0', name: 'X' }],
  ]) assert.equal((await call(path, body)).status, 400, path + JSON.stringify(body))
  assert.equal((await call('/people/medals', { on: false })).data.medals, false)
  assert.equal(state().medals, null)
  assert.equal((await call('/people/medals', { on: true })).data.medals, true)
  assert.deepEqual((await call('/people/remove', { person: 'h0' })).data, { off: false, people: [], guests: [], medals: true })
  assert.equal(state().noPhone.length, 0)
})

test('control socket: a house full of people with the longest names fits in an answer, and so does the TV’s page of it', async t => {
  const people = createPeople({ now: () => 0 })
  const four = '𞤀'
  const { call, hub, state } = await openLink(t, { hubOptions: { people } })
  for (let n = 0; n < 12; n++) assert.equal(people.add({ name: four.repeat(11) + String.fromCharCode(97 + n), little: true }).ok, true)
  hub.dispatch({ type: 'people', people: people.list() })
  for (let n = 0; n < 8; n++) assert.equal((await call('/people/in', { person: 'h' + n })).status, 200)
  assert.equal((await call('/people/in', { person: 'h8' })).data.error, 'room-full')
  const size = value => Buffer.byteLength(JSON.stringify(value))
  assert.ok(size((await call('/people')).data) < CONTROL_MAX_RESPONSE_BYTES)
  hub.dispatch({ type: 'operator-open', game: state().settings.chosen })
  assert.ok(size(hub.getRoom().view({ role: 'tv' }, 50_000)) < MAX_TV_VIEW_BYTES)
})

test('control socket: the fullest evening there can be fits in an answer', () => {
  const four = '𞤀'
  const somebody = n => ({ id: 'g' + (99_990 + n), name: four.repeat(12), place: four.repeat(20), zone: 'A'.repeat(64), playerId: 'p' + n, line: false })
  const far = { state: () => ({
    phase: 'open', msLeft: 10_800_000.123, names: true, link: 'https://' + 'a'.repeat(200) + '/#' + 'a'.repeat(32), linkNo: 999_999, noLinkMs: null, ended: null,
    knocks: [1, 2, 3].map(somebody), doorIsFull: true, guests: [4, 5, 6, 7].map(somebody),
  }) }
  assert.ok(Buffer.byteLength(JSON.stringify(farAnswer(far, '/far').body)) < CONTROL_MAX_RESPONSE_BYTES)
})
