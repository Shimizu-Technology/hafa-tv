import test from 'node:test'
import assert from 'node:assert/strict'
import { ORDER } from './destination.mjs'
import { vmGrid } from './served-grid.fixture.mjs'
import { combinedFixture, openGrid, navigateTo, until, drain, destination, local, mappings, reading } from './combined-grid.fixture.mjs'

test('combined grid opens Jellyfin via fixed handoff and local confirmation without native calls', async () => {
  const f = await combinedFixture()
  const { screen } = await openGrid(f)
  const begin = JSON.parse(screen.replies[0].data)
  assert.equal(begin.combinedTrial, true)
  assert.equal(begin.jellyfinDestination, destination)
  assert(!Object.hasOwn(begin, 'nativeTrial'))
  assert(begin.tiles.every(tile => tile.enabled))
  assert.equal(screen.focused, 'Jellyfin')
  assert.equal(screen.status, 'Press OK to open Jellyfin.')

  const received = screen.choiceReply()
  screen.press()
  const reply = await received
  assert.deepEqual(JSON.parse(reply.data), { state: 'jellyfinHandoff', destination })
  await until(() => screen.navigation.length === 1)
  assert.deepEqual(screen.navigation, [destination])
  assert.deepEqual(f.launches, [])
  assert.deepEqual(f.reads, [])

  const attempt = f.operator.status().attempt
  assert.equal(attempt?.target, 'Jellyfin')
  assert.equal(attempt?.sent, true)
  screen.hide()
  const verified = f.operator.confirmJellyfin(attempt.id)
  assert.equal(verified?.outcome, 'verified')
  assert.equal(f.operator.status().warning, null)
  assert.equal(f.operator.outcomes().at(-1).outcome, 'verified')

  f.advance(900000)
  assert.equal(f.server.listening, true)
  assert(await f.operator.stop())
  assert.equal(f.server.listening, false)
})

for (const [index, name] of ORDER.entries()) {
  if (!index) continue
  test('combined grid opens ' + name + ' from a different starting app via readback without navigation', async () => {
    const startApp = index === 1 ? 6 : index - 1
    const f = await combinedFixture({ baseline: reading(startApp) })
    f.mac.next = reading(startApp)
    const { screen, attempt } = await openGrid(f)
    navigateTo(screen, index)
    assert.equal(screen.status, 'Press OK to open ' + name + '.')

    screen.press()
    await until(() => screen.status.includes(name + ' choice received'))
    assert.deepEqual(screen.navigation, [])
    assert.deepEqual(f.launches.map(l => l.name), [name])
    assert.equal(f.reads.length, 2)
    assert.equal(f.operator.status().attempt?.sent, true)

    screen.hide()
    f.operator.disconnect(attempt)
    f.mac.next = reading(index)
    f.advance(250)
    await drain()
    assert.equal(f.operator.outcomes().at(-1).outcome, 'verified')
    assert.equal(f.operator.status().warning, null)
    assert.deepEqual(screen.navigation, [])
    assert.equal(f.server.listening, true)
    assert(await f.operator.stop())
    assert.equal(f.server.listening, false)
  })
}

for (const [baseline, message, expected] of [
  [reading(1), 'Already open', 'already-open'],
  [null, 'Nothing was sent', 'not-sent'],
  ['bad', 'Nothing was sent', 'not-sent']
]) {
  test('combined grid native ' + expected + ' reports outcome without dispatch or navigation', async () => {
    const f = await combinedFixture({ baseline })
    const { screen } = await openGrid(f)
    navigateTo(screen, 1)
    screen.press()
    await until(() => screen.status.includes(message))
    assert.deepEqual(f.launches, [])
    assert.deepEqual(screen.navigation, [])
    assert.equal(f.operator.outcomes().at(-1).outcome, expected)
    assert.equal(f.operator.status().warning, null)
    assert(await f.operator.stop())
  })
}

test('disabled tile explains itself, preserves focus, and Stop blocks old page before fresh Start', async () => {
  const config = structuredClone(mappings)
  delete config.services.Hulu
  const f = await combinedFixture({ config, baseline: reading(0) })
  f.mac.next = reading(5)
  const { screen } = await openGrid(f)

  navigateTo(screen, 4) // Hulu (disabled)
  screen.press()
  assert.equal(screen.focused, 'Hulu')
  assert.match(screen.status, /not set up/)
  assert.deepEqual(screen.packets.filter(p => ORDER.includes(p[0])), [])
  assert.deepEqual(f.launches, [])
  assert.deepEqual(screen.navigation, [])

  screen.press('ArrowRight')
  assert.equal(screen.focused, 'Spotify')
  assert.equal(screen.status, 'Press OK to open Spotify.')

  assert(await f.operator.stop())
  screen.press()
  await until(() => /Press Home/.test(screen.status))
  assert.deepEqual(f.launches, [])
  assert.deepEqual(screen.navigation, [])

  const fresh = await combinedFixture({ config, disk: f.store, baseline: reading(0) })
  fresh.mac.next = reading(5)
  const { screen: nextScreen } = await openGrid(fresh)
  assert.equal(nextScreen.focused, 'Jellyfin')
  const stale = screen.packets.find(packet => packet[0] === 'Spotify')
  assert(stale)
  assert.equal(await fresh.page.submit(stale), null)
  assert.deepEqual(fresh.launches, [])
  assert.deepEqual(fresh.reads, [])
  navigateTo(nextScreen, 5)
  nextScreen.press()
  await until(() => nextScreen.status.includes('Spotify choice received'))
  assert.deepEqual(fresh.launches.map(l => l.name), ['Spotify'])
  assert.deepEqual(nextScreen.navigation, [])
  fresh.advance(250)
  await drain()
  assert.equal(fresh.operator.outcomes().at(-1).outcome, 'verified')
  assert.equal(fresh.operator.status().warning, null)
  assert(await fresh.operator.stop())
})

test('rapid navigation and double OK submit only one Jellyfin or native choice', async () => {
  // Jellyfin double OK
  const jf = await combinedFixture()
  const { screen: jScreen } = await openGrid(jf)
  jScreen.press('ArrowRight')
  jScreen.press('ArrowDown')
  jScreen.press('ArrowUp')
  jScreen.press('ArrowLeft')
  assert.equal(jScreen.focused, 'Jellyfin')
  const received = jScreen.choiceReply()
  jScreen.press()
  jScreen.press()
  await received
  await until(() => jScreen.navigation.length === 1)
  assert.equal(jScreen.packets.filter(p => ORDER.includes(p[0])).length, 1)
  assert.deepEqual(jScreen.navigation, [destination])
  assert.deepEqual(jf.launches, [])
  assert(await jf.operator.stop())

  // Native double OK
  const nf = await combinedFixture({ baseline: reading(0) })
  nf.mac.next = reading(3)
  const { screen: nScreen } = await openGrid(nf)
  navigateTo(nScreen, 3) // Netflix
  nScreen.press()
  nScreen.press()
  await until(() => nScreen.status.includes('Netflix choice received'))
  assert.equal(nScreen.packets.filter(p => ORDER.includes(p[0])).length, 1)
  assert.deepEqual(nf.launches.map(l => l.name), ['Netflix'])
  assert.deepEqual(nScreen.navigation, [])
  assert(await nf.operator.stop())
})

for (const [label, replacement] of [
  ['nativeChoice for Jellyfin', { state: 'nativeChoice' }],
  ['alreadyOpen for Jellyfin', { state: 'alreadyOpen' }],
  ['preDispatchFailed for Jellyfin', { state: 'preDispatchFailed' }],
  ['simulated for Jellyfin', { state: 'simulated' }],
  ['missing destination for Jellyfin', { state: 'jellyfinHandoff' }],
  ['wrong destination for Jellyfin', { state: 'jellyfinHandoff', destination: 'http://192.0.2.9:8753/web/index.html' }],
  ['extra property on Jellyfin handoff', { state: 'jellyfinHandoff', destination, extra: true }]
]) {
  test('forged choice response (' + label + ') fails closed without navigation', async () => {
    const f = await combinedFixture()
    const { screen } = await openGrid(f, {
      transform: (kind, reply) => kind === 'Jellyfin' ? replacement : reply
    })
    screen.press()
    await until(() => /unconfirmed/.test(screen.status))
    assert.deepEqual(screen.navigation, [])
    assert(await f.operator.stop())
  })
}

for (const [label, replacement] of [
  ['jellyfinHandoff for native choice', { state: 'jellyfinHandoff', destination }],
  ['simulated for native choice', { state: 'simulated' }],
  ['extra property on nativeChoice', { state: 'nativeChoice', destination }],
  ['extra property on alreadyOpen', { state: 'alreadyOpen', extra: true }],
  ['unknown state for native choice', { state: 'active' }]
]) {
  test('forged choice response (' + label + ') fails closed without navigation', async () => {
    const f = await combinedFixture({ baseline: reading(0) })
    f.mac.next = reading(1)
    const { screen } = await openGrid(f, {
      transform: (kind, reply) => kind === 'YouTube' ? replacement : reply
    })
    navigateTo(screen, 1)
    screen.press()
    await until(() => /unconfirmed/.test(screen.status))
    assert.deepEqual(screen.navigation, [])
    assert(await f.operator.stop())
  })
}

for (const [label, options] of [
  ['combinedTrial without data-jellyfin-local', {
    mutateHtml: html => html.replace(`data-jellyfin-local="${local}"`, '')
  }],
  ['combinedTrial on the ordinary Jellyfin-only page', {
    mutateHtml: html => html.replace('data-combined-trial="true"', '')
  }],
  ['combinedTrial with non-IPv4 data-jellyfin-local', {
    mutateHtml: html => html.replace(`data-jellyfin-local="${local}"`, 'data-jellyfin-local="evil.invalid"')
  }],
  ['combinedTrial with port in data-jellyfin-local', {
    mutateHtml: html => html.replace(`data-jellyfin-local="${local}"`, `data-jellyfin-local="${local}:8753"`)
  }],
  ['combinedTrial with out-of-range octet in data-jellyfin-local', {
    mutateHtml: html => html.replace(`data-jellyfin-local="${local}"`, 'data-jellyfin-local="256.0.2.1"')
  }],
  ['combinedTrial with leading-zero octet in data-jellyfin-local', {
    mutateHtml: html => html.replace(`data-jellyfin-local="${local}"`, 'data-jellyfin-local="01.0.2.1"')
  }],
  ['combinedTrial mixed with nativeTrial:true', {
    transform: (kind, reply) => kind === 'begin' ? { ...reply, nativeTrial: true } : reply
  }],
  ['combinedTrial mixed with nativeTrial:false', {
    transform: (kind, reply) => kind === 'begin' ? { ...reply, nativeTrial: false } : reply
  }],
  ['combinedTrial with Jellyfin disabled', {
    transform: (kind, reply) => kind === 'begin'
      ? { ...reply, tiles: reply.tiles.map((t, i) => i === 0 ? { ...t, enabled: false } : t) }
      : reply
  }],
  ['combinedTrial with missing jellyfinDestination', {
    transform: (kind, reply) => {
      if (kind !== 'begin') return reply
      const copy = { ...reply }
      delete copy.jellyfinDestination
      return copy
    }
  }],
  ['combinedTrial with wrong jellyfinDestination', {
    transform: (kind, reply) => kind === 'begin'
      ? { ...reply, jellyfinDestination: 'http://192.0.2.9:8753/web/index.html' }
      : reply
  }],
  ['combinedTrial:false with enabled native tiles', {
    transform: (kind, reply) => kind === 'begin' ? { ...reply, combinedTrial: false } : reply
  }],
  ['combinedTrial string with enabled native tiles', {
    transform: (kind, reply) => kind === 'begin' ? { ...reply, combinedTrial: 'true' } : reply
  }],
  ['Stage B Jellyfin-only page (no combinedTrial) with enabled native tiles', {
    transform: (kind, reply) => {
      if (kind !== 'begin') return reply
      const copy = { ...reply }
      delete copy.combinedTrial
      return copy
    }
  }],
  ['combinedTrial without AbortController', { cancellation: null }]
]) {
  test('mixed or invalid enrollment (' + label + ') fails closed before signing', async () => {
    const f = await combinedFixture({
      mutateHtml: options.mutateHtml
    })
    assert((await f.operator.start()).ok)
    const screen = await vmGrid(f, options.transform, options.cancellation)
    await until(() => /unconfirmed/.test(screen.status))
    screen.press()
    assert.deepEqual(screen.packets, [])
    assert.deepEqual(screen.navigation, [])
    assert(await f.operator.stop())
  })
}

test('standalone nativeTrial without frontend stays isolated and rejects combinedTrial or jellyfinDestination', async () => {
  const f = await combinedFixture({ withFrontend: false, baseline: reading(0) })
  f.mac.next = reading(1)
  const { screen } = await openGrid(f)
  const begin = JSON.parse(screen.replies[0].data)
  assert.equal(begin.nativeTrial, true)
  assert(!Object.hasOwn(begin, 'combinedTrial'))
  assert(!Object.hasOwn(begin, 'jellyfinDestination'))
  assert.equal(begin.tiles[0].enabled, false)
  assert.equal(screen.footer, 'Favorites · Choose an app')
  navigateTo(screen, 1)
  assert.equal(screen.status, 'Press OK to open YouTube.')
  screen.press()
  await until(() => screen.status.includes('YouTube choice received'))
  assert.deepEqual(f.launches.map(l => l.name), ['YouTube'])
  assert.deepEqual(screen.navigation, [])
  assert(await f.operator.stop())

  for (const inject of [
    reply => ({ ...reply, combinedTrial: true }),
    reply => ({ ...reply, jellyfinDestination: destination })
  ]) {
    const forged = await combinedFixture({ withFrontend: false })
    assert((await forged.operator.start()).ok)
    const rejected = await vmGrid(forged, (kind, reply) => kind === 'begin' ? inject(reply) : reply)
    await until(() => /unconfirmed/.test(rejected.status))
    assert.deepEqual(rejected.packets, [])
    assert.deepEqual(rejected.navigation, [])
    assert(await forged.operator.stop())
  }
})

test('blocked frontend offers only simulated native services and no navigation', async () => {
  const f = await combinedFixture({ enabled: () => false })
  const { screen } = await openGrid(f)
  const offer = JSON.parse(screen.replies[0].data)
  assert.equal(offer.nativeTrial, true)
  assert.equal(offer.tiles[0].enabled, false)
  assert(!Object.hasOwn(offer, 'jellyfinDestination'))
  screen.press()
  assert.deepEqual(f.reads, [])
  assert.deepEqual(screen.navigation, [])
  assert(await f.operator.stop())
})

for (const attr of ['', 'data-native-trial="false"', 'data-native-trial=""', 'data-combined-trial="true"', 'data-combined-trial="false"']) {
  test('reject native enrollment on plain or malformed page ' + attr, async () => {
    const f = await combinedFixture({
      withFrontend: false,
      mutateHtml: html => html.replace('data-native-trial="true"', attr)
    })
    assert((await f.operator.start()).ok)
    const screen = await vmGrid(f)
    await until(() => screen.status.includes('unconfirmed'))
    assert.equal(screen.replies.length, attr ? 0 : 1)
    assert.deepEqual(screen.packets, [])
    assert.deepEqual(f.launches, [])
    assert(await f.operator.stop())
  })
}
