// The people of the house on the family's page, in a real browser with the real servers: written down once, in with one
// tap, a phone that's only the remote, and nobody's name anywhere but at home. Skipped where there's no Chrome. Nobody of
// any house is called that here. PICTURES=<folder> keeps a picture of every state.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { until } from '../games/live/tv-server.mjs'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const pause = ms => new Promise(done => setTimeout(done, ms))
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const tap = control => `(() => { const node = document.querySelector('[data-control="${control}"]'); if (!node || node.disabled || !node.offsetParent) return false; node.click(); return true })()`
const isOn = person => `(document.querySelector('[data-control="person:${person}"]')?.getAttribute('aria-pressed') === 'true')`
// What a tap sends waits here until the test lets it go.
const HOLD = `window.real = window.fetch; window.held = []; window.fetch = (...all) => String(all[0]).includes('/games/people/')
  ? new Promise((done, no) => held.push(() => real(...all).then(done, no))) : real(...all)`
const LET_GO = 'window.fetch = real; held.splice(0).forEach(go => go())'
const look = `(() => {
  const wrong = []
  const root = document.querySelector('dialog[open]') ?? document.querySelector('.games-people')
  if (document.documentElement.scrollWidth > innerWidth) wrong.push('the page is wider than the screen')
  for (const item of root.querySelectorAll('h2, p, li, strong, button, input')) {
    if (!item.offsetParent) continue
    const { left, right, height } = item.getBoundingClientRect()
    const rolls = item.closest('.games-people-chips') && getComputedStyle(item.closest('.games-people-chips')).overflowX === 'auto'
    if (!rolls && (left < -.5 || right > innerWidth + .5)) wrong.push(item.textContent + ' sticks out')
    if (item.matches('button, input') && height < 43.5) wrong.push(item.textContent + ' is too small')
  }
  return wrong
})()`

test('written down once, one tap is in, and the phone that started it is nobody’s', { timeout: 90_000 }, async t => {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return t.skip('no Chrome')
  const someone = person('Someone')
  const tv = await browser.page({ width: 1280, height: 720, url: 'about:blank' })
  const stateDir = mkdtempSync(join(tmpdir(), 'hafa-people-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const house = await startHouse({
    people: [someone], showTv: url => tv.send('Page.navigate', { url: url ?? 'about:blank' }), gamesConfig: { stateDir }, gamesOptions: { sharedPeer: '192.0.2.1' }
  })
  t.after(() => house.close())
  const phone = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
  const [name, value] = someone.cookie.split('=')
  await phone.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
  await phone.send('Page.navigate', { url: house.control.origin + '/games' })
  async function fits(name) {
    for (const [width, height] of [[320, 568], [844, 390], [390, 844]]) {
      await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
      await phone.until(`innerWidth === ${width}`)
      await phone.run(`(document.querySelector('dialog[open] h2') ?? document.querySelector('.games-people')).scrollIntoView({ block: 'start' })`)
      await phone.until(`document.getAnimations().every(one => one.playState !== 'running')`)
      if (process.env.PICTURES) await phone.shot(join(process.env.PICTURES, `family-${name}-${width}x${height}.png`))
      assert.deepEqual(await phone.run(look), [], `${name} at ${width} x ${height}`)
    }
  }
  const list = () => house.games.hub.people.state().people

  // Nobody yet: one thing to do.
  await phone.until(`document.querySelector('.games-people')?.offsetParent && ${says('Write down who lives here, once.')}`)
  await fits('nobody-yet')
  for (const [who, kid] of [['Kai'], ['Lani'], ['Tano', true]]) {
    await phone.until(tap('people-add'))
    await phone.until(`document.querySelector('dialog[open] [data-control="person-name"]')`)
    if (kid) await fits('who-is-it')
    await phone.run(`document.querySelector('[data-control="person-name"]').value = '${who}'`)
    if (kid) await phone.run(`[...document.querySelectorAll('dialog[open] .games-value')].at(-1).click()`)
    await phone.run(tap('person-save'))
    await until(() => list().some(one => one.name === who), who)
    await phone.until(`!document.querySelector('dialog[open]')`)
  }
  assert.deepEqual(list().map(({ name, little, in: isIn }) => [name, little, isIn]), [['Kai', false, true], ['Lani', false, true], ['Tano', true, true]], 'whoever was just written down is here')

  // One tap is out, and one is in.
  await phone.until(`${isOn('h2')} && ${tap('person:h2')}`)
  await until(() => !list()[2].in, 'out')
  await phone.until(`!${isOn('h2')}`)
  await phone.until(tap('people-guest'))
  await phone.until(isOn('g0'))
  await fits('two-and-a-guest')
  await phone.until(tap('person:g0'))
  await phone.until(`!document.querySelector('[data-control="person:g0"]')`)

  // Two taps on the way at once, and then somebody else changes it: the page says what's true.
  await phone.run(HOLD)
  await phone.until(`${isOn('h1')} && ${tap('person:h1')}`)
  await phone.until(tap('people-guest'))
  await phone.until('held.length === 2')
  await phone.run(LET_GO)
  await until(() => !list()[1].in && house.games.hub.people.state().guests.length === 1, 'both')
  await phone.until(`!${isOn('h1')} && ${isOn('g0')}`)
  house.games.hub.people.come('h1')
  house.games.hub.people.go('g0')
  await phone.until(`${isOn('h1')} && !document.querySelector('[data-control="person:g0"]')`)

  // Out and In of the same one go one after the other, and the last tap is what counts.
  await phone.until(`${isOn('h1')}`)
  await phone.run(HOLD)
  await phone.until(tap('person:h1'))
  await phone.until(`held.length === 1 && !${isOn('h1')}`)
  await phone.until(tap('person:h1'))
  await pause(200)
  assert.equal(await phone.run('held.length'), 1, 'the second waits for the first')
  // Looked at as what it sends: being out is over before anybody could ask for it.
  await phone.run(`window.sent = []; window.fetch = (path, options) => { if (String(path).includes('/games/people/')) sent.push(String(path).split('/').at(-1)); return real(path, options) }; held.splice(0).forEach(go => go())`)
  await phone.until('sent.length === 1')
  assert.equal(await phone.run('window.fetch = real; sent[0]'), 'in')
  await until(() => list()[1].in, 'and in again')
  await phone.until(isOn('h1'))

  // What was asked for while a tap was on its way, and comes after its answer, is older than that and says nothing.
  await phone.run(`${HOLD}; window.old = null; window.tapped = false; const writes = fetch; window.fetch = (path, options) => tapped && !old && String(path).endsWith('/people')
    ? real(path, options).then(reply => new Promise(done => { old = () => done(reply) })) : writes(path, options)`)
  await phone.until(`${tap('person:h1')} && (tapped = true)`)
  await phone.until('held.length === 1 && old !== null')
  await phone.run(LET_GO)
  await until(() => !list()[1].in, 'out')
  await phone.until(`!${isOn('h1')}`)
  await pause(200)
  await phone.run(`window.wasOn = false; new MutationObserver(() => { wasOn ||= ${isOn('h1')} }).observe(document.querySelector('.games-people'), { subtree: true, attributes: true }); old()`)
  await pause(300)
  assert.equal(await phone.run('wasOn'), false, 'never shown as in again')
  await phone.until(tap('person:h1'))
  await until(() => list()[1].in, 'in')
  await phone.until(isOn('h1'))

  // Two people go out, and the second one's word is there first. Whichever answer comes first after that, both are out, and the
  // next tap on the first brings them in. Nothing else is asked meanwhile that could put it right.
  for (const first of [0, 1]) {
    await phone.until(`${isOn('h0')} && ${isOn('h1')}`)
    await phone.run(`window.real = window.fetch; window.held = []; window.answers = []; window.sent = []; window.fetch = (path, options) => {
      if (!String(path).includes('/games/people')) return real(path, options)
      if (String(path).endsWith('/people')) return Promise.reject(new Error('not now'))
      sent.push(String(path).split('/').at(-1))
      return new Promise((done, no) => held.push(() => real(path, options).then(reply => answers.push(() => done(reply)), no)))
    }`)
    await phone.until(tap('person:h0'))
    await phone.until(tap('person:h1'))
    await phone.until('held.length === 2')
    await phone.run('held[1]()')
    await until(() => !list()[1].in, 'the second')
    await phone.until('answers.length === 1')
    await phone.run('held[0]()')
    await until(() => !list()[0].in, 'and then the first')
    await phone.until('answers.length === 2')
    for (const n of [first, 1 - first]) {
      await phone.run(`answers[${n}]()`)
      await pause(150)
      assert.deepEqual([await phone.run(isOn('h0')), await phone.run(isOn('h1'))], [false, false], `answer ${n}, and ${first} came first`)
    }
    await phone.until(tap('person:h0'))
    await phone.until('held.length === 3')
    assert.equal(await phone.run('sent[2]'), 'in', 'a tap on somebody who’s out')
    await phone.run('window.fetch = real; held[2]()')
    await phone.until('answers.length === 3')
    await phone.run('answers[2]()')
    await until(() => list()[0].in, 'in again')
    house.games.hub.people.come('h1')
  }

  // The list can be changed, and somebody taken off it. That takes two taps.
  await phone.until(tap('people-list'))
  const medals = on => `document.querySelector('[data-control="people-medals"]')?.getAttribute('aria-checked') === '${on}'`
  await phone.until(medals(true))
  await fits('the-list')
  await phone.run(tap('people-medals'))
  await until(() => house.games.hub.people.state().medals === false, 'no medals')
  await phone.until(medals(false))
  await phone.until(tap('change:h1'))
  await phone.until(`document.querySelector('[data-control="person-name"]')?.value === 'Lani'`)
  await phone.run(`document.querySelector('[data-control="person-name"]').value = 'Kai'`)
  await phone.run(tap('person-save'))
  await phone.until(says('Somebody has that name already.'))
  await phone.run(`document.querySelector('[data-control="person-name"]').value = 'Isa'`)
  await phone.run(tap('person-save'))
  await phone.until(`!document.querySelector('dialog[open]') && ${says('Isa')}`)
  await phone.until(tap('people-list'))
  await phone.until(tap('change:h2'))
  await fits('change-somebody')
  await phone.until(tap('person-remove'))
  await phone.until(says('Tap again to do it'))
  assert.equal(list().length, 3)
  // The answer comes when another sheet is open, and that one stays.
  await phone.run(HOLD)
  await phone.until(tap('person-remove'))
  await phone.until('held.length === 1')
  await phone.run(`document.querySelector('dialog[open] .sheet-close').click()`)
  await phone.until(`!document.querySelector('dialog[open]')`)
  await phone.until(tap('people-add'))
  await phone.until(`document.querySelector('dialog[open] [data-control="person-name"]')`)
  await phone.run(LET_GO)
  await until(() => list().length === 2, 'off the list')
  await phone.until(`!document.querySelector('[data-control="person:h2"]')`)
  assert.ok(await phone.run(`Boolean(document.querySelector('dialog[open] [data-control="person-name"]'))`))
  await phone.run(`document.querySelector('dialog[open] .sheet-close').click()`)

  // The games open, with the same two in it. This phone plays nothing.
  void house.tv.openGames()
  await until(() => house.games.hub.getRoom(), 'the room on the TV')
  const state = () => house.games.hub.getRoom().getState()
  assert.deepEqual(state().noPhone.map(one => one.name), ['Kai', 'Isa'])
  await phone.until(`document.querySelector('.games-people').offsetParent && ${isOn('h1')} && ${tap('person:h1')}`)
  await until(() => state().noPhone.length === 1, 'out in the room as well')
  // Who plays stands once on the page: now with what it says about the TV, and not in a list of players below it as well.
  await phone.until(`document.querySelector('.games-room .games-people') && !document.querySelector('.games-setup .games-people') && !document.querySelector('.games-players')?.offsetParent && ${says('The TV is ready')}`)
  await fits('the-tv-is-ready')
  // A guest with a phone who has the same name isn't the one the chip is for, so they have their line, where they can be removed.
  const { code } = state()
  assert.ok(house.games.hub.dispatch({ type: 'join', code, tokenHash: 'guest', person: 'guest' }).ok)
  assert.ok(house.games.hub.dispatch({ type: 'set-name', tokenHash: 'guest', name: 'Kai' }).ok)
  const { id } = state().players[0]
  await phone.until(`[...document.querySelectorAll('.games-players li')].filter(row => row.offsetParent).map(row => row.dataset.playerId).join() === '${id}'`)
  assert.ok(await phone.run(`Boolean(document.querySelector('[data-control="games-remove:${id}"]')?.offsetParent)`))
  assert.ok(house.games.hub.dispatch({ type: 'leave', tokenHash: 'guest' }).ok)
  await phone.until(`!document.querySelector('.games-players')?.offsetParent`)
  const { pass } = house.games.hub.givePass(state().id, 'h'.repeat(64), house.control.origin + '/', true)
  await phone.send('Page.navigate', { url: `${house.games.origin}/#pass=${pass}` })
  await phone.until(says('The remote'))
  assert.deepEqual([state().players.length, state().remotes.length, state().noPhone.length], [0, 1, 1])
})
