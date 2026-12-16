import test from 'node:test'
import { ServerResponse } from 'node:http'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { Duplex, PassThrough } from 'node:stream'
import { webcrypto } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { integratedHandoffTrial, integratedTrial } from './integrated-trial.mjs'
import { gridHandler } from './proof.mjs'
import { channel } from './operator.mjs'
import { journal } from './journal.mjs'
import { ORDER } from './destination.mjs'

const host = 'trial.invalid:8754'
const origin = 'https://' + host
const tv = '192.0.2.2'
const local = '192.0.2.1'
const destination = 'http://' + local + ':8753/web/index.html'
const settle = () => new Promise(setImmediate)

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-handoff-'))
  const cleanup = []
  t.after(async () => {
    try {
      for (const close of cleanup) await close()
    } finally {
      await rm(dir, { recursive: true })
    }
  })
  return { dir, cleanup }
}

async function fixture({ dir, cleanup }, { factory = integratedHandoffTrial, enabled = true, onReport = () => {} } = {}) {
  const disk = journal(dir)
  const writes = []
  let hold
  const store = {
    load: () => disk.load(), close: () => disk.close(), get closed() { return disk.closed },
    async save(value) {
      if (hold && value.unresolved?.target === 'Jellyfin' && value.unresolved.reason === 'pending') {
        const gate = hold
        gate.started.resolve()
        try { await gate.release.promise } finally { hold = null }
      }
      await disk.save(value)
      writes.push(value)
    }
  }
  const frontend = new EventEmitter()
  frontend.listening = false
  frontend.listen = (_, __, done) => { frontend.listening = true; done() }
  frontend.close = done => { frontend.listening = false; done() }
  frontend.closeAllConnections = () => {}
  let time = 0
  const trial = await factory({
    origin, store, now: () => time,
    mappings: { firmware: 'synthetic', runtime: [{ namespace: 1, appId: 'synthetic' }],
      services: { Jellyfin: { manual: true } } },
    mac: { snapshot: () => ({ generation: 1, firmware: 'synthetic', authenticated: true }),
      current() { assert.fail('Jellyfin never reads a native app identifier') }, stop() {} },
    frontend: { local, tv, jellyfin: '192.0.2.3', createFrontend: () => frontend, quickConnectEnabled: () => enabled,
      review: { operatorApproved: true, trustedLan: true, storageReviewed: true, provenanceVerified: true,
        licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
        approvedVersion: 'synthetic', observedVersion: 'synthetic' } }
  })
  const input = new PassThrough(), output = new PassThrough()
  let last
  output.on('data', chunk => { last = JSON.parse(chunk) })
  const mac = channel({ trial, input, output, schedule: () => 1, cancel() {} })
  cleanup.push(() => { hold?.release.resolve(); return mac.stop() })
  const reports = []
  const serve = gridHandler(host, tv, trial.page, line => { reports.push(line); onReport(line, mac) },
    factory === integratedHandoffTrial ? { jellyfinLocal: local } : {})
  let choiceResponse, socket
  async function http(path, { method = 'POST', body = null, signal, headers = {}, from = tv } = {}) {
    const res = socket && body?.[0] === 'Jellyfin' ? new ServerResponse({ method }) : new EventEmitter()
    if (res instanceof ServerResponse) res.assignSocket(socket)
    if (body?.[0] === 'Jellyfin') choiceResponse = res
    let code = 200, data
    const responseHeaders = {}
    if (!(res instanceof ServerResponse)) res.setHeader = (key, value) => { responseHeaders[key.toLowerCase()] = value }
    if (!(res instanceof ServerResponse)) res.writeHead = value => { code = value }
    if (!(res instanceof ServerResponse)) res.end = value => {
      if (method === 'POST' && value && JSON.parse(value).state === 'jellyfinHandoff') reports.push('Response sent')
      data = value
    }
    const close = () => res.emit('close')
    signal?.addEventListener('abort', close, { once: true })
    try {
      await serve({ method, url: path, socket: { remoteAddress: from, encrypted: true },
        headers: { host, origin, 'content-type': 'application/json', ...headers },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) }
      }, res)
    } finally {
      signal?.removeEventListener('abort', close)
    }
    return { code, data, headers: responseHeaders }
  }
  return {
    http, frontend, writes, reports, mac,
    useSocket(value) { socket = value },
    destroyBeforeClose() { choiceResponse.destroyed = true },
    get state() { mac.tick(); return last.state },
    now: () => time,
    elapse(ms) { time += ms; mac.tick() },
    async action(action, revision) {
      mac.tick()
      const reply = once(output, 'data')
      input.write(JSON.stringify({ action, revision: revision ?? last.revision }) + '\n')
      await reply
      return last
    },
    holdJournal() {
      const gate = hold = { started: Promise.withResolvers(), release: Promise.withResolvers() }
      return { started: gate.started.promise, release: gate.release.resolve,
        fail: () => gate.release.reject(Error('Synthetic journal write failure')) }
    },
    saved: async () => JSON.parse(await readFile(join(dir, 'recovery.json'), 'utf8')).unresolved,
    loseFrontend() { frontend.listening = false; frontend.emit('close') }
  }
}

async function vmGrid(f, transform = (_, reply) => reply, cancellation = AbortController) {
  const page = await f.http('/', { method: 'GET' })
  assert.equal(page.code, 200)
  assert.match(page.data, /id="proof-trial"/)
  assert.doesNotMatch(page.data, /id="jellyfin-trial"/)
  const csp = page.headers['content-security-policy']
  assert.match(csp, /default-src 'none'; connect-src 'self'; script-src 'self'/)
  assert.doesNotMatch(csp, /navigate-to|upgrade-insecure-requests/)
  assert.equal(page.headers['referrer-policy'], 'no-referrer')

  const elements = { 'proof-trial': { getAttribute: name =>
    name === 'data-jellyfin-local' ? page.data.match(/data-jellyfin-local="([^"]+)"/)?.[1] : null }, status: {}, check: {}, clock: {} }
  const events = new EventEmitter()
  const handlers = {}, timers = new Map(), navigation = [], packets = [], replies = []
  let nextTimer = 0
  function listen(name, fn, capture) {
    const list = handlers[name] ??= []
    capture ? list.unshift(fn) : list.push(fn)
  }
  const document = { hidden: false, addEventListener: listen, getElementById: name => elements[name],
    querySelectorAll: () => buttons }
  const buttons = ORDER.map((textContent, i) => ({ textContent, offsetTop: i < 4 ? 0 : 1,
    setAttribute() {}, addEventListener(name, fn) { this[name + 'Listener'] = fn },
    focus() { document.activeElement = this; this.onfocus(); this.focusListener?.() } }))
  function emit(name, data = {}) {
    let stopped = false
    const event = { ...data, preventDefault() {}, stopImmediatePropagation() { stopped = true } }
    for (const fn of handlers[name] ?? []) {
      fn(event)
      if (stopped) break
    }
  }
  const context = {
    document, window: { isSecureContext: true, crypto: webcrypto, addEventListener: listen },
    location: { origin, replace: url => navigation.push(url) },
    AbortController: cancellation, URL, btoa, TextEncoder, performance: { now: f.now },
    setTimeout(fn, ms) { timers.set(++nextTimer, { fn, at: f.now() + ms }); return nextTimer },
    clearTimeout(id) { timers.delete(id) }, setInterval() {},
    async fetch(path, options) {
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.equal(options.cache, 'no-store')
      assert(['/begin', '/event'].includes(path))
      const body = JSON.parse(options.body)
      if (body) packets.push(body)
      const reply = await f.http(path, { method: options.method, body, signal: options.signal })
      replies.push(reply)
      const kind = body?.[0] ?? 'begin'
      events.emit('received', kind)
      if (options.signal?.aborted) throw Error('Synthetic page close')
      return { ok: reply.code === 200, json: () => transform(kind, JSON.parse(reply.data)) }
    }
  }
  const scripts = [...page.data.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1])
  assert.deepEqual(scripts, ['home.cjs', 'proof.cjs'])
  // Load the real assets as served. The proof URL must resolve to grid.cjs.
  for (const script of scripts) {
    const asset = await f.http('/' + script, { method: 'GET' })
    assert.equal(asset.code, 200)
    runInNewContext(asset.data, context)
  }
  return {
    navigation, packets, replies,
    get status() { return elements.status.textContent },
    get comparing() { return [...timers.values()].some(timer => timer.at === f.now() + 500) },
    press(key = 'Enter') { emit('keydown', { key }); emit('keyup', { key }) },
    hide() { emit('pagehide') },
    advance(ms) {
      f.elapse(ms)
      for (const [id, timer] of [...timers]) {
        if (timer.at <= f.now() && timers.delete(id)) timer.fn()
      }
    },
    async choiceReply() {
      for (;;) {
        const [kind] = await once(events, 'received')
        if (kind === 'Jellyfin') return replies.at(-1)
      }
    }
  }
}

async function until(predicate) {
  const end = Date.now() + 3000
  while (!predicate()) {
    assert(Date.now() < end, 'fixture condition timed out')
    await settle()
  }
}

async function active(f, action = 'start', transform) {
  assert.equal((await f.action(action)).state, 'waiting')
  const grid = await vmGrid(f, transform)
  await until(() => f.state === 'comparing' && grid.comparing)
  assert.equal((await f.action('match')).state, 'active')
  grid.advance(500)
  await until(() => /^Press OK to (open|test) Jellyfin/.test(grid.status))
  return grid
}

test('real handler and grid release one fixed navigation only after durable dispatch', async t => {
  const f = await fixture(await scratch(t))
  const browser = await active(f)
  assert.equal(JSON.parse(browser.replies[0].data).jellyfinDestination, destination)
  browser.press('ArrowRight')
  browser.press()
  assert.match(browser.status, /unavailable/)
  browser.press('ArrowLeft')
  const gate = f.holdJournal()
  const received = browser.choiceReply()
  browser.press()
  browser.press()
  await gate.started
  assert.deepEqual(browser.navigation, [])
  assert.equal(await f.saved(), null)
  assert.notEqual(f.state, 'confirmingJellyfin')
  assert.equal((await f.action('confirmJellyfin')).state, 'active')
  const packet = browser.packets.at(-1)
  assert.deepEqual(packet.slice(0, 2), ['Jellyfin', null])
  assert.equal(packet.length, 3)
  assert.equal((await f.http('/event', { body: packet })).code, 404)
  gate.release()
  const reply = await received
  assert.deepEqual(JSON.parse(reply.data), { state: 'jellyfinHandoff', destination })
  assert.equal(reply.headers['cache-control'], 'no-store')
  assert(!('location' in reply.headers))
  await until(() => browser.navigation.length > 0)
  assert.deepEqual(browser.navigation, [destination])
  const { reason, attempt } = await f.saved()
  assert.equal(reason, 'pending')
  assert(attempt)
  assert.equal(f.state, 'confirmingJellyfin')
  browser.hide()
  browser.press()
  assert.equal(browser.packets.filter(p => p[0] === 'Jellyfin').length, 1)
  assert.equal((await f.http('/event', { body: ['confirmJellyfin', ...packet.slice(1)] })).code, 404)
  assert.equal((await f.http('/confirmJellyfin', { body: null })).code, 404)
  assert.equal((await f.http('/begin')).code, 404)
  assert(f.reports.every(line => !line.includes(local)))

  assert.equal((await f.action('confirmJellyfin')).state, 'confirmedJellyfin')
  assert.equal(await f.saved(), null)
  f.elapse(900000)
  assert(f.frontend.listening)
  await active(f, 'relaunch')
  assert.equal((await f.http('/event', { body: packet })).code, 404)
  await f.mac.stop()
  assert(!f.frontend.listening)
})

for (const [name, replacement] of [
  ['missing destination', { state: 'jellyfinHandoff' }],
  ['different fixed-looking destination', { state: 'jellyfinHandoff', destination: 'http://192.0.2.9:8753/web/index.html' }],
  ['rehearsal response in handoff mode', { state: 'simulated' }]
]) {
  test(name + ' cannot navigate or settle dispatch', async t => {
    const f = await fixture(await scratch(t))
    const b = await active(f, 'start', (kind, reply) => kind === 'Jellyfin' ? replacement : reply)
    b.press()
    await until(() => /unconfirmed/.test(b.status))
    assert.deepEqual(b.navigation, [])
    assert.equal(f.state, 'confirmingJellyfin')
    f.elapse(10000)
    assert.equal((await f.action('confirmJellyfin')).state, 'warning')
    await until(() => f.writes.at(-1)?.unresolved?.reason === 'deadline')
    assert.equal((await f.saved()).reason, 'deadline')
  })
}

test('a noncanonical destination offered at enrollment fails before signing', async t => {
  const f = await fixture(await scratch(t))
  assert.equal((await f.action('start')).state, 'waiting')
  const b = await vmGrid(f, (_, reply) => ({ ...reply, jellyfinDestination: destination + '?other' }))
  await until(() => /unconfirmed/.test(b.status))
  b.press()
  assert.deepEqual(b.packets, [])
  assert.deepEqual(b.navigation, [])
})

for (const loss of ['page close', 'expiry', 'Jellyfin frontend loss', 'journal failure']) {
  test(loss + ' before the pending write completes prevents dispatch', async t => {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const b = await active(f)
    const before = f.writes.length
    const gate = f.holdJournal()
    const received = b.choiceReply()
    b.press()
    await gate.started
    if (loss === 'page close') b.hide()
    if (loss === 'expiry') b.advance(10000)
    if (loss === 'Jellyfin frontend loss') f.loseFrontend()
    if (loss === 'journal failure') gate.fail()
    else gate.release()
    assert.equal((await received).data, undefined)
    await until(() => /unconfirmed/.test(b.status) && f.writes.length > before &&
      f.writes.at(-1)?.unresolved === null)
    assert.deepEqual(b.navigation, [])
    assert.equal(await f.saved(), null)

    if (loss === 'Jellyfin frontend loss') {
      await f.mac.stop()
      const recovered = await fixture(dir)
      assert.equal(recovered.state, 'idle')
      await active(recovered)
    } else {
      assert(f.frontend.listening)
      await active(f, 'relaunch')
    }
  })
}

test('late reply after page loss cannot navigate, and restart warns until local acknowledgment', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const delivery = Promise.withResolvers()
  const b = await active(f, 'start', (kind, reply) =>
    kind === 'Jellyfin' ? delivery.promise.then(() => reply) : reply)
  const received = b.choiceReply()
  b.press()
  assert.equal((await received).code, 200)
  assert.equal(f.state, 'confirmingJellyfin')
  b.advance(9000)
  assert.match(b.status, /unconfirmed/)
  delivery.resolve()
  await settle()
  assert.deepEqual(b.navigation, [])
  assert(f.frontend.listening)
  f.loseFrontend()
  assert.equal((await f.action('confirmJellyfin')).state, 'failed')
  f.elapse(1000)
  assert.equal(f.state, 'warning')
  await f.mac.stop()

  const recovered = await fixture(dir)
  assert.equal((await recovered.action('start')).state, 'warning')
  assert.equal((await recovered.action('relaunch')).state, 'warning')
  assert.equal((await recovered.action('confirmJellyfin')).state, 'warning')
  assert.equal((await recovered.http('/event', { body: b.packets.at(-1) })).code, 404)
  assert.equal((await recovered.action('acknowledge')).state, 'acknowledged')
  assert.equal(await recovered.saved(), null)
  assert.equal((await recovered.http('/begin')).code, 404)
  await active(recovered)
})

test('disabled Quick Connect never offers a destination', async t => {
  const f = await fixture(await scratch(t), { enabled: false })
  assert.equal((await f.action('start')).state, 'failed')
  assert.equal((await f.http('/begin')).code, 404)
  assert(!f.frontend.listening)
})

test('the default injected rehearsal still uses simulated replies and never navigates', async t => {
  const f = await fixture(await scratch(t), { factory: integratedTrial })
  const b = await active(f)
  assert(!Object.hasOwn(JSON.parse(b.replies[0].data), 'jellyfinDestination'))
  const received = b.choiceReply()
  b.press()
  assert.deepEqual(JSON.parse((await received).data), { state: 'simulated' })
  await until(() => /No app opened/.test(b.status))
  assert.deepEqual(b.navigation, [])
})

for (const factory of [integratedTrial, integratedHandoffTrial]) {
  test(factory.name + ' rejects a destination outside the served page configuration', async t => {
    const f = await fixture(await scratch(t), { factory })
    assert.equal((await f.action('start')).state, 'waiting')
    const offered = factory === integratedTrial ? destination : 'http://192.0.2.9:8753/web/index.html'
    const b = await vmGrid(f, (_, reply) => ({ ...reply, jellyfinDestination: offered }))
    await until(() => /unconfirmed/.test(b.status))
    b.press()
    assert.deepEqual(b.packets, [])
    assert.deepEqual(b.navigation, [])
  })
}

test('handoff without cancellation support stops before signing', async t => {
  const f = await fixture(await scratch(t))
  await f.action('start')
  const b = await vmGrid(f, undefined, null)
  await until(() => /unconfirmed/.test(b.status))
  assert.deepEqual(b.packets, [])
  assert.deepEqual(b.navigation, [])
})

test('report-triggered Stop cannot run between dispatch and the response write', async t => {
  const f = await fixture(await scratch(t), {
    onReport(line, mac) { if (line.startsWith('Jellyfin handoff')) void mac.stop() }
  })
  const b = await active(f)
  const received = b.choiceReply()
  b.press()
  await received
  await f.mac.done
  assert.deepEqual(f.reports.slice(-2), ['Response sent', 'Jellyfin handoff authorized. Awaiting local confirmation.'])
  assert.equal((await f.saved()).reason, 'interrupted')
})

test('response destroyed before close during a pending save leaves no dispatch warning', async t => {
  const f = await fixture(await scratch(t))
  const b = await active(f)
  const gate = f.holdJournal()
  const received = b.choiceReply()
  b.press()
  await gate.started
  f.destroyBeforeClose()
  gate.release()
  assert.equal((await received).data, undefined)
  assert(!f.reports.includes('Response sent'))
  assert.notEqual(f.state, 'confirmingJellyfin')
  f.elapse(10000)
  await f.mac.stop()
  assert.equal(await f.saved(), null)
  assert.deepEqual(b.navigation, [])
})

test('an ended socket cannot dispatch before the response closes', async t => {
  const f = await fixture(await scratch(t))
  const b = await active(f)
  let bytes = 0
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) { bytes += chunk.length; done() }
  })
  t.after(() => socket.destroy())
  f.useSocket(socket)
  const gate = f.holdJournal()
  const received = b.choiceReply()
  b.press()
  await gate.started
  socket.end()
  assert.equal(socket.writable, false)
  assert.equal(socket.destroyed, false)
  gate.release()
  await received
  assert.equal(bytes, 0)
  assert.notEqual(f.state, 'confirmingJellyfin')
  await f.mac.stop()
  assert.equal(await f.saved(), null)
})
