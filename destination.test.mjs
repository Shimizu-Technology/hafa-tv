// Synthetic identifiers only. No household mappings, sockets or TV commands.
import { recovery } from './recovery.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ORDER, favorites, observe, currentKey, baselineKey, OTHER_ADDRESS, recoveryTiles } from './destination.mjs'

const fw = 'synthetic-fw-1'
const mapped = mappings => favorites(mappings, fw)
const web = { appId: 'synthetic-web', namespace: 4 }
const native = (n, extra = {}) => ({ firmware: fw, launch: { appId: 'launch-' + n, namespace: 2 },
  readback: [{ appId: 'read-' + n, namespace: 3 }], ...extra })
const full = () => mapped({ firmware: fw, runtime: [web], services: {
  Jellyfin: { manual: true }, YouTube: native('a'), 'Disney+': native('b'), Netflix: native('c'),
  Hulu: native('d'), Spotify: native('e'), Peacock: native('f'),
  'Paramount+': native('g'), Starz: native('h') } })
const reading = (appId, namespace = 3, extra = {}) =>
  JSON.stringify({ STATUS: { RESULT: 'SUCCESS' }, ITEM: { VALUE: { APP_ID: appId, NAME_SPACE: namespace, MESSAGE: null, ...extra } } })
test('fixed order and every tile disabled until mapped', () => {
  for (const input of [undefined, {}, { firmware: fw, runtime: [web], services: {} }]) {
    const r = mapped(input)
    assert.deepEqual(r.tiles.map(t => t.name), ORDER)
    assert(r.tiles.every(t => t.state === 'disabled' && !t.enabled && !t.launch))
  }
  assert.deepEqual(full().tiles.map(t => [t.name, t.state]),
    [['Jellyfin', 'manual'], ...ORDER.slice(1).map(n => [n, 'ready'])])
})

test('a TV with only the first five apps recorded opens them as before and greys out the new ones', () => {
  const r = mapped({ firmware: fw, runtime: [web], services: { Jellyfin: { manual: true }, YouTube: native('a'),
    'Disney+': native('b'), Netflix: native('c'), Hulu: native('d'), Peacock: native('f') } })
  const off = ['Spotify', 'Paramount+', 'Starz']
  for (const t of r.tiles) assert.equal(t.enabled, !off.includes(t.name), t.name)
  for (const name of off) {
    assert.equal(r.tiles.find(t => t.name === name).reason,
      name + ' is not set up on this TV yet. Choose another app or press Home for Vizio Home.')
  }
})

test('invalid, unknown, payload-bearing or stale-firmware mappings stay disabled', () => {
  const bad = [
    { ...native('a'), message: 'synthetic' }, { ...native('a'), url: 'https://trial.invalid' },
    native('a', { launch: { appId: 'x y', namespace: 2 } }), native('a', { readback: [] }),
    native('a', { launch: { appId: 'a', namespace: 2.5 } }), native('a', { firmware: 'synthetic-fw-0' }), 'YouTube'
  ]
  for (const YouTube of bad) {
    const t = mapped({ firmware: fw, runtime: [web], services: { YouTube } }).tiles[1]
    assert.equal(t.state, 'disabled')
  }
  assert(mapped({ firmware: fw, runtime: [web], services: { Other: native('z') } }).tiles.every(t => !t.enabled))
  for (const Jellyfin of [{ manual: true, ...native('j') }, native('j'), { manual: 'yes' }]) {
    assert.equal(mapped({ firmware: fw, runtime: [web], services: { Jellyfin } }).tiles[0].state, 'disabled')
  }
})

test('unavailable and ambiguous mappings explain themselves and refuse without a warning', () => {
  const r = mapped({ firmware: fw, runtime: [web], services: {
    Hulu: { unavailable: 'not offered on this set.' },
    Netflix: native('c'), Spotify: native('e', { readback: [{ appId: 'read-c', namespace: 3 }] }),
    Peacock: native('f', { readback: [web] }) } })
  const by = Object.fromEntries(r.tiles.map(t => [t.name, t]))
  assert.equal(by.Hulu.state, 'unavailable')
  assert.match(by.Hulu.reason, /not offered.*Choose another app/)
  for (const n of ['Netflix', 'Spotify', 'Peacock']) assert.equal(by[n].state, 'ambiguous')
  const twin = mapped({ firmware: fw, runtime: [web], services: { YouTube: native('a'), Hulu: native('d', { launch: { appId: 'launch-a', namespace: 2 } }) } })
  assert.deepEqual(twin.tiles.filter(t => t.state === 'ambiguous').map(t => t.name), ['YouTube', 'Hulu'])
})

test('observe follows the Hafa Remote current-app shape and drops content messages', () => {
  assert.deepEqual(observe(reading('read-a')), { state: 'app', appId: 'read-a', namespace: 3 })
  assert.equal(observe(reading('read-a', 3, { MESSAGE: '' })).state, 'app')
  assert.equal(observe(JSON.stringify({ STATUS: { RESULT: 'success' }, ITEM: { VALUE: {} } })).state, 'none')
  assert.equal(observe(JSON.stringify({ STATUS: { RESULT: 'SUCCESS' }, ITEM: {} })).state, 'none')
  const secret = observe(reading('read-a', 3, { MESSAGE: 'synthetic-private-stream' }))
  assert.deepEqual(secret, { state: 'unknown' })
  for (const text of ['', '{', 'null', JSON.stringify({ STATUS: { RESULT: 'BLOCKED' }, ITEM: { VALUE: {} } }),
    JSON.stringify({ STATUS: { RESULT: 'SUCCESS' } }), reading('a b'), reading('a', '3'), reading('a', -1), 'x'.repeat(1048577), {}]) {
    assert.equal(observe(text).state, 'unknown')
  }
})

test('reject runtime launch IDs, missing runtime evidence and cross-service aliases', () => {
  const services = { YouTube: native('a'), Hulu: native('d', { launch: native('a').readback[0] }),
    Netflix: native('c', { launch: web }) }
  for (const runtime of [[], [web]]) {
    assert(mapped({ firmware: fw, runtime, services }).tiles.every(t => !t.enabled))
  }
})

test('only a known transition verifies an enabled native favorite', async () => {
  const m = recovery({ store: { load: async () => null, save: async () => {} },
    now: () => 0, tiles: recoveryTiles(full()) })
  await m.load()
  const start = (await m.start()).attempt
  m.dispatch(start)
  m.ready(start)
  const choice = (await m.choose(start, 'YouTube')).attempt
  assert.equal(m.dispatch(choice, currentKey(reading(web.appId, web.namespace))).target, 'YouTube')
  assert.equal(m.observe(choice, currentKey('invalid')), null)
  assert.equal(m.observe(choice, currentKey(reading('read-a'))).outcome, 'verified')
})

test('a recorded slot at another address is never a baseline but still breaks a later readback', async () => {
  const other = reading(OTHER_ADDRESS.appId, OTHER_ADDRESS.namespace)
  assert.equal(baselineKey(other), null)
  assert.equal(baselineKey(reading(web.appId, web.namespace)), currentKey(reading(web.appId, web.namespace)))
  const chosen = async () => {
    const m = recovery({ store: { load: async () => null, save: async () => {} },
      now: () => 0, tiles: recoveryTiles(full()) })
    await m.load()
    const start = (await m.start()).attempt
    m.dispatch(start)
    m.ready(start)
    return { m, choice: (await m.choose(start, 'YouTube')).attempt }
  }
  // Two different mismatches would read alike; the first never becomes the baseline.
  const first = await chosen()
  assert.equal(first.m.dispatch(first.choice, baselineKey(other)), null)
  assert.equal(first.m.outcomes().at(-1).outcome, 'not-sent')
  // As an intervening reading it still ends the attempt unconfirmed.
  const { m, choice: second } = await chosen()
  assert.equal(m.dispatch(second, baselineKey(reading(web.appId, web.namespace))).target, 'YouTube')
  assert.equal(m.observe(second, currentKey(other)).outcome, 'unconfirmed')
  assert.equal(m.observe(second, currentKey(reading('read-a'))), null)
})

test('missing or changed observed firmware disables even internally consistent mappings', () => {
  const mappings = { firmware: fw, runtime: [web], services: { Jellyfin: { manual: true }, Netflix: native('c') } }
  assert.equal(favorites(mappings, fw).tiles.filter(t => t.enabled).length, 2)
  for (const observed of [undefined, null, '', 'synthetic-fw-2']) {
    assert(favorites(mappings, observed).tiles.every(t => !t.enabled && !t.launch))
  }
})

test('a stale service sharing a readback prevents credit for the current service', () => {
  const registry = mapped({ firmware: fw, runtime: [web], services: {
    Netflix: native('c'), Hulu: native('d', { firmware: 'old', readback: native('c').readback })
  } })
  assert.equal(registry.tiles[3].state, 'ambiguous')
  assert.equal(registry.tiles[4].state, 'disabled')
})
