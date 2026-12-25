import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { gridHandler } from './proof.mjs'
import { vmGrid } from './served-grid.fixture.mjs'
import { nativeTrial } from './native-trial.mjs'
import { integratedHost } from './integrated-host.mjs'
import { ORDER } from './destination.mjs'
import { EventEmitter } from 'node:events'

const origin = 'https://trial.invalid:8754'
const firmware = 'test-fw'
const app = n => ({ namespace: 1, appId: 'fixture-' + n })
const native = n => ({ firmware, launch: app(n + 10), readback: [app(n)] })
const mappings = { firmware, runtime: [app(0)], services: Object.fromEntries(
  ORDER.map((name, i) => [name, i ? native(i) : { manual: true }])) }
const reading = n => JSON.stringify({ STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: app(n).appId, NAME_SPACE: 1 } } })

async function viewer({ page, operator }, action = 'start') {
  const start = await operator[action]()
  assert(start.ok)
  const { id, tiles, challenge } = page.begin()
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const match = createHash('sha256').update(JSON.stringify([origin, id, pub])).digest('hex').slice(0, 12)
  let next = challenge
  function packet(name) {
    const data = Buffer.from(JSON.stringify([origin, id, next, name]))
    const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    return [name, name === 'focus' ? pub : null, sig.toString('base64')]
  }
  const focus = await page.submit(packet('focus'))
  assert.equal(focus.state, 'comparing')
  next = focus.challenge
  assert.equal(page.comparison(), match)
  return { tiles, packet, id: start.attempt, approve: () => operator.match(start.attempt, match) }
}

function fixture({ enabled = () => true, current = () => reading(0), store, config = mappings, forgotten = true } = {}) {
  let time = 0, record = null
  const session = { generation: 1, authenticated: true, firmware }
  const calls = []
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_, __, done) => { calls.push('bind'); server.listening = true; done() }
  server.close = done => { server.listening = false; calls.push('close'); done() }
  server.closeAllConnections = () => calls.push('drain')
  const frontend = { local: '192.0.2.1', tv: '192.0.2.2', jellyfin: '192.0.2.3',
    review: { operatorApproved: true, trustedLan: true, storageReviewed: true,
      provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
      approvedVersion: 'synthetic', observedVersion: 'synthetic' },
    createFrontend: () => server, quickConnectEnabled: enabled }
  const mac = { snapshot: () => session, current,
    stop() { calls.push('stop') }, forget() { calls.push('forget'); return forgotten } }
  const disk = store ?? { load: async () => record, save: async value => { record = value } }
  const host = integratedHost({ origin, store: disk, mappings: config, mac, frontend, now: () => time })
  return { ...host, disk, session, server, calls, advance(ms) { time += ms; host.operator.tick() } }
}

async function ready(options) {
  const h = fixture(options)
  assert((await h.operator.prepare()).ok)
  return h
}

test('three signed Jellyfin selections, local confirmations, Home and manual relaunches', async () => {
  const h = await ready()
  const { page, operator: op } = h
  assert.deepEqual(Object.keys(page).sort(), ['begin', 'comparison', 'live', 'submit'])
  let v = await viewer(h)
  assert(v.approve())
  for (let cycle = 0; cycle < 3; cycle++) {
    const ok = v.packet('Jellyfin')
    const accepted = page.submit(ok)
    assert.equal(await page.submit(ok), null)
    assert.equal((await accepted).state, 'simulated')
    const { id, sent } = op.status().attempt
    assert(sent)
    op.disconnect(v.id)
    assert.equal(op.readback(id, reading(0)), null)
    assert.equal(op.confirmJellyfin(v.id), null)
    assert.equal(op.confirmJellyfin(id).outcome, 'verified')
    assert.equal(op.confirmJellyfin(id), null)
    h.advance(16000)
    assert(h.server.listening)
    assert.equal(op.status().warning, null)
    v = await viewer(h, 'relaunch')
    assert.equal(await page.submit(ok), null)
    assert(v.approve())
  }
  assert.equal(op.outcomes().filter(o => o.target === 'Jellyfin' && o.outcome === 'verified').length, 3)
  h.advance(900000)
  assert.equal(op.status().session, null)
  assert(h.server.listening)
  await Promise.all([op.stop(), op.exit(), op.forget()])
  assert.equal(h.calls.at(-1), 'forget')
  assert.deepEqual(h.calls.slice(0, -1).sort(), ['bind', 'close', 'drain', 'stop'])
  assert.equal(page.begin(), null)
})

test('disabled Quick Connect leaves native choice usable and requires exact transition', async () => {
  const h = await ready({ enabled: () => false })
  const { operator: op, page } = h
  assert.equal(op.status().jellyfin.reason, 'disabled')
  const v = await viewer(h)
  assert(!v.tiles[0].enabled && v.tiles[1].enabled)
  assert(v.approve())
  assert.equal(await page.submit(v.packet('Jellyfin')), null)
  assert.equal((await page.submit(v.packet('YouTube'))).state, 'simulated')
  const { id } = op.status().attempt
  op.disconnect(v.id)
  assert.equal(op.readback(v.id, reading(1)), null)
  assert.equal(op.readback(id, reading(0)), null)
  assert.equal(op.readback(id, reading(1)).outcome, 'verified')
  assert.equal(op.readback(id, reading(1)), null)
  await op.stop()
  assert.deepEqual(h.calls, ['stop'])
})

for (const action of ['stop', 'forget', 'disconnect', 'changed', 'expired']) {
  test(action + ' during native baseline drops unsent choice', async () => {
    const read = Promise.withResolvers(), begun = Promise.withResolvers()
    const h = await ready({ current() { begun.resolve(); return read.promise } })
    const { operator: op } = h
    const v = await viewer(h)
    assert(v.approve())
    const pending = h.page.submit(v.packet('Netflix'))
    await begun.promise
    assert.equal((await op.relaunch()).ok, false)
    if (action === 'changed') h.session.generation++
    else if (action === 'expired') h.advance(10000)
    else await op[action](v.id)
    read.resolve(reading(0))
    assert.equal(await pending, null)
    assert.equal(op.status().warning, null)
    assert.equal(op.outcomes().at(-1).outcome, 'not-sent')
    await op.stop()
  })
}

test('late confirmation and restart require explicit acknowledgment without automatic retries', async () => {
  const h = await ready()
  const v = await viewer(h)
  assert(v.approve())
  await h.page.submit(v.packet('Jellyfin'))
  const { id } = h.operator.status().attempt
  h.advance(10000)
  assert.equal(h.operator.confirmJellyfin(id), null)
  await h.operator.forget()
  const next = await ready({ store: h.disk })
  const op = next.operator
  assert.equal((await op.start()).reason, 'warning')
  assert(await op.acknowledge(id))
  assert.equal(next.page.begin(), null)
  assert.equal(op.status().attempt, null)
  assert((await op.start()).ok)
  await op.stop()
})

test('no enrollment on failed authentication, no late preflight after Forget', async () => {
  const h = fixture({ enabled: () => new Promise(() => {}), forgotten: false })
  h.session.authenticated = false
  assert.equal((await h.operator.prepare()).reason, 'pairing')
  assert.equal((await h.operator.start()).ok, false)
  h.session.authenticated = true
  const prepare = h.operator.prepare()
  assert.equal(h.operator.confirmJellyfin('early'), null)
  assert.equal(h.operator.readback('early', reading(0)), null)
  assert.equal((await h.operator.forget()).reason, 'forget')
  assert.equal((await prepare).ok, false)
  assert.deepEqual(h.calls, ['stop', 'forget'])
})

test('Jellyfin listener loss prevents simulated dispatch and leaves no warning', async () => {
  const h = await ready()
  const v = await viewer(h)
  assert(v.approve())
  h.server.listening = false
  h.server.emit('close')
  assert.equal(await h.page.submit(v.packet('Jellyfin')), null)
  assert.equal(h.operator.status().warning, null)
  assert.equal(h.operator.outcomes().at(-1).outcome, 'not-sent')
  assert.equal(h.operator.status().active, false)
  assert.equal(h.page.begin(), null)
  assert.equal((await h.operator.start()).ok, false)
  assert.equal((await h.operator.relaunch()).ok, false)
  await h.operator.stop()
  assert.equal(h.calls.filter(c => c === 'stop').length, 1)
})

test('an intervening native app cannot be overwritten by late success', async () => {
  const h = await ready()
  const v = await viewer(h)
  assert(v.approve())
  await h.page.submit(v.packet('YouTube'))
  const op = h.operator
  const { id } = op.status().attempt
  assert.equal(op.readback(id, reading(3)).outcome, 'unconfirmed')
  assert.equal(op.readback(id, reading(1)), null)
  assert.equal((await op.relaunch()).reason, 'warning')
  await op.stop()
})

test('losing the Mac session closes the frontend and invalidates the grid', async () => {
  const h = await ready()
  const v = await viewer(h)
  assert(v.approve())
  h.session.authenticated = false
  h.advance(200)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.server.listening, false)
  assert.equal(await h.page.submit(v.packet('Jellyfin')), null)
  assert.equal((await h.operator.relaunch()).ok, false)
  await h.operator.stop()
  assert.equal(h.calls.filter(c => c === 'stop').length, 1)
})

for (const end of ['stop', 'forget', 'lost', 'firmware']) {
  test(end + ' prevents warning acknowledgment during and after shutdown', async () => {
    const h = await ready()
    const op = h.operator
    const { attempt } = await op.start()
    h.advance(10000)
    await op.flush()
    const warning = await h.disk.load()
    assert.equal(warning.unresolved.attempt, attempt)
    const closing = end === 'lost' || end === 'firmware' ? null : op[end]()
    if (end === 'lost') h.session.authenticated = false
    if (end === 'firmware') h.session.firmware = 'changed'
    assert.equal(await op.acknowledge(attempt), false)
    assert.equal(op.status().active, false)
    await (closing ?? op.stop())
    assert.equal(await op.acknowledge(attempt), false)
    assert.equal(await h.disk.load(), warning)
    const fresh = await ready({ store: h.disk })
    assert.equal((await fresh.operator.start()).reason, 'warning')
    assert(await fresh.operator.acknowledge(attempt))
    await fresh.operator.stop()
  })
}

test('missing services and blocked Jellyfin leave every tile disabled', async () => {
  const h = await ready({ enabled: () => false, config: { firmware, runtime: [app(0)] } })
  const v = await viewer(h)
  assert.equal(v.tiles.length, 9)
  assert(v.tiles.every(tile => !tile.enabled))
  await h.operator.stop()
})

const drain = () => new Promise(resolve => setImmediate(resolve))

async function nativeFixture({ baseline = reading(0), result = 'accepted', disk, config = mappings } = {}) {
  const binding = 'a'.repeat(64)
  const selection = { generation: 1, authenticated: true, binding, firmware, mappings: config }
  let time = 0, record = null
  const store = disk ?? { binding, load: async () => record, save: async value => { record = value } }
  const launches = [], reads = [], calls = []
  const mac = {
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
  const trial = await nativeTrial({ origin, mac, store, now: () => time })
  return { ...trial, mac, store, reads, launches, calls, selection,
    advance(ms) { time += ms; trial.operator.tick() } }
}

async function submitNative(h, name = 'Netflix', state = 'nativeChoice') {
  const v = await viewer(h)
  assert(!v.tiles[0].enabled)
  assert(v.approve())
  const ok = v.packet(name)
  const first = h.page.submit(ok)
  assert.equal(await h.page.submit(ok), null)
  assert.equal(await h.page.submit(v.packet('Hulu')), null)
  assert.deepEqual(await first, { state })
  await drain()
  return v
}

for (const [index, name] of ORDER.entries()) {
  if (!index) continue
  test(name + ' uses one semantic launch and needs independent readback after page exit', async () => {
    const h = await nativeFixture()
    h.mac.next = reading(0)
    const v = await submitNative(h, name)
    const op = h.operator
    assert.deepEqual(h.launches.map(x => x.name), [name])
    assert.equal(h.launches[0].request, h.reads[0])
    assert.equal(op.readback, undefined)
    assert.equal(op.status().attempt.sent, true)
    assert.equal((await op.relaunch()).reason, 'busy')
    op.disconnect(v.id)
    h.mac.next = reading(index)
    h.advance(249)
    assert.equal(h.reads.length, 2)
    h.advance(1)
    await drain()
    assert.equal(op.outcomes().at(-1).outcome, 'verified')
    assert.equal(op.status().warning, null)
    assert.equal(h.page.begin(), null)
    assert.equal(h.launches.length, 1)
    assert(await op.stop())
  })
}

for (const [baseline, outcome] of [[reading(3), 'already-open'], ['bad', 'not-sent'], [null, 'not-sent']]) {
  test('fresh baseline ' + String(baseline).slice(0, 5) + ' produces ' + outcome + ' without dispatch', async () => {
    const h = await nativeFixture({ baseline })
    await submitNative(h, 'Netflix', outcome === 'already-open' ? 'alreadyOpen' : 'preDispatchFailed')
    assert.equal(h.operator.outcomes().at(-1).outcome, outcome)
    assert.equal(h.launches.length, 0)
    assert.equal(h.operator.status().warning, null)
    assert((await h.operator.relaunch()).ok)
    await h.operator.stop()
  })
}

for (const action of ['stop', 'forget', 'abort', 'firmware', 'generation', 'binding', 'deadline']) {
  test(action + ' revokes pending native baseline before send', async () => {
    const pending = Promise.withResolvers()
    const h = await nativeFixture({ baseline: pending.promise })
    const v = await viewer(h)
    assert(v.approve())
    const controller = new AbortController()
    const choice = h.page.submit(v.packet('Hulu'), controller.signal)
    await drain()
    assert.equal(h.reads.length, 1)
    if (action === 'abort') controller.abort()
    else if (action === 'deadline') h.advance(10000)
    else if (action === 'stop' || action === 'forget') await h.operator[action]()
    else { h.selection[action] = 'changed'; h.advance(1) }
    assert(h.reads[0].signal.aborted)
    pending.resolve(reading(0))
    assert.equal(await choice, null)
    assert.equal(h.launches.length, 0)
    assert.equal(h.operator.status().warning, null)
    await h.operator.stop()
  })
}

test('definite refusal needs no acknowledgment or readbacks', async () => {
  const h = await nativeFixture({ result: 'not-sent' })
  await submitNative(h)
  assert.equal(h.reads.length, 1)
  assert.equal(h.operator.outcomes().at(-1).outcome, 'not-sent')
  assert.equal(h.operator.status().warning, null)
  await h.operator.stop()
})

for (const action of ['changed', 'deadline', 'stop', 'forget']) {
  test(action + ' during verification persists warning and ignores late proof across restart', async () => {
    const h = await nativeFixture({ result() { throw Error('lost response') } })
    const pending = Promise.withResolvers()
    h.mac.next = pending.promise
    await submitNative(h)
    h.advance(500)
    assert.equal(h.reads.length, 2)
    if (action === 'changed') pending.resolve(reading(2))
    else if (action === 'deadline') h.advance(9500)
    else await h.operator[action]()
    await drain()
    assert(h.reads[1].signal.aborted)
    pending.resolve(reading(3))
    await drain()
    assert.equal(h.operator.outcomes().at(-1).outcome, 'unconfirmed')
    assert.equal(h.launches.length, 1)
    await h.operator.stop()
    if (action === 'forget') assert.deepEqual(h.calls, ['stop', 'forget'])
    const next = await nativeFixture({ disk: h.store })
    assert.equal((await next.operator.start()).reason, 'warning')
    assert(await next.operator.acknowledge(next.operator.status().warning.attempt))
    assert.equal(next.launches.length, 0)
    assert.equal(next.page.begin(), null)
    await next.operator.stop()
  })
}

test('native trial refuses another TV journal or stale firmware and keeps unproven tiles off', async () => {
  await assert.rejects(nativeFixture({ disk: { binding: 'b'.repeat(64) } }))
  await assert.rejects(nativeFixture({ config: { ...mappings, firmware: 'old' } }))
  const config = structuredClone(mappings)
  delete config.services.Hulu
  config.services.Netflix.firmware = 'old'
  const h = await nativeFixture({ config })
  const v = await viewer(h)
  assert(v.approve())
  for (const name of ['Jellyfin', 'Hulu', 'Netflix']) {
    assert(!v.tiles.find(t => t.name === name).enabled)
    assert.equal(await h.page.submit(v.packet(name)), null)
  }
  assert.equal(h.launches.length, 0)
  await h.operator.stop()
})

for (const [baseline, message, expected] of [
  [reading(0), 'choice received', 'verified'],
  [reading(1), 'Already open', 'already-open'],
  [null, 'Nothing was sent', 'not-sent']
]) test('served native grid reports ' + expected + ' without identifiers', async () => {
  const h = await nativeFixture({ baseline })
  h.mac.next = reading(1)
  const host = new URL(origin).host, tv = '192.0.2.2'
  const serve = gridHandler(host, tv, h.page, () => {}, { nativeTrial: true })
  let time = 0
  async function http(url, { method, body, signal }) {
    const response = { code: 200, headers: {} }
    const res = new EventEmitter()
    res.setHeader = (name, value) => { response.headers[name.toLowerCase()] = value }
    res.writeHead = code => { response.code = code }
    res.end = data => { response.data = data }
    signal?.addEventListener('abort', () => res.emit('close'), { once: true })
    await serve({ method, url, socket: { encrypted: true, remoteAddress: tv },
      headers: { host, origin, 'content-type': 'application/json' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
    }, res)
    if (method === 'POST') assert.doesNotMatch(response.data, /fixture-|appId|namespace|binding/)
    return response
  }
  async function until(condition) {
    const deadline = Date.now() + 3000
    while (!condition()) {
      assert(Date.now() < deadline, 'served native grid timed out')
      await drain()
    }
  }
  const start = await h.operator.start()
  const screen = await vmGrid({ origin, http, now: () => time, elapse(ms) { time += ms; h.advance(ms) } })
  await until(() => screen.comparing)
  assert.equal(screen.status.replaceAll(' ', ''), 'MatchonMac:' + h.page.comparison())
  assert(h.operator.match(start.attempt, h.page.comparison()))
  screen.advance(500)
  await until(() => screen.status.includes('not set up'))
  screen.press('ArrowRight')
  assert.equal(screen.focused, 'YouTube')
  screen.press()
  screen.press()
  await until(() => screen.status.includes(message))
  assert.deepEqual(h.launches.map(l => l.name), expected === 'verified' ? ['YouTube'] : [])
  assert.equal(h.operator.outcomes().at(-1).outcome, expected)
  assert.deepEqual(screen.navigation, [])
  assert(await h.operator.stop())
})

test('terminal refusal settles the original grant before losing the Mac session', async () => {
  const h = await nativeFixture({ result() {
    h.selection.authenticated = false
    return 'not-sent'
  } })
  await submitNative(h)
  assert(await h.operator.stop())
  assert.equal(h.operator.outcomes().at(-1).outcome, 'not-sent')
  assert.equal(h.operator.status().warning, null)
  const next = await nativeFixture({ disk: h.store })
  assert.equal(next.operator.status().warning, null)
  await next.operator.stop()
})

for (const failure of ['refused', 'threw']) {
  test('Forget reports failure when deletion ' + failure, async () => {
    const h = await nativeFixture()
    h.mac.forget = async () => {
      if (failure === 'threw') throw Error('synthetic failure')
      return false
    }
    assert.equal(await h.operator.forget(), false)
    assert.equal((await h.operator.start()).ok, false)
    h.mac.forget = async () => true
    assert(await h.operator.forget())
  })
}

test('Forget coalesces overlapping requests and permits a deliberate retry after failure', async () => {
  const h = await nativeFixture()
  let calls = 0
  h.mac.forget = async () => ++calls > 1
  assert.deepEqual(await Promise.all([h.operator.forget(), h.operator.forget()]), [false, false])
  assert.equal(calls, 1)
  assert(await h.operator.forget())
  assert(await h.operator.forget())
  assert.equal(calls, 2)
})

for (const action of ['tick', 'status', 'stop', 'forget']) {
  test('async Mac refusal survives ' + action + ' during channel teardown', async () => {
    const pending = Promise.withResolvers()
    const h = await nativeFixture({ result: () => pending.promise })
    await submitNative(h)
    h.selection.authenticated = false
    const closing = h.operator[action]()
    assert.equal(h.page.begin(), null)
    assert.equal((await h.operator.relaunch()).ok, false)
    await drain()
    pending.resolve('not-sent')
    await closing
    assert(await h.operator.stop())
    assert.equal(h.operator.outcomes().at(-1).outcome, 'not-sent')
    assert.equal(h.operator.status().warning, null)
    assert.equal(h.reads.length, 1)
    const next = await nativeFixture({ disk: h.store })
    assert.equal(next.operator.status().warning, null)
    await next.operator.stop()
  })
}

test('a stalled native grant cannot hold shutdown or clear a later journal', { timeout: 3000 }, async () => {
  const pending = Promise.withResolvers()
  const h = await nativeFixture({ result: () => pending.promise })
  await submitNative(h)
  assert(await h.operator.stop())
  const before = await h.store.load()
  assert.equal(before.unresolved.reason, 'interrupted')
  pending.resolve('not-sent')
  await drain()
  assert.deepEqual(await h.store.load(), before)
})
