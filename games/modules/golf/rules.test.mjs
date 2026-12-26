import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, openRound } from '../../live/world.mjs'
import { startTable } from '../../table.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import bot, { person } from './bot.test.mjs'
import { HOLES } from './holes.mjs'
import { EVENTS, INTRO_STEPS, STATES, TIME_STEPS, finished, frame, note, over, pickHoles, scene, step, world } from './rules.mjs'

const GAMES = Number(process.env.GOLF_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })
const HANDS_OFF = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const pull = (x, y, pressed = false) => ({ ...HANDS_OFF, x, y, held: true, pressed })
const names = 'abcdefgh'

// One hole without a room. `golfers` as in the state.
function open(id, golfers, { strength = 0.35, time = 'normal', seed = 1 } = {}) {
  const random = mulberry32(seed)
  const list = golfers.map((more, i) => ({ id: names[i], slot: i, little: false, computer: 0, wide: 0, free: 0, ...more }))
  const made = world({ step: 'play', at: 0, holes: [id], time, against: { strength }, golfers: list }, { random })
  const round = { world: made, golfers: made.golfers, events: [], run(steps, thumb = () => HANDS_OFF) {
    for (let i = 0; i < steps && !over(made); i++) {
      step(made, Object.fromEntries(list.filter(({ computer }) => !computer).map(golfer => [golfer.id, thumb(golfer.id, i)]).filter(([, input]) => input)), random)
      round.events.push(...made.events.filter(([at]) => at === made.step))
    }
    return round
  } }
  return round
}
const place = ({ ball }, x, y) => Object.assign(ball, { x, y })
const kinds = round => round.events.map(([, kind]) => kind)

// People who play like people.
function family(t, seed, type = () => 'normal') {
  const random = mulberry32(seed)
  const people = {}
  let seen = null
  return {
    steer: id => bot.steer({ frame: seen, state: t.state(), id, me: people[id] ??= person(random, type(id)) }),
    onStep: (tick, round) => { if (tick % 3 !== 1) seen = JSON.parse(round.frame(tick).json).f },
  }
}
const play = (t, seed, type) => {
  const { steer, onStep } = family(t, seed, type)
  playLiveGame(t, steer, { seed, onStep })
}

// Ends the hole that's on: [strokes, the step it went in or null] for each golfer.
function endHole(t, putts, best = null) {
  const { room } = t
  const outcome = { putts: t.state().golfers.map((_, i) => ({ strokes: putts[i]?.[0] ?? 0, in: putts[i]?.[1] ?? null, ace: putts[i]?.[0] === 1 })), best }
  const result = room.dispatch({ type: 'world', stage: room.getState().stageNumber, outcome }, room.getState().lastNow)
  assert.ok(result.ok, result.code)
}

test('points by strokes, one more for the first of those who are level, and the last hole twice', async () => {
  const t = await table({ options: { holes: 'three' } })
  assert.equal(t.tv().step, 'ready')
  t.waitForDeadline()
  assert.deepEqual([t.tv().step, t.tv().pill, t.tv().golfers.length, t.tv().double], ['play', 'Hole 1 of 3', 4, false])
  endHole(t, [[1, 300], [2, 200], [2, 150], [6, 900]])
  assert.deepEqual(t.scores(), { p1: 10, p2: 7, p3: 8, p4: 2 })
  assert.deepEqual([t.phone('p3').points, t.phone('p3').first, t.phone('p1').first], [8, true, false])
  assert.equal(t.tv().nextDouble, false)
  t.waitForDeadline()
  endHole(t, [[3, 300], [4, 300], [5, 300], [3, null]])
  assert.deepEqual(t.scores(), { p1: 15, p2: 10, p3: 10, p4: 2 })
  assert.deepEqual(t.tv().card.p4, [6, 0, null], 'not in is a dash')
  assert.equal(t.tv().nextDouble, true)
  t.waitForDeadline()
  assert.equal(t.tv().double, true)
  endHole(t, [[4, 500], [1, 100], [3, 100], [3, 100]])
  assert.deepEqual(t.scores(), { p1: 21, p2: 30, p3: 22, p4: 14 })
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.deepEqual(t.view().moment, { text: 'With a hole in one!', ids: ['p2'] })
})

test('settings: three, five or nine holes, no hole twice, an easy one first', async () => {
  for (const [holes, many] of [['three', 3], ['five', 5], ['nine', 9]]) {
    const t = await table({ options: { holes } })
    const list = t.state().holes
    assert.equal(new Set(list).size, many)
    const levels = list.map(id => HOLES.find(hole => hole.id === id).level)
    assert.deepEqual(levels, [...levels].sort())
    assert.equal(levels[0], 1)
  }
})

test('no hole comes twice in an evening while there are new ones, and then the oldest come first', async () => {
  const t = await table({ options: { holes: 'five' } })
  const seen = []
  for (let game = 0; game < 3; game++) {
    seen.push(...t.state().holes)
    while (t.room.getState().status === 'playing') {
      if (t.state().step === 'play') endHole(t, [])
      t.waitForDeadline()
    }
    if (game < 2) t.again()
  }
  assert.equal(new Set(seen).size, 15)
  const used = HOLES.map(({ id }) => id)
  assert.deepEqual(new Set(pickHoles([1, 2, 3], used, mulberry32(3))), new Set(used.slice(0, 3)))
})

test('alone: three computers in free colours. They go when a second person comes, and with "Always" they fill up to four', async () => {
  const t = await table({ players: 1 })
  t.waitForDeadline()
  const { golfers } = t.tv()
  assert.equal(golfers.length, 4)
  assert.equal(new Set(golfers.map(({ slot }) => slot)).size, 4)
  assert.equal(golfers.filter(({ name }) => name).length, 3)
  assert.equal(t.tv().double, false)
  t.join()
  assert.equal(t.phone('p2'), null, 'next hole')
  assert.equal(t.tv().golfers.length, 4)
  endHole(t, [[2, 100], [3, 100], [3, 200]])
  assert.deepEqual(Object.keys(t.scores()), ['p1', 'p2'])
  t.waitForDeadline()
  assert.deepEqual(t.tv().golfers.map(({ id }) => id), ['p1', 'p2'])
  for (const [players, all] of [[2, 4], [3, 4], [4, 4], [8, 8]]) {
    const more = await table({ players, options: { rivals: 'friends' } })
    more.waitForDeadline()
    assert.equal(more.tv().golfers.length, all)
  }
})

test('the computers get better when they lose and worse when they win, and the end says who won how many holes', async () => {
  const t = await table({ players: 1, options: { holes: 'three' } })
  t.waitForDeadline()
  assert.equal(t.state().against.strength, 0.35)
  endHole(t, [[1, 100], [2, 100], [2, 100], [2, 100]])
  assert.equal(t.state().against.strength, 0.47)
  assert.deepEqual(t.tv().versus, [1, 0])
  t.waitForDeadline()
  endHole(t, [[4, 100], [2, 100], [9, null], [9, null]])
  assert.equal(t.state().against.strength, 0.35)
  t.waitForDeadline()
  endHole(t, [[2, 100], [3, 100], [3, 101], [3, 102]])
  t.waitForDeadline()
  assert.deepEqual(t.view().moment, { text: 'You beat the computer 2 to 1.', ids: ['p1'] })
  const little = await table({ players: 1, little: ['p1'] })
  assert.equal(little.state().against.strength, 0.15)
})

test('a pull back is a putt the other way, once, and only while the ball lies still', () => {
  const round = open('first', [{}])
  const [golfer] = round.golfers
  const { x, y } = golfer.ball
  round.run(INTRO_STEPS, (_, i) => pull(-0.5, 0, i === 3))
  assert.equal(golfer.strokes, 0, 'not before the hole is open')
  golfer.wish = null
  round.run(1).run(4, () => pull(-0.5, 0))
  assert.deepEqual(frame(round.world, 0)[1].slice(3), [0, 0, 50], 'the arrow points to the right')
  round.run(1, () => pull(-0.5, 0, true))
  assert.equal(golfer.strokes, 1)
  round.run(10, (_, i) => pull(-0.5, 0, i === 5))
  assert.equal(golfer.aim, null, 'the thumb that let go is no new aim')
  assert.equal(golfer.strokes, 1, 'a ball that rolls is not putted')
  round.run(120)
  assert.ok(golfer.ball.x > x + 100 && Math.abs(golfer.ball.y - y) < 1)
  assert.equal(golfer.ball.rolling, false)
})

test('back in the middle, a lost thumb and a tap are no putt', () => {
  const round = open('first', [{}])
  round.run(INTRO_STEPS + 1)
  round.run(10, () => pull(-0.6, 0)).run(10, () => pull(-0.05, 0)).run(10)
  round.run(10, () => pull(-0.6, 0)).run(20) // The phone was locked: hands off without a press.
  round.run(5, (_, i) => ({ ...HANDS_OFF, pressed: i === 2 }))
  assert.equal(round.golfers[0].strokes, 0)
})

test('a thumb that comes and goes between two looks is still a putt, where it was last', () => {
  const round = open('first', [{}])
  round.run(INTRO_STEPS + 1).run(1, () => pull(-0.4, 0)).run(1, () => ({ ...HANDS_OFF, pressed: true }))
  assert.equal(round.golfers[0].strokes, 1)
})

test('let go a moment too early, and it counts when the ball lies still', () => {
  const round = open('first', [{}])
  round.run(INTRO_STEPS + 1).run(1, () => pull(0, -0.3, true))
  const [golfer] = round.golfers
  while (Math.hypot(golfer.ball.dx, golfer.ball.dy) > 1) round.run(1)
  round.run(1, () => pull(-0.5, 0, true)).run(12)
  assert.equal(golfer.strokes, 2)
})

test('a ball that rolls back down the hill: the phone hears of it, until the next putt', () => {
  const round = open('hill', [{}])
  round.run(INTRO_STEPS + 1).run(1, () => pull(-0.55, 0, true)).run(5)
  const said = () => note(round.world, 'a')
  assert.deepEqual(said(), [0, 0, 0], 'not while it rolls')
  round.run(250)
  const [golfer] = round.golfers
  assert.ok(!golfer.ball.rolling && golfer.ball.x < 380)
  assert.deepEqual(said(), [0, 1, 0])
  round.run(1, () => pull(-0.75, 0, true)).run(1)
  assert.deepEqual(said(), [0, 0, 0])
  round.run(250)
  assert.ok(golfer.ball.x > 510)
  if (golfer.in === null) assert.deepEqual(said(), [0, 0, 0], 'over the top is not back')
  // A putt on the flat grass is only short.
  const flat = open('hill', [{}])
  flat.run(INTRO_STEPS + 1).run(1, () => pull(-0.4, 0, true)).run(200)
  assert.ok(flat.golfers[0].ball.x < 380)
  assert.deepEqual(note(flat.world, 'a'), [0, 0, 0])
})

test('water costs a stroke, and the ball is back where it was', () => {
  const round = open('lagoon', [{}])
  const [golfer] = round.golfers
  place(golfer, 480, 390)
  round.run(INTRO_STEPS + 1).run(1, () => pull(0, 0.5, true)).run(20)
  assert.ok(kinds(round).includes(EVENTS.splash))
  assert.equal(frame(round.world, 0)[1][2], STATES.wet)
  assert.equal(golfer.strokes, 2)
  round.run(40)
  assert.deepEqual([golfer.ball.x, golfer.ball.y, golfer.wet], [480, 390, 0])
})

test('hole in one, the end when all are in, and what comes out of it', () => {
  const round = open('first', [{}, {}])
  const [a, b] = round.golfers
  place(a, 700, 230)
  place(b, 700, 260)
  round.run(INTRO_STEPS + 1).run(1, id => (id === 'a' ? pull(-0.25, 0, true) : HANDS_OFF)).run(40)
  assert.ok(kinds(round).includes(EVENTS.ace))
  assert.equal(round.world.ended, null)
  round.run(1, () => ({ ...HANDS_OFF, pressed: true }))
  assert.ok(kinds(round).includes(EVENTS.cheer), 'whoever is in can cheer')
  place(b, 710, 230)
  round.run(1, id => (id === 'b' ? pull(-0.25, 0, true) : HANDS_OFF)).run(200)
  const outcome = over(round.world)
  assert.deepEqual(outcome.putts.map(({ strokes }) => strokes), [1, 1])
  assert.ok(outcome.best.ace && outcome.best.path.length >= 4)
})

test('60 s for a hole, 90 when relaxed, and 15 for the last one', () => {
  const out = open('first', [{}, {}]).run(5_000)
  assert.ok(Math.abs(out.world.ended - INTRO_STEPS - TIME_STEPS.normal) <= 1)
  assert.deepEqual(over(out.world).putts, [{ strokes: 0, in: null, ace: false }, { strokes: 0, in: null, ace: false }])
  assert.ok(open('first', [{}, {}], { time: 'relaxed' }).run(5_000).world.ended > TIME_STEPS.relaxed)
  const last = open('first', [{}, {}])
  last.golfers[0].in = 5
  assert.ok(last.run(5_000).world.ended < 16.5 * 30)
})

test('somebody who leaves or locks their phone is not waited for, and comes back to their ball', () => {
  const round = open('first', [{}, {}])
  round.run(100, id => (id === 'a' ? HANDS_OFF : null))
  assert.equal(frame(round.world, 0)[1][6 + 2], STATES.gone)
  round.run(5)
  assert.equal(frame(round.world, 0)[1][6 + 2], STATES.still)
  round.golfers[0].in = 100
  round.run(50, id => (id === 'a' ? HANDS_OFF : null))
  assert.notEqual(round.world.ended, null)
})

test('somebody alone goes on in the next game against computers as strong as they were', async () => {
  const t = await table({ players: 1, options: { holes: 'three' } })
  t.waitForDeadline()
  for (let n = 0; n < 3; n++) {
    endHole(t, [[1, 100], [3, 100], [3, 100], [3, 100]])
    t.waitForDeadline()
  }
  while (t.view().stage !== 'results') t.skip()
  t.again()
  assert.equal(t.state().against.strength, 0.71)
})

test('a little one is helped: a bigger hole, and a putt that is a little off', () => {
  const holed = more => {
    const round = open('first', [more])
    place(round.golfers[0], 540, 230)
    round.run(INTRO_STEPS + 1).run(1, () => pull(-0.52, -0.062, true)).run(100)
    return round.golfers[0].in !== null
  }
  assert.deepEqual([holed({}), holed({ little: true }), holed({ wide: 2 })], [false, true, true])
})

test('help never makes a putt worse: not into the water, and round what is in the way as it was aimed', () => {
  let better = 0
  for (const [id, x, y] of [['lagoon', 170, 330], ['volcano', 170, 235], ['bridge', 170, 300], ['puddles', 190, 230]]) {
    const random = mulberry32(4)
    for (let n = 0; n < 150; n++) {
      const [turn, power] = [(random() - 0.5) * 2.4, 0.3 + random() * 0.7]
      const [plain, helped] = [{}, { little: true }].map(more => {
        const round = open(id, [more])
        place(round.golfers[0], x, y)
        round.run(INTRO_STEPS + 1).run(1, () => pull(-Math.cos(turn) * power, -Math.sin(turn) * power, true))
        const wet = () => round.events.some(([, kind]) => kind === EVENTS.splash)
        while (round.golfers[0].ball.rolling) round.run(1)
        return { wet: wet(), in: round.golfers[0].in !== null }
      })
      assert.ok(!helped.wet || plain.wet, `${id} ${turn} ${power}: into the water`)
      assert.ok(helped.in || !plain.in, `${id} ${turn} ${power}: out of the hole`)
      better += Number(helped.in && !plain.in) + Number(plain.wet && !helped.wet)
    }
  }
  assert.ok(better > 5, `${better} putts got better`)
})

test('whoever is behind gets a bigger hole, and far behind a free putt. The TV and their phone say so', async () => {
  const t = await table({ options: { holes: 'three' }, little: ['p4'] })
  t.waitForDeadline()
  assert.deepEqual(t.tv().golfers.map(({ wide, free }) => [wide, free]), [[0, 0], [0, 0], [0, 0], [0, 0]], 'in front the bigger hole of a little one is not talked about')
  assert.equal(t.state().golfers[3].wide, 1, 'but it is there')
  assert.equal(t.phone('p4').wide, false)
  endHole(t, [[1, 300], [2, 200], [3, 150], [6, 900]])
  assert.deepEqual(t.tv().help, { p2: [1, 1], p3: [2, 1], p4: [3, 2] })
  t.waitForDeadline()
  assert.deepEqual(t.tv().golfers.map(({ wide, free }) => [wide, free]), [[0, 0], [1, 1], [2, 1], [3, 2]])
  assert.deepEqual(['p1', 'p2', 'p4'].map(id => [t.phone(id).wide, t.phone(id).free]), [[false, 0], [true, 1], [true, 2]])
})

test('a free putt is no stroke, the next one is, and only the first putt is a hole in one', () => {
  const round = open('first', [{ free: 1 }])
  const strokesShown = () => frame(round.world, round.world.step)[1][3]
  round.run(INTRO_STEPS + 1)
  assert.deepEqual([strokesShown(), note(round.world, 'a')], [-1, null])
  round.run(1, () => pull(-0.3, 0, true)).run(150)
  const [golfer] = round.golfers
  assert.deepEqual([golfer.putts, golfer.strokes], [1, 0])
  // A page that was loaded again knows from the numbers alone that the free one is gone.
  assert.deepEqual([strokesShown(), note(round.world, 'a')], [0, [0, 0, 0]])
  place(golfer, 700, 230)
  round.run(1, () => pull(-0.25, 0, true)).run(200)
  assert.deepEqual(over(round.world).putts, [{ strokes: 1, in: golfer.in, ace: false }])
  assert.ok(kinds(round).includes(EVENTS.in) && !kinds(round).includes(EVENTS.ace))
  assert.deepEqual(note(round.world, 'a'), [1, 1, 0])
  const two = open('first', [{ free: 2 }]).run(INTRO_STEPS + 1)
  for (const strokes of [0, 0, 1]) {
    place(two.golfers[0], 300, 230)
    two.run(1, () => pull(-0.2, 0, true)).run(100)
    assert.equal(two.golfers[0].strokes, strokes)
    assert.equal(frame(two.world, two.world.step)[1][3], two.golfers[0].putts < 2 ? -1 : strokes)
    assert.equal(note(two.world, 'a')[2], Math.max(0, 2 - two.golfers[0].putts))
  }
})

test('one stroke after a free putt is no hole in one on the phone or the card', async () => {
  const t = await table({ players: 2, options: { holes: 'three' } })
  t.waitForDeadline()
  const { room } = t
  room.dispatch({ type: 'world', stage: room.getState().stageNumber, outcome: { putts: [{ strokes: 1, in: 90, ace: true }, { strokes: 1, in: 200, ace: false }], best: null } }, room.getState().lastNow)
  assert.deepEqual([t.phone('p1').ace, t.phone('p2').ace, t.phone('p2').strokes], [true, false, 1])
  assert.deepEqual(t.tv().aces, { p1: [0] })
})

test('one hole in one stroke is said right', async () => {
  const t = await table({ players: 2, options: { holes: 'three' } })
  t.waitForDeadline()
  const { room } = t
  room.dispatch({ type: 'world', stage: room.getState().stageNumber, outcome: { putts: [{ strokes: 1, in: 200, ace: false }, { strokes: 0, in: null, ace: false }], best: null } }, room.getState().lastNow)
  while (t.view().stage !== 'results') t.skip()
  assert.equal(t.view().moment.text, '1 hole in 1 stroke!')
})

test('a free putt is turned a little, and the ones after it are not', () => {
  const holed = first => {
    const round = open('first', [{ free: 1 }])
    const [golfer] = round.golfers
    golfer.putts = first ? 0 : 1
    place(golfer, 540, 230)
    round.run(INTRO_STEPS + 1).run(1, () => pull(-0.52, -0.062, true)).run(100)
    return golfer.in !== null
  }
  assert.deepEqual([holed(true), holed(false)], [true, false])
})

test('one helped putt rolls in the same step. Eight in one step stand in line, and all roll within a quarter of a second', () => {
  const one = open('first', [{ little: true }]).run(INTRO_STEPS + 1).run(1, () => pull(-0.4, -0.4, true))
  assert.equal(one.golfers[0].putts, 1)
  const round = open('rocks', Array.from({ length: 8 }, () => ({ free: 1 })))
  round.run(INTRO_STEPS + 1).run(1, () => pull(-0.4, -0.4, true))
  const putted = () => round.golfers.filter(({ putts }) => putts > 0).length
  assert.ok(putted() < 8)
  round.run(7)
  assert.equal(putted(), 8)
  assert.deepEqual(round.world.looks, [])
})

test('alone it is the holes won that bring help, not the points the computers have', async () => {
  const t = await table({ players: 1, options: { holes: 'five' } })
  t.waitForDeadline()
  endHole(t, [[1, 100], [2, 100], [2, 100], [2, 100]])
  t.waitForDeadline()
  endHole(t, [[6, 100], [1, 100], [1, 100], [1, 100]])
  assert.deepEqual(t.tv().help, {}, 'one all')
  t.waitForDeadline()
  assert.equal(t.phone('p1').wide, false)
  endHole(t, [[2, 200], [1, 100], [6, 100], [6, 100]])
  assert.deepEqual(t.tv().help, { p1: [1, 1] })
  t.waitForDeadline()
  endHole(t, [[2, 200], [1, 100], [6, 100], [6, 100]])
  assert.deepEqual(t.tv().help, { p1: [2, 1] })
})

test('everybody gets a ball into every hole: made-up people, also little ones nobody marked', t => {
  for (const { id } of HOLES) {
    const tries = GAMES >= 400 ? 200 : id === 'volcano' ? 60 : 12
    for (const [type, more] of [['normal', {}], ['little', {}], ['little', { little: true, wide: 1 }]]) {
      let done = 0
      for (let seed = 1; seed <= tries; seed++) {
        const round = open(id, [more], { seed })
        const me = person(mulberry32(seed * 131), type)
        const state = { step: 'play', at: 0, holes: [id], golfers: [{ id: 'a' }] }
        let seen = null
        round.run(3_000, () => {
          const thumb = bot.steer({ frame: seen, state, id: 'a', me })
          seen = frame(round.world, round.world.step)
          return thumb ? pull(thumb.x, thumb.y, thumb.down) : HANDS_OFF
        })
        done += Number(round.golfers[0].in !== null)
      }
      t.diagnostic(`${id}, ${type}${more.little ? ', marked' : ''}: ${done} of ${tries}`)
      assert.ok(done >= tries * 0.95, `${id}, ${type}: ${done} of ${tries}`)
    }
  }
})

test('a putt let go while the name of the hole is still there is played when it opens', () => {
  const round = open('first', [{}])
  round.run(3).run(1, () => pull(-0.5, 0, true)).run(INTRO_STEPS - 4)
  assert.equal(round.golfers[0].strokes, 0)
  round.run(1)
  assert.deepEqual([round.golfers[0].strokes, round.golfers[0].ball.rolling], [1, true])
})

test('the phone of whoever is in hears its strokes and its place, which changes when somebody better comes in', () => {
  const round = open('first', [{}, {}, {}])
  const [a, b] = round.golfers
  Object.assign(a, { in: 200, strokes: 3 })
  assert.deepEqual(['a', 'b', 'z'].map(id => note(round.world, id)), [[3, 1, 0], null, null])
  Object.assign(b, { in: 300, strokes: 2 })
  assert.deepEqual(['a', 'b'].map(id => note(round.world, id)), [[3, 2, 0], [2, 1, 0]])
  b.strokes = 3
  assert.deepEqual(note(round.world, 'b'), [3, 2, 0], 'level, and later')
})

test('skipping every hole is no win', async () => {
  for (const players of [1, 3]) {
    const t = await table({ players, options: { holes: 'three' } })
    for (let i = 0; t.view().stage !== 'results'; i++) {
      assert.ok(i < 10)
      t.skip()
    }
    assert.ok(t.view().standings.every(({ place: at }) => at === null))
    assert.deepEqual(t.view().moment, { text: 'Nobody got a ball in!', ids: [] })
  }
})

test('the weakest of four wins at least one game in ten', async t => {
  const games = GAMES < 400 ? 40 : 300
  for (const [who, types, little] of [['with a little one', ['good', 'normal', 'slow', 'little'], ['p4']], ['nobody said who is little', ['good', 'normal', 'slow', 'little'], []]]) {
    const wins = [0, 0, 0, 0]
    for (let seed = 1; seed <= games; seed++) {
      const game = await table({ seed, little, options: { holes: 'five' } })
      play(game, seed, id => types[Number(id.slice(1)) - 1])
      const scores = Object.values(game.scores())
      const top = Math.max(...scores)
      scores.forEach((score, i) => { if (score === top) wins[i] += 1 / scores.filter(other => other === top).length })
    }
    t.diagnostic(`${who}: ${types.map((type, i) => `${type} ${Math.round(wins[i] / games * 100)}%`).join(', ')}`)
    assert.ok(Math.min(...wins) / games >= (games < 100 ? 0.03 : 0.1), `${who}: ${wins}`)
    assert.ok(wins[0] >= Math.max(...wins) * 0.7, `${who}: being good still pays: ${wins}`)
  }
})

test('a computer waits, thinks for 1 to 2 s, pulls like a thumb, and gets the same ball', () => {
  for (const strength of [0, 0.35, 1]) {
    const round = open('toes', [{}, { computer: 1 }], { strength })
    const golfer = round.golfers[1]
    let still = INTRO_STEPS
    round.run(1_500, (_, i) => {
      // `i` steps are over. The newest putt was in the last one of them, or it's an old one.
      const putt = round.world.events.find(([at, kind, who]) => at === i && kind === EVENTS.putt && who === 1)
      if (putt) assert.ok(i - still >= 28, `${i - still} steps`)
      if (golfer.ball.rolling || golfer.wet) still = i
      return HANDS_OFF
    })
    assert.ok(golfer.strokes > 0)
    for (const [, kind, who, hard] of round.events) if (kind === EVENTS.putt && who === 1) assert.ok(hard <= 100)
  }
})

test('stronger computers need fewer strokes', () => {
  const strokes = strength => {
    let sum = 0
    for (const { id } of HOLES) {
      const round = open(id, [{}, { computer: 1 }, { computer: 2 }, { computer: 3 }], { strength, seed: 5 })
      round.run(3_000)
      for (const golfer of round.golfers.slice(1)) sum += golfer.in === null ? 9 : golfer.strokes
    }
    return sum / HOLES.length / 3
  }
  const [weak, middling, strong] = [0, 0.4, 1].map(strokes)
  assert.ok(weak > middling + 0.3 && middling > strong + 0.2, `${weak} ${middling} ${strong}`)
})

test('against somebody alone the computers win about half of the holes, however good that person is', async () => {
  for (const type of ['slow', 'normal', 'good']) {
    let [won, lost] = [0, 0]
    for (let seed = 1; seed <= 14; seed++) {
      const t = await table({ players: 1, seed, options: { holes: 'nine' } })
      const { steer, onStep } = family(t, seed, () => type)
      for (let n = 0; t.room.getState().status === 'playing'; n++) {
        const state = t.state()
        if (state.step === 'over') break
        if (openRound(t.room.getState(), 0)) playLiveRound(t, steer, { seed: seed * 100 + n, onStep })
        else {
          if (state.step === 'count' && state.at === 8) [won, lost] = [won + state.against.won, lost + state.against.lost]
          t.waitForDeadline()
        }
      }
    }
    assert.ok(won / (won + lost) > 0.3 && won / (won + lost) < 0.85, `${type}: ${won} to ${lost}`)
  }
})

test('everything in one frame, at the busiest moment, is far below what it may be', () => {
  const round = open('horseshoe', Array.from({ length: 8 }, () => ({})))
  const random = mulberry32(8)
  round.run(1_500, () => pull(random() * 1.4 - 0.7, random() * 1.4 - 0.7, random() < 0.2))
  for (const golfer of round.golfers) Object.assign(golfer, { strokes: 88, in: null, aim: { turn: -0.1, power: 1 } })
  for (let i = 0; i < 24; i++) round.world.events.push([round.world.step, 11, 7, 19])
  const most = JSON.stringify(frame(round.world, round.world.step - 3)).length
  assert.ok(most < MAX_FRAME_BYTES * 0.7, `${most} bytes`)
  for (const { id } of HOLES) assert.ok(JSON.stringify(scene(open(id, [{}]).world)).length < 4_000)
})

test('somebody leaves in the middle, everybody locks their phone, and Skip', async () => {
  const t = await table({ players: 2, options: { holes: 'three' } })
  t.waitForDeadline()
  t.leave('p2')
  endHole(t, [[2, 100], [3, 100]])
  assert.deepEqual(t.scores(), { p1: 7 })
  t.waitForDeadline()
  assert.equal(t.tv().golfers.length, 4, 'and now the computers come')
  t.skip()
  assert.deepEqual(t.tv().pill, 'Hole 3 of 3')
  t.skip()
  assert.equal(t.view().stage, 'results')
  assert.equal(finished({ step: 'play' }, { seats: [], early: false }), null)
})

test('whole games with made-up people, for every number of players', async () => {
  for (let players = 1; players <= 8; players++) {
    for (let seed = 1; seed <= GAMES / 4; seed++) {
      const types = ['normal', 'good', 'slow', 'little']
      const t = await table({ players, seed, little: ['p4'], options: { holes: 'three', rivals: seed % 2 ? 'friends' : 'alone' } })
      play(t, seed, id => types[Number(id.slice(1)) % 4])
      assert.equal(t.view().stage, 'results')
      assert.ok(t.view().moment.text.length > 5)
    }
  }
})
