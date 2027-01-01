// The real TV page and a real phone page, in a headless Chrome. Skipped where there is none.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { startFixtureServer } from '../../fixture-server.mjs'
import { until } from '../../live/tv-server.mjs'
import { MODULES_DIR } from '../../modules.mjs'
import { openBrowser } from '../../test-browser.mjs'
import * as rules from './rules.mjs'

const WATCH = `window.wrong = []; addEventListener('error', ev => wrong.push(ev.message)); addEventListener('unhandledrejection', ev => wrong.push(String(ev.reason)))`
// This server has no camera page. `there` pretends it does.
const pretend = there => `const ask = window.fetch; window.fetch = (to, how) => String(to) === '/camera' ? Promise.resolve(new Response('', { status: ${there ? 200 : 404} })) : ask(to, how)`
const says = text => `document.body.innerText.includes(${JSON.stringify(text)})`
const press = text => `(() => { const button = [...document.querySelectorAll('.game-pier button')].find(node => !node.disabled && node.innerText.includes(${JSON.stringify(text)})); button?.click(); return Boolean(button) })()`
// Taps until the next page is there. A phone may still show the page of the stage before: then the server refuses the tap,
// a new page comes, and somebody has to tap again.
const pressUntil = (text, there) => `Boolean(${there}) || (${press(text)}, false)`

async function open(t, { camera, first = null }) {
  const browser = await openBrowser(t)
  if (!browser) { t.skip('no Chrome here'); return null }
  const server = await startFixtureServer({ moduleDirs: [MODULES_DIR], restartDelayMs: null })
  t.after(() => server.close())
  const tv = await browser.page({ width: 1280, height: 720, url: `${server.screenUrl}/` })
  const phone = await browser.page({ width: 320, height: 568, mobile: true, url: `${server.guestUrl}/#${server.getCode()}` })
  for (const page of [tv, phone]) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `${WATCH};${pretend(camera)}` })
    await page.send('Page.reload')
  }
  await phone.until(`document.querySelector('.avatar-tile')`)
  await phone.run(`document.querySelector('.avatar-tile').click()`)
  await phone.until(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`)
  const room = () => server.getRoom().getState()
  const go = command => assert.ok(server.hub.dispatch(command).ok, command.type)
  if (first) go(first)
  const skip = () => go({ type: 'operator-skip', stage: room().stageNumber })
  go({ type: 'start-game', tokenHash: room().players[0].tokenHash, game: 'pier', stage: room().stageNumber })
  return { server, tv, phone, room, go, skip, state: () => room().game.state }
}

// Upright and on its side, on the smallest phone and on a common one: the words are above everything the thumb and its ring can cover, and the
// button to press is there without scrolling.
const SIZES = [[320, 568], [568, 320], [390, 844], [844, 390]]
const turn = (page, [width, height]) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
const boxOf = (page, where) => page.run(`(() => { const { top, bottom, left, right } = document.querySelector(${JSON.stringify(where)}).getBoundingClientRect(); return { top, bottom, left, right } })()`)
async function fits(page, where) {
  for (const size of SIZES) {
    await turn(page, size)
    await page.until(`innerWidth === ${size[0]}`)
    const box = await boxOf(page, where)
    assert.ok(box.top >= 0 && box.bottom <= size[1] + 1, `${where} at ${size}: ${JSON.stringify(box)}`)
  }
  await turn(page, SIZES[0])
  await page.until(`innerWidth === ${SIZES[0][0]}`)
}

test('by thumb on real pages: one button, the pad and Jump on the smallest phone, the rest, the end', { timeout: 90_000 }, async t => {
  const all = await open(t, { camera: false })
  if (!all) return
  const { tv, phone, room, skip, state } = all
  await phone.until(says('Play with my thumb'))
  assert.equal(await phone.run(says('This phone')), false, 'there is no camera page here')
  await fits(phone, '.pier-big')
  await phone.until(pressUntil('Play with my thumb', `document.querySelector('.pier-jump')`), 'the pad')
  assert.equal(state().step, 'run')
  const boxes = await phone.run(`['.pier-pad', '.pier-jump'].map(where => { const { top, bottom, height } = document.querySelector(where).getBoundingClientRect(); return { top, bottom, height } })`)
  assert.ok(boxes[1].bottom <= 568 && boxes[1].height >= 88 && boxes[0].height >= 190, JSON.stringify(boxes))
  await fits(phone, '.pier-jump')
  for (const size of SIZES) {
    await turn(phone, size)
    await phone.until(`innerWidth === ${size[0]}`)
    const [words, arrow, field] = [await boxOf(phone, '.pier-words'), await boxOf(phone, '.pier-me'), await boxOf(phone, '.pier-pad')]
    assert.ok(words.bottom <= field.top && arrow.bottom <= field.top && field.bottom - field.top >= 150, `${size}: ${JSON.stringify([words, arrow, field])}`)
    assert.equal(await phone.run(`getComputedStyle(document.querySelector('.pier-pad')).overflow`), 'hidden', 'the ring stays inside')
  }
  await turn(phone, SIZES[0])
  await phone.until(`innerWidth === 320`)
  // A thumb down, to the side: the ring is held.
  const { x, y } = await phone.run(`(() => { const box = document.querySelector('.pier-pad').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height * 0.6 } })()`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 60, y }] })
  await phone.until(`document.querySelector('.pier-pad.is-held')`)
  await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  // What to do comes to the phone by itself.
  await phone.until(`document.querySelector('.pier-arrow.is-on, .pier-arrow.is-back, .pier-arrow.is-down, .pier-jump.is-now')`, 'the hint for the first one')
  skip()
  await phone.until(says('Run again'))
  await fits(phone, '.pier-big')
  assert.equal(await phone.run(`document.querySelector('.pier-big').disabled`), true, 'a breath first')
  await phone.until(pressUntil('Run again', `document.querySelector('.pier-jump')`), 'and then it can be pressed')
  await until(() => state()?.step === 'run' && state().run === 2, 'the second run')
  while (room().status === 'playing') skip()
  await tv.until(`document.getElementById('stage').dataset.screen === 'results'`)
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
})

test('somebody who comes or goes in the middle of a run changes nothing under the thumb', { timeout: 60_000 }, async t => {
  const all = await open(t, { camera: false, first: { type: 'operator-guest' } })
  if (!all) return
  const { phone, room, go, skip, state } = all
  await phone.until(pressUntil('Play with my thumb', `document.querySelector('.pier-jump')`), 'the pad')
  await phone.run(`window.pad = document.querySelector('.pier-pad'); window.heard = 0; window.parse = JSON.parse; JSON.parse = text => { if (text.includes('"panel"')) heard += 1; return parse(text) }`)
  const guest = room().noPhone[0].person
  for (const type of ['operator-out', 'operator-guest']) {
    const before = await phone.run('heard')
    go(type === 'operator-out' ? { type, person: guest } : { type })
    await phone.until(`heard > ${before}`, 'the phone knows')
  }
  assert.ok(await phone.run(`document.querySelector('.pier-pad') === pad`), 'the same pad')
  assert.equal(state().step, 'run')
  skip()
  await phone.until(`document.querySelector('.pier-big')`, 'and in the rest it says who is next')
  assert.deepEqual(await phone.run('wrong'), [])
})

test('with a camera page: the big button leads to it, the TV says how, and the camera of somebody else', { timeout: 90_000 }, async t => {
  const all = await open(t, { camera: true })
  if (!all) return
  const { server, tv, phone, room, go, state } = all
  await phone.until(says('Which device is the camera?'))
  for (const words of ['This phone', 'Another phone or iPad', 'No camera, my thumb', 'Clear the floor. Mind the ceiling fan. No socks.']) assert.ok(await phone.run(says(words)), words)
  await fits(phone, '.pier-big')
  await fits(phone, '.pier-small')
  await phone.until(press('Another phone or iPad'))
  await phone.until(says('Scan this with it, here or on the TV. Then stand it under the TV.'))
  await fits(phone, '.pier-small')
  await phone.until(press('Back'))
  await phone.until(says('Which device is the camera?'))
  await until(() => state().step === 'camera', 'the pictures')
  await tv.until(says('Lay it on its side under the TV, screen facing you'))
  // The code is large enough to scan from the sofa, all of it is on the screen, and it's the room's own.
  await tv.until(`document.querySelector('.game-pier .join-code')`)
  const code = await boxOf(tv, '.game-pier .join-code')
  const [wide, high] = [code.right - code.left, code.bottom - code.top]
  assert.ok(wide >= 280 && Math.abs(high - wide) < 1 && code.top >= 0 && code.bottom <= 720 && code.right <= 1280, JSON.stringify(code))
  assert.ok(await tv.run(says(server.getCode())))
  const other = server.addBotPlayer({ name: 'Two' })
  const camera = on => server.botDispatch(other, { type: 'act', stage: room().stageNumber, action: 'camera', fields: { on } })
  camera('soon')
  await tv.until(says('Getting the camera ready'))
  assert.equal(await tv.run(`document.querySelector('.join-code')`), null)
  await phone.until(says('is getting the camera ready'))
  camera('no')
  await tv.until(says('The camera is off'))
  await phone.until(`(${says('The camera is off')}) && (${says('This phone')})`)
  // Back from the camera's page, whose last word didn't get here: the TV hears from this one that it's off.
  for (const on of ['soon', 'yes']) {
    go({ type: 'act', tokenHash: room().players[0].tokenHash, stage: room().stageNumber, action: 'camera', fields: { on } })
    await until(() => state().step === 'camera' && state().camera === null && state().off, `the camera is off after "${on}"`)
    await phone.until(`(${says('The camera is off')}) && (${says('This phone')})`)
  }
  for (const page of [tv, phone]) assert.deepEqual(await page.run('wrong'), [])
  await phone.until(press('This phone'))
  await phone.until(`location.pathname + location.hash === '/camera#now'`)
})

// One obstacle of a run, the way the server tells it. look(ms from when it's here) is what a picture shows that was taken
// then, `null` for nobody, and it comes `age` ms later.
const STEP = 1000 / 30
const SEATS = [{ id: 'p1', colorSlot: 1, avatar: 'crab', little: false, away: false }]
function past({ speed, kind, block = 0, age, look, until = 40 }) {
  const state = { ...rules.start({ seats: SEATS, options: { moves: 'jump', speed }, now: 0 }).state, step: 'run', camera: 'p1', on: true, run: 1 }
  const world = rules.world(state, { seats: SEATS, random: () => 0.3 })
  const at = 160
  const thing = { n: 9, kind, block, at, practice: false, state: 0, decided: 0, left: null, shown: true }
  Object.assign(world, { things: [thing], clock: at - 30 })
  const frames = []
  let before = -Infinity
  while (world.clock < at + until) {
    const seen = (world.clock + 1 - at) * STEP - age
    const pose = look(seen)
    const pressed = pose?.jump > before && pose.jump <= seen
    before = seen
    rules.step(world, { p1: { pressed, moreMs: 0, more: [pose ? 0 : 4, pose?.side ?? 0, pose?.crouch ?? 0, 0, 0, 0, age, 75] } })
    frames.push(JSON.parse(JSON.stringify(rules.frame(world))))
  }
  return { frames, state: thing.state, tv: { ...rules.tv(state, { seats: SEATS }), camera: false } }
}

// In the page. Three TVs paint the same frames: as it is, without the obstacle, and without it and with a figure of another
// colour. What differs between the last two is the figure, and where the first one differs there too, something is over it.
// A fourth gets no obstacle at all, so its figure does only what the pictures say.
function watchers(code) {
  let now = 0
  performance.now = () => now
  const el = (tag, name, text) => Object.assign(document.createElement(tag), { className: name || '', textContent: text || '' })
  const HALF = 0.5
  const HIGH = { '660x150': 150, '720x330': 330, '270x260': 292 } // How high each obstacle is painted at the figure.
  const open = isHidden => {
    const tv = { size: null, sounds: [] }
    window.HafaGames = { add(id, panel) { tv.panel = panel } }
    new Function(code)()
    const g = Object.assign(el('canvas'), { width: 960 * HALF, height: 540 * HALF }).getContext('2d', { willReadFrequently: true })
    const paint = g.drawImage.bind(g)
    g.drawImage = (picture, ...at) => {
      const high = HIGH[`${picture.width}x${picture.height}`]
      if (high) tv.size = at[3] / high
      if (!high || !isHidden) paint(picture, ...at)
    }
    tv.look = () => g.getImageData(140, 50, 200, 210).data
    tv.panel.mount(document.body, { el, reducedMotion: false, sound(name) { tv.sounds.push(name) }, canvas: () => { g.setTransform(HALF, 0, 0, HALF, 0, 0); return g } })
    return tv
  }
  const tvs = [open(false), open(true), open(true), open(true)]
  window.watch = ({ frames, tv, slot }) => {
    tvs.forEach((one, i) => { one.panel.update({ ...tv, slot: i === 2 ? (slot + 4) % 8 : slot }); one.panel.scene({}); one.sounds.length = 0 })
    const seen = []
    // The obstacle is where it was a frame ago, and the figure does what the newest one says.
    for (let i = 2; i < frames.length; i++) {
      now += 1000 / 30
      tvs.forEach((one, which) => {
        const [from, to, newest] = [frames[i - 2], frames[i - 1], frames[i]].map(f => (which < 3 ? f : [...f.slice(0, 3), [], ...f.slice(4)]))
        one.panel.frame(newest)
        one.size = null
        one.panel.draw(from, to, 0.5, newest)
      })
      const { size } = tvs[0]
      const look = { size, over: 0, wouldBe: 0, state: frames[i - 1][3][4], sounds: tvs[0].sounds.splice(0) }
      if (size >= 1) {
        const [all, none, other, free] = tvs.map(one => one.look())
        const differs = (a, b, i) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60
        for (let i = 0; i < all.length; i += 4) {
          const isOver = differs(all, none, i)
          if (isOver && differs(none, other, i)) look.over += 1
          if (isOver && differs(none, free, i)) look.wouldBe += 1
        }
      }
      seen.push(look)
    }
    return seen
  }
}

test('nothing ever lies on the figure: what was done is held until it has passed, and what is not decided stays short', { timeout: 120_000 }, async t => {
  const browser = await openBrowser(t)
  if (!browser) return t.skip('no Chrome here')
  const page = await browser.page({ width: 960, height: 540, url: 'about:blank' })
  await page.run(`(${watchers})(${JSON.stringify(readFileSync(new URL('screen.js', import.meta.url), 'utf8'))}); 0`)
  const between = (ms, from, to) => ms >= from && ms <= to
  let n = 0
  const saved = new Set()
  const watch = async what => {
    const { frames, state, tv } = past(what)
    const looks = await page.run(`watch(${JSON.stringify({ frames, tv, slot: n++ % 8 })})`)
    const name = `${what.speed}, kind ${what.kind} ${what.block ?? ''}, ${what.age} ms, ${what.name}`
    const bump = looks.findIndex(({ sounds }) => sounds.includes('bonk'))
    assert.equal(bump >= 0, state === rules.HIT, name)
    const before = bump < 0 ? looks : looks.slice(0, bump)
    assert.deepEqual(before.filter(({ over }) => over > 0), [], name)
    const open = before.filter(one => one.state === rules.COMING && one.size !== null).map(({ size }) => size)
    assert.ok(Math.max(...open) < 0.94, `${name}: ${Math.max(...open)}`)
    assert.ok(open.every((size, i) => i === 0 || size > open[i - 1]), `${name}: it never stands`)
    if (looks.some(({ wouldBe }) => wouldBe > 200)) saved.add(what.kind)
    return { state, looks: before }
  }
  // While it comes and until it has passed, how much slower it gets than it has been, on the screen.
  const slowest = looks => {
    const sizes = looks.filter(({ size }) => size !== null).map(({ size }) => size)
    let [top, low] = [0, 1]
    for (let i = 1; i < sizes.length; i++) {
      top = Math.max(top, sizes[i] - sizes[i - 1])
      low = Math.min(low, (sizes[i] - sizes[i - 1]) / top)
    }
    return low
  }
  let least = 1
  for (const speed of Object.keys(rules.SPEEDS)) {
    for (const [kind, block] of [[rules.LOG, 0], [rules.BRANCH, 0], [rules.BARREL, -1], [rules.BARREL, 1]]) {
      const does = (from, to, isUp = false) => ms => (kind === rules.LOG ? { jump: from }
        : kind === rules.BRANCH ? { crouch: between(ms, from, to) ? 100 : 0, jump: isUp ? to + 67 : NaN }
          : { side: between(ms, from, to) ? -block * 90 : block * 90 }) // And back in its way at once.
      for (const age of [0, 150, 250]) {
        for (const [from, to] of kind === rules.LOG ? [[-600], [-150], [200]] : [[-667, 0], [-100, 160]]) {
          const { state, looks } = await watch({ speed, kind, block, age, look: does(from, to), name: `done ${from}` })
          assert.equal(state, rules.COUNTED)
          assert.equal(looks.at(-1).size === null || looks.at(-1).size > 1.38, true, 'it has passed')
          if (age <= 150 && from <= -150) least = Math.min(least, slowest(looks))
          if (kind === rules.BRANCH) assert.equal((await watch({ speed, kind, block, age, look: does(from, to, true), name: `done ${from}, and up` })).state, rules.COUNTED)
        }
      }
      assert.equal((await watch({ speed, kind, block, age: 250, look: () => ({}), name: 'stands' })).state, rules.HIT)
      // Nobody from the moment it's here until half a second later.
      assert.equal((await watch({ speed, kind, block, age: 0, look: ms => (between(ms, 90, 570) ? null : {}), name: 'lost' })).state, rules.LET_GO)
    }
  }
  t.diagnostic(`news of up to 150 ms: never slower than ${least.toFixed(2)} of its speed`)
  assert.ok(least > 0.5, `${least}`)
  assert.deepEqual([...saved].sort(), [rules.LOG, rules.BRANCH, rules.BARREL], 'without holding on it would have been in each of them')
})
