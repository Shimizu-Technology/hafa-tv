import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import {
  MAX_MESSAGE_BYTES,
  RECONNECT_MS,
  checkSocketOwnership,
  createTvLink,
  formatGameMessage,
  parseDaemonMessage,
} from './tv-link.mjs'

let root
let seq = 0

before(() => {
  root = mkdtempSync(join(tmpdir(), 'htv-link-'))
})

after(() => {
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function makeSocketDir() {
  const dir = join(root, `d${++seq}`)
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  return dir
}

async function startFakeDaemon(sockPath, { mode = 0o660 } = {}) {
  const received = []
  const sockets = new Set()
  const waiters = []
  let activeSocket = null

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred()) {
        const w = waiters.splice(i, 1)[0]
        w.resolve()
      }
    }
  }

  const server = createServer(socket => {
    sockets.add(socket)
    activeSocket = socket
    let buf = ''
    socket.on('data', chunk => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 1)
        received.push(line)
        notify()
      }
    })
    socket.on('close', () => {
      sockets.delete(socket)
      if (activeSocket === socket) activeSocket = null
      notify()
    })
    socket.on('error', () => socket.destroy())
    notify()
  })

  server.listen(sockPath)
  await once(server, 'listening')
  chmodSync(sockPath, mode)

  return {
    server,
    received,
    getSocket: () => activeSocket,
    sendRaw(raw) {
      if (!activeSocket || activeSocket.destroyed) throw new Error('No active daemon connection')
      activeSocket.write(raw)
    },
    sendJson(obj) {
      this.sendRaw(`${JSON.stringify(obj)}\n`)
    },
    waitFor(pred, timeoutMs = 2_000) {
      if (pred()) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Fake daemon wait timeout')), timeoutMs)
        waiters.push({
          pred,
          resolve: () => {
            clearTimeout(timer)
            resolve()
          },
        })
      })
    },
    async close() {
      for (const s of sockets) s.destroy()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

const ATTEMPT_A = '0123456789abcdef0123456789abcdef'
const ATTEMPT_B = 'fedcba9876543210fedcba9876543210'

test('protocol framing accepts exactly the six fixed messages and rejects every malformed line', () => {
  assert.equal(MAX_MESSAGE_BYTES, 256)
  assert.equal(RECONNECT_MS, 2_000)

  // Exact outbound byte-for-byte messages.
  assert.equal(formatGameMessage('armed', ATTEMPT_A), `{"type":"armed","attempt":"${ATTEMPT_A}"}\n`)
  assert.equal(formatGameMessage('shown', ATTEMPT_A), `{"type":"shown","attempt":"${ATTEMPT_A}"}\n`)
  assert.equal(formatGameMessage('finish', ATTEMPT_A), `{"type":"finish","attempt":"${ATTEMPT_A}"}\n`)
  assert.throws(() => formatGameMessage('open', ATTEMPT_A))
  assert.throws(() => formatGameMessage('armed', 'short'))
  assert.throws(() => formatGameMessage('armed', ATTEMPT_A.toUpperCase()))

  // Valid inbound messages.
  assert.deepEqual(
    parseDaemonMessage(Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}","tv":"192.0.2.10"}`)),
    { type: 'open', attempt: ATTEMPT_A, tv: '192.0.2.10' },
  )
  assert.deepEqual(
    parseDaemonMessage(Buffer.from(`{"type":"matched","attempt":"${ATTEMPT_A}"}`)),
    { type: 'matched', attempt: ATTEMPT_A },
  )
  assert.deepEqual(
    parseDaemonMessage(Buffer.from(`{"type":"gone","attempt":"${ATTEMPT_A}"}`)),
    { type: 'gone', attempt: ATTEMPT_A },
  )

  // Every bad frame is rejected.
  const badLines = [
    Buffer.alloc(0),
    Buffer.from('not json'),
    Buffer.from([0xff, 0xfe, 0x00]),
    Buffer.from('null'),
    Buffer.from('[]'),
    Buffer.from(`{"type":"armed","attempt":"${ATTEMPT_A}"}`),
    Buffer.from(`{"type":"unknown","attempt":"${ATTEMPT_A}"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}","tv":"192.0.2.10","extra":1}`),
    Buffer.from(`{"type":"matched","attempt":"${ATTEMPT_A}","tv":"192.0.2.10"}`),
    Buffer.from(`{"type":"gone","attempt":"${ATTEMPT_A}","reason":"home"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A.toUpperCase()}","tv":"192.0.2.10"}`),
    Buffer.from(`{"type":"open","attempt":"0123","tv":"192.0.2.10"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}","tv":"::1"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}","tv":"192.0.2.01"}`),
    Buffer.from(`{"type":"open","attempt":"${ATTEMPT_A}","tv":"999.0.2.10"}`),
    Buffer.from(`{"type":"matched","attempt":"${ATTEMPT_A}"}\r`),
    Buffer.from(`{"type":"matched","attempt":"${ATTEMPT_A}","pad":"${'a'.repeat(230)}"}`),
  ]
  for (const bad of badLines) {
    assert.equal(parseDaemonMessage(bad), null, `expected rejection for: ${bad.toString('utf8')}`)
  }
})

test('ownership checks verify directory (0750), socket (0660), uid/gid, and refuse symlinks or regular files', async t => {
  const uid = process.geteuid()
  const gid = process.getegid()

  const dir = makeSocketDir()
  const sockPath = join(dir, 'games.sock')
  const daemon = await startFakeDaemon(sockPath, { mode: 0o660 })
  t.after(() => daemon.close())

  // Valid owner + group + modes passes.
  assert.deepEqual(checkSocketOwnership(sockPath, uid, gid), { ok: true })

  // Wrong uid or gid fails.
  assert.equal(checkSocketOwnership(sockPath, uid + 1, gid).ok, false)
  assert.equal(checkSocketOwnership(sockPath, uid, gid + 1).ok, false)

  // Wrong socket permissions fail.
  chmodSync(sockPath, 0o666)
  assert.equal(checkSocketOwnership(sockPath, uid, gid).ok, false)
  chmodSync(sockPath, 0o660)

  // Wrong directory permissions fail.
  chmodSync(dir, 0o755)
  assert.equal(checkSocketOwnership(sockPath, uid, gid).ok, false)
  chmodSync(dir, 0o750)

  // Regular file instead of socket fails.
  const regularDir = makeSocketDir()
  const regularFile = join(regularDir, 'games.sock')
  writeFileSync(regularFile, '')
  chmodSync(regularFile, 0o660)
  assert.equal(checkSocketOwnership(regularFile, uid, gid).ok, false)

  // Symlinked socket fails.
  const symDir = makeSocketDir()
  const symSock = join(symDir, 'games.sock')
  symlinkSync(sockPath, symSock)
  assert.equal(checkSocketOwnership(symSock, uid, gid).ok, false)

  // Symlinked directory fails.
  const linkDir = join(root, `symdir-${++seq}`)
  symlinkSync(dir, linkDir)
  assert.equal(checkSocketOwnership(join(linkDir, 'games.sock'), uid, gid).ok, false)
})

async function waitUntil(pred, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() >= deadline) throw new Error('waitUntil timeout')
    await delay(10)
  }
}

test('tv-link exchanges all six messages, handles half-sent lines, reconnects after daemon restart, and closes on bad frames', async t => {
  const uid = process.geteuid()
  const gid = process.getegid()
  const dir = makeSocketDir()
  const sockPath = join(dir, 'games.sock')

  const inbox = []
  let connects = 0
  let disconnects = 0

  // Start link BEFORE daemon exists -> retries cleanly until daemon listens.
  const link = createTvLink({
    socketPath: sockPath,
    expectedUid: uid,
    expectedGid: gid,
    reconnectMs: 30,
    onMessage: msg => inbox.push(msg),
    onConnect: () => { connects += 1 },
    onDisconnect: () => { disconnects += 1 },
  })
  t.after(() => link.close())
  link.start()
  assert.equal(link.isConnected(), false)
  assert.equal(link.send('armed', ATTEMPT_A), false)

  const daemon1 = await startFakeDaemon(sockPath)
  t.after(() => daemon1.close())
  await waitUntil(() => daemon1.getSocket() !== null && connects === 1)
  assert.equal(link.isConnected(), true)

  // Half-sent line across two chunks + multiple messages in one chunk.
  const openLine = `{"type":"open","attempt":"${ATTEMPT_A}","tv":"192.0.2.10"}\n`
  daemon1.sendRaw(openLine.slice(0, 20))
  await delay(20)
  assert.equal(inbox.length, 0)
  daemon1.sendRaw(
    openLine.slice(20) +
    `{"type":"matched","attempt":"${ATTEMPT_A}"}\n` +
    `{"type":"gone","attempt":"${ATTEMPT_B}"}\n`,
  )
  await waitUntil(() => inbox.length === 3)
  assert.deepEqual(inbox, [
    { type: 'open', attempt: ATTEMPT_A, tv: '192.0.2.10' },
    { type: 'matched', attempt: ATTEMPT_A },
    { type: 'gone', attempt: ATTEMPT_B },
  ])

  // Send all three game-server messages and verify exact wire bytes.
  assert.equal(link.send('armed', ATTEMPT_A), true)
  assert.equal(link.send('shown', ATTEMPT_A), true)
  assert.equal(link.send('finish', ATTEMPT_A), true)
  await waitUntil(() => daemon1.received.length === 3)
  assert.deepEqual(daemon1.received, [
    `{"type":"armed","attempt":"${ATTEMPT_A}"}`,
    `{"type":"shown","attempt":"${ATTEMPT_A}"}`,
    `{"type":"finish","attempt":"${ATTEMPT_A}"}`,
  ])

  // Bad frame (unknown key) closes socket and fires onDisconnect, then reconnects.
  daemon1.sendRaw(`{"type":"gone","attempt":"${ATTEMPT_A}","extra":true}\n`)
  await waitUntil(() => disconnects === 1)
  await waitUntil(() => connects === 2 && daemon1.getSocket() !== null)

  // Oversized line without newline (> 256 bytes) closes socket immediately, then reconnects.
  daemon1.sendRaw('x'.repeat(260))
  await waitUntil(() => disconnects === 2)
  await waitUntil(() => connects === 3 && daemon1.getSocket() !== null)

  // Daemon restart: close daemon1, unlink socket, start daemon2 -> link reconnects automatically.
  await daemon1.close()
  try { unlinkSync(sockPath) } catch {}
  await waitUntil(() => disconnects === 3)

  const daemon2 = await startFakeDaemon(sockPath)
  t.after(() => daemon2.close())
  await waitUntil(() => connects === 4 && daemon2.getSocket() !== null)
  assert.equal(link.send('armed', ATTEMPT_B), true)
  await waitUntil(() => daemon2.received.length === 1)
  assert.equal(daemon2.received[0], `{"type":"armed","attempt":"${ATTEMPT_B}"}`)
})

test('tv-link refuses to connect when socket owner/mode fails check', async t => {
  const uid = process.geteuid()
  const gid = process.getegid()
  const dir = makeSocketDir()
  const sockPath = join(dir, 'games.sock')
  const daemon = await startFakeDaemon(sockPath, { mode: 0o660 })
  t.after(() => daemon.close())

  const reports = []
  const link = createTvLink({
    socketPath: sockPath,
    expectedUid: uid + 1,
    expectedGid: gid,
    reconnectMs: 25,
    report: ev => reports.push(ev),
  })
  t.after(() => link.close())
  link.start()
  await delay(90)
  assert.equal(link.isConnected(), false)
  assert.equal(daemon.getSocket(), null)
  assert.ok(reports.includes('tvLink:invalid-dir-owner'))
})
