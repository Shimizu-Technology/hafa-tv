// Offline served-grid tests for the combined seven-favorite viewer contract.
// Synthetic addresses and app mappings only. All HTTP exchanges stay in memory.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { gridHandler } from './proof.mjs'
import { vmGrid } from './served-grid.fixture.mjs'
import { nativeTrial } from './native-trial.mjs'
import { ORDER } from './destination.mjs'

const local = '192.0.2.1'
const tv = '192.0.2.2'
const jellyfin = '192.0.2.3'
const destination = 'http://' + local + ':8753/web/index.html'
const firmware = 'test-fw'
const binding = 'a'.repeat(64)

const app = n => ({ namespace: 1, appId: 'fixture-' + n })
const native = n => ({ firmware, launch: app(n + 10), readback: [app(n)] })
const mappings = {
  firmware,
  runtime: [app(0)],
  services: Object.fromEntries(ORDER.map((name, i) => [name, i ? native(i) : { manual: true }]))
}
const reading = n => JSON.stringify({
  STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: app(n).appId, NAME_SPACE: 1 } }
})
const drain = () => new Promise(resolve => setImmediate(resolve))

async function until(condition) {
  const deadline = Date.now() + 3000
  while (!condition()) {
    assert(Date.now() < deadline, 'served combined grid timed out')
    await drain()
  }
}

function makeFrontend({ enabled = () => true } = {}) {
  const server = new EventEmitter()
  const calls = []
  server.listening = false
  server.listen = (_, __, done) => { calls.push('bind'); server.listening = true; done() }
  server.close = done => { server.listening = false; calls.push('close'); done() }
  server.closeAllConnections = () => calls.push('drain')
  return {
    server,
    calls,
    adapter: {
      local,
      tv,
      jellyfin,
      review: {
        operatorApproved: true,
        trustedLan: true,
        storageReviewed: true,
        provenanceVerified: true,
        licenseCompatible: true,
        browserCompatible: true,
        tvLayoutVerified: true,
        approvedVersion: 'synthetic',
        observedVersion: 'synthetic'
      },
      createFrontend: () => server,
      quickConnectEnabled: enabled
    }
  }
}

async function combinedFixture({
  driver,
  createTrial = nativeTrial,
  origin = 'https://trial.invalid:8754',
  baseline = reading(0),
  result = 'accepted',
  disk,
  config = mappings,
  enabled = () => true,
  withFrontend = true,
  mutateHtml
} = {}) {
  const host = new URL(origin).host
  const selection = { generation: 1, authenticated: true, binding, firmware, mappings: config }
  let time = 0, record = null
  const store = disk ?? { binding, load: async () => record, save: async value => { record = value } }
  const launches = [], reads = [], calls = []
  const mac = driver ?? {
    snapshot: () => selection,
    current(request) {
      reads.push(request)
      return reads.length === 1 ? baseline : mac.next
    },
    launch(name, request) {
      launches.push({ name, request })
      return typeof result === 'function' ? result() : result
    },
    stop() { calls.push('stop') },
    forget() { calls.push('forget'); return true }
  }
  const fe = withFrontend ? makeFrontend({ enabled }) : null
  const trial = await createTrial({
    origin,
    store,
    mac,
    now: () => time,
    ...(fe ? { frontend: fe.adapter } : {})
  })
  const serve = gridHandler(
    host,
    tv,
    trial.page,
    () => {},
    fe?.server.listening ? { jellyfinLocal: local, combinedTrial: true } : { nativeTrial: true }
  )
  async function http(url, { method = 'POST', body = null, signal } = {}) {
    const response = { code: 200, headers: {} }
    const res = new EventEmitter()
    res.setHeader = (name, value) => { response.headers[name.toLowerCase()] = value }
    res.writeHead = code => { response.code = code }
    res.end = data => {
      assert(!res.writableEnded)
      res.writableEnded = true
      response.data = data
    }
    const close = () => res.emit('close')
    signal?.addEventListener('abort', close, { once: true })
    try {
      await serve({
        method,
        url,
        socket: { encrypted: true, remoteAddress: tv },
        headers: { host, origin, 'content-type': 'application/json' },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
      }, res)
    } finally {
      signal?.removeEventListener('abort', close)
    }
    if (url === '/' && mutateHtml && typeof response.data === 'string') {
      response.data = mutateHtml(response.data)
    }
    if (method === 'POST' && typeof response.data === 'string') {
      assert.doesNotMatch(response.data, /fixture-|synthetic-read-|synthetic-private-|appId|namespace|binding/)
    }
    return response
  }
  function advance(ms) {
    time += ms
    if (trial.operator) trial.operator.tick()
    else trial.tick()
  }
  return {
    ...trial,
    origin,
    http,
    now: () => time,
    elapse: advance,
    advance,
    mac,
    store,
    reads,
    launches,
    server: fe?.server ?? null
  }
}

async function openGrid(f, { action = 'start', transform, cancellation } = {}) {
  const start = await f.operator[action]()
  assert(start.ok, 'expected operator ' + action + ' to succeed')
  const screen = await vmGrid(f, transform, cancellation)
  await until(() => screen.comparing)
  assert.equal(screen.status.replaceAll(' ', ''), 'MatchonMac:' + f.page.comparison())
  assert(f.operator.match(start.attempt, f.page.comparison()))
  screen.advance(500)
  await until(() => /^Press OK to (open|test) /.test(screen.status) || screen.status.includes('not set up') || screen.status.includes('is unavailable'))
  return { screen, attempt: start.attempt }
}

function navigateTo(screen, index) {
  let presses = 0
  if (index >= 4) {
    screen.press('ArrowDown')
    presses++
  }
  for (let col = 0; col < index % 4; col++) {
    screen.press('ArrowRight')
    presses++
  }
  assert(presses <= 4, 'expected at most 4 directional presses')
  assert.equal(screen.focused, ORDER[index])
}

export { combinedFixture, openGrid, navigateTo, until, drain, destination, local, mappings, reading }
