// The TV's part on a pretend page: every state and sign draws, says the right words, sounds once, and never draws more
// than an old TV can. How it looks is for real pages.

import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveRound } from '../../live/play.mjs'
import { pretendTv } from '../../pretend-tv.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const folder = new URL('.', import.meta.url)
const SEATS = [{ id: 'p1', colorSlot: 3, avatar: 'crab', little: false, away: false }]
const { LOG, BRANCH, BARREL } = rules

function open({ still = false } = {}) {
  const page = pretendTv('pier', folder)
  page.sounds = []
  page.panel.unmount()
  page.root.replaceChildren()
  Object.assign(page.ctx, { reducedMotion: still, sound: name => page.sounds.push(name) })
  page.panel.mount(page.root, page.ctx)
  return page
}

const view = (step, more = {}) => {
  const state = { ...rules.start({ seats: SEATS, options: { moves: 'jump', speed: 'fast' }, now: 0 }).state, step, camera: 'p1', on: true, run: 1, breathMs: 10_000, ...more }
  return { state, tv: rules.tv(state, { seats: SEATS }) }
}

// A live step on the TV, with a body that `does` something at each step. Every frame is one the server would send.
function run(page, step, does, { more = {}, seed = 1, each = () => {} } = {}) {
  const { state, tv } = view(step, more)
  page.panel.update(tv)
  page.panel.scene(rules.scene())
  const world = rules.world(state, { seats: SEATS, random: mulberry32(seed) })
  let before = null
  while (rules.over(world) === null) {
    const pose = does(world)
    rules.step(world, { p1: pose === null ? { more: null, moreMs: null } : { pressed: Boolean(pose.jump), moreMs: 0, more: [pose.sign ?? 0, pose.side ?? 0, pose.crouch ?? 0, 0, pose.arms ?? 0, pose.arms ?? 0, 100] } })
    page.now += 1000 / 30
    const f = JSON.parse(JSON.stringify(rules.frame(world)))
    page.panel.frame(f)
    page.texts.length = 0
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
    assert.equal(page.sounds.filter(name => name === 'good' || name === 'gold').length, world.cleared)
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

test('what the TV says when something is wrong, one big thing at a time', () => {
  for (const [sign, words] of [[1, 'Step back'], [4, 'Where are you?'], [5, 'More light, please']]) {
    const page = open()
    const said = new Set()
    run(page, 'run', world => (world.step > 200 && world.step < 400 ? { sign } : {}), { each: ({ still }) => { if (still) page.texts.forEach(text => said.add(text)) } })
    // Words are drawn once and kept, so they are only seen the first time.
    assert.ok(said.has(words), `${sign}: ${[...said]}`)
    assert.ok(said.has('There you are!'), 'and when they are back')
  }
})

test('meet: a place, each move by its word, and both arms up in a rest', () => {
  const page = open()
  const said = new Set()
  const all = () => page.texts.forEach(text => said.add(text))
  run(page, 'meet', world => {
    if (world.step < 60) return null
    if (world.step < 260) return { sign: [1, 2, 3, 5][Math.floor((world.step - 60) / 50)] }
    return { jump: world.part === 2 && world.inPart === 20, crouch: world.part === 3 ? 100 : 0, side: world.part === 4 ? 90 : 0 }
  }, { each: all })
  for (const words of ['Where are you?', 'Step back', 'Come nearer', 'Step to the middle', 'More light, please', 'It\u2019s you!', 'Jump!', 'Duck!', 'Step to the side!', 'Yes!']) {
    assert.ok(said.has(words), words)
  }
  const rest = open()
  said.clear()
  const runs = [{ by: 'p1', camera: true, cleared: 9, of: 9, kinds: [[3, 3], [3, 3], [3, 3]] }, { by: 'p1', camera: true, cleared: 7, of: 9, kinds: [[3, 3], [2, 3], [2, 3]] }]
  run(rest, 'rest', () => ({ arms: 90 }), { more: { runs, shown: true }, each: () => rest.texts.forEach(text => said.add(text)) })
  for (const words of ['7', 'Super jumper!', 'Best run 9', 'Catch your breath', 'Both arms up', 'to run again']) assert.ok(said.has(words), words)
})

test('"Arms and leaning": every move is said and shown sitting, from the first screen to the rest', () => {
  const page = open()
  const said = new Set()
  const all = () => page.texts.forEach(text => said.add(text))
  const runs = [{ by: 'p1', camera: true, cleared: 7, of: 9, kinds: [[3, 3], [2, 3], [2, 3]] }]
  run(page, 'meet', world => (world.step < 60 ? null : world.step < 260 ? { sign: [1, 2, 3, 5][Math.floor((world.step - 60) / 50)] } : {}), { more: { moves: 'arms' }, each: all })
  run(open(), 'rest', () => ({}), { more: { moves: 'arms', runs, shown: true }, each: (_, rest) => rest.texts.forEach(text => said.add(text)) })
  for (const words of ['Move back', 'Come nearer', 'Move to the middle', 'Both arms up!', 'Bow down!', 'Lean to the side!', 'Strong arms!', 'Both arms up', 'to run again']) assert.ok(said.has(words), words)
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
  for (const words of ['Pick a phone or iPad', 'Stand it up under the TV, screen facing you', 'Step back', 'or play with your thumb']) assert.ok(page.says(words), words)
  page.panel.update(view('camera', { on: false }).tv)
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
