// Crab Freeze on the test bench: whoever dances while it sleeps gets mangoes, whoever moves while it looks loses one, and
// nobody is judged by a picture from before, or by none. Who counts as still is in still.test.mjs.

import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { dancer, isAsleep } from './bot.test.mjs'
import * as crab from './rules.mjs'

const { CHEER, DEEP, FREE_MS, HEAP, LOOK, NAP, STOMP, WAKE, WAKE_MS, YAWN, planSleep } = crab
const folder = new URL('.', import.meta.url)
const swing = (ms, speed) => Math.sin(ms / speed)
const dance = (ms, x = 480) => ({ left: [x - 80, 230 + swing(ms, 190) * 90], right: [x + 80, 230 + swing(ms, 190) * 90] })

// One round, with a look inside. a and b: ({ ms, phase, plan, round }) => how they stand, null for nobody, undefined for no
// news from the phone. `ms` is when the picture is taken, and it gets there `age` later.
function play({ people = 1, a, b = null, seed = 1, age = 100, torso = 21, thumb = null, onStep = () => {} }) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = crab.start({ seats, options: { people: people === 2 ? 'two' : 'one' }, now: 0 })
  const random = mulberry32(seed)
  const world = crab.world({ ...state, step: 'play', camera: thumb ? null : 'p1', thumb: thumb ? 'p1' : null, on: true, round: 1 }, { seats, random })
  const camera = newCamera({ count: people, torso, age })
  const { round } = world
  const { plan } = round
  let news = null
  let newsAt = 0
  while (crab.over(world) === null) {
    const ms = world.clock * STEP_MS - (thumb ? 0 : age)
    const phase = plan.find(({ to }) => ms < to) ?? plan.at(-1)
    const now = { ms, phase, plan, round }
    if (thumb) crab.step(world, { p1: { x: 0, y: 0, pressed: false, ...thumb(now) } }, random)
    else {
      const hows = [a(now), b?.(now) ?? null]
      if (hows[0] !== undefined) [news, newsAt] = [camera(...hows), world.step]
      crab.step(world, { p1: { more: news, moreMs: (world.step - newsAt) * STEP_MS, pressed: false } }, random)
    }
    onStep(round, world, phase)
  }
  return { round, plan, ...crab.over(world).result, crab: world }
}
const still = () => ({})
const good = (x = 480) => ({ ms, phase }) => (isAsleep(phase.kind) ? dance(ms, x) : {})
const SEEDS = [1, 2, 3, 4, 5]

test('its sleep: other lengths every time, always the whole warning, and a dream only later', () => {
  let dreams = 0
  const naps = new Set()
  for (let seed = 1; seed <= 400; seed++) {
    const plan = planSleep(mulberry32(seed))
    assert.equal(plan[0].from, 0)
    assert.equal(plan.at(-1).to, 75_000)
    plan.forEach((phase, i) => {
      const { kind, from, to, dream, invite } = phase
      if (i > 0) assert.equal(from, plan[i - 1].to)
      if (kind === LOOK) assert.ok(plan[i - 1].kind === WAKE && !plan[i - 1].dream && to - from >= 2_300 && to - from <= 3_600)
      if (kind === WAKE) assert.equal(to - from, WAKE_MS)
      if (kind === NAP) { assert.ok(to - from >= 2_600, `${to - from}`); naps.add(Math.round((to - from) / 100)) }
      if (dream) { dreams += 1; assert.ok(from > 20_000 && plan[i + 1].kind === NAP) }
      if (invite) assert.ok(kind === NAP && from > 0 && invite.to - invite.from > 1_800 && invite.to <= to)
    })
    assert.ok(plan.some(({ invite }) => invite), `${seed}: no invitation`)
    assert.deepEqual(plan.slice(-4).map(({ kind }) => kind), [DEEP, WAKE, LOOK, CHEER])
  }
  assert.ok(dreams > 200 && dreams < 400, `${dreams}`)
  assert.ok(naps.size > 30, `${naps.size}`)
})

test('the TV hears nothing of a dream before it is over', () => {
  const said = { true: new Set(), false: new Set() }
  for (const seed of [1, 2, 3]) play({ seed, a: still, onStep(round, world, { kind }) {
    const phase = round.plan.find(({ to }) => round.at < to)
    if (kind === WAKE && phase?.kind === WAKE) said[Boolean(phase.dream)].add(JSON.stringify(crab.frame(world)[4].toSpliced(1, 1)))
  } })
  assert.ok(said.true.size > 0)
  for (const numbers of said.true) assert.ok(said.false.has(numbers), numbers)
})

test('who dances and freezes gets many and is never caught, near, far, on a chair and with late pictures', t => {
  for (const [name, how] of Object.entries({
    near: { torso: 32 }, 'a small child far away': { torso: 11 }, late: { age: 500 },
    'on a chair': { a: now => ({ ...good()(now), sits: true }) },
  })) {
    const all = SEEDS.map(seed => play({ a: good(), ...how, seed }))
    t.diagnostic(`${name}: ${all.map(({ score }) => score).join(' ')}`)
    assert.ok(all.every(({ caught }) => caught === 0), name)
    assert.ok(all.every(({ score, golds }) => score > 30 && golds === 1), name)
  }
})

test('who dances on is caught at every look, loses one mango each time, never goes under zero and plays on', () => {
  for (const seed of SEEDS) {
    let before = 0
    let caught = 0
    const { round, plan } = play({ seed, a: ({ ms }) => dance(ms), onStep(round) {
      const [one] = round.each
      assert.ok(one.mangoes >= 0)
      assert.equal(round.heap + one.mangoes, HEAP[1])
      if (one.caught > caught) assert.equal(one.mangoes, Math.max(0, before - 1))
      ;[before, caught] = [one.mangoes, one.caught]
    } })
    assert.equal(round.each[0].caught, plan.filter(({ kind }) => kind === LOOK).length)
    assert.equal(round.each[0].golds, 0)
    assert.ok(round.each[0].mangoes > 3)
  }
  // Moving only when it looks: there's nothing to lose, and nothing breaks.
  const { score, caught } = play({ a: ({ ms, phase }) => (phase.kind === LOOK ? dance(ms) : {}) })
  assert.ok(caught > 3)
  assert.equal(score, 0)
})

test('what is danced until 0.5 s after its eyes open is free, however late the picture comes', () => {
  for (const age of [100, 250, 500]) for (const seed of SEEDS) {
    const { caught, plan } = play({ seed, age, a({ ms, phase }) {
      if (phase.kind === LOOK && ms >= phase.from + FREE_MS) return dance(phase.from + FREE_MS) // From there on like a stone.
      return dance(ms)
    } })
    assert.equal(caught, 0, `${age} ms late`)
    assert.ok(plan.length > 0)
  }
})

test('nobody is judged without a picture, by one missed picture, or right after coming back', () => {
  for (const [name, a] of Object.entries({
    'the phone is quiet while it looks': ({ ms, phase }) => (phase.kind === LOOK ? undefined : dance(ms)),
    'they are gone while it looks': ({ ms, phase }) => (phase.kind === LOOK ? null : dance(ms)),
    'they come back into the picture': ({ ms, phase: { kind, from } }) => (kind !== LOOK ? dance(ms) : ms < from + 700 ? null : { side: Math.max(0, 1 - (ms - from - 700) / 450) }),
  })) {
    const { caught, golds } = play({ a })
    assert.equal(caught, 0, name)
    if (!name.includes('come')) assert.equal(golds, 0, `${name}: nothing for standing still either`)
  }
  // Every third picture without them: whoever stands still is safe, whoever dances is seen all the same.
  let n = 0
  const gaps = how => now => (n++ % 6 < 2 ? null : how(now))
  assert.equal(play({ a: gaps(good()) }).caught, 0)
  assert.ok(play({ a: gaps(({ ms }) => dance(ms)) }).caught > 3)
})

test('a funny pose is worth one, and standing quite normally costs nothing', () => {
  const posing = play({ a: ({ ms, phase }) => (isAsleep(phase.kind) ? dance(ms) : { left: 'up', right: [600, 250] }) })
  const plain = play({ a: good() })
  assert.equal(posing.round.each[0].poses, posing.plan.filter(({ kind, last }) => kind === LOOK && !last).length)
  assert.equal(plain.round.each[0].poses, 0)
  assert.equal(plain.caught + posing.caught, 0)
})

test('“Wave!” is an invitation: two more for whoever does, nothing for the others, and no stomping without legs', () => {
  const asked = new Set()
  let [did, invited] = [0, 0]
  for (let seed = 1; seed <= 12; seed++) {
    const bot = dancer(480, { late: 200 })
    const a = ({ ms, round }) => bot({ ms, clock: 1, still: false, show: [round.plan.find(({ to }) => round.at < to)?.kind ?? CHEER, 0, 0, round.invite?.move ?? 0] })
    const { round, plan } = play({ seed, a, onStep: ({ invite }) => { if (invite) asked.add(invite.move) } })
    did += round.each[0].invites
    invited += plan.filter(({ invite }) => invite).length
    const sits = play({ seed, a: () => ({ sits: true }), onStep: ({ invite }) => assert.notEqual(invite?.move, STOMP) })
    assert.equal(sits.round.each[0].invites, 0)
    assert.equal(sits.score, 3, 'only the golden one')
  }
  assert.deepEqual([...asked].sort(), [1, 2, 3])
  assert.ok(did / invited > 0.9, `${did} of ${invited}`)
})

test('two: one heap, a basket each, and only the one who moved loses a mango', () => {
  for (const seed of SEEDS) {
    const [left, right] = CENTRES[2]
    let before = [0, 0]
    let times = 0
    const { each, round, score } = play({ people: 2, seed, a: good(left), b: ({ ms }) => dance(ms, right), onStep(round) {
      const now = round.each.map(({ mangoes }) => mangoes)
      assert.equal(round.heap + now[0] + now[1], HEAP[2])
      if (round.each[1].caught > times) { times += 1; assert.ok(now[0] >= before[0], 'the still one keeps all') }
      before = now
    } })
    assert.deepEqual(round.each.map(({ caught }) => caught > 3), [false, true])
    assert.equal(round.each[0].caught, 0)
    assert.ok(each[0] > each[1])
    assert.equal(score, each[0] + each[1])
  }
  const both = play({ people: 2, a: ({ ms }) => dance(ms, 270), b: ({ ms }) => dance(ms, 690) })
  assert.ok(both.round.each.every(({ caught }) => caught > 3), 'and both when both moved')
})

test('whoever laughs with the crab when the other one is caught is not caught for it', () => {
  let laughs = null
  const { round } = play({
    people: 2,
    a: ({ ms }) => dance(ms, 270),
    b({ ms, phase, round }) {
      if (isAsleep(phase.kind)) { laughs = null; return dance(ms, 690) }
      if (round.each[0].caughtIn === phase.from) laughs ??= ms + 300
      return laughs !== null && ms >= laughs ? dance(ms, 690) : {}
    },
  })
  assert.ok(round.each[0].caught > 3)
  assert.equal(round.each[1].caught, 0)
})

test('one of two leaves in the middle: the other plays on, and the leaver keeps what is in the basket', () => {
  const { each, round } = play({ people: 2, a: good(270), b: now => (now.ms > 30_000 ? null : good(690)(now)) })
  assert.ok(each[0] > 30 && each[1] > 3, `${each}`)
  assert.equal(round.each[1].caught + round.each[0].caught, 0)
  assert.equal(round.each[1].golds, 0)
})

test('all the mangoes: the crab stares for 3 s, and the round is over', () => {
  let emptyAt = null
  const { empty, golds, round, crab: world } = play({ a: good(), onStep(round) {
    if (round.at > 30_000 && round.at < 30_040) { round.each[0].mangoes += round.heap - 1; round.heap = 1 }
    if (round.heap === 0) emptyAt ??= round.at
  } })
  assert.ok(empty)
  assert.equal(golds, 1)
  assert.ok(emptyAt < 45_000 && Math.abs(round.at - emptyAt - 3_000) < 60, `${emptyAt} ${round.at}`)
  assert.equal(world.end, 'done')
})

test('a thumb: wiggle and let go. Holding it down while it looks is moving', () => {
  const wiggle = ms => ({ x: swing(ms, 140) * 0.7 })
  const well = play({ thumb: ({ ms, phase }) => (isAsleep(phase.kind) ? wiggle(ms) : {}) })
  assert.equal(well.caught, 0)
  assert.ok(well.score > 30, `${well.score}`)
  const slow = play({ thumb: ({ ms, phase }) => (phase.kind === LOOK && ms > phase.from + 450 ? {} : wiggle(ms)) })
  assert.equal(slow.caught, 0)
  assert.ok(play({ thumb: () => ({ x: 0.6 }) }).caught > 3)
  assert.ok(play({ thumb: ({ ms }) => wiggle(ms) }).caught > 3)
})

test('the line about a round is true', () => {
  const { state } = crab.start({ seats: [], options: { people: 'one' }, now: 0 })
  const line = (...results) => crab.tv({ ...state, step: 'rest', shown: true, results: results.map(one => ({ caught: 0, golds: 0, empty: false, each: [one.score, 0], ...one })) }, { seats: [] }).line
  assert.match(line({ score: 0, caught: 2 }), /Dance while/)
  assert.match(line({ score: 60, empty: true }), /Every single/)
  assert.match(line({ score: 20, caught: 1 }, { score: 21, caught: 1 }), /best one yet/)
  assert.match(line({ score: 20 }), /never caught/)
  assert.match(line({ score: 20, caught: 1 }), /only once/)
  assert.match(line({ score: 20, caught: 3 }), /3 times/)
  assert.doesNotMatch(line({ score: 20 }, { score: 12, caught: 2 }), /best|never/)
})

test('a whole game through the room, up to the results', async () => {
  const t = await startTable({ folder, players: 2 })
  openCamera(t)
  const rounds = playBody(t, { a: helloThen(dancer(480)) }).filter(({ result }) => result)
  assert.equal(rounds.length, 6)
  assert.ok(rounds.every(({ result }) => result.score > 30 && result.caught === 0), JSON.stringify(rounds.map(({ result }) => result)))
  assert.match(t.view().moment.title, /^Best: \d+ mangoes!$/)
})

test('the TV says when to dance and when to freeze, and never draws more than an old TV can', async t => {
  for (const [people, late, reduced] of [['two', 2_900, false], ['one', 450, true]]) {
    const table = await startTable({ folder, players: 2, options: { people } })
    const page = await pretendBodyTv(folder, { still: reduced })
    const said = new Set()
    let most = 0
    page.paint(table)
    openCamera(table)
    playBodyRound(table, { a: still, b: still })
    const count = people === 'two' ? 2 : 1
    const places = CENTRES[count]
    playBodyRound(table, {
      a: dancer(places[0], { late }), b: count === 2 ? dancer(places[1]) : null, seed: 3,
      onStep(numbers) { page.paint(table, numbers); page.texts.forEach(text => said.add(text)); most = Math.max(most, page.draws) },
    })
    t.diagnostic(`${people}: at most ${most} calls in one picture`)
    assert.ok(most < 1_500, `${most}`)
    for (const words of ['Dance!', 'Shh…', 'Freeze!', 'Double mangoes!', 'Golden mango!', ...(count === 2 ? ['Got one!', '-1'] : ['Phew!'])]) assert.ok(said.has(words), `${people}: ${words}`)
    const heard = name => page.sounds.filter(one => one === name).length
    assert.ok(heard('snore') > 15 && heard('wake') >= heard('freeze') && heard('freeze') >= 6 && heard('pop') > 15)
    assert.equal(heard('laugh') > 0, count === 2)
  }
})

test('a TV that is switched on in the middle draws at once and tells nothing twice', async () => {
  const table = await startTable({ folder, players: 1 })
  const page = await pretendBodyTv(folder)
  openCamera(table)
  playBodyRound(table, { a: still })
  playBodyRound(table, { a: dancer(480), onStep(numbers, tick) {
    if (tick < 900) return
    page.paint(table, numbers)
    if (tick === 900) assert.ok(!page.sounds.some(name => ['pop', 'gold', 'good', 'laugh'].includes(name)), `${page.sounds}`)
  } })
  assert.ok(page.sounds.includes('pop'))
  assert.equal(YAWN, 4)
})
