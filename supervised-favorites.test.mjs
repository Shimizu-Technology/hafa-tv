// Focused offline synthetic tests for supervisedFavoritesTrial and the
// operator.mjs seven-favorites wire contract. Synthetic fixtures and RFC 5737
// addresses only; no live defaults, network I/O, or hardware access.
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { supervisedFavoritesTrial } from './supervised-favorites.mjs'
import { nativeTrial } from './native-trial.mjs'
import { channel, parse } from './operator.mjs'
import { journal } from './journal.mjs'
import { ORDER } from './destination.mjs'

const origin = 'https://trial.invalid:8754'
const local = '192.0.2.1'
const tv = '192.0.2.2'
const jellyfin = '192.0.2.3'
const expectedDestination = 'http://' + local + ':8753/web/index.html'
const firmware = 'test-fw'
const binding = 'a'.repeat(64)
const otherBinding = 'b'.repeat(64)
const NATIVE_TILES = ORDER.slice(1)

const app = n => ({ namespace: 1, appId: 'fixture-' + n })
const nativeMapping = n => ({ firmware, launch: app(n + 10), readback: [app(n)] })
const allNativeMappings = () => ({
  firmware,
  runtime: [app(0)],
  services: Object.fromEntries(NATIVE_TILES.map((name, i) => [name, nativeMapping(i + 1)]))
})
const reading = n => JSON.stringify({
  STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: app(n).appId, NAME_SPACE: 1 } }
})
const settle = () => new Promise(resolve => setImmediate(resolve))
const drain = async () => {
  for (let i = 0; i < 4; i++) await settle()
}

const wireShape = new RegExp(
  '^\\{"revision":\\d+,"state":"(idle|launchPending|waiting|matchSaved|active|confirmingJellyfin|confirmedJellyfin|warning|acknowledged|pageEnded|ended|failed)"\\}$|' +
  '^\\{"revision":\\d+,"state":"warning","set":"(this|other|unknown)"\\}$|' +
  '^\\{"revision":\\d+,"state":"comparing","comparison":"[0-9a-f]{12}"\\}$|' +
  '^\\{"revision":\\d+,"state":"(nativePending|nativeVerified|nativeAlreadyOpen|nativeNotSent)","tile":"(YouTube|Disney\\+|Netflix|Hulu|Spotify|Peacock|Paramount\\+|Starz)"\\}$'
)

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'htv-seven-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function slow(disk) {
  let gate = null, fail = false
  const saves = [], writing = new Set()
  return {
    binding: disk.binding,
    saves,
    async drain() {
      do {
        await settle()
        await Promise.allSettled([...writing])
      } while (writing.size)
      await settle()
    },
    hold() { gate = Promise.withResolvers() },
    release() { gate?.resolve(); gate = null },
    failNext() { fail = true },
    load: () => disk.load(),
    save(value) {
      const write = (async () => {
        if (gate) await gate.promise
        if (fail) { fail = false; throw Error('synthetic write failure') }
        await disk.save(value)
        saves.push(value)
      })()
      writing.add(write)
      write.finally(() => writing.delete(write)).catch(() => {})
      return write
    },
    close: () => disk.close(),
    get closed() { return disk.closed }
  }
}

function makeFrontend({ enabled = () => true, calls = [] } = {}) {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_, __, done) => { calls.push('bind'); server.listening = true; done() }
  server.close = done => { server.listening = false; calls.push('close'); done() }
  server.closeAllConnections = () => calls.push('drain')
  const frontend = {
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
    quickConnectEnabled: () => { calls.push('quick connect'); return enabled() }
  }
  return { frontend, server }
}

async function fixture(dir, {
  current = () => reading(0),
  launch = () => 'accepted',
  enabled = () => true,
  authenticated = true,
  storeBinding = binding
} = {}) {
  let time = 0
  const calls = [], reads = [], launches = []
  const selection = { generation: 1, authenticated, binding: storeBinding, firmware, mappings: allNativeMappings() }
  const mac = {
    snapshot: () => selection,
    current(request) {
      reads.push(request)
      return current(request, reads.length)
    },
    launch(name, request) {
      launches.push({ name, request })
      return launch(name, request, launches.length)
    },
    stop() { calls.push('stop') },
    forget() { calls.push('forget'); return true }
  }
  const { frontend, server } = makeFrontend({ enabled, calls })
  const disk = journal(dir)
  disk.binding = storeBinding
  const store = slow(disk)
  const trial = await supervisedFavoritesTrial({ origin, store, mac, frontend, now: () => time })
  return {
    trial, store, selection, server, calls, reads, launches,
    elapse(ms) { time += ms }
  }
}

function connect(f) {
  let tick, shut = 0
  const input = new PassThrough(), output = new PassThrough()
  const lines = []
  let waiters = []
  output.on('data', chunk => {
    for (const text of chunk.toString().split('\n').filter(Boolean)) {
      assert.match(text, wireShape)
      lines.push(JSON.parse(text))
    }
    waiters = waiters.filter(w => !w())
  })
  const session = channel({
    trial: f.trial,
    input,
    output,
    shutdown() { shut++ },
    schedule(fn) { tick = fn; return 1 },
    cancel() { tick = null }
  })
  const last = () => lines.at(-1)
  return {
    lines, session, last, input, output,
    get shut() { return shut },
    advance(ms) { f.elapse(ms); tick?.() },
    send(action, revision = last().revision) {
      const count = lines.length
      const reply = new Promise(resolve => waiters.push(() => lines.length > count && (resolve(last()), true)))
      input.write(JSON.stringify({ action, revision }) + '\n')
      return reply
    }
  }
}

function viewer(page) {
  const start = page.begin()
  assert(start, 'Expected page.begin() offer')
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  let next = start.challenge
  return {
    offer: start,
    tiles: start.tiles,
    destination: start.jellyfinDestination,
    comparison: createHash('sha256').update(JSON.stringify([origin, start.id, pub])).digest('hex').slice(0, 12),
    packet(event) {
      const data = Buffer.from(JSON.stringify([origin, start.id, next, event]))
      const sig = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      return [event, event === 'focus' ? pub : null, sig]
    },
    async submit(event, signal, release) {
      const reply = await page.submit(this.packet(event), signal, release)
      if (reply?.challenge) next = reply.challenge
      return reply
    }
  }
}

function captureRelease() {
  const releases = []
  function release(payload, dispatch) {
    const grant = dispatch()
    if (!grant) return false
    releases.push({ payload, grant })
    return true
  }
  return { releases, release }
}

async function openAndActivate(c, page, action = 'start') {
  const pending = await c.send(action)
  assert.equal(pending.state, 'launchPending')
  const v = viewer(page)
  assert.equal(v.offer.combinedTrial, true)
  assert.equal(v.offer.activationPulse, true)
  assert.equal(v.offer.jellyfinDestination, expectedDestination)
  assert.equal((await v.submit('focus')).state, 'comparing')
  const comparing = await c.send('launchAccepted', pending.revision)
  assert.deepEqual(comparing, { revision: pending.revision + 1, state: 'comparing', comparison: v.comparison })
  const matchSaved = await c.send('match', comparing.revision)
  assert.deepEqual(matchSaved, { revision: comparing.revision + 1, state: 'matchSaved' })
  // Two-pulse Stage B activation: first pulse receives active + challenge, second proves activation.
  assert.equal((await v.submit('pulse')).state, 'active')
  c.advance(0)
  assert.equal(c.last().state, 'matchSaved')
  assert.equal((await v.submit('pulse')).state, 'active')
  c.advance(0)
  assert.equal(c.last().state, 'active')
  return v
}

const saved = async dir => JSON.parse(await readFile(join(dir, 'recovery.json'), 'utf8')).unresolved

test('operator wire validates exact native states and non-Jellyfin tiles with no new commands', async () => {
  // No new operator commands are accepted by parse().
  for (const action of ['confirmNative', 'nativeLaunch', 'selectNative', 'launchNative']) {
    assert.equal(parse(JSON.stringify({ action, revision: 1 })), null)
  }

  for (const state of ['nativePending', 'nativeVerified', 'nativeAlreadyOpen', 'nativeNotSent']) {
    for (const tile of NATIVE_TILES) {
      let current = { state, tile }
      const input = new PassThrough(), output = new PassThrough()
      const lines = []
      output.on('data', chunk => {
        for (const text of chunk.toString().split('\n').filter(Boolean)) lines.push(JSON.parse(text))
      })
      const session = channel({
        trial: { snapshot: () => current, line: async () => false, close: async () => {} },
        input, output, schedule: () => 1, cancel: () => {}
      })
      assert.deepEqual(lines, [{ revision: 1, state, tile }])
      input.end()
      assert.equal(await session.done, 0)
    }

    // Reject Jellyfin, missing tile, unknown tile, and extra fields.
    for (const bad of [
      { state, tile: 'Jellyfin' },
      { state },
      { state, tile: 'UnknownApp' },
      { state, tile: 'YouTube', extra: true }
    ]) {
      const input = new PassThrough(), output = new PassThrough()
      const session = channel({
        trial: { snapshot: () => bad, line: async () => false, close: async () => {} },
        input, output, schedule: () => 1, cancel: () => {}
      })
      assert.equal(await session.done, 1, JSON.stringify(bad))
    }
  }
})

test('unsupervised nativeTrial default remains unchanged and missing synthetic fixtures close journal', async t => {
  const dir = await scratch(t)
  const disk = journal(dir)
  disk.binding = binding
  const selection = { generation: 1, authenticated: true, binding, firmware, mappings: allNativeMappings() }
  const mac = {
    snapshot: () => selection,
    current: () => reading(0),
    launch: () => 'accepted',
    stop() {},
    forget: () => true
  }
  const trial = await nativeTrial({ origin, store: disk, mac, now: () => 0 })
  assert.equal(trial.operator.grantLaunch, undefined)
  assert.equal(trial.operator.cancelGrant, undefined)
  assert.equal(trial.operator.launchResult, undefined)
  assert.equal((await trial.operator.start()).ok, true)
  assert.equal(trial.operator.status().launchPending, undefined)
  await trial.operator.stop()
  disk.close()

  // Missing synthetic frontend must reject and close the owned journal.
  const owned = journal(await scratch(t))
  owned.binding = binding
  await assert.rejects(supervisedFavoritesTrial({ origin, store: owned, mac }))
  assert.equal(owned.closed, true)

  // Unauthenticated selection must reject and close the owned journal.
  const owned2 = journal(await scratch(t))
  owned2.binding = binding
  const { frontend } = makeFrontend()
  await assert.rejects(supervisedFavoritesTrial({
    origin,
    store: owned2,
    mac: { ...mac, snapshot: () => ({ ...selection, authenticated: false }) },
    frontend
  }))
  assert.equal(owned2.closed, true)
})

test('supervised favorites lifecycle: Jellyfin confirmation and all eight native apps with readback', async t => {
  const dir = await scratch(t)
  let currentReading = reading(0)
  const f = await fixture(dir, { current: () => currentReading })
  const c = connect(f)
  assert.deepEqual(c.lines, [{ revision: 1, state: 'idle' }])

  // 1. Jellyfin handoff + local confirmation unchanged.
  let v = await openAndActivate(c, f.trial.page, 'start')
  assert.deepEqual(v.tiles.map(tile => tile.name), ORDER)
  assert(v.tiles.every(tile => tile.enabled))
  const jf = captureRelease()
  assert.equal(await v.submit('Jellyfin', undefined, jf.release), null)
  assert.equal(jf.releases.length, 1)
  assert.deepEqual(jf.releases[0].payload, { state: 'jellyfinHandoff', destination: expectedDestination })
  assert.equal(f.reads.length, 0)
  assert.equal(f.launches.length, 0)
  c.advance(0)
  assert.equal(c.last().state, 'confirmingJellyfin')
  assert.equal((await c.send('confirmJellyfin')).state, 'confirmedJellyfin')
  assert.equal(f.server.listening, true)

  // 2..9. All eight native favorites from a different baseline -> nativePending -> nativeVerified.
  for (let i = 0; i < NATIVE_TILES.length; i++) {
    const tile = NATIVE_TILES[i]
    currentReading = reading(i === 0 ? 0 : i)
    v = await openAndActivate(c, f.trial.page, 'relaunch')
    const reply = await v.submit(tile)
    assert.deepEqual(reply, { state: 'nativeChoice' })
    await drain()
    c.advance(0)
    assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativePending', tile })
    // Relaunch and confirmJellyfin are blocked during nativePending.
    assert.deepEqual(await c.send('relaunch'), c.last())
    assert.deepEqual(await c.send('confirmJellyfin'), c.last())
    // Unchanged and arbitrary replies never award credit.
    c.advance(250)
    await drain()
    c.advance(0)
    assert.equal(c.last().state, 'nativePending')
    currentReading = 'not-json'
    c.advance(250)
    await drain()
    c.advance(0)
    assert.equal(c.last().state, 'nativePending')
    // Verified readback settles durably and emits nativeVerified with exact tile.
    currentReading = reading(i + 1)
    c.advance(250)
    await f.store.drain()
    c.advance(0)
    assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeVerified', tile })
    assert.equal(await saved(dir), null)
  }

  assert(!c.lines.some(line => line.state === 'selected'))
  assert.equal((await c.send('stop')).state, 'ended')
  assert.equal(await c.session.done, 0)
  assert.equal(f.store.closed, true)
  assert.equal(await saved(dir), null)
})

test('matchSaved blocks early choices and permits fast terminal native transition after activation pulse', async t => {
  const dir = await scratch(t)
  // YouTube is already open so choice resolves immediately on baseline read.
  const f = await fixture(dir, { current: () => reading(1) })
  const c = connect(f)
  const pending = await c.send('start')
  const v = viewer(f.trial.page)
  await v.submit('focus')
  await c.send('launchAccepted', pending.revision)
  const matchSaved = await c.send('match')
  assert.equal(matchSaved.state, 'matchSaved')

  // First pulse delivers active; choice BEFORE the answering pulse is refused.
  assert.equal((await v.submit('pulse')).state, 'active')
  assert.equal(await v.submit('YouTube'), null)
  assert.equal(f.reads.length, 0)
  assert.equal(f.launches.length, 0)

  // Second pulse completes activation; immediate native choice before a tick transitions
  // directly from matchSaved -> nativeAlreadyOpen without requiring an intermediate active line.
  assert.equal((await v.submit('pulse')).state, 'active')
  const reply = await v.submit('YouTube')
  assert.deepEqual(reply, { state: 'alreadyOpen' })
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: matchSaved.revision + 1, state: 'nativeAlreadyOpen', tile: 'YouTube' })
  assert.equal(f.launches.length, 0)
  assert.equal(await saved(dir), null)
  // No warning; immediate Relaunch works.
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('stopBeforeLaunch', c.last().revision - 1)
  assert.equal(await c.session.done, 0)
})

test('nativePending covers baseline read, slow journal clear, and blocks relaunch; failed clear fails closed', async t => {
  const dir = await scratch(t)
  let currentReading = reading(0)
  let baselineGate = Promise.withResolvers()
  let holdBaseline = true
  const f = await fixture(dir, {
    async current() {
      if (holdBaseline) {
        holdBaseline = false
        await baselineGate.promise
      }
      return currentReading
    }
  })
  const c = connect(f)
  let v = await openAndActivate(c, f.trial.page, 'start')

  // Baseline read held in flight -> nativePending published and blocks relaunch.
  const choice = v.submit('Netflix')
  await settle()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativePending', tile: 'Netflix' })
  for (const action of ['relaunch', 'start', 'match', 'confirmJellyfin', 'acknowledge']) {
    assert.deepEqual(await c.send(action), c.last())
  }
  assert.equal(f.launches.length, 0)

  // Release baseline; dispatch runs and hold journal clear on verified readback.
  baselineGate.resolve()
  assert.deepEqual(await choice, { state: 'nativeChoice' })
  await drain()
  f.store.hold()
  currentReading = reading(3) // Netflix
  c.advance(250)
  await drain()
  c.advance(0)
  // Clear is not durable yet -> still nativePending, relaunch still blocked.
  assert.equal(c.last().state, 'nativePending')
  assert.equal((await c.send('relaunch')).state, 'nativePending')
  f.store.release()
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeVerified', tile: 'Netflix' })
  assert.equal(await saved(dir), null)

  // Failed clear write on a verified native tile must never publish nativeVerified.
  currentReading = reading(0)
  v = await openAndActivate(c, f.trial.page, 'relaunch')
  assert.deepEqual(await v.submit('Hulu'), { state: 'nativeChoice' })
  await drain()
  f.store.failNext()
  currentReading = reading(4) // Hulu
  c.advance(250)
  await f.store.drain()
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  assert(!c.lines.some(line => line.state === 'nativeVerified' && line.tile === 'Hulu'))
  await c.send('stop')
  assert.equal(await c.session.done, 1)

  const restart = await fixture(dir)
  assert.deepEqual(restart.trial.snapshot(), { state: 'warning', set: 'this' })
  await restart.trial.close()
})

test('nativeNotSent covers unreadable baseline, driver not-sent, and pre-dispatch storage failure without warning', async t => {
  const dir = await scratch(t)
  let currentReading = 'unreadable'
  let launchResult = 'accepted'
  const f = await fixture(dir, {
    current: () => currentReading,
    launch: () => launchResult
  })
  const c = connect(f)

  // 1. Unreadable baseline -> zero dispatch, nativeNotSent.
  let v = await openAndActivate(c, f.trial.page, 'start')
  assert.deepEqual(await v.submit('Disney+'), { state: 'preDispatchFailed' })
  assert.equal(f.launches.length, 0)
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeNotSent', tile: 'Disney+' })

  // 2. Driver refuses with 'not-sent' -> nativeNotSent, no warning.
  currentReading = reading(0)
  launchResult = 'not-sent'
  v = await openAndActivate(c, f.trial.page, 'relaunch')
  assert.deepEqual(await v.submit('Spotify'), { state: 'nativeChoice' })
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeNotSent', tile: 'Spotify' })

  // 3. Pre-dispatch storage failure -> recovery clears -> nativeNotSent, no warning.
  launchResult = 'accepted'
  v = await openAndActivate(c, f.trial.page, 'relaunch')
  f.store.failNext()
  assert.equal(await v.submit('Peacock'), null)
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeNotSent', tile: 'Peacock' })
  assert.equal(await saved(dir), null)
  assert.equal((await c.send('relaunch')).state, 'launchPending')
  await c.send('launchNotSent')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})

test('warnings during nativePending: deadline expiry, external app change, and bound TV warning scope', async t => {
  const dir = await scratch(t)
  let currentReading = reading(0)
  const f = await fixture(dir, { current: () => currentReading })
  const c = connect(f)

  // 1. Post-dispatch 10s deadline with unchanged readback -> warning, no credit.
  let v = await openAndActivate(c, f.trial.page, 'start')
  assert.deepEqual(await v.submit('YouTube'), { state: 'nativeChoice' })
  await drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativePending', tile: 'YouTube' })
  c.advance(10000)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'warning', set: 'this' })
  await f.store.drain()
  assert.equal((await saved(dir)).reason, 'deadline')
  assert.deepEqual(await c.send('relaunch'), c.last())
  assert.equal((await c.send('acknowledge')).state, 'acknowledged')
  assert.equal(await saved(dir), null)

  // 2. Another controller changes apps during verification -> warning (changed).
  v = await openAndActivate(c, f.trial.page, 'relaunch')
  assert.deepEqual(await v.submit('YouTube'), { state: 'nativeChoice' })
  await drain()
  c.advance(0)
  assert.equal(c.last().state, 'nativePending')
  currentReading = reading(3) // Netflix opened instead of YouTube
  c.advance(250)
  await drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'warning', set: 'this' })
  await f.store.drain()
  assert.equal((await saved(dir)).reason, 'changed')
  await c.send('stop')
  assert.equal(await c.session.done, 0)

  // 3. Bound warning belongs to the first TV; another TV sees set:'other' and cannot acknowledge.
  const other = await fixture(dir, { storeBinding: otherBinding })
  const oc = connect(other)
  assert.deepEqual(oc.last(), { revision: 1, state: 'warning', set: 'other' })
  assert.deepEqual(await oc.send('acknowledge'), { revision: 1, state: 'warning', set: 'other' })
  assert.deepEqual(await oc.send('start'), { revision: 1, state: 'warning', set: 'other' })
  await oc.send('stop')
  assert.equal(await oc.session.done, 0)
})

test('stale revisions, old pages, duplicate OK, and 10s opening deadline including Match', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const idle = c.last()
  const pending = await c.send('start')
  const first = viewer(f.trial.page)
  await first.submit('focus')
  // Stale launchAccepted revision is ignored.
  assert.deepEqual(await c.send('launchAccepted', idle.revision), pending)
  const comparing = await c.send('launchAccepted', pending.revision)
  assert.equal(comparing.state, 'comparing')
  // Stale match revision is ignored.
  assert.deepEqual(await c.send('match', pending.revision), comparing)
  // 10s deadline includes Match (no 30s Stage A extension).
  f.elapse(10000)
  assert.equal((await c.send('match', comparing.revision)).state, 'warning')
  assert.equal((await c.send('acknowledge')).state, 'acknowledged')

  // Fresh Relaunch invalidates old page; duplicate OK fires only once.
  const activeViewer = await openAndActivate(c, f.trial.page, 'relaunch')
  assert.equal(await first.submit('YouTube'), null)
  const ok = activeViewer.packet('YouTube')
  const firstChoice = f.trial.page.submit(ok)
  assert.equal(await f.trial.page.submit(ok), null)
  assert.deepEqual(await firstChoice, { state: 'nativeChoice' })
  await drain()
  assert.equal(f.launches.length, 1)
  await c.send('stop')
})

test('grant cancellation (stopBeforeLaunch) and Stop during nativePending', async t => {
  const dir = await scratch(t)
  let launchGate = Promise.withResolvers()
  const f = await fixture(dir, {
    launch: () => launchGate.promise
  })
  const c = connect(f)

  // Uninvoked grant cancelled by stopBeforeLaunch after pairing invalidation clears cleanly.
  const request = c.last().revision
  assert.equal((await c.send('start')).state, 'launchPending')
  f.selection.generation++
  c.advance(1)
  assert.equal(c.last().state, 'failed')
  await f.store.drain()
  assert.equal((await saved(dir)).reason, 'interrupted')
  // Stale revision is ignored; initiating revision cancels cleanly.
  c.input.write(JSON.stringify({ action: 'stopBeforeLaunch', revision: request + 1 }) + '\n')
  assert.equal(c.shut, 0)
  await c.send('stopBeforeLaunch', request)
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)

  // Stop while native launch is in flight and driver proves 'not-sent' leaves no warning.
  const f2 = await fixture(dir, { launch: () => launchGate.promise })
  const c2 = connect(f2)
  const v2 = await openAndActivate(c2, f2.trial.page, 'start')
  assert.deepEqual(await v2.submit('YouTube'), { state: 'nativeChoice' })
  await settle()
  c2.advance(0)
  assert.equal(c2.last().state, 'nativePending')
  const stopping = c2.send('stop')
  await settle()
  launchGate.resolve('not-sent')
  assert.equal((await stopping).state, 'ended')
  assert.equal(await c2.session.done, 0)
  assert.equal(await saved(dir), null)

  // Stop during post-dispatch verification keeps interrupted warning across restart.
  const f3 = await fixture(dir, { current: () => reading(0), launch: () => 'accepted' })
  const c3 = connect(f3)
  const v3 = await openAndActivate(c3, f3.trial.page, 'start')
  assert.deepEqual(await v3.submit('YouTube'), { state: 'nativeChoice' })
  await drain()
  c3.advance(0)
  assert.equal(c3.last().state, 'nativePending')
  assert.equal((await c3.send('stop')).state, 'ended')
  assert.equal(await c3.session.done, 0)
  assert.equal((await saved(dir)).reason, 'interrupted')

  const restart = await fixture(dir)
  assert.deepEqual(restart.trial.snapshot(), { state: 'warning', set: 'this' })
  await restart.trial.close()
})

test('frontend loss at startup and mid-session fails closed and blocks new choices and relaunch', async t => {
  // 1. Startup with Quick Connect disabled -> failed, no listener, start refused.
  const blockedDir = await scratch(t)
  const blocked = await fixture(blockedDir, { enabled: () => false })
  const bc = connect(blocked)
  assert.deepEqual(bc.last(), { revision: 1, state: 'failed' })
  assert.equal(blocked.server.listening, false)
  assert.deepEqual(await bc.send('start'), { revision: 1, state: 'failed' })
  await bc.send('stop')
  assert.equal(await bc.session.done, 0)

  // 2. Mid-session frontend loss during active blocks native and Jellyfin choices and relaunch.
  const activeDir = await scratch(t)
  const f = await fixture(activeDir)
  const c = connect(f)
  const v = await openAndActivate(c, f.trial.page, 'start')
  f.server.listening = false
  f.server.emit('close')
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  assert.equal(await v.submit('YouTube'), null)
  assert.equal(await v.submit('Jellyfin'), null)
  assert.equal(f.reads.length, 0)
  assert.equal(f.launches.length, 0)
  assert.equal((await c.send('relaunch')).state, 'failed')
  await c.send('stop')
  assert.equal(await c.session.done, 0)

  // 3. Frontend loss during nativePending -> failed, then deadline -> warning.
  const pendingDir = await scratch(t)
  const fp = await fixture(pendingDir)
  const cp = connect(fp)
  const vp = await openAndActivate(cp, fp.trial.page, 'start')
  assert.deepEqual(await vp.submit('YouTube'), { state: 'nativeChoice' })
  await drain()
  cp.advance(0)
  assert.equal(cp.last().state, 'nativePending')
  fp.server.listening = false
  fp.server.emit('close')
  cp.advance(0)
  assert.equal(cp.last().state, 'failed')
  cp.advance(10000)
  assert.deepEqual(cp.last(), { revision: cp.last().revision, state: 'warning', set: 'this' })
  await cp.send('stop')
  assert.equal(await cp.session.done, 0)
})

for (const stage of ['journal write', 'baseline read']) {
  test('frontend lost during ' + stage + ' prevents native dispatch after failure', async t => {
    const dir = await scratch(t)
    const entered = Promise.withResolvers()
    const baseline = Promise.withResolvers()
    const f = await fixture(dir, { current() {
      entered.resolve()
      return baseline.promise
    } })
    const c = connect(f)
    const v = await openAndActivate(c, f.trial.page)
    if (stage === 'journal write') f.store.hold()
    const choice = v.submit('YouTube')
    if (stage === 'journal write') await settle()
    else await entered.promise
    c.advance(0)
    assert.equal(c.last().state, 'nativePending')
    f.server.listening = false
    f.server.emit('close')
    c.advance(0)
    assert.equal(c.last().state, 'failed')
    f.store.release()
    baseline.resolve(reading(0))
    const reply = await choice
    await c.send('stop')
    assert.equal(await c.session.done, 0)
    assert.equal(f.launches.length, 0)
    assert.equal(f.reads.length, stage === 'journal write' ? 0 : 1)
    assert.equal(reply, null)
    assert.equal(await saved(dir), null)
  })
}

test('frontend lost after dispatch allows readback to settle without a second launch', async t => {
  const dir = await scratch(t)
  const reply = Promise.withResolvers()
  const f = await fixture(dir, { current: (_, count) => count === 1 ? reading(0) : reply.promise })
  const c = connect(f)
  const v = await openAndActivate(c, f.trial.page)
  assert.deepEqual(await v.submit('YouTube'), { state: 'nativeChoice' })
  await drain()
  assert.equal(f.reads.length, 2)
  f.server.listening = false
  f.server.emit('close')
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  reply.resolve(reading(1))
  await f.store.drain()
  c.advance(0)
  assert.equal(c.last().state, 'failed')
  assert.equal(f.launches.length, 1)
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
})

for (const alreadyPublished of [false, true]) {
  test('matching non-dispatch proof survives frontend loss, failure published ' + alreadyPublished, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const c = connect(f)
    const grant = await c.send('start')
    assert.equal(grant.state, 'launchPending')
    f.server.listening = false
    f.server.emit('close')
    if (alreadyPublished) {
      c.advance(0)
      assert.equal(c.last().state, 'failed')
      assert.equal((await c.send('launchNotSent', grant.revision - 1)).state, 'failed')
      assert.equal((await saved(dir)).reason, 'pending')
    }
    assert.equal((await c.send('launchNotSent', grant.revision)).state, 'failed')
    await c.send('stop')
    assert.equal(await c.session.done, 0)
    assert.equal(await saved(dir), null)
  })
}

for (const loss of ['changed selection', 'deadline before publication', 'published deadline']) {
  test('late launchNotSent preserves a finalized warning after ' + loss, async t => {
    const dir = await scratch(t)
    const f = await fixture(dir)
    const c = connect(f)
    const grant = await c.send('start')
    assert.equal(grant.state, 'launchPending')
    const interrupted = loss === 'changed selection'
    if (interrupted) {
      f.selection.generation++
    } else {
      f.server.listening = false
      f.server.emit('close')
      f.elapse(10000)
      if (loss === 'published deadline') {
        c.advance(0)
        assert.equal(c.last().state, 'warning')
      }
    }
    const reply = await c.send('launchNotSent', grant.revision)
    await c.send('stop')
    assert.equal(await c.session.done, 1)
    assert.equal(reply.state, interrupted ? 'failed' : 'warning')
    assert.equal((await saved(dir)).reason, interrupted ? 'interrupted' : 'deadline')
    const restart = await fixture(dir)
    assert.deepEqual(restart.trial.snapshot(), { state: 'warning', set: 'this' })
    await restart.trial.close()
  })
}

test('an old Start refusal cannot clear a newer Relaunch after frontend loss', async t => {
  const dir = await scratch(t)
  const f = await fixture(dir)
  const c = connect(f)
  const first = await c.send('start')
  assert.equal((await c.send('launchNotSent', first.revision)).state, 'ended')
  const second = await c.send('relaunch')
  assert.equal(second.state, 'launchPending')
  const record = await saved(dir)
  f.server.listening = false
  f.server.emit('close')
  assert.equal((await c.send('launchNotSent', first.revision)).state, 'failed')
  await f.store.drain()
  assert.deepEqual(await saved(dir), record)
  assert.equal((await c.send('launchNotSent', second.revision)).state, 'failed')
  await c.send('stop')
  assert.equal(await c.session.done, 0)
  assert.equal(await saved(dir), null)
})

test('unattended Jellyfin releases only within 3 s of asking and 1 s of getting the reading, rechecked at release', async t => {
  async function runCase({ readDelayMs, releaseDelayMs, currentReply = reading(0), expectRelease }) {
    const dir = await scratch(t)
    let time = 0
    const calls = [], reads = [], launches = []
    const selection = { generation: 1, authenticated: true, binding, firmware, mappings: allNativeMappings() }
    const mac = {
      snapshot: () => selection,
      async current(request) {
        reads.push(request)
        time += readDelayMs
        return currentReply
      },
      launch(name, request) {
        launches.push({ name, request })
        return 'accepted'
      },
      stop() { calls.push('stop') },
      forget() { calls.push('forget'); return true }
    }
    const { frontend } = makeFrontend({ calls })
    const disk = journal(dir)
    disk.binding = binding
    const store = slow(disk)
    const trial = await supervisedFavoritesTrial({ origin, store, mac, frontend, unattended: true, now: () => time })
    const f = { trial, store, selection, calls, reads, launches, elapse(ms) { time += ms } }
    const c = connect(f)
    const v = await openAndActivate(c, trial.page, 'start')

    const releases = []
    const delayedRelease = (payload, dispatch) => {
      time += releaseDelayMs
      const grant = dispatch()
      if (!grant) return false
      releases.push({ payload, grant })
      return true
    }
    const reply = await v.submit('Jellyfin', undefined, delayedRelease)
    assert.equal(reply, null)
    assert.equal(reads.length, 1)
    assert.equal(launches.length, 0)
    assert.equal(releases.length, expectRelease ? 1 : 0)
    c.advance(0)
    assert.equal(c.last().state, expectRelease ? 'waiting' : 'pageEnded')
    await c.send('stop')
    assert.equal(await c.session.done, 0)
  }

  // Just under both limits -> released.
  await runCase({ readDelayMs: 2000, releaseDelayMs: 999, expectRelease: true })
  // 3000 ms from asking (even though only 500 ms since getting reading) -> refused at release.
  await runCase({ readDelayMs: 2500, releaseDelayMs: 500, expectRelease: false })
  // 1000 ms from getting reading (even though only 1500 ms since asking) -> refused at release.
  await runCase({ readDelayMs: 500, releaseDelayMs: 1000, expectRelease: false })
  // Reading itself took 3000 ms -> refused.
  await runCase({ readDelayMs: 3000, releaseDelayMs: 0, expectRelease: false })
  // Wrong screen (not runtime) -> refused.
  await runCase({ readDelayMs: 100, releaseDelayMs: 0, currentReply: reading(1), expectRelease: false })
})

test('unattended app tile does not send if 1 s elapses before launch and never emits vizioHome', async t => {
  const dir = await scratch(t)
  let time = 0
  let ticksAfterRead = 0
  const calls = [], reads = [], launches = []
  const selection = { generation: 1, authenticated: true, binding, firmware, mappings: allNativeMappings() }
  const mac = {
    snapshot: () => selection,
    async current(request) {
      reads.push(request)
      return reading(0)
    },
    launch(name, request) {
      launches.push({ name, request })
      return 'accepted'
    },
    stop() { calls.push('stop') },
    forget() { calls.push('forget'); return true }
  }
  const { frontend } = makeFrontend({ calls })
  const disk = journal(dir)
  disk.binding = binding
  const store = slow(disk)
  const trial = await supervisedFavoritesTrial({
    origin, store, mac, frontend, unattended: true,
    now: () => {
      if (ticksAfterRead > 0) {
        ticksAfterRead--
        if (ticksAfterRead === 0) time += 1000
      }
      return time
    }
  })
  const f = { trial, store, selection, calls, reads, launches, elapse(ms) { time += ms } }
  const c = connect(f)
  const v = await openAndActivate(c, trial.page, 'start')

  // Simulate 1000 ms elapsing after gotAt is recorded before the send check.
  const origCurrent = mac.current
  mac.current = async req => {
    const res = await origCurrent(req)
    ticksAfterRead = 2
    return res
  }
  const reply = await v.submit('YouTube')
  assert.deepEqual(reply, { state: 'preDispatchFailed' })
  assert.equal(launches.length, 0)
  await f.store.drain()
  c.advance(0)
  assert.deepEqual(c.last(), { revision: c.last().revision, state: 'nativeNotSent', tile: 'YouTube' })
  assert(!c.lines.some(line => line.state === 'vizioHome'))
  await c.send('stop')
  assert.equal(await c.session.done, 0)
})
