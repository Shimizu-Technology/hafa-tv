// From "I want to play" on a phone to the game on the TV: the real control page, play page and TV page in a real
// browser, between the real control server and the real game server. Only the TV service is made up (house.fixture.mjs).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openBrowser } from '../games/test-browser.mjs'
import { startHouse } from './house.fixture.mjs'
import { person } from './photo-library.fixture.mjs'

const PLAY = '[data-control="games-start"]'
const CANOE = '[data-control="games-choose:canoe"]'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const inRoom = `document.querySelector('#app')?.dataset.screen === 'lobby'`

async function open(t, people, tvTimes) {
  const browser = await openBrowser(t, { args: ['--ignore-certificate-errors'] })
  if (!browser) return null
  let tvPage
  const house = await startHouse({
    people, tvTimes: { homeMs: 200, sendMs: 50, ...tvTimes },
    gamesOptions: { peerLimit: 60 }, // Every phone here has the same address.
    async showTv(url) {
      tvPage ??= await browser.page({ width: 1280, height: 720, url: 'about:blank' })
      await tvPage.send('Page.navigate', { url: url ?? 'about:blank' })
    }
  })
  t.after(() => house.close())
  const seat = () => house.games.hub.getRoom()?.getState()

  async function phone(url, who) {
    const page = await browser.page({ width: 390, height: 844, mobile: true, url: 'about:blank' })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    if (who) {
      const [name, value] = who.cookie.split('=')
      await page.send('Network.setCookie', { name, value, url: house.control.origin, secure: true, httpOnly: true, sameSite: 'Strict' })
    }
    await page.send('Page.navigate', { url })
    const hide = on => page.run(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${on} });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${on ? 'hidden' : 'visible'}' });
      document.dispatchEvent(new Event('visibilitychange'))`)
    // A finger, on wherever it is on the screen.
    async function tap(find) {
      const expression = find.startsWith('[') || find.startsWith('#') ? `document.querySelector(${JSON.stringify(find)})`
        : `[...document.querySelectorAll('button, a')].find(item => item.offsetParent && item.innerText.trim().startsWith(${JSON.stringify(find)}))`
      await page.until(`Boolean(${expression}?.offsetParent)`, find)
      const spot = `(() => { const item = ${expression}, { x, y, width, height } = item.getBoundingClientRect()
        const at = { x: x + width / 2, y: y + height / 2 }
        return item.contains(document.elementFromPoint(at.x, at.y)) ? at : null })()`
      let at = await page.run(spot)
      if (!at) {
        await page.run(`${expression}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
        await pause(300)
        at = await page.run(spot)
      }
      assert.ok(at, find + ' is covered')
      const { x, y } = at
      await pause(300) // Nobody is faster than this on a page that has just come up.
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    return { ...page, tap, hide }
  }
  const family = who => phone(house.control.origin + '/games', who)
  const isAt = address => `location.href.startsWith(${JSON.stringify(address)})`
  return { house, phone, family, seat, isAt, tv: () => tvPage, guestAt: hash => phone(house.gamesUrl + '#' + hash) }
}

test('a family phone taps a game and Play, is in it on the TV, looks at Hafa TV and is back in the same seat', { timeout: 180_000 }, async t => {
  const someone = person('Someone')
  const f = await open(t, [someone])
  if (!f) return t.skip('no Chrome')
  const { house, seat, isAt } = f
  const phone = await f.family(someone)
  await phone.until(`document.querySelector('${PLAY}')?.innerText === 'Play'`)
  await pause(1_500) // It has heard from the TV.
  assert.equal(seat(), undefined)

  // One right after the other, as fast as fingers go. Both count.
  await phone.tap(CANOE)
  await phone.tap(PLAY)
  await phone.until(`${says('Opening on the TV…')} || ${isAt(house.gamesUrl)}`)
  await phone.until(isAt(house.gamesUrl))
  await phone.until(inRoom)
  assert.equal(await phone.run('location.hash + location.search'), '', 'the pass is out of the address')
  assert.equal(await phone.run(says('four letters')), false)
  assert.deepEqual(house.tv.asks, ['game'])
  assert.equal(seat().settings.chosen, 'canoe')
  const [player] = seat().players
  assert.equal(seat().hostId, player.id)

  await phone.tap('Play Canoe Race')
  await phone.until(`document.querySelector('#app').dataset.screen === 'panel'`) // Straight to its own first screen.
  assert.equal(seat().game.kind, 'canoe')
  assert.deepEqual([seat().hostId, seat().players.map(({ id, connected }) => [id, connected])], [player.id, [[player.id, true]]])

  // Back with the browser's own button, for longer than it takes to be away.
  await phone.run('history.back()')
  await phone.until(`document.querySelector('${PLAY}')?.innerText === 'Back to the game'`)
  await pause(11_000)
  await phone.until(says('Chooses · This phone'))
  assert.equal(await phone.run(says('Everyone is away')), false)
  assert.equal(await phone.run(`document.querySelector('${CANOE}').classList.contains('games-grey')`), false)
  await phone.tap(PLAY)
  await phone.until(isAt(house.gamesUrl))
  await phone.until(`document.querySelector('#app')?.dataset.screen !== 'loading'`)
  assert.deepEqual(seat().players.map(({ id, avatar }) => [id, avatar]), [[player.id, player.avatar]])

  // The games end: the phone goes back to where the next one is opened, and Back doesn't lead to a dead page.
  house.games.hub.dispatch({ type: 'remote-key', key: 'end-game' })
  await phone.until(isAt(house.control.origin + '/games'))
  await phone.until(`document.querySelector('${PLAY}')?.innerText === 'Play'`)

  // The second game needs one tap, and it's the same animal.
  await phone.until(says('Canoe Race'))
  await phone.tap(PLAY)
  await phone.until(isAt(house.gamesUrl))
  await phone.until(inRoom)
  assert.equal(seat().players[0].avatar, player.avatar)
})

test('two family phones at once, a guest by the code on a phone, a pass used twice, and a phone locked for 40 seconds', { timeout: 240_000 }, async t => {
  const people = [person('Someone'), person('Somebody'), { ...person('Kid'), role: 'member' }]
  const f = await open(t, people)
  if (!f) return t.skip('no Chrome')
  const { house, seat, isAt } = f
  const [one, two] = await Promise.all(people.slice(0, 2).map(f.family))
  for (const phone of [one, two]) await phone.until(`document.querySelector('${PLAY}')?.innerText === 'Play'`)
  await pause(1_500)
  await Promise.all([one, two].map(phone => phone.tap(PLAY)))
  for (const phone of [one, two]) {
    await phone.until(isAt(house.gamesUrl))
    await phone.until(inRoom)
  }
  assert.equal(seat().players.length, 2)
  // This screen is Games already, so the way back isn't called that.
  assert.equal(await one.run(`document.querySelector('#home-link').textContent.trim()`), '‹ Back')
  const { id: room, hostId: first } = seat()

  // A guest scans the code that a family phone shows, and starts at the animals with a seat already.
  const { pass } = house.games.hub.givePass(room, null, house.control.origin + '/', false)
  const guest = await f.guestAt('pass=' + pass)
  await guest.until(inRoom)
  await guest.until(says('Pick your animal'))
  assert.equal(await guest.run(`document.querySelector('#home-link').hidden`), true, 'the way to Hafa TV is only for who came from there')
  const late = await f.guestAt('pass=' + pass)
  await late.until(says('That code is too old. Scan the new one on the phone or the TV.'))
  assert.equal(seat().players.length, 3)

  // One that got cut off isn't the four letters P, A, S, S, and it's out of the address too.
  const cut = await f.guestAt('pass=short')
  await cut.until(says('That code didn’t work. Scan it again, or type the four letters from the TV.'))
  assert.deepEqual(await cut.run(`[location.hash, document.querySelector('.code-input').value]`), ['', ''])
  await cut.run(`location.hash = 'pass=' + 'x'.repeat(80)`)
  await cut.until(`location.hash === ''`)
  await cut.until(says('That code didn’t work.'))

  // Somebody who may not run games finds the room, and doesn't choose.
  const kid = await f.family(people[2])
  await kid.tap('[data-control="games-join"]')
  await kid.until(isAt(house.gamesUrl))
  await kid.until(inRoom)
  assert.equal(seat().players.length, 4)
  assert.equal(seat().hostId, first)

  const host = await one.run(says('Play Picture Match-Up')) ? one : two
  await host.hide(true)
  await pause(40_000)
  const other = seat().hostId
  assert.notEqual(other, first)
  await host.hide(false)
  // What the page shows is from before it was locked, so ask the room itself.
  for (const end = Date.now() + 20_000; seat().hostId !== first && Date.now() < end;) await pause(50)
  assert.equal(seat().hostId, first)
  await host.until(says('Play Picture Match-Up'))
  assert.equal(seat().players.length, 4)
})

test('a room that closes on the way in, and the play page without one, say that no game is open and how to open one', { timeout: 120_000 }, async t => {
  const f = await open(t, [person('Someone')])
  if (!f) return t.skip('no Chrome')
  const { house, seat } = f
  const early = await f.guestAt('')
  await early.until(says('No game is open on the TV right now.'))
  assert.equal(await early.run(says('taps Games in Hafa TV, then Play')), true)
  assert.equal(await early.run(says('Join the next game')), false)

  assert.equal(await house.tv.openGames(), 'opened')
  while (!seat()) await pause(50)
  const { pass } = house.games.hub.givePass(seat().id, null, house.control.origin + '/', false)
  house.games.hub.dispatch({ type: 'remote-key', key: 'end-game' })
  const late = await f.guestAt('pass=' + pass)
  await late.until(says('No game is open on the TV right now.'))
})

test('a game page left behind on the TV, which it still reports for a while after Return, is not taken for the new game', { timeout: 120_000 }, async t => {
  const someone = person('Someone')
  const f = await open(t, [someone], { homeMs: 4_000 })
  if (!f) return t.skip('no Chrome')
  const { house, seat, isAt } = f
  house.tv.show('game')
  const phone = await f.family(someone)
  await phone.until(`document.querySelector('${PLAY}')?.innerText === 'Play'`)
  await pause(1_500)
  await phone.tap(PLAY)
  await phone.until(isAt(house.gamesUrl))
  await phone.until(inRoom)
  assert.deepEqual(house.tv.asks, ['return', 'game'])
  assert.equal(seat().players.length, 1)
})

test('with letters twice as large on a small phone Play is whole and the bar does not cover the games', { timeout: 120_000 }, async t => {
  const someone = person('Someone')
  const f = await open(t, [someone])
  if (!f) return t.skip('no Chrome')
  const { house, seat } = f
  assert.equal(await house.tv.openGames(), 'opened')
  while (!seat()) await pause(50)
  const { pass } = house.games.hub.givePass(seat().id, null, house.control.origin + '/', false)
  await (await f.guestAt('pass=' + pass)).until(inRoom)

  const phone = await f.family(someone)
  const look = `(() => { const box = item => { const { x, y, width, height } = item.getBoundingClientRect(); return { x, y, width, height } }
    const play = document.querySelector('${PLAY}'), others = document.querySelector('[data-control="games-start-others"]'), bar = document.querySelector('.games-bar')
    return { play: box(play), whole: play.scrollWidth <= play.clientWidth, others: box(others), bar: box(bar), fixed: getComputedStyle(bar).position === 'fixed',
      settings: (() => { // How high the place is where a finger finds it. The words themselves are lower.
        const button = document.querySelector('[data-control="games-settings"]')
        button.scrollIntoView({ block: 'nearest' })
        const { x: left, width, y: top, height } = box(button)
        const hits = y => button.contains(document.elementFromPoint(left + width / 2, y))
        let up = top + height / 2, down = up
        while (hits(up - 1)) up--
        while (hits(down + 1)) down++
        return down - up
      })(),
      wide: document.documentElement.scrollWidth > document.documentElement.clientWidth } })()`
  const size = async (width, height, text) => {
    await phone.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await phone.run(`document.documentElement.style.fontSize = '${text}%'`)
    await pause(300)
    return phone.run(look)
  }
  await phone.until(`document.querySelector('[data-control="games-start-others"]')?.offsetHeight > 0`)
  for (const [width, height] of [[320, 568], [390, 844]]) {
    const large = await size(width, height, 200)
    assert.ok(large.whole && large.play.width > width * .75, JSON.stringify(large))
    assert.ok(large.others.y >= large.play.y + large.play.height, 'Play comes first')
    assert.ok(!large.wide)
    assert.ok(large.settings >= 43, `${width}x${height}: ${large.settings}`)
    assert.ok(!large.fixed || large.bar.height <= height * .36, JSON.stringify(large))
  }
  assert.equal((await size(320, 568, 200)).fixed, false)
  // Every line of the hint counts, and a third of the page is the most the bar may lie over.
  for (const lines of [0, 1, 3, 5]) {
    await size(390, 1100, 200) // High enough for a short hint, with both buttons.
    // The page may write its own hint at any moment. Then this look says nothing, so it looks again.
    let found = null
    for (let tries = 0; !found && tries < 10; tries++) found = await phone.run(`(async () => {
      const hint = document.querySelector('.games-start-hint'), bar = document.querySelector('.games-bar')
      const { hidden, textContent } = hint
      hint.hidden = ${lines === 0}
      hint.replaceChildren(...Array.from({ length: ${lines} }, () => Object.assign(document.createElement('span'), { textContent: 'Hint', style: 'display: block' })))
      for (let n = 0; n < 4; n++) await new Promise(requestAnimationFrame)
      const mine = ${lines === 0} ? hint.hidden : !hint.hidden && hint.childElementCount === ${lines}
      const found = mine && { fixed: getComputedStyle(bar).position === 'fixed', height: bar.offsetHeight }
      hint.hidden = hidden
      hint.textContent = textContent
      return found
    })()`)
    assert.ok(found, `${lines} lines: the page kept writing its own hint`)
    const { fixed, height } = found
    assert.equal(fixed, lines <= 1, `${lines} lines: ${height}`)
    assert.ok(!fixed || height <= 1100 / 3, `${lines} lines: ${height}`)
  }
  for (const [width, height] of [[320, 568], [390, 844], [667, 375]]) {
    const usual = await size(width, height, 100)
    assert.ok(usual.settings >= 43, `${width}x${height}: ${usual.settings}`)
    assert.deepEqual([usual.fixed, usual.others.y === usual.play.y, usual.whole], [true, true, true], `${width}x${height}`)
  }
})
