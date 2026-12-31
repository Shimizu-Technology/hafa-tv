// The TV's part on a pretend page: every state and sign draws, says the right words, sounds once, and never draws more
// than an old TV can. How it looks is for real pages.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { playLiveRound } from '../../live/play.mjs'
import { pretendTv } from '../../pretend-tv.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const folder = new URL('.', import.meta.url)
const SEATS = [{ id: 'p1', colorSlot: 3, avatar: 'crab', little: false, away: false }]
const { LOG, BRANCH, BARREL } = rules
// Somebody upright in the middle, but for the arm of theirs that the camera sees on the left of its picture: that's out.
const BODY = [50, 15, 58, 28, 42, 28, 62, 40, 30, 32, 63, 52, 20, 36, 55, 55, 45, 55, 55, 73, 45, 73, 55, 92, 45, 92]
const FULL = Math.PI * 2
const STEP = 1000 / 30
const { HafaLive } = (window => { new Function('window', readFileSync(new URL('../../live/tv.js', import.meta.url), 'utf8'))(window); return window })({})

function open({ still = false } = {}) {
  const page = pretendTv('pier', folder)
  page.sounds = []
  page.panel.unmount()
  page.root.replaceChildren()
  page.calls = [] // What was asked of the picture itself, with its numbers.
  page.strokes = [] // The colours of its lines.
  const { canvas } = page.ctx
  Object.assign(page.ctx, {
    reducedMotion: still, sound: name => page.sounds.push(name),
    canvas: parent => new Proxy(canvas(parent), {
      get: (g, name) => (typeof g[name] === 'function' ? (...args) => { page.calls.push([name, ...args]); return g[name](...args) } : g[name]),
      set(g, name, value) { if (name === 'strokeStyle') page.strokes.push(value); g[name] = value; return true },
    }),
  })
  page.panel.mount(page.root, page.ctx)
  return page
}

// The boxes with round corners that were drawn, as [left, top, right, bottom].
const boxes = page => page.calls.flatMap(([name, x, y, r, from], i, all) => {
  if (name !== 'arc' || from !== -Math.PI / 2 || all[i + 2]?.[4] !== Math.PI / 2) return []
  const [, x2, y2, r2] = all[i + 2]
  return [[x2 - r2, y - r, x + r, y2 + r2].map(Math.round)]
})

const view = (step, more = {}) => {
  const state = { ...rules.start({ seats: SEATS, options: { moves: 'jump', speed: 'fast' }, now: 0 }).state, step, camera: 'p1', on: true, run: 1, breathMs: 10_000, ...more }
  return { state, tv: rules.tv(state, { seats: SEATS }) }
}

// A live step on the TV, with a body that `does` something at each step. Every frame is one the server would send.
function run(page, step, does, { more = {}, told = {}, seed = 1, each = () => {} } = {}) {
  const { state, tv } = view(step, more)
  page.panel.update({ ...tv, ...told })
  page.panel.scene(rules.scene())
  const world = rules.world(state, { seats: SEATS, random: mulberry32(seed) })
  let before = null
  while (rules.over(world) === null) {
    const pose = does(world)
    rules.step(world, { p1: pose === null ? { more: null, moreMs: null } : { pressed: Boolean(pose.jump), moreMs: 0, more: [pose.sign ?? 0, pose.side ?? 0, pose.crouch ?? 0, 0, pose.arms ?? 0, pose.arms ?? 0, 100, pose.wide ?? 75, ...(pose.sign === 4 ? [] : BODY)] } })
    page.now += 1000 / 30
    const f = JSON.parse(JSON.stringify(rules.frame(world)))
    page.panel.frame(f)
    page.texts.length = page.calls.length = 0
    page.draws = 0
    page.panel.draw(before ?? f, f, 0.5, f)
    each(world, page)
    before = f
  }
  page.panel.unmount()
  return world
}

// Does everything in time but the third of each kind.
function good() {
  const seen = { [LOG]: 0, [BRANCH]: 0, [BARREL]: 0 }
  const met = new Map()
  return world => {
    const pose = {}
    for (const { n, kind, block, at } of world.things) {
      if (!met.has(n)) met.set(n, seen[kind] += 1)
      if (met.get(n) === 3) continue
      const until = at - world.clock
      if (kind === LOG && until === 4) pose.jump = true
      if (kind === BRANCH && Math.abs(until) < 10) pose.crouch = 100
      if (kind === BARREL && Math.abs(until) < 12) pose.side = -block * 90
    }
    return pose
  }
}

test('a whole run: every accident, the praise, the goal, a sound for each kind, and never too much to draw', t => {
  for (const still of [false, true]) {
    const page = open({ still })
    let most = 0
    const words = new Set()
    const world = run(page, 'run', good(), { each: () => { most = Math.max(most, page.draws); page.texts.forEach(text => words.add(text)) } })
    assert.equal(world.hits, 3)
    for (const name of ['log', 'branch', 'side', 'hop', 'bonk', 'good', 'gold', 'tick', 'go', 'win']) assert.ok(page.sounds.includes(name), name)
    assert.equal(page.sounds.filter(name => name === 'bonk').length, 3, 'one for each accident')
    assert.equal(page.sounds.filter(name => name === 'good' || name === 'gold').length, world.cleared + 2, 'one for each that counts, and for the two of the practice')
    assert.ok(words.has('Yes!'))
    assert.equal(page.sounds.filter(name => name === 'tick').length, 3)
    t.diagnostic(`at most ${most} calls in one picture`)
    assert.ok(most < 1500, `${most}`)
  }
})

test('the numbers of one frame twice, or again after a scene, count and sound once', () => {
  const page = open()
  page.panel.update(view('run').tv)
  page.panel.scene({})
  const f = [2, [400, 0, 3, 3, 0, 0, 0], [0, 0, 0, 0, 0, 2, 50, 1], [7, LOG, 0, 398, 4, 390]]
  page.panel.frame([2, [390, 0, 2, 2, 0, 0, 0], f[2], [7, LOG, 0, 398, 0, 0]])
  for (let i = 0; i < 3; i++) page.panel.frame(f)
  page.panel.scene({}) // The connection was gone for a moment, in the same run.
  for (let i = 0; i < 3; i++) page.panel.frame(f)
  assert.deepEqual(page.sounds, ['log', 'good'])
  assert.doesNotThrow(() => page.panel.draw(f, f, 1), 'without the newest numbers, from an engine that has none')
})

test('practice: the word for the next one is there as soon as it is in sight, done or not', () => {
  for (const isDone of [true, false]) {
    const page = open()
    const at = {}
    const does = good()
    const { things: [first, second], sight } = rules.world(view('run').state, { seats: SEATS, random: mulberry32(1) })
    // Words are drawn once and kept, so this is when each of them comes.
    run(page, 'run', world => (isDone ? does(world) : {}), { each: world => page.texts.forEach(text => { at[text] ??= world.clock }) })
    for (const { kind, at: due } of [first, second]) {
      const word = { [LOG]: 'Jump!', [BRANCH]: 'Duck!', [BARREL]: 'Step to the side!' }[kind]
      assert.ok(Math.abs(at[word] - (due - sight)) <= 2, `${word} at ${at[word]}, in sight at ${due - sight}`)
    }
  }
})

test('3, 2 and 1 sound once each, however often the 3-2-1 waits in between', () => {
  const page = open()
  const asked = new Set()
  run(page, 'run', world => ({ side: world.step < 200 && world.step % 20 < 17 ? 75 : 0 }), { each: world => { if (rules.frame(world)[1][1] === 3) asked.add(world.clock) } })
  assert.ok(asked.size > 1, `it waited at ${[...asked]}`)
  assert.equal(page.sounds.filter(name => name === 'tick').length, 3)
})

test('one that is going away: told late it has its star, it is gone in 0.3 s also while everything stands still, and it stays gone', () => {
  const page = open()
  page.panel.update({ ...view('run').tv, camera: false })
  page.panel.scene({})
  const things = () => page.calls.filter(([name, picture]) => name === 'drawImage' && picture.width === 660 && picture.height === 150).length
  const paint = (clock, still, state, left) => {
    const f = [2, [clock, still, 3, 3, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 99, 1], [7, LOG, 0, 400, state, left]]
    page.now += 1000 / 30
    page.panel.frame(f)
    page.calls.length = 0
    page.panel.draw(f, f, 1, f)
    return things()
  }
  assert.equal(paint(390, 0, 0, 0), 1)
  assert.equal(paint(391, 0, 3, 391), 1)
  assert.deepEqual(page.sounds, ['log'])
  assert.equal(paint(392, 0, 5, 391), 1)
  assert.deepEqual(page.sounds, ['log', 'good'])
  const still = Array.from({ length: 12 }, () => paint(392, 4, 3, 391))
  assert.deepEqual([still[0], still.at(-1)], [1, 0])
  assert.deepEqual([paint(393, 0, 0, 0), paint(394, 0, 0, 0)], [0, 0])
})

// The real player of the TV, 60 pictures a second. The line is gone while `isGone(ms)`, from when the one thing is here, and
// then comes a scene. look(ms) is what the body does, without any delay, or `late` ms after it. Returns when each sound was.
function line({ speed, kind, block = 0, thumb = false, late = 0, isGone = () => false, look, onDraw = () => {}, until = 1_500, page = open() }) {
  const heard = []
  page.ctx.sound = name => heard.push([name, Math.round(ms)])
  const { state, tv } = view('run', thumb ? { camera: null, thumb: 'p1' } : {})
  state.speed = speed
  const world = rules.world(state, { seats: SEATS, random: mulberry32(1) })
  const thing = { n: 9, kind, block, at: 200, practice: false, state: rules.COMING, decided: 0, left: null, shown: true }
  Object.assign(world, { things: [thing], clock: 160 })
  page.panel.update({ ...rules.tv(state, { seats: SEATS }), run: tv.run })
  let ms = 0
  let picture = null
  const player = HafaLive.createPlayer({
    raf: run => { picture = run; return 1 }, cancel: () => { picture = null }, now: () => page.now, broke(error) { throw error }, behind() {},
  })
  player.round(1)
  player.attach(page.panel)
  let isNext = true
  let before = -Infinity
  const from = page.now
  for (let tick = 1; (ms = (tick - 40) * STEP) < until; tick++) {
    const pose = look(ms - late)
    const pressed = pose?.jump > before && pose.jump <= ms - late
    before = ms - late
    rules.step(world, { p1: thumb ? { x: 0, y: pose.crouch ? 1 : 0, held: true, button: pressed, pressed, away: false }
      : { pressed, moreMs: 0, more: [pose ? 0 : 4, 0, pose?.crouch ?? 0, 0, 0, 0, late, 75] } })
    const f = JSON.parse(JSON.stringify(rules.frame(world)))
    if (isGone(ms)) isNext = true
    else {
      player[isNext ? 'scene' : 'frame']({ r: 1, t: tick, f, ...(isNext ? { s: {} } : {}) })
      isNext = false
    }
    for (const half of [0, 1]) {
      page.now = from + tick * STEP + half * STEP / 2
      page.calls.length = 0
      const run = picture
      picture = null
      run?.()
      onDraw(ms, page, world)
    }
  }
  return { heard, state: thing.state, world, page }
}
const when = (heard, name) => heard.filter(([one]) => one === name).map(([, ms]) => ms)
const isDrawn = (page, wide, high) => page.calls.some(([name, picture]) => name === 'drawImage' && picture.width === wide && picture.height === high)

test('the line was gone for a moment in a run: no hop twice, and none for what was over by then', () => {
  // The jump is seen, and then nothing for 0.3 s.
  const early = line({ speed: 'fast', kind: LOG, look: () => ({ jump: -600 }), isGone: ms => ms > -420 && ms < -100 })
  assert.deepEqual([early.state, when(early.heard, 'hop').length, when(early.heard, 'log').length], [rules.COUNTED, 1, 1])
  assert.ok(when(early.heard, 'hop')[0] < -400, `${when(early.heard, 'hop')}`)
  // Jumped, told and passed, all while it was gone.
  const over = line({ speed: 'fast', kind: LOG, late: 250, look: () => ({ jump: 200 }), isGone: ms => ms > 200 && ms < 1_000 })
  assert.deepEqual([over.state, when(over.heard, 'hop')], [rules.COUNTED, []])
})

test('a branch that has gone away stays gone: after a gap in the line, and on a page that has just opened', () => {
  const nobody = ms => (ms > -1_300 && ms < 1_200 ? null : {})
  const drawnAt = isGone => {
    const at = []
    const { heard } = line({ speed: 'fast', kind: BRANCH, look: nobody, isGone, onDraw: (ms, page) => { if (isDrawn(page, 720, 330)) at.push(ms) } })
    return { last: Math.max(...at), cues: when(heard, 'branch').length, many: at.length }
  }
  const gap = drawnAt(ms => ms > 133 && ms < 1_267)
  assert.ok(gap.last < 133 && gap.many > 10, `${gap.last}`)
  assert.equal(gap.cues, 1)
  // This page opens when it is already on its way out.
  assert.deepEqual(drawnAt(ms => ms < 300), { last: -Infinity, cues: 0, many: 0 })
})

test('another run begins from nothing, also when the page missed what was between', () => {
  const page = open()
  const look = ms => (ms > -1_300 && ms < 600 ? null : {})
  line({ speed: 'fast', kind: BRANCH, look, page, until: 800 })
  let many = 0
  const next = line({ speed: 'fast', kind: BRANCH, look: () => ({}), page, onDraw: () => { many += isDrawn(page, 720, 330) ? 1 : 0 } })
  assert.ok(many > 30, `${many}`)
  assert.deepEqual([when(next.heard, 'branch').length, when(next.heard, 'bonk').length], [1, 1])
})

test('a jump right after a duck shows at once, and the branch lifts out of its way', () => {
  for (const speed of ['easy', 'fast']) {
    for (const thumb of [true, false]) {
      const { heard, state } = line({ speed, kind: BRANCH, thumb, look: ms => ({ crouch: ms > -667 && ms < 0 ? 100 : 0, jump: 67 }) })
      const [hop] = when(heard, 'hop')
      assert.equal(state, rules.COUNTED)
      assert.ok(hop >= 67 && hop <= 67 + 2 * STEP, `${speed}: ${hop}`)
    }
  }
})

test('at the edge of the picture the frame of the mirror is yellow, and nothing is said', () => {
  const page = open()
  page.panel.update(view('run').tv)
  page.panel.scene({})
  const paint = sign => {
    const f = [2, [400, 0, 3, 3, 0, 0, 0, sign, 0], [80, 0, 0, 0, 0, 0, 99, 1], [], [75, ...BODY]]
    page.now += 40
    page.texts.length = page.strokes.length = 0
    page.panel.frame(f)
    page.panel.draw(f, f, 1, f)
    return { words: page.texts.filter(text => !/^\d+$/.test(text)), isYellow: page.strokes.includes('#ffb84d') }
  }
  assert.deepEqual(paint(0), { words: ['Camera on'], isYellow: false })
  assert.deepEqual(paint(12), { words: [], isYellow: true })
  assert.deepEqual(paint(3), { words: ['To the middle'], isYellow: true })
})

test('what the TV says when something is wrong, one big thing at a time', () => {
  for (const [sign, big, small] of [[1, 'Step back', 'You’re too near'], [4, 'I can’t see you', 'Is the phone looking'], [5, 'Too dark', 'Turn on a light'], [10, 'Turn to face', 'the phone'], [9, 'The phone is slow', 'Turn on its Wi-Fi,']]) {
    const page = open()
    const said = new Set()
    run(page, 'run', world => (world.step > 200 && world.step < 400 ? (sign === 9 ? null : { sign }) : {}), { each: ({ still }) => { if (still) page.texts.forEach(text => said.add(text)) } })
    // Words are drawn once and kept, so they are only seen the first time.
    assert.ok(said.has(big) && said.has(small), `${sign}: ${[...said]}`)
    assert.ok(said.has('There you are!'), 'and when they are back')
  }
})

// Images that arrive when the test says so, and time that passes only then.
function withPictures(page) {
  const images = []
  const timers = []
  const create = page.window.document.createElement
  page.window.document.createElement = tag => {
    const element = create(tag)
    if (tag === 'img') images.push(element)
    return element
  }
  page.window.setTimeout = (run, ms) => timers.push({ run, at: page.now + ms })
  page.window.clearTimeout = id => { if (id) timers[id - 1].run = null }
  return {
    images,
    asked: () => images.filter(({ src }) => src).map(({ src }) => src),
    come(src, width = 240, height = 320) {
      const image = images.find(one => one.src === src)
      Object.assign(image, { width, height, naturalWidth: width })
      image.onload()
      return image
    },
    pass(ms) {
      page.now += ms
      for (const timer of timers) if (timer.run && timer.at <= page.now) { const { run } = timer; timer.run = null; run() }
    },
  }
}
const drawnPictures = (page, image) => page.calls.filter(([name, what]) => name === 'drawImage' && what === image).length

test('the camera’s picture: one request at a time, always the newest, under the outline, and gone at once or after 1.5 s', () => {
  const page = open()
  const film = withPictures(page)
  page.panel.unmount()
  page.panel.mount(page.root, page.ctx)
  page.now = 10_000
  const { state, tv } = view('meet')
  page.panel.update(tv)
  page.panel.scene(rules.scene())
  const world = rules.world(state, { seats: SEATS, random: mulberry32(1) })
  rules.step(world, { p1: { pressed: false, moreMs: 0, more: [0, 0, 0, 0, 0, 0, 100, 75, ...BODY] } })
  const f = JSON.parse(JSON.stringify(rules.frame(world)))
  const paint = () => { page.calls.length = 0; page.panel.frame(f); page.panel.draw(f, f, 0, f) }
  page.panel.mirror({ n: 1, src: '/a/1' })
  page.panel.mirror({ n: 2, src: '/a/2' })
  page.panel.mirror({ n: 3, src: '/a/3' })
  assert.deepEqual(film.asked(), ['/a/1'])
  const first = film.come('/a/1')
  paint()
  assert.equal(drawnPictures(page, first), 1)
  assert.ok(page.calls.findIndex(([name, what]) => name === 'drawImage' && what === first) < page.calls.findLastIndex(([name]) => name === 'stroke'), 'the outline is over it')
  film.pass(100)
  assert.deepEqual(film.asked().sort(), ['/a/1', '/a/3'], 'the one in between is left out')
  const third = film.come('/a/3')
  paint()
  assert.deepEqual([drawnPictures(page, first), drawnPictures(page, third)], [0, 1])
  page.now += 1_501
  paint()
  assert.equal(drawnPictures(page, third), 0, 'an old one isn’t shown')
  page.panel.mirror({ n: 4, src: '/a/4' })
  const fourth = film.come('/a/4')
  page.panel.mirror({ n: 5, src: '/a/5' })
  film.pass(100)
  const last = film.images.find(({ src }) => src === '/a/5')
  const comes = last.onload
  page.panel.mirror(null)
  assert.deepEqual([last.src, last.onload], ['', null])
  comes() // It was just about to.
  paint()
  assert.equal(drawnPictures(page, fourth), 0)
  assert.equal(page.calls.some(([name, what]) => name === 'drawImage' && what === last), false, 'nor one that was still on its way')
})

test('while the camera is getting ready, whoever sets it up sees themselves, and only what’s still to do beside it', () => {
  const page = open()
  const film = withPictures(page)
  page.panel.unmount()
  page.panel.mount(page.root, page.ctx)
  page.now = 10_000
  page.panel.update(view('camera', { on: false }).tv)
  assert.ok(page.says('Getting the camera ready') && page.says('Pick a phone or iPad'))
  page.panel.mirror({ n: 1, src: '/a/1' })
  film.come('/a/1')
  assert.ok(!page.says('Pick a phone or iPad') && page.says('Lay it on its side under the TV') && page.says('Step back'))
  assert.equal(page.root.querySelectorAll('.pier-film').length, 1)
  film.pass(1_600)
  assert.ok(page.says('Pick a phone or iPad'), 'and without a new one the cards are back')
  page.panel.mirror({ n: 2, src: '/a/2' })
  film.come('/a/2')
  page.panel.mirror(null)
  assert.equal(page.root.querySelectorAll('.pier-film').length, 0)
})

test('nobody seen for 3 s: then where to stand and more light, and the next time it starts with the first line again', () => {
  const later = { jump: ['Stand where the whole', 'More light in front'], arms: ['Your arms and head have', 'More light in front'] }
  for (const moves of ['jump', 'arms']) {
    for (const step of ['meet', 'run']) {
      const page = open()
      const at = {}
      let from = 0
      run(page, step, world => (world.step >= 200 && world.step < 380 ? { sign: 4 } : {}), { more: { moves }, each: world => {
        if (world.step === 201) from = page.now
        for (const text of page.texts) at[text] ??= page.now - from
      } })
      assert.ok(at['Is the phone looking'] < 1_300, `${step}: ${at['Is the phone looking']}`)
      for (const words of later[moves]) assert.ok(Math.abs(at[words] - 3_000) < 100, `${step}, ${words}: ${at[words]}`)
    }
  }
  // Twice for 2 s is not 3 s.
  const page = open()
  const said = new Set()
  run(page, 'run', world => (world.step >= 200 && world.step < 400 && world.step % 100 < 60 ? { sign: 4 } : {}), { each: () => page.texts.forEach(text => said.add(text)) })
  assert.ok(said.has('Is the phone looking') && !said.has('More light in front'))
})

test('turned away in the first part: said and shown, and short under the small mirror', () => {
  const said = new Set()
  const page = open()
  run(page, 'meet', world => (world.step < 60 ? { sign: 10 } : {}), { each: () => page.texts.forEach(text => said.add(text)) })
  assert.ok(said.has('Turn to face') && said.has('the phone'))
  const rest = open()
  run(rest, 'rest', () => ({ sign: 10 }), { each: () => rest.texts.forEach(text => said.add(text)) })
  assert.ok(said.has('Face the phone'))
})

test('meet: a place, each move by its word, and both arms up in a rest', () => {
  const page = open()
  const said = new Set()
  const all = () => page.texts.forEach(text => said.add(text))
  run(page, 'meet', world => {
    if (world.step < 60) return null
    if (world.step < 340) return { sign: [1, 2, 3, 4, 5, 7, 8][Math.floor((world.step - 60) / 40)] }
    return { jump: world.part === 2 && world.inPart === 20, crouch: world.part === 3 ? 100 : 0, side: world.part === 4 ? 90 : 0 }
  }, { each: all })
  for (const words of ['One moment', 'The phone is slow', 'Step back', 'You’re too near', 'Come nearer', 'You’re very small', 'To the middle', 'I can’t see you', 'Too dark',
    'I can’t see your feet', 'I can’t see your head', 'I see you!', 'Your whole body', 'Enough light', 'Good connection', 'Starting…', 'Camera on', 'Jump!', 'Duck!', 'Step to the side!', 'Yes!']) {
    assert.ok(said.has(words), words)
  }
  assert.ok(!said.has('Slow connection'))
  const rest = open()
  said.clear()
  const runs = [{ by: 'p1', camera: true, cleared: 9, of: 9, kinds: [[3, 3], [3, 3], [3, 3]] }, { by: 'p1', camera: true, cleared: 7, of: 9, kinds: [[3, 3], [2, 3], [2, 3]] }]
  run(rest, 'rest', () => ({ arms: 90 }), { more: { runs, shown: true }, each: () => rest.texts.forEach(text => said.add(text)) })
  for (const words of ['7', 'Super jumper!', 'Best run 9', 'Catch your breath', 'Both arms up', 'to run again']) assert.ok(said.has(words), words)
  // With the camera gone nobody sees any arms.
  const away = open()
  said.clear()
  run(away, 'rest', () => ({ arms: 90 }), { more: { runs, shown: true }, told: { lost: true }, each: () => away.texts.forEach(text => said.add(text)) })
  assert.deepEqual(['Catch your breath', 'The camera is away', 'Look at your phones', 'Both arms up'].map(words => said.has(words)), [true, true, true, false])
})

// Where the light over the middle is, from 0 to 1 of the mirror it's in.
const middleOf = page => {
  const [[left, top, right, bottom]] = boxes(page)
  const light = page.calls.find(([name, , y, wide]) => name === 'fillRect' && Math.abs(y - top) < 1 && Math.abs(wide - (bottom - top) * 0.26) < 1)
  return light && (light[1] + light[3] / 2 - left) / (right - left)
}
const arrows = page => page.calls.filter(([name, turn]) => name === 'rotate' && Math.abs(turn) === Math.PI / 2).map(([, turn]) => (turn < 0 ? 'left' : 'right'))

test('the middle: a mark in the mirror before a run and in a rest, and the arrow goes the way the mirror does', () => {
  for (const wide of [75, 133]) {
    for (const [side, way] of [[60, 'left'], [-60, 'right']]) {
      const said = new Set()
      const seen = { asked: 0, counts: 0, after: 0 }
      const page = open()
      run(page, 'run', world => ({ wide, side: world.waited < 60 ? side : 0 }), { each: world => {
        page.texts.forEach(text => said.add(text))
        const isAsked = rules.frame(world)[1][1] === 3
        if (isAsked) assert.deepEqual(arrows(page), [way])
        if (world.clock < 0) assert.ok(Math.abs(middleOf(page) - 0.5) < 0.02, `${middleOf(page)}`)
        else if (world.clock > 0) assert.equal(middleOf(page), undefined, 'not in the run')
        seen[isAsked ? 'asked' : world.clock < 0 ? 'counts' : 'after'] += 1
      } })
      assert.ok(said.has('To the middle') && seen.asked > 50 && seen.counts > 50 && seen.after > 50, JSON.stringify(seen))
      const meet = open()
      run(meet, 'meet', world => ({ wide, side: world.step < 60 ? side : 0 }), { each: world => {
        if (world.sign === 3) assert.deepEqual(arrows(meet), [way])
        assert.ok(Math.abs(middleOf(meet) - 0.5) < 0.02)
      } })
      const rest = open()
      const ways = new Set()
      run(rest, 'rest', world => ({ wide, side: world.step < 400 ? side : 0 }), { each: world => {
        if (world.step > 330 && world.step < 400) { ways.add(arrows(rest).join()); assert.ok(!rest.texts.includes('to run again')) }
        assert.ok(Math.abs(middleOf(rest) - 0.5) < 0.02)
      } })
      assert.deepEqual([...ways], [way])
    }
  }
})

test('the middle of somebody who sits is where they sat, also when that is not in the middle of the picture', () => {
  // Their shoulders are 16 apart around 30 in the camera's picture: 70 in the mirror.
  const sits = lean => BODY.map((value, i) => (i % 2 || value < 0 ? value : value - 20 - lean * 16 * 1.15 / 100))
  const page = open()
  const { state, tv } = view('meet', { moves: 'arms' })
  page.panel.update(tv)
  page.panel.scene({})
  const world = rules.world(state, { seats: SEATS, random: mulberry32(1) })
  for (let i = 0; i < 200; i++) {
    const lean = i < 60 ? 0 : i % 40 < 20 ? 60 : -60
    rules.step(world, { p1: { pressed: false, moreMs: 0, more: [0, lean, 0, 0, 0, 0, 40, 133, ...sits(lean).map(Math.round)] } })
    page.now += 1000 / 30
    const f = JSON.parse(JSON.stringify(rules.frame(world)))
    page.panel.frame(f)
    page.calls.length = 0
    page.panel.draw(f, f, 1, f)
    assert.ok(Math.abs(middleOf(page) - 0.7) < 0.04, `${i}: ${middleOf(page)}`)
  }
})

test('nobody seen: an obstacle never comes as near as the figure, and it is gone soon', () => {
  const sizes = { [LOG]: 660, [BRANCH]: 720, [BARREL]: 304 }
  const shape = { [LOG]: 150, [BRANCH]: 330, [BARREL]: 292 }
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    // How long before it's here they are gone, in steps.
    for (const before of [20, 10, 4]) {
      const page = open()
      const first = rules.world(view('run').state, { seats: SEATS, random: mulberry32(seed) }).things[0]
      const drawnSize = () => Math.max(0, ...page.calls.filter(([name, , , , wide, high]) => name === 'drawImage' && Math.abs(high / wide - shape[first.kind] / sizes[first.kind]) < 1e-6).map(([, , , , wide]) => wide / sizes[first.kind]))
      let nearest = 0
      let last = null
      run(page, 'run', world => (world.clock < first.at - before || world.clock > first.at + 34 ? {} : { sign: 4 }), { seed, each: world => {
        if (world.clock < first.at - 1 || world.clock > first.at + 40) return
        nearest = Math.max(nearest, drawnSize())
        if (drawnSize() > 0) last = world.clock - first.at
      } })
      assert.ok(nearest < 0.93, `kind ${first.kind}, ${before} before: ${nearest}`)
      assert.ok(last === null || last <= Math.max(0, 19 - before), `kind ${first.kind}, ${before} before: still there ${last} after`)
    }
  }
})

test('"Arms and leaning": every move is said and shown sitting, from the first screen to the rest', () => {
  const page = open()
  const said = new Set()
  const all = () => page.texts.forEach(text => said.add(text))
  const runs = [{ by: 'p1', camera: true, cleared: 7, of: 9, kinds: [[3, 3], [2, 3], [2, 3]] }]
  run(page, 'meet', world => (world.step < 60 ? null : world.step < 260 ? { sign: [1, 2, 3, 8][Math.floor((world.step - 60) / 50)] } : {}), { more: { moves: 'arms' }, each: all })
  run(open(), 'rest', () => ({}), { more: { moves: 'arms', runs, shown: true }, each: (_, rest) => rest.texts.forEach(text => said.add(text)) })
  for (const words of ['Move back', 'Come nearer', 'To the middle', 'I can’t see your head', 'Your arms and head', 'Both arms up!', 'Bow down!', 'Lean to the side!', 'Strong arms!', 'Both arms up', 'to run again']) assert.ok(said.has(words), words)
  for (const words of said) assert.doesNotMatch(words, /jump|duck|step/i)
  const before = open()
  before.panel.update(view('camera', { camera: null, moves: 'arms' }).tv)
  for (const words of ['Play from your chair', 'Sit down in front of it']) assert.ok(before.says(words), words)
  assert.ok(!before.says('Step back'))
  before.panel.unmount()
  // The first screen, which stands still on its first move for whoever wants less motion.
  for (const [moves, words] of [['arms', 'Both arms up!'], ['jump', 'Jump!']]) {
    const first = open({ still: true })
    first.panel.update(view('ready', { camera: null, moves }).tv)
    assert.ok(first.texts.includes(words), words)
    first.panel.unmount()
  }
})

test('the mirror: large first, small at the edge of the water while something is on, and beside the words when it stops', () => {
  // Nothing that comes gets further than 794 below 146, and the bar with its flag ends at 670.
  const corners = { 75: [812, 16, 944, 192], 133: [792, 16, 944, 130] }
  const large = { 75: [60, 40, 405, 500], 133: [41, 97, 499, 442] }
  const beside = { 75: [56, 112, 296, 432], 133: [48, 152, 368, 392] }
  for (const wide of [75, 133]) {
    const where = (step, does, more) => {
      const page = open()
      const seen = new Map()
      run(page, step, does, { more, each: world => {
        const key = step === 'meet' ? (world.part < 2 ? 'large' : world.sign ? 'beside' : 'corner') : world.still ? 'beside' : 'corner'
        for (const box of boxes(page)) seen.set(key, (seen.get(key) ?? new Set()).add(box.join()))
      } })
      return Object.fromEntries([...seen].map(([key, all]) => [key, [...all]]))
    }
    const away = world => (world.step > 250 && world.step < 330 ? { wide, sign: 4 } : { wide })
    const [first, corner, stop] = [large[wide].join(), corners[wide].join(), beside[wide].join()]
    assert.deepEqual(where('meet', away), { large: [first], corner: [corner], beside: [stop] })
    assert.deepEqual(where('run', away), { corner: [corner], beside: [stop] })
    assert.deepEqual(where('rest', away), { corner: [corner] })
  }
  // A very wide or a very narrow picture has its own shape, in the same corner.
  for (const [wide, box] of [[56, '845,16,944,192'], [178, '792,16,944,101']]) {
    const page = open()
    run(page, 'rest', () => ({ wide }), { each: () => assert.deepEqual([...new Set(boxes(page).map(String))], [box]) })
  }
  // By thumb there is no camera, and so no mirror.
  const page = open()
  run(page, 'run', () => ({}), { more: { camera: null, on: false, thumb: 'p1' }, each: () => assert.deepEqual(boxes(page), []) })
})

test('the mirror is a mirror: an arm out on the left of the camera’s picture is out on the right of the TV, and nobody is a dim outline', () => {
  const page = open()
  page.panel.update(view('run').tv)
  page.panel.scene({})
  const f = mirror => [2, [400, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 99, 1], [], mirror]
  const dots = () => page.calls.filter(([name, x, , , from, to]) => name === 'arc' && x >= 812 && from === 0 && to === FULL).map(([, x, y]) => [x, y])
  page.panel.draw(f([75, ...BODY]), f([75, ...BODY]), 0, f([75, ...BODY]))
  const seen = dots()
  assert.equal(seen.length, 13)
  assert.ok(seen.some(([x, y]) => Math.abs(x - (812 + 132 * 0.8)) < 0.01 && Math.abs(y - (16 + 176 * 0.36)) < 0.01), JSON.stringify(seen))
  // A joint that isn't seen has no dot, and the lines to it aren't there.
  page.calls.length = 0
  page.now += 33
  const cut = [...BODY.slice(0, 22), -1, -1, -1, -1]
  page.panel.draw(f([75, ...cut]), f([75, ...cut]), 0, f([75, ...cut]))
  assert.equal(dots().length, 11)
  for (const mirror of [[75], []]) {
    page.calls.length = 0
    page.panel.draw(f(mirror), f(mirror), 0, f(mirror))
    assert.equal(dots().length, 1, 'only the head of the dim one')
  }
  assert.doesNotThrow(() => page.panel.draw(f([]).slice(0, 4), f([]).slice(0, 4), 0))
})

test('the checks say what is so: feet that stay out of the picture, and a line with gaps', () => {
  const page = open()
  const said = new Set()
  run(page, 'meet', world => (world.step > 5 && world.step < 25 ? null : { sign: 7 }), { each: ({ part, step }) => { if (part === 1 && step < 250) page.texts.forEach(text => said.add(text)) } })
  assert.ok(!said.has('Your whole body'))
  const slow = open()
  const words = new Set()
  run(slow, 'meet', world => (world.step > 5 && world.step < 25 ? null : {}), { each: () => slow.texts.forEach(text => words.add(text)) })
  assert.ok(words.has('Slow connection'))
})

test('while the cameras are switched the TV blames neither the line nor whoever plays', () => {
  const silent = world => (world.step > 200 && world.step < 400 ? null : {})
  const said = new Set()
  const page = open()
  run(page, 'run', silent, { more: { turning: true }, each: () => page.texts.forEach(text => said.add(text)) })
  assert.ok(said.has('Switching') && said.has('One moment'))
  const meet = open()
  run(meet, 'meet', world => (world.step > 5 && world.step < 25 ? null : {}), { more: { turning: true }, each: () => meet.texts.forEach(text => said.add(text)) })
  for (const words of ['The phone is slow', 'Slow phone', 'Slow connection']) assert.ok(!said.has(words), words)
})

test('the TV waits a moment for the first word after a switch, and not for ever for its end', () => {
  const page = open()
  const said = new Set()
  const { tv } = view('run')
  const f = n => [2, [100 + n, 9, 0, 0, 0, 0, 0, 9], [0, 0, 0, 0, 0, 0, 99, 1], [], []]
  const paint = n => { page.texts.length = 0; page.panel.draw(f(n), f(n), 0, f(n)); page.texts.forEach(text => said.add(text)) }
  page.now = 10_000
  page.panel.update({ ...tv, turning: true })
  page.panel.scene({})
  page.panel.update(tv)
  page.now += 2_000
  paint(1)
  assert.ok(said.has('Switching') && !said.has('The phone is slow'))
  page.now += 600
  paint(2)
  assert.ok(said.has('The phone is slow'))
  said.clear()
  const other = open()
  other.now = 10_000
  other.panel.update({ ...tv, turning: true })
  other.panel.scene({})
  other.now += 21_000
  other.panel.draw(f(1), f(1), 0, f(1))
  assert.ok(other.texts.includes('The phone is slow'))
})

test('nothing of the picture stays when the panel goes', () => {
  const page = open()
  const pictures = withPictures(page)
  page.panel.unmount()
  page.panel.mount(page.root, page.ctx)
  page.now = 10_000
  page.panel.update(view('camera', { camera: 'p1' }).tv)
  page.panel.mirror({ n: 1, src: '/mirror/a/1' })
  const image = pictures.images.find(({ src }) => src)
  assert.ok(image.onload)
  const { length } = pictures.images
  page.panel.unmount()
  assert.deepEqual([image.onload, image.onerror, pictures.images.length], [null, null, length])
  assert.doesNotThrow(() => page.panel.mirror({ n: 2, src: '/mirror/a/2' }))
})

test('a rest after a run that was skipped has no numbers to show, and that is fine', () => {
  const page = open()
  assert.doesNotThrow(() => run(page, 'rest', () => ({})))
})

test('before a run: the moves, the three pictures, getting ready, and the camera off', () => {
  const page = open()
  const cover = () => page.root.querySelector('.pier-cover')
  page.panel.update(view('ready').tv)
  assert.ok(cover().hidden)
  page.panel.update(view('camera', { camera: null }).tv)
  assert.ok(!cover().hidden)
  for (const words of ['Pick a phone or iPad', 'Lay it on its side under the TV, screen facing you', 'Step back', 'or play with your thumb']) assert.ok(page.says(words), words)
  // The code to come in with, for as long as nobody is the camera.
  assert.ok(!page.says('Scan this'), 'nobody can come in')
  page.ctx.joinCode = () => ({ letters: 'ABCD', picture: page.ctx.el('canvas', 'join-code') })
  page.panel.update(view('camera', { camera: null }).tv)
  for (const words of ['Another phone or iPad?', 'Scan this', 'or type ABCD', 'Step back']) assert.ok(page.says(words), words)
  page.panel.update(view('camera', { on: false }).tv)
  assert.ok(!page.says('Scan this'))
  assert.ok(page.says('Getting the camera ready'))
  assert.ok(!page.says('or play with your thumb'), 'a thumb is refused now')
  page.panel.update(view('camera', { camera: null, off: true }).tv)
  assert.ok(page.says('The camera is off') && !page.says('Getting the camera ready'))
  page.panel.update(view('run').tv)
  assert.ok(cover().hidden)
})

test('"left" and "right" are never said, on no screen and no phone', async () => {
  const { readFileSync } = await import('node:fs')
  for (const file of ['screen.js', 'phone.js', 'rules.mjs', 'game.json']) {
    const texts = readFileSync(new URL(file, folder), 'utf8').replace(/(^|\s)\/\/.*$/gm, '').match(/(['"`])[^'"`\n]*\1/g) ?? []
    // A sentence has a space in it. A name of a field or of a style has none.
    for (const text of texts) assert.doesNotMatch(text, /\b(left|right)\b.* |.* \b(left|right)\b/i, `${file}: ${text}`)
  }
})

test('the TV through a real game by thumb: the views and frames as the room gives them', async () => {
  const t = await startTable({ folder, players: 8 })
  const page = open()
  page.show(t)
  t.act('p5', 'thumb')
  page.show(t)
  let before = null
  playLiveRound(t, () => ({ x: 0.5, y: 0.5, down: false }), {
    onStep(tick, round) {
      page.now += 33
      if (tick === 300) { t.leave('p1'); page.show(t) }
      const { f, s } = JSON.parse((before === null ? round.scene() : round.frame(tick - 1)).json)
      if (s) page.panel.scene(s)
      page.panel.frame(f)
      page.panel.draw(before ?? f, f, 0.3, f)
      before = f
    },
  })
  page.show(t)
  assert.equal(t.state().step, 'rest')
  page.panel.unmount()
})
