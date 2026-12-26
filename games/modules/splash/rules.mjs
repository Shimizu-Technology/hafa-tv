// Color Splash: everyone is a crab that paints wherever it walks. The most floor wins.
//
// ready -> play, a live round -> fill, the buckets fill up -> count, the points -> play again or over.
//
// The points come after the buckets, so no phone gives away who won before the TV does.

import { RIVAL_NAMES, aloneEnding, byStrength, computerPlayers, firstAgainst, keepAgainst, nextAgainst, roundsAgainst, seeLate } from '../../rivals.mjs'
import { littleOnes, whoPlays } from '../../rounds.mjs'

const READY_MS = 6_500
const FILL_MS = 3_800 // screen.js fills the fullest bucket in FILL_MS less 800.
const COUNT_MS = 3_600
const ROUNDS = { one: 1, three: 3, five: 5 }
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7] // A colour each. It stays theirs for the whole game.

export const actions = {}

export const start = ({ seats, options, kept, now }) => ({
  state: withPlayers({
    step: 'ready', round: 0, rounds: ROUNDS[options.rounds], speed: options.speed, slots: {}, totals: {}, best: 0,
    before: null, rivals: options.rivals, against: firstAgainst(littleOnes(seats).length > 0, seats, kept), crabs: [], shares: [], there: [], dueAt: now + READY_MS,
  }, seats),
})

// Who's in the next round, and in which colour. Also whoever is away right now: their crab waits for them. A crab whose id
// is null is the computer's.
function withPlayers(state, seats) {
  const slots = Object.fromEntries(seats.filter(({ id }) => id in state.slots).map(({ id }) => [id, state.slots[id]]))
  for (const { id } of seats) slots[id] ??= SLOTS.find(slot => !Object.values(slots).includes(slot))
  const little = littleOnes(seats)
  const crabs = seats.map(({ id }) => ({ id, slot: slots[id], little: little.includes(id) }))
  const free = SLOTS.filter(slot => !Object.values(slots).includes(slot))
  const playing = whoPlays(seats)
  const rivals = computerPlayers({ people: playing.length, rivals: state.rivals, free: free.length })
  for (const slot of free.slice(0, rivals)) crabs.push({ id: null, slot, little: false })
  return { ...state, slots, crabs, alone: rivals > 0 && playing.length === 1 ? playing[0] : null }
}

const isLast = state => state.round === state.rounds
// Alone against the computer the rounds won decide, so no round is worth more points than another.
const isDouble = state => isLast(state) && state.rounds > 1 && !state.alone

// While a round is being played there's no deadline: the world says when it's over.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats)
  if (state.step === 'play') return fill(state, outcome.cells, now)
  if (state.step === 'fill') return count(state, now)
  return next(state, seats)
}

const play = (state, seats) => ({
  state: withPlayers({ ...state, step: 'play', round: state.round + 1, shares: [], dueAt: null }, seats),
  window: true,
})

const fill = (state, cells, now) => ({
  // Whoever painted nothing at all wasn't there: a crab with a phone is never still. A share can be 0 with a little paint.
  state: { ...state, step: 'fill', shares: cells.map(n => Math.round(n * 100 / CELLS)), there: cells.map(n => n > 0), dueAt: now + FILL_MS },
  window: true,
})

const pointsOf = state => Object.fromEntries(state.crabs.flatMap(({ id }, i) =>
  (id === null ? [] : [[id, state.shares[i] * (isDouble(state) ? 2 : 1)]])))

function count(state, now) {
  const points = pointsOf(state)
  const totals = { ...state.totals }
  for (const [id, n] of Object.entries(points)) totals[id] = (totals[id] ?? 0) + n
  const played = state.crabs.map(({ id, little }, i) => ({ id, little, score: state.shares[i] })).filter(({ id }, i) => id === null || state.there[i])
  const best = Math.max(state.best, ...state.shares.filter((_, i) => state.crabs[i].id !== null))
  const against = nextAgainst(state.against, played)
  return {
    state: { ...state, step: 'count', totals, before: isLast(state) ? state.totals : null, best, against, dueAt: now + COUNT_MS },
    points,
    keep: keepAgainst(against),
    window: true,
  }
}

const next = (state, seats) => (isLast(state)
  ? { state: { ...state, step: 'over', dueAt: null }, window: true }
  : play(state, seats))

// One line that says why the winner won. `before` is how things stood before the last round.
function momentOf({ totals, before, rounds }, seats) {
  const here = seats.map(({ id }) => id)
  const top = list => Math.max(...here.map(id => list[id] ?? 0))
  const most = top(totals)
  if (here.length === 0 || most === 0) return null
  const winners = here.filter(id => totals[id] === most)
  if (winners.length > 1) return { text: 'They painted just as much!' }
  if (before && rounds > 1 && (before[winners[0]] ?? 0) < top(before)) return { text: 'Came from behind in the last round!' }
  const lead = most - Math.max(...here.filter(id => id !== winners[0]).map(id => totals[id] ?? 0))
  if (lead <= 3) return { text: `Won by just ${lead} ${lead === 1 ? 'point' : 'points'}!` }
  return { text: 'Painted the most floor' }
}

export const act = () => ({ refuse: 'unknown' })

// Until the first round starts, whoever comes in can still play in it.
export const seat = (state, { seats }) => ({ state: state.step === 'ready' ? withPlayers(state, seats) : state })

export function skip(state, { seats }) {
  if (state.step === 'fill') return { refuse: 'not-now' } // The points are earned, and there in a moment.
  if (state.step === 'ready') return play(state, seats)
  return next(state, seats)
}

// `early`: everybody is gone or away. Then it's the ending of the rounds that were counted, if there are any.
export const finished = (state, { seats, early }) =>
  (early || state.step === 'over' ? aloneEnding(state.against, seats) ?? { moment: momentOf(state, seats) } : null)

function pill(state) {
  if (state.step === 'ready' || state.rounds === 1) return ''
  if (isLast(state)) return isDouble(state) ? 'Last round: double!' : 'Last round!'
  return `Round ${state.round} of ${state.rounds}`
}

function named(crabs) {
  const rivals = crabs.filter(({ id }) => id === null)
  return crabs.map(crab => ({ id: crab.id, slot: crab.slot, ...(crab.id === null ? { name: RIVAL_NAMES[rivals.indexOf(crab)] } : {}) }))
}

export const tv = state => ({
  step: state.step,
  crabs: named(state.crabs),
  round: state.round,
  double: isDouble(state),
  shares: state.shares,
  points: state.step === 'count' ? pointsOf(state) : {},
  against: state.step === 'count' ? roundsAgainst(state.against) : null,
  solo: state.against.alone === null ? state.alone : state.against.alone || null, // Whose rounds those are, before they're counted too.
  pill: pill(state),
})

export function phone(state, { seats, player }) {
  const me = state.crabs.findIndex(({ id }) => id === player.id)
  if (me === -1) return null
  const counted = state.step === 'count'
  const most = Math.max(...state.shares.filter((_, i) => state.crabs[i].id === null || seats.some(({ id }) => id === state.crabs[i].id)))
  return {
    step: state.step,
    slot: state.crabs[me].slot,
    double: isDouble(state),
    share: counted ? state.shares[me] : null,
    points: counted ? pointsOf(state)[player.id] : null,
    first: counted && state.shares[me] > 0 && state.shares[me] === most,
    best: counted && state.against.alone && state.rounds > 1 ? state.best : null,
    pill: pill(state),
  }
}

// --- The live round ---

// The picture is 960 by 540.
export const COLUMNS = 64
export const ROWS = 36
export const CELL = 15
export const CELLS = COLUMNS * ROWS
const WIDTH = 960
const HEIGHT = 540

export const STEPS = 30 // in a second
export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: crabs only turn, so everyone finds their own
export const PLAY_STEPS = 45 * STEPS
export const RUSH_STEPS = 10 * STEPS // the last ten seconds
const STOP_STEPS = 45 // "Stop!", and a last look at the floor
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.
const SHARES_EVERY = 10

// Pixels a step. A crab is never still, so paint also comes from someone who hasn't found their thumb yet.
const SPEEDS = { gentle: { walk: 1.6, run: 4.2 }, normal: { walk: 2, run: 5.8 } }
const FULL_PUSH = 0.7 // This far out is full speed: a short thumb shouldn't mean a slow crab.
const QUICK = 1.45
const RUSH = 1.35
const TURNING = 0.35
const EDGE = 22
const BODY = 25
const KNOCK = 7
const KNOCK_LITTLE = 2.5
const brushOf = crabs => (crabs <= 3 ? 34 : crabs <= 5 ? 30 : 27)
const WIDE = 1.6
const LITTLE = 1.05 // With the softer bumps that is a quarter more rounds won, with the same steering.
const SPLAT = 88
const SPLAT_RUSH = 100
const POWER_STEPS = 6 * STEPS

export const KINDS = { wide: 0, quick: 1, splat: 2 }
export const EVENTS = { bump: 0, wide: 1, quick: 2, splat: 3 } // Taking something is its kind and one more.
const FALL_STEPS = 16 // A token can be taken once it has landed.
const REACH = 46
const tokensAtOnce = crabs => 2 + Math.floor(crabs / 3)
const tokenEvery = crabs => Math.round(STEPS * (crabs <= 3 ? 3.2 : crabs <= 5 ? 2.4 : 1.8))

// Everyone starts the same way from the middle, in a new order each round.
function placeOf(i, crabs) {
  const turn = (i + 0.5) / crabs * Math.PI * 2
  return [WIDTH / 2 + Math.cos(turn) * 330, HEIGHT / 2 + Math.sin(turn) * 175]
}

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const places = state.crabs.map((_, i) => i)
  for (let i = places.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]]
  }
  const speed = SPEEDS[state.speed]
  return {
    step: 0,
    left: WAIT_STEPS + PLAY_STEPS + STOP_STEPS,
    speed,
    brush: brushOf(state.crabs.length),
    crabs: state.crabs.map(({ id, little }, i) => {
      const [x, y] = placeOf(places[i], state.crabs.length)
      const far = Math.hypot(WIDTH / 2 - x, HEIGHT / 2 - y)
      return {
        id, little, x, y, dx: 0, dy: 0, faceX: (WIDTH / 2 - x) / far, faceY: (HEIGHT / 2 - y) / far,
        held: false, gone: false, wide: 0, quick: 0, bumped: 0, cells: 0, ...(id === null ? { mind: {} } : {}),
      }
    }),
    floor: new Uint8Array(CELLS), // 0 is bare, 1 is the first crab
    tokens: [], // { kind, x, y, born }
    nextToken: WAIT_STEPS + STEPS,
    painted: [], // [step, crab, x, y, radius], the newest last. The TV paints the same circles.
    events: [], // [step, event, crab]
    shares: state.crabs.map(() => 0),
    strength: state.against.strength,
    seen: [], // The last pictures, for the computer's crabs.
  }
}

const playLeft = world => world.left - STOP_STEPS
const inRush = world => playLeft(world) <= RUSH_STEPS

export function step(world, inputs, random) {
  const picture = world.crabs.some(({ id }) => id === null) ? seeLate(world.seen, pictureOf(world)) : null
  world.step += 1
  world.left -= 1
  const playing = world.step > WAIT_STEPS && playLeft(world) >= 0
  const splats = []
  world.crabs.forEach((crab, i) => {
    steer(world, crab, crab.id === null ? think(picture, crab.mind, i, random, world.strength) : inputs[crab.id], playing)
    if (!playing) return
    crab.wide = Math.max(0, crab.wide - 1)
    crab.quick = Math.max(0, crab.quick - 1)
    crab.bumped = Math.max(0, crab.bumped - 1)
  })
  if (playing) {
    bump(world)
    dropTokens(world, random)
    world.crabs.forEach((crab, i) => take(world, crab, i, splats))
    // The later one wins. In the same step that's whoever has less floor, and they take turns when it's equal.
    const turn = i => (i + world.step) % world.crabs.length
    const order = world.crabs.map((_, i) => i).sort((a, b) => world.crabs[b].cells - world.crabs[a].cells || turn(a) - turn(b))
    for (const i of order) {
      const crab = world.crabs[i]
      if (crab.gone) continue
      if (splats.includes(i)) paint(world, i, inRush(world) ? SPLAT_RUSH : SPLAT)
      paint(world, i, Math.round(world.brush * (crab.wide > 0 ? WIDE : 1) * (crab.little ? LITTLE : 1)))
    }
    if (world.step % SHARES_EVERY === 0) world.shares = world.crabs.map(crab => Math.round(crab.cells * 100 / CELLS))
  }
  for (const list of [world.painted, world.events]) {
    while (list.length > 0 && list[0][0] <= world.step - REMEMBER_STEPS) list.shift()
  }
  return world
}

function steer(world, crab, thumb, playing) {
  // Nobody there any more: the crab stops, and its paint stays.
  crab.gone = crab.id !== null && (!thumb || thumb.away)
  crab.held = !crab.gone && Boolean(thumb.held)
  const push = crab.held ? Math.min(1, Math.hypot(thumb.x, thumb.y) / FULL_PUSH) : 0
  if (push > 0) {
    const far = Math.hypot(thumb.x, thumb.y)
    crab.faceX = thumb.x / far
    crab.faceY = thumb.y / far
  }
  if (!playing || crab.gone) {
    crab.dx = 0
    crab.dy = 0
    return
  }
  const { walk, run } = world.speed
  const speed = (walk + (run - walk) * push) * (crab.quick > 0 ? QUICK : 1) * (inRush(world) ? RUSH : 1)
  crab.dx += (crab.faceX * speed - crab.dx) * TURNING
  crab.dy += (crab.faceY * speed - crab.dy) * TURNING
  crab.x += crab.dx
  crab.y += crab.dy
  // By itself a crab turns round at the edge. With a thumb down it slides along.
  if (push === 0 && (crab.x < EDGE || crab.x > WIDTH - EDGE)) crab.faceX = crab.x < EDGE ? Math.abs(crab.faceX) : -Math.abs(crab.faceX)
  if (push === 0 && (crab.y < EDGE || crab.y > HEIGHT - EDGE)) crab.faceY = crab.y < EDGE ? Math.abs(crab.faceY) : -Math.abs(crab.faceY)
  stayIn(crab)
}

function stayIn(crab) {
  crab.x = Math.min(WIDTH - EDGE, Math.max(EDGE, crab.x))
  crab.y = Math.min(HEIGHT - EDGE, Math.max(EDGE, crab.y))
}

// Two crabs that touch both hop back a little. Nobody loses anything.
function bump(world) {
  for (let i = 0; i < world.crabs.length; i++) {
    for (let j = i + 1; j < world.crabs.length; j++) {
      const a = world.crabs[i]
      const b = world.crabs[j]
      if (a.gone || b.gone) continue
      const far = Math.hypot(b.x - a.x, b.y - a.y)
      if (far >= BODY * 2) continue
      const [nx, ny] = far > 0 ? [(b.x - a.x) / far, (b.y - a.y) / far] : [1, 0]
      const apart = (BODY * 2 - far) / 2
      for (const [crab, side] of [[a, -1], [b, 1]]) {
        const knock = crab.little ? KNOCK_LITTLE : KNOCK
        crab.x += nx * apart * side
        crab.y += ny * apart * side
        crab.dx += nx * knock * side
        crab.dy += ny * knock * side
        if (!crab.held) Object.assign(crab, { faceX: nx * side, faceY: ny * side }) // And walks off by itself.
        stayIn(crab)
      }
      if (a.bumped === 0 || b.bumped === 0) world.events.push([world.step, EVENTS.bump, i])
      a.bumped = 15
      b.bumped = 15
    }
  }
}

function dropTokens(world, random) {
  const { crabs, tokens } = world
  if (world.step < world.nextToken || playLeft(world) < STEPS) return
  const rush = inRush(world)
  world.nextToken = world.step + Math.round(tokenEvery(crabs.length) * (rush ? 0.4 : 1))
  if (tokens.length >= tokensAtOnce(crabs.length) + (rush ? 2 : 0)) return
  const chance = random()
  const kind = chance < (rush ? 0.6 : 0.34) ? KINDS.splat : chance < (rush ? 0.8 : 0.7) ? KINDS.wide : KINDS.quick
  // A few free places. Most of the time the one that's far from the leader and near whoever has the least.
  const byFloor = crabs.filter(crab => !crab.gone).sort((a, b) => b.cells - a.cells)
  const places = []
  for (let i = 0; i < 24 && places.length < 6; i++) {
    const x = Math.round(60 + random() * (WIDTH - 120))
    const y = Math.round(60 + random() * (HEIGHT - 120))
    const free = [[byFloor, 95], [tokens, 110]].every(([list, far]) => list.every(other => Math.hypot(other.x - x, other.y - y) > far))
    if (free) places.push({ x, y })
  }
  if (places.length === 0) return
  const helps = byFloor.length > 1 && random() < 0.65
  const farFrom = (place, crab) => Math.hypot(place.x - crab.x, place.y - crab.y)
  const good = place => farFrom(place, byFloor[0]) - farFrom(place, byFloor.at(-1))
  const place = helps ? places.reduce((best, other) => (good(other) > good(best) ? other : best)) : places[0]
  tokens.push({ kind, ...place, born: world.step })
}

function take(world, crab, i, splats) {
  if (crab.gone) return
  const found = world.tokens.findIndex(({ x, y, born }) => world.step - born >= FALL_STEPS && Math.hypot(crab.x - x, crab.y - y) < REACH)
  if (found === -1) return
  const [{ kind }] = world.tokens.splice(found, 1)
  if (kind === KINDS.wide) crab.wide = POWER_STEPS
  if (kind === KINDS.quick) crab.quick = POWER_STEPS
  if (kind === KINDS.splat) splats.push(i)
  world.events.push([world.step, kind + 1, i])
}

function paint(world, i, radius) {
  const crab = world.crabs[i]
  const x = Math.round(crab.x)
  const y = Math.round(crab.y)
  let some = false
  for (let row = Math.max(0, Math.floor((y - radius) / CELL)); row <= Math.min(ROWS - 1, Math.floor((y + radius) / CELL)); row++) {
    const half = radius ** 2 - ((row + 0.5) * CELL - y) ** 2
    if (half < 0) continue
    const first = Math.max(0, Math.ceil((x - Math.sqrt(half)) / CELL - 0.5))
    const last = Math.min(COLUMNS - 1, Math.floor((x + Math.sqrt(half)) / CELL - 0.5))
    for (let at = row * COLUMNS + first; at <= row * COLUMNS + last; at++) {
      const was = world.floor[at]
      if (was === i + 1) continue
      if (was > 0) world.crabs[was - 1].cells -= 1
      crab.cells += 1
      world.floor[at] = i + 1
      some = true
    }
  }
  if (some) world.painted.push([world.step, i, x, y, radius])
}

// What's to be seen on the TV: where everybody is, what lies there, and the floor.
export const pictureOf = ({ step, crabs, tokens, floor }) => ({
  step,
  crabs: crabs.map(({ x, y }) => ({ x, y })),
  tokens: tokens.map(({ x, y }) => ({ x, y })),
  floor: floor.slice(),
})

// A computer crab: a thumb that goes where the floor isn't its own yet. `mind` is where it's going, and `strength` how well
// it looks around: how many places it thinks of, whether it sees what lies there, and how straight it goes. A weak one
// also stops now and then. It's never quicker than a person's crab, and its brush is the same. The tests play with it too.
export function think({ step, crabs, tokens, floor }, mind, i, random, strength = 1) {
  const { x, y } = crabs[i]
  const { goal } = mind
  if (!goal || step > goal.until || Math.hypot(goal.x - x, goal.y - y) < 34) {
    const notMine = (at, down) => floor[Math.min(ROWS - 1, Math.floor(down / CELL)) * COLUMNS + Math.min(COLUMNS - 1, Math.floor(at / CELL))] !== i + 1
    const places = tokens.filter(() => random() < byStrength(strength, 0.1, 0.6)).map(token => ({ ...token, worth: 9 }))
    for (let n = 0; n < Math.round(byStrength(strength, 1, 6)); n++) {
      const place = { x: 40 + random() * (WIDTH - 80), y: 40 + random() * (HEIGHT - 80), worth: 0 }
      for (const across of [-30, 0, 30]) for (const down of [-30, 0, 30]) if (notMine(place.x + across, place.y + down)) place.worth += 1
      places.push(place)
    }
    const good = place => place.worth - Math.hypot(place.x - x, place.y - y) / 80
    const best = places.reduce((most, place) => (good(place) > good(most) ? place : most))
    mind.goal = { x: best.x, y: best.y, until: step + 60, off: (random() - 0.5) * byStrength(strength, 1.6, 0.1), rests: random() < 0.85 - strength * 1.5 ? step + Math.round(byStrength(strength, 70, 20)) : 0 }
  }
  const to = mind.goal
  if (step < to.rests) return { x: 0, y: 0, held: false }
  const way = Math.atan2(to.y - y, to.x - x) + to.off * Math.min(1, Math.hypot(to.x - x, to.y - y) / 200)
  return { x: Math.cos(way) * 0.9, y: Math.sin(way) * 0.9, held: true }
}

// [[what's on: 0 wait, 1 play, 2 stop, and its seconds left],
//  [x, y, way, state, for each crab], [crab, x, y, radius, for each new circle], [kind, x, y, steps ago, for each token],
//  [each crab's share, or nothing in the last ten seconds], [event, crab, for each new one]]
// A crab's way is 0 to 35, or -1 without a thumb. Its state adds up 1 wide, 2 quick and 4 gone.
export function frame(world, since) {
  const waiting = world.step < WAIT_STEPS
  const left = playLeft(world)
  const clock = waiting ? [0, Math.ceil((WAIT_STEPS - world.step) / STEPS)] : left > 0 ? [1, Math.ceil(left / STEPS)] : [2, 0]
  return [
    clock,
    world.crabs.flatMap(crab => [
      Math.round(crab.x), Math.round(crab.y),
      crab.held ? (Math.round(Math.atan2(crab.faceY, crab.faceX) / Math.PI * 18) + 36) % 36 : -1,
      (crab.wide > 0 ? 1 : 0) + (crab.quick > 0 ? 2 : 0) + (crab.gone ? 4 : 0),
    ]),
    world.painted.filter(([at]) => at > since).flatMap(([, ...circle]) => circle),
    world.tokens.flatMap(({ kind, x, y, born }) => [kind, x, y, Math.min(99, world.step - born)]),
    waiting || inRush(world) ? [] : world.shares,
    world.events.filter(([at]) => at > since).flatMap(([, ...event]) => event),
  ]
}

export const scene = world => ({ columns: COLUMNS, floor: world.floor.join('') })

export const over = world => (world.left > 0 ? null : { cells: world.crabs.map(crab => crab.cells) })
