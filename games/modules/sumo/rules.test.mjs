import assert from 'node:assert/strict'
import test from 'node:test'
import { playLiveGame, playLiveRound } from '../../live/play.mjs'
import { MAX_FRAME_BYTES, STEP_MS, createSlots } from '../../live/world.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { WAIT_MS } from '../../standstill.mjs'
import { startTable } from '../../table.mjs'
import { REACT_STEPS, firstStrength, nextStrength } from '../../rivals.mjs'
import bot, { person } from './bot.test.mjs'
import {
  CREDIT_STEPS, DASH_STEPS, EVENTS, READY_STEPS, REST_STEPS, STATES, TIDE_STEPS, WAIT_STEPS, X, Y,
  finished, frame, over, playSteps, step, world,
} from './rules.mjs'

const GAMES = Number(process.env.SUMO_GAMES ?? 40) // for each number of players
const table = (more = {}) => startTable({ folder: new URL('.', import.meta.url), players: 4, ...more })

// A round without a room, for a look at the world itself.
const nobody = { x: 0, y: 0, held: false, button: false, pressed: false, away: false }
const go = (x, y, pressed = false) => ({ ...nobody, x, y, held: true, pressed })
const press = { ...nobody, pressed: true }
const names = 'abcdefgh'
const PLAY_STEPS = playSteps(3)
function open(crabs, { island = 'normal', seed = 1, wait = false } = {}) {
  const list = typeof crabs === 'number' ? Array.from({ length: crabs }, () => ({})) : crabs
  const made = world({
    step: 'play', island, against: { strength: 0.35 }, crabs: list.map((crab, i) => ({ id: names[i], slot: i, little: false, off: false, ...crab })),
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

const rivalsOf = t => t.tv().crabs.filter(({ id }) => id === null)

// Everybody's phone is off, until the room ends the game.
function everybodyGone(t) {
  for (const id of t.players()) t.lock(id)
  t.wait(11_000)
  t.wait(WAIT_MS)
}

// Ends the round of a table with these people last and these bumps. `stayed`: not all in the water together.
function endRound(t, last, bumps = [], stayed = true) {
  const crabs = t.state().crabs
  const outcome = { stayed, last: last.map(id => crabs.findIndex(crab => crab.id === id)), bumps: crabs.map((_, i) => bumps[i] ?? 0) }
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
    assert.deepEqual([t.tv().last, t.tv().points.p1], [[0], 4])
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
  assert.ok(open(8).world.island > open(2).world.island + 10, 'and more crabs get more sand')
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

test('alone there are three computer crabs, they go when a second person plays, and come back when that one leaves', async () => {
  const t = await table({ players: 1 })
  assert.deepEqual(rivalsOf(t).map(({ slot, name }) => [slot, name]), [[1, 'Salty'], [2, 'Sandy'], [3, 'Shelly']])
  t.waitForDeadline()
  assert.equal(t.tv().step, 'play')
  t.join()
  assert.equal(rivalsOf(t).length, 3, 'not in the middle of a round')
  endRound(t, ['p1'], [2, 1])
  assert.deepEqual([t.scores(), t.tv().against], [{ p1: 5, p2: 0 }, [1, 0]], 'the computer gets no points')
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 0)
  assert.equal(new Set(t.tv().crabs.map(({ slot }) => slot)).size, 2)
  t.leave('p2')
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.equal(rivalsOf(t).length, 3)
  const early = await table({ players: 1 })
  early.join()
  assert.equal(rivalsOf(early).length, 0, 'at once while the TV still explains')
})

test('with Always they fill up to four, and are in no extra round', async () => {
  for (const [players, rivals] of [[1, 3], [2, 2], [3, 1], [4, 0], [8, 0]]) {
    const t = await table({ players, options: { rivals: 'friends' } })
    assert.equal(rivalsOf(t).length, rivals)
    assert.equal(new Set(t.tv().crabs.map(({ slot }) => slot)).size, players + rivals)
  }
  const t = await table({ players: 2, options: { rivals: 'friends', rounds: 'three' } })
  t.waitForDeadline()
  for (const last of [['p1'], ['p2'], [null]]) {
    endRound(t, last)
    assert.equal(t.tv().against, null)
    if (last[0] === null) assert.equal(t.tv().level, true)
    t.waitForDeadline()
  }
  assert.deepEqual([t.tv().extra, rivalsOf(t).length], [true, 0])
  endRound(t, ['p2'])
  t.waitForDeadline()
  assert.deepEqual(t.view().moment, { text: 'Won the extra round!', ids: ['p2'] })
})

test('alone: the end says who won, and nobody is first who lost', async () => {
  const end = async winners => {
    const t = await table({ players: 1, options: { rounds: 'three' } })
    t.waitForDeadline()
    for (const last of winners) {
      endRound(t, last)
      t.waitForDeadline()
    }
    return [t.view().moment.text, t.view().standings[0].place]
  }
  assert.deepEqual(await end([['p1'], [null], ['p1']]), ['You beat the computer 2 to 1.', 1])
  assert.deepEqual(await end([['p1'], [null], [null]]), ['The computer won 2 to 1.', null])
  assert.deepEqual(await end([['p1'], [null], ['p1', null]]), ['You and the computer won 1 each.', null])
})

test('they get stronger when you win and weaker when you lose, and stay gentle for a little player', async () => {
  const after = async (winners, little = []) => {
    const t = await table({ players: 1, options: { rounds: 'seven' }, little })
    const all = [t.state().against.strength]
    t.waitForDeadline()
    for (const last of winners) {
      endRound(t, last)
      all.push(t.state().against.strength)
      t.waitForDeadline()
    }
    return all
  }
  assert.deepEqual(await after([['p1'], [null], ['p1', null]]), [0.35, 0.47, 0.35, 0.35])
  assert.deepEqual((await after(Array(6).fill(['p1']), ['p1'])).slice(0, 2), [0.15, 0.27])
  assert.equal((await after(Array(6).fill(['p1']), ['p1'])).at(-1), 0.5)
})

// Somebody alone in a round, without a room. `strength` is the computer's.
function duel(random, { type = 'normal', strength = 0.35, little = false, onStep = () => {} } = {}) {
  const crabs = [{ id: 'a', slot: 0, little, off: false }, ...[1, 2, 3].map(slot => ({ id: null, slot, little: false, off: false }))]
  const made = world({ step: 'play', island: 'normal', crabs, against: { strength } }, { random })
  const me = person(random, type)
  const seen = [frame(made, 0)]
  let thumb = null
  let down = false
  while (made.ended === null) {
    let pressed = false
    if (made.step % 2 === 0) {
      thumb = bot.steer({ frame: seen[0], state: { crabs }, id: 'a', me })
      pressed = Boolean(thumb?.down) && !down
      down = Boolean(thumb?.down)
    }
    step(made, { a: thumb ? { ...go(thumb.x, thumb.y, pressed) } : nobody }, random)
    seen.push(frame(made, made.step))
    if (seen.length > 4) seen.shift()
    onStep(made)
  }
  return made
}

test('weak, middling and strong thumbs against the computer', t => {
  const rounds = GAMES < 400 ? 100 : 2_000
  const share = options => {
    let won = 0
    for (let seed = 1; seed <= rounds; seed++) won += String(duel(mulberry32(seed * 7919), options).last) === '0' ? 1 : 0
    return won / rounds
  }
  const tenGames = (type, little = false) => { // Of five rounds each, and the strength follows.
    let [won, all] = [0, 0]
    for (let game = 1; game <= rounds / 10; game++) {
      let strength = firstStrength(little)
      for (let n = 0; n < 5; n++) {
        const { last } = duel(mulberry32(game * 331 + n), { type, strength, little })
        const result = String(last) === '0' ? true : last.includes(0) ? null : false
        strength = nextStrength(strength, result, little)
        won += result ? 1 : 0
        all += 1
      }
    }
    return won / all
  }
  const shares = { weak: tenGames('slow'), middling: tenGames('normal'), strong: tenGames('good'), little: tenGames('little', true) }
  t.diagnostic(Object.entries(shares).map(([who, n]) => `${who}: ${Math.round(n * 100)}% of the rounds`).join(', '))
  const slack = GAMES < 400 ? 0.12 : 0
  const inside = (n, least, most) => assert.ok(n >= least - slack && n <= most + slack, `${JSON.stringify(shares)}`)
  inside(shares.weak, 0.3, 0.55)
  inside(shares.middling, 0.4, 0.6)
  inside(shares.strong, 0.5, 0.75)
  inside(shares.little, 0.45, 0.75)
  assert.ok(share({ strength: 0 }) > share({ strength: 1 }) + 0.25, 'and strength is worth something')
  // The strength goes on from game to game, so its two ends must be out of reach of the strong and the weak.
  const ends = [share({ type: 'slow', strength: 0 }), share({ type: 'good', strength: 1 })]
  t.diagnostic(`at the ends: ${ends}`)
  assert.ok(ends[0] > 0.5 && ends[1] < 0.72, `${ends}`)
  assert.ok(share({ type: 'untouched' }) < 0.1)
})

test('computer crabs move by the same rules, react late, and are pushed off by a good dash', () => {
  // The same thumb takes a person's crab to the same place, however strong the computer is.
  let [pushed, falls, onEdge, steps] = [0, 0, 0, 0]
  for (let seed = 1; seed <= 30; seed++) {
    duel(mulberry32(seed), { type: 'good', strength: seed % 2, onStep(made) {
      const { crabs, events, radius } = made
      for (const crab of crabs.slice(1)) {
        assert.ok(crab.dash > 0 || crab.slide > 0 || crab.touched > 0 || Math.hypot(crab.dx, crab.dy) <= 13.5 + 0.01)
        assert.equal(crab.little, false)
        if (crab.off || made.step < WAIT_STEPS) continue
        steps += 1
        if (out(crab) > radius - 15) onEdge += 1
      }
      for (const [at, kind, i, by] of events) if (at === made.step && kind === EVENTS.fall && i > 0) { falls += 1; pushed += by === 0 ? 1 : 0 }
    } })
  }
  assert.ok(pushed > 20, `${pushed} of ${falls} pushed off by the person`)
  assert.ok(onEdge / steps < 0.25, `at the edge ${onEdge} of ${steps} steps`)
})

test('a computer crab knows only what the TV showed a quarter of a second ago', () => {
  // Two worlds that are the same but for the last steps, and for what no screen shows.
  const start = () => {
    const random = mulberry32(3)
    const made = world({ step: 'play', island: 'normal', against: { strength: 1 },
      crabs: [{ id: 'a', slot: 0 }, { id: null, slot: 1 }].map(crab => ({ little: false, off: false, ...crab })) }, { random })
    for (let i = 0; i < WAIT_STEPS + 40; i++) step(made, { a: nobody }, random)
    return made
  }
  const thumbs = change => {
    const made = start()
    const random = mulberry32(9)
    made.crabs[1].mind.next = 0
    change(made)
    const seen = []
    for (let i = 0; i < REACT_STEPS; i++) {
      step(made, { a: nobody }, random)
      made.crabs[1].mind.next = 0
      seen.push(made.crabs[1].mind.thumb)
    }
    return seen
  }
  const same = thumbs(() => {})
  assert.deepEqual(thumbs(({ crabs }) => { crabs[0].x += 40; crabs[0].rest = 50; crabs[0].wish = 3 }), same, 'a person jumps, and it has not seen that yet')
  assert.notDeepEqual(thumbs(({ seen }) => { for (const picture of seen) picture[1][0] += 60 }), same)
})

test('nobody watches the computer play against itself: when the person is off, the tide comes', () => {
  const random = mulberry32(5)
  const made = world({ step: 'play', island: 'normal', against: { strength: 1 },
    crabs: [{ id: 'a', slot: 0 }, ...[1, 2, 3].map(slot => ({ id: null, slot }))].map(crab => ({ little: false, off: false, ...crab })) }, { random })
  for (let i = 0; i < WAIT_STEPS + 5; i++) step(made, { a: nobody }, random)
  place(made.crabs[0], 900, 0)
  step(made, { a: nobody }, random)
  step(made, { a: nobody }, random)
  assert.equal(made.left, TIDE_STEPS)
})

test('everyone starts in another place each round', () => {
  const starts = new Set()
  for (let seed = 1; seed <= 40; seed++) starts.add(open(5, { seed, wait: true }).crabs[0].turn.toFixed(2))
  assert.equal(starts.size, 5)
})

test('a dash from the middle is not enough: one hit never takes a crab from the middle to the water', () => {
  for (const island of ['normal', 'big']) {
    const round = open(2, { island })
    place(round.crabs[0], -80, 0)
    place(round.crabs[1], 0, 0)
    round.run(60, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    assert.ok(round.crabs[1].x > X + 40 && !round.crabs[1].off, `${round.crabs[1].x - X}`)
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

test('a little player pushes a bit harder', () => {
  const pushes = little => {
    const round = open([{ little }, {}])
    place(round.crabs[0], -70, 90)
    place(round.crabs[1], 0, 90)
    round.run(60, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    return round.crabs[1].x - X
  }
  const more = pushes(true) / pushes(false)
  assert.ok(more > 1.1 && more < 1.4, `${more}`)
})

test('the wet sand in the middle: whoever stays on it wobbles and is pushed much farther, little or not', () => {
  const LOOSE = 32
  const pushed = (steps, little = false) => {
    const round = open([{}, { little }])
    place(round.crabs[0], 0, -150)
    place(round.crabs[1], 0, 0)
    round.run(steps)
    const shown = Boolean(frame(round.world, round.world.step)[1][7] & LOOSE)
    place(round.crabs[0], -70, 0)
    round.run(40, (id, i) => (id === 'a' && i < 8 ? go(1, 0, i === 0) : nobody))
    assert.ok(!round.crabs[1].off, 'still not from the middle to the water')
    return { shown, far: round.crabs[1].x - X }
  }
  const [soon, late, little] = [pushed(5), pushed(25), pushed(25, true)]
  assert.deepEqual([soon.shown, late.shown], [false, true])
  assert.ok(late.far > soon.far * 1.5, `${soon.far} ${late.far}`)
  assert.equal(little.far, late.far)
  // Walking off it helps, and the dry sand never does that.
  const round = open(2)
  place(round.crabs[0], 0, 0)
  place(round.crabs[1], 0, -130)
  round.run(60)
  round.run(30, id => (id === 'a' ? go(1, 0) : nobody))
  round.run(60)
  assert.deepEqual([0, 1].map(i => frame(round.world, round.world.step)[1][i * 4 + 3] & LOOSE), [0, 0])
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

test('after a while the tide comes in, and 13 s later nobody is on a big island', () => {
  const round = open(3)
  const { island } = round.world
  place(round.crabs[0], 10, 0)
  place(round.crabs[1], -100, 0)
  place(round.crabs[2], 45, 60)
  round.run(PLAY_STEPS - TIDE_STEPS)
  assert.equal(round.world.radius, island)
  assert.equal(frame(round.world, round.world.step)[0][3], 0)
  round.run(30)
  assert.ok(round.world.radius < island)
  assert.equal(frame(round.world, round.world.step)[0][3], 1)
  round.run(TIDE_STEPS - 30)
  assert.ok(round.crabs[1].off && round.crabs[2].off)
  assert.deepEqual(round.world.last, [0])
  assert.ok(round.world.ended <= WAIT_STEPS + PLAY_STEPS)
  assert.ok(open(8).world.left < open(4).world.left, 'and with many it is over sooner')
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
  assert.deepEqual([together.world.last, together.world.stayed, late.world.stayed], [[0, 1], false, true])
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
  place(b, 100, 0)
  place(c, 0, -120)
  place(d, 0, 120)
  round.run(1, id => (id === 'a' ? press : nobody))
  assert.equal(frame(round.world, round.world.step)[2].length, 3)
  round.run(58, id => (id === 'a' ? press : nobody))
  assert.ok(b.x > X + 140 && !b.off, `pushed ${b.x - X - 100}`)
  assert.equal(b.hitBy.by, 0)
  assert.deepEqual(kinds(round).filter(kind => kind === EVENTS.wave).length, 1, 'one at a time')
  place(b, round.world.radius - 12, 0)
  round.run(20)
  round.run(65, id => (id === 'a' ? press : nobody))
  assert.deepEqual([b.off, a.bumps], [true, 1], 'and near the other edge it takes a crab off')
})

// The phone hears nothing during a round. It fills its button up 2 s after each press, and this has to be so.
test('from press to press it is 2 s and every press that counts does something, whatever happens to the crab', () => {
  let [presses, hit, fell] = [0, 0, 0]
  for (let seed = 1; seed <= 80; seed++) {
    const random = mulberry32(seed)
    const round = open(4, { seed, wait: true })
    const free = new Array(4).fill(WAIT_STEPS + 1) // The step from which each one can go.
    const due = [] // [crab, the step it has to have done something by]
    const thumbs = {}
    while (over(round.world) === null) {
      const now = round.world.step + 1
      round.run(1, id => {
        const i = names.indexOf(id)
        if (!thumbs[id] || random() < 0.1) thumbs[id] = [random() * 2 - 1, random() * 2 - 1]
        const pressed = random() < 0.12
        if (pressed && free[i] - now < 8) {
          const from = Math.max(now, free[i])
          due.push([i, from + READY_STEPS])
          free[i] = from + 60
        }
        return go(...thumbs[id], pressed)
      })
      hit += round.crabs.filter(({ charge, hitBy }) => charge > 0 && hitBy?.at === round.world.step).length
      for (const [, kind, i] of round.world.events.filter(([at]) => at === round.world.step)) {
        if (kind === EVENTS.fall && due.some(([crab]) => crab === i)) fell += 1
        if (kind !== EVENTS.dash && kind !== EVENTS.wave) continue
        const n = due.findIndex(([crab]) => crab === i)
        assert.notEqual(n, -1, `seed ${seed}, step ${now}: the phone's button is still filling up`)
        due.splice(n, 1)
        presses += 1
      }
      for (const [i, by] of due) assert.ok(now <= by, `seed ${seed}, step ${now}: crab ${i} did nothing with a press`)
    }
  }
  assert.ok(presses > 600 && hit > 10 && fell > 0, `${presses} presses, ${hit} hit and ${fell} fallen before they could dash`)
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
  assert.deepEqual([t.tv().step, t.tv().last], ['count', [0]])
  t.waitForDeadline()
  assert.deepEqual([t.tv().step, rivalsOf(t).length], ['play', 3], 'and with one left the computer crabs come')
  const three = await table({ players: 3 })
  three.waitForDeadline()
  let shown
  playLiveRound(three, () => null, { onStep: (tick, round) => {
    if (tick === 120) three.leave('p1')
    if (tick === 130) shown = JSON.parse(round.frame(tick).json).f[1][3]
  } })
  assert.equal(shown, STATES.off + STATES.gone)
  assert.ok(!three.tv().last.includes(0))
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
  assert.deepEqual(round.events.map(([, ...what]) => what), [[EVENTS.fall, 1]], 'with a splash, once')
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

test('two players and one is away: the other one plays on against the computer', async () => {
  const t = await table({ players: 2 })
  t.waitForDeadline()
  t.lock('p2')
  t.wait(11_000)
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.deepEqual([t.tv().step, t.tv().pill, rivalsOf(t).length], ['play', 'Round 2 of 5', 3])
  assert.deepEqual(t.tv().crabs.map(({ off }) => off), [false, true, false, false, false])
  t.unlock('p2')
  assert.equal(rivalsOf(t).length, 3, 'not in the middle of a round')
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.deepEqual(t.tv().crabs, [{ id: 'p1', slot: 0, off: false }, { id: 'p2', slot: 1, off: false }])
})

test('nobody has a phone on: the points wait for them, and after a few minutes the game ends kindly', async () => {
  const lost = async () => {
    const t = await table({ players: 2 })
    t.waitForDeadline()
    endRound(t, ['p1'])
    t.lock('p1')
    t.lock('p2')
    t.wait(11_000)
    if (t.tv().step === 'play') endRound(t, ['p1'])
    const { step } = t.tv()
    t.wait(60_000)
    assert.deepEqual([t.tv().step, t.view().paused], [step, 'away'])
    return t
  }
  const back = await lost()
  back.unlock('p2')
  while (back.tv().step !== 'play') back.waitForDeadline()
  assert.deepEqual([back.tv().step, rivalsOf(back).length], ['play', 3])
  const gone = await lost()
  gone.wait(WAIT_MS)
  assert.deepEqual([gone.view().stage, gone.view().endReason], ['results', 'too-few-players'])
  assert.deepEqual(gone.view().moment.ids, ['p1'])
})

test('seven locked phones and one player: no colour is free, so it waits, and it never waits for ever', async () => {
  const t = await table({ players: 8 })
  t.waitForDeadline()
  for (const id of t.players().slice(1)) t.lock(id)
  t.wait(11_000)
  endRound(t, ['p1'])
  t.waitForDeadline()
  assert.equal(t.tv().step, 'wait')
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
})

test('nobody left: the game says how things stood, and nothing that isn\'t so', async () => {
  // Plays these rounds, starts another one, and everybody but this one leaves a second into it, and their phone is off.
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
        if (tick !== 30) return
        for (const id of t.players()) if (id !== stay) t.leave(id)
        everybodyGone(t)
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
  everybodyGone(t)
  assert.deepEqual(t.view().moment, { text: 'Bumped 1 crab off the island!', ids: ['p2'] })
  const state = { step: 'wait', result: null, totals: { p1: 3, p2: 3 }, before: {}, wins: {}, bumps: {}, extra: false, against: { alone: null } }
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
  everybodyGone(early)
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
  assert.deepEqual(extra.view().moment, { text: 'They share it!', ids: ['p1', 'p2'] }, 'both were bumped off in a round')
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
  for (const [stayed, text] of [[true, 'Nobody could bump them off!'], [false, 'They share it!']]) {
    const shared = await level()
    endRound(shared, ['p1', 'p2'], [], stayed)
    shared.waitForDeadline()
    assert.equal(shared.view().stage, 'results')
    assert.deepEqual(shared.view().moment, { text, ids: ['p1', 'p2'] })
  }
  const skipped = await level()
  skipped.skip()
  assert.deepEqual(skipped.view().standings.map(({ place }) => place), [1, 1, 3])
})

test('level, but one of the two is away: no extra round, and they share it', async () => {
  const t = await table({ players: 3, options: { rounds: 'three' } })
  t.waitForDeadline()
  for (const last of [['p1'], ['p2']]) {
    endRound(t, last)
    t.waitForDeadline()
  }
  t.lock('p2')
  t.wait(11_000)
  endRound(t, ['p1', 'p2', 'p3'])
  assert.equal(t.tv().level, false)
  t.waitForDeadline()
  assert.equal(t.view().stage, 'results')
  assert.equal(t.view().moment.text, 'They share it!')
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

// A round without a room: quick enough for thousands. The first of `types` can be a little one.
function quickRound(types, random, little = false) {
  const crabs = types.map((_, i) => ({ id: names[i], slot: i, little: little && i === 0, off: false }))
  const made = world({ step: 'play', island: 'normal', crabs, against: { strength: 0.35 } }, { random })
  const start = made.crabs.map(({ turn }) => Math.round((turn / Math.PI / 2 + 0.25) * types.length - 0.5))
  const people = types.map(type => person(random, type))
  const seats = crabs.map(({ id }) => ({ id, away: false }))
  const slots = createSlots()
  const buttons = crabs.map(() => 0)
  let seen = frame(made, 0)
  while (made.ended === null) {
    const time = made.step * STEP_MS
    if (made.step % 2 === 0) {
      crabs.forEach(({ id }, i) => {
        const thumb = bot.steer({ frame: seen, state: { crabs }, id, me: people[i] })
        if (!thumb) return
        if (thumb.down !== (buttons[i] % 2 === 1)) buttons[i] += 1
        slots.put(id, 'test', { n: made.step + 1, x: Math.round(thumb.x * 100), y: Math.round(thumb.y * 100), button: buttons[i] }, time)
      })
    }
    step(made, slots.read(seats, time))
    if (made.step % 3 !== 1) seen = frame(made, made.step)
  }
  return { last: made.last, bumps: made.crabs.map(({ bumps }) => bumps), start }
}

test('equal crabs are equal: nobody wins too often, and no start is better', () => {
  const rounds = GAMES < 400 ? 160 : 12_000
  for (const players of GAMES < 400 ? [2, 8] : [2, 3, 5, 8]) {
    const wins = new Array(players).fill(0)
    const starts = new Array(players).fill(0)
    for (let seed = 1; seed <= rounds; seed++) {
      const { last, start } = quickRound(new Array(players).fill('normal'), mulberry32(seed * 7919 + players))
      for (const i of last) {
        wins[i] += players / rounds / last.length
        starts[start[i]] += players / rounds / last.length
      }
    }
    const [least, most] = rounds < 400 ? [0.35, 2] : [0.8, 1.2]
    assert.ok(wins.every(n => n > least && n < most), `${players} players: ${wins}`)
    assert.ok(starts.every(n => (rounds < 400 ? n > least && n < most : Math.abs(n - 1) < 0.1)), `${players} starts: ${starts}`)
  }
})

// Shares of an equal share: 1 is as often as everybody else. Games of five rounds, with their points.
function shareOf(type, players, games, little = true) {
  let [won, rounds] = [0, 0]
  for (let seed = 1; seed <= games; seed++) {
    const random = mulberry32(seed * 7919 + players)
    const points = new Array(players).fill(0)
    for (let n = 0; n < 5; n++) {
      const { last, bumps } = quickRound([type, ...new Array(players - 1).fill('normal')], random, little)
      bumps.forEach((more, i) => { points[i] += more + (last.includes(i) ? Math.max(1, Math.round(3 / last.length)) : 0) })
      if (last.includes(0)) rounds += players / last.length / games / 5
    }
    const best = points.filter(sum => sum === Math.max(...points)).length
    if (points[0] === Math.max(...points)) won += players / best / games
  }
  return { rounds, games: won }
}

test('Little player helps a small child up to an equal chance, and nobody wins by holding the middle', t => {
  const long = GAMES >= 400
  const games = long ? 600 : 60
  const tell = (what, players, share) => t.diagnostic(`${players} players, ${what}: ${share.rounds.toFixed(2)} of an equal share of the rounds, ${share.games.toFixed(2)} of the games`)
  for (const players of [2, 3, 5, 8]) {
    const nearest = shareOf('nearest', players, games)
    tell('runs at the nearest crab', players, nearest)
    const [least, most] = long ? [0.95, 1.55] : [0.8, 1.7]
    assert.ok(nearest.rounds > least && nearest.rounds < most, `${players} players: ${nearest.rounds}`)
    if (long) assert.ok(nearest.games > least && nearest.games < most, `${players} players: ${nearest.games}`)
    const middle = shareOf('middle', players, games)
    tell('holds the middle', players, middle)
    assert.ok(middle.rounds < most && middle.games < most, `${players} players: ${middle.rounds} ${middle.games}`)
    if (players > 2) assert.ok(middle.rounds > 0.3, `${players} players: ${middle.rounds}`) // It isn't hopeless.
    const untouched = shareOf('untouched', players, long ? 200 : 20)
    tell('a phone nobody touches', players, untouched)
    assert.ok(untouched.rounds < 0.2 && untouched.games < 0.2, `${players} players: ${untouched.rounds}`)
    if (!long) continue
    tell('holds the middle, not little', players, shareOf('middle', players, 300, false))
    tell('runs at the nearest crab, not little', players, shareOf('nearest', players, 300, false))
  }
})

test(`${GAMES} games for each number of players end in time, with points that add up`, async t => {
  for (let players = 1; players <= 8; players++) {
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
    // A small child who wanders about falls sooner, and with only one other that is the end of the round.
    for (const [who, [shortest, longest]] of [['ordinary', bot.length], ['with a little player', [players <= 2 ? 95 : 110, bot.length[1]]]]) {
      const all = lengths[who].sort((a, b) => a - b)
      const inside = all.filter(s => s >= shortest && s <= longest).length / all.length
      const at = share => Math.round(all[Math.floor(share * all.length)])
      t.diagnostic(`${players} players, ${who}: ${at(0.5)} s, 95 of 100 between ${at(0.025)} and ${at(0.975)}`)
      assert.ok(inside >= (GAMES < 400 ? 0.8 : 0.95), `${players} players, ${who}: ${inside} of the games take ${shortest} to ${longest} s`)
    }
  }
})
