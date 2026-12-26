// The page of somebody who plays from far away, in a real browser, through the real messenger and relay on this computer (games/try/far.mjs).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadContent } from '../content.mjs'
import { openBrowser } from '../test-browser.mjs'
import { MODULES } from '../test-far.mjs'
import { startPractice } from '../try/far.mjs'
import { entryOf } from './list.mjs'
import { siteFiles, siteHeaders } from './site.mjs'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const isAt = what => `document.getElementById('far').dataset.is === '${what}'`
const tap = text => `(() => { const node = [...document.querySelectorAll('button')].find(node => node.offsetParent && node.textContent.startsWith(${JSON.stringify(text)})); node?.click(); return Boolean(node) })()`

async function open(t, { width, height, mobile, url, before, ...rest } = {}) {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const practice = await startPractice({ games: ['match'], home: 2, delay: 40, jitter: 20, knock: 0.2, pauseMs: 600, howToMs: 2_500, ...rest })
  t.after(() => practice.close())
  const wrong = []
  browser.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') wrong.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    if (method === 'Log.entryAdded' && !/vibrate/.test(params.entry.text)) wrong.push(`${params.entry.text} ${params.entry.url ?? ''}`) // Also what the page's own rules refuse.
  })
  async function come({ width = 390, height = 844, mobile = true, text = null, url = practice.url, before } = {}) {
    const page = await browser.page({ width, height, mobile, url: 'about:blank' })
    if (mobile) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await page.send('Runtime.enable')
    await page.send('Log.enable')
    if (before) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: before })
    if (text) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '${text}' })` })
    await page.send('Page.navigate', { url })
    return {
      page,
      async knock(name = 'Isa') {
        await page.until(`document.querySelector('.far-knock')`)
        await page.run(`document.getElementById('far-name').value = ${JSON.stringify(name)}; document.querySelector('.far-door').requestSubmit()`)
      },
    }
  }
  return { practice, wrong, come, ...await come({ width, height, mobile, url, before }) }
}

// Whatever can be tapped is at least 44 points each way, nothing is wider than the screen, and no word is about a TV.
const LOOK = `(() => {
  const wrong = []
  for (const node of document.querySelectorAll('button, input, a')) {
    const { width, height } = (node.closest('label') ?? node).getBoundingClientRect()
    if (width && getComputedStyle(node).visibility !== 'hidden' && (width < 43.9 || height < 43.9)) wrong.push((node.ariaLabel || node.textContent || node.id) + ' ' + width + ' x ' + height)
  }
  for (const node of [document.documentElement, document.getElementById('far-root')]) if (node.scrollWidth > node.clientWidth) wrong.push('too wide: ' + node.scrollWidth + ' > ' + node.clientWidth)
  if (/\\bTV\\b/.test(document.body.innerText)) wrong.push(document.body.innerText)
  return wrong
})()`

test('the site has what the page asks for, only the games guests may play, and lets nobody else in', () => {
  const site = siteFiles({ art: loadContent().art, modules: MODULES })
  const games = new Set([...site.keys()].map(path => /^\/games\/([^/]+)\//.exec(path)?.[1]).filter(Boolean))
  const may = MODULES.filter(({ manifest }) => entryOf({ id: manifest.id, needs: manifest.needs }) !== null).map(({ manifest }) => manifest.id)
  assert.deepEqual([...games].sort(), may.sort())
  assert.ok(!games.has('photo') && !games.has('year'))
  for (const page of ['/', '/far/picture.html']) {
    const html = site.get(page).bytes.toString()
    for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]*)"/g)) assert.ok(site.has(path), path)
    assert.doesNotMatch(html, /https?:|<script>|<style>| style=| on\w+=/)
    assert.match(siteHeaders(page)['Content-Security-Policy'], /default-src 'none'.*frame-ancestors '(none|self)'$/)
  }
})

test('where a panel tells people at home to look at the TV, a guest reads something else', () => {
  for (const { manifest } of MODULES) {
    if (entryOf({ id: manifest.id, needs: manifest.needs }) === null) continue
    const code = readFileSync(new URL(`../modules/${manifest.id}/phone.js`, import.meta.url), 'utf8')
    for (const line of code.split('\n')) if (/\bTV\b/.test(line.replace(/\/\/.*/, ''))) assert.match(line, /ctx\.far/, `${manifest.id}: ${line.trim()}`)
  }
})

test('the whole way, on a phone, a small one with its text at 200%, and one on its side', { timeout: 240_000 }, async t => {
  const table = await open(t, { pauseMs: 8_000 })
  if (!table) return
  const { practice, wrong, come } = table
  const state = () => practice.house.evening.state()
  const guests = [
    { name: 'Isa', ...table },
    { name: 'Noa', ...await come({ width: 320, height: 568, text: '200%' }) },
    { name: 'Lea', ...await come({ width: 844, height: 390 }) },
  ]
  const all = run => Promise.all(guests.map(run))
  const look = (page, where) => page.run(LOOK).then(found => assert.deepEqual(found, [], where))

  // Nothing is sent without a name, and it says why, there.
  await all(async ({ page, knock }) => {
    await knock('')
    assert.equal(await page.run(`document.getElementById('far-name-say').textContent`), 'Write your name first')
    assert.equal(await page.run(`document.activeElement.id`), 'far-name')
    await knock('Bartholomew-James')
    assert.match(await page.run(`document.getElementById('far-name-say').textContent`), /12 letters/)
    await look(page, 'the door')
  })
  assert.equal(state().knocks.length, 0)

  await all(async ({ page, knock, name }) => {
    await knock(name)
    await page.until(says('You knocked!'))
    await look(page, 'waiting')
    await page.until(isAt('lobby'))
    await look(page, 'the lobby')
    const small = await page.run(`(() => { const node = document.createElement('button'); node.style.padding = '0'; document.getElementById('far-root').append(node); const { width, height } = node.getBoundingClientRect(); node.remove(); return [width, height] })()`)
    assert.ok(small.every(size => size >= 44), `a small button of a game grows: ${small}`)
    await page.until(says('How to play'))
    await look(page, 'how to play')
    await page.until(`document.querySelector('.choice-card')`)
    await look(page, 'a question')
    // The answer is the picture that was asked.
    await page.run(`void setInterval(() => { const asked = document.querySelector('.far-prompt img'); if (asked) [...document.querySelectorAll('.choice-card')].find(card => !card.disabled && card.querySelector('img')?.src === asked.src)?.click() }, 200)`)
    await page.until(says('for you!'), 'points')
    await look(page, 'points')
    await page.until(isAt('results'), 'the results', 150_000)
    await look(page, 'the results')
    assert.ok(await page.run(says('The family picks the next game.')))

    await page.run(`document.querySelector('.far-leave').click()`)
    await page.until(says('Stop playing?'))
    await look(page, 'stop?')
    await page.run(tap('Stay'))
    await page.until(`!document.querySelector('.far-ask')`)
    await page.run(`document.querySelector('.far-leave').click()`)
    await page.run(tap('Yes, stop'))
    await page.until(says('See you soon!'))
    await look(page, 'goodbye')
    await page.run(tap('Knock again'))
    await page.until(`${isAt('lobby')} || ${isAt('play')}`, 'in again')
  })
  // All three left, and are new guests now.
  assert.deepEqual(state().guests.map(({ id }) => id).sort(), ['g4', 'g5', 'g6'])
  assert.equal(state().guests.length, 3)
  assert.deepEqual(wrong, [])
})

test('the family ends the evening, or takes somebody out: kind words, and no door that would not open', { timeout: 120_000 }, async t => {
  for (const [why, words] of [['over', 'That was it for now'], ['removed', 'Time for a break']]) {
    await t.test(why, async t => {
      const guest = await open(t, { play: false })
      if (!guest) return
      const { page, practice, knock, wrong } = guest
      await knock()
      await page.until(isAt('lobby'))
      const { evening } = practice.house
      if (why === 'over') evening.close()
      else evening.remove(evening.state().guests[0].id)
      await page.until(says(words))
      assert.equal(await page.run(says('Knock again')), false)
      assert.deepEqual(wrong, [])
    })
  }
})

test('a link that is none, or an old one, says so before anybody writes a name', { timeout: 60_000 }, async t => {
  const guest = await open(t, { play: false, url: 'about:blank' })
  if (!guest) return
  const { page, practice } = guest
  for (const hash of ['', '#x', `#${'0'.repeat(32)}`]) {
    await page.send('Page.navigate', { url: 'about:blank' })
    await page.send('Page.navigate', { url: practice.url.replace(/#.*/, hash) })
    await page.until(says('This link doesn’t work any more'), hash)
  }
})

test('a page that is loaded again, or opened a second time, is the same guest in the same seat', { timeout: 90_000 }, async t => {
  const guest = await open(t, { play: false })
  if (!guest) return
  const { page, practice, knock } = guest
  await knock()
  await page.until(isAt('lobby'))
  const [before] = practice.house.evening.state().guests
  for (let i = 0; i < 3; i++) {
    await page.run('location.reload()')
    await page.until(isAt('lobby'))
  }
  await pause(500)
  assert.deepEqual(practice.house.evening.state().guests.map(({ id, playerId }) => [id, playerId]), [[before.id, before.playerId]])
  assert.equal(practice.house.evening.state().knocks.length, 0)
  assert.equal(await page.run('location.href'), new URL('/', practice.url).href, 'the link is not in the address any more')
})

test('"Yes, stop" frees the seat: at once, on a slow line with the page closed right after, and without a line as soon as there is one', { timeout: 120_000 }, async t => {
  const guest = await open(t, { play: false, delay: 1_000 })
  if (!guest) return
  const { page, practice, knock, wrong } = guest
  const { house } = practice
  const guests = () => house.evening.state().guests
  const seats = () => house.state().players.filter(({ far }) => far).length
  const isFree = async what => {
    for (let tries = 0; tries < 150 && guests().length > 0; tries++) await pause(100)
    assert.deepEqual([guests().length, seats()], [0, 0], what)
  }
  const stop = async () => {
    await page.until(isAt('lobby'))
    await page.run(`document.querySelector('.far-leave').click()`)
    await page.until(says('Stop playing?'))
    await page.run(tap('Yes, stop'))
  }
  await knock()
  await stop()
  await page.until(says('See you soon!'))
  await isFree('at once')

  // Knocking again is a real knock, by somebody new.
  const { knocks: { length: before } } = house.evening.state()
  assert.equal(before, 0)
  await page.run(tap('Knock again'))
  for (let tries = 0; tries < 100 && house.evening.state().knocks.length === 0 && guests().length === 0; tries++) await pause(20)
  await page.until(isAt('lobby'))
  assert.equal(guests().length, 1)
  assert.notEqual(guests()[0].id, 'g1')

  await stop()
  await page.send('Page.navigate', { url: 'about:blank' })
  await isFree('the page closed in the same moment')

  await page.send('Page.navigate', { url: practice.url })
  await knock()
  await page.until(isAt('lobby'))
  practice.cut(9_000, { hangUp: true })
  await page.until(`document.getElementById('far').dataset.line === 'lost'`)
  await stop()
  await page.until(says('See you soon!'))
  assert.equal(guests().length, 1)
  await isFree('when the line is back')
  assert.deepEqual(wrong.filter(text => !/WebSocket/.test(text)), [])
})

test('"Not now" is only for now: knocking again is a real knock', { timeout: 60_000 }, async t => {
  const guest = await open(t, { play: false, knock: 600 })
  if (!guest) return
  const { page, practice: { house: { evening } }, knock } = guest
  const knocks = () => evening.state().knocks
  const hasKnocked = async () => { for (let tries = 0; tries < 100 && knocks().length === 0; tries++) await pause(50) }
  await knock()
  for (const time of [1, 2]) {
    await hasKnocked()
    assert.equal(knocks().length, 1, `${time}`)
    evening.remove(knocks()[0].id)
    await page.until(says('Nobody could open right now'))
    await page.run(tap('Knock again'))
    await page.until(says('You knocked!'))
  }
  await hasKnocked()
  evening.letIn(knocks()[0].id)
  await page.until(isAt('lobby'))
})

test('the same seat in a second tab: the first one says so and never takes it back', { timeout: 60_000 }, async t => {
  const guest = await open(t, { play: false })
  if (!guest) return
  const { page, practice, knock, come, wrong } = guest
  await knock()
  await page.until(isAt('lobby'))
  const kept = await page.run(`JSON.stringify({ ...sessionStorage })`)
  const second = await come({ before: `for (const [key, value] of Object.entries(${kept})) sessionStorage.setItem(key, value)` })
  await second.page.until(isAt('lobby'))
  await page.until(says('You’re playing in another tab'))
  assert.ok(await page.run(says('You can close this one.')))
  assert.equal(await page.run(`[...document.querySelectorAll('button')].some(node => node.offsetParent)`), false)
  await pause(6_000)
  assert.equal(await second.page.run(isAt('lobby')), true)
  assert.equal(practice.house.evening.state().guests.length, 1)
  // Loading the first one again takes the seat over, once, and then the other one says so.
  await page.run('location.reload()')
  await page.until(isAt('lobby'))
  await second.page.until(says('You’re playing in another tab'))
  await pause(4_000)
  assert.equal(await page.run(isAt('lobby')), true)
  assert.deepEqual([practice.house.evening.state().guests.length, practice.house.evening.state().knocks.length], [1, 0])
  assert.deepEqual(wrong, [])
})

// So that a test can say something in the house's place.
const THE_LINE = `{ const Real = WebSocket; window.WebSocket = class extends Real { constructor(...all) { super(...all); window.theLine = this } } }`

test('the end of a game against the computer is one line without points, with the name of whoever played', { timeout: 60_000 }, async t => {
  const guest = await open(t, { play: false, before: THE_LINE })
  if (!guest) return
  const { page, knock, wrong } = guest
  await knock()
  await page.until(isAt('lobby'))
  const [lion, isa] = [{ id: 'p1', avatar: 'avatar-01', score: 5 }, { id: 'p9', avatar: 'avatar-05', score: 0 }]
  const end = async (you, { place = 1, note, ...screen }) => {
    const around = { status: 'results', stageNumber: 9, title: 'Color Splash' }
    const standings = [{ ...lion, place, note }, ...(screen.againstComputer ? [] : [{ ...isa, place: 2, note }])]
    const said = [{ screen: { ...around, players: [lion, isa], standings, ...screen } }, { me: { ...around, you } }]
    await page.run(`for (const m of ${JSON.stringify(said)}) theLine.onmessage({ data: JSON.stringify(m) })`)
    await page.until(isAt('results'))
    return page.run(`document.getElementById('far-root').innerText`)
  }
  const won = { againstComputer: true, moment: { text: 'You beat the computer 3 to 1.', ids: ['p1'] } }
  const late = await end(isa, won)
  assert.match(late, /^Lion beat the computer 3 to 1\./)
  assert.match(late, /You’re in for the next game\./)
  assert.doesNotMatch(late, /You beat|won:|\d pts/)
  assert.equal(await page.run(`document.querySelectorAll('.far-line-of').length`), 0)
  assert.deepEqual(await page.run(LOOK), [])
  // The one who played it, from far away.
  const own = await end(lion, won)
  assert.match(own, /^You beat the computer 3 to 1\./)
  assert.doesNotMatch(own, /You’re in for/)
  const lost = await end(isa, { place: null, againstComputer: true, moment: { text: 'The computer won 3 to 0.', ids: ['p1'] } })
  assert.match(lost, /^The computer won 3 to 0\./)
  // Any other game has its list.
  await end(isa, {})
  assert.equal(await page.run(`document.querySelectorAll('.far-line-of').length`), 2)
  assert.equal(await page.run(says('You’re in for the next game.')), false)
  assert.deepEqual(wrong, [])
})

test('a broken line changes nothing: the game that is on stays', { timeout: 90_000 }, async t => {
  const guest = await open(t, { games: ['fake'], before: THE_LINE })
  if (!guest) return
  const { page, knock, wrong } = guest
  await knock()
  await page.until(`document.querySelector('.far-panel .game-fake, .far-panel .panel-slot *')`, 'the game', 60_000)
  const now = `document.getElementById('far').dataset.is + ' ' + document.querySelectorAll('.far-panel .panel-slot *').length`
  const kept = await page.run(`(() => {
    const now = () => ${now}
    const before = now()
    for (const data of ['null', '42', 'true', '"hello"', '[]', '{}', '{"me":42}', '{"me":{}}', '{"me":{"you":{"id":"p1","avatar":"avatar-01"}}}', '{"screen":{}}',
      '{"screen":{"players":5}}', '{"scene":1}', '{"frame":{}}', '{"note":7}', '{"wave":null}', '{"did":3}', '{"seat":4}', '{"x":"' + 'x'.repeat(2e6) + '"}']) theLine.onmessage({ data })
    return [before, now()]
  })()`)
  assert.equal(kept[0], kept[1])
  assert.match(kept[0], /^play/)
  assert.deepEqual(wrong, [])
})

// Whole, and still nothing its game can draw: half of a panel, on their phone or on the TV, in a game of words and in a live one.
for (const [game, width] of [['fake', 390], ['splash', 1280]]) {
  test(`${game}: half a line that throws while it is drawn leaves what was on, and the next good one goes on`, { timeout: 120_000 }, async t => {
    const HOOK = `{ const Real = WebSocket; window.WebSocket = class extends Real { constructor(...all) {
      super(...all); window.theLine = this; window.last = {}
      this.addEventListener('message', ({ data }) => { const m = JSON.parse(data); for (const kind of ['screen', 'me']) if (m[kind]) last[kind] = m[kind] })
    } } }`
    const guest = await open(t, { games: [game], before: HOOK, width, height: 800, mobile: width < 900 })
    if (!guest) return
    const { page, knock, wrong } = guest
    await knock()
    await page.until(`document.querySelector('.far-panel .${game === 'fake' ? 'fake-form' : 'splash-pad'}') && last.me?.panel && last.me.stageNumber === last.screen?.stageNumber`, 'the game', 60_000)
    const kept = await page.run(`(() => {
      const root = document.getElementById('far-root')
      const now = () => [document.getElementById('far').dataset.is, root.innerText, root.querySelectorAll('*').length].join('|')
      const before = now()
      const { me, screen } = last
      const seen = []
      for (const line of [...(${game === 'fake'}
        ? [{ me: { ...me, panel: { phase: 'show', step: {} } } }, { me: { ...me, panel: { phase: 'choose' } } }, { screen: { ...screen, panel: { phase: 'show', step: {} } } }]
        : [{ me: { ...me, panel: { step: 'odd' } } }, { me: { ...me, panel: { ...me.panel, slot: 99 } } }, { screen: { ...screen, panel: { step: 'ready' } } }, { screen: { ...screen, panel: { ...screen.panel, crabs: 5 } } }]),
        { me }, { screen }]) {
        theLine.onmessage({ data: JSON.stringify(line) })
        seen.push(now())
      }
      return { before, seen }
    })()`)
    assert.match(kept.before, /^play/)
    for (const one of kept.seen) assert.equal(one, kept.before)
    assert.equal(await page.run(says('had a problem')), false)
    assert.equal(await page.run(`document.getElementById('far-frame').contentDocument.body.innerText.includes('had a problem')`), false)
    await page.run(`theLine.onmessage({ data: JSON.stringify({ me: { ...last.me, panel: { ...last.me.panel, pill: 'It goes on' } } }) })`)
    assert.equal(await page.run(`document.querySelector('.far-pill').textContent`), 'It goes on')
    assert.deepEqual(wrong.filter(text => !/, a view|Error/.test(text)), [])
  })
}

test('with a keyboard: words that fit, and Escape or a tap elsewhere closes the waves, which are under the top', { timeout: 90_000 }, async t => {
  const guest = await open(t, { width: 1280, height: 800, mobile: false, games: ['fake'] })
  if (!guest) return
  const { page, knock, wrong } = guest
  await page.until(`document.querySelector('.far-knock')`)
  assert.equal(await page.run(says('Remember me here')), true)
  assert.equal(await page.run(says('on this phone')), false)
  await knock()
  await page.until(isAt('play'), 'the game', 60_000)
  const isOpen = `!document.querySelector('.far-tray').hidden`
  const wave = `document.querySelector('[aria-label="Send a wave"]')`
  await page.until(`${wave}.offsetParent && !${wave}.disabled`)
  const tapAt = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }) }
  await page.run(`${wave}.click()`)
  assert.equal(await page.run(isOpen), true)
  assert.ok(await page.run(`document.querySelector('.far-tray').getBoundingClientRect().top >= document.getElementById('far-head').getBoundingClientRect().bottom - 1`))
  assert.deepEqual(await page.run(LOOK), [])
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  assert.equal(await page.run(isOpen), false)
  await page.run(`${wave}.click()`)
  assert.equal(await page.run(isOpen), true)
  await tapAt(20, 780)
  assert.equal(await page.run(isOpen), false)
  await page.until(`document.querySelector('.far.has-picture') && !${wave}.disabled`, 'the picture', 30_000)
  await page.run(`${wave}.click()`)
  assert.equal(await page.run(isOpen), true)
  const [x, y] = await page.run(`(() => { const { left, top, width, height } = document.getElementById('far-frame').getBoundingClientRect(); return [left + width / 2, top + height / 2] })()`)
  await tapAt(x, y)
  assert.equal(await page.run(isOpen), false, 'on the picture, too')
  assert.deepEqual(wrong, [])
})

test('a bad line: words in a place of their own, nothing moves, and the seat is still there after', { timeout: 120_000 }, async t => {
  const guest = await open(t, { play: false })
  if (!guest) return
  const { page, practice, knock, wrong } = guest
  await knock()
  await page.until(isAt('lobby'))
  await pause(500)
  const places = `JSON.stringify([...document.querySelectorAll('#far-head, #far-root, .far-card, .far-leave')].map(node => { const { top, left, width, height } = node.getBoundingClientRect(); return [top, left, width, height] }))`
  const before = await page.run(places)
  practice.cut(14_000)
  await page.until(says('Hold on.'))
  assert.equal(await page.run(places), before)
  await page.until(says('Check your Wi-Fi. Your seat stays yours.'), 'the words about the Wi-Fi')
  assert.equal(await page.run(places), before)
  assert.equal(await page.run(`(() => { const [a, b] = ['.far-leave', '#far-line'].map(one => document.querySelector(one).getBoundingClientRect()); return a.bottom <= b.top || a.right <= b.left })()`), true, 'never over the way out')
  await page.until(`document.getElementById('far').dataset.line === 'good' && !${says('Wi-Fi')}`, 'good again')
  assert.equal(await page.run(isAt('lobby')), true)
  assert.equal(practice.house.evening.state().guests.length, 1)
  assert.deepEqual(wrong.filter(text => !/WebSocket/.test(text)), [])
})

// Some browsers on a computer don't say that it has a mouse. Chrome on a machine without one is like that too.
const NO_MOUSE = `{ const { matchMedia } = window; window.matchMedia = query => matchMedia.call(window, /hover|pointer/.test(query) ? 'not all' : query) }`

test('a live game on a computer: the arrow keys and W A S D steer, and the picture says which crab is theirs', { timeout: 120_000 }, async t => {
  const guest = await open(t, { width: 1280, height: 800, mobile: false, games: ['splash'], before: NO_MOUSE })
  if (!guest) return
  const { page, knock, wrong, practice } = guest
  await knock()
  await page.until(isAt('lobby'))
  await page.until(`(() => {
    const picture = document.getElementById('far-frame').contentWindow.HafaFarPicture
    if (!picture) return false
    const { take } = picture
    window.drawnFor = []
    picture.take = (what, data) => { if (what === 'screen' && data && !drawnFor.includes(data.you?.id)) drawnFor.push(data.you?.id); take(what, data) }
    return true
  })()`)
  await page.until(isAt('play'))
  assert.equal(await page.run(says('Turn your phone')), false)
  await page.until(says('Steer with the arrow keys, or with W A S D.'))
  await page.until(`document.querySelector('.is-play')`, 'the round')
  await page.until(says('Press an arrow key!'))
  assert.ok(await page.run(`document.getElementById('far-frame').getBoundingClientRect().width > 900`))
  const [{ playerId }] = practice.house.evening.state().guests
  assert.deepEqual(await page.run('window.drawnFor'), [playerId])
  const thumbs = `(window.sent ??= (() => { const all = []; const { send } = WebSocket.prototype; WebSocket.prototype.send = function (text) { const { thumb } = JSON.parse(text); if (thumb) all.push(thumb); return send.call(this, text) }; return all })())`
  await page.run(`${thumbs}.length`)
  for (const [code, at, sign] of [['ArrowRight', 'x', 1], ['KeyA', 'x', -1], ['ArrowUp', 'y', -1], ['KeyS', 'y', 1]]) {
    await page.run(`${thumbs}.length = 0`)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: code })
    await page.until(`(() => { const last = ${thumbs}.at(-1); return last && last.${at} * ${sign} > 50 && Math.abs(last.${at === 'x' ? 'y' : 'x'}) < 10 })()`, code)
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: code })
  }
  assert.doesNotMatch(practice.house.tv.bytes, /"you":/, 'a TV at home never hears whose picture it is')
  assert.deepEqual(wrong, [])
})

test('Coconut Catch on a computer: the basket and its arrows are all there, and no phone to touch', { timeout: 120_000 }, async t => {
  const guest = await open(t, { width: 1280, height: 800, mobile: false, games: ['coconut'] })
  if (!guest) return
  const { page, knock, wrong } = guest
  await knock()
  await page.until(`document.querySelector('.coconut-pad.is-waiting')`, 'the wave', 60_000)
  assert.equal(await page.run(says('Press an arrow key!')), true)
  assert.equal(await page.run(`document.querySelector('.coconut-touch').getBoundingClientRect().width`), 0)
  await page.run(`document.getAnimations().forEach(one => one.finish?.call && one.effect.getTiming().iterations !== Infinity && one.finish())`)
  assert.deepEqual(await page.run(`(() => {
    const pad = document.querySelector('.coconut-pad').getBoundingClientRect()
    return [...document.querySelectorAll('.coconut-basket, .coconut-way')].filter(node => { const { left, right } = node.getBoundingClientRect(); return left < pad.left || right > pad.right }).length
  })()`), 0)
  assert.deepEqual(wrong, [])
})

test('a live game on a phone: "Turn your phone" once, before the first one and never while playing; no button under a thumb', { timeout: 180_000 }, async t => {
  const guest = await open(t, { games: ['coconut'], howToMs: 6_000 })
  if (!guest) return
  const { page, knock, wrong } = guest
  await knock()
  await page.until(says('Turn your phone. The picture gets bigger!'))
  const place = `JSON.stringify(document.querySelector('.live-pad').getBoundingClientRect())`
  await page.until(`document.querySelector('.live-pad')`, 'the pad')
  const before = await page.run(place)
  assert.deepEqual(await page.run(LOOK), [])
  await page.until(`document.querySelector('.is-play')`, 'the round')
  assert.equal(await page.run(says('Turn your phone')), false)
  assert.equal(await page.run(place), before, 'the pad stays where the thumb is')
  assert.equal(await page.run(`getComputedStyle(document.querySelector('.far-keys')).display`), 'none')
  assert.equal(await page.run(`document.querySelector('[aria-label="Send a wave"]').disabled`), true)
  assert.deepEqual(await page.run(LOOK), [])
  assert.deepEqual(wrong, [])

  // A finger changes nothing. Once somebody uses a mouse, as on a laptop with a touch screen, the words are for the keys.
  await page.until(says('Touch here to play!'))
  const [x, y] = await page.run(`(() => { const { left, top, width, height } = document.querySelector('.live-pad').getBoundingClientRect(); return [left + width / 2, top + height / 2] })()`)
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await page.until(`document.querySelector('.live-pad.is-held')`)
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.until(says('Slide your thumb!'))
  assert.equal(await page.run(says('arrow key')), false)
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: false }) // With it, a mouse counts as a finger.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 40, y: 40 })
  await page.until(says('Press an arrow key!'))
  assert.equal(await page.run(says('Slide your thumb!')), false)
  assert.equal(await page.run(says('Move with the arrow keys, or with A and D.')), true)
})
