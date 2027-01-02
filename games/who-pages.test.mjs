// Who plays is somebody of the house, on the real pages: the signed TV page with a remote, the device under the TV, which
// sees two made-up people, and phones where a game needs them. Skipped where there is no Chrome. PICTURES=<folder> keeps
// a picture of every state. Nobody of any house is called that here.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { until } from './live/tv-server.mjs'
import { DEFAULT_AVATARS } from './packs.mjs'
import { GUARD, openRoom, pause, press as tap, says } from './test-living-room.mjs'

const NAMES = [['Kai'], ['Lani'], ['Tano', true], ['Isa'], ['Malia']]

// Two beside each other, each with both hands going up and down. The one on the left of the TV is quicker.
const PAIR = `
export class PoseLandmarker {
  static async createFromOptions() { return new PoseLandmarker() }
  close() {}
  detectForVideo(picture, at, done) {
    const p = (x, y) => ({ x, y, visibility: 1 })
    const somebody = (middle, ms, far) => {
      const up = (1 - Math.cos(at / ms * Math.PI)) / 2
      const wide = 0.05 + far * (1 + Math.sin(at / 1700)) / 2
      const body = Array.from({ length: 33 }, () => p(middle, 0.27))
      const both = (left, right, x, y) => { body[left] = p(middle + x, y); body[right] = p(middle - x, y) }
      both(11, 12, 0.05, 0.37); both(13, 14, (0.05 + wide) / 2 + 0.03, 0.46 - 0.18 * up); both(15, 16, wide, 0.55 - 0.40 * up)
      both(23, 24, 0.035, 0.59); both(25, 26, 0.035, 0.74); both(27, 28, 0.035, 0.89)
      return body
    }
    done({ landmarks: [somebody(0.72, 420, 0.14), somebody(0.28, 1100, 0.07)] })
  }
}`

// `isSettled`: who lives here is in the file already.
async function openHouse(t, { isSettled = false, ...options } = {}) {
  const room = await openRoom(t, { model: PAIR, ...options })
  if (!room) return null
  const { hub, tv, press, state } = room
  if (!isSettled) {
    for (const [name, little = false] of NAMES) hub.people.edit('add', { name, little })
    NAMES.forEach((_, n) => hub.people.go(`h${n}`))
  }
  return {
    ...room,
    // To a button with the arrows, wherever it is.
    async walk(key) {
      for (let i = 0; i < 24 && await room.ring() !== key; i++) {
        const way = await tv.run(`(() => {
          const box = key => [...document.querySelectorAll('[data-focus-key="' + key + '"]')].find(node => node.offsetParent).getBoundingClientRect()
          const [here, there] = [document.querySelector('.is-focused').getBoundingClientRect(), box(${JSON.stringify(key)})]
          if (Math.abs(here.top + here.height / 2 - there.top - there.height / 2) > 30) return there.top > here.top ? 'ArrowDown' : 'ArrowUp'
          return there.left > here.left ? 'ArrowRight' : 'ArrowLeft'
        })()`)
        await press(way)
      }
      assert.equal(await room.ring(), key)
    },
    async puts(...people) {
      for (const person of people) {
        await this.walk(`who:${person}`)
        await press('Enter')
        await until(() => state().noPhone.some(one => one.person === person), person)
      }
    },
    // A phone at home: from the family's page with leave to run games, or with the letters on the TV.
    async phone({ runs = false, size = [390, 844] } = {}) {
      const [width, height] = size
      const way = runs ? `pass=${hub.givePass(state().id, 'h'.repeat(64), 'https://house.example.test/', true).pass}` : state().code
      return room.browser.page({ width, height, mobile: true, url: `${room.origin}/#${way}` })
    },
    // The round is over, with what each of them has.
    roundOver(...each) {
      const outcome = { why: 'done', quiet: false, result: { score: each[0] + each[1], each } }
      assert.ok(hub.dispatch({ type: 'world', stage: state().stageNumber, outcome }).ok)
    },
  }
}
const table = tv => tv.run(`[...document.querySelectorAll('.standing-row')].map(row => ['place', 'name', 'note'].map(what => row.querySelector('.standing-' + what)?.textContent ?? null))`)

test('from the photos, with the remote alone: two people, side by side, a score for each, and another game', { timeout: 150_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, step, press } = house
  await house.at('lobby')
  await house.addCamera()
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  await house.shot('1-1-the-games')
  await house.walkTo('bubbles')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  assert.equal(await house.ring(), 'who:h0', 'the first thing to do is to say who plays')
  await house.shot('1-2-who-is-playing')
  await house.puts('h0', 'h1')
  await tv.until(`document.querySelectorAll('.before-chip.is-in').length === 2`)
  await house.walk('before:start')
  await house.shot('1-3-two-and-start')
  await press('Enter')
  await until(() => step() === 'ready', 'the game')
  await until(() => step() === 'meet', 'the camera', 30_000)
  await tv.until(says('Now'))
  await pause(900)
  await house.shot('1-4-the-camera-sees-them')
  await until(() => step() === 'play', 'the round', 30_000)
  await pause(6_000)
  await house.shot('1-5-the-round')
  await until(() => step() === 'rest', 'the end of the round', 60_000)
  await pause(1_200)
  await house.shot('1-6-the-rest')
  while (state().status === 'playing') {
    hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
    await pause(60)
  }
  await house.at('results')
  await pause(GUARD)
  await house.shot('1-7-results')
  const rows = await table(tv)
  assert.deepEqual(rows.map(([place]) => place), ['1', ''], 'nobody is called the last')
  assert.deepEqual(rows.map(([, name]) => name).sort(), ['Kai', 'Lani'])
  assert.ok(rows.every(([, , note]) => parseInt(note, 10) > 0), JSON.stringify(rows))
  assert.equal(state().players.length + state().remotes.length, 0, 'no phone at any time')

  // Another game, and the same two are still in.
  await house.walk('results:another')
  await press('Enter')
  await tv.until(`document.querySelector('[data-game-id="crab"]')`)
  await pause(GUARD)
  await house.walkTo('crab')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  assert.equal(await house.ring(), 'before:start')
  await house.shot('1-8-another-game')
  await press('Enter')
  await until(() => state().game?.kind === 'crab', 'the other game')
})

const startSays = text => `document.querySelector('.before-start')?.getAttribute('aria-label') === '${text}'`
const onPhone = screen => `document.getElementById('app').dataset.screen === '${screen}'`
// On the smallest phone, a large one, one on its side, and with the largest letters: nothing sticks out, and every button is
// big enough for a thumb.
async function fits(house, page, name) {
  const fits = []
  for (const [width, height, text = ''] of [[320, 568, '200%'], [320, 568], [844, 390], [390, 844]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
    await page.run(`document.documentElement.style.fontSize = '${text}'`)
    await pause(120)
    if (!text) await house.shot(`fit-${name}-${width}x${height}`, page)
    // What the screen before a game is for is there without scrolling: a whole name, on every size.
    if (!text && name === 'before') {
      assert.equal(await page.run(`(() => {
        scrollTo(0, 0)
        const first = document.querySelector('.who-chip')
        const { left, width, top, bottom } = first.getBoundingClientRect()
        return [top + 2, bottom - 2].every(y => first.contains(document.elementFromPoint(left + width / 2, y)))
      })()`), true, `the names at ${width}x${height}`)
    }
    fits.push(...await page.run(`[...document.querySelectorAll('button, input')].filter(node => node.offsetParent).flatMap(node => {
      const { left, right, width, height } = node.getBoundingClientRect()
      const isScrolled = Boolean(node.closest('.phone-filters'))
      return width >= 44 && height >= 44 && (isScrolled || (left >= 0 && right <= ${width} + 1)) ? [] : [[${width}, ${JSON.stringify(text)}, node.innerText, Math.round(left), Math.round(right), Math.round(height)]]
    }).concat(document.documentElement.scrollWidth > ${width} ? [[${width}, 'the page is too wide']] : [])`))
  }
  assert.deepEqual(fits, [], name)
}
const chip = name => `[...document.querySelectorAll('.who-chip')].find(node => node.querySelector('.who-name')?.textContent.startsWith('${name}'))`
const putIn = (page, name) => page.until(`(() => { const node = ${chip(name)}; if (!node?.classList.contains('is-in')) node?.click(); return node?.classList.contains('is-in') })()`)
const START = `document.querySelector('.before-start')`
const begin = page => page.until(`(() => { if (${START} && !${START}.disabled) ${START}.click(); return !${START} })()`)

test('another evening: OK on the game of last time and OK on Start, and the two of last time play. Nobody was put in before that', { timeout: 120_000 }, async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'hafa-people-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const people = NAMES.map(([name, little = false], n) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little }))
  writeFileSync(join(stateDir, 'people.json'), JSON.stringify({ v: 1, people, tonight: { at: 1, in: ['h1', 'h2'] }, last: ['h1', 'h2'], played: { bat: [5, 1], bubbles: [1, 2] } }))
  const room = await openRoom(t, { model: PAIR, config: { stateDir } })
  if (!room) return
  const { tv, state, press } = room
  await room.at('lobby')
  await room.addCamera()
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  assert.equal(await room.ring(), 'game:bubbles')
  assert.ok(await tv.run(says('Again?')))
  await room.shot('1-0-the-games-of-last-time')
  await press('Enter')
  await room.at('before')
  await tv.until(startSays('Start with Lani and Tano'))
  assert.deepEqual([state().noPhone.length, await room.ring()], [0, 'before:start'])
  await pause(GUARD)
  await room.shot('1-9-the-two-of-last-time')
  await press('Enter')
  await until(() => state().status === 'playing', 'the game')
  assert.deepEqual(state().noPhone.map(({ person }) => person), ['h1', 'h2'])
  room.hub.dispatch({ type: 'operator-stop', game: 'bubbles', stage: state().stageNumber })

  // Somebody else is pressed, and Start before the room has said that they're in: then they play alone.
  for (const person of ['h1', 'h2']) room.hub.dispatch({ type: 'operator-out', person })
  room.hub.dispatch({ type: 'operator-open', game: 'bubbles' })
  await room.at('before')
  await tv.until(startSays('Start with Lani and Tano'))
  await pause(GUARD)
  await tv.run(`window.real = window.fetch; window.held = []; window.fetch = (...all) => new Promise((done, no) => window.held.push(() => window.real(...all).then(done, no)))`)
  await tv.run(`document.querySelector('[data-focus-key="who:h0"]').click()`)
  await tv.until(startSays('Start'))
  await tv.run(`document.querySelector('[data-focus-key="before:start"]').click()`)
  assert.equal(state().noPhone.length, 0, 'nobody is in yet')
  await tv.run(`window.fetch = window.real; window.held.splice(0).forEach(go => go())`)
  await until(() => state().status === 'playing', 'the game')
  assert.deepEqual(state().noPhone.map(({ person }) => person), ['h0'])
  room.hub.dispatch({ type: 'operator-stop', game: 'bubbles', stage: state().stageNumber })

  // On the phones it asks for theirs, and doesn't begin.
  room.hub.dispatch({ type: 'operator-out', person: 'h0' })
  room.hub.dispatch({ type: 'operator-open', game: 'coconut' })
  await room.at('before')
  await tv.until(startSays('Same again with Lani and Tano'))
  await pause(GUARD)
  await press('Enter')
  await until(() => state().noPhone.length === 2, 'both are in')
  await tv.until(says('Lani and Tano need a phone each.'))
  assert.equal(state().status, 'lobby')
})

test('four people and a game for two: turns in a fair order, “Next” is always there, and everybody is in the results', { timeout: 150_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, step, press } = house
  await house.at('lobby')
  await house.addCamera()
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  await house.walkTo('bubbles')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  await house.puts('h0', 'h1', 'h2', 'h3')
  await tv.until(says('Next'))
  await house.walk('before:start')
  await house.shot('2-1-four-in-turns')
  // Also on a TV with twice the dots: letters for three metres away, and nothing outside what a TV shows.
  for (const [width, height] of [[1920, 1080], [1280, 720]]) {
    await tv.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await pause(300)
    assert.deepEqual(await tv.run(`[...document.querySelectorAll('.before-layout *')].filter(node => node.offsetParent && !node.hasAttribute('aria-hidden') && [...node.childNodes].some(one => one.nodeType === 3 && one.data.trim())).filter(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect()
      return parseFloat(getComputedStyle(node).fontSize) < 24 || left < ${width} * 0.05 || right > ${width} * 0.95 || top < 0 || bottom > ${height} * 0.95 + 1
    }).map(node => [node.textContent, getComputedStyle(node).fontSize])`), [], `${width}x${height}`)
    if (height === 1080) await house.shot('2-1-at-1080')
  }
  await press('Enter')
  const stood = []
  for (let turn = 0; ; turn++) {
    // Twice the camera finds them. After that OK on Skip is quicker.
    while (turn > 1 && state().status === 'playing' && step() !== 'play') {
      hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
      await pause(50)
    }
    await until(() => step() === 'play' || state().status === 'results', 'a turn', 40_000)
    if (state().status === 'results') break
    // In the picture, at their own side, and not in the line at the top as well.
    await tv.until(`document.querySelector('.body-stage').getAttribute('aria-label').startsWith('Plays now') && !document.querySelector('.turn-line')?.offsetParent`)
    stood.push(await tv.run(`document.querySelector('.body-stage').getAttribute('aria-label')`))
    assert.deepEqual(await house.shown('.topbar-right > :not(.sound-sign):not(.sound-btn)'), ['Back', `Round ${turn + 1} of 6`])
    if (turn < 2) {
      await pause(2_500)
      await house.shot(`2-${2 + 2 * turn}-turn-${turn + 1}`)
    }
    house.roundOver(20 + 3 * turn, 11 + 2 * turn)
    await until(() => step() !== 'play', 'the rest')
    if (step() !== 'rest') continue
    if (turn < 2) {
      await pause(1_200)
      await house.shot(`2-${3 + 2 * turn}-who-is-next`)
    }
    if (turn === 0) {
      assert.match(await house.text('.turn-line'), /^Next\s*Tano \+ Isa$/)
      assert.deepEqual(await house.shown('.topbar-right > :not(.sound-sign):not(.sound-btn)'), ['OK\nNext round', 'Round 1 of 6'])
    }
    while (step() === 'rest') { // OK goes on, as soon as it isn't the second half of a tap.
      await press('Enter')
      await pause(250)
    }
  }
  assert.ok(stood.length >= 2, JSON.stringify(stood))
  assert.deepEqual(stood.slice(0, 2), ['Plays now: Kai and Lani', 'Plays now: Tano and Isa'])
  await house.at('results')
  await pause(GUARD)
  await house.shot('2-6-results-of-four')
  const rows = await table(tv)
  assert.deepEqual(rows.map(([, name]) => name).sort(), ['Isa', 'Kai', 'Lani', 'Tano'])
  assert.ok(rows.every(([place, , note]) => /^1?$/.test(place) && parseInt(note, 10) > 0), JSON.stringify(rows))
})

test('one phone that is nobody’s: it says who plays, starts, leaves, comes back and changes the game', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, step } = house
  await house.at('lobby')
  await house.addCamera()
  const phone = await house.phone({ runs: true })
  await phone.until(onPhone('lobby'))
  assert.deepEqual([state().players.length, state().remotes.length], [0, 1], 'it plays nothing')
  await pause(700)
  await house.shot('3-1-the-remote', phone)
  await phone.run(`document.querySelector('[data-game-id="bubbles"]').click()`)
  await phone.until(onPhone('before'))
  await house.at('before')
  await pause(700)
  await house.shot('3-2-who-is-playing', phone)
  await putIn(phone, 'Lani')
  await putIn(phone, 'Kai')
  await until(() => state().noPhone.length === 2, 'two')
  await pause(400)
  await house.shot('3-3-two-and-start', phone)
  await fits(house, phone, 'before')
  // Five quick taps in a row are more than the server takes in a second, and still none of them gets lost.
  const quick = ['Tano', 'Isa', 'Malia', 'Tano', 'Isa', 'Malia', 'Tano', 'Isa']
  await phone.run(quick.map(name => `${chip(name)}.click()`).join(';'))
  await until(() => state().noPhone.map(one => one.name).sort().join() === 'Isa,Kai,Lani,Tano', 'Tano and Isa in, Malia out again')
  await phone.run(['Tano', 'Isa'].map(name => `${chip(name)}.click()`).join(';'))
  await until(() => state().noPhone.length === 2, 'the two again')
  // Somebody new is two taps and a name.
  await phone.until(tap('+ Person'))
  await phone.until(`document.querySelector('.add-person')`)
  await fits(house, phone, 'somebody-new')
  await phone.run(`document.querySelector('.add-person .name-input').value = 'Sina'`)
  await phone.until(tap('Kid'))
  await phone.run(`document.querySelector('.add-person').requestSubmit()`)
  await until(() => state().noPhone.length === 3, 'one more')
  assert.deepEqual(state().people.at(-1).name, 'Sina')
  assert.equal(state().noPhone.at(-1).little, true)
  await phone.until(`Boolean(${chip('Sina')})`, 'Sina on the phone too')
  await phone.run(`${chip('Sina')}.click()`)
  await until(() => state().noPhone.length === 2, 'and out again')
  await phone.until(tap('This phone is nobody’s'))
  await phone.until(`document.querySelector('.whose-card')`)
  await fits(house, phone, 'whose-phone')
  await phone.until(tap('Close'))
  await begin(phone)
  await until(() => state().status === 'playing', 'the game')
  await phone.until(onPhone('panel'))
  await pause(900)
  await house.shot('3-4-while-they-play', phone)
  assert.equal(state().players.length, 0)

  // It leaves, and the game goes on without it.
  const game = state().gameSince
  await phone.run(`document.getElementById('more-btn').click()`)
  await phone.until(tap('Leave'))
  await pause(600)
  await phone.run(`document.getElementById('confirm-ok').click()`)
  await until(() => state().remotes.length === 0, 'it left')
  assert.deepEqual([state().status, state().noPhone.length, state().gameSince], ['playing', 2, game])
  const back = await house.phone({ runs: true })
  await back.until(onPhone('panel'))
  assert.equal(state().remotes.length, 1)

  // Another game, which asks once.
  await back.run(`document.getElementById('more-btn').click()`)
  await back.until(tap('Another game'))
  await back.until(tap('Crab Freeze'))
  await pause(700)
  await house.shot('3-5-it-asks-once', back)
  await back.run(`document.getElementById('confirm-ok').click()`)
  // That one stops, and both screens say what comes and who plays. Nothing starts by itself.
  await back.until(onPhone('before'))
  await house.at('before')
  await tv.until(says('Crab Freeze'))
  assert.equal(state().status, 'lobby')
  await pause(700)
  await begin(back)
  await until(() => state().game?.kind === 'crab', 'the other game')
  assert.equal(state().noPhone.length, 2, 'the same two')
  assert.ok(tv && hub && step)
})

test('a game on the phones with three people and two phones: the third is asked for one there, or sits out', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, state, press } = house
  await house.at('lobby')
  await house.addCamera() // Without it and without a phone the TV only asks for one.
  await tv.until(`document.querySelectorAll('.tv-wall-tile').length >= 12`)
  await pause(GUARD)
  await house.walkTo('coconut')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  await house.puts('h0', 'h1', 'h2')
  await tv.until(says('need a phone each'))
  await house.shot('4-1-three-need-a-phone')
  const phones = []
  for (const [name, size] of [['Kai', [390, 844]], ['Lani', [320, 568]]]) {
    const phone = await house.phone({ size })
    await phone.until(says('Whose phone is this?'))
    await pause(400)
    await house.shot(`4-2-whose-phone-${phones.length + 1}`, phone)
    if (phones.length === 0) await fits(house, phone, 'who-is-it')
    await phone.until(`Boolean(${chip(name)})`, name)
    await phone.run(`${chip(name)}.click()`)
    await until(() => state().players.some(one => one.name === name), name)
    await phone.until(onPhone('before'))
    phones.push(phone)
  }
  await tv.until(says('Tano needs a phone'))
  await tv.until(startSays('Start without Tano'))
  await house.walk('before:start')
  await house.shot('4-3-one-needs-a-phone')
  for (const [n, phone] of phones.entries()) await house.shot(`4-4-before-on-phone-${n + 1}`, phone)
  await press('Enter')
  await until(() => state().status === 'playing', 'the game')
  await phones[1].until(onPhone('panel'))
  await pause(1_000)
  await house.shot('4-5-they-play')
  assert.doesNotMatch(await tv.run(`document.querySelector('#stage').innerText`), /Tano needs/)
  while (state().status === 'playing') {
    house.hub.dispatch({ type: 'operator-skip', stage: state().stageNumber })
    await pause(60)
  }
  await house.at('results')
  await pause(GUARD)
  await house.shot('4-6-results')
  await house.shot('4-7-results-on-a-phone', phones[0])
  assert.deepEqual((await table(tv)).map(([, name]) => name).sort(), ['Kai', 'Lani'])
  // Nobody has to be asked again: one tap, and they sit out.
  await house.walk('results:another')
  await press('Enter')
  await tv.until(`document.querySelector('[data-game-id="coconut"]')`)
  await pause(GUARD)
  await house.walkTo('coconut')
  await press('Enter')
  await house.at('before')
  await pause(GUARD)
  await house.walk('who:h2')
  await press('Enter')
  await until(() => state().noPhone.length === 0, 'they sit out')
  await tv.until(`!${says('needs a phone')}`)
})

const HOUSE = [...NAMES.map(([name]) => name), 'Bartholomew', 'Maria Teresa', 'Wilhelmina', 'Christopher', 'Sina', 'Nalu', 'Mmmmmmmmmmmm']
test('eight are in and nobody has a phone: the ring is where something can be done, and the first phone that comes is somebody’s', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, press } = house
  await house.at('lobby')
  for (const name of HOUSE.slice(NAMES.length)) hub.people.edit('add', { name, little: false })
  HOUSE.forEach((_, n) => hub.people.go(`h${n}`))
  for (let n = 0; n < 8; n++) assert.ok(hub.dispatch({ type: 'operator-in', person: `h${n}` }).ok)
  assert.ok(hub.dispatch({ type: 'operator-open', game: 'coconut' }).ok)
  await house.at('before')
  await pause(GUARD)
  assert.equal(await house.ring(), 'who:h0', 'there is nothing to start')
  assert.equal(await tv.run(`document.querySelector('.before-start').getAttribute('aria-disabled')`), 'true')
  await house.shot('7-1-eight-and-no-phone')
  // However far down, the ring never stands on a Start that does nothing. What can be chosen is still there.
  await press(...Array(6).fill('ArrowDown'), ...Array(4).fill('ArrowRight'))
  assert.match(await house.ring(), /^set:/)
  await press(...Array(8).fill('ArrowUp'))
  assert.match(await house.ring(), /^who:/)
  // Nobody’s name is cut, however many live here.
  assert.deepEqual(await tv.run(`[...document.querySelectorAll('.before-chip .before-name')].filter(node => node.scrollWidth > node.clientWidth || node.offsetHeight > node.closest('.before-chip').clientHeight).map(node => node.textContent)`), [])
  const phone = await house.phone({ size: [320, 568] })
  await phone.until(says('Whose phone is this?'))
  await pause(400)
  await fits(house, phone, 'eight-who-is-it')
  await phone.until(`Boolean(${chip('Maria')})`, 'Maria')
  await phone.run(`${chip('Maria')}.click()`)
  await until(() => state().players[0]?.name === 'Maria Teresa', 'Maria Teresa')
  await tv.until(startSays('Start without them'))
  await house.walk('before:start')
  await house.shot('7-2-one-has-a-phone')
  await press('Enter')
  await until(() => state().status === 'playing', 'the game')

  // Bowling has six lanes.
  assert.ok(hub.dispatch({ type: 'operator-play', game: 'bowling', stage: state().stageNumber }).ok)
  await house.at('before')
  await tv.until(says('Six can play.'))
  await pause(GUARD)
  await house.shot('7-3-six-lanes')
  assert.match(await house.text('.before-watch'), /Maria Teresa and Wilhelmina watch this one\./)
})

test('the remote’s quick presses, a guest’s phone, and a start that gets lost: what’s on the screen is what’s true', { timeout: 120_000 }, async t => {
  const house = await openHouse(t)
  if (!house) return
  const { tv, hub, state, press } = house
  await house.at('lobby')
  await house.addCamera()
  await tv.run(`window.wrong = []; addEventListener('error', event => window.wrong.push(event.message))`)
  assert.ok(hub.dispatch({ type: 'operator-open', game: 'bubbles' }).ok)
  await house.at('before')
  await pause(GUARD)
  await house.puts('h0')
  await press('Enter') // The only one, out again.
  await until(() => state().noPhone.length === 0, 'nobody is in')
  await tv.until(`document.querySelectorAll('.before-chip.is-in').length === 0`)
  assert.deepEqual(await tv.run('window.wrong'), [])

  // A guest who's in front of the TV has a phone after all: the list has them, and nobody new comes.
  const phone = await house.phone({ runs: true })
  await phone.until(onPhone('before'))
  assert.ok(hub.dispatch({ type: 'operator-guest' }).ok)
  const { avatar } = state().noPhone[0]
  await phone.until(says('Guest'))
  await phone.until(tap('This phone is nobody’s'))
  await phone.until(`document.querySelector('.whose-card')`)
  await phone.until(says('Another guest'))
  await phone.until(`(() => { const row = [...document.querySelectorAll('.whose-card button')].find(node => node.querySelector('img')?.src.includes('${avatar}')); row?.click(); return Boolean(row) })()`)
  await until(() => state().players.length === 1, 'the guest’s phone')
  assert.deepEqual([state().players[0].person, state().noPhone.length, state().remotes.length], ['g0', 0, 0])

  // Nobody's, and then somebody's before that was answered: one goes after the other, and the last one counts.
  await phone.run(`window.real = window.fetch; window.held = []; window.fetch = (...all) => String(all[1]?.body).includes('"be"')
    ? new Promise((done, no) => window.held.push(() => window.real(...all).then(done, no))) : window.real(...all)`)
  for (const text of ['Nobody’s', 'Lani']) {
    await phone.until(tap('’s phone.'))
    await phone.until(`document.querySelector('.whose-card')`)
    await phone.until(`(() => { const row = [...document.querySelectorAll('.whose-card button')].find(node => node.textContent.includes('${text}')); row?.click(); return Boolean(row) })()`)
    await phone.until(`!document.querySelector('.whose-card')`)
  }
  await pause(300)
  assert.equal(await phone.run('window.held.length'), 1, 'the second waits for the first')
  await phone.run(`window.fetch = window.real; window.held.splice(0).forEach(go => go())`)
  await until(() => state().players[0]?.person === 'h1', 'Lani’s phone')

  // Back, Start, Back, all while the TV's first word is still on its way: Back is what counts.
  await house.walk('before:start')
  await tv.run(`window.real = window.fetch; window.held = []; window.fetch = (...all) => new Promise((done, no) => window.held.push(() => window.real(...all).then(done, no)))`)
  await press('ArrowUp', 'Enter', 'ArrowDown', 'Backspace', 'ArrowDown')
  await house.walk('before:start')
  await press('Enter', 'Backspace')
  await tv.run(`window.fetch = window.real; window.held.splice(0).forEach(go => go())`)
  await house.at('lobby')
  await pause(1_500)
  assert.deepEqual([state().status, state().before], ['lobby', false])

  // Back after Start, while that one is still on its way: no game goes on, and the screen before it is there.
  assert.ok(hub.dispatch({ type: 'operator-open', game: 'bubbles' }).ok)
  await house.at('before')
  await pause(GUARD)
  await house.walk('before:start')
  const { beganWith, gameSince } = state()
  await tv.run(`window.held = []; window.fetch = (...all) => String(all[1]?.body).includes('"Start ')
    ? new Promise((done, no) => window.held.push(() => window.real(...all).then(done, no))) : window.real(...all)`)
  await press('Enter')
  await tv.until('window.held.length === 1')
  await press('Backspace')
  await tv.run(`window.fetch = window.real; window.held.splice(0).forEach(go => go())`)
  await until(() => state().status === 'lobby' && state().gameSince > gameSince, 'it began, and ended')
  assert.deepEqual([state().before, state().settings.chosen, state().beganWith], [true, 'bubbles', beganWith])
  await house.at('before')
  await tv.until(`document.querySelector('.before-start').textContent === 'Start'`)
  hub.dispatch({ type: 'operator-back' })
  await house.at('lobby')

  // A start that never gets there: the button is a button again.
  assert.ok(hub.dispatch({ type: 'operator-open', game: 'bubbles' }).ok)
  await house.at('before')
  await pause(GUARD)
  await house.walk('before:start')
  await tv.run(`window.real = window.fetch; window.fetch = () => new Promise(() => {})`)
  await press('Enter')
  await tv.until(says('Starting\u2026'))
  await tv.until(`document.querySelector('.before-start').textContent === 'Start'`)
  assert.equal(await tv.run(`document.querySelector('.before-start').getAttribute('aria-disabled')`), 'false')
  // And it works: what never got an answer isn't waited for.
  await tv.run(`window.fetch = window.real`)
  await press('Enter')
  await until(() => state().status === 'playing', 'the game')
  assert.equal(state().game.kind, 'bubbles')
})

test('the levels somebody has reached are there to choose, on the TV and on every size of phone, and the last one chosen is played', { timeout: 120_000 }, async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'hafa-levels-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const people = NAMES.map(([name, little = false], n) => ({ person: `h${n}`, name, avatar: DEFAULT_AVATARS[n], colorSlot: n, little }))
  const far = level => ({ lantern: { standard: { level, lost: [level, 0], best: [] } } })
  writeFileSync(join(stateDir, 'people.json'), JSON.stringify({ v: 1, people, tonight: { at: 1, in: ['h0'] }, last: ['h0'], progress: { h0: far(12), h1: far(3) } }))
  const house = await openHouse(t, { config: { stateDir }, isSettled: true })
  if (!house) return
  const { tv, hub, state, press } = house
  await house.at('lobby')
  await house.addCamera()
  hub.dispatch({ type: 'operator-in', person: 'h0' })
  hub.dispatch({ type: 'operator-open', game: 'lantern' })
  await house.at('before')
  await pause(GUARD)
  await house.shot('9-1-before-tv')
  const levels = `[...document.querySelectorAll('button')].filter(node => node.offsetParent).map(node => node.textContent.trim()).filter(text => /^(\\d+|Go on)$/.test(text)).join(' ')`
  const all = 'Go on 1 2 3 4 5 6 7 8 9 10 11 12'
  // Nothing in front of Start, and with the remote every one of them can be had.
  const isFree = () => tv.run(`(() => {
    const start = document.querySelector('.before-start').getBoundingClientRect()
    return [...document.querySelectorAll('.before-choice .tv-set-opt')].every(node => node.getBoundingClientRect().right + 12 <= start.left)
  })()`)
  assert.deepEqual([await tv.run(levels), await isFree()], ['Go on 6 7 8 9 10 11 12', true])
  hub.dispatch({ type: 'set-up', game: 'lantern', key: 'level', value: 'level-10' })
  await tv.until(`document.querySelector('.before-choice .is-on[data-focus-key="set:level:level-10"]')`)
  hub.dispatch({ type: 'set-up', game: 'lantern', key: 'level', value: 'level-2' })
  await tv.until(`document.querySelector('.before-choice .is-on[data-focus-key="set:level:level-2"]')`)
  assert.deepEqual([await tv.run(levels), await isFree()], ['Go on 2 7 8 9 10 11 12', true])
  const phone = await house.phone({ runs: true })
  await phone.until(onPhone('before'))
  await phone.until(`${levels} === '${all}'`)
  await pause(700)
  await fits(house, phone, 'levels')
  await phone.run(`document.querySelector('.before-choices').scrollIntoView({ block: 'center' })`)
  await pause(200)
  await house.shot('9-2-before-phone', phone)
  await phone.run(`[...document.querySelectorAll('button')].find(node => node.textContent.trim() === '7').click()`)
  await until(() => state().settings.options.lantern.level === 'level-7', 'the seventh')
  await pause(300)
  await house.shot('9-3-the-seventh', phone)

  // Somebody who's at the third comes, and whoever had the seventh goes.
  hub.dispatch({ type: 'operator-in', person: 'h1' })
  hub.dispatch({ type: 'operator-out', person: 'h0' })
  await tv.until(`${levels} === 'Go on 1 2 3'`)
  await phone.until(`${levels} === 'Go on 1 2 3'`)
  await pause(300)
  await house.shot('9-4-somebody-else')
  await press('Backspace')
  await house.at('lobby')
  hub.dispatch({ type: 'operator-in', person: 'h0' })
  await pause(GUARD)
  await tv.run(`document.querySelector('[data-focus-key="action:settings"]').click()`)
  await tv.until(`${levels} === '${all}'`)
  await pause(300)
  await house.shot('9-5-settings-tv')
  assert.ok(await tv.run(`[...document.querySelectorAll('.tv-set-opt')].filter(node => node.offsetParent).every(node => { const { left, right, top, bottom } = node.getBoundingClientRect(); return left >= 0 && right <= 1280 && top >= 0 && bottom <= 720 && node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) })`))

  // Two play the level of the one who's less far, and the TV says which it is.
  const does = command => assert.ok(hub.dispatch({ stage: state().stageNumber, ...command }).ok, command.type)
  does({ type: 'operator-start', game: 'lantern' })
  for (let i = 0; i < 30 && state().game.state.step !== 'play'; i++) { hub.dispatch({ type: 'operator-skip', stage: state().stageNumber }); await pause(300) } // It may have gone on by itself.
  assert.equal(hub.getRoom().view({ role: 'tv' }).panel.level, 3)
  does({ type: 'world', outcome: { why: 'done', quiet: false, result: { score: 9000, each: [9000, 4100], runners: [{ seat: 0, score: 9000, distance: 907, delivered: true, health: 2, endedAt: 60_000, streak: 12, sparks: 3, medal: 3 }, { seat: 1, score: 4100, distance: 560, delivered: false, health: 0, endedAt: 37_000, streak: 5, sparks: 1, medal: 1 }] } } })
  await until(() => state().game.state.step === 'rest', 'the end of it')
  assert.equal(hub.getRoom().view({ role: 'tv' }).panel.levelNext, 4)
})
