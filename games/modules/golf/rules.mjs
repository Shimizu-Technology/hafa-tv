// Island Mini Golf: everyone putts at the same time. Pull back on the phone, let go, into the hole.
//
// ready -> play, a live round for each hole -> count, the card -> play again, or best (the putt of the game) -> over.
// wait: nobody is here for a hole, because every phone is locked. The room ends the game after a while.

import { RIVAL_NAMES, computerPlayers, endAgainst, firstStrength, nextStrength } from '../../rivals.mjs'
import { littleOnes, shuffle, whoPlays } from '../../rounds.mjs'
import { think, thumbOf } from './golfer.mjs'
import { NOTHING, STEPS, groundOf, newBall, putt, stepBall, tryPutt, wayToCup } from './ground.mjs'
import { HOLES } from './holes.mjs'

const READY_MS = 5_000
const COUNT_MS = 6_000
const BEST_MS = 2_600 // and as long as the ball rolled
const LEVELS = { three: [1, 2, 3], five: [1, 1, 2, 2, 3], nine: [1, 1, 1, 2, 2, 2, 2, 3, 3] }
const POINTS = [0, 10, 7, 5, 3] // by strokes, and then
const MORE = 2
const FIRST = 1 // on top, for the first of those who needed as many
const ALONE = 2 // computers. Against three, nobody comes before all of them half of the time.
const BEHIND = [5, 10, 15] // points behind the first: the hole is one, two or three sizes bigger. A little one's is one more.
const BEST_FROM = 260 // A putt shorter than this isn't shown again.

export const actions = {}

// Unused holes first, then those that were played longest ago. Of these, the ones as hard as they should be.
export function pickHoles(levels, used, random) {
  const left = shuffle(HOLES, random)
  const ago = hole => used.lastIndexOf(hole.id) + 1
  return levels.map(level => {
    left.sort((a, b) => ago(a) - ago(b) || Math.abs(a.level - level) - Math.abs(b.level - level))
    return left.shift()
  }).sort((a, b) => a.level - b.level).map(hole => hole.id)
}

const holeOf = state => HOLES.find(({ id }) => id === state.holes[Math.max(0, state.at)])

export function start({ seats, options, used, now, random }) {
  return {
    state: withGolfers({
      step: 'ready', at: -1, holes: pickHoles(LEVELS[options.holes], used, random), rivals: options.rivals, time: options.time,
      golfers: [], totals: {}, before: {}, card: {}, last: null, best: null, moment: null, dueAt: now + READY_MS,
      strength: firstStrength(littleOnes(seats).length > 0), won: 0, lost: 0, alone: null,
    }, seats),
  }
}

// Who plays the hole that comes: everybody here, and computers in colours nobody has.
function withGolfers(state, seats) {
  const playing = whoPlays(seats)
  const little = littleOnes(seats)
  const people = seats.filter(({ id }) => playing.includes(id)).map(({ id, colorSlot }) => ({
    id, slot: colorSlot, little: little.includes(id), computer: 0, wide: wideFor(state.totals, playing, id, little.includes(id)),
  }))
  const free = [0, 1, 2, 3, 4, 5, 6, 7].filter(slot => !seats.some(({ colorSlot }) => colorSlot === slot))
  const many = computerPlayers({ people: people.length, rivals: state.rivals, free: free.length, alone: ALONE })
  const computers = free.slice(0, many).map((slot, i) => ({ id: `computer-${i + 1}`, slot, little: false, computer: i + 1, wide: 0 }))
  return { ...state, golfers: [...people, ...computers] }
}

// Which cup somebody plays the next hole with: everybody sees it, and everybody still has a chance on the last hole.
// Only people count. Against computers alone nobody is behind, because the computers wait for them.
function wideFor(totals, playing, id, little) {
  const most = Math.max(...playing.map(other => totals[other] ?? 0))
  const behind = BEHIND.filter(points => most - (totals[id] ?? 0) >= points).length
  return Math.min(BEHIND.length, behind + (little ? 1 : 0))
}

// While a hole is being played, or while waiting for people, there's no deadline.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats, now)
  if (state.step === 'play') return count(state, outcome, now)
  if (state.step === 'count') return next(state, seats, now)
  return finish(state, seats)
}

function play(state, seats, now) {
  const here = whoPlays(seats).length > 0
  const at = state.at + (here ? 1 : 0)
  const made = withGolfers({ ...state, step: here ? 'play' : 'wait', at, last: null, playedAt: now, dueAt: null }, seats)
  return { state: made, window: true, ...(here ? { used: [state.holes[at]] } : {}) }
}

const isDouble = state => state.at === state.holes.length - 1

function count(state, { putts, best }, now) {
  const twice = isDouble(state) ? 2 : 1
  const points = {}
  const strokes = {}
  const extra = []
  state.golfers.forEach(({ id }, i) => {
    const mine = putts[i]
    strokes[id] = { strokes: mine.strokes, in: mine.in !== null }
    if (mine.in === null) return void (points[id] = 0)
    const same = putts.filter(other => other.in !== null && other.strokes === mine.strokes)
    const first = same.length > 1 && same.every(other => other.in >= mine.in)
    if (first) extra.push(id)
    points[id] = ((POINTS[mine.strokes] ?? MORE) + (first ? FIRST : 0)) * twice
  })
  const totals = { ...state.totals }
  for (const [id, got] of Object.entries(points)) totals[id] = (totals[id] ?? 0) + got
  const people = state.golfers.filter(({ computer }) => !computer)
  const card = { ...state.card }
  for (const { id } of state.golfers) card[id] = { ...card[id], [state.at]: strokes[id] }
  const won = wonHole(state.golfers, points)
  const only = people.length === 1 && state.golfers.length > 1 ? people[0].id : ''
  const found = best && { ...best, by: state.golfers[best.by].id, slot: state.golfers[best.by].slot, computer: state.golfers[best.by].computer, at: state.at }
  return {
    state: {
      ...state, step: 'count', before: state.totals, totals, card, last: { points, strokes, extra },
      strength: nextStrength(state.strength, won, people.some(({ little }) => little)),
      won: state.won + (won === true ? 1 : 0), lost: state.lost + (won === false ? 1 : 0),
      alone: state.alone === null || state.alone === only ? only : '', // Who played every hole alone against computers, or ''.
      best: better(state.best, found) ? found : state.best, dueAt: now + COUNT_MS,
    },
    points: Object.fromEntries(people.map(({ id }) => [id, points[id]])),
    window: true,
  }
}

const better = (old, found) => Boolean(found) && (!old || Number(found.ace) - Number(old.ace) > 0 || (found.ace === old.ace && found.far > old.far))

// Whether a person came before every computer in this hole. null: level, or there are none.
function wonHole(golfers, points) {
  const most = list => Math.max(...list.map(({ id }) => points[id]))
  const computers = golfers.filter(({ computer }) => computer)
  const people = golfers.filter(({ computer }) => !computer)
  if (computers.length === 0 || people.length === 0 || most(people) === most(computers)) return null
  return most(people) > most(computers)
}

function next(state, seats, now) {
  if (state.at < state.holes.length - 1) return play(state, seats, now)
  if (state.best && state.best.far >= BEST_FROM) {
    return { state: { ...state, step: 'best', dueAt: now + BEST_MS + Math.round(state.best.path.length * 1000 / STEPS) }, window: true }
  }
  return finish(state, seats)
}

const finish = (state, seats) => ({ state: { ...state, step: 'over', moment: momentOf(state, seats), dueAt: null }, window: true })

const strokesOf = (state, id) => Object.values(state.card[id] ?? {})
const acesOf = (state, id) => strokesOf(state, id).filter(one => one.in && one.strokes === 1).length

// One line that says why the winner won. `early`: the game was cut short.
function momentOf(state, seats, early = false) {
  const { totals, before, last } = state
  const people = seats.map(({ id }) => id)
  const top = Math.max(0, ...people.map(id => totals[id] ?? 0))
  if (top === 0) return null
  const winners = people.filter(id => totals[id] === top)
  if (winners.length > 1) return { text: early ? 'Level when the game stopped!' : 'They share it!' }
  const [id] = winners
  const aces = acesOf(state, id)
  if (aces > 0) return { text: aces === 1 ? 'With a hole in one!' : `With ${aces} holes in one!` }
  if (!early && last && (before[id] ?? 0) < Math.max(0, ...people.map(other => before[other] ?? 0))) return { text: 'Came from behind on the last hole!' }
  const played = strokesOf(state, id).filter(one => one.in)
  const strokes = played.reduce((sum, one) => sum + one.strokes, 0)
  return { text: `${played.length} ${played.length === 1 ? 'hole' : 'holes'} in ${strokes} strokes!` }
}

export const act = () => ({ refuse: 'unknown' })

// Until the first hole starts, whoever comes in can still play it.
export function seat(state, { seats, now }) {
  if (state.step === 'ready') return { state: withGolfers(state, seats) }
  if (state.step === 'wait' && whoPlays(seats).length > 0) return play(state, seats, now)
  return { state }
}

export function skip(state, { seats, now }) {
  if (state.step === 'wait') return { refuse: 'not-now' }
  if (state.step === 'ready') return play(state, seats, now)
  if (state.step === 'best') return finish(state, seats)
  return next(state, seats, now)
}

// `early`: too few people are left. Then it says how things stood.
export function finished(state, { seats, early }) {
  if ((state.step === 'over' || early) && seats.length === 1 && state.alone === seats[0].id) return endAgainst(state.alone, state.won, state.lost)
  if (state.step === 'over') return state.moment ? { moment: state.moment } : { moment: { text: 'Good putting, everybody!' } }
  const moment = early ? momentOf(state, seats, true) : null
  return moment && { moment }
}

const pill = state => (state.step === 'ready' ? '' : `Hole ${Math.max(0, state.at) + 1} of ${state.holes.length}`)

// What the TV needs to draw a hole.
const drawn = ({ floors, blocks = [], rocks = [], sand = [], water = [], slopes = [], jumps = [], movers = [], tunnel = null, tee, cup }) =>
  ({ floors, blocks, rocks, sand, water, slopes, jumps, movers, tunnel, tee, cup })

export function tv(state) {
  const hole = holeOf(state)
  const golfers = state.golfers.map(({ id, slot, computer }) => ({ id, slot, name: computer ? RIVAL_NAMES[computer - 1] : null }))
  const view = { step: state.step, golfers, pill: pill(state) }
  if (state.step === 'play') return { ...view, name: hole.name, par: hole.par, double: isDouble(state) }
  if (state.step === 'count') {
    return {
      ...view, name: hole.name, par: hole.par, double: isDouble(state), many: state.holes.length, nextDouble: state.at === state.holes.length - 2,
      totals: state.totals, last: state.last, versus: state.alone ? [state.won, state.lost] : null,
      card: Object.fromEntries(golfers.map(({ id }) => [id, state.holes.map((_, i) => {
        const one = state.card[id]?.[i]
        return !one ? null : one.in ? one.strokes : 0
      })])),
    }
  }
  if (state.step === 'best') {
    const { by, slot, computer, at, ace, path, start } = state.best
    return { ...view, best: { by, slot, name: computer ? RIVAL_NAMES[computer - 1] : null, ace, path, start, hole: drawn(HOLES.find(({ id }) => id === state.holes[at])), number: at + 1 } }
  }
  return view
}

export function phone(state, { player }) {
  const me = state.golfers.find(({ id }) => id === player.id)
  if (!me) return null
  const hole = holeOf(state)
  return {
    step: state.step,
    slot: me.slot,
    name: state.step === 'ready' ? '' : hole.name,
    par: hole.par,
    double: state.step === 'play' && isDouble(state),
    alone: state.golfers.length === 1,
    points: state.last?.points[player.id] ?? null,
    strokes: state.last?.strokes[player.id]?.strokes ?? 0,
    holed: state.last?.strokes[player.id]?.in ?? false,
    first: state.last?.extra.includes(player.id) ?? false,
    nothing: NOTHING,
    pill: pill(state),
  }
}

// --- The live round: one hole ---

export const INTRO_STEPS = 36 // The name of the hole. Thumbs may aim, and balls stay.
export const TIME_STEPS = { normal: 60 * STEPS, relaxed: 90 * STEPS }
const LAST_STEPS = { normal: 15 * STEPS, relaxed: 35 * STEPS } // for the last one, when all the others are in
const HURRY_STEPS = 9 * STEPS // for computers, when all the people are in
const END_STEPS = 45
const ACE_STEPS = 80
const WET_STEPS = 30
const WISH_STEPS = 12 // Let go a little before the ball lies still, and it still counts.
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.
const HANDS_OFF = { x: 0, y: 0, held: false, pressed: false }
const LINE = 24 // How far apart the balls start.

export const EVENTS = { putt: 0, bump: 1, kick: 2, splash: 3, lip: 4, in: 5, ace: 6, tunnel: 7, out: 8, jump: 9, land: 10, cheer: 11 }
export const STATES = { still: 0, rolling: 1, wet: 2, tunnel: 3, in: 4, gone: 5, air: 8 }

// Side by side on the tee, two deep when there are many, in a new order for each hole.
export function teeSpots({ tee: [x, y] }, many) {
  const rows = many > 4 ? 2 : 1
  const high = Math.ceil(many / rows)
  return Array.from({ length: many }, (_, i) => [x - Math.floor(i / high) * (LINE + 4), y + (i % high - (high - 1) / 2) * LINE])
}

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const hole = holeOf(state)
  const spots = shuffle(teeSpots(hole, state.golfers.length), random)
  return {
    hole: hole.id,
    step: 0,
    left: TIME_STEPS[state.time],
    last: LAST_STEPS[state.time],
    ended: null, // The step it ended,
    show: END_STEPS, // and how long everybody still looks at it.
    golfers: state.golfers.map(({ id, little, computer, wide }, i) => ({
      id, little, computer: computer > 0, strength: state.strength, gone: false,
      ball: { ...newBall(...spots[i]), wide },
      from: spots[i], // Where the last putt was played,
      putt: null, // and that putt: { start, path }, the step and where the ball was in every second one.
      strokes: 0, in: null, wet: 0, aim: null, wish: null, fired: null, plan: null,
    })),
    best: null,
    events: [], // [step, event, golfer, how hard]
  }
}

export function step(world, inputs, random) {
  world.step += 1
  const ground = groundOf(HOLES.find(({ id }) => id === world.hole))
  const { golfers } = world
  const open = world.step > INTRO_STEPS && world.ended === null && world.left > 0
  golfers.forEach((golfer, i) => {
    const tell = (what, hard = 0) => world.events.push([world.step, EVENTS[what], i, Math.round(hard)])
    pull(golfer, golfer.computer ? decide(world, golfer, ground, open, random) : inputs[golfer.id], tell)
    if (golfer.wish && open && canPutt(golfer)) {
      const { turn, power } = golfer.wish
      const [to, strong] = golfer.little ? helped(ground, golfer.ball, turn, power, world.step) : [turn, power]
      golfer.from = [golfer.ball.x, golfer.ball.y]
      golfer.putt = { start: world.step, path: [Math.round(golfer.ball.x), Math.round(golfer.ball.y)] }
      golfer.wish = null
      golfer.plan = null
      golfer.strokes += 1
      putt(golfer.ball, to, strong)
      tell('putt', strong * 100)
    } else if (golfer.wish && (golfer.wish.left -= 1) <= 0) golfer.wish = null
    move(world, golfer, i, ground, tell)
  })
  tellTime(world)
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

const canPutt = ({ ball, in: done, wet, gone }) => done === null && wet === 0 && !gone && !ball.rolling && !ball.tunnel

// A thumb: pulled back it aims, and letting go is a press with the thumb where it was last.
function pull(golfer, thumb, tell) {
  golfer.gone = !thumb || Boolean(thumb.away)
  if (golfer.gone) {
    golfer.aim = golfer.wish = null
    return
  }
  const { x, y } = thumb
  // The phone still says where the thumb was for a moment after it let go. That's no new aim.
  if (golfer.fired && (!thumb.held || golfer.fired[0] !== x || golfer.fired[1] !== y)) golfer.fired = null
  const power = Math.hypot(x, y)
  const before = golfer.aim
  golfer.aim = thumb.held && !golfer.fired && power >= NOTHING ? { turn: Math.atan2(-y, -x), power } : null
  if (!thumb.pressed) return
  if (golfer.in !== null) return tell('cheer')
  const aim = golfer.aim ?? before
  golfer.fired = [x, y]
  golfer.aim = null
  if (aim) golfer.wish = { ...aim, left: WISH_STEPS }
}

// A computer's thumb. It starts to think when its ball lies still.
function decide(world, golfer, ground, open, random) {
  if (!open || !canPutt(golfer)) return HANDS_OFF
  golfer.plan ??= think(golfer.strength, world.step, random)
  return thumbOf(golfer.plan, ground, golfer.ball, golfer.strength, world.step, random)
}

// A little one's putt goes the best way there is near where they aimed, a little softer or harder too. Round a corner
// as well: it's the end of the putt that counts. The one they aimed comes first, so a good one stays as it is.
function helped(ground, ball, turn, power, step) {
  let best = null
  for (const strong of [0, -0.1, 0.1]) {
    for (const off of [0, -0.05, 0.05, -0.1, 0.1, -0.15, 0.15]) {
      const one = [turn + off, Math.max(NOTHING, Math.min(1, power * (1 + strong)))]
      const { ball: end } = tryPutt(ground, ball, ...one, step)
      if (end.in) return one
      const far = end.wet ? 2_000 : wayToCup(ground, end.x, end.y)
      if (!best || far < best.far - 1) best = { far, one }
    }
  }
  return best.one
}

function move(world, golfer, i, ground, tell) {
  const { ball } = golfer
  if (golfer.wet > 0) {
    golfer.wet -= 1
    if (golfer.wet === 0) Object.assign(ball, newBall(...golfer.from), { wide: ball.wide })
    return
  }
  if (golfer.in !== null) return
  const flat = Math.hypot(ball.dx, ball.dy) // What it had before a step that ends it.
  stepBall(ground, ball, world.step, (what, hard) => {
    if (what === 'in' && golfer.strokes === 1) tell('ace')
    else if (what !== 'in') tell(what, hard)
    else tell('in', flat)
  })
  if (golfer.putt && ball.rolling && world.step % 2 === 0) golfer.putt.path.push(Math.round(ball.x), Math.round(ball.y))
  if (ball.wet) {
    golfer.strokes += 1
    golfer.wet = WET_STEPS
    golfer.putt = null
  }
  if (!ball.in) return
  golfer.in = world.step
  golfer.strokes = Math.max(1, golfer.strokes) // A crab can do it, too.
  golfer.aim = golfer.wish = null
  if (golfer.strokes === 1) world.show = ACE_STEPS
  if (!golfer.putt) return
  const { path } = golfer.putt
  path.push(Math.round(ball.x), Math.round(ball.y))
  let far = 0
  for (let n = 2; n < path.length; n += 2) far += Math.hypot(path[n] - path[n - 2], path[n + 1] - path[n - 1])
  const found = { by: i, ace: golfer.strokes === 1, far: Math.round(far), path: path.slice(0, 400), start: golfer.putt.start }
  if (better(world.best, found)) world.best = found
}

function tellTime(world) {
  if (world.ended !== null || world.step <= INTRO_STEPS) return
  const { golfers } = world
  const here = golfers.filter(golfer => !golfer.gone)
  const out = here.filter(golfer => golfer.in === null)
  world.left = Math.max(0, world.left - 1)
  if (here.length > 1 && out.length === 1) world.left = Math.min(world.left, world.last)
  if (here.some(golfer => !golfer.computer) && out.every(golfer => golfer.computer)) world.left = Math.min(world.left, HURRY_STEPS)
  const busy = here.some(({ ball }) => ball.rolling || ball.tunnel)
  const people = golfers.some(golfer => !golfer.computer && !golfer.gone)
  if ((people && out.length === 0) || (world.left === 0 && !busy)) world.ended = world.step
}

// [[the step, what's on: 0 the name, 1 play, 2 the end, and its seconds left],
//  [x and y times 2, state, strokes, which way its arrow points in degrees or -1, how strong in %, for each golfer],
//  [event, golfer, how hard, for each new one]]
export function frame(world, since) {
  const { step, left, ended, golfers, events } = world
  const phase = ended !== null ? 2 : step <= INTRO_STEPS ? 0 : 1
  return [
    [step, phase, Math.ceil(left / STEPS)],
    golfers.flatMap(({ ball, strokes, in: done, wet, gone, aim }) => [
      Math.round(ball.x * 2), Math.round(ball.y * 2),
      done !== null ? STATES.in : gone ? STATES.gone : wet > 0 ? STATES.wet : ball.tunnel ? STATES.tunnel
        : (ball.rolling ? STATES.rolling : STATES.still) + (ball.air > 0 ? STATES.air : 0),
      strokes, aim ? (Math.round(aim.turn * 180 / Math.PI) + 360) % 360 : -1, aim ? Math.round(aim.power * 100) : 0,
    ]),
    events.filter(([at]) => at > since).flatMap(([, event, golfer, hard]) => [event, golfer, hard]),
  ]
}

export const scene = ({ hole }) => ({ hole: drawn(HOLES.find(({ id }) => id === hole)) })

export function over({ step, ended, show, golfers, best }) {
  if (ended === null || step < ended + show) return null
  return { putts: golfers.map(({ strokes, in: done }) => ({ strokes, in: done })), best }
}
