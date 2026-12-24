import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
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
  CONTROL_SOCKET_MODE,
  CONTROL_SOCKET_NAME,
  buildControlState,
  hasNoAcl,
  startControlLink,
  verifyControlDirectory,
} from './control-link.mjs'
import { DRAW_READY_MS, DRAW_REVEAL_MS, DRAW_WATCH_MS } from './draw.mjs'
import { hashToken } from './http.mjs'
import { MATCH_GET_READY_MS, MATCH_REVEAL_MS } from './match.mjs'
import { createRoom } from './room.mjs'
import { START_GAME_SIGNAL } from './screen.mjs'
import { configFromEnv, startGames } from './server.mjs'
import { createRoomHub } from './stream.mjs'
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
  const baseOpts = {
    hub,
    packs: content.packs,
    getSettings: () => ({ game: 'match', pack: 'kids', matchLength: 'normal', drawLength: 'once', time: 'normal' }),
    setSetting: () => ({ ok: true }),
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
    settings: { game: 'match', pack: 'test-words', matchLength: 'short', drawLength: 'once', time: 'normal' },
  })
  const code = room.getState().code
  const rawTok1 = 'secret-raw-token-alpha-1111111111111111111'
  const rawTok2 = 'secret-raw-token-beta-22222222222222222222'
  const hash1 = hashToken(rawTok1)
  const hash2 = hashToken(rawTok2)

  function assertControlStateClean(stateObj, { expectedStatus, expectedGame, expectedCanSkip, expectedTurnPlayerId, secrets }) {
    assert.deepEqual(Object.keys(stateObj).sort(), ['packs', 'room', 'settings', 'v'])
    assert.equal(stateObj.v, 1)
    assert.deepEqual(Object.keys(stateObj.settings).sort(), ['drawLength', 'game', 'matchLength', 'pack', 'time'])
    if (expectedStatus === null) {
      assert.equal(stateObj.room, null)
    } else {
      assert.deepEqual(
        Object.keys(stateObj.room).sort(),
        ['canSkip', 'game', 'needed', 'players', 'stage', 'status', 'turnPlayerId'],
      )
      assert.equal(stateObj.room.status, expectedStatus)
      assert.equal(stateObj.room.game, expectedGame)
      assert.equal(stateObj.room.canSkip, expectedCanSkip)
      assert.equal(stateObj.room.turnPlayerId, expectedTurnPlayerId)
      for (const p of stateObj.room.players) {
        assert.deepEqual(
          Object.keys(p).sort(),
          ['avatar', 'away', 'connected', 'id', 'isHost', 'name', 'score'],
        )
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
    buildControlState({ settings: room.getState().settings, packs, room: null }),
    { expectedStatus: null, secrets: [code, rawTok1, hash1] },
  )

  // Lobby with unnamed player (name must be "").
  room.dispatch({ type: 'join', code, tokenHash: hash1, avatar: 'avatar-01' }, time)
  room.dispatch({ type: 'join', code, tokenHash: hash2, avatar: 'avatar-02' }, time)
  const lobbyState = buildControlState({ settings: room.getState().settings, packs, room })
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
      buildControlState({ settings: st.settings, packs, room }),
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
    buildControlState({ settings: room.getState().settings, packs, room }),
    { expectedStatus: 'results', expectedGame: 'match', expectedCanSkip: false, expectedTurnPlayerId: null, secrets: [code, rawTok1, hash1] },
  )

  // Draw and Guess: ready, draw-watch (with strokes), draw-guess, reveal, results.
  room.dispatch({ type: 'start-game', tokenHash: hash1, game: 'draw', packId: 'test-words', stage: room.getState().stageNumber }, time)
  for (const [stageCheck, expectedCanSkip] of [['ready', false], ['draw-watch', true], ['draw-guess', true], ['reveal', false]]) {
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
      buildControlState({ settings: curSt.settings, packs, room }),
      { expectedStatus: 'playing', expectedGame: 'draw', expectedCanSkip, expectedTurnPlayerId: 'p1', secrets },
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
  assert.equal(s0.data.settings.game, 'match')

  const preSet = await controlRequest(sock, 'POST', '/set', { key: 'matchLength', value: 'short' })
  assert.equal(preSet.status, 200)
  assert.equal(preSet.data.settings.matchLength, 'short')

  for (const [path, body] of [
    ['/start', { stage: 1 }],
    ['/skip', { stage: 1 }],
    ['/remove', { playerId: 'p1', stage: 1 }],
    ['/end', { stage: 1 }],
  ]) {
    const r = await controlRequest(sock, 'POST', path, body)
    assert.equal(r.status, 409)
    assert.deepEqual(r.data, { error: 'no-room' })
  }

  // Bad framing, extra keys, __proto__, unknown settings.
  assert.equal((await controlRequest(sock, 'POST', '/set', { key: 'game', value: 'draw', extra: 1 })).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/set', undefined, { rawBody: '{"__proto__":{"polluted":true},"key":"game","value":"draw"}' })).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/set', { key: '__proto__', value: 'polluted' })).status, 409)
  assert.deepEqual((await controlRequest(sock, 'POST', '/set', { key: 'pack', value: 'nope' })).data, { error: 'unknown-setting' })
  assert.equal((await controlRequest(sock, 'GET', '/state?extra=1')).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/state', {})).status, 400)
  assert.equal((await controlRequest(sock, 'GET', '/unknown')).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/start', { stage: '1' })).status, 400)
  assert.equal((await controlRequest(sock, 'POST', '/set', undefined, { rawBody: JSON.stringify({ key: 'game', value: 'x'.repeat(CONTROL_MAX_REQUEST_BYTES) }) })).status, 400)
  assert.equal(({}).polluted, undefined)

  // 2. Open TV session -> new room inherits pre-configured matchLength: 'short'!
  await daemon.waitFor(() => daemon.isConnected() && srv.tvLink.isConnected())
  const screenSend = makeHttpsClient(srv.screenPort, srv.screenOrigin)
  const guestSend = makeHttpsClient(srv.guestPort, srv.origin)
  guestSend.origin = srv.origin

  const tv = await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_1)
  const s1 = await controlRequest(sock, 'GET', '/state')
  assert.equal(s1.status, 200)
  assert.equal(s1.data.settings.matchLength, 'short')
  assert.equal(s1.data.room.status, 'lobby')
  assert.equal(srv.hub.getRoom().getState().settings.matchLength, 'short')

  // 3. Two settings changed at once from the TV and control socket: both land cleanly!
  const [tvSetRes, ctlSetRes] = await Promise.all([
    tv.sendSignal('Set time relaxed'),
    controlRequest(sock, 'POST', '/set', { key: 'drawLength', value: 'twice' }),
  ])
  assert.equal(tvSetRes.status, 200)
  assert.equal(ctlSetRes.status, 200)
  const afterBoth = await controlRequest(sock, 'GET', '/state')
  assert.equal(afterBoth.data.settings.time, 'relaxed')
  assert.equal(afterBoth.data.settings.drawLength, 'twice')
  assert.equal(afterBoth.data.settings.matchLength, 'short')

  // 4. Join 2 phones. Start at the exact same instant from TV, crown player, and control socket -> ONE game!
  const code = srv.hub.getRoom().getState().code
  const p1 = await joinPhone(guestSend, code, 'avatar-01')
  const p2 = await joinPhone(guestSend, code, 'avatar-02')
  t.after(() => { p1.close(); p2.close() })

  const lobbyStage = srv.hub.getRoom().getState().stageNumber
  const [tvStart, phoneStart, ctlStart] = await Promise.all([
    tv.sendSignal(START_GAME_SIGNAL),
    guestSend('/api/do', {
      method: 'POST',
      cookie: p1.cookie,
      body: { connection: p1.connection, type: 'start-game', game: 'match', packId: 'kids', stage: lobbyStage },
    }),
    controlRequest(sock, 'POST', '/start', { stage: lobbyStage }),
  ])
  assert.equal(tvStart.status, 200)
  assert.equal(srv.hub.getRoom().getState().status, 'playing')
  assert.equal(srv.hub.getRoom().getState().stageNumber, lobbyStage + 1)
  // At most one of phoneStart / ctlStart succeeded (or TV won and both got 409).
  const wins = (phoneStart.status === 200 ? 1 : 0) + (ctlStart.status === 200 ? 1 : 0)
  assert.ok(wins <= 1)
  if (phoneStart.status !== 200) assert.equal(phoneStart.status, 409)
  if (ctlStart.status !== 200) assert.equal(ctlStart.status, 409)

  // 5. Late remove and late end with old lobbyStage are refused (stage-changed), game untouched.
  const lateRm = await controlRequest(sock, 'POST', '/remove', { playerId: 'p2', stage: lobbyStage })
  assert.equal(lateRm.status, 409)
  assert.deepEqual(lateRm.data, { error: 'stage-changed' })
  const lateEnd = await controlRequest(sock, 'POST', '/end', { stage: lobbyStage })
  assert.equal(lateEnd.status, 409)
  assert.deepEqual(lateEnd.data, { error: 'stage-changed' })
  assert.equal(srv.hub.getRoom().getState().players.length, 2)
  assert.equal(srv.hub.getRoom().getState().status, 'playing')

  // 6. Valid POST /remove removes p2; valid POST /end closes room and sends `finish` to daemon (like TV End game).
  const curStage = srv.hub.getRoom().getState().stageNumber
  const rmOk = await controlRequest(sock, 'POST', '/remove', { playerId: 'p2', stage: curStage })
  assert.equal(rmOk.status, 200)
  assert.equal(rmOk.data.room.players.length, 1)

  const endOk = await controlRequest(sock, 'POST', '/end', { stage: srv.hub.getRoom().getState().stageNumber })
  assert.equal(endOk.status, 200)
  assert.equal(endOk.data.room, null)
  await daemon.waitFor(() => daemon.received.some(m => m.type === 'finish' && m.attempt === ATTEMPT_1))
  assert.equal(srv.screenController.getAttempt().finishing, true)

  // 7. Settings outlive the closed room and are handed to the next new room!
  daemon.send({ type: 'gone', attempt: ATTEMPT_1 })
  await delay(20)
  await openTvSession(daemon, screenSend, srv.screenOrigin, ATTEMPT_2)
  assert.deepEqual(srv.hub.getRoom().getState().settings, {
    game: 'match',
    pack: 'kids',
    matchLength: 'short',
    drawLength: 'twice',
    time: 'relaxed',
  })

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
  assert.deepEqual(freshState.data.settings, {
    game: 'match',
    pack: 'kids',
    matchLength: 'normal',
    drawLength: 'once',
    time: 'normal',
  })
})

test('control socket limits: max 4 connections, 1 request per connection, 2 s timeout, 8 KiB response cap, and stuck control clients never delay phones or TV', async t => {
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

  // 1. Hold 4 silent/stuck connections open (filling all 4 slots).
  const stuck = []
  for (let i = 0; i < CONTROL_MAX_CONNECTIONS; i++) {
    const s = createConnection(sockPath)
    await once(s, 'connect')
    s.write('POST /set HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 20\r\n\r\n{"key":')
    stuck.push(s)
  }
  t.after(() => { for (const s of stuck) s.destroy() })

  // 2. A 5th connection while 4 are active is closed immediately with no response bytes.
  const fifth = await new Promise(resolve => {
    const s5 = createConnection(sockPath)
    let receivedBytes = 0
    s5.on('data', chunk => { receivedBytes += chunk.length })
    s5.on('close', () => resolve({ closed: true, receivedBytes }))
    s5.on('error', () => {})
    s5.write('GET /state HTTP/1.1\r\nHost: localhost\r\n\r\n')
  })
  assert.equal(fifth.closed, true)
  assert.equal(fifth.receivedBytes, 0)

  // 3. While all 4 control sockets are stuck, phones and TV respond immediately without delay!
  const t0 = performance.now()
  const [phoneRes, tvRes] = await Promise.all([
    guestSend('/api/session', { method: 'POST' }),
    tv.sendSignal('pulse'),
  ])
  const elapsed = performance.now() - t0
  assert.equal(phoneRes.status, 200)
  assert.equal(tvRes.status, 200)
  assert.ok(elapsed < 200, `Phone/TV delayed by stuck control clients (${elapsed} ms)`)

  // 4. All 4 stuck control clients are forcibly closed by the timeout.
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
    packs: content.packs,
    getSettings: () => srv.getSettings(),
    setSetting: () => ({ ok: true }),
    maxResponseBytes: 32,
  })
  t.after(() => tinyLink.close())
  const oversizedRes = await controlRequest(tinyLink.socketPath, 'GET', '/state')
  assert.equal(oversizedRes.status, 500)
  assert.deepEqual(oversizedRes.data, { error: 'oversized' })
})

test('control socket POST /skip: skips active drawing turn, refuses not-now and late skip leaving next turn untouched', async t => {
  let now = 50_000
  const packs = [makeKidsPack(), makeWordsPack()]
  let settings = { game: 'draw', pack: 'test-kids', matchLength: 'normal', drawLength: 'once', time: 'normal' }
  const room = createRoom({ now, random: mulberry32(314), packs, settings })
  const hub = createRoomHub({
    room,
    now: () => now,
    random: mulberry32(315),
    autoTimer: false,
    onSettingsChanged: next => { settings = { ...next } },
  })
  t.after(() => hub.destroy())

  const dir = makeControlDir()
  const link = await startControlLink({
    controlDir: dir,
    hub,
    packs,
    getSettings: () => ({ ...settings }),
    setSetting: (k, v) => hub.dispatch({ type: 'set-up', key: k, value: v }),
  })
  t.after(() => link.close())

  const code = room.getState().code
  hub.join(hashToken('tok-1'), code, 'avatar-01')
  hub.join(hashToken('tok-2'), code, 'avatar-02')

  // In lobby: POST /skip returns 409 not-now.
  const skipLobby = await controlRequest(link.socketPath, 'POST', '/skip', { stage: room.getState().stageNumber })
  assert.equal(skipLobby.status, 409)
  assert.deepEqual(skipLobby.data, { error: 'not-now' })

  // Start Draw and Guess via POST /start.
  const started = await controlRequest(link.socketPath, 'POST', '/start', { stage: room.getState().stageNumber })
  assert.equal(started.status, 200)
  assert.equal(started.data.room.game, 'draw')
  assert.equal(started.data.room.canSkip, false)
  assert.equal(started.data.room.turnPlayerId, 'p1')

  // Advance to turn 1 draw-watch -> canSkip becomes true.
  now += DRAW_READY_MS
  const sWatch = await controlRequest(link.socketPath, 'GET', '/state')
  assert.equal(sWatch.status, 200)
  assert.equal(sWatch.data.room.canSkip, true)
  const turn1Stage = sWatch.data.room.stage

  // Valid POST /skip skips turn 1 to reveal.
  const skipped = await controlRequest(link.socketPath, 'POST', '/skip', { stage: turn1Stage })
  assert.equal(skipped.status, 200)
  assert.equal(skipped.data.room.canSkip, false)
  assert.equal(room.getState().game.stage, 'reveal')

  // Advance to turn 2 draw-watch (p2 drawing).
  now += DRAW_REVEAL_MS + DRAW_READY_MS
  const sTurn2 = await controlRequest(link.socketPath, 'GET', '/state')
  assert.equal(sTurn2.data.room.turnPlayerId, 'p2')
  assert.equal(sTurn2.data.room.canSkip, true)

  // Late POST /skip with turn 1 stage is refused (stage-changed) and leaves turn 2 untouched!
  const lateSkip = await controlRequest(link.socketPath, 'POST', '/skip', { stage: turn1Stage })
  assert.equal(lateSkip.status, 409)
  assert.deepEqual(lateSkip.data, { error: 'stage-changed' })
  assert.equal(room.getState().game.stage, 'draw-watch')
  assert.equal(room.getState().game.turn.drawerId, 'p2')

  // The drawer is removed: the reveal still runs, but nobody who's gone is named.
  const gone = await controlRequest(link.socketPath, 'POST', '/remove', { playerId: 'p2', stage: sTurn2.data.room.stage })
  assert.equal(gone.status, 200)
  assert.equal(gone.data.room.turnPlayerId, null)
})

test('control socket: a 400 never changes anything, only the first request on a connection counts, and starting leaves the umask alone', async t => {
  const packs = [makeKidsPack(), makeWordsPack()]
  let settings = { game: 'match', pack: 'test-kids', matchLength: 'normal', drawLength: 'once', time: 'normal' }
  const now = 50_000
  const room = createRoom({ now, random: mulberry32(1), packs, settings })
  const hub = createRoomHub({
    room, now: () => now, random: mulberry32(2), autoTimer: false,
    onSettingsChanged: next => { settings = { ...next } },
  })
  t.after(() => hub.destroy())
  const options = {
    controlDir: makeControlDir(), hub, packs,
    getSettings: () => ({ ...settings }),
    setSetting: (key, value) => hub.dispatch({ type: 'set-up', key, value }),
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
  const set = (key, value) => {
    const body = JSON.stringify({ key, value })
    return `POST /set HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
  }
  const before = { ...settings }
  assert.match(await raw(set('game', 'draw') + 'GARBAGE\r\n\r\n'), /^HTTP\/1\.1 400/)
  assert.deepEqual(settings, before)

  await raw(set('time', 'relaxed') + set('game', 'draw'))
  assert.equal(settings.game, 'match', 'a second request on the same connection never counts')
})
