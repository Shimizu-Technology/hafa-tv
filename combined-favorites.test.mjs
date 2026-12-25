import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { nativeTrial } from './native-trial.mjs'
import { ORDER } from './destination.mjs'

const origin = 'https://trial.invalid:8754'
const local = '192.0.2.1'
const tv = '192.0.2.2'
const jellyfin = '192.0.2.3'
const expectedDestination = 'http://' + local + ':8753/web/index.html'
const firmware = 'test-fw'
const binding = 'a'.repeat(64)

const app = n => ({ namespace: 1, appId: 'fixture-' + n })
const native = n => ({ firmware, launch: app(n + 10), readback: [app(n)] })
const allNativeMappings = () => ({
  firmware,
  runtime: [app(0)],
  services: Object.fromEntries(ORDER.slice(1).map((name, i) => [name, native(i + 1)]))
})
const reading = n => JSON.stringify({
  STATUS: { RESULT: 'SUCCESS' },
  ITEM: { VALUE: { APP_ID: app(n).appId, NAME_SPACE: 1 } }
})
const drain = () => new Promise(resolve => setImmediate(resolve))

function approvedReview(overrides = {}) {
  return {
    operatorApproved: true,
    trustedLan: true,
    storageReviewed: true,
    provenanceVerified: true,
    licenseCompatible: true,
    browserCompatible: true,
    tvLayoutVerified: true,
    approvedVersion: 'synthetic',
    observedVersion: 'synthetic',
    ...overrides
  }
}

function makeFrontend({
  enabled = () => true,
  review = approvedReview(),
  localIp = local,
  tvIp = tv,
  jellyfinIp = jellyfin,
  bindError = null,
  closeError = null,
  calls = []
} = {}) {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_, __, done) => {
    if (bindError) {
      calls.push('bind-error')
      server.emit('error', bindError)
      return
    }
    calls.push('bind')
    server.listening = true
    done()
  }
  server.close = done => {
    server.listening = false
    calls.push('close')
    done(closeError)
  }
  server.closeAllConnections = () => calls.push('drain')
  const frontend = {
    local: localIp,
    tv: tvIp,
    jellyfin: jellyfinIp,
    review,
    createFrontend: () => server,
    quickConnectEnabled: enabled
  }
  return { frontend, server }
}

async function combinedFixture({
  baseline = reading(0),
  result = 'accepted',
  disk,
  config = allNativeMappings(),
  withFrontend = true,
  frontendOptions = {},
  frontendOverride,
  forgotten = true,
  holdSave = null
} = {}) {
  const selection = { generation: 1, authenticated: true, binding, firmware, mappings: config }
  let time = 0, record = null
  const calls = []
  const store = disk ?? {
    binding,
    load: async () => record,
    async save(value) {
      if (holdSave && value?.unresolved?.reason === 'pending') {
        await holdSave(value)
      }
      record = value
    }
  }
  const launches = [], reads = []
  const mac = {
    snapshot: () => selection,
    current(request) {
      reads.push(request)
      return typeof baseline === 'function' ? baseline(request, reads.length) :
        (reads.length === 1 ? baseline : mac.next)
    },
    launch(name, request) {
      launches.push({ name, request })
      return typeof result === 'function' ? result(name, request) : result
    },
    stop() { calls.push('stop') },
    forget() { calls.push('forget'); return forgotten }
  }
  const built = withFrontend ? makeFrontend({ ...frontendOptions, calls }) : null
  const frontend = frontendOverride !== undefined ? frontendOverride : built?.frontend
  const trial = await nativeTrial({ origin, store, mac, now: () => time, frontend })
  return {
    ...trial,
    mac,
    store,
    reads,
    launches,
    calls,
    selection,
    server: built?.server ?? null,
    advance(ms) { time += ms; trial.operator.tick() }
  }
}

async function viewer({ page, operator }, action = 'start') {
  const start = await operator[action]()
  assert.equal(start.ok, true)
  const offer = page.begin()
  assert(offer, 'Expected page.begin() offer')
  const { id, tiles, challenge } = offer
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
  assert.equal(focus?.state, 'comparing')
  next = focus.challenge
  assert.equal(page.comparison(), match)
  return { offer, tiles, packet, id: start.attempt, approve: () => operator.match(start.attempt, match) }
}

function captureRelease({ accept = true } = {}) {
  const releases = []
  function release(payload, dispatch) {
    if (!accept) return false
    const grant = dispatch()
    if (!grant) return false
    releases.push({ payload, grant })
    return true
  }
  return { releases, release }
}

test('combined mode exercises all nine destinations with mixed relaunches and one journal', async () => {
  let currentReading = reading(0)
  const h = await combinedFixture({
    baseline: () => currentReading
  })
  const { page, operator: op } = h
  assert.equal(op.readback, undefined)
  assert.equal(op.status().jellyfin.state, 'ready')

  let v = await viewer(h, 'start')
  assert.equal(v.offer.combinedTrial, true)
  assert.equal(v.offer.jellyfinDestination, expectedDestination)
  assert.equal(Object.hasOwn(v.offer, 'nativeTrial'), false)
  assert.deepEqual(v.tiles.map(t => t.name), ORDER)
  assert(v.tiles.every(t => t.enabled))
  assert(v.approve())

  // 1. Jellyfin handoff via release(), no native driver calls, confirm within 10s.
  const jf = captureRelease()
  const jfController = new AbortController()
  const jfPacket = v.packet('Jellyfin')
  const jfReply = await page.submit(jfPacket, jfController.signal, jf.release)
  assert.equal(jfReply, null)
  assert.equal(jf.releases.length, 1)
  assert.deepEqual(jf.releases[0].payload, {
    state: 'jellyfinHandoff',
    destination: expectedDestination
  })
  assert.equal(h.reads.length, 0)
  assert.equal(h.launches.length, 0)
  const jfAttempt = op.status().attempt
  assert.equal(jfAttempt?.target, 'Jellyfin')
  assert.equal(jfAttempt?.sent, true)
  assert.equal((await op.relaunch()).reason, 'busy')

  // Page disconnects after handoff; frontend stays available for playback.
  op.disconnect(v.id)
  assert.equal(h.server.listening, true)
  assert.equal(op.confirmJellyfin(v.id), null)
  assert.equal(op.confirmJellyfin(jfAttempt.id)?.outcome, 'verified')
  assert.equal(op.confirmJellyfin(jfAttempt.id), null)
  assert.equal(op.status().warning, null)

  // Frontend stays available past both 5m idle and 15m absolute windows.
  h.advance(900000)
  assert.equal(h.server.listening, true)

  // 2..9. Relaunch for each of the eight native apps from a different starting app.
  for (let i = 1; i < ORDER.length; i++) {
    const name = ORDER[i]
    const startingIndex = i === 1 ? 0 : i - 1
    currentReading = reading(startingIndex)
    v = await viewer(h, 'relaunch')
    assert.equal(v.offer.combinedTrial, true)
    assert.equal(v.offer.jellyfinDestination, expectedDestination)
    assert(v.approve())

    // Stale Jellyfin packet from first session cannot fire.
    const staleRelease = captureRelease()
    assert.equal(await page.submit(jfPacket, undefined, staleRelease.release), null)
    assert.equal(staleRelease.releases.length, 0)

    const nativeRelease = captureRelease()
    const reply = await page.submit(v.packet(name), undefined, nativeRelease.release)
    assert.deepEqual(reply, { state: 'nativeChoice' })
    assert.equal(nativeRelease.releases.length, 0)
    await drain()
    const attempt = op.status().attempt
    assert.equal(attempt?.target, name)
    assert.equal(attempt?.sent, true)
    // confirmJellyfin must never confirm a native attempt.
    assert.equal(op.confirmJellyfin(attempt.id), null)
    assert.equal(h.launches.at(-1)?.name, name)

    op.disconnect(v.id)
    // Unchanged readback never proves opening.
    h.advance(250)
    await drain()
    assert.equal(op.status().attempt?.id, attempt.id)
    // Transition to the target readback proves opening.
    currentReading = reading(i)
    h.advance(250)
    await drain()
    assert.equal(op.outcomes().at(-1)?.outcome, 'verified')
    assert.equal(op.outcomes().at(-1)?.target, name)
    assert.equal(op.status().warning, null)
    assert.equal(h.server.listening, true)
  }

  // Mix back to Jellyfin after native launches on the same host and journal.
  v = await viewer(h, 'relaunch')
  assert(v.approve())
  const secondJf = captureRelease()
  assert.equal(await page.submit(v.packet('Jellyfin'), undefined, secondJf.release), null)
  assert.equal(secondJf.releases.length, 1)
  const secondId = op.status().attempt.id
  assert.equal(op.confirmJellyfin(secondId)?.outcome, 'verified')
  assert.equal(h.launches.length, 8)
  assert.equal(h.launches.some(l => l.name === 'Jellyfin'), false)

  assert.equal(await op.stop(), true)
  assert.equal(h.server.listening, false)
  assert.deepEqual(h.calls.sort(), ['bind', 'close', 'drain', 'stop'])
})

test('existing native-only mode preserves nativeTrial:true and keeps Jellyfin disabled', async () => {
  const config = allNativeMappings()
  // Even if a caller injects a Jellyfin mapping, native-only mode strips it.
  config.services.Jellyfin = { manual: true }
  const h = await combinedFixture({ withFrontend: false, config })
  const { page, operator: op } = h
  assert.equal(Object.hasOwn(op.status(), 'jellyfin'), false)
  assert.equal(op.confirmJellyfin('any'), null)

  const v = await viewer(h)
  assert.equal(v.offer.nativeTrial, true)
  assert.equal(Object.hasOwn(v.offer, 'combinedTrial'), false)
  assert.equal(Object.hasOwn(v.offer, 'jellyfinDestination'), false)
  assert.equal(v.tiles[0].enabled, false)
  assert.equal(v.tiles[1].enabled, true)
  assert(v.approve())

  const cap = captureRelease()
  assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
  assert.equal(cap.releases.length, 0)
  assert.equal(h.reads.length, 0)

  h.mac.next = reading(1)
  assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
  await drain()
  h.advance(250)
  await drain()
  assert.equal(op.outcomes().at(-1)?.outcome, 'verified')
  assert.equal(await op.stop(), true)
})

test('no premature activation before Match and no early Jellyfin confirmation', async () => {
  const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() }
  let holdNext = false
  const h = await combinedFixture({
    holdSave: async () => {
      if (!holdNext) return
      holdNext = false
      gate.started.resolve()
      await gate.release.promise
    }
  })
  const { page, operator: op } = h
  const v = await viewer(h)
  const cap = captureRelease()

  // Before Match: neither Jellyfin nor native choices can activate.
  assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
  assert.equal(await page.submit(v.packet('YouTube'), undefined, cap.release), null)
  assert.equal(cap.releases.length, 0)
  assert.equal(h.reads.length, 0)
  assert.equal(h.launches.length, 0)
  assert(v.approve())

  // Hold the pending journal write for Jellyfin: confirmJellyfin must fail before release.
  holdNext = true
  const submitting = page.submit(v.packet('Jellyfin'), undefined, cap.release)
  await gate.started.promise
  const pendingAttempt = op.status().attempt
  assert.equal(pendingAttempt?.target, 'Jellyfin')
  assert.equal(pendingAttempt?.sent, false)
  assert.equal(cap.releases.length, 0)
  assert.equal(op.confirmJellyfin(pendingAttempt.id), null)

  gate.release.resolve()
  assert.equal(await submitting, null)
  assert.equal(cap.releases.length, 1)
  assert.equal(op.confirmJellyfin(pendingAttempt.id)?.outcome, 'verified')
  assert.equal(await op.stop(), true)
})

test('no double sends on duplicate OK or competing tiles for Jellyfin and native', async () => {
  const h = await combinedFixture()
  const { page, operator: op } = h

  // Jellyfin duplicate OK and competing native tile.
  let v = await viewer(h, 'start')
  assert(v.approve())
  const cap = captureRelease()
  const jfPacket = v.packet('Jellyfin')
  const first = page.submit(jfPacket, undefined, cap.release)
  assert.equal(await page.submit(jfPacket, undefined, cap.release), null)
  assert.equal(await page.submit(v.packet('YouTube'), undefined, cap.release), null)
  assert.equal(await first, null)
  assert.equal(cap.releases.length, 1)
  assert.equal(h.reads.length, 0)
  assert.equal(h.launches.length, 0)
  assert.equal(op.confirmJellyfin(op.status().attempt.id)?.outcome, 'verified')

  // Native duplicate OK and competing Jellyfin tile.
  v = await viewer(h, 'relaunch')
  assert(v.approve())
  const ytPacket = v.packet('YouTube')
  const firstNative = page.submit(ytPacket, undefined, cap.release)
  assert.equal(await page.submit(ytPacket, undefined, cap.release), null)
  assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
  assert.deepEqual(await firstNative, { state: 'nativeChoice' })
  await drain()
  assert.equal(cap.releases.length, 1)
  assert.equal(h.launches.length, 1)
  h.mac.next = reading(1)
  h.advance(250)
  await drain()
  assert.equal(op.outcomes().at(-1)?.outcome, 'verified')
  assert.equal(await op.stop(), true)
})

test('Jellyfin 10s deadline warning persists across restart and requires explicit acknowledgment', async () => {
  const h = await combinedFixture()
  const { page, operator: op } = h
  const v = await viewer(h)
  assert(v.approve())
  const cap = captureRelease()
  assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
  const id = op.status().attempt.id
  assert.equal(cap.releases.length, 1)

  // Expire 10s deadline without local confirmation.
  h.advance(10000)
  assert.equal(op.confirmJellyfin(id), null)
  assert.equal(op.status().warning?.reason, 'deadline')
  assert.equal((await op.relaunch()).reason, 'warning')
  assert.equal(await op.stop(), true)
  assert.equal(h.server.listening, false)

  // Restart with the same journal: warning blocks start and relaunch until acknowledged.
  const next = await combinedFixture({ disk: h.store })
  assert.equal((await next.operator.start()).reason, 'warning')
  assert.equal((await next.operator.relaunch()).reason, 'stopped')
  assert.equal(next.operator.confirmJellyfin(id), null)
  assert.equal(await next.operator.acknowledge(id), true)
  // Acknowledging alone sends nothing and opens no page.
  assert.equal(next.page.begin(), null)
  assert.equal(next.launches.length, 0)
  assert.equal(next.operator.status().attempt, null)
  // Explicit fresh start succeeds.
  const fresh = await viewer(next, 'start')
  assert(fresh.approve())
  assert.equal(await next.operator.stop(), true)
})

test('native intervening app warning blocks Jellyfin until acknowledged', async () => {
  const h = await combinedFixture()
  const { page, operator: op } = h
  h.mac.next = reading(3) // Netflix instead of YouTube
  const v = await viewer(h)
  assert(v.approve())
  assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
  await drain()
  assert.equal(op.outcomes().at(-1)?.outcome, 'unconfirmed')
  assert.equal(op.status().warning?.reason, 'changed')
  assert.equal((await op.relaunch()).reason, 'warning')
  assert.equal(await op.acknowledge(op.status().warning.attempt), true)
  assert.equal(page.begin(), null)

  const recovered = await viewer(h, 'relaunch')
  assert(recovered.approve())
  const cap = captureRelease()
  assert.equal(await page.submit(recovered.packet('Jellyfin'), undefined, cap.release), null)
  assert.equal(cap.releases.length, 1)
  assert.equal(op.confirmJellyfin(op.status().attempt.id)?.outcome, 'verified')
  assert.equal(await op.stop(), true)
})

test('missing release callback, rejected release, or pre-release abort never dispatches Jellyfin', async () => {
  for (const mode of ['missing-release', 'rejected-release', 'abort-before-save']) {
    let hold = null
    const h = await combinedFixture({
      holdSave: async () => {
        if (!hold) return
        hold.started.resolve()
        await hold.release.promise
      }
    })
    const { page, operator: op } = h
    const v = await viewer(h)
    assert(v.approve())
    const controller = new AbortController()
    let pending
    if (mode === 'abort-before-save') {
      hold = { started: Promise.withResolvers(), release: Promise.withResolvers() }
      const cap = captureRelease()
      pending = page.submit(v.packet('Jellyfin'), controller.signal, cap.release)
      await hold.started.promise
      controller.abort()
      hold.release.resolve()
      assert.equal(await pending, null)
      assert.equal(cap.releases.length, 0)
    } else if (mode === 'missing-release') {
      assert.equal(await page.submit(v.packet('Jellyfin'), controller.signal), null)
    } else {
      const cap = captureRelease({ accept: false })
      assert.equal(await page.submit(v.packet('Jellyfin'), controller.signal, cap.release), null)
      assert.equal(cap.releases.length, 0)
    }
    assert.equal(op.outcomes().at(-1)?.outcome, 'not-sent')
    assert.equal(op.status().warning, null)
    assert.equal(h.server.listening, true)
    assert.equal((await op.relaunch()).ok, true)
    assert.equal(await op.stop(), true)
  }
})

test('mismatched and unready frontend configs keep Jellyfin unavailable and preserve native baseline', async () => {
  // Missing explicit fixture functions must throw (no default frontend).
  await assert.rejects(combinedFixture({
    frontendOverride: Object.create(makeFrontend().frontend)
  }), /Explicit synthetic frontend/)
  await assert.rejects(combinedFixture({
    frontendOptions: { review: approvedReview({
      signedOutCheck: true, browserCompatible: false, tvLayoutVerified: false
    }) }
  }), /Explicit synthetic frontend/)
  await assert.rejects(combinedFixture({ frontendOverride: {} }), /Explicit synthetic frontend/)
  await assert.rejects(combinedFixture({ frontendOverride: null }), /Explicit synthetic frontend/)
  await assert.rejects(combinedFixture({
    frontendOverride: { local, tv, jellyfin, review: approvedReview() }
  }), /Explicit synthetic frontend/)

  const cases = [
    ['disabled Quick Connect', { enabled: () => false }, 'disabled'],
    ['unavailable Quick Connect', { enabled: () => null }, 'unavailable'],
    ['unapproved trust review', { review: approvedReview({ operatorApproved: false }) }, 'trust'],
    ['mismatched observed version', { review: approvedReview({ observedVersion: 'other' }) }, 'trust'],
    ['colliding local and tv IP', { localIp: tv, tvIp: tv }, 'config'],
    ['listener bind failure', { bindError: Error('EADDRINUSE') }, 'listener']
  ]

  for (const [, frontendOptions, expectedReason] of cases) {
    const h = await combinedFixture({ frontendOptions })
    const { page, operator: op } = h
    assert.equal(op.status().jellyfin.state, 'blocked')
    assert.equal(op.status().jellyfin.reason, expectedReason)
    assert.equal(h.server.listening, false)

    const v = await viewer(h)
    assert.equal(v.offer.nativeTrial, true)
    assert.equal(Object.hasOwn(v.offer, 'combinedTrial'), false)
    assert.equal(Object.hasOwn(v.offer, 'jellyfinDestination'), false)
    assert.equal(v.tiles[0].enabled, false)
    assert.equal(v.tiles[1].enabled, true)
    assert(v.approve())

    const cap = captureRelease()
    assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
    assert.equal(cap.releases.length, 0)
    assert.equal(op.confirmJellyfin('any'), null)

    // Native tile still verifies independently.
    h.mac.next = reading(1)
    assert.deepEqual(await page.submit(v.packet('YouTube')), { state: 'nativeChoice' })
    await drain()
    h.advance(250)
    await drain()
    assert.equal(op.outcomes().at(-1)?.outcome, 'verified')
    assert.equal(await op.stop(), true)
  }
})

test('omitted or stale native tiles stay disabled alongside ready Jellyfin', async () => {
  const config = allNativeMappings()
  delete config.services.Hulu
  config.services.Peacock.firmware = 'old-fw'
  const h = await combinedFixture({ config })
  const v = await viewer(h)
  assert.equal(v.offer.combinedTrial, true)
  assert.equal(v.tiles.find(t => t.name === 'Jellyfin').enabled, true)
  assert.equal(v.tiles.find(t => t.name === 'Hulu').enabled, false)
  assert.equal(v.tiles.find(t => t.name === 'Peacock').enabled, false)
  assert(v.approve())

  assert.equal(await h.page.submit(v.packet('Hulu')), null)
  assert.equal(await h.page.submit(v.packet('Peacock')), null)
  assert.equal(h.reads.length, 0)
  assert.equal(h.launches.length, 0)

  // Disabled choices leave session alive for an enabled tile.
  const cap = captureRelease()
  assert.equal(await h.page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
  assert.equal(cap.releases.length, 1)
  assert.equal(h.operator.confirmJellyfin(h.operator.status().attempt.id)?.outcome, 'verified')
  assert.equal(await h.operator.stop(), true)
})

test('another TV binding or mismatched firmware rejects without binding frontend', async () => {
  const calls = []
  const { frontend, server } = makeFrontend({ calls })
  const storeOther = { binding: 'b'.repeat(64), load: async () => null, save: async () => {} }
  await assert.rejects(
    combinedFixture({ disk: storeOther, frontendOverride: frontend }),
    /Verified native selection required/
  )
  assert.equal(server.listening, false)
  assert.deepEqual(calls, [])

  await assert.rejects(
    combinedFixture({ config: { ...allNativeMappings(), firmware: 'stale-fw' }, frontendOverride: frontend }),
    /Verified native selection required/
  )
  assert.equal(server.listening, false)
  assert.deepEqual(calls, [])
})

for (const action of ['stop', 'exit', 'forget']) {
  test(action + ' closes frontend and Mac session and persists warning on in-flight Jellyfin handoff', async () => {
    const h = await combinedFixture()
    const { page, operator: op } = h
    const v = await viewer(h)
    assert(v.approve())
    const cap = captureRelease()
    assert.equal(await page.submit(v.packet('Jellyfin'), undefined, cap.release), null)
    assert.equal(h.server.listening, true)

    assert.equal(await op[action](), true)
    assert.equal(h.server.listening, false)
    assert.equal(op.status().warning?.reason, 'interrupted')
    assert.equal(page.begin(), null)
    assert.equal((await op.start()).ok, false)
    if (action === 'forget') {
      assert.equal(h.calls.at(-1), 'forget')
    }
    assert(h.calls.includes('close'))
    assert(h.calls.includes('drain'))
    assert(h.calls.includes('stop'))
  })
}

test('losing Mac authentication or frontend listener stops combined session safely', async () => {
  // Losing Mac auth closes frontend and invalidates grid.
  const h1 = await combinedFixture()
  const v1 = await viewer(h1)
  assert(v1.approve())
  h1.selection.authenticated = false
  h1.advance(100)
  await drain()
  assert.equal(h1.server.listening, false)
  assert.equal(h1.page.begin(), null)
  assert.equal((await h1.operator.relaunch()).ok, false)
  assert.equal(await h1.operator.stop(), true)

  // Frontend listener loss before Jellyfin handoff prevents dispatch with no warning.
  const h2 = await combinedFixture()
  const v2 = await viewer(h2)
  assert(v2.approve())
  h2.server.listening = false
  h2.server.emit('close')
  const cap = captureRelease()
  assert.equal(await h2.page.submit(v2.packet('Jellyfin'), undefined, cap.release), null)
  assert.equal(cap.releases.length, 0)
  assert.equal(h2.operator.outcomes().at(-1)?.outcome, 'not-sent')
  assert.equal(h2.operator.status().warning, null)
  assert.equal(h2.page.begin(), null)
  assert.equal((await h2.operator.relaunch()).ok, false)
  assert.equal(await h2.operator.stop(), true)

  // Frontend listener loss after Jellyfin handoff blocks confirmJellyfin and expires to warning.
  const h3 = await combinedFixture()
  const v3 = await viewer(h3)
  assert(v3.approve())
  const cap3 = captureRelease()
  assert.equal(await h3.page.submit(v3.packet('Jellyfin'), undefined, cap3.release), null)
  const id3 = h3.operator.status().attempt.id
  h3.server.listening = false
  h3.server.emit('close')
  assert.equal(h3.operator.confirmJellyfin(id3), null)
  h3.advance(10000)
  assert.equal(h3.operator.status().warning?.reason, 'deadline')
  assert.equal(await h3.operator.stop(), true)
})

test('independent native baseline outcomes remain preserved in combined mode', async () => {
  for (const [baseline, expectedState, expectedOutcome] of [
    [reading(3), 'alreadyOpen', 'already-open'],
    ['bad-json', 'preDispatchFailed', 'not-sent'],
    [null, 'preDispatchFailed', 'not-sent']
  ]) {
    const h = await combinedFixture({ baseline })
    const v = await viewer(h)
    assert(v.approve())
    assert.deepEqual(await h.page.submit(v.packet('Netflix')), { state: expectedState })
    assert.equal(h.launches.length, 0)
    assert.equal(h.operator.outcomes().at(-1)?.outcome, expectedOutcome)
    assert.equal(h.operator.status().warning, null)
    assert.equal(h.server.listening, true)
    assert.equal((await h.operator.relaunch()).ok, true)
    assert.equal(await h.operator.stop(), true)
  }

  // Definite native refusal leaves no warning and keeps frontend alive until stop.
  const h = await combinedFixture({ result: 'not-sent' })
  const v = await viewer(h)
  assert(v.approve())
  assert.deepEqual(await h.page.submit(v.packet('Spotify')), { state: 'nativeChoice' })
  await drain()
  assert.equal(h.operator.outcomes().at(-1)?.outcome, 'not-sent')
  assert.equal(h.operator.status().warning, null)
  assert.equal(h.server.listening, true)
  assert.equal(await h.operator.stop(), true)
})

test('selection lost during Start waits for shutdown and durable warning before returning', async () => {
  const writing = Promise.withResolvers(), release = Promise.withResolvers()
  const h = await combinedFixture({ holdSave: () => { h.selection.authenticated = false } })
  const save = h.store.save
  h.store.save = async value => {
    if (value.unresolved?.reason === 'interrupted') {
      writing.resolve()
      await release.promise
    }
    await save(value)
  }
  let returned = false
  const opening = h.operator.start().finally(() => { returned = true })
  await writing.promise
  await drain()
  assert.equal(returned, false)
  release.resolve()
  assert.equal((await opening).ok, false)
  assert.equal((await h.store.load()).unresolved.reason, 'interrupted')
  assert.equal(h.server.listening, false)
  assert.equal(h.calls.filter(c => c === 'stop').length, 1)
})

test('frontend close failure prevents a clean Stop result', async () => {
  const h = await combinedFixture({ frontendOptions: { closeError: Error('synthetic') } })
  assert.equal(await h.operator.stop(), false)
  assert(h.calls.includes('stop'))
})

test('frontend lost during journal load refuses combined startup', async () => {
  const { frontend, server } = makeFrontend()
  const disk = {
    binding,
    async load() {
      assert(server.listening)
      server.listening = false
      server.emit('close')
      return null
    },
    async save() { assert.fail('no opening requested') }
  }
  await assert.rejects(combinedFixture({ disk, frontendOverride: frontend }), /Verified native selection required/)
})

for (const action of ['start', 'relaunch']) {
  test('frontend lost before ' + action + ' closes the Mac and retires any previous page', async () => {
    const h = await combinedFixture()
    const previous = action === 'relaunch' ? await viewer(h) : null
    if (previous) assert(previous.approve())
    h.server.listening = false
    h.server.emit('close')
    assert.equal((await h.operator[action]()).ok, false)
    assert.equal(h.calls.filter(c => c === 'stop').length, 1)
    if (previous) assert.equal(await h.page.submit(previous.packet('YouTube')), null)
    assert.deepEqual(h.reads, [])
    assert.deepEqual(h.launches, [])
    assert.equal(h.operator.status().warning, null)
    assert(await h.operator.stop())
  })
}
