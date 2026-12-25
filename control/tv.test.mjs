import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs, { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { hash, token } from './devices.mjs'
import { startControl } from './server.mjs'
import {
  createTvClient, parseAskResponse, parseGoResponse, parseKeyResponse, parsePauseResponse,
  parseResumeResponse, parseStateResponse, TV_APPS, TV_KEYS, TV_OUTCOMES, TV_REFUSED
} from './tv.mjs'

let root, tlsDirectory
let fixtureIndex = 0

before(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ht-tv-')))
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

function tvConfiguration(overrides = {}) {
  const index = ++fixtureIndex
  const publishedDir = join(root, 'pub-' + index)
  const statusDir = join(root, 'st-' + index)
  for (const dir of [publishedDir, statusDir]) {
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
      db.prepare("INSERT INTO devices (id, name, role, token_hash, state, created, last_seen, rights) VALUES (?, 'Test device', ?, ?, 'active', ?, ?, ?)")
        .run(device.id, role, hash(device.browser.slice('__Host-hafa='.length)), time, time, device.rights ?? 'tv-apps')
    }
  } finally {
    db.close()
  }
}

async function createFakeTvSocket(statusDir, { mode = 0o660, initialState } = {}) {
  const sockPath = join(statusDir, 'tv.sock')
  const state = structuredClone(initialState ?? {
    reading: { on: 'hafaTV', app: null, age: 100 },
    live: true,
    busy: false,
    actions: ['return', ...TV_APPS],
    pause: null,
    last: null
  })
  const calls = []
  const tickets = new Map()
  const expiredTickets = new Map()
  let sends = 0
  let onCommand = null
  const sockets = new Set()

  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    let buf = Buffer.alloc(0)
    socket.on('data', async chunk => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length > 1024) {
        socket.destroy()
        return
      }
      const nl = buf.indexOf(0x0a)
      if (nl === -1) return
      const line = buf.subarray(0, nl).toString('utf8')
      let msg
      try { msg = JSON.parse(line) } catch { socket.destroy(); return }
      calls.push(msg)

      if (onCommand) {
        const custom = await onCommand(msg, socket, { state, tickets, expiredTickets })
        if (custom === 'HANDLED') return
        if (custom !== undefined) {
          if (typeof custom === 'string') socket.end(custom)
          else socket.end(JSON.stringify(custom) + '\n')
          return
        }
      }

      if (msg.command === 'state') {
        socket.end(JSON.stringify({ state }) + '\n')
        return
      }
      if (msg.command === 'ask') {
        if (!state.actions.includes(msg.what)) {
          socket.end(JSON.stringify({ refused: 'notListed' }) + '\n')
          return
        }
        if (state.busy) {
          socket.end(JSON.stringify({ refused: 'busy' }) + '\n')
          return
        }
        if (['off', 'otherInput', 'unreachable', 'needsPairing'].includes(state.reading.on)) {
          socket.end(JSON.stringify({ refused: state.reading.on }) + '\n')
          return
        }
        if (msg.what !== 'return' && state.reading.on === 'app' && state.reading.app === msg.what) {
          socket.end(JSON.stringify({ refused: 'alreadyOpen' }) + '\n')
          return
        }
        const id = randomBytes(16).toString('hex')
        const question = !(state.reading.on === 'hafaTV' && state.live)
        const ticket = {
          id,
          what: msg.what,
          question,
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
          socket.end(JSON.stringify({
            result: { id: msg.ticket, what: null, outcome: 'busy', pauseEnded: false, age: 0 }
          }) + '\n')
          return
        }
        const ticket = tickets.get(msg.ticket)
        if (ticket) {
          tickets.delete(msg.ticket)
          // Taking a turn cancels all other outstanding tickets, matching section 4.
          for (const [otherId, other] of tickets) {
            expiredTickets.set(otherId, other)
          }
          tickets.clear()
          sends += 1
          const pauseEnded = ticket.what === 'return' && state.pause !== null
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
          socket.end(JSON.stringify({
            result: { id: msg.ticket, what: expired.what, outcome: 'expired', pauseEnded: false, age: 0 }
          }) + '\n')
          return
        }
        socket.end(JSON.stringify({
          result: { id: msg.ticket, what: null, outcome: 'mayHaveSent', pauseEnded: false, age: 0 }
        }) + '\n')
        return
      }
      if (msg.command === 'pause') {
        state.pause = { left: msg.minutes * 60_000 }
        socket.end(JSON.stringify({ pause: state.pause }) + '\n')
        return
      }
      if (msg.command === 'resume') {
        state.pause = null
        socket.end(JSON.stringify({ pause: null }) + '\n')
        return
      }
      socket.destroy()
    })
  })
  server.listen(sockPath)
  await once(server, 'listening')
  chmodSync(sockPath, mode)

  return {
    sockPath,
    state,
    calls,
    tickets,
    expiredTickets,
    get sends() { return sends },
    setHandler(fn) { onCommand = fn },
    completeLast(outcome, { on, app, live, pauseEnded } = {}) {
      if (!state.last) return
      state.busy = false
      state.last = {
        ...state.last,
        outcome,
        ...(pauseEnded !== undefined && { pauseEnded }),
        age: 10
      }
      if (on !== undefined) state.reading = { on, app: app ?? null, age: 10 }
      if (live !== undefined) state.live = live
    },
    close() {
      for (const s of sockets) s.destroy()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

test('wire parser validates exact schema and rejects every tampered shape', () => {
  const id = 'a'.repeat(32)
  assert.ok(parseStateResponse({
    state: { reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: ['return', 'YouTube'], pause: null, last: null }
  }))
  // Extra keys, missing keys, Jellyfin in actions, app set when on != app, float ms, wrong ID; game is allowed in actions and state.game.
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: [], pause: null, last: null }, extra: 1 }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: 'YouTube', age: 0 }, live: true, busy: false, actions: [], pause: null, last: null } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'app', app: null, age: 0 }, live: false, busy: false, actions: [], pause: null, last: null } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: null, age: 1.5 }, live: true, busy: false, actions: [], pause: null, last: null } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: ['Jellyfin'], pause: null, last: null } }))
  for (const app of ['Spotify', 'Paramount+', 'Starz']) {
    assert.ok(parseStateResponse({ state: { reading: { on: 'app', app, age: 0 }, live: false, busy: false, actions: ['return', app], pause: null, last: null } }))
  }
  assert.ok(parseStateResponse({ state: { reading: { on: 'game', app: null, age: 0 }, live: false, busy: false, actions: ['return', 'game'], pause: null, last: null, game: 'on' } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'game', app: 'YouTube', age: 0 }, live: false, busy: false, actions: ['game'], pause: null, last: null } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: ['game'], pause: null, last: null, game: 'invalid' } }))
  assert.throws(() => parseStateResponse({ state: { reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: ['YouTube', 'YouTube'], pause: null, last: null } }))

  // The keys of the remote: a TV service from before them, or without any in its settings, leaves them out.
  const withKeys = keys => ({ state: {
    reading: { on: 'hafaTV', app: null, age: 0 }, live: true, busy: false, actions: [], pause: null, last: null, keys
  } })
  assert.deepEqual(parseStateResponse(withKeys(['ok', 'mute'])).state.keys, ['ok', 'mute'])
  assert.deepEqual(parseStateResponse(withKeys([])).state.keys, [])
  const { keys: _none, ...older } = withKeys([]).state
  assert.deepEqual(parseStateResponse({ state: older }).state.keys, [])
  const both = parseStateResponse({ state: { ...withKeys(['ok']).state, game: 'on' } }).state
  assert.deepEqual([both.keys, both.game], [['ok'], 'on'], 'the remote and the games together')
  for (const bad of [null, 'ok', ['ok', 'ok'], ['powerToggle'], [1], { ok: true }]) {
    assert.throws(() => parseStateResponse(withKeys(bad)), JSON.stringify(bad))
  }
  for (const word of ['sent', 'notTaken', 'mayHaveSent']) assert.deepEqual(parseKeyResponse({ key: word }), { key: word })
  assert.deepEqual(parseKeyResponse({ refused: 'busy' }), { refused: 'busy' })
  for (const bad of [{ key: 'opened' }, { key: 'sent', more: 1 }, { refused: 'no' }, {}, { key: null }]) {
    assert.throws(() => parseKeyResponse(bad))
  }

  // ask: ticket what must match expectedWhat; refused must be in allowed list.
  assert.ok(parseAskResponse({ ticket: { id, what: 'YouTube', question: false, on: 'hafaTV', app: null, left: 15000 } }, 'YouTube'))
  assert.throws(() => parseAskResponse({ ticket: { id, what: 'Netflix', question: false, on: 'hafaTV', app: null, left: 15000 } }, 'YouTube'))
  assert.throws(() => parseAskResponse({ ticket: { id: 'A'.repeat(32), what: 'YouTube', question: false, on: 'hafaTV', app: null, left: 15000 } }, 'YouTube'))
  assert.throws(() => parseAskResponse({ refused: 'unknownReason' }, 'YouTube'))

  // go: result ID and what must match expected ticket; mayHaveSent requires what === null; busy allows null or expectedWhat.
  assert.ok(parseGoResponse({ result: { id, what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.ok(parseGoResponse({ result: { id, what: null, outcome: 'mayHaveSent', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.ok(parseGoResponse({ result: { id, what: null, outcome: 'busy', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.ok(parseGoResponse({ result: { id, what: 'YouTube', outcome: 'busy', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id: 'b'.repeat(32), what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id, what: 'Netflix', outcome: 'opened', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id, what: 'Netflix', outcome: 'working', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id, what: 'Netflix', outcome: 'busy', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id, what: 'YouTube', outcome: 'mayHaveSent', pauseEnded: false, age: 0 } }, id, 'YouTube'))
  assert.throws(() => parseGoResponse({ result: { id, what: null, outcome: 'opened', pauseEnded: false, age: 0 } }, id, 'YouTube'))

  // pause & resume
  assert.ok(parsePauseResponse({ pause: { left: 900_000 } }))
  assert.ok(parsePauseResponse({ refused: 'failed' }))
  assert.throws(() => parsePauseResponse({ pause: null }))
  assert.throws(() => parsePauseResponse({ refused: 'busy' }))
  assert.ok(parseResumeResponse({ pause: null }))
  assert.ok(parseResumeResponse({ refused: 'failed' }))
  assert.throws(() => parseResumeResponse({ pause: { left: 10 } }))
})

test('tv.mjs enforces socket owner/mode/symlink checks and shares 1 s state cache across watchers', async t => {
  const config = tvConfiguration()
  let time = 10_000
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())

  // Wrong statusUid -> refuses to connect (0 socket calls).
  const wrongUid = createTvClient({ ...config, statusUid: process.geteuid() + 1 }, { now: () => time })
  t.after(() => wrongUid.close())
  assert.deepEqual(await wrongUid.readState(), { available: false, state: null })
  await assert.rejects(() => wrongUid.ask('YouTube', 'dev1'), { status: 503, message: 'tv-unavailable' })
  assert.equal(sock.calls.length, 0)

  // Wrong socket mode (0666 instead of 0660) -> refuses to connect.
  chmodSync(sock.sockPath, 0o666)
  const goodClient = createTvClient(config, { now: () => time, pollMs: 1000 })
  t.after(() => goodClient.close())
  assert.deepEqual(await goodClient.readState(), { available: false, state: null })
  assert.equal(sock.calls.length, 0)
  chmodSync(sock.sockPath, 0o660)

  // Symlinked statusDir -> refuses to connect.
  const linkDir = join(root, 'sym-status-' + (++fixtureIndex))
  symlinkSync(config.statusDir, linkDir)
  const symClient = createTvClient({ ...config, statusDir: linkDir }, { now: () => time })
  t.after(() => symClient.close())
  assert.deepEqual(await symClient.readState(), { available: false, state: null })
  assert.equal(sock.calls.length, 0)

  // Concurrent and rapid readState calls share ONE socket call within 1 second.
  const [r1, r2, r3] = await Promise.all([
    goodClient.readState(),
    goodClient.readState(),
    goodClient.readState()
  ])
  assert.equal(sock.calls.length, 1)
  assert.equal(r1.available, true)
  assert.equal(r2.available, true)
  assert.equal(r3.available, true)

  // Within 1 second (at +500 ms), readState returns the cached copy with adjusted age and 0 new socket calls.
  time += 500
  const cached = await goodClient.readState()
  assert.equal(sock.calls.length, 1)
  assert.equal(cached.stateAge, 500)
  assert.equal(cached.state.reading.age, 600)

  // After 1 second, next readState refreshes once.
  time += 500
  const fresh = await goodClient.readState()
  assert.equal(sock.calls.length, 2)
  assert.equal(fresh.stateAge, 0)

  // If the socket stops answering, state ages past 5 s and reports unavailable.
  sock.setHandler(() => 'HANDLED') // hang without replying
  const fastTimeoutClient = createTvClient(config, { now: () => time, commandTimeoutMs: 60, pollMs: 1000 })
  t.after(() => fastTimeoutClient.close())
  sock.setHandler(null)
  const okFirst = await fastTimeoutClient.readState()
  assert.equal(okFirst.available, true)
  sock.setHandler((_msg, s) => { s.destroy(); return 'HANDLED' })
  time += 4_500
  const stillFresh = await fastTimeoutClient.readState()
  assert.equal(stillFresh.available, true)
  assert.equal(stillFresh.stateAge, 4_500)
  time += 600 // total 5,100 ms > 5,000 ms
  const stale = await fastTimeoutClient.readState()
  assert.equal(stale.available, false)
  assert.equal(stale.state, null)
})

test('every outcome and refusal word passes through the HTTP routes and logs events', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  let time = Date.now()
  const control = await startControl(config, { now: () => time })
  t.after(() => control.close())
  const f = client(control)

  // Every refusal word from ask.
  for (const why of TV_REFUSED) {
    sock.setHandler(msg => msg.command === 'ask' ? { refused: why } : undefined)
    const reply = await f.post('/api/tv/open', { app: 'YouTube' }, member.browser)
    assert.equal(reply.status, 200, why)
    assert.deepEqual(reply.data, { refused: why })
    time += 70_000 // reset rate-limit window across loop iterations
  }

  // Every outcome word from go (including pauseEnded true and false).
  for (const outcome of TV_OUTCOMES) {
    const id = randomBytes(16).toString('hex')
    sock.setHandler(msg => {
      if (msg.command === 'ask') {
        return { ticket: { id, what: 'return', question: true, on: 'app', app: 'Netflix', left: 15_000 } }
      }
      if (msg.command === 'go') {
        return {
          result: {
            id,
            what: outcome === 'mayHaveSent' ? null : 'return',
            outcome,
            pauseEnded: outcome === 'changed' || outcome === 'notSent',
            age: 50
          }
        }
      }
    })
    const asked = await f.post('/api/tv/return', {}, owner.browser)
    assert.equal(asked.status, 200, outcome)
    assert.equal(asked.data.ticket.id, id)
    const went = await f.post('/api/tv/go', { ticket: id }, owner.browser)
    assert.equal(went.status, 200, outcome)
    assert.equal(went.data.result.outcome, outcome)
    assert.equal(went.data.result.pauseEnded, outcome === 'changed' || outcome === 'notSent')
    time += 70_000
  }

  // Events were written to SQLite (close server first because it holds EXCLUSIVE DB lock).
  await control.close()
  const db = new DatabaseSync(join(config.state, 'control.sqlite'), { readOnly: true })
  try {
    const actions = db.prepare("SELECT DISTINCT action FROM events WHERE action LIKE 'tv-%' ORDER BY action").all().map(r => r.action)
    assert.deepEqual(actions, ['tv-go', 'tv-open', 'tv-return'])
  } finally {
    db.close()
  }
})

test('two phones at once: foreign ticket refused, concurrent go produces one send and busy/expired for second', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const sock = await createFakeTvSocket(config.statusDir, {
    initialState: {
      reading: { on: 'app', app: 'Netflix', age: 100 },
      live: false,
      busy: false,
      actions: ['return', ...TV_APPS],
      pause: null,
      last: null
    }
  })
  t.after(() => sock.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const askA = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  const askB = await f.post('/api/tv/open', { app: 'Disney+' }, member.browser)
  assert.equal(askA.status, 200)
  assert.equal(askB.status, 200)
  assert.equal(askA.data.ticket.question, true)
  assert.equal(askB.data.ticket.question, true)

  // Device B cannot use Device A's ticket (refused before touching the socket).
  const callsBefore = sock.calls.length
  const stolen = await f.post('/api/tv/go', { ticket: askA.data.ticket.id }, member.browser)
  assert.deepEqual([stolen.status, stolen.data], [404, { error: 'invalid-ticket' }])
  assert.equal(sock.calls.length, callsBefore)

  // Phone A sends go -> takes turn (1 send).
  const goA = await f.post('/api/tv/go', { ticket: askA.data.ticket.id }, owner.browser)
  assert.equal(goA.status, 200)
  assert.equal(goA.data.result.outcome, 'working')
  assert.equal(sock.sends, 1)

  // Phone B sends go while A's turn is open -> busy, still only 1 send!
  const goB = await f.post('/api/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goB.status, 200)
  assert.equal(goB.data.result.outcome, 'busy')
  assert.equal(sock.sends, 1)

  // After A finishes, B's old ticket is expired/cancelled -> nothing sent, still only 1 send!
  sock.completeLast('opened', { on: 'app', app: 'YouTube', live: false })
  const goBLate = await f.post('/api/tv/go', { ticket: askB.data.ticket.id }, member.browser)
  assert.equal(goBLate.status, 200)
  assert.equal(goBLate.data.result.outcome, 'expired')
  assert.equal(sock.sends, 1)
})

test('member cannot pause or resume, invalid inputs refused, rate limit enforces 10/min per device, cross-site refused', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  let time = Date.now()
  const control = await startControl(config, { now: () => time })
  t.after(() => control.close())
  const f = client(control)

  // Member trying to pause or resume -> 403, 0 socket calls.
  assert.deepEqual(
    [
      (await f.post('/api/tv/pause', { minutes: 15 }, member.browser)).status,
      (await f.post('/api/tv/resume', {}, member.browser)).status
    ],
    [403, 403]
  )
  assert.equal(sock.calls.length, 0)

  // Owner pause and resume work for valid durations; invalid durations, Jellyfin, extra fields refused.
  for (const badApp of ['Paramount', 'Jellyfin', 'return', 'game', '', 123]) {
    const r = await f.post('/api/tv/open', { app: badApp }, owner.browser)
    assert.deepEqual([r.status, r.data], [400, { error: 'invalid-app' }])
  }
  assert.equal((await f.post('/api/tv/open', { app: 'YouTube', extra: 1 }, owner.browser)).status, 400)
  time += 70_000
  for (const badMin of [0, 10, 30, 45, 90, '15', null, 15.5]) {
    const r = await f.post('/api/tv/pause', { minutes: badMin }, owner.browser)
    assert.deepEqual([r.status, r.data], [400, { error: 'invalid-minutes' }])
  }
  time += 70_000
  assert.equal((await f.post('/api/tv/return', { extra: true }, owner.browser)).status, 400)
  assert.equal((await f.post('/api/tv/resume', { extra: true }, owner.browser)).status, 400)
  assert.equal((await f.post('/api/tv/go', { ticket: 'not-hex' }, owner.browser)).status, 400)
  assert.equal(sock.calls.length, 0)
  time += 70_000

  // Cross-site and wrong Origin refused before touching socket.
  assert.equal((await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await f.post('/api/tv/pause', { minutes: 15 }, owner.browser, { Origin: 'https://evil.test' })).status, 403)
  assert.equal(sock.calls.length, 0)

  // Owner pauses and resumes cleanly, and handles refused: 'failed'.
  const paused = await f.post('/api/tv/pause', { minutes: 60 }, owner.browser)
  assert.deepEqual([paused.status, paused.data], [200, { pause: { left: 3_600_000 } }])
  const resumed = await f.post('/api/tv/resume', {}, owner.browser)
  assert.deepEqual([resumed.status, resumed.data], [200, { pause: null }])
  sock.setHandler(msg => (msg.command === 'pause' || msg.command === 'resume') ? { refused: 'failed' } : undefined)
  assert.deepEqual((await f.post('/api/tv/pause', { minutes: 15 }, owner.browser)).data, { refused: 'failed' })
  assert.deepEqual((await f.post('/api/tv/resume', {}, owner.browser)).data, { refused: 'failed' })
  sock.setHandler(null)
  time += 70_000

  // 10 actions a minute per device (member gets 10, 11th returns 429 and does not touch socket).
  const callsBeforeBurst = sock.calls.length
  for (let i = 0; i < 10; i++) {
    const r = await f.post('/api/tv/open', { app: 'YouTube' }, member.browser)
    assert.equal(r.status, 200, `action ${i + 1}`)
  }
  assert.equal(sock.calls.length, callsBeforeBurst + 10)
  const limited = await f.post('/api/tv/open', { app: 'YouTube' }, member.browser)
  assert.deepEqual([limited.status, limited.data], [429, { error: 'slow-down' }])
  assert.equal(sock.calls.length, callsBeforeBurst + 10)

  // Owner's own bucket is unaffected by member's limit.
  const ownerOk = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  assert.equal(ownerOk.status, 200)

  // After a minute, member can act again.
  time += 60_001
  assert.equal((await f.post('/api/tv/open', { app: 'YouTube' }, member.browser)).status, 200)
})

test('device removed between ask and go, right before socket connect, and before reply is refused', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const owner2 = actor()
  const member = actor()
  const member2 = actor()
  await seed(config, { owner, secondOwner: owner2, member, member2 })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())

  let hookBeforeConnect = null
  let hookBeforeReply = null
  const control = await startControl(config, {
    tvOptions: {
      beforeConnect: async cmd => {
        if (hookBeforeConnect) {
          const fn = hookBeforeConnect
          hookBeforeConnect = null
          await fn(cmd)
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

  // 1. Device removed between ask and go -> go returns 403 and NEVER calls socket.
  const asked = await f.post('/api/tv/open', { app: 'YouTube' }, member.browser)
  assert.equal(asked.status, 200)
  assert.equal((await f.post('/api/devices/remove', { id: member.id }, owner.browser)).status, 200)
  const callsAfterRemove = sock.calls.length
  const deniedGo = await f.post('/api/tv/go', { ticket: asked.data.ticket.id }, member.browser)
  assert.deepEqual([deniedGo.status, deniedGo.data], [403, { error: 'access-denied' }])
  assert.equal(sock.calls.length, callsAfterRemove)
  assert.equal(sock.sends, 0)

  // 2. Device removed right before socket connect (after mutate committed) -> 403 and NEVER calls socket.
  const asked2 = await f.post('/api/tv/open', { app: 'YouTube' }, member2.browser)
  assert.equal(asked2.status, 200)
  const callsBeforeHook = sock.calls.length
  hookBeforeConnect = async cmd => {
    assert.equal(cmd, 'go')
    const removed = await f.post('/api/devices/remove', { id: member2.id }, owner.browser)
    assert.equal(removed.status, 200)
  }
  const deniedAtConnect = await f.post('/api/tv/go', { ticket: asked2.data.ticket.id }, member2.browser)
  assert.deepEqual([deniedAtConnect.status, deniedAtConnect.data], [403, { error: 'access-denied' }])
  assert.equal(sock.calls.length, callsBeforeHook)
  assert.equal(sock.sends, 0)

  // 3. Device removed after socket call but before HTTP reply -> 403 and reply withheld.
  hookBeforeReply = async url => {
    if (url === '/api/tv/open') {
      assert.equal((await f.post('/api/devices/remove', { id: owner2.id }, owner.browser)).status, 200)
    }
  }
  const deniedBeforeReply = await f.post('/api/tv/open', { app: 'YouTube' }, owner2.browser)
  assert.deepEqual([deniedBeforeReply.status, deniedBeforeReply.data], [403, { error: 'access-denied' }])
})

test('socket hanging at each step, tampered lines, and oversized lines return 503/unavailable without retrying', async t => {
  const config = tvConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  let time = Date.now()
  const control = await startControl(config, {
    now: () => time,
    tvOptions: { askTimeoutMs: 80, commandTimeoutMs: 80, writeTimeoutMs: 80, pollMs: 1000 }
  })
  t.after(() => control.close())
  const f = client(control)

  // Hang at state -> GET /api/tv returns available: false, settings still work!
  sock.setHandler(msg => msg.command === 'state' ? 'HANDLED' : undefined)
  const hungState = await f.http('/api/tv', { cookie: owner.browser })
  assert.deepEqual([hungState.status, hungState.data], [200, { available: false, state: null }])
  const settingsOk = await f.http('/api/settings', { cookie: owner.browser })
  assert.equal(settingsOk.status, 200)
  assert.equal(settingsOk.data.seconds, 8)

  // Hang at ask -> 503 tv-unavailable, exactly 1 socket call (no retry).
  sock.setHandler(msg => msg.command === 'ask' ? 'HANDLED' : undefined)
  const askCallsBefore = sock.calls.filter(c => c.command === 'ask').length
  const hungAsk = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  assert.deepEqual([hungAsk.status, hungAsk.data], [503, { error: 'tv-unavailable' }])
  assert.equal(sock.calls.filter(c => c.command === 'ask').length, askCallsBefore + 1)

  // Hang at go -> 503 tv-unavailable, exactly 1 socket call (no retry).
  sock.setHandler(null)
  const asked = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  assert.equal(asked.status, 200)
  sock.setHandler(msg => msg.command === 'go' ? 'HANDLED' : undefined)
  const goCallsBefore = sock.calls.filter(c => c.command === 'go').length
  const hungGo = await f.post('/api/tv/go', { ticket: asked.data.ticket.id }, owner.browser)
  assert.deepEqual([hungGo.status, hungGo.data], [503, { error: 'tv-unavailable' }])
  assert.equal(sock.calls.filter(c => c.command === 'go').length, goCallsBefore + 1)

  // Hang at pause and resume -> 503 tv-unavailable.
  sock.setHandler(msg => (msg.command === 'pause' || msg.command === 'resume') ? 'HANDLED' : undefined)
  assert.equal((await f.post('/api/tv/pause', { minutes: 15 }, owner.browser)).status, 503)
  assert.equal((await f.post('/api/tv/resume', {}, owner.browser)).status, 503)

  // Drop socket mid-reply on ask and go -> 503 and never retried.
  time += 70_000
  sock.setHandler((msg, s) => {
    if (msg.command === 'ask') { s.destroy(); return 'HANDLED' }
  })
  const droppedAskBefore = sock.calls.filter(c => c.command === 'ask').length
  assert.equal((await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)).status, 503)
  assert.equal(sock.calls.filter(c => c.command === 'ask').length, droppedAskBefore + 1)

  // Tampered lines: extra key, two lines, non-JSON, oversized > 4 KiB (including valid JSON padded with spaces), wrong app in ticket.
  time += 70_000
  const validAt4096 = '{"refused":"busy"}' + ' '.repeat(4096 - 19) + '\n'
  assert.equal(Buffer.byteLength(validAt4096, 'utf8'), 4096)
  sock.setHandler(() => validAt4096)
  const atLimit = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  assert.deepEqual([atLimit.status, atLimit.data], [200, { refused: 'busy' }])

  const validOver4096 = '{"refused":"busy"}' + ' '.repeat(4097 - 19) + '\n'
  assert.equal(Buffer.byteLength(validOver4096, 'utf8'), 4097)
  const tamperedCases = [
    JSON.stringify({ ticket: { id: 'a'.repeat(32), what: 'YouTube', question: false, on: 'hafaTV', app: null, left: 10000 }, extra: 1 }) + '\n',
    JSON.stringify({ ticket: { id: 'a'.repeat(32), what: 'Netflix', question: false, on: 'hafaTV', app: null, left: 10000 } }) + '\n',
    JSON.stringify({ refused: 'busy' }) + '\n' + JSON.stringify({ refused: 'busy' }) + '\n',
    'not-json\n',
    '{"refused":"busy"}', // missing trailing newline
    '{"refused":"' + 'x'.repeat(5000) + '"}\n',
    validOver4096
  ]
  for (const badLine of tamperedCases) {
    sock.setHandler(() => badLine)
    const r = await f.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
    assert.deepEqual([r.status, r.data], [503, { error: 'tv-unavailable' }], badLine.slice(0, 40))
  }
})

test('server restart invalidates old tickets while GET /api/tv still reads state.last by ID', async t => {
  const config = tvConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())

  const first = await startControl(config)
  const f1 = client(first)
  const ask1 = await f1.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  const ask2 = await f1.post('/api/tv/open', { app: 'Netflix' }, owner.browser)
  assert.equal(ask1.status, 200)
  assert.equal(ask2.status, 200)
  // Send go for ask1, leave ask2 unused.
  const go1 = await f1.post('/api/tv/go', { ticket: ask1.data.ticket.id }, owner.browser)
  assert.equal(go1.status, 200)
  sock.completeLast('unconfirmed')
  await first.close()

  // Restart control server: old ticket ask2 cannot be used, but state.last still has ask1's ID!
  const second = await startControl(config)
  t.after(() => second.close())
  const f2 = client(second)
  const callsBefore = sock.calls.length
  const staleGo = await f2.post('/api/tv/go', { ticket: ask2.data.ticket.id }, owner.browser)
  assert.deepEqual([staleGo.status, staleGo.data], [404, { error: 'invalid-ticket' }])
  assert.equal(sock.calls.length, callsBefore)

  const stateRes = await f2.http('/api/tv', { cookie: owner.browser })
  assert.equal(stateRes.status, 200)
  assert.equal(stateRes.data.available, true)
  assert.equal(stateRes.data.state.last.id, ask1.data.ticket.id)
  assert.equal(stateRes.data.state.last.outcome, 'unconfirmed')
})

test('without a TV service socket, GET /api/tv says unavailable while speed and message keep working', async t => {
  const config = tvConfiguration()
  const owner = actor()
  await seed(config, { owner })
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  const tvRes = await f.http('/api/tv', { cookie: owner.browser })
  assert.deepEqual([tvRes.status, tvRes.data], [200, { available: false, state: null }])

  const speedRes = await f.post('/api/settings/speed', { seconds: 15, version: 1 }, owner.browser)
  assert.equal(speedRes.status, 200)
  assert.equal(speedRes.data.seconds, 15)

  const msgRes = await f.post('/api/settings/message', { text: 'Still works', expiry: '1h', version: 1 }, owner.browser)
  assert.equal(msgRes.status, 200)
  assert.equal(msgRes.data.message.text, 'Still works')
})

test('tv.mjs reserves slots (2 asks max, 1 per device, 1 state, 1 action) and rechecks owner role right before pause', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const owner2 = actor()
  const member = actor()
  await seed(config, { owner, secondOwner: owner2, member })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())

  // 1. Two slow asks from two devices fill the ask lane; 3rd ask or 2nd from same device gets 503 slow-down,
  //    while state and go/pause/resume still run immediately in their reserved slots!
  const askSockets = []
  sock.setHandler((msg, socket) => {
    if (msg.command === 'ask') {
      askSockets.push(socket)
      return 'HANDLED'
    }
  })
  const clientCap = createTvClient(config, { askTimeoutMs: 1000, commandTimeoutMs: 500, maxConnections: 4 })
  t.after(() => clientCap.close())

  // Prepare a valid ticket before hanging asks so we can also test go during two slow asks.
  sock.setHandler(null)
  const preAsked = await clientCap.ask('YouTube', 'd0')
  assert.ok(preAsked.ticket)
  sock.setHandler((msg, socket) => {
    if (msg.command === 'ask') {
      askSockets.push(socket)
      return 'HANDLED'
    }
  })

  const ask1 = clientCap.ask('YouTube', 'd1').catch(e => e)
  // Wait for first ask to reach the socket (only 1 of 2 ask slots is used!).
  for (let i = 0; i < 40 && askSockets.length < 1; i++) await delay(5)
  assert.equal(askSockets.length, 1)

  // Same device (d1) gets 503 slow-down even while the second ask slot is still free (0 extra socket calls)!
  const sameDeviceOneSlot = await clientCap.ask('Hulu', 'd1').catch(e => e)
  assert.equal(sameDeviceOneSlot.status, 503)
  assert.equal(sameDeviceOneSlot.message, 'slow-down')
  assert.equal(askSockets.length, 1)

  // Second device (d2) DOES get the open second ask slot.
  const ask2 = clientCap.ask('Netflix', 'd2').catch(e => e)
  for (let i = 0; i < 40 && askSockets.length < 2; i++) await delay(5)
  assert.equal(askSockets.length, 2)

  // Third device (d3) gets 503 slow-down immediately with 0 extra socket calls.
  const thirdAsk = await clientCap.ask('Disney+', 'd3').catch(e => e)
  assert.equal(thirdAsk.status, 503)
  assert.equal(thirdAsk.message, 'slow-down')
  assert.equal(askSockets.length, 2)

  // Meanwhile state, pause, resume, and go ALL succeed in their reserved slots!
  const stateWhileBusy = await clientCap.readState()
  assert.equal(stateWhileBusy.available, true)
  const pauseWhileBusy = await clientCap.pause(15)
  assert.deepEqual(pauseWhileBusy, { pause: { left: 15 * 60_000 } })
  const resumeWhileBusy = await clientCap.resume()
  assert.deepEqual(resumeWhileBusy, { pause: null })
  const goWhileBusy = await clientCap.go(preAsked.ticket.id, 'd0')
  assert.equal(goWhileBusy.result.outcome, 'working')

  // Release the two slow asks.
  for (const s of askSockets) s.destroy()
  const [r1, r2] = await Promise.all([ask1, ask2])
  assert.equal(r1.status, 503)
  assert.equal(r2.status, 503)

  // Also test HTTP route returns 503 slow-down on 3rd concurrent ask.
  const httpAskSockets = []
  sock.setHandler((msg, socket) => {
    if (msg.command === 'ask') {
      httpAskSockets.push(socket)
      return 'HANDLED'
    }
  })
  const controlHttp = await startControl(config, { tvOptions: { askTimeoutMs: 1000, commandTimeoutMs: 500 } })
  t.after(() => controlHttp.close())
  const fHttp = client(controlHttp)
  const p1 = fHttp.post('/api/tv/open', { app: 'YouTube' }, owner.browser)
  const p2 = fHttp.post('/api/tv/open', { app: 'Netflix' }, owner2.browser)
  for (let i = 0; i < 40 && httpAskSockets.length < 2; i++) await delay(5)
  const p3 = await fHttp.post('/api/tv/open', { app: 'Hulu' }, member.browser)
  assert.deepEqual([p3.status, p3.data], [503, { error: 'slow-down' }])
  const stateHttp = await fHttp.http('/api/tv', { cookie: member.browser })
  assert.equal(stateHttp.status, 200)
  assert.equal(stateHttp.data.available, true)
  for (const s of httpAskSockets) s.destroy()
  await Promise.all([p1, p2])
  await controlHttp.close()

  // 2. Owner downgraded/removed right before pause socket connect -> 403, 0 socket calls.
  sock.setHandler(null)
  let downgradeOnce = true
  const control = await startControl(config, {
    tvOptions: {
      beforeConnect: async cmd => {
        if (cmd === 'pause' && downgradeOnce) {
          downgradeOnce = false
          const r = await f.post('/api/devices/remove', { id: owner2.id }, owner.browser)
          assert.equal(r.status, 200)
        }
      }
    }
  })
  t.after(() => control.close())
  const f = client(control)
  const callsBefore = sock.calls.length
  const denied = await f.post('/api/tv/pause', { minutes: 15 }, owner2.browser)
  assert.deepEqual([denied.status, denied.data], [403, { error: 'access-denied' }])
  assert.equal(sock.calls.length, callsBefore)
})

test('tv.mjs drops state reads started before pause, resume, or go, and rejects go with wrong what', async t => {
  const config = tvConfiguration()
  let time = 10_000
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  const tvClient = createTvClient(config, { now: () => time, pollMs: 1000, commandTimeoutMs: 1000 })
  t.after(() => tvClient.close())

  // Prime cache with unpaused state.
  const initial = await tvClient.readState()
  assert.equal(initial.available, true)
  assert.equal(initial.state.pause, null)

  // Advance past pollMs and start a slow state read that captured pre-pause state.
  time += 1200
  let releaseOldState = null
  sock.setHandler((msg, socket) => {
    if (msg.command === 'state' && !releaseOldState) {
      const snapshot = structuredClone(sock.state)
      releaseOldState = () => socket.end(JSON.stringify({ state: snapshot }) + '\n')
      return 'HANDLED'
    }
  })
  const slowRead = tvClient.readState()
  for (let i = 0; i < 40 && !releaseOldState; i++) await delay(5)
  assert.ok(releaseOldState)

  // While old state read is still in flight, pause succeeds!
  const paused = await tvClient.pause(60)
  assert.deepEqual(paused, { pause: { left: 60 * 60_000 } })

  // Now the old pre-pause state read finishes -> MUST be dropped (pause MUST NOT be undone!).
  releaseOldState()
  await slowRead
  const afterPause = await tvClient.readState()
  assert.equal(afterPause.available, true)
  assert.ok(afterPause.state.pause && afterPause.state.pause.left > 0)

  // Same for resume: start a slow state read capturing paused state, resume, release old read -> stays unpaused!
  time += 1200
  let releasePreResume = null
  sock.setHandler((msg, socket) => {
    if (msg.command === 'state' && !releasePreResume) {
      const snapshot = structuredClone(sock.state)
      releasePreResume = () => socket.end(JSON.stringify({ state: snapshot }) + '\n')
      return 'HANDLED'
    }
  })
  const slowPreResume = tvClient.readState()
  for (let i = 0; i < 40 && !releasePreResume; i++) await delay(5)
  assert.ok(releasePreResume)
  const resumed = await tvClient.resume()
  assert.deepEqual(resumed, { pause: null })
  releasePreResume()
  await slowPreResume
  const afterResume = await tvClient.readState()
  assert.equal(afterResume.available, true)
  assert.equal(afterResume.state.pause, null)

  // Same for go: start a slow state read capturing pre-go state, run ask+go, release old read -> last stays!
  sock.setHandler(null)
  const asked = await tvClient.ask('YouTube', 'dev1')
  time += 1200
  let releasePreGo = null
  sock.setHandler((msg, socket) => {
    if (msg.command === 'state' && !releasePreGo) {
      const snapshot = structuredClone(sock.state)
      releasePreGo = () => socket.end(JSON.stringify({ state: snapshot }) + '\n')
      return 'HANDLED'
    }
  })
  const slowPreGo = tvClient.readState()
  for (let i = 0; i < 40 && !releasePreGo; i++) await delay(5)
  assert.ok(releasePreGo)

  const went = await tvClient.go(asked.ticket.id, 'dev1')
  assert.equal(went.result.outcome, 'working')
  releasePreGo()
  await slowPreGo
  const afterGo = await tvClient.readState()
  assert.equal(afterGo.available, true)
  assert.equal(afterGo.state.last?.id, asked.ticket.id)
  assert.equal(afterGo.state.busy, true)

  // Item 14: go refuses a daemon result whose what doesn't match the ticket's what.
  sock.state.busy = false
  sock.state.last = null
  sock.setHandler(null)
  const askedNetflix = await tvClient.ask('Netflix', 'dev1')
  sock.setHandler(msg => {
    if (msg.command === 'go') {
      return {
        result: { id: msg.ticket, what: 'Peacock', outcome: 'opened', pauseEnded: false, age: 0 }
      }
    }
  })
  await assert.rejects(() => tvClient.go(askedNetflix.ticket.id, 'dev1'), { status: 503, message: 'tv-unavailable' })

  // Terminal go outcome (e.g. opened) forces next readState to fetch fresh reading instead of serving pre-go reading.
  sock.setHandler(null)
  sock.state.reading = { on: 'hafaTV', app: null, age: 10 }
  sock.state.live = true
  sock.state.busy = false
  sock.state.last = null
  time += 1200
  const preOpen = await tvClient.readState()
  assert.equal(preOpen.state.reading.on, 'hafaTV')
  const askedYt = await tvClient.ask('YouTube', 'dev1')
  sock.setHandler(msg => {
    if (msg.command === 'go') {
      sock.state.reading = { on: 'app', app: 'YouTube', age: 5 }
      sock.state.live = false
      const result = { id: msg.ticket, what: 'YouTube', outcome: 'opened', pauseEnded: false, age: 5 }
      sock.state.last = result
      return { result }
    }
  })
  const openedYt = await tvClient.go(askedYt.ticket.id, 'dev1')
  assert.equal(openedYt.result.outcome, 'opened')
  sock.setHandler(null)
  const postOpen = await tvClient.readState()
  assert.equal(postOpen.state.reading.on, 'app')
  assert.equal(postOpen.state.reading.app, 'YouTube')
})

test('a key of the remote is pressed once, by whoever may control the TV, with room for holding the volume', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const member = actor()
  await seed(config, { owner, member })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  const presses = () => sock.calls.filter(call => call.command === 'key').map(call => call.key)
  let answer = () => ({ key: 'sent' })
  sock.setHandler((msg, socket) => msg.command === 'key' ? answer(socket) : undefined)
  let time = Date.now()
  const control = await startControl(config, { now: () => time })
  t.after(() => control.close())
  const f = client(control)
  const number = () => randomBytes(16).toString('hex')
  const press = (body, browser = owner.browser, headers = {}) =>
    f.post('/api/tv/key', body, browser, { 'Hafa-Change': number(), ...headers })

  assert.equal((await press({ key: 'ok' }, member.browser)).status, 403)
  assert.equal((await press({ key: 'ok' }, null)).status, 403)
  for (const bad of [{ key: 'powerToggle' }, { key: 'ok', times: 3 }, {}, { key: ['ok'] }, { key: 1 }]) {
    const reply = await press(bad)
    assert.deepEqual([reply.status, reply.data], [400, { error: 'invalid-key' }])
  }
  assert.equal((await press({ key: 'ok' }, owner.browser, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  // Without a number a repeat by the browser itself couldn't be told from a second press.
  assert.deepEqual((await press({ key: 'ok' }, owner.browser, { 'Hafa-Change': undefined })).data, { error: 'invalid-change-number' })
  assert.deepEqual(presses(), [])

  for (const key of TV_KEYS) assert.deepEqual((await press({ key })).data, { key: 'sent' })
  assert.deepEqual(presses(), [...TV_KEYS])

  // The same request twice, at once or later, is one press with one answer.
  const same = number()
  const twice = await Promise.all([1, 2].map(() => press({ key: 'volumeUp' }, owner.browser, { 'Hafa-Change': same })))
  assert.deepEqual(twice.map(reply => reply.data), [{ key: 'sent' }, { key: 'sent' }])
  assert.deepEqual((await press({ key: 'volumeUp' }, owner.browser, { 'Hafa-Change': same })).data, { key: 'sent' })
  assert.equal(presses().length, TV_KEYS.length + 1)

  // An answer that got lost after the TV service had the key: nobody knows, and nothing sends it again.
  for (const lose of [socket => { socket.destroy(); return 'HANDLED' }, () => 'garbage\n', () => ({ key: 'maybe' })]) {
    answer = lose
    const count = presses().length
    const lost = number()
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await press({ key: 'ok' }, owner.browser, { 'Hafa-Change': lost })).data, { key: 'mayHaveSent' })
    }
    assert.equal(presses().length, count + 1)
  }
  answer = () => ({ refused: 'busy' })
  assert.deepEqual((await press({ key: 'ok' })).data, { refused: 'busy' })

  // Holding the volume has its own allowance. It takes nothing from the other buttons, nor they from it.
  answer = () => ({ key: 'sent' })
  time += 61_000
  for (let i = 0; i < 300; i++) assert.equal((await press({ key: 'volumeUp' })).status, 200, 'press ' + i)
  assert.deepEqual((await press({ key: 'volumeUp' })).data, { error: 'slow-down' })
  assert.equal((await f.post('/api/tv/pause', { minutes: 15 }, owner.browser)).status, 200)

  time += 61_000
  await sock.close()
  const gone = await press({ key: 'ok' })
  assert.deepEqual([gone.status, gone.data], [503, { error: 'tv-unavailable' }], 'nothing was sent, and it says so')
})

test('someone who loses the right just before the TV hears the key presses nothing', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const secondOwner = actor()
  await seed(config, { owner, secondOwner })
  const sock = await createFakeTvSocket(config.statusDir)
  t.after(() => sock.close())
  sock.setHandler(msg => msg.command === 'key' ? { key: 'sent' } : undefined)
  let hold = null
  const control = await startControl(config, { tvOptions: { beforeConnect: command => command === 'key' ? hold?.() : undefined } })
  t.after(() => control.close())
  const f = client(control)
  const press = () => f.post('/api/tv/key', { key: 'powerOff' }, owner.browser, { 'Hafa-Change': randomBytes(16).toString('hex') })
  assert.deepEqual((await press()).data, { key: 'sent' })
  hold = async () => {
    const reply = await f.post('/api/devices/remove', { id: owner.id }, secondOwner.browser)
    assert.equal(reply.status, 200)
  }
  assert.equal((await press()).status, 403)
  assert.equal(sock.calls.filter(call => call.command === 'key').length, 1)
})

test('POST /api/tv/game allows owners and members with “Start games” when game is listed, enforces ticket owner, and rejects extra body', async t => {
  const config = tvConfiguration()
  const owner = actor()
  const member = { ...actor(), rights: 'games' }
  await seed(config, { owner, member })
  const sock = await createFakeTvSocket(config.statusDir, {
    initialState: {
      reading: { on: 'hafaTV', app: null, age: 50 },
      live: true,
      busy: false,
      actions: ['return', 'game', ...TV_APPS],
      pause: null,
      last: null,
      game: 'ready'
    }
  })
  t.after(() => sock.close())
  const control = await startControl(config)
  t.after(() => control.close())
  const f = client(control)

  // Extra fields rejected before touching socket.
  assert.equal((await f.post('/api/tv/game', { extra: true }, member.browser)).status, 400)
  assert.equal(sock.calls.length, 0)

  // Member can ask for game and go with their own ticket.
  const asked = await f.post('/api/tv/game', {}, member.browser)
  assert.equal(asked.status, 200)
  assert.equal(asked.data.ticket.what, 'game')
  assert.equal(asked.data.ticket.question, false)

  // Owner cannot use member's game ticket.
  const stolen = await f.post('/api/games/tv/go', { ticket: asked.data.ticket.id }, owner.browser)
  assert.deepEqual([stolen.status, stolen.data], [404, { error: 'invalid-ticket' }])

  // Member runs go with their own ticket.
  const went = await f.post('/api/games/tv/go', { ticket: asked.data.ticket.id }, member.browser)
  assert.equal(went.status, 200)
  assert.equal(went.data.result.what, 'game')
  assert.equal(went.data.result.outcome, 'working')
  assert.equal(sock.sends, 1)

  // GET /api/tv exposes state.game when provided by the daemon.
  sock.completeLast('opened', { on: 'game', app: null, live: false })
  sock.state.game = 'on'
  const st = await f.http('/api/tv', { cookie: owner.browser })
  assert.equal(st.status, 200)
  assert.equal(st.data.state.reading.on, 'game')
  assert.equal(st.data.state.game, 'on')
  assert.ok(st.data.state.actions.includes('game'))
})
