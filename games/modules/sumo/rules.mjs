// Crab Sumo: everyone is a crab on a round island. Bump the others into the water. The last one on it wins.
//
// ready -> play, a live round -> count, the points -> play again or over.
// Somebody alone plays against three computer crabs, until a second person comes in. See "Computer crabs" below.
// wait: nobody's phone is on, so there's nobody to play. The room ends the game after a while.
// When people are level after the last round there is one extra round between them, once.

import { REACT_STEPS, RIVAL_NAMES, byStrength, computerPlayers, endAgainst, firstStrength, nextStrength, seeLate } from '../../rivals.mjs'
import { littleOnes, whoPlays } from '../../rounds.mjs'

const READY_MS = 6_500
const COUNT_MS = 3_500
const NOBODY_MS = 30_000
const ROUNDS = { three: 3, five: 5, seven: 7 }
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7] // A colour each. It stays theirs for the whole game.
const WIN = 3

export const actions = {}

export const start = ({ seats, options, now }) => ({
  state: withPlayers({
    step: 'ready', round: 0, rounds: ROUNDS[options.rounds], extra: false, island: options.island, slots: {}, crabs: [],
    totals: {}, before: {}, wins: {}, bumps: {}, result: null, moment: null, playedAt: null, dueAt: now + READY_MS,
    rivals: options.rivals, strength: firstStrength(littleOnes(seats).length > 0), alone: null, won: 0, lost: 0,
  }, seats),
})

// Everyone gets a crab. Whoever is away now, or isn't in the extra round, starts on a float. A crab whose id is null is
// the computer's: there are none in the extra round.
function withPlayers(state, seats, level = null) {
  const playing = level ?? whoPlays(seats)
  const slots = Object.fromEntries(seats.filter(({ id }) => id in state.slots).map(({ id }) => [id, state.slots[id]]))
  for (const { id } of seats) slots[id] ??= SLOTS.find(slot => !Object.values(slots).includes(slot))
  const little = littleOnes(seats)
  const crabs = seats.map(({ id }) => ({ id, slot: slots[id], little: little.includes(id), off: !playing.includes(id) }))
  const free = SLOTS.filter(slot => !Object.values(slots).includes(slot))
  const rivals = level || playing.length === 0 ? 0 : computerPlayers({ people: playing.length, rivals: state.rivals, free: free.length })
  for (const slot of free.slice(0, rivals)) crabs.push({ id: null, slot, little: false, off: false })
  return { ...state, slots, crabs }
}

const enough = crabs => crabs.filter(({ off }) => !off).length > 1

// While a round is being played there's no deadline.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats, now)
  if (state.step === 'play') return count(state, outcome, now)
  if (state.step === 'wait') return end(state, seats)
  return next(state, seats, now)
}

function play(state, seats, now) {
  const after = withPlayers({ ...state, result: null, playedAt: now }, seats)
  return { state: enough(after.crabs)
    ? { ...after, step: 'play', round: state.round + 1, dueAt: null }
    : { ...after, step: 'wait', dueAt: now + NOBODY_MS }, window: true }
}

// Two who share it get 2 each, and more get 1 each.
const share = people => Math.max(1, Math.round(WIN / people))

function count(state, { last, stayed, bumps }, now) {
  const result = { last, stayed, points: {}, bumps: {} }
  const add = (list, more) => Object.fromEntries([...new Set([...Object.keys(list), ...Object.keys(more)])]
    .map(id => [id, (list[id] ?? 0) + (more[id] ?? 0)]))
  state.crabs.forEach(({ id, off }, i) => {
    if (id === null || (state.extra && off)) return // The extra round is only between those who are level.
    result.bumps[id] = bumps[i]
    result.points[id] = bumps[i] + (last.includes(i) ? share(last.length) : 0)
  })
  const wins = last.length === 1 && state.crabs[last[0]].id !== null ? { [state.crabs[last[0]].id]: 1 } : {}
  return {
    state: {
      ...state, step: 'count', result, before: state.totals, totals: add(state.totals, result.points),
      wins: add(state.wins, wins), bumps: add(state.bumps, result.bumps), dueAt: now + COUNT_MS, ...againstRivals(state, last),
    },
    points: result.points,
    window: true,
  }
}

// How the round went between people and the computer. `alone` is who played every round so far alone against it, null
// before the first round and false once somebody else played.
function againstRivals(state, last) {
  const people = state.crabs.filter(({ id, off }) => id !== null && !off)
  const alone = people.length === 1 && [null, people[0].id].includes(state.alone) ? people[0].id : false
  if (!state.crabs.some(({ id }) => id === null)) return { alone }
  const rivals = last.filter(i => state.crabs[i].id === null).length
  const won = rivals === 0 ? true : rivals === last.length ? false : null
  return {
    alone,
    won: state.won + (won === true ? 1 : 0),
    lost: state.lost + (won === false ? 1 : 0),
    strength: nextStrength(state.strength, won, people.some(({ little }) => little)),
  }
}

const lastOnes = ({ crabs, result }) => result.last.map(i => crabs[i].id)
const mostOf = (seats, totals) => Math.max(0, ...seats.map(({ id }) => totals[id] ?? 0))

// Who is in the extra round: those with the most points, when there are two or more of them here.
function level(state, seats) {
  if (state.extra || state.round < state.rounds) return []
  const most = mostOf(seats, state.totals)
  const ids = whoPlays(seats).filter(id => most > 0 && state.totals[id] === most)
  return ids.length > 1 ? ids : []
}

function next(state, seats, now) {
  if (state.round < state.rounds) return play(state, seats, now)
  const ids = level(state, seats)
  if (ids.length > 0) return { state: withPlayers({ ...state, step: 'play', extra: true, result: null, playedAt: now, dueAt: null }, seats, ids), window: true }
  return end(state, seats)
}

const end = (state, seats) => ({ state: { ...state, step: 'over', moment: momentOf(state, seats), dueAt: null }, window: true })

// One line that says why the winner won. `before` is how things stood before the last round.
// `early`: the game was cut short, so nothing about a last or an extra round. Neither when that one was skipped:
// a round has a `result` only once it was played.
function momentOf(state, seats, early = false) {
  const { totals, before, wins, bumps, extra, result } = state
  const played = !early && result !== null
  const most = mostOf(seats, totals)
  if (most === 0) return null
  const winners = seats.map(({ id }) => id).filter(id => totals[id] === most)
  if (winners.length > 1) {
    if (early) return { text: 'Level when the game stopped!' }
    const stayed = extra && played && result.stayed && winners.every(id => lastOnes(state).includes(id))
    return { text: stayed ? 'Nobody could bump them off!' : 'They share it!' }
  }
  const [id] = winners
  if (extra && played) return { text: 'Won the extra round!' }
  if (played && (before[id] ?? 0) < mostOf(seats, before)) return { text: 'Came from behind in the last round!' }
  if (wins[id] > 1) return { text: `Last crab on the island ${wins[id]} times!` }
  if (bumps[id] > 0) return { text: `Bumped ${bumps[id]} ${bumps[id] === 1 ? 'crab' : 'crabs'} off the island!` }
  return { text: 'Stayed on the island longest!' }
}

export const act = () => ({ refuse: 'unknown' })

// Until the first round starts, whoever comes in can still play in it.
export function seat(state, { seats, now }) {
  if (state.step === 'ready') return { state: withPlayers(state, seats) }
  if (state.step === 'wait' && enough(withPlayers(state, seats).crabs)) return play(state, seats, now)
  return { state }
}

export function skip(state, { seats, now }) {
  if (state.step === 'wait') return { refuse: 'not-now' }
  if (state.step === 'ready') return play(state, seats, now)
  return next(state, seats, now)
}

// `early`: nobody is left to play. Then it says how things stood, once somebody here has a point.
export function finished(state, { seats, early }) {
  if ((early || state.step === 'over') && seats.some(({ id }) => id === state.alone)) return endAgainst(state.alone, state.won, state.lost)
  if (state.step === 'over') return { moment: state.moment }
  const moment = early ? momentOf(state, seats, true) : null
  return moment && { moment }
}

const pill = state => (state.step === 'ready' ? '' : state.extra ? 'Extra round' : `Round ${Math.max(1, state.round)} of ${state.rounds}`)

function named(crabs) {
  const rivals = crabs.filter(({ id }) => id === null)
  return crabs.map(crab => ({ id: crab.id, slot: crab.slot, off: crab.off, ...(crab.id === null ? { name: RIVAL_NAMES[rivals.indexOf(crab)] } : {}) }))
}

export const tv = (state, { seats }) => ({
  step: state.step,
  crabs: named(state.crabs),
  extra: state.extra,
  last: state.result?.last ?? [],
  points: state.result?.points ?? {},
  against: state.step === 'count' && state.alone ? [state.won, state.lost] : null, // rounds won, by the person and by the computer
  level: state.step === 'count' && level(state, seats).length > 0,
  pill: pill(state),
})

export function phone(state, { player, now }) {
  const me = state.crabs.find(({ id }) => id === player.id)
  if (!me) return null
  const { result } = state
  return {
    step: state.step,
    slot: me.slot,
    off: me.off,
    last: result ? lastOnes(state).includes(player.id) : false,
    shared: result ? result.last.length > 1 : false,
    bumps: result?.bumps[player.id] ?? 0,
    points: result?.points[player.id] ?? null,
    goMs: Math.max(0, state.playedAt + WAIT_STEPS * 1000 / STEPS - now), // until the crabs may walk
    againMs: AGAIN_STEPS * 1000 / STEPS,
    earlyMs: (WISH_STEPS - 1) * 1000 / STEPS,
    pill: pill(state),
  }
}

// --- The live round ---

// The picture is 960 by 540, and the island is in the middle.
export const X = 480
export const Y = 284 // A little low: the animals stand up above their crabs.
export const STEPS = 30 // in a second
export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: crabs only turn and hop, so everyone finds their own
// How long a round is at most: shorter with many, so whoever is out first isn't out for long.
export const playSteps = crabs => Math.min(27, 31 - crabs) * STEPS
export const TIDE_STEPS = 13 * STEPS // The tide comes in for this long, and then it's over.
const END_STEPS = 60 // The last crab has the island to itself.
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.

const ISLAND = { 2: 194, 3: 197, 4: 198, 5: 199, 6: 201, 7: 203, 8: 206 } // by how many are on it
const BIG = 1.12
const BIGGEST = 214 // The floats around it must stay in the picture.
const SMALLEST = 34 // Too small for two that don't lean on each other.

const BODY = 29 // Two that touch still show who they are: a crab's picture is about 80 wide.
const WALK = 4.8 // Pixels a step.
const FULL_PUSH = 0.7 // This far out is full speed: a short thumb shouldn't mean a slow crab.
const GRIP = 0.24
const SLIDING = 0.1 // A crab that was hit hardly holds on.
const TOES = 7 // Walking stops this far from the edge. A bump, the tide or its own charge takes a crab off.

export const READY_STEPS = 6 // It crouches first, so the others can see it coming.
export const DASH_STEPS = 9
export const REST_STEPS = 45
const AGAIN_STEPS = READY_STEPS + DASH_STEPS + REST_STEPS // From press to press, whatever happens: the phone counts along.
const WISH_STEPS = 8 // A press that's a little early still counts.
const DASH = 13.5
const HIT = 0.42 // How much of the speed goes to the one that's hit,
const LOST = 0.85 // and how much the one that hits loses.
const LITTLE = 0.5 // A little one is pushed this much as far,
const LITTLE_HIT = 1.38 // and pushes this much harder,
const LITTLE_HIT_ONE = 1.22 // or this much against just one other.
const SOFT = 0.5 // The sand is wet out to here, seen from the middle, and it shrinks with the island,
const SOFT_MOST = 80 // but never farther than this.
const SOFT_STEPS = 25 // Whoever stays on it this long wobbles until they walk off,
const LOOSE = 3.2 // and is pushed this much as far, little or not. So nobody wins by holding the middle.
const HARD = 8
const COUNTS = 1.5 // A touch slower than this isn't a push.
export const CREDIT_STEPS = 2 * STEPS

const FLOAT = 46 // This far outside the edge,
const FLOAT_HIGH = 220 // but always in the picture,
const FLOAT_LEAST = 160 // and never so close that they hide the last fight.
const PADDLE = 5
const WAVE = 8
const WAVE_STEPS = 52
const WAVE_WIDE = 20
const WAVE_PUSH = 10.5

export const EVENTS = { hop: 0, dash: 1, bump: 2, hit: 3, fall: 4, wave: 5, wet: 6 }
export const STATES = { ready: 1, dash: 2, slide: 4, off: 8, gone: 16, loose: 32 }

const still = () => ({ dx: 0, dy: 0, held: false, charge: 0, dash: 0, rest: 0, wish: 0, slide: 0, touched: 0, sunk: 0 })
const isRival = ({ id }) => id === null

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const on = state.crabs.filter(crab => !crab.off).length
  const island = Math.min(BIGGEST, Math.round(ISLAND[on] * (state.island === 'big' ? BIG : 1)))
  // Everyone starts the same way from the middle, in a new order each round.
  const places = state.crabs.map((_, i) => i)
  for (let i = places.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]]
  }
  const order = places.filter(i => !state.crabs[i].off)
  const made = {
    step: 0,
    left: playSteps(on),
    island,
    radius: island,
    littleHit: on === 2 ? LITTLE_HIT_ONE : LITTLE_HIT,
    ended: null, // The step the round ended,
    last: [], // who was last on the island,
    stayed: false, // and whether they're still on it, or fell in together.
    crabs: state.crabs.map(({ id, little, off }, i) => {
      const turn = ((off ? places.indexOf(i) / places.length : (order.indexOf(i) + 0.5) / on) - 0.25) * Math.PI * 2
      return {
        id, little, off, gone: false, turn,
        x: X + Math.cos(turn) * island * 0.66, y: Y + Math.sin(turn) * island * 0.66,
        faceX: -Math.cos(turn), faceY: -Math.sin(turn), ...still(), hitBy: null, bumps: 0, ...(id === null ? { mind: { next: 0, thumb: HANDS_OFF } } : {}),
      }
    }),
    waves: [], // { by, x, y, dx, dy, left }
    events: [], // [step, event, crab, and for a fall who pushed or -1]
    strength: state.strength,
    seen: [], // The last frames, for the computer crabs.
  }
  for (const crab of made.crabs) if (crab.off) Object.assign(crab, floatAt(made, crab.turn))
  return made
}

export function step(world, inputs, random) {
  const { crabs } = world
  const picture = crabs.some(isRival) ? seeLate(world.seen, frame(world, world.step)) : null
  world.step += 1
  const waiting = world.step <= WAIT_STEPS
  const playing = !waiting && world.ended === null
  if (playing) {
    world.left -= 1
    // Nobody wants to watch the computer play against itself.
    if (picture && crabs.every(crab => crab.off || isRival(crab))) world.left = Math.min(world.left, TIDE_STEPS)
    const tide = Math.max(0, 1 - world.left / TIDE_STEPS)
    world.radius = world.island - (world.island - SMALLEST) * tide
  }
  crabs.forEach((crab, i) => {
    const before = crab.off
    const push = steer(crab, isRival(crab) ? think(world, picture, i, random) : inputs[crab.id])
    if (crab.off && !before) world.events.push([world.step, EVENTS.fall, i]) // They left, or locked their phone.
    if (crab.gone) return
    if (waiting) {
      if (crab.wish === WISH_STEPS) world.events.push([world.step, EVENTS.hop, i])
    } else if (crab.off) paddle(world, crab, i, push)
    else walk(world, crab, i, push, playing)
  })
  if (!waiting) keepFloatsApart(world)
  if (playing) meet(world)
  roll(world, playing)
  if (playing) falls(world)
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

function steer(crab, thumb) {
  // Nobody there any more, or away: off the island. Whoever comes back is on a float.
  crab.gone = !thumb || Boolean(thumb.away)
  if (crab.gone) {
    if (!crab.off) crab.turn = Math.atan2(crab.y - Y, crab.x - X)
    Object.assign(crab, still(), { off: true })
    return 0
  }
  for (const name of ['wish', 'rest', 'slide', 'touched']) crab[name] = Math.max(0, crab[name] - 1)
  if (thumb.pressed) crab.wish = WISH_STEPS
  const far = Math.hypot(thumb.x, thumb.y)
  crab.held = thumb.held && far > 0
  if (!crab.held) return 0
  crab.faceX = thumb.x / far
  crab.faceY = thumb.y / far
  return Math.min(1, far / FULL_PUSH)
}

function walk(world, crab, i, push, playing) {
  if (crab.wish > 0 && crab.rest === 0) Object.assign(crab, { charge: READY_STEPS, wish: 0, rest: AGAIN_STEPS })
  else if (crab.charge > 0) {
    crab.charge -= 1
    if (crab.charge === 0) {
      Object.assign(crab, { dash: DASH_STEPS, slide: 0, dx: crab.faceX * DASH, dy: crab.faceY * DASH })
      world.events.push([world.step, EVENTS.dash, i])
    }
  } else if (crab.dash > 0) crab.dash -= 1
  if (crab.dash === 0) {
    const speed = WALK * push * (crab.charge > 0 ? 0.3 : 1)
    const grip = crab.slide > 0 ? SLIDING : GRIP
    crab.dx += (crab.faceX * speed - crab.dx) * grip
    crab.dy += (crab.faceY * speed - crab.dy) * grip
  }
  const before = Math.hypot(crab.x - X, crab.y - Y)
  crab.x += crab.dx
  crab.y += crab.dy
  // It digs its toes in at the edge. A little one does that in a dash too, and walks in with the tide by itself.
  const far = Math.hypot(crab.x - X, crab.y - Y)
  const most = crab.little ? world.radius - TOES : Math.max(world.radius - TOES, before)
  if (far > most && (!playing || (crab.slide === 0 && (crab.dash === 0 || crab.little)))) {
    crab.x = X + (crab.x - X) * most / far
    crab.y = Y + (crab.y - Y) * most / far
  }
  const wet = playing && Math.hypot(crab.x - X, crab.y - Y) < softOf(world)
  crab.sunk = Math.max(0, Math.min(SOFT_STEPS, crab.sunk + (wet ? 1 : -1)))
}

const softOf = ({ radius }) => Math.min(SOFT_MOST, radius * SOFT)
const loose = crab => crab.sunk === SOFT_STEPS

// How far a push takes this crab.
const give = crab => (loose(crab) ? LOOSE : crab.little ? LITTLE : 1)

// Two crabs that touch: each gets the speed the other came with, straight along the line between them.
function meet({ step, littleHit, crabs, events }) {
  // Another pair goes first in every step, so nobody's place in the list is worth anything.
  const turn = n => (n + step) % crabs.length
  for (let first = 0; first < crabs.length; first++) {
    for (let second = first + 1; second < crabs.length; second++) {
      const [i, j] = [turn(first), turn(second)]
      const a = crabs[i]
      const b = crabs[j]
      if (a.off || b.off) continue
      const far = Math.hypot(b.x - a.x, b.y - a.y)
      if (far >= BODY * 2) continue
      const [nx, ny] = far > 0 ? [(b.x - a.x) / far, (b.y - a.y) / far] : [1, 0]
      const apart = (BODY * 2 - far) / 2
      const fromA = Math.max(0, a.dx * nx + a.dy * ny)
      const fromB = Math.max(0, -(b.dx * nx + b.dy * ny))
      for (const [crab, way, own, other, by] of [[a, -1, fromA, fromB, j], [b, 1, fromB, fromA, i]]) {
        const push = own * LOST + other * HIT * give(crab) * (crabs[by].little ? littleHit : 1)
        crab.x += nx * way * apart
        crab.y += ny * way * apart
        crab.dx += nx * way * push
        crab.dy += ny * way * push
        if (other > COUNTS) {
          crab.hitBy = { by, at: step }
          crab.slide = Math.max(crab.slide, Math.round(other))
        }
        if (crab.dash > 0 && fromA + fromB > COUNTS) crab.dash = 0
      }
      const hard = Math.max(fromA, fromB) > HARD
      if (hard || (fromA + fromB > COUNTS && (a.touched === 0 || b.touched === 0))) {
        events.push([step, hard ? EVENTS.hit : EVENTS.bump, fromA >= fromB ? i : j])
      }
      a.touched = 12
      b.touched = 12
    }
  }
}

// A crab on its float goes round the island, and the button sends a small wave straight across it.
const ring = radius => Math.max(FLOAT_LEAST, radius + FLOAT)

function floatAt({ radius }, turn) {
  return { x: X + Math.cos(turn) * ring(radius), y: Y + Math.sin(turn) * Math.min(FLOAT_HIGH, ring(radius)) }
}

function paddle(world, crab, i, push) {
  const along = crab.faceY * Math.cos(crab.turn) - crab.faceX * Math.sin(crab.turn)
  crab.turn += along * push * PADDLE / ring(world.radius)
  const to = floatAt(world, crab.turn)
  crab.x += (to.x - crab.x) * 0.25
  crab.y += (to.y - crab.y) * 0.25
  if (crab.wish === 0 || crab.rest > 0) return
  Object.assign(crab, { wish: 0, rest: AGAIN_STEPS })
  sendWave(world, crab, i)
}

function sendWave(world, crab, i) {
  const far = Math.hypot(X - crab.x, Y - crab.y)
  world.waves.push({ by: i, x: crab.x, y: crab.y, dx: (X - crab.x) / far, dy: (Y - crab.y) / far, left: WAVE_STEPS })
  world.events.push([world.step, EVENTS.wave, i])
}

function keepFloatsApart({ crabs, radius }) {
  const floats = crabs.filter(crab => crab.off && !crab.gone)
  for (const a of floats) {
    for (const b of floats) {
      if (a === b || Math.hypot(a.x - b.x, a.y - b.y) >= BODY * 2) continue
      const side = Math.sin(a.turn - b.turn) || (floats.indexOf(a) < floats.indexOf(b) ? -1 : 1)
      a.turn += Math.sign(side) * 1.5 / ring(radius)
    }
  }
}

function roll(world, playing) {
  world.waves = world.waves.filter(wave => {
    wave.x += wave.dx * WAVE
    wave.y += wave.dy * WAVE
    wave.left -= 1
    const i = !playing ? -1 : world.crabs.findIndex(crab => !crab.off && Math.hypot(crab.x - wave.x, crab.y - wave.y) < BODY + WAVE_WIDE)
    if (i === -1) return wave.left > 0
    const crab = world.crabs[i]
    const push = WAVE_PUSH * give(crab)
    crab.dx += wave.dx * push
    crab.dy += wave.dy * push
    crab.slide = Math.max(crab.slide, 10)
    crab.hitBy = { by: wave.by, at: world.step }
    world.events.push([world.step, EVENTS.wet, i])
    return false
  })
}

function falls(world) {
  const { crabs } = world
  const fallen = []
  crabs.forEach((crab, i) => {
    if (crab.off || Math.hypot(crab.x - X, crab.y - Y) <= world.radius) return
    // The latest push counts, a crab's or a wave's.
    const by = crab.hitBy !== null && world.step - crab.hitBy.at <= CREDIT_STEPS ? crab.hitBy.by : -1
    if (by !== -1) crabs[by].bumps += 1
    const pressed = crab.charge > 0
    Object.assign(crab, still(), { off: true, turn: Math.atan2(crab.y - Y, crab.x - X), rest: crab.rest })
    world.events.push([world.step, EVENTS.fall, i, by])
    if (pressed) sendWave(world, crab, i) // Too late to dash, but no press is for nothing.
    fallen.push(i)
  })
  const on = crabs.map((_, i) => i).filter(i => !crabs[i].off)
  if (on.length > 1 && world.left > 0) return
  world.ended = world.step
  world.stayed = on.length > 0
  world.last = world.stayed ? on : fallen
}

// --- Computer crabs ---
//
// A computer crab is a thumb and a button like everybody's. It sees the frame the TV had REACT_STEPS ago, and about itself
// also how full its button is, as a phone shows it. `strength` is how well it plays: how often it looks, how straight it
// runs, whether it sees the edge and the right moment. Never how fast or how heavy it is, nor who's a person.
const HANDS_OFF = { x: 0, y: 0, held: false, pressed: false, away: false }
const DASH_FAR = DASH * DASH_STEPS

function think(world, picture, i, random) {
  const { step, strength, crabs } = world
  const { mind, rest } = crabs[i]
  if (step < mind.next) return { ...mind.thumb, pressed: false }
  mind.next = step + Math.round(byStrength(strength, 13, 5) + random() * 4)
  const [[phase, , radius], numbers] = picture
  const at = n => {
    const [x, y, , state] = numbers.slice(n * 4)
    return { n, x: x - X, y: y - Y, out: Math.hypot(x - X, y - Y), state }
  }
  const all = crabs.map((_, n) => at(n))
  const me = all[i]
  const others = all.filter(({ n, state }) => n !== i && !(state & STATES.off))
  const before = mind.saw
  mind.saw = { all, step }
  // Where it will be when the thumb arrives, for who's good at that.
  const later = (other, steps) => {
    const old = before && step - before.step < 20 ? before.all[other.n] : null
    if (!old || strength === 0) return other
    const part = Math.min(steps, 14) * strength / (step - before.step)
    return { ...other, x: other.x + (other.x - old.x) * part, y: other.y + (other.y - old.y) * part }
  }
  const go = (x, y, pressed = false) => {
    const way = Math.atan2(y, x) + (random() - 0.5) * 2 * byStrength(strength, 0.75, 0.1)
    mind.thumb = { x: Math.cos(way) * 0.9, y: Math.sin(way) * 0.9, held: true, pressed, away: false }
    return mind.thumb
  }
  const chance = (weak, strong) => random() < byStrength(strength, weak, strong)
  if (phase !== 1 || others.length === 0) return go(-me.x, -me.y, phase === 0 && random() < 0.03)
  if (me.state & STATES.off) return float(me, others, go, rest === 0 && chance(0.05, 0.3))

  const mine = later(me, REACT_STEPS)
  const out = Math.hypot(mine.x, mine.y)
  const far = other => Math.hypot(other.x - mine.x, other.y - mine.y)
  const near = others.reduce((best, other) => (far(other) < far(best) ? other : best))
  const inside = far(near) < 120 && near.out < out // Somebody between it and the middle, who can push it out.
  if (out > radius - byStrength(strength, 22, 48) && chance(0.55, 0.97)) {
    // Back in, and past whoever is in the way.
    const side = inside ? Math.sign(mine.x * near.y - mine.y * near.x) || 1 : 0
    return go(-mine.x + side * mine.y * 0.9, -mine.y - side * mine.x * 0.9)
  }
  // A weak one often runs somewhere, for no reason.
  if (random() < 0.45 - strength * 0.7) return go(random() - 0.5, random() - 0.5, rest === 0 && random() < 0.15)
  // It stays with one for a while: whoever is close and near the edge.
  const good = other => far(other) - other.out * byStrength(strength, 0.2, 0.9) + (mind.goal === other.n ? -40 : 0) + random() * 50
  const goal = later(others.reduce((best, other) => (good(other) < good(best) ? other : best)), REACT_STEPS + READY_STEPS)
  mind.goal = goal.n
  const [dx, dy] = [goal.x - mine.x, goal.y - mine.y]
  const away = Math.hypot(dx, dy) || 1
  const goalOut = Math.hypot(goal.x, goal.y) || 1
  const pushesOut = (dx * goal.x + dy * goal.y) / away / goalOut
  if (rest === 0 && away < 120) {
    // Past the edge if it misses? Who's good at it only does that when the other one is there to stop it.
    const lands = Math.hypot(mine.x + dx / away * DASH_FAR, mine.y + dy / away * DASH_FAR)
    const safe = lands < radius - 6 || (pushesOut > 0.75 && away < 85)
    if ((pushesOut > 0.35 || !chance(0.6, 1)) && (safe || !chance(0.45, 1)) && chance(0.3, 0.9)) return go(dx, dy, true)
  }
  // Around to the inside of it, so the push goes out.
  const behind = Math.min(50, away * 0.45)
  return go(dx - goal.x / goalOut * behind, dy - goal.y / goalOut * behind)
}

// On a float: to where a wave reaches the crab that's nearest the edge.
function float(me, others, go, pressed) {
  const goal = others.reduce((best, other) => (other.out > best.out ? other : best))
  return go(-goal.x - me.x, -goal.y - me.y, pressed)
}

// [[what's on: 0 wait, 1 play, 2 the end, and its seconds left, the island's size, 1 when the tide comes in],
//  [x, y, way, state, for each crab], [by, x, y, for each wave], [event, crab, who pushed or -1, for each new one],
//  who was last on the island, once it's over, the pushes each crab has so far in this round]
// A crab's way is 0 to 35, or -1 without a thumb. Its state adds up STATES.
export function frame(world, since) {
  const { step, left, ended, radius, island, crabs, waves, events, last } = world
  const clock = step < WAIT_STEPS ? [0, Math.ceil((WAIT_STEPS - step) / STEPS)] : ended === null ? [1, Math.ceil(left / STEPS)] : [2, 0]
  return [
    [...clock, Math.round(radius), radius < island ? 1 : 0],
    crabs.flatMap(crab => [
      Math.round(crab.x), Math.round(crab.y),
      crab.held ? (Math.round(Math.atan2(crab.faceY, crab.faceX) / Math.PI * 18) + 36) % 36 : -1,
      (crab.charge > 0 ? STATES.ready : 0) + (crab.dash > 0 ? STATES.dash : 0) + (crab.slide > 0 ? STATES.slide : 0) +
        (crab.off ? STATES.off : 0) + (crab.gone ? STATES.gone : 0) + (loose(crab) ? STATES.loose : 0),
    ]),
    waves.flatMap(({ by, x, y }) => [by, Math.round(x), Math.round(y)]),
    events.filter(([at]) => at > since).flatMap(([, event, crab, by = -1]) => [event, crab, by]),
    last,
    crabs.map(crab => crab.bumps),
  ]
}

export const scene = ({ island }) => ({ island })

export const over = ({ step, ended, last, stayed, crabs }) =>
  (ended === null || step < ended + END_STEPS ? null : { last, stayed, bumps: crabs.map(crab => crab.bumps) })
