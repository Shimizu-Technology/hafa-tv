import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { favoritesOperator, favoritesSettings } from './favorites-operator.mjs'
import { APPROVED_VERSION } from './jellyfin-operator.mjs'
import { supervisedJournal } from './journal.mjs'
import { loadTileCards, TILE_CARDS } from './photos.mjs'
import { vmGrid } from './served-grid.fixture.mjs'

// Synthetic values only: RFC 1918 examples, .test names and clearly synthetic app IDs.
const LOCAL = '10.0.0.10', TV = '10.0.0.20', JELLYFIN = '10.0.0.30'
const NAME = 'launcher.example.test'
const host = NAME + ':8754'
const origin = 'https://' + host
const TV_A = 'a'.repeat(64), TV_B = 'b'.repeat(64)
const review = { launcherHost: NAME, frontendAddress: LOCAL, serverAddress: JELLYFIN, operatorApproved: true,
  trustedLan: true, storageReviewed: true, provenanceVerified: true, licenseCompatible: true,
  browserCompatible: true, tvLayoutVerified: true, approvedVersion: '10.11.6' }
const runtime = [{ appId: '17', namespace: 4 }]
const services = {
  YouTube: [{ appId: 'synthetic-1', namespace: 5 }],
  Netflix: [{ appId: 'synthetic-2', namespace: 3 }]
}
const settle = () => new Promise(setImmediate)

async function until(predicate) {
  const end = Date.now() + 3000
  while (!predicate()) {
    assert(Date.now() < end, 'fixture condition timed out')
    await settle()
  }
}

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-favorites-operator-'))
  t.after(() => rm(dir, { recursive: true }))
  await writeFile(join(dir, 'cert.pem'), 'synthetic certificate')
  await writeFile(join(dir, 'key.pem'), 'synthetic key')
  return dir
}

function environment(dir, overrides = {}) {
  return { LOCAL, TV, NAME, CERT: join(dir, 'cert.pem'), KEY: join(dir, 'key.pem'), HOME: dir,
    JELLYFIN, JELLYFIN_REVIEW: JSON.stringify(review), TV_BINDING: TV_A, ...overrides }
}

function listener(calls, name) {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (port, address, done) => { calls.push([name + ' listen', port, address]); server.listening = true; done() }
  server.close = done => { server.listening = false; calls.push(name + ' close'); done?.() }
  server.closeAllConnections = () => {}
  return server
}

  // The Mac side of the shared pipe: N frames for the paired driver, O frames for the operator.
async function fixture(t, { unattended = false, env = {}, readyBinding = TV_A, readyServices = services, sendReady = true,
  launch = () => 'accepted', afterLaunch = null, currentHandler = null, useDefaultJournal = false } = {}) {
  const dir = await scratch(t)
  const calls = [], lines = [], native = []
  let time = 0, tick = null, handler = null, store = null, current = runtime[0], exit = null
  const input = new PassThrough(), output = new PassThrough()
  const frontend = listener(calls, 'frontend'), launcher = listener(calls, 'launcher')
  const reply = message => input.write('N' + JSON.stringify(message) + '\n')
  let pending = ''
  output.on('data', chunk => {
    pending += chunk.toString()
    let end
    while ((end = pending.indexOf('\n')) !== -1) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 1)
      const body = JSON.parse(frame.slice(1))
      if (frame[0] === 'O') {
        lines.push(body)
        continue
      }
      assert.equal(frame[0], 'N')
      native.push(body)
      if (body.op === 'current') {
        if (currentHandler) {
          currentHandler(body, reply)
          continue
        }
        if (afterLaunch?.length && native.some(message => message.op === 'launch')) current = afterLaunch.shift()
        reply({ op: 'currentResult', seq: body.seq, generation: body.generation, status: 'app',
          appId: current.appId, namespace: current.namespace, ended: false })
      } else if (body.op === 'launch') {
        const result = launch(body.app)
        if (result === 'accepted' && !afterLaunch) current = readyServices[body.app][0]
        reply({ op: 'launchResult', seq: body.seq, generation: body.generation, status: result,
          ended: result !== 'accepted' && result !== 'notSent' })
      } else if (body.op === 'stop') {
        reply({ op: 'stopped', seq: body.seq, generation: body.generation })
      }
    }
  })
  if (sendReady) {
    input.write('N' + JSON.stringify({ op: 'ready', generation: 1, binding: readyBinding, firmware: 'synthetic-fw',
      runtime, services: readyServices }) + '\n')
  }
  const options = {
    env: environment(dir, env), input, output, unattended, readTLS: () => ({}), now: () => time, handshakeTimeoutMs: 1000,
    schedule(fn) { tick = fn; return 1 }, cancel() { tick = null },
    fetchVersion: () => { calls.push('version'); return APPROVED_VERSION },
    quickConnectEnabled: () => true,
    createFrontend: () => { calls.push('frontend'); return frontend },
    createLauncher(tls, serve) { calls.push('launcher'); handler = serve; return launcher }
  }
  if (!useDefaultJournal) {
    options.openJournal = binding => { calls.push('journal'); return store = supervisedJournal(dir, binding) }
  }
  const operator = favoritesOperator(options)
  operator.done.then(code => { exit = code })
  t.after(() => { if (exit === null) input.end() })

  async function http(path, { method = 'POST', body = null, signal, photoKey } = {}) {
    const res = new EventEmitter()
    let code = 200, data
    const headers = {}
    res.setHeader = (key, value) => { headers[key.toLowerCase()] = value }
    res.statusCode = 200
    res.writeHead = value => { code = res.statusCode = value }
    res.end = value => { data = value }
    const close = () => res.emit('close')
    signal?.addEventListener('abort', close, { once: true })
    try {
      await handler({ method, url: path, socket: { remoteAddress: TV, encrypted: true },
        headers: { host, origin, 'content-type': 'application/json', 'x-hafa-photos': photoKey },
        async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } }, res)
    } finally {
      signal?.removeEventListener('abort', close)
    }
    return { code, data, headers }
  }
  const last = () => lines.at(-1)
  return {
    dir, calls, lines, native, input, http, origin, frontend, unattended,
    get exit() { return exit },
    get store() { return store },
    now: () => time,
    elapse(ms) { time += ms },
    advance(ms) { time += ms; tick?.() },
    last,
    started: () => until(() => lines.length > 0),
    send(action, revision = last().revision) {
      const count = lines.length
      input.write('O' + JSON.stringify({ action, revision }) + '\n')
      return until(() => lines.length > count).then(last)
    }
  }
}

async function activate(f) {
  assert.equal((await f.send('start')).state, 'launchPending')
  assert.equal((await f.send('launchAccepted')).state, 'waiting')
  const page = await vmGrid(f)
  await until(() => page.comparing && (f.unattended || /^Match on Mac: /.test(page.status)))
  // The unattended child publishes signed focus without a timer tick.
  if (!f.unattended) f.advance(0)
  assert.equal(f.last().state, 'comparing')
  assert.equal((await f.send('match')).state, 'matchSaved')
  const count = page.replies.length
  page.advance(f.unattended ? 100 : 500)
  await until(() => page.replies.length >= count + 2)
  if (!f.unattended) f.advance(0)
  assert.equal(f.last().state, 'active')
  return page
}

test('favorites settings require the full Jellyfin review, never the signed-out check', async t => {
  const dir = await scratch(t)
  assert.equal(favoritesSettings(environment(dir)).binding, TV_A)
  const check = { ...review, browserCompatible: false, tvLayoutVerified: false, signedOutCheck: true }
  assert.throws(() => favoritesSettings(environment(dir, { JELLYFIN_REVIEW: JSON.stringify(check) })))
})

test('a signed YouTube choice opens through the Mac by service name and is verified by readback', async t => {
  const f = await fixture(t)
  await f.started()
  assert.equal(f.last().state, 'idle')
  const page = await activate(f)
  page.press('ArrowRight')
  assert.equal(page.focused, 'YouTube')
  page.press()
  await until(() => f.native.some(message => message.op === 'launch'))
  // Small synthetic steps with real pauses, so a slow runner never outruns the
  // ten-second readback window before the journal write and reply land.
  for (let i = 0; i < 200 && f.last().state !== 'nativeVerified'; i++) {
    f.advance(20)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.deepEqual(f.last(), { revision: f.last().revision, state: 'nativeVerified', tile: 'YouTube' })
  const launches = f.native.filter(message => message.op === 'launch')
  assert.deepEqual(launches.map(message => message.app), ['YouTube'])
  // Only a service name crosses the pipe. No identifier, address or URL.
  assert.deepEqual(Object.keys(launches[0]).sort(), ['app', 'attempt', 'generation', 'op', 'seq', 'ttlMs'])
  assert.equal((await f.send('stop')).state, 'ended')
  await until(() => f.exit !== null)
  assert.equal(f.exit, 0)
  assert(f.native.some(message => message.op === 'stop'))
  assert(f.calls.includes('launcher close'))
})

test('a ready line for a different TV never opens a journal or listener', async t => {
  const f = await fixture(t, { readyBinding: TV_B })
  await f.started()
  assert.equal(f.last().state, 'failed')
  assert(!f.calls.includes('journal'))
  assert(!f.calls.includes('launcher'))
  f.input.write('O' + JSON.stringify({ action: 'stop', revision: f.last().revision }) + '\n')
  await until(() => f.exit !== null)
  assert.equal(f.exit, 1)
})

test('another app in a recorded slot between launch and readback never verifies the launch', async t => {
  // The Mac reports a recorded slot showing a different address as this reserved app.
  const other = { appId: 'hafa-tv-other-address', namespace: 99 }
  const f = await fixture(t, { afterLaunch: [other, services.YouTube[0], services.YouTube[0], services.YouTube[0]] })
  await f.started()
  const page = await activate(f)
  page.press('ArrowRight')
  page.press()
  await until(() => f.native.some(message => message.op === 'launch'))
  for (let i = 0; i < 200 && f.last().state !== 'warning'; i++) {
    f.advance(20)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(f.last().state, 'warning')
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('the signed-out check review leaves the favorites host failed before the bridge', async t => {
  const check = { ...review, browserCompatible: false, tvLayoutVerified: false, signedOutCheck: true }
  const f = await fixture(t, { env: { JELLYFIN_REVIEW: JSON.stringify(check) } })
  await f.started()
  assert.equal(f.last().state, 'failed')
  assert(!f.calls.includes('journal'))
  assert(!f.calls.includes('version'))
})

test('a favorite with no recorded mapping stays unavailable and sends nothing', async t => {
  const f = await fixture(t)
  await f.started()
  const page = await activate(f)
  page.press('ArrowRight')
  page.press('ArrowRight')
  assert.equal(page.focused, 'Disney+')
  page.press()
  for (let i = 0; i < 5; i++) { f.advance(300); await settle() }
  assert(!f.native.some(message => message.op === 'launch'))
  assert.match(page.status, /not set up|unavailable/i)
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('unattended Jellyfin needs a fresh TV index response and private runtime verification', async t => {
  const f = await fixture(t, { unattended: true })
  await f.started()
  const page = await activate(f)
  const index = (remoteAddress, statusCode = 200) => {
    const res = Object.assign(new EventEmitter(), { statusCode })
    f.frontend.emit('request', { method: 'GET', url: '/web/index.html', socket: { remoteAddress } }, res)
    return res
  }
  const stale = index(TV)
  page.press()
  await until(() => page.navigation.length === 1)
  assert.equal(page.navigation[0], 'http://' + LOCAL + ':8753/web/index.html')
  stale.emit('finish')
  index(LOCAL).emit('finish')
  index(TV, 502).emit('finish')
  f.advance(100)
  assert.equal(f.last().state, 'waiting')
  assert.equal((await f.send('confirmJellyfin')).state, 'waiting')
  index(TV).emit('finish')
  f.advance(100)
  assert.equal(f.last().state, 'confirmingJellyfin')
  assert.equal((await f.send('confirmJellyfin')).state, 'confirmedJellyfin')
  assert(f.native.some(m => m.op === 'current'))
  assert(!f.native.some(m => m.op === 'launch'))
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('Back stays on the unattended launcher and sends nothing', async t => {
  const f = await fixture(t, { unattended: true })
  await f.started()
  const page = await activate(f)
  assert.equal(page.footer, '')
  assert.equal(page.label, 'Jellyfin')
  assert.equal(page.status, 'OK to open')
  page.press('ArrowLeft')
  assert.equal(page.label, 'Starz')
  assert.match(page.status, /Unavailable/)
  page.press('ArrowRight')
  assert.equal(page.label, 'Jellyfin')
  const before = page.packets.length
  const state = f.last().state
  for (const key of ['Backspace', 'Escape', 'GoBack', 'BrowserBack', 'Back', 461, 10009, 4, 8, 27]) {
    assert.equal(page.press(key), true, String(key) + ' must cancel browser navigation')
  }
  assert.equal(page.press('Home'), false)
  f.advance(0)
  page.advance(0)
  assert(!page.packets.slice(before).some(packet => packet[0] === 'Vizio Home'))
  assert.equal(f.last().state, state)
  assert.notEqual(page.status, 'Opening Vizio Home…')
  assert(!f.native.some(m => m.op === 'launch'))
  assert.equal((await f.http('/event', { body: ['Vizio Home', null, 'unsigned'] })).code, 404)
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('the words for a tile without an app come only from a private file in the service folder, and only at home', async t => {
  const words = { Spotify: { title: 'Music plays from your phone', steps: ['One', 'Two', 'Three'] } }
  const dir = await mkdtemp(join(tmpdir(), 'htv-cards-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, TILE_CARDS)
  assert.equal(await loadTileCards(dir), null, 'off by default')
  await writeFile(path, JSON.stringify(words), { mode: 0o600 })
  assert.deepEqual(await loadTileCards(dir), words)
  for (const [text, mode] of [['{', 0o600], ['[]', 0o600], [' '.repeat(5000) + '{}', 0o600], [JSON.stringify(words), 0o644]]) {
    await writeFile(path, text)
    await chmod(path, mode)
    assert.equal(await loadTileCards(dir), null)
  }
})

test('unattended launcher stays usable past the supervised deadline only with fresh signed pulses', async t => {
  const f = await fixture(t, { unattended: true })
  await f.started()
  const page = await activate(f)
  for (let i = 0; i < 130; i++) {
    const count = page.replies.length
    page.advance(7000)
    await until(() => page.replies.length > count)
    await settle()
    f.advance(0)
    assert.equal(f.last().state, 'active')
  }
  f.advance(9000)
  assert.equal(f.last().state, 'pageEnded')
  page.advance(0)
  assert.equal(page.label, 'Reconnecting…')
  assert.doesNotMatch(page.status, /Press Home/)
  // Only this service opens a lost page again. In a supervised test nobody would.
  assert.match(String((await f.http('/', { method: 'GET' })).data), /data-comes-back="true"/)
  const supervised = await fixture(t)
  await supervised.started()
  assert.doesNotMatch(String((await supervised.http('/', { method: 'GET' })).data), /comes-back/)
  await supervised.send('stop')
  assert.equal((await f.http('/event', { body: page.packets.at(-1) })).code, 404)
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('an icon that arrives after its key was replaced is requested again', async t => {
  const f = await fixture(t, { unattended: true })
  await f.started()
  const http = f.http
  let key
  f.http = async (path, options) => {
    const reply = await http(path, options)
    if (key && reply.headers['x-hafa-photos']) reply.headers['x-hafa-photos'] = key
    reply.headers['x-hafa-icons'] = 'youtube'
    return reply
  }
  const page = await activate(f)
  assert.equal(page.images.length, 1)
  key = 'b'.repeat(32)
  const pulse = async () => {
    const count = page.replies.length
    page.advance(2000)
    await until(() => page.replies.length > count)
    await settle()
  }
  await pulse()
  page.images[0].onload()
  assert.equal(page.icon(1), undefined, 'the retired key cannot add an icon')
  await pulse()
  assert.equal(page.images.length, 2)
  page.images[1].onerror()
  await pulse()
  assert.equal(page.images.length, 3, 'a failed load is retried')
  page.images[2].onload()
  assert.equal(page.icon(1), page.images[2])
  await pulse()
  assert.equal(page.images.length, 3, 'a loaded icon is not requested again')
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('private icons enhance the unattended row only after a grant and successful image load', async t => {
  const f = await fixture(t, { unattended: true })
  await f.started()
  const http = f.http
  let key
  f.http = async (path, options) => {
    const reply = await http(path, options)
    key = reply.headers['x-hafa-photos']
    // Simulate a partially populated icon folder, including a forged extra name.
    reply.headers['x-hafa-icons'] = 'youtube,spotify,../other'
    return reply
  }
  const page = await activate(f)
  assert.equal(page.images.length, 2)
  assert.ok(page.images[0].src === '/icons/' + key + '/youtube.jpg')
  assert.ok(page.images[1].src === '/icons/' + key + '/spotify.jpg')
  assert.equal(page.icon(0), undefined, 'missing JPEG leaves the built-in glyph')
  assert.equal(page.icon(1), undefined, 'no blank square while loading')
  page.images[0].onload()
  assert.equal(page.icon(1), page.images[0])
  page.images[1].onerror?.()
  assert.equal(page.icon(5), undefined, 'a failed JPEG keeps its vector')
  assert.equal(page.focused, 'Jellyfin')
  page.hide()
  assert(page.images.every(i => !i.src))
  await f.send('stop')
  await until(() => f.exit !== null)
})

test('unattended child uses an in-memory journal and creates no disk journal files', async t => {
  const f = await fixture(t, { unattended: true, useDefaultJournal: true })
  await f.started()
  assert.equal(f.last().state, 'idle')
  const page = await activate(f)
  page.press('ArrowRight')
  page.press()
  await until(() => f.native.some(m => m.op === 'launch'))
  for (let i = 0; i < 200 && f.last().state !== 'nativeVerified'; i++) {
    f.advance(20)
    await settle()
  }
  assert.equal(f.last().state, 'nativeVerified')
  assert.equal(existsSync(join(f.dir, 'Library')), false)
  await f.send('stop')
  await until(() => f.exit !== null)
  assert.equal(f.exit, 0)
  assert.equal(existsSync(join(f.dir, 'Library')), false)
})

const UNSURE = 'Jellyfin may not have opened. Press Home on the remote for the photos and apps.'
test('refused unattended Jellyfin reading shows exact unconfirmed message and reports waiting while reading', async t => {
  let pendingRead = null
  const f = await fixture(t, {
    unattended: true,
    useDefaultJournal: true,
    currentHandler(body, reply) {
      pendingRead = { body, reply }
    }
  })
  await f.started()
  const page = await activate(f)
  page.press()
  await until(() => pendingRead !== null)
  // Open Jellyfin attempt without a session reports waiting, never active.
  f.advance(0)
  assert.equal(f.last().state, 'waiting')
  assert.equal(page.navigation.length, 0)

  // Gate busy / wrong screen fails the reading -> page shows exact refused Jellyfin message.
  const first = pendingRead
  pendingRead = null
  first.reply({ op: 'currentResult', seq: first.body.seq, generation: first.body.generation, status: 'failed', ended: false })
  await until(() => page.status === UNSURE)
  assert.equal(page.navigation.length, 0)
  assert(!f.native.some(m => m.op === 'launch'))
  f.advance(0)
  assert.equal(f.last().state, 'ended')

  // Reading arrives after 3 s -> child refuses to release Jellyfin reply.
  assert.equal((await f.send('relaunch')).state, 'launchPending')
  assert.equal((await f.send('launchAccepted')).state, 'waiting')
  const page2 = await vmGrid(f)
  await until(() => page2.comparing)
  assert.equal(f.last().state, 'comparing')
  assert.equal((await f.send('match')).state, 'matchSaved')
  const count = page2.replies.length
  page2.advance(100)
  await until(() => page2.replies.length >= count + 2)
  assert.equal(f.last().state, 'active')
  assert.equal(page2.status, 'Jellyfin didn’t open. Press OK to try again.', 'the next page knows what was chosen last')

  page2.press()
  await until(() => pendingRead !== null)
  f.elapse(3000)
  const second = pendingRead
  pendingRead = null
  second.reply({ op: 'currentResult', seq: second.body.seq, generation: second.body.generation, status: 'app',
    appId: runtime[0].appId, namespace: runtime[0].namespace, ended: false })
  await until(() => page2.status === UNSURE)
  assert.equal(page2.navigation.length, 0)

  await f.send('stop')
  await until(() => f.exit !== null)
})
