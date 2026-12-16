import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { jellyfinSession } from './jellyfin-session.mjs'
import { recovery, IDLE, ABSOLUTE } from './recovery.mjs'

// Documentation-only fixtures. No server, credential, socket or sign-in.
const addresses = { local: '192.0.2.1', tv: '192.0.2.2', jellyfin: '192.0.2.3' }
const launcherOrigin = 'https://launcher.invalid:8754'
const review = { operatorApproved: true, trustedLan: true, storageReviewed: true,
  provenanceVerified: true, licenseCompatible: true, browserCompatible: true, tvLayoutVerified: true,
  approvedVersion: 'synthetic', observedVersion: 'synthetic' }
const page = 'http://192.0.2.1:8753/web/index.html'
const turn = () => new Promise(resolve => setImmediate(resolve))

function fixture(options = {}, hold = false) {
  const calls = []
  const server = new EventEmitter()
  server.listening = false
  server.listen = (port, local, ready) => {
    calls.push(['listen', port, local])
    server.bound = () => { server.listening = true; ready() }
    if (!hold) server.bound()
  }
  server.close = done => {
    calls.push('close')
    server.listening = false
    queueMicrotask(() => { server.emit('close'); done() })
  }
  server.closeAllConnections = () => calls.push('disconnect')
  const session = jellyfinSession({ ...addresses, launcherOrigin, review,
    createFrontend(config) { calls.push(config); return server },
    quickConnectEnabled({ jellyfin, signal }) {
      assert.equal(signal.aborted, false)
      calls.push(['preflight', jellyfin])
      return true
    }, ...options })
  return { session, server, calls }
}

test('all trust evidence and a matching client version are required before any access', async () => {
  for (const field of Object.keys(review)) {
    const { session, calls } = fixture({ review: { ...review, [field]: undefined } })
    assert.equal((await session.start()).reason, 'trust')
    assert.equal(session.destination(), null)
    assert.deepEqual(calls, [])
  }
  for (const change of [{ trustedLan: 'yes' }, { observedVersion: 'other' }, { approvedVersion: '', observedVersion: '' }]) {
    assert.equal((await fixture({ review: { ...review, ...change } }).session.start()).reason, 'trust')
  }
})

test('reject origin confusion, malformed input and a non-private server before the probe', async () => {
  let probes = 0
  for (const change of [{ launcherOrigin: page }, { launcherOrigin: 'https://192.0.2.1:8754' },
    { launcherOrigin: launcherOrigin + '/other' }, { launcherOrigin: 'http://launcher.invalid:8754' },
    { tv: addresses.local }, { local: 'other.invalid' }, { createFrontend: undefined }]) {
    // Real trial rejects RFC 5737 addresses before creating any server.
    const { session } = fixture({ ...change, quickConnectEnabled() { probes++ } })
    assert.equal((await session.start()).reason, 'config')
  }
  assert.equal(probes, 0)
})

test('disabled, malformed and failed preflights never listen or echo upstream errors', async () => {
  for (const value of [false, null, undefined, 'true', 1, Error('synthetic private value')]) {
    const { session, calls } = fixture({ quickConnectEnabled() {
      if (value instanceof Error) throw value
      return value
    } })
    const result = await session.start()
    assert.equal(result.reason, value === false ? 'disabled' : 'unavailable')
    assert.doesNotMatch(JSON.stringify([result, session.status()]), /synthetic private/)
    assert.equal(calls.length, 1)
    assert.equal(session.destination(), null)
    assert.equal((await session.start()).reason, 'duplicate')
    await session.stop()
  }
})

test('only the fixed page is available and only after preparation', async () => {
  const { session, calls } = fixture({ port: 1234, url: 'https://other.invalid' })
  assert.equal(session.destination(), null)
  const result = await session.start()
  assert.equal(result.ok, true)
  assert.match(result.notice, /Sign out.*interrupt playback.*do not sign out/)
  assert.equal(session.destination('other'), page)
  assert.equal((await session.start()).reason, 'duplicate')
  assert.deepEqual(calls, [{ ...addresses, port: 8753 }, ['preflight', addresses.jellyfin],
    ['listen', 8753, addresses.local]])
  await session.stop()
  assert.equal(session.destination(), null)
})

test('handoff, page loss and both launcher deadlines leave the player available', async () => {
  const { session, server } = fixture()
  await session.start()
  let now = 0
  const host = recovery({ now: () => now, store: { load: async () => null, save: async () => {} },
    tiles: { Jellyfin: { manual: true } } })
  await host.load()
  const start = (await host.start()).attempt
  host.dispatch(start)
  host.ready(start)
  const tile = (await host.choose(start, 'Jellyfin')).attempt
  host.dispatch(tile)
  host.pageLost(start)
  assert.equal(session.destination(), page)
  assert.equal(host.confirm(tile).outcome, 'verified')
  for (const limit of [IDLE, ABSOLUTE]) {
    const launch = (await host.relaunch()).attempt
    host.dispatch(launch)
    host.ready(launch)
    for (let elapsed = 0; elapsed < limit; elapsed += IDLE / 2) {
      if (limit === ABSOLUTE) host.input(launch)
      now += IDLE / 2
      host.tick()
    }
    assert.equal(host.status().session, null)
    assert.equal(server.listening, true)
    assert.equal(session.destination(), page)
  }
  await Promise.all([host.stop(), session.stop()])
  assert.equal(server.listening, false)
})

for (const action of ['stop', 'forget', 'exit']) {
  test(action + ' cancels an unresponsive probe and prevents late binding', async () => {
    let signal, finish
    const { session, calls } = fixture({ quickConnectEnabled(input) {
      signal = input.signal
      return new Promise(resolve => { finish = resolve })
    } })
    const pending = session.start()
    assert.equal((await session.start()).reason, 'duplicate')
    await session[action]()
    assert.equal(signal.aborted, true)
    assert.equal((await pending).reason, 'closed')
    finish(true)
    await turn()
    assert.equal(calls.length, 1)
    assert.equal(session.destination(), null)
  })
  test(action + ' closes an active or late-binding listener exactly once', async () => {
    for (const hold of [false, true]) {
      const { session, server, calls } = fixture({}, hold)
      const pending = session.start()
      await turn()
      const closing = session[action]()
      assert.equal(session.destination(), null)
      if (hold) server.bound()
      assert.equal((await pending).ok, !hold)
      await Promise.all([closing, session.stop(), session.forget(), session.exit()])
      assert.deepEqual(calls.slice(3), ['close', 'disconnect'])
      assert.equal(server.listening, false)
      assert.equal((await session.start()).reason, 'duplicate')
    }
  })
}

test('bind failure and runtime listener errors do not offer a launch or retry', async () => {
  for (const hold of [true, false]) {
    const { session, server, calls } = fixture({}, hold)
    const pending = session.start()
    await turn()
    server.emit('error', Error('synthetic'))
    await pending
    assert.equal(session.status().reason, 'listener')
    assert.equal(session.destination(), null)
    await session.stop()
    assert.equal(server.listening, false)
    assert.equal(calls.filter(c => c[0] === 'listen').length, 1)
  }
})

test('a stalled Quick Connect check cannot hold the host indefinitely', async () => {
  const { session, calls } = fixture({ quickConnectEnabled: () => new Promise(() => {}) })
  // Keep the loop alive while AbortSignal.timeout uses an unref'ed timer.
  let timeout
  try {
    const result = await Promise.race([
      session.start(),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('preflight stalled')), 7500) })
    ])
    assert.equal(result.reason, 'unavailable')
    assert.equal(session.destination(), null)
    assert.equal(calls.length, 1)
  } finally {
    clearTimeout(timeout)
    await session.stop()
  }
})

test('Quick Connect public response accepts only JSON booleans', async () => {
  const { parseFlag } = await import('./jellyfin-session.mjs')
  assert.equal(parseFlag(' true\n'), true)
  assert.equal(parseFlag('false'), false)
  for (const text of ['1','"true"','{}','null','<html>','true false']) assert.equal(parseFlag(text), null)
})
