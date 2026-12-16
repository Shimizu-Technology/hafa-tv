// ServedJourneyTests drives this child through the production channel on stdin/stdout.
// Each opening loads the actual served page, home.cjs and grid.cjs from gridHandler
// into an in-memory VM. Requests reach the handler as objects. No socket opens.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { vmGrid } from '../../../../served-grid.fixture.mjs'
import { supervisedHandoffTrial } from '../../../../integrated-trial.mjs'
import { journal } from '../../../../journal.mjs'
import { channel } from '../../../../operator.mjs'
import { gridHandler } from '../../../../proof.mjs'

const { HOME, LOCAL, NAME, TV } = process.env
assert(HOME && isAbsolute(HOME) && /^hafatv-combined-journey-[0-9a-f-]{36}$/i.test(basename(HOME)))
assert(LOCAL === '192.0.2.10' && NAME === 'launcher.example.test' && TV === '192.0.2.20')
const host = NAME + ':8754'
const origin = 'https://' + host
const firmware = 'synthetic-firmware'
const settle = () => new Promise(setImmediate)

const frontend = new EventEmitter()
frontend.listening = false
frontend.listen = (_port, _address, done) => { frontend.listening = true; done() }
frontend.close = done => { frontend.listening = false; done() }
frontend.closeAllConnections = () => {}

let now = 0
const store = journal(HOME)
const trial = await supervisedHandoffTrial({
  origin, store, now: () => now,
  mappings: { firmware, runtime: [{ namespace: 1, appId: 'synthetic-runtime' }],
    services: { Jellyfin: { manual: true } } },
  mac: {
    snapshot: () => ({ generation: 1, authenticated: true, firmware }),
    current: () => assert.fail('Jellyfin needs no native readback'),
    stop: () => {},
    forget: () => assert.fail('The Mac owns Forget. The child only stops.')
  },
  frontend: {
    local: LOCAL, tv: TV, jellyfin: '192.0.2.30',
    review: { operatorApproved: true, trustedLan: true, storageReviewed: true,
      provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
      approvedVersion: 'synthetic', observedVersion: 'synthetic' },
    createFrontend: () => frontend,
    quickConnectEnabled: () => true
  }
})

// Diagnostic lines stay in memory. Stdout carries the channel only.
const reports = []
const serve = gridHandler(host, TV, trial.page, line => reports.push(line), { jellyfinLocal: LOCAL })
const fixed = 'http://' + LOCAL + ':8753/web/index.html'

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
    await serve({ method, url: path, socket: { remoteAddress: TV, encrypted: true },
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

let page = null, previous = null, waitingRevision = null, closing = false
let sameChildReplays = 0
const pages = []

// A retired page's signed traffic is refused by the handler.
async function stale(old) {
  if (!old) return
  for (const packet of old.packets) assert.equal((await http('/event', { body: packet })).code, 404)
}

// The page enrolls and signs focus within its own ten seconds, then waits for Match.
async function focus() {
  await stale(page)
  previous = page
  now += 500
  page = await vmGrid({ http, origin, now: () => now, elapse(ms) { now += ms } })
  pages.push(page)
  await until(() => page.comparing && /^Match on Mac: /.test(page.status))
  assert.equal(page.focused, 'Jellyfin')
  assert.deepEqual(page.packets.map(packet => packet[0]), ['focus'])
}

// After Match, one heartbeat activates the page. Then the viewer moves and presses OK twice.
async function choose() {
  assert(frontend.listening)
  page.advance(500)
  await until(() => page.status === 'Press OK to open Jellyfin.')
  if (previous) {
    // An old page's signed choice cannot dispatch while this fresh page could.
    const old = previous.choices()
    assert.equal(old.length, 1)
    assert.equal((await http('/event', { body: old[0] })).code, 404)
    assert.deepEqual(trial.snapshot(), { state: 'active' })
    sameChildReplays++
  }
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')
  page.press()
  assert.match(page.status, /unavailable|Jellyfin only/)
  page.press('ArrowLeft')
  assert.equal(page.focused, 'Jellyfin')
  assert.equal(page.choices().length, 0)
  page.press()
  page.press()
  await until(() => page.navigation.length > 0)
  page.press()
  assert.deepEqual(page.navigation, [fixed])
  assert.equal(page.choices().length, 1)
  assert.deepEqual(trial.snapshot(), { state: 'confirmingJellyfin' })
  assert.equal((await http('/begin')).code, 404)
}

async function observe({ state, revision, comparison }) {
  if (closing) return
  if (state === 'waiting' && revision !== waitingRevision) {
    waitingRevision = revision
    await focus()
  } else if (state === 'comparing') {
    // Compare against the actual line being forwarded to the Mac.
    assert.equal(page.status, 'Match on Mac: ' + comparison.match(/..../g).join(' '))
  } else if (state === 'active' && page && !page.choices().length) {
    await choose()
  } else if (['confirmedJellyfin', 'warning', 'acknowledged', 'ended', 'pageEnded'].includes(state)) {
    assert.equal((await http('/begin')).code, 404)
    await stale(page)
    // Nothing navigates again without a fresh operator opening.
    for (const old of pages) assert(old.navigation.length <= 1 && old.choices().length <= 1)
  }
}

const output = new PassThrough()
let forward = Promise.resolve(), failed = false
output.on('data', chunk => {
  forward = forward.then(async () => {
    if (failed) return
    await observe(JSON.parse(chunk))
    process.stdout.write(chunk)
  }).catch(() => {
    failed = true
    process.stdout.write('fixture-failure\n')
    void session.stop()
  })
})
const session = channel({ trial, input: process.stdin, output, shutdown: () => { closing = true } })
session.done.then(async code => {
  await forward
  assert.equal(frontend.listening, false)
  assert(store.closed)
  // No served diagnostic carries the local frontend address.
  const clean = !failed && reports.every(line => !line.includes(LOCAL))
  process.exitCode = clean ? code : 1
  // Swift consumes this receipt after each child. Every page navigated at most once.
  process.once('exit', status => {
    if (status === 0 && clean && code === 0 && pages.length === 3 && pages.every(old => old.navigation.length === 1)) {
      writeFileSync(join(HOME, 'clean-exit'), JSON.stringify({ sameChildReplays, restartReplays: 0 }), { flag: 'wx' })
    }
  })
})
setTimeout(session.stop, 60_000).unref()
