// Bubble Pop with made-up people: whole rounds on the test bench, and single moments with bubbles put where they're needed.

import assert from 'node:assert/strict'
import test from 'node:test'
import { CENTRES } from '../../body/body.mjs'
import { startTable } from '../../table.mjs'
import { helloThen, newCamera, openCamera, playBody, playBodyRound, pretendBodyTv } from '../../test-body.mjs'
import bot from './bot.test.mjs'
import * as rules from './rules.mjs'

const { BUBBLE, GOLDEN, JELLY, TINGLE_MS } = rules
const folder = new URL('.', import.meta.url)
const stand = () => ({})
const two = { people: 'two' }

async function table(options = {}, { players = 2, ...more } = {}) {
  const t = await startTable({ folder, players, options, ...more })
  openCamera(t)
  playBodyRound(t, { a: stand, b: stand })
  return t
}
const listsOf = (numbers, size) => Array.from({ length: numbers.length / size }, (_, i) => numbers.slice(i * size, (i + 1) * size))

// A round that has begun, with only these bubbles and no new ones. `go(how, age)` is one step with
// somebody who stands like that in a picture so many ms old. With null no picture comes.
function moment(...bubbles) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = rules.start({ seats, options: { people: 'one' }, now: 0 })
  const world = rules.world({ ...state, step: 'play', camera: 'p1', on: true }, { seats, random: () => 0.5 })
  const camera = newCamera()
  const go = (how, age = 60) => {
    rules.step(world, { p1: how && { more: camera(how).with(1, age), moreMs: 0, pressed: false } }, () => 0.5)
    return world.round
  }
  while (world.clock < 1) go({})
  world.round.nextAt = Infinity
  // As if they had been there for a while.
  const put = (...more) => {
    world.round.bubbles = more.map(([kind, x, y, r = 40, speed = 0], n) => (
      { n: 100 + world.step + n, kind, x, y, r, speed, sways: 0, drift: 0, from: -Infinity, slips: 0, first: null, trail: [{ at: world.round.at - 900, x, y: y + speed * 0.9, r }, { at: world.round.at, x, y, r }] }))
  }
  put(...bubbles)
  return { go, put, round: world.round }
}

// Enough of a world for `frame`.
const worldOf = round => ({ kind: 'play', clock: 1, still: false, round, crowd: { by: 'thumb', people: [], shaky: 0 } })

// ---------------------------------------------------------------- what pops

test('hands pop them, and so do a foot and a head', () => {
  for (const [what, x, y, how] of [
    ['the left hand', 300, 200, { left: [310, 190] }], ['the right hand', 660, 200, { right: [650, 190] }],
    ['a foot', 380, 500, { side: -0.2 }], ['the head', 480 + 95, 143, { lean: 0.6 }],
  ]) {
    const { go, round } = moment([BUBBLE, x, y])
    go({})
    assert.deepEqual(round.each, [0, 0], `${what}: not yet`)
    for (let n = 0; n < 3; n++) go(how)
    assert.deepEqual(round.each, [1, 0], what)
    assert.equal(round.bubbles.length, 0)
  }
})

test('a quick hand pops what it swept through on its way', () => {
  const { go, round } = moment([BUBBLE, 680, 200])
  go({ right: [680, 340] })
  assert.equal(round.each[0], 0)
  go({ right: [680, 60] })
  assert.equal(round.each[0], 1)
})

test('a golden one counts three', () => {
  const { go, round } = moment([GOLDEN, 660, 200])
  go({ right: [660, 200] })
  assert.deepEqual([round.each, round.golden], [[3, 0], 1])
})

test('a jellyfish only tingles: that hand pops nothing for 1.5 s, and the other one does', () => {
  const { go, put, round } = moment([JELLY, 660, 200])
  const reach = { left: [300, 200], right: [660, 200] }
  go(reach)
  assert.deepEqual([round.each[0], round.bubbles.length], [0, 1], 'it swims on')
  assert.deepEqual(rules.frame(worldOf(round))[4][1], [0, 1])
  put([BUBBLE, 660, 200], [BUBBLE, 300, 200])
  go(reach)
  assert.equal(round.each[0], 1, 'only the left one')
  const steps = Math.round(TINGLE_MS / 1000 * 30)
  for (let n = 2; n < steps; n++) go(reach)
  assert.equal(round.each[0], 1)
  // The picture has to be from after it, too.
  for (let n = 0; n < 4; n++) go(reach)
  assert.equal(round.each[0], 2, 'and then it pops again')
})

test('a foot and a head feel nothing of a jellyfish', () => {
  const { go, round } = moment([JELLY, 380, 500], [JELLY, 575, 143])
  for (let n = 0; n < 3; n++) go({ side: -0.2, lean: 0.6 })
  assert.deepEqual(round.tingles, [[-Infinity, -Infinity]])
})

test('nothing passes through somebody: it slides around them, on the side it is on', () => {
  for (const x of [455, 505]) {
    const { go, round } = moment([BUBBLE, x, 530, 50, 158])
    let nearest = Infinity
    let end = x
    for (let n = 0; n < 90; n++) {
      // Arms up and feet far away, so that nothing pops it.
      go({ left: [330, 60], right: [630, 60], sits: true })
      if (round.bubbles.length === 0) break
      end = round.bubbles[0].x
      const { y } = round.bubbles[0]
      if (y > 205 && y < 330) nearest = Math.min(nearest, Math.abs(end - 480))
    }
    assert.ok(nearest >= 50 + 45, `${nearest}`)
    assert.equal(Math.sign(end - 480), Math.sign(x - 480))
  }
})

const toLine = ([x, y], [ax, ay], [bx, by]) => {
  const share = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
  return Math.hypot(x - ax - (bx - ax) * share, y - ay - (by - ay) * share)
}

test('a bubble bumps off an arm that is held out, and off a leg', () => {
  // Their arm goes from [526, 205] over the elbow at [616, 215] to the hand.
  const arm = moment()
  const out = { sits: true, left: [330, 60], right: [678, 205] }
  for (let n = 0; n < 3; n++) arm.go(out)
  arm.put([BUBBLE, 574, 290, 32, 158])
  let nearest = Infinity
  let last = null
  for (let n = 0; n < 60 && arm.round.bubbles.length > 0; n++) {
    arm.go(out)
    if (arm.round.bubbles.length === 0) break
    last = [arm.round.bubbles[0].x, arm.round.bubbles[0].y]
    nearest = Math.min(nearest, toLine(last, [526, 205], [616, 215]), toLine(last, [616, 215], [678, 205]))
  }
  assert.ok(nearest > 32, `${nearest}`)
  assert.ok(last[0] > 600 && arm.round.each[0] === 1, 'along it to the hand, where it pops')

  const leg = moment([BUBBLE, 415, 440, 30, 100])
  for (let n = 0; n < 6; n++) leg.go({ left: [330, 60] })
  assert.ok(leg.round.bubbles[0].x < 412 && leg.round.each[0] === 0, `${leg.round.bubbles[0].x}`)
})

test('nothing is held up for ever, not even a jellyfish under two arms', () => {
  const { go, round } = moment([JELLY, 730, 330, 40, 158])
  for (let n = 0; n < 6 * 30; n++) go({ sits: true, left: [770, 250], right: [690, 250] })
  assert.equal(round.bubbles.length, 0)
})

// ---------------------------------------------------------------- a picture is late

test('a touch is judged where both were when the picture was taken: nothing missed, and nothing for free', () => {
  // The bubble rises for half a second before the first picture of them comes, so no hand sweeps through anything.
  const late = (age, isThen, kind = BUBBLE) => {
    const { go, round } = moment([kind, 680, 420, 24, 158])
    for (let n = 0; n < 15; n++) go(null)
    const y = 420 - 158 / 30 * 15
    const [then, now] = [y + 158 * age / 1000, y - 158 / 30]
    go({ right: [680, isThen ? then : now] }, age)
    return round
  }
  for (const age of [100, 250, 400]) assert.equal(late(age, true).each[0], 1, `${age} ms: the hand was on it`)
  assert.equal(late(400, false).each[0], 0, 'the hand was where the bubble only came later')
  assert.ok(late(400, true, JELLY).tingles[0][1] > 0)
})

test('a bubble that is gone still pops for a hand that was on it, and only for that one', () => {
  for (const [y, popped] of [[70, 1], [-20, 0]]) {
    const { go, round } = moment([BUBBLE, 640, 100, 24, 158])
    for (let n = 0; n < 14; n++) go(null)
    assert.deepEqual([round.bubbles.length, round.each[0]], [0, 0])
    // 250 ms ago it was at y 65. In a picture of now nobody can touch it any more.
    go({ right: [640, 70] }, popped ? 250 : 0)
    assert.equal(round.each[0], popped, `${y}`)
  }
})

test('a picture that comes after a newer one changes nothing, now or for the next one', () => {
  const { go, put, round } = moment()
  go({ right: [830, 300] })
  put([BUBBLE, 680, 300, 24])
  // Their hand is on the right of it the whole time. The picture from before has it on the left.
  go({ right: [530, 300] }, 300)
  go({ right: [830, 300] })
  assert.equal(round.each[0], 0)
})

test('a bubble that turned is where it went, and not on the short way', () => {
  // It went to the right and then up, while a hand was held still. The straight line is 42 pixels from the first hand, and
  // the way it went 75. For the second hand it's 108 and 54. They touch at 62.
  for (const [hand, tingles] of [[[600, 330], false], [[750, 400], true]]) {
    const { go, put, round } = moment()
    put([JELLY, 700, 300, 32])
    const { at } = round
    round.bubbles[0].trail = [{ at: at - 400, x: 560, y: 420, r: 32 }, { at: at - 200, x: 700, y: 380, r: 32 }, { at, x: 700, y: 300, r: 32 }]
    go(null)
    round.seen[0] = -Infinity // As if their last picture was from long before.
    go({ right: hand, sits: true }, 480)
    go({ right: hand, sits: true }, 100)
    assert.equal(round.tingles[0][1] > 0, tingles, `${hand}`)
  }
})

test('what a hand gets to first happens first, whatever came up first', () => {
  for (const [near, far, score] of [[JELLY, BUBBLE, 0], [BUBBLE, JELLY, 1]]) {
    for (const turned of [false, true]) {
      const { go, put, round } = moment()
      go({ right: [830, 300] })
      const both = [[near, 750, 300, 24], [far, 610, 300, 24]]
      put(...(turned ? both.reverse() : both))
      go({ right: [530, 300] })
      assert.equal(round.each[0], score, `${near} ${turned}`)
      assert.ok(round.tingles[0][1] > 0)
    }
  }
})

test('it bursts where it was touched, also when it has risen since', () => {
  const { go, round } = moment([BUBBLE, 680, 420, 24, 158])
  for (let n = 0; n < 15; n++) go(null)
  const y = 420 - 158 / 30 * 15 + 158 * 0.4
  go({ right: [680, y] }, 400)
  assert.ok(Math.abs(round.pops[0].y - y) < 8, `${round.pops[0].y} ${y}`)
})

test('however many arms and legs it touches, a bubble never leaps', () => {
  const { go, round } = moment([JELLY, 480, 400, 40, 158])
  let most = 0
  for (let n = 0; n < 240 && round.bubbles.length > 0; n++) {
    const [{ x, y }] = round.bubbles
    const way = Math.sin(n / 7) * 120
    go({ left: [440 + way, 260 + Math.cos(n / 5) * 120], right: [520 - way, 260 - Math.cos(n / 6) * 120] })
    if (round.bubbles.length > 0) most = Math.max(most, Math.hypot(round.bubbles[0].x - x, round.bubbles[0].y - y))
  }
  assert.ok(most > 10 && most < 20, `${most}`)
  assert.equal(round.bubbles.length, 0)
})

// ---------------------------------------------------------------- whoever keeps still, and two close together

// A whole round with people who only stand there. `hands`: how far from their middle, and how high. `arm`: how long it is,
// when it's more than it looks. Gives what they got, and for each bubble whose it was and for how many steps it was in reach.
function still({ middles, hands: [out, high], sits = false, arm = null, jitter = 4, seed = 1 }) {
  let state_ = seed * 7919
  const random = () => (state_ = state_ * 16807 % 2147483647) / 2147483647
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const count = middles.length
  const { state } = rules.start({ seats, options: { people: count === 2 ? 'two' : 'one' }, now: 0 })
  const world = rules.world({ ...state, step: 'play', camera: 'p1', on: true }, { seats, random })
  const camera = newCamera({ count, wide: count === 2 ? 178 : 133, age: 250 })
  const about = n => n + (random() - 0.5) * 2 * jitter
  const one = (middle, i) => ({
    side: (middle - (count === 2 ? 270 + 420 * i : 480)) / 125, sits,
    left: [about(middle - out), about(high)], right: [about(middle + out), about(high)],
  })
  const came = new Map()
  const popped = new Set()
  while (!rules.over(world)) {
    rules.step(world, { p1: { more: camera(...middles.map(one)), moreMs: 0, pressed: false } }, random)
    if (world.clock < 1) continue
    for (const { n } of world.round.pops) popped.add(n)
    const shoulders = world.crowd.people.map(({ points }) => points && [points[1], points[2]])
    for (const { n, kind, x, y, r } of world.round.bubbles) {
      if (kind === JELLY) continue
      const far = shoulders.map(both => (both ? Math.min(...both.map(at => Math.hypot(x - at[0], y - at[1]))) : Infinity))
      const who = far[0] <= (far[1] ?? Infinity) ? 0 : 1
      const it = came.get(n) ?? { who, kind, clock: world.clock, steps: 0 }
      const long = arm ?? Math.hypot(out - 46, high - 205)
      came.set(n, { ...it, who, steps: it.steps + (far[who] <= long + 30 + r) })
    }
  }
  // The first ones may start on a hand.
  return { chance: [...popped].filter(n => n > count * 2).length, came: [...came.values()] }
}

const HANDS = { hanging: [72, 327], 'a little out': [114, 355], 'on armrests': [106, 290], 'on the lap': [30, 330] }

test('whoever stands or sits still gets nothing, wherever their hands rest, alone or side by side', () => {
  for (const [name, hands] of Object.entries(HANDS)) {
    for (const [middles, sits] of [[[480], false], [[480], true], [[270, 690], false], [[270, 690], true], [[385, 560], true]]) {
      const { chance, came } = still({ middles, hands, sits })
      // One by chance is no harm. And it isn't because nothing came.
      assert.ok(chance <= 1, `${name} ${middles} ${sits}: ${chance}`)
      assert.ok(came.length >= 45, `${name} ${middles}: ${came.length}`)
    }
  }
})

test('two close together: each gets as many, all within their own reach, and in the wave too', () => {
  for (const [middles, hands, arm] of [[[385, 560], [60, 305], 105], [[385, 560], [106, 260], 105], [[350, 600], [106, 260], 105], [[430, 560], HANDS.hanging, 125]]) {
    for (const seed of [1, 2]) {
      const { came } = still({ middles, hands, arm, seed })
      const of = who => came.filter(one => one.who === who)
      const name = `${middles} ${hands} ${seed}`
      assert.ok(of(0).length > 28 && of(1).length > 28, `${name}: ${of(0).length} ${of(1).length}`)
      assert.ok(Math.min(...came.map(({ steps }) => steps)) >= 20, `${name}: ${came.map(({ steps }) => steps)}`)
      const wave = came.filter(({ clock }) => clock >= 50 * 30)
      assert.deepEqual([wave.length, wave.filter(({ who }) => who === 0).length], [24, 12], name)
    }
  }
})

// ---------------------------------------------------------------- whole rounds

// From somebody's shoulders, with arms so long, and with a hand and the bubble as large as they are: how far too far away?
const SHOULDERS = { 1: [434, 526], 2: [224, 316, 644, 736] }
const missing = (count, arm, [, , x, y, r]) => Math.min(...SHOULDERS[count].map(at => Math.hypot(x - at, y - 205))) - arm - 30 - r

test('every bubble comes within the arms they have for a second: a small child, somebody on a chair, and two', async () => {
  for (const [count, arm, sits, seed] of [[1, 105, false, 1], [1, 105, false, 2], [1, 115, true, 1], [2, 105, false, 1], [2, 115, true, 2]]) {
    const t = await table(count === 2 ? two : {}, { little: arm === 105 ? ['p1'] : [] })
    const still = middle => () => ({ sits, left: [middle - 56, 205 + arm], right: [middle + 56, 205 + arm] })
    const steps = new Map()
    playBodyRound(t, { a: still(count === 1 ? 480 : 270), b: still(690), seed, onStep: ([, [clock],,, show]) => {
      if (clock > 0) for (const one of listsOf(show[2], 5)) if (one[1] !== JELLY) steps.set(one[0], (steps.get(one[0]) ?? 0) + (missing(count, arm, one) <= 0))
    } })
    assert.ok(steps.size > 40)
    assert.ok(Math.min(...steps.values()) >= 28, `${[count, arm, sits, seed]}: ${[...steps].filter(([, n]) => n < 28)}`)
  }
})

test('the first ones wait beside each hand: a small reach to the side is enough', async () => {
  for (const [options, middles] of [[{}, [480]], [two, [270, 690]]]) {
    const t = await table(options)
    const out = middle => ({ clock }) => (clock > 0 ? { left: [middle - 110, 300], right: [middle + 110, 300] } : {})
    let score = 0
    playBodyRound(t, { a: out(middles[0]), b: out(690), onStep: ([, [clock],,, show]) => {
      if (clock < 0) assert.equal(show[2].length, middles.length * 2 * 5)
      if (clock === 40) score = show[0][0]
    } })
    assert.equal(score, middles.length * 2)
  }
})

test('nothing is ever seen under or beside the small mirror, or under the number, and so nothing pops there', async () => {
  for (const seed of [1, 2]) {
    const t = await table(two)
    playBodyRound(t, { a: bot.person(0, 2), b: bot.person(1, 2, { sits: true }), seed, onStep: ([,,,, show]) => {
      for (const [n, kind, x, y, r] of listsOf(show[2], 5)) {
        const wide = r * (kind === JELLY ? 1.54 : 1.14) // How large screen.js draws it.
        assert.ok(x + wide < 787 || y - wide > 221, `${[n, kind, x, y, r]} at the mirror`)
        assert.ok(x - wide > 160 || y - wide > 108, `${[n, kind, x, y, r]} at the number`)
      }
    } })
  }
})

test('the last ten seconds are gold: both sides of everybody at once, and nothing comes that could not be reached', async () => {
  for (const options of [{}, two]) {
    const t = await table(options, { little: ['p1'] })
    const born = new Map()
    playBodyRound(t, { a: stand, b: stand, onStep: ([, [clock],,, show]) => {
      for (const [n, kind, x] of listsOf(show[2], 5)) if (!born.has(n)) born.set(n, { kind, x, clock })
    } })
    const wave = [...born.values()].filter(({ clock }) => clock >= 50 * 30)
    const each = options.people ? 4 : 2
    assert.equal(wave.length, 6 * each)
    assert.ok(wave.every(({ kind }) => kind === GOLDEN))
    for (let i = 0; i < wave.length; i += each) assert.equal(new Set(wave.slice(i, i + each).map(({ clock }) => clock)).size, 1)
    assert.ok(Math.max(...wave.map(({ clock }) => clock)) <= (60 - 3.5) * 30)
  }
})

test('for little ones the bubbles rise more slowly', async () => {
  const speed = async little => {
    const t = await table({}, { little })
    const ys = []
    playBodyRound(t, { a: stand, onStep: ([, [clock],,, show]) => { if (clock >= 0 && clock <= 30) ys.push(show[2][3]) } })
    return ys[0] - ys.at(-1)
  }
  const [small, large] = [await speed(['p1']), await speed([])]
  assert.ok(Math.abs(small / large - 0.8) < 0.05, `${small} ${large}`)
})

test('standing or on a chair, alone: many pop, golden ones count three, and it is 60 seconds', async () => {
  for (const sits of [false, true]) {
    const t = await table()
    const pops = new Map()
    let steps = 0
    const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 1, { sits })), onStep: ([, [clock],,, show]) => {
      steps = clock
      for (const [n, kind] of listsOf(show[3], 5)) pops.set(n, kind)
    } })
    assert.equal(steps, 60 * 30)
    assert.ok(result.score > 50, `${result.score}`)
    const kinds = [...pops.values()]
    assert.ok(kinds.includes(GOLDEN) && !kinds.includes(JELLY))
    assert.equal(result.score, kinds.reduce((sum, kind) => sum + (kind === GOLDEN ? 3 : 1), 0))
  }
})

test('two together: one number, and each their own. Both get about as many bubbles', async () => {
  const t = await table(two)
  const came = [new Set(), new Set()]
  const { result } = playBodyRound(t, { a: helloThen(bot.person(0, 2)), b: helloThen(bot.person(1, 2)), onStep: ([,,,, show]) => {
    for (const [n, , x] of listsOf(show[2], 5)) if (![...came[0], ...came[1]].includes(n)) came[x < 480 ? 0 : 1].add(n)
  } })
  assert.equal(result.score, result.each[0] + result.each[1])
  assert.ok(result.each.every(n => n > 50), JSON.stringify(result))
  assert.ok(Math.abs(came[0].size - came[1].size) <= 6, `${came.map(({ size }) => size)}`)
})

test('one of two goes away: the bubbles rise beside whoever is still there', async () => {
  const t = await table(two)
  const late = new Set()
  playBodyRound(t, { a: ({ ms }) => (ms > 15_000 ? null : {}), b: stand, onStep: ([, [clock],,, show]) => {
    if (clock > 25 * 30) for (const [n, , x] of listsOf(show[2], 5)) if (x < 400) late.add(n)
  } })
  assert.equal(late.size, 0)
})

test('whoever only stands there pops nothing by chance, and everything that rises is within an arm', async () => {
  for (const [options, middles] of [[{}, [480]], [two, [270, 690]]]) {
    const t = await table(options)
    let furthest = 0
    const { result } = playBodyRound(t, { a: stand, b: stand, onStep: ([,,,, show]) => {
      for (const [, , x, y, r] of listsOf(show[2], 5)) {
        if (y < 330 && y > 240) furthest = Math.max(furthest, Math.min(...middles.map(middle => Math.abs(x - middle))) - r)
      }
    } })
    assert.ok(result.score <= 2, `${result.score}`)
    assert.ok(furthest > 100 && furthest < 46 + 150 + 30, `${furthest}`)
  }
})

test('big slow ones first, small quick ones later, and no jellyfish at the start or at the end', async () => {
  const t = await table()
  const seen = new Map()
  playBodyRound(t, { a: stand, onStep: ([, [clock],,, show]) => {
    for (const [n, kind, , y, r] of listsOf(show[2], 5)) {
      if (!seen.has(n)) seen.set(n, { kind, r, from: clock, y, to: clock, top: y })
      Object.assign(seen.get(n), { to: clock, top: y })
    }
  } })
  const all = [...seen.values()]
  const plain = all.filter(({ kind, from, to }) => kind === BUBBLE && from > 0 && to < 1790)
  const speed = ({ y, top, from, to }) => (y - top) / (to - from)
  assert.ok(plain[0].r > 45 && plain.at(-1).r < 40, `${plain[0].r} ${plain.at(-1).r}`)
  assert.ok(speed(plain.at(-1)) > speed(plain[0]) * 1.5)
  const jellies = all.filter(({ kind }) => kind === JELLY)
  assert.ok(jellies.length >= 3 && jellies.every(({ from }) => from > 15 * 30 && from < 46 * 30))
})

test('more of them come to somebody who gets them all than to somebody who does not', async () => {
  const count = async a => {
    const t = await table()
    let most = 0
    playBodyRound(t, { a, onStep: ([,,,, show]) => { most = Math.max(most, ...listsOf(show[2], 5).map(([n]) => n)) } })
    return most
  }
  const [quick, slow] = [await count(helloThen(bot.person(0, 1))), await count(stand)]
  assert.ok(quick > slow * 1.6, `${quick} and ${slow}`)
})

test('six rounds, and what it says at the end is true', async () => {
  const t = await table()
  const rounds = playBody(t, { a: helloThen(bot.person(0, 1)) }).filter(({ result }) => result)
  assert.equal(rounds.length, 6)
  const best = Math.max(...rounds.map(({ result }) => result.score))
  assert.equal(t.view().moment.title, `Best: ${best} bubbles!`)
})

test('the line about a round is true, whoever reads it', () => {
  const one = (score, golden = 0, each = [score, 0]) => ({ score, golden, each })
  assert.equal(rules.line([one(0)]), 'So many bubbles!')
  assert.equal(rules.line([one(9), one(12)]), 'Your most bubbles yet!')
  assert.equal(rules.line([one(12), one(12, 12)]), '12 golden ones!')
  assert.equal(rules.line([one(12, 12, [6, 6])]), 'Both the same!')
  assert.equal(rules.line([one(12, 1, [5, 7])]), 'Great teamwork!')
  assert.equal(rules.line([one(12, 1)]), 'Splendid popping!')
})

// ---------------------------------------------------------------- whoever plays always has something in reach

// A round of people from bot.test.mjs. For each: the longest they had nothing in reach, in seconds, how long that was in the
// first eight, their golden ones of the wave, and how near two of those ever were to each other.
async function waits(hows, { seed = 1, age = 250, little = [] } = {}) {
  const count = hows.length
  const t = await table(count === 2 ? two : {}, { little })
  const all = hows.map(() => ({ longest: 0, first: 0, golds: new Set(), since: 0, nearest: Infinity }))
  const [a, b] = hows.map((how, i) => bot.person(i, count, how))
  playBodyRound(t, { a, b, seed, camera: newCamera({ count, wide: count === 2 ? 178 : 133, age }), onStep: ([, [clock],,, show], tick) => {
    if (clock <= 0) return
    const pops = listsOf(show[3], 5)
    const wave = clock > 53 * 30 ? listsOf(show[2], 5) : []
    const nearest = Math.min(...wave.flatMap(([n, , x, y]) => wave.filter(one => one[0] > n).map(one => Math.hypot(one[2] - x, one[3] - y))))
    all.forEach((one, i) => {
      const { arm, at = () => CENTRES[count][i] } = hows[i]
      const middle = at(tick * 1000 / 30)
      const isNear = listsOf(show[2], 5).some(([, kind, x, y, r]) => kind !== JELLY && y + r <= 540
        && Math.min(...[-46, 46].map(way => Math.hypot(x - middle - way, y - 205))) <= arm + 30 + r)
      if (isNear || pops.some(([,,,, who]) => who === i)) one.since = clock
      if (clock < 58 * 30) one.longest = Math.max(one.longest, (clock - one.since) / 30)
      one.nearest = Math.min(one.nearest, nearest)
      if (clock < 8 * 30) one.first = one.longest
      for (const [n, kind,,, who] of pops) if (who === i && kind === GOLDEN && clock > 50 * 30) one.golds.add(n)
    })
  } })
  return all.map(({ golds, ...one }) => ({ ...one, golds: golds.size }))
}

test('two close together who hold their outer arms straight out still always have something, the gold too', async () => {
  for (const age of [60, 400]) {
    for (const one of await waits([{ arm: 105, at: () => 385, holds: 0 }, { arm: 140, at: () => 560, holds: 1 }], { age })) {
      assert.ok(one.longest < 4 && one.golds >= 10, JSON.stringify(one))
    }
  }
})

test('whoever steps up to the mirror, or stands at the edge beside somebody, gets as much gold as before', async () => {
  const step = ms => 690 + 125 * Math.max(0, Math.min(1, (ms - 23_000) / 850))
  for (const [a, b] of [[270, () => 690], [270, step], [270, () => 815], [620, () => 815], [150, () => 400]]) {
    for (const one of await waits([{ arm: 105, at: () => a }, { arm: 92, at: b }])) {
      assert.ok(one.longest < 4 && one.golds >= 10 && one.nearest > 30, `${a} ${b}: ${JSON.stringify(one)}`)
    }
  }
})

test('whoever has popped the first ones at once gets the next soon', async () => {
  for (const [most, hows, little] of [[2.2, [{ arm: 92 }], ['p1']], [1.5, [{ arm: 115, sits: true }], []], [1.5, [{ arm: 105 }, { arm: 140 }], []]]) {
    for (const seed of [1, 2]) {
      for (const { first } of await waits(hows, { seed, little })) assert.ok(first < most, `${JSON.stringify(hows)}: ${first}`)
    }
  }
})

test('a first one can be hit while it slides, and it gets smaller little by little', () => {
  const start = hit => {
    const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
    const { state } = rules.start({ seats, options: { people: 'two' }, now: 0 })
    const world = rules.world({ ...state, step: 'play', camera: 'p1', on: true }, { seats, random: () => 0.5 })
    const camera = newCamera({ count: 2, wide: 178 })
    const sizes = []
    while (world.clock < 25) {
      // B stands so far to the right that both of theirs slide, and the right one has to get small. Their left hand meets the
      // left one for a moment, on its way.
      const own = world.round?.bubbles.find(({ n }) => n === 3)
      const left = hit && world.clock >= 2 && world.clock < 5 ? [own.x, own.y] : [770, 300]
      rules.step(world, { p1: { more: camera({}, { side: 0.8, left, right: [810, 300] }), moreMs: 0, pressed: false } }, () => 0.5)
      if (world.clock > 0) sizes.push(world.round.bubbles.find(({ n }) => n === 4)?.r ?? null)
      if (world.round?.pops.some(({ n }) => n === 3)) return { popped: world.clock, sizes }
    }
    return { popped: null, sizes }
  }
  assert.equal(start(true).popped, 3)
  const { popped, sizes } = start(false)
  assert.equal(popped, null)
  assert.ok(sizes[0] >= 42 && sizes.at(-1) < 30, `${sizes}`)
  assert.ok(sizes.every((r, i) => i === 0 || sizes[i - 1] - r <= 2), `${sizes}`)
})

test('a picture that comes after a newer one moves no bubble', () => {
  const { go, put, round } = moment()
  go({})
  put([BUBBLE, 630, 462, 40])
  go({ right: [582, 459] }, 400)
  assert.deepEqual([round.bubbles[0].x, round.bubbles[0].y, round.each[0]], [630, 462, 0])
})

test('a picture from before a gap comes too late as well', () => {
  for (const [age, popped] of [[500, 0], [0, 1]]) {
    const { go, put, round } = moment()
    go({})
    put([BUBBLE, 680, 300, 24])
    go({ sign: 4 })
    go({ right: [680, 300] }, age)
    assert.equal(round.each[0], popped, `${age} ms`)
  }
})

test('a late picture meets a first one as large as it was then', () => {
  for (const [then, popped] of [[40, 1], [22, 0]]) {
    const { go, put, round } = moment()
    go(null)
    put([BUBBLE, 680, 300, 22])
    round.seen[0] = -Infinity
    round.bubbles[0].trail = [{ at: round.at - 900, x: 680, y: 300, r: then }, { at: round.at - 200, x: 680, y: 300, r: then }, { at: round.at, x: 680, y: 300, r: 22 }]
    // Outside of the 52 pixels it's now, and inside of the 70 it was.
    go({ right: [742, 300] }, 300)
    assert.equal(round.each[0], popped, `${then}`)
  }
})

// ---------------------------------------------------------------- the TV

test('the TV: one that gets away never blinks, and one that popped late is gone at once', async () => {
  const t = await table()
  const page = await pretendBodyTv(folder)
  playBodyRound(t, { a: stand, onStep: (numbers, tick) => {
    if (tick > 200) return
    page.paint(t, numbers)
    if (tick < 200) return
    const [kind, head, places, mirror, [score, tingles]] = numbers
    const having = (bubbles, pops = []) => [kind, head, places, mirror, [score, tingles, bubbles, pops]]
    const [there, away, late] = [having([900, BUBBLE, 300, 200, 40]), having([]), having([], [900, BUBBLE, 300, 200, 0])]
    const all = node => [node, ...node.children.flatMap(all)]
    const g = all(page.root).find(({ tag }) => tag === 'canvas').getContext()
    let seen = 0
    // Round, and in its place. The +1 of a burst is wider than it's high.
    g.drawImage = (picture, x, y, wide, high) => { if (Math.abs(x + wide / 2 - 300) < 1 && Math.abs(y + high / 2 - 200) < 1 && Math.abs(wide / high - 1) < 0.1) seen += 1 }
    const drawn = (from, to, mix) => { seen = 0; page.panel.draw(from, to, mix, to); return seen }
    page.panel.frame(there)
    assert.equal(drawn(there, there, 0), 1)
    assert.equal(drawn(there, away, 0.5), 1, 'on the way to the numbers without it')
    page.panel.frame(away)
    assert.equal(drawn(away, away, 0), 1, 'it gets small')
    page.panel.frame(late)
    assert.equal(drawn(late, late, 0), 0, 'it popped')
  } })
})

test('the TV: every pop once with its sound, the tingle, and never more than an old TV can draw', async t => {
  for (const options of [{}, two]) {
    const table_ = await startTable({ folder, players: 2, options })
    const page = await pretendBodyTv(folder)
    page.paint(table_)
    openCamera(table_)
    const person = place => helloThen(bot.person(place, options.people ? 2 : 1, { careful: 0 }))
    const pops = new Set()
    const said = new Set()
    let [most, large] = [0, 0]
    const onStep = numbers => {
      page.paint(table_, numbers)
      if (numbers[0] === 2) for (const [n] of listsOf(numbers[4][3], 5)) pops.add(n)
      page.texts.forEach(text => said.add(text))
      most = Math.max(most, page.draws)
      large = Math.max(large, JSON.stringify(numbers).length)
    }
    playBodyRound(table_, { a: stand, b: stand, onStep })
    page.sounds.length = 0
    playBodyRound(table_, { a: person(0), b: person(1), onStep })
    const heard = name => page.sounds.filter(sound => sound === name).length
    // The 'pop' of the rest is the shared part's own, and this ends before it.
    assert.equal(heard('blop') + heard('pop') + heard('gold'), pops.size)
    assert.ok(heard('tingle') > 0)
    assert.equal(heard('good'), 1, 'the gold at the end')
    for (const words of ['+1', '+3', 'All gold!']) assert.ok(said.has(words), words)
    t.diagnostic(`${options.people ?? 'one'}: at most ${most} calls in a picture, ${large} bytes in a frame`)
    assert.ok(most < 1500, `${most}`)
    assert.ok(large < 900, `${large}`)
  }
})

test('the TV: twenty pops at once with two people and four hands that glow are still not too much to draw', async () => {
  const t = await table(two)
  const page = await pretendBodyTv(folder)
  let most = 0
  playBodyRound(t, { a: stand, b: stand, onStep: (numbers, tick) => {
    const [kind, head, places, mirror, [score, , bubbles]] = numbers
    const pops = tick < 200 ? [] : Array.from({ length: 20 }, (_, i) => [1000 + i, i % 2 + 1, 100 + i * 40, 300, i % 2]).flat()
    if (tick > 230) return
    page.paint(t, [kind, head, places, mirror, [score, [1, 1, 1, 1], bubbles, pops]])
    most = Math.max(most, page.draws)
  } })
  assert.ok(most > 700 && most < 1200, `${most}`)
})
