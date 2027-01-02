// The TV's shared part on a pretend page: every step and sign draws, says the right words, and never draws more than an
// old TV can. How it looks is for real pages: node games/test-body.mjs reach.

import assert from 'node:assert/strict'
import test from 'node:test'
import * as reach from '../samples/reach/rules.mjs'
import { startTable } from '../table.mjs'
import { PEOPLE, helloThen, newCamera, openCamera, playBodyRound, pretendBodyTv } from '../test-body.mjs'
import { CENTRES, LEFT_HAND, RIGHT_HAND } from './body.mjs'

const folder = new URL('../samples/reach/', import.meta.url)
const { stand, up, gone } = PEOPLE

// One live round on the TV. Returns every word it wrote for the first time, and the most calls of one picture.
async function open(options = {}, { still = false } = {}) {
  const t = await startTable({ folder, players: 2, options })
  const page = await pretendBodyTv(folder, { still })
  const said = new Set()
  let most = 0
  return {
    t, page, said, most: () => most,
    round(how) {
      return playBodyRound(t, { ...how, onStep(numbers) {
        page.paint(t, numbers)
        page.texts.forEach(text => said.add(text))
        most = Math.max(most, page.draws)
      } })
    },
  }
}

test('one or two, moving or calm: every step draws, within what an old TV can', async t => {
  for (const [people, still] of [['one', false], ['two', false], ['two', true]]) {
    const all = await open({ people }, { still })
    all.page.paint(all.t)
    openCamera(all.t)
    for (const step of ['meet', 'play', 'rest', 'play']) {
      assert.equal(all.t.state().step, step)
      all.round({ a: helloThen(PEOPLE.jump), b: helloThen(PEOPLE.wave) })
    }
    const both = ['Both arms up', 'to go again', 'Catch your breath']
    for (const words of [people === 'two' ? 'I see you both!' : 'I see you!', 'Camera on', '3', '2', '1', ...both]) assert.ok(all.said.has(words), words)
    assert.equal(all.page.sounds.filter(name => name === 'tick').length, 6)
    t.diagnostic(`${people}: at most ${all.most()} calls in one picture`)
    assert.ok(all.most() < 1500, `${all.most()}`)
  }
})

test('what it says when something is wrong, one big thing at a time', async () => {
  const signs = [[1, 'Move back', 'You’re too near'], [4, 'I can’t see you', 'Is the phone looking'], [5, 'Too dark', 'Turn on a light'], [10, 'Turn to face', 'the phone'], [9, 'The phone is slow', 'Turn on its Wi-Fi,']]
  for (const [sign, big, small] of signs) {
    const all = await open()
    openCamera(all.t)
    all.round({ a: stand })
    const camera = newCamera()
    let n = 0
    all.round({ a: stand, camera: () => { n += 1; return n > 120 && n < 260 ? (sign === 9 ? undefined : camera({ sign })) : camera({}) } })
    for (const words of [big, small, 'There you are!']) assert.ok(all.said.has(words), `${sign}: ${words} in ${[...all.said]}`)
  }
})

test('two of them: the first one is told that the second is missing', async () => {
  const all = await open({ people: 'two' })
  openCamera(all.t)
  all.round({ a: stand, b: gone })
  assert.ok(all.said.has('I see one!') && all.said.has('And the second?'))
  all.said.clear()
  all.round({ a: ({ ms }) => (ms > 9_000 ? up() : {}), b: gone })
  assert.ok(![...all.said].some(words => /can’t see/.test(words)), `one is enough: ${[...all.said]}`)
})

test('the pictures of the set-up, and nothing of a picture stays when the panel goes', async () => {
  const all = await open()
  const { page, t } = all
  t.skip()
  page.paint(t)
  for (const words of ['Reach for the stars', 'Pick a phone or iPad', 'Lay it on its side under the TV, screen facing you', 'Step back, or sit on a chair', 'or play with your thumb']) assert.ok(page.says(words), words)
  t.act('p1', 'camera', { on: 'soon' })
  const { panel, players } = t.view()
  page.panel.update({ ...panel, players, stageNumber: 9 })
  assert.ok(page.says('Getting the camera ready'))
  assert.ok(!page.says('thumb'))
  assert.doesNotThrow(() => { page.panel.mirror({ src: '/mirror/x' }); page.panel.mirror({}); page.panel.unmount() })
})

test('what one sees is what touches: a hand is painted less than 8 pixels from where the rules have it, however quick it is', async t => {
  for (const people of ['one', 'two']) {
    const { page, t: room } = await open({ people })
    openCamera(room)
    const count = people === 'two' ? 2 : 1
    const painted = []
    page.window.HafaBodyArt.drawPuppet = (g, slot, points) => painted.push(points)
    playBodyRound(room, { a: stand, b: stand, onStep: numbers => page.paint(room, numbers) })
    const state = { ...room.state() }
    const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
    const world = reach.world(state, { seats, random: () => 0.5 })
    const camera = newCamera({ count, wide: 133, torso: 14 })
    const middle = CENTRES[count][0]
    let furthest = 0
    for (let n = 0; n < 200; n++) {
      // From one side to the other in a fifth of a second, and then a hand that trembles.
      const at = n < 120 ? Math.sin(n / 2) * 150 : n % 2 * 6
      const how = { left: [middle - 60 + at, 100], right: [middle + 60, 160 + at / 3] }
      reach.step(world, { p1: { more: camera(how, {}), moreMs: 0, pressed: false } }, () => 0.5)
      painted.length = 0
      page.paint(room, JSON.parse(JSON.stringify(reach.frame(world))))
      const { points } = world.crowd.people[0]
      for (const hand of [LEFT_HAND, RIGHT_HAND]) furthest = Math.max(furthest, Math.hypot(painted[0][hand][0] - points[hand][0], painted[0][hand][1] - points[hand][1]))
    }
    t.diagnostic(`${people}: ${furthest.toFixed(1)} pixels at most`)
    assert.ok(furthest > 0 && furthest < 8, `${furthest}`)
  }
})

test('a number that changes in every picture leaves no pile of pictures behind', async () => {
  const { page, t } = await open()
  const { createElement } = page.window.document
  let kit
  let made = 0
  page.window.document.createElement = tag => { if (tag === 'canvas') made += 1; return createElement(tag) }
  page.window.HafaGames = { add: (id, panel) => { page.panel = panel } }
  page.window.HafaBody.add('other', { mount: tools => { kit = tools }, back() {}, demo() {}, draw() {} })
  page.panel.mount(page.root, page.ctx)
  page.paint(t)
  const write = n => kit.write(String(n), 80, 60, 72, '#ffffff')
  for (let n = 0; n < 2_700; n++) write(n)
  made = 0
  for (let n = 2_690; n < 2_700; n++) write(n)
  assert.equal(made, 0, 'the last ones are still there')
  for (let n = 0; n < 2_600; n++) write(n)
  assert.equal(made, 2_600, 'and none of the old ones')
})

// Lantern Run, whose title and hello are in the Mac's picture too, with a made-up video and nothing that draws.
test('a game with a painter: its title and hello are the video or a still of it, with one line and three ticks over the hello', async () => {
  const lantern = new URL('../modules/lantern/', import.meta.url)
  for (const people of ['one', 'two']) {
    const told = [], away = [], draws = []
    let isShown = false
    const call = name => (...given) => { told.push([name, ...given]) }
    const video = { ...Object.fromEntries(['cover', 'wait', 'take', 'follow', 'leave', 'close'].map(name => [name, call(name)])), isShown: () => isShown, isOff: () => false, glass: () => null }
    const scene = { isReady: () => true, metrics: () => ({ gaps: [0] }), view() {}, intent() {}, close() {}, away: yes => away.push(yes), draw: picture => draws.push(picture) }
    let changed = null
    const page = await pretendBodyTv(lantern, { prepare(window, ctx) {
      Object.defineProperty(window, 'HafaLanternScene', { get: () => ({ create: () => scene }), set() {} })
      ctx.video = (parent, run) => { changed = run; return video }
    } })
    const t = await startTable({ folder: lantern, options: { people, level: 'fixed' } })
    // It draws the whole run itself, and the plates with the names aren't in that: the line at the top says who plays.
    assert.deepEqual([page.panel.namesUp, (await pretendBodyTv(folder)).panel.namesUp], [false, true])
    const still = `/games/lantern/look/${people === 'two' ? 'title-two' : 'title'}.jpg`, since = () => told.splice(0)
    for (let i = 0; i < 20; i++) page.paint(t)
    assert.deepEqual(since(), [['cover', still], ['wait', t.view().stageNumber]])
    assert.deepEqual([draws.length, away.at(-1)], [1, true]) // Once, so that it's ready for a run without the video.
    openCamera(t)
    const camera = newCamera({ count: people === 'two' ? 2 : 1 }), said = []
    let n = 0
    playBodyRound(t, {
      a: PEOPLE.stand, b: people === 'two' ? () => (n > 60 ? {} : null) : null,
      camera: (a, b) => { n += 1; return n > 20 && n < 40 ? camera({ sign: 1 }) : camera(a, b) },
      onStep(numbers) { page.paint(t, numbers); said.push(...page.texts) },
    })
    assert.deepEqual(since(), [['cover', still], ['wait', t.view().stageNumber - 1]])
    for (const words of ['Step back a little', 'Whole body', 'Light', 'Connection', ...(people === 'two' ? ['And the second?', 'I see you both!'] : ['I see you!'])]) assert.ok(said.includes(words), `${words} in ${[...new Set(said)]}`)
    for (const words of ['Your whole body', 'Starting\u2026', 'You\u2019re too near']) assert.ok(!said.includes(words), words)
    isShown = true
    changed(true)
    page.paint(t)
    assert.deepEqual([since(), away.at(-1)], [[['cover', null], ['take', t.view().stageNumber]], true])
    isShown = false // Lost in the middle of the run: the game's own canvas.
    changed(false)
    assert.equal(away.at(-1), false)
    playBodyRound(t, { a: PEOPLE.stand, b: people === 'two' ? PEOPLE.stand : null, camera })
    page.paint(t)
    assert.equal(t.state().step, 'rest')
    assert.deepEqual([since(), away.at(-1)], [[['cover', null], ['follow', t.view().stageNumber]], false])
    page.panel.unmount()
    assert.deepEqual(since(), [['close']])
  }
})

// Shape Up, which shows the whole screen only while the Mac draws it. Without that it's the game it has always been.
test('a game with a painter on a TV without the video plays on its own canvas, with its own title, and not on the whole screen', async () => {
  const shapes = new URL('../modules/shapes/', import.meta.url)
  let isShown = false, isOff = false, changed = null
  const video = { ...Object.fromEntries(['cover', 'wait', 'take', 'follow', 'leave', 'close'].map(name => [name, () => {}])), isShown: () => isShown, isOff: () => isOff, glass: () => null }
  const withVideo = await pretendBodyTv(shapes, { prepare(_, ctx) { ctx.video = (_parent, run) => { changed = run; return video } } }), without = await pretendBodyTv(shapes)
  const t = await startTable({ folder: shapes, options: { people: 'one' } }), isWhole = page => Boolean(page.panel.isWhole(t.view().panel))
  const title = page => { page.most.later = 0; for (let i = 0; i < 3; i++) page.paint(t); return page.most.later } // How much it draws of its own.
  assert.ok(title(without) > 20 && title(withVideo) === 0, 'the painter has the title')
  assert.deepEqual([isWhole(withVideo), isWhole(without)], [true, false])
  isOff = true // This Mac can't draw it after all.
  changed(false)
  assert.ok(title(withVideo) > 20)
  assert.equal(isWhole(withVideo), false)
  openCamera(t)
  const camera = newCamera({ count: 1 })
  for (let i = 0; i < 2; i++) playBodyRound(t, { a: PEOPLE.stand, b: null, camera, onStep(numbers) { withVideo.paint(t, numbers); without.paint(t, numbers) } })
  assert.equal(t.state().step, 'rest')
  assert.equal(isWhole(withVideo), false)
  for (const page of [withVideo, without]) page.panel.unmount()
})

// A TV has too little left for the video if it goes on painting behind it. Shape Up did, and there were 29 pictures a second in place of 60.
test('a game paints nothing of its own while its video is on the screen, and everything at once when that is gone', async () => {
  const shapes = new URL('../modules/shapes/', import.meta.url)
  let isShown = false, changed = null
  const video = { ...Object.fromEntries(['cover', 'wait', 'take', 'follow', 'leave', 'close'].map(name => [name, () => {}])), isShown: () => isShown, isOff: () => false, glass: () => null }
  const page = await pretendBodyTv(shapes, { prepare(_, ctx) { ctx.video = (_parent, run) => { changed = run; return video } } })
  const t = await startTable({ folder: shapes, options: { people: 'one' } }), painted = { play: [0, 0], rest: [0, 0] }
  openCamera(t)
  const paint = numbers => {
    const { step } = t.state()
    page.draws = 0
    page.paint(t, numbers)
    if (painted[step]) painted[step][Number(isShown)] = Math.max(painted[step][Number(isShown)], page.draws)
  }
  const show = is => { isShown = is; page.draws = 0; changed(is); return page.draws }
  const camera = newCamera({ count: 1 })
  let steps = 0, back = 0
  for (let i = 0; i < 2; i++) playBodyRound(t, { a: PEOPLE.stand, b: null, camera, onStep(numbers) {
    paint(numbers)
    if (t.state().step !== 'play') return
    steps++
    if (steps === 100) show(true)
    if (steps === 200) back = show(false)
    if (steps === 300) show(true)
  } })
  assert.equal(t.state().step, 'rest')
  show(true)
  playBodyRound(t, { a: PEOPLE.stand, b: null, camera, onStep(numbers) { if (t.room.getState().game && t.state().step === 'rest') paint(numbers) } }) // And what comes after it.
  assert.ok(painted.play[0] > 20 && back > 20, JSON.stringify({ painted, back }))
  assert.deepEqual([painted.play[1], painted.rest[1]], [0, 0])
  page.panel.unmount()
})
