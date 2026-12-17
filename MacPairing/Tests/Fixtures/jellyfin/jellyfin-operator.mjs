// Swift tests drive this child through the production jellyfinOperator on stdin/stdout.
// Settings and review parsing, the journal, trial, channel and served grid are real.
// The Jellyfin server reads, both listeners and the TV browser are in-memory
// stand-ins. No socket opens and nothing leaves the process.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { vmGrid } from '../../../../served-grid.fixture.mjs'
import { supervisedJournal } from '../../../../journal.mjs'
import { jellyfinOperator } from '../../../../jellyfin-operator.mjs'

const { HOME, LOCAL, NAME, TV, TV_BINDING, JELLYFIN } = process.env
assert(HOME && isAbsolute(HOME) && /^hafatv-jellyfin-operator-[0-9a-f-]{36}$/i.test(basename(HOME)))
// RFC 1918 examples only. The production settings reject documentation ranges.
assert(LOCAL === '10.0.0.10' && TV === '10.0.0.20' && JELLYFIN === '10.0.0.30' && NAME === 'launcher.example.test')
// The opaque binding the signed parent derived for the verified TV.
assert(/^[0-9a-f]{64}$/.test(TV_BINDING))
const host = NAME + ':8754'
const origin = 'https://' + host
const fixed = 'http://' + LOCAL + ':8753/web/index.html'
const settle = () => new Promise(setImmediate)

// Placeholders for the path checks. The in-memory launcher never uses them as TLS.
writeFileSync(join(HOME, 'cert.pem'), 'synthetic certificate', { flag: 'wx' })
writeFileSync(join(HOME, 'key.pem'), 'synthetic key', { flag: 'wx' })

function listener() {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_port, _address, done) => { server.listening = true; done() }
  server.close = done => { server.listening = false; done?.() }
  server.closeAllConnections = () => {}
  return server
}
const frontend = listener(), launcher = listener()
let handler = null, store = null, now = 0

const output = new PassThrough()
const operator = jellyfinOperator({
  env: { ...process.env, CERT: join(HOME, 'cert.pem'), KEY: join(HOME, 'key.pem') },
  input: process.stdin, output, now: () => now,
  openJournal: binding => store = supervisedJournal(HOME, binding),
  fetchVersion: () => '10.11.6',
  quickConnectEnabled: () => true,
  createFrontend: () => frontend,
  createLauncher: (_tls, serve) => { handler = serve; return launcher }
})

// The TV's request as the handler sees it, without a socket.
async function http(path, { method = 'POST', body = null, signal } = {}) {
  const res = new EventEmitter()
  let code = 200, data
  const headers = {}
  res.setHeader = (key, value) => { headers[key.toLowerCase()] = value }
  res.writeHead = value => { code = value }
  res.end = value => { data = value }
  const close = () => res.emit('close')
  signal?.addEventListener('abort', close, { once: true })
  try {
    await handler({ method, url: path, socket: { remoteAddress: TV, encrypted: true },
      headers: { host, origin, 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
    }, res)
  } finally {
    signal?.removeEventListener('abort', close)
  }
  return { code, data, headers }
}

async function until(predicate) {
  const end = Date.now() + 3000
  while (!predicate()) {
    assert(Date.now() < end, 'served page condition timed out')
    await settle()
  }
}

let page = null, waitingRevision = null
const pages = []

// A retired page's signed traffic is refused by the handler.
async function stale(old) {
  if (!old) return
  for (const packet of old.packets) assert.equal((await http('/event', { body: packet })).code, 404)
}

// Each accepted opening loads the served page, which enrolls and signs focus.
async function focus() {
  await stale(page)
  now += 500
  page = await vmGrid({ http, origin, now: () => now, elapse(ms) { now += ms } })
  pages.push(page)
  await until(() => page.comparing && /^Match on Mac: /.test(page.status))
  assert.equal(page.focused, 'Jellyfin')
}

// The saved Match waits for the TV. The next heartbeat receives active and
// the page answers that challenge at once, which alone lets the host report ready.
async function answer() {
  assert.match(page.status, /^Match on Mac: /)
  page.advance(500)
  await until(() => page.status === 'Press OK to open Jellyfin.')
}

// After ready the viewer presses OK twice. Exactly one navigation to the fixed page.
async function choose() {
  assert(frontend.listening)
  assert.equal(page.status, 'Press OK to open Jellyfin.')
  page.press()
  page.press()
  await until(() => page.navigation.length > 0)
  assert.deepEqual(page.navigation, [fixed])
  assert.equal(page.choices().length, 1)
}

async function observe({ state, revision, comparison }) {
  if (state === 'waiting' && revision !== waitingRevision) {
    waitingRevision = revision
    await focus()
  } else if (state === 'comparing') {
    assert.equal(page.status, 'Match on Mac: ' + comparison.match(/..../g).join(' '))
  } else if (state === 'matchSaved') {
    await answer()
  } else if (state === 'active' && page && !page.choices().length) {
    await choose()
  } else if (['confirmedJellyfin', 'warning', 'acknowledged', 'pageEnded'].includes(state)) {
    // Playback stays served. Nothing navigates again without a fresh opening.
    assert(frontend.listening)
    assert.equal((await http('/begin')).code, 404)
    await stale(page)
    for (const old of pages) assert(old.navigation.length <= 1 && old.choices().length <= 1)
  }
}

let forward = Promise.resolve(), failed = false, sent = ''
output.on('data', chunk => {
  forward = forward.then(async () => {
    if (failed) return
    for (const text of chunk.toString().split('\n').filter(Boolean)) {
      if (handler) await observe(JSON.parse(text))
      sent += text + '\n'
      process.stdout.write(text + '\n')
    }
  }).catch(() => {
    failed = true
    process.stdout.write('fixture-failure\n')
    void operator.stop()
  })
})

const code = await operator.done
await forward
// Every listener and the journal closed. No line carried a private value.
const clean = !failed && !frontend.listening && !launcher.listening && (!store || store.closed) &&
  [LOCAL, TV, JELLYFIN, NAME, TV_BINDING].every(value => !sent.includes(value))
process.exitCode = clean ? code : 1
// Swift reads this receipt after a clean child exit.
process.once('exit', status => {
  if (status === 0 && clean) {
    writeFileSync(join(HOME, 'clean-exit'), JSON.stringify({
      journal: !!store, pages: pages.length, navigations: pages.map(old => old.navigation.length)
    }), { flag: 'wx' })
  }
})
