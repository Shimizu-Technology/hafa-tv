import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, STEP_MS, createSlots } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { startTable } from '../../table.mjs'
import bot, { person } from './bot.test.mjs'
import {
  CREDIT_STEPS, DASH_STEPS, EVENTS, PLAY_STEPS, READY_STEPS, REST_STEPS, STATES, TIDE_STEPS, WAIT_STEPS, X, Y,
  finished, frame, over, step, world,
} from './rules.mjs'

const GAMES = Number(process.env.SUMO_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

// A round without a room, for a look at the world itself.
const nobody = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const go = (x, y, pressed = false) => ({ ...nobody, x, y, held: true, pressed })
const press = { ...nobody, pressed: true }
const names = 'abcdefgh'
function open(crabs, { island = 'normal', seed = 1, wait = false } = {}) {
  const list = typeof crabs === 'number' ? Array.from({ length: crabs }, () => ({})) : crabs
  const made = world({
    step: 'play', island, crabs: list.map((crab, i) => ({ id: names[i], slot: i, little: false, off: false, ...crab })),
  }, { random: mulberry32(seed) })
  const round = { world: made, crabs: made.crabs, events: [], run(steps, thumb = () => nobody) {
    for (let i = 0; i < steps; i++) {
      step(made, Object.fromEntries(made.crabs.map(({ id }) => [id, thumb(id, i)]).filter(([, input]) => input)))
      round.events.push(...made.events.filter(([at]) => at === made.step))
    }
    return round
  } }
  return wait ? round : round.run(WAIT_STEPS)
}
const place = (crab, x, y) => Object.assign(crab, { x: X + x, y: Y + y, dx: 0, dy: 0, slide: 0, charge: 0, dash: 0, rest: 0 })
const out = crab => Math.hypot(crab.x - X, crab.y - Y)
const kinds = round => round.events.map(([, kind]) => kind)
const drown = (round, ...who) => { for (const i of who) place(round.crabs[i], 900, 0) }

// People who play like people, in a room or without one.
function family(t, seed, type = () => 'normal') {
  const random = mulberry32(seed)
  const people = {}
  let seen = null
  return {
    steer: id => {
      const state = t.state()
      if (!seen || state.crabs.length * 4 !== seen[1].length || !state.crabs.some(crab => crab.id === id)) return null
      people[id] ??= person(random, type(id))
      return bot.steer({ frame: seen, state, id, me: people[id] })
    },
    onStep: (tick, round) => { if (tick % 3 !== 1) seen = JSON.parse(round.frame(tick).json).f },
  }
}
const play = (t, seed, type) => {
  const { steer, onStep } = family(t, seed, type)
  playLiveGame(t, steer, { seed, onStep })
}

// Ends the round of a table with these people last and these bumps.
function endRound(t, last, bumps = []) {
  const crabs = t.state().crabs
  const outcome = { last: last.map(id => crabs.findIndex(crab => crab.id === id)), bumps: crabs.map((_, i) => bumps[i] ?? 0) }
  const result = t.room.dispatch({ type: 'world', stage: t.room.getState().stageNumber, outcome }, t.room.getState().lastNow)
  assert.ok(result.ok, result.code)
}

test('five rounds: ready, play, the points, and at the end one line that says why', async () => {
  const t = await table()
  assert.deepEqual([t.tv().step, t.phone('p1').step], ['ready', 'ready'])
  t.waitForDeadline()
  for (let round = 1; round <= 5; round++) {
    assert.deepEqual([t.tv().step, t.tv().pill], ['play', `Round ${round} of 5`])
    endRound(t, ['p1'], [1])
    assert.equal(t.tv().step, 'count')
    assert.deepEqual([t.tv().last, t.tv().points.p1], [['p1'], 4])
    assert.equal(t.scores().p1, round * 4)
    t.waitForDeadline()
  }
  assert.equal(t.view().stage, 'results')
  assert.deepEqual(t.view().moment, { text: 'Last crab on the island 5 times!', ids: ['p1'] })
})

test('settings: three or seven rounds, and a bigger island', async () => {
  for (const [rounds, n] of [['three', 3], ['seven', 7]]) {
    const t = await table({ options: { rounds } })
    t.waitForDeadline()
    let played = 0
    while (t.room.getState().status === 'playing') {
      played += 1
      endRound(t, ['p2'])
      t.waitForDeadline()
    }
    assert.equal(played, n)
  }
  assert.ok(open(4, { island: 'big' }).world.island > open(4).world.island + 15)
  assert.ok(open(8).world.island > open(2).world.island + 20, 'and more crabs get more sand')
})

test('for three seconds crabs only turn and hop, and then they walk where the thumb points', () => {
  const round = open(2, { wait: true })
  const [a] = round.crabs
  const { x, y } = a
  round.run(WAIT_STEPS, (id, i) => (id === 'a' ? go(0, -1, i === 40) : nobody))
  assert.deepEqual([a.x, a.y], [x, y])
  assert.deepEqual(kinds(round), [EVENTS.hop])
  assert.equal(frame(round.world, round.world.step)[1][2], 27, 'the arrow points up')
  place(a, 0, 0)
  round.run(20, id => (id === 'a' ? go(0, -1) : nobody))
  assert.ok(a.y < Y - 60 && Math.abs(a.x - X) < 1, `${a.x} ${a.y}`)
  round.run(20)
  const stopped = a.y
  round.run(10)
  assert.ok(Math.abs(a.y - stopped) < 0.5, 'hands off, and it stands still')
})

test('a short thumb is as fast as a long one', () => {
  const far = push => {
    const round = open(2)
    place(round.crabs[0], -100, 0)
    place(round.crabs[1], 0, 130)
    round.run(20, id => (id === 'a' ? go(push, 0) : nobody))
    return round.crabs[0].x
  }
  assert.ok(Math.abs(far(0.7) - far(1)) < 0.01)
  assert.ok(far(0.3) < far(1) - 30, 'and a small push is still a slower walk')
})

test('the button: a short charge everybody can see, a dash the way the thumb points, then 1.5 s of rest', () => {
  const round = open(2)
  const [a, b] = round.crabs
  place(a, -90, 0)
  place(b, 0, 130)
  round.run(1, id => (id === 'a' ? press : nobody))
  assert.equal(frame(round.world, round.world.step)[1][3], STATES.ready)
  const { x } = a
  round.run(READY_STEPS - 1, () => ({ ...go(1, 0), button: true }))
  assert.ok(a.x < x + 10, 'it hardly moves while it charges')
  round.run(1, () => go(1, 0))
  assert.equal(frame(round.world, round.world.step)[1][3], STATES.dash)
  round.run(DASH_STEPS, () => go(1, 0))
  assert.ok(a.x > x + 90, `${a.x - x}`)
  assert.equal(REST_STEPS, 45)
  round.run(REST_STEPS - 10, id => (id === 'a' ? press : nobody))
  assert.equal(kinds(round).filter(kind => kind === EVENTS.dash).length, 1, 'too soon')
  round.run(12)
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(READY_STEPS)
  assert.equal(kinds(round).filter(kind => kind === EVENTS.dash).length, 2)
})

test('the button works with no thumb on the pad: a dash the way the crab looks', async () => {
  const t = await table({ players: 2 })
  t.waitForDeadline()
  let dashed = false
  playLiveRound(t, (id, tick) => (id === 'p1' && tick > 100 ? { down: true } : null), { onStep: (tick, round) => {
    if (JSON.parse(round.frame(tick - 1).json).f[1][3] === STATES.dash) dashed = true
  } })
  assert.ok(dashed)
})

test('a press just before the crab is ready still counts, and holding the button down is one press', () => {
  const round = open(2)
  place(round.crabs[0], 0, 0)
  round.crabs[0].rest = 5
  round.run(1, id => (id === 'a' ? press : nobody))
  round.run(120, () => ({ ...nobody, button: true }))
  assert.equal(kinds(round).filter(kind => kind === EVENTS.dash).length, 1)
})

test('a hit pushes by speed and by angle', () => {
  const pushed = ({ dash, aside = 0 }) => {
    const round = open(2, { island: 'big' })
    const [a, b] = round.crabs
    place(a, -80, 0)
    place(b, 0, aside)
    round.run(1, id => (id === 'a' ? go(1, 0, dash) : nobody))
    const from = { x: b.x, y: b.y }
    round.run(45, id => (id === 'a' && round.world.crabs[1].hitBy === null ? go(1, 0) : nobody))
    return { far: Math.hypot(b.x - from.x, b.y - from.y), x: b.x - from.x, y: b.y - from.y }
  }
  const walked = pushed({ dash: false })
  const dashed = pushed({ dash: true })
  const grazed = pushed({ dash: true, aside: 35 })
  assert.ok(walked.far > 8 && dashed.far > walked.far * 2, `${walked.far} ${dashed.far}`)
  assert.ok(grazed.far < dashed.far * 0.8 && grazed.y > 5, `${grazed.far} ${grazed.y}`)
  assert.ok(Math.abs(dashed.y) < 1)
})

test('a dash from the middle is not enough: one hit never takes a crab from the middle to the water', () => {
  for (const island of ['normal', 'big']) {
    const round = open(2, { island })
    place(round.crabs[0], -80, 0)
    place(round.crabs[1], 0, 0)
    round.run(60, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    assert.ok(round.crabs[1].x > X + 50 && !round.crabs[1].off, `${round.crabs[1].x - X}`)
  }
})

test('two dashes head on: both fly back, and both can get a point for it', () => {
  const round = open(3)
  const [a, b, c] = round.crabs
  place(a, -50, 0)
  place(b, 50, 0)
  place(c, 0, -140)
  round.run(30, (id, i) => (id === 'c' || i > 8 ? nobody : go(id === 'a' ? 1 : -1, 0, i === 0)))
  assert.ok(a.x < X - 30 && b.x > X + 30)
  drown(round, 0)
  round.run(1)
  drown(round, 1)
  round.run(1)
  assert.deepEqual([a.bumps, b.bumps, round.world.last], [1, 1, [2]])
})

test('walking stops at the edge, by itself a dash does not, and a little one stops in a dash too', () => {
  const end = (little, dash) => {
    const round = open([{ little }, {}, {}])
    place(round.crabs[0], 90, 0)
    round.run(40, (id, i) => (id === 'a' ? go(1, 0, dash && i === 0) : nobody))
    return round
  }
  const walked = end(false, false)
  assert.ok(!walked.crabs[0].off && out(walked.crabs[0]) > walked.world.radius - 10)
  const dashed = end(false, true)
  assert.ok(dashed.crabs[0].off)
  assert.deepEqual(dashed.events.at(-1).slice(1), [EVENTS.fall, 0, -1], 'and nobody gets a point')
  assert.ok(!end(true, true).crabs[0].off)
})

test('a little player is pushed less far, by crabs and by waves, and the TV is not told who that is', async () => {
  const pushed = little => {
    const round = open([{}, { little }])
    place(round.crabs[0], -70, 0)
    place(round.crabs[1], 0, 0)
    round.run(60, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    return round.crabs[1].x - X
  }
  assert.ok(pushed(true) < pushed(false) * 0.7, `${pushed(true)} ${pushed(false)}`)
  const t = await table({ little: ['p2'] })
  assert.ok(!JSON.stringify(t.tv()).includes('little'))
})

test('a little player pushes a bit harder, most of all against just one other', () => {
  const pushes = (little, people) => {
    const round = open([{ little }, ...Array.from({ length: people - 1 }, () => ({}))])
    round.crabs.forEach((crab, i) => place(crab, i * 60 - 70, i > 1 ? 90 : 0))
    place(round.crabs[1], 0, 0)
    const from = round.crabs[1].x
    round.run(60, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    return round.crabs[1].x - from
  }
  const more = people => pushes(true, people) / pushes(false, people)
  assert.ok(more(2) > more(4) && more(4) > 1.1, `${more(2)} ${more(4)}`)
  assert.ok(more(2) < 1.8, `${more(2)}`)
})

test('the tide carries a little one in, and takes anybody else who stands still', () => {
  const round = open([{ little: true }, {}, {}])
  place(round.crabs[0], 0, -120)
  place(round.crabs[1], 0, 120)
  place(round.crabs[2], 0, 0)
  round.run(PLAY_STEPS - 60)
  assert.deepEqual([round.crabs[0].off, round.crabs[1].off], [false, true])
  assert.ok(out(round.crabs[0]) < round.world.radius)
})

test('after 8 s the tide comes in, and nobody is on a big island after 20', () => {
  const round = open(3)
  const { island } = round.world
  place(round.crabs[0], 10, 0)
  place(round.crabs[1], -100, 0)
  place(round.crabs[2], 45, 60)
  round.run(TIDE_STEPS)
  assert.equal(round.world.radius, island)
  assert.equal(frame(round.world, round.world.step)[0][3], 0)
  round.run(30)
  assert.ok(round.world.radius < island)
  assert.equal(frame(round.world, round.world.step)[0][3], 1)
  round.run(PLAY_STEPS - TIDE_STEPS - 30)
  assert.ok(round.crabs[1].off && round.crabs[2].off)
  assert.deepEqual(round.world.last, [0])
  assert.ok(round.world.ended <= WAIT_STEPS + PLAY_STEPS)
})

test('time runs out, or the last ones fall together: they share it', () => {
  const late = open(3)
  place(late.crabs[0], 26, 0)
  place(late.crabs[1], -26, 0)
  place(late.crabs[2], 0, 100)
  late.run(PLAY_STEPS)
  assert.deepEqual([late.world.ended, late.world.last], [WAIT_STEPS + PLAY_STEPS, [0, 1]])
  const together = open(3)
  drown(together, 2)
  together.run(5)
  drown(together, 0, 1)
  together.run(1)
  assert.deepEqual(together.world.last, [0, 1])
})

test('points: 3 for the last one, 2 each for two who share, 1 each for more, and 1 for each push', async () => {
  const t = await table()
  t.waitForDeadline()
  endRound(t, ['p1'], [2, 1, 0, 0])
  assert.deepEqual(t.scores(), { p1: 5, p2: 1, p3: 0, p4: 0 })
  assert.deepEqual([t.phone('p1').points, t.phone('p1').last, t.phone('p1').shared, t.phone('p1').bumps], [5, true, false, 2])
  assert.deepEqual([t.phone('p2').points, t.phone('p2').last, t.phone('p2').bumps], [1, false, 1])
  t.waitForDeadline()
  endRound(t, ['p2', 'p3'])
  assert.deepEqual(t.scores(), { p1: 5, p2: 3, p3: 2, p4: 0 })
  t.waitForDeadline()
  endRound(t, ['p1', 'p2', 'p3', 'p4'])
  assert.deepEqual(t.scores(), { p1: 6, p2: 4, p3: 3, p4: 1 })
})

test('a push counts for 2 seconds, and only the latest one', () => {
  const after = steps => {
    const round = open(4)
    round.crabs[0].hitBy = { by: 1, at: round.world.step }
    round.run(steps - 1)
    drown(round, 0)
    round.run(1)
    return round.crabs[1].bumps
  }
  assert.equal(CREDIT_STEPS, 60)
  assert.deepEqual([after(60), after(61)], [1, 0])
})

test('off the island: on a float at the edge, round it with the thumb, and a wave with the button', () => {
  const round = open(4)
  const [a, b, c, d] = round.crabs
  drown(round, 0)
  round.run(20)
  assert.ok(a.off && out(a) > round.world.radius + 30 && out(a) < round.world.radius + 60, `${out(a)}`)
  assert.equal(round.world.ended, null)
  const { turn } = a
  round.run(30, id => (id === 'a' ? go(0, 1) : nobody))
  assert.ok(a.turn > turn + 0.4 && a.y > Y + 60, 'the way the thumb points')
  Object.assign(a, { turn: Math.PI })
  round.run(40)
  place(b, 40, 0)
  place(c, 0, -120)
  place(d, 0, 120)
  round.run(1, id => (id === 'a' ? press : nobody))
  assert.equal(frame(round.world, round.world.step)[2].length, 3)
  round.run(50, id => (id === 'a' ? press : nobody))
  assert.ok(b.x > X + 65 && !b.off, `pushed ${b.x - X - 40}`)
  assert.equal(b.hitBy.by, 0)
  assert.deepEqual(kinds(round).filter(kind => kind === EVENTS.wave).length, 1, 'one at a time')
  place(b, round.world.radius - 12, 0)
  round.run(20)
  round.run(65, id => (id === 'a' ? press : nobody))
  assert.deepEqual([b.off, a.bumps], [true, 1], 'and near the other edge it takes a crab off')
})

test('two floats in one place drift apart', () => {
  const round = open(4)
  drown(round, 0, 1)
  round.run(90)
  assert.ok(Math.hypot(round.crabs[0].x - round.crabs[1].x, round.crabs[0].y - round.crabs[1].y) > 40)
})

test('someone leaves: that counts as off. The last one of two others wins', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  playLiveRound(t, () => null, { onStep: tick => {
    if (tick === 120) t.leave('p2')
    if (tick === 200) t.leave('p3')
  } })
  assert.equal(t.view().stage, 'results', 'and with one left in the room the game ends kindly')
  assert.equal(t.view().endReason, 'too-few-players')
  const three = await table({ players: 3 })
  three.waitForDeadline()
  let shown
  playLiveRound(three, () => null, { onStep: (tick, round) => {
    if (tick === 120) three.leave('p1')
    if (tick === 130) shown = JSON.parse(round.frame(tick).json).f[1][3]
  } })
  assert.equal(shown, STATES.off + STATES.gone)
  assert.ok(!three.tv().last.includes('p1'))
})

test('away counts as off, and whoever comes back is on a float until the next round', async () => {
  const t = await table({ players: 3 })
  t.waitForDeadline()
  const states = {}
  const round = open(3)
  round.run(5, id => (id === 'b' ? { ...nobody, away: true } : nobody))
  states.away = frame(round.world, round.world.step)[1][7]
  round.run(5)
  states.back = frame(round.world, round.world.step)[1][7]
  assert.deepEqual(states, { away: STATES.off + STATES.gone, back: STATES.off })
  assert.equal(round.crabs[1].bumps + round.crabs[0].bumps + round.crabs[2].bumps, 0, 'and nobody gets a point')

  // Away when a round starts: a float is there for them.
  t.lock('p3')
  t.wait(11_000)
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.deepEqual(t.tv().crabs.map(({ off }) => off), [false, false, true])
  t.unlock('p3')
  assert.equal(t.phone('p3').off, true)
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.deepEqual(t.tv().crabs.map(({ off }) => off), [false, false, false])
})

test('two players and one is away: the next round waits for them, and after 30 s the game ends kindly', async () => {
  const lost = async () => {
    const t = await table({ players: 2 })
    t.waitForDeadline()
    t.lock('p2')
    t.wait(11_000)
    endRound(t, ['p1'])
    t.waitForDeadline()
    assert.deepEqual([t.tv().step, t.tv().pill, t.phone('p1').step], ['wait', 'Round 1 of 5', 'wait'])
    assert.equal(t.skip().ok, false)
    return t
  }
  const back = await lost()
  back.unlock('p2')
  assert.deepEqual([back.tv().step, back.tv().pill], ['play', 'Round 2 of 5'])
  assert.deepEqual(back.tv().crabs.map(({ off }) => off), [false, false])
  const gone = await lost()
  gone.wait(30_000)
  assert.deepEqual([gone.view().stage, gone.view().endReason], ['results', 'too-few-players'])
  assert.equal(gone.view().standings[0].score, 3)
  assert.deepEqual(gone.view().moment, { text: 'Stayed on the island longest!', ids: ['p1'] })
})

test('too few people left: the game says how things stood, and nothing that isn\'t so', async () => {
  // Plays these rounds, starts another one, and everybody but these leaves a second into it.
  const cut = async (players, rounds, stay) => {
    const t = await table({ players, options: { rounds: 'three' } })
    t.waitForDeadline()
    for (const [last, bumps] of rounds) {
      endRound(t, last, bumps)
      t.waitForDeadline()
    }
    assert.equal(t.tv().step, 'play')
    playLiveRound(t, () => null, {
      onStep(tick) {
        if (tick === 30) for (const id of t.players()) if (id !== stay) t.leave(id)
      },
    })
    assert.deepEqual([t.view().stage, t.view().endReason], ['results', 'too-few-players'])
    return t.view()
  }
  const first = await cut(2, [], 'p1')
  assert.equal(first.moment ?? null, null, 'nothing was won in the first round yet')
  assert.deepEqual(first.standings.map(({ score }) => score), [0])
  assert.deepEqual((await cut(2, [[['p1']]], 'p1')).moment, { text: 'Stayed on the island longest!', ids: ['p1'] })
  assert.deepEqual((await cut(3, [[['p2']], [['p1'], [4]]], 'p1')).moment, { text: 'Bumped 4 crabs off the island!', ids: ['p1'] },
    'not that it came from behind in the last round')
  assert.equal((await cut(2, [[['p1']]], 'p2')).moment ?? null, null, 'who is left has no points')
  const extra = [[['p1']], [['p2']], [['p1', 'p2']]]
  assert.deepEqual((await cut(2, extra, 'p2')).moment, { text: 'Stayed on the island longest!', ids: ['p2'] },
    'nobody won the extra round')

  // With the points on the screen, and with a locked phone that still has its seat.
  const t = await table({ players: 2 })
  t.waitForDeadline()
  endRound(t, ['p2'], [0, 1])
  t.leave('p1')
  assert.deepEqual(t.view().moment, { text: 'Bumped 1 crab off the island!', ids: ['p2'] })
  const state = { step: 'wait', result: null, totals: { p1: 3, p2: 3 }, before: {}, wins: {}, bumps: {}, extra: false }
  const seats = [{ id: 'p1' }, { id: 'p2' }]
  assert.deepEqual(finished(state, { seats, early: true }), { moment: { text: 'Level when the game stopped!' } })
  assert.equal(finished(state, { seats, early: false }), null)
})

test('a skipped round was not played: no line at the end speaks of it', async () => {
  const early = await table({ players: 2 })
  early.waitForDeadline()
  early.skip()
  assert.deepEqual([early.tv().step, early.tv().pill], ['play', 'Round 2 of 5'])
  early.leave('p1')
  assert.deepEqual([early.view().endReason, early.view().moment ?? null], ['too-few-players', null])

  const three = async (...rounds) => {
    const t = await table({ players: 3, options: { rounds: 'three' } })
    t.waitForDeadline()
    for (const round of rounds) {
      if (round) {
        endRound(t, ...round)
        t.waitForDeadline()
      } else t.skip()
    }
    return t
  }
  const behind = [[['p1']], [['p2'], [0, 1]]]
  assert.equal((await three(...behind, [['p3']])).view().moment.text, 'Bumped 1 crab off the island!')
  assert.equal((await three(...behind, null)).view().moment.text, 'Bumped 1 crab off the island!', 'p2 came from behind, but in round 2')
  const extra = await three([['p1']], [['p2']], null)
  assert.equal(extra.tv().pill, 'Extra round')
  extra.skip()
  assert.deepEqual(extra.view().moment, { text: 'Nobody could bump them off!', ids: ['p1', 'p2'] })
})

test('a latecomer plays at once while the TV explains, and otherwise from the next round', async () => {
  const t = await table({ players: 2 })
  const early = t.join()
  assert.equal(t.phone(early).step, 'ready')
  t.waitForDeadline()
  let late
  playLiveRound(t, () => null, { onStep: tick => { if (tick === 200) late = t.join() } })
  assert.equal(t.phone(late), null)
  t.waitForDeadline()
  assert.equal(t.phone(late).step, 'play')
  assert.equal(new Set(t.tv().crabs.map(({ slot }) => slot)).size, 4, 'a colour each')
})

test('Skip: past the explaining, out of a round without points, and past the points', async () => {
  const t = await table({ players: 2 })
  t.skip()
  assert.equal(t.tv().step, 'play')
  t.skip()
  assert.equal(t.tv().pill, 'Round 2 of 5')
  assert.deepEqual(t.scores(), { p1: 0, p2: 0 })
  endRound(t, ['p1'])
  t.skip()
  assert.equal(t.tv().pill, 'Round 3 of 5')
  const none = await table({ players: 2, options: { rounds: 'three' } })
  for (let i = 0; i < 4; i++) none.skip()
  assert.equal(none.view().stage, 'results')
  assert.equal(none.view().moment, null, 'nobody has a point, so there is no extra round and nobody is praised')
})

test('level after the last round: one more round between them, once, and then they share', async () => {
  const level = async () => {
    const t = await table({ players: 3, options: { rounds: 'three' } })
    t.waitForDeadline()
    endRound(t, ['p1'])
    t.waitForDeadline()
    endRound(t, ['p2'])
    assert.equal(t.tv().level, false)
    t.waitForDeadline()
    endRound(t, ['p3', 'p2', 'p1'])
    assert.equal(t.tv().level, true, 'the TV says so with the points')
    t.waitForDeadline()
    assert.deepEqual([t.tv().step, t.tv().extra, t.tv().pill], ['play', true, 'Extra round'])
    assert.deepEqual(t.tv().crabs.map(({ off }) => off), [false, false, true], 'the others are on floats')
    return t
  }
  const won = await level()
  endRound(won, ['p2'], [0, 1, 5])
  assert.deepEqual(won.scores(), { p1: 4, p2: 8, p3: 1 }, 'and get no points in it')
  assert.equal(won.phone('p3').points, null)
  won.waitForDeadline()
  assert.deepEqual(won.view().moment, { text: 'Won the extra round!', ids: ['p2'] })
  const shared = await level()
  endRound(shared, ['p1', 'p2'])
  shared.waitForDeadline()
  assert.equal(shared.view().stage, 'results')
  assert.deepEqual(shared.view().moment, { text: 'Nobody could bump them off!', ids: ['p1', 'p2'] })
  const skipped = await level()
  skipped.skip()
  assert.deepEqual(skipped.view().standings.map(({ place }) => place), [1, 1, 3])
})

test('the last line says why', async () => {
  const end = async rounds => {
    const t = await table({ players: 3, options: { rounds: 'three' } })
    t.waitForDeadline()
    for (const [last, bumps] of rounds) {
      endRound(t, last, bumps)
      t.waitForDeadline()
    }
    return t.view().moment
  }
  assert.deepEqual(await end([[['p1']], [['p1']], [['p2'], [0, 4]]]), { text: 'Came from behind in the last round!', ids: ['p2'] })
  assert.deepEqual(await end([[['p1']], [['p1']], [['p2']]]), { text: 'Last crab on the island 2 times!', ids: ['p1'] })
  assert.deepEqual(await end([[['p2'], [4]], [['p2', 'p3'], [1]], [['p3'], [1]]]), { text: 'Bumped 6 crabs off the island!', ids: ['p1'] })
  assert.deepEqual(await end([[['p1']], [['p2', 'p3']], [['p2', 'p1']]]), { text: 'Stayed on the island longest!', ids: ['p1'] })
})

test('nobody does anything: the tide takes everybody at once, and the game still ends', async () => {
  const t = await table({ players: 8 })
  playLiveGame(t, () => null)
  assert.equal(t.view().stage, 'results')
  assert.deepEqual(Object.values(t.scores()), new Array(8).fill(6), 'five rounds and the extra one, shared')
})

test('the longest names and eight players fit in every view', async () => {
  const t = await table({ players: 8 })
  t.waitForDeadline()
  endRound(t, t.players(), new Array(8).fill(7))
  assert.ok(Buffer.byteLength(JSON.stringify(t.tv())) < 1024)
})

// Eight crabs that all do everything at the same time, and more in one frame than can really happen.
test('everyone acting at once fits in a frame: dashes, hits, falls and waves in the same four steps', () => {
  let most = 0
  for (let seed = 1; seed <= 20; seed++) {
    const random = mulberry32(seed)
    const round = open(8, { seed })
    const thumbs = {}
    while (over(round.world) === null) {
      round.run(1, id => {
        if (!thumbs[id] || random() < 0.05) thumbs[id] = [random() * 2 - 1, random() * 2 - 1]
        return go(...thumbs[id], round.world.step % 3 === 0)
      })
      most = Math.max(most, JSON.stringify(frame(round.world, round.world.step - 4)).length)
    }
  }
  assert.ok(most < 500, `${most} bytes for four steps`)
  const all = open(8)
  all.world.radius = 243
  all.crabs.forEach(crab => Object.assign(crab, { x: 723.4, y: 504.4, held: true, faceX: -1, faceY: -0.2, charge: 1, dash: 1, slide: 1, off: true, gone: true }))
  all.world.waves = Array.from({ length: 8 }, (_, by) => ({ by, x: 700.2, y: 500.2 }))
  all.world.events = [1, 2, 3, 4].flatMap(n => all.crabs.map((_, i) => [all.world.step - n + 1, n, i, 7]))
  all.world.last = [0, 1, 2, 3, 4, 5, 6, 7]
  const bytes = JSON.stringify(frame(all.world, all.world.step - 4)).length
  assert.ok(bytes < MAX_FRAME_BYTES, `${bytes} bytes`)
})

// Chance alone makes a big difference in few rounds, so the strict line is for SUMO_GAMES=2000.
test('a TV that starts in the busiest moment: the whole scene with its numbers is small', async () => {
  const t = await table({ players: 8, options: { island: 'big' } })
  t.waitForDeadline()
  let most = 0
  playLiveRound(t, (id, tick) => ({ x: tick % 60 < 30 ? 1 : -1, y: tick % 40 < 20 ? 1 : -1, down: tick % 4 === 0 }), {
    onStep(tick, round) { most = Math.max(most, Buffer.byteLength(round.scene().json)) },
  })
  assert.ok(most > 100 && most < 2_048, `${most} bytes`)
})

test('equal crabs are equal: nobody wins too often, and no start is better', () => {
  const rounds = GAMES < 400 ? 160 : 12_000
  for (const players of GAMES < 400 ? [2, 8] : [2, 3, 5, 8]) {
    const wins = new Array(players).fill(0)
    const starts = new Array(players).fill(0)
    for (let seed = 1; seed <= rounds; seed++) {
      const random = mulberry32(seed * 7919 + players)
      const crabs = Array.from({ length: players }, (_, i) => ({ id: names[i], slot: i, little: false, off: false }))
      const made = world({ step: 'play', island: 'normal', crabs }, { random })
      const start = made.crabs.map(({ turn }) => Math.round((turn / Math.PI / 2 + 0.25) * players - 0.5))
      const people = crabs.map(() => person(random))
      const seats = crabs.map(({ id }) => ({ id, away: false }))
      const slots = createSlots()
      const buttons = crabs.map(() => 0)
      let seen = frame(made, 0)
      while (made.ended === null) {
        const time = made.step * STEP_MS
        if (made.step % 2 === 0) {
          crabs.forEach(({ id }, i) => {
            const { x, y, down } = bot.steer({ frame: seen, state: { crabs }, id, me: people[i] })
            if (down !== (buttons[i] % 2 === 1)) buttons[i] += 1
            slots.put(id, 'test', { n: made.step + 1, x: Math.round(x * 100), y: Math.round(y * 100), button: buttons[i] }, time)
          })
        }
        step(made, slots.read(seats, time))
        if (made.step % 3 !== 1) seen = frame(made, made.step)
      }
      for (const i of made.last) {
        wins[i] += players / rounds / made.last.length
        starts[start[i]] += players / rounds / made.last.length
      }
    }
    const [least, most] = rounds < 400 ? [0.35, 2] : [0.8, 1.2]
    assert.ok(wins.every(n => n > least && n < most), `${players} players: ${wins}`)
    assert.ok(starts.every(n => (rounds < 400 ? n > least && n < most : Math.abs(n - 1) < 0.1)), `${players} starts: ${starts}`)
  }
})

test(`${GAMES} games for each number of players end in time, with points that add up`, async t => {
  for (let players = 2; players <= 8; players++) {
    const lengths = { ordinary: [], 'with a little player': [] }
    for (let seed = 1; seed <= GAMES; seed++) {
      const calm = seed % 4 !== 0 // In every fourth game people lock their phones, leave, come and skip.
      const room = await table({ players, seed, little: seed % 3 === 0 ? ['p1'] : [] })
      const random = mulberry32(seed * 31 + players)
      const { steer, onStep } = family(room, seed, id => (seed % 3 === 0 && id === 'p1' ? 'little' : 'normal'))
      const began = room.room.getState().lastNow
      let live = 0
      playLiveGame(room, steer, {
        seed,
        onStep(tick, round) {
          live += 1
          onStep(tick, round)
          if (calm || random() > 0.0015) return
          const ids = room.players()
          const id = ids[Math.floor(random() * ids.length)]
          const what = random()
          if (what < 0.3) room.lock(id)
          else if (what < 0.65) room.unlock(id)
          else if (what < 0.8 && ids.length < 8) room.join()
          else if (what < 0.88) room.leave(id)
          else if (what < 0.94) room.skip()
        },
      })
      assert.equal(room.view().stage, 'results')
      for (const score of Object.values(room.scores())) assert.ok(Number.isInteger(score) && score >= 0 && score <= 80)
      if (calm) lengths[seed % 3 === 0 ? 'with a little player' : 'ordinary'].push((room.room.getState().lastNow - began + live * STEP_MS) / 1000)
    }
    // With a little player there, and most of all with only one other, rounds are over sooner.
    for (const [who, [shortest, longest]] of [['ordinary', bot.length], ['with a little player', [100, bot.length[1]]]]) {
      const all = lengths[who].sort((a, b) => a - b)
      const inside = all.filter(s => s >= shortest && s <= longest).length / all.length
      const at = share => Math.round(all[Math.floor(share * all.length)])
      t.diagnostic(`${players} players, ${who}: ${at(0.5)} s, 95 of 100 between ${at(0.025)} and ${at(0.975)}`)
      assert.ok(inside >= (GAMES < 400 ? 0.8 : 0.95), `${players} players, ${who}: ${inside} of the games take ${shortest} to ${longest} s`)
    }
  }
})
