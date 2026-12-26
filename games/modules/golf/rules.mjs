// Island Mini Golf: everyone putts at the same time. Pull back on the phone, let go, into the hole.
//
// ready -> play, a live round for each hole -> count, the card -> play again, or best (the putt of the game) -> over.
// wait: nobody is here for a hole, because every phone is locked. The room ends the game after a while.

import { RIVAL_NAMES, aloneEnding, computerPlayers, firstAgainst, keepAgainst, nextAgainst, roundsAgainst } from '../../rivals.mjs'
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
// This many points behind the first, and the hole is one, two or three sizes bigger for them.
const BEHIND = [2, 4, 6]
const A_HOLE = 2 // Alone against the computer a hole behind counts as this many points.
const FREE_FROM = [2, 6] // And this many, and their first putt of a hole is free, or the first two.
// How far a putt may be turned for a little one, and how far a free putt. In radians.
const LITTLE_TURN = 0.08
const FREE_TURN = 0.15
const PARTS = [0, -1 / 3, 1 / 3, -2 / 3, 2 / 3, -1, 1] // of that. What they aimed comes first, so a good putt stays as it is.
const TRIES = 8 // of these in one step, for everybody together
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

export function start({ seats, options, used, kept, now, random }) {
  return {
    state: withGolfers({
      step: 'ready', at: -1, holes: pickHoles(LEVELS[options.holes], used, random), rivals: options.rivals, time: options.time,
      golfers: [], totals: {}, before: {}, card: {}, last: null, best: null, moment: null, dueAt: now + READY_MS,
      against: firstAgainst(littleOnes(seats).length > 0, seats, kept),
    }, seats),
  }
}

// Who plays the hole that comes: everybody here, and computers in colours nobody has.
function withGolfers(state, seats) {
  const playing = whoPlays(seats)
  const little = littleOnes(seats)
  const free = [0, 1, 2, 3, 4, 5, 6, 7].filter(slot => !seats.some(({ colorSlot }) => colorSlot === slot))
  const many = computerPlayers({ people: playing.length, rivals: state.rivals, free: free.length })
  const computers = free.slice(0, many).map((slot, i) => ({ id: `computer-${i + 1}`, slot, little: false, computer: i + 1, wide: 0, free: 0 }))
  // Nobody sees the computers' points. Alone against them it's the holes won that count.
  const { alone, won, lost } = state.against
  const pointsOf = id => state.totals[id] ?? 0
  const most = Math.max(0, ...playing.map(pointsOf))
  const behind = id => (playing.length === 1 && alone === id && computers.length > 0 ? (lost - won) * A_HOLE : most - pointsOf(id))
  const people = seats.filter(({ id }) => playing.includes(id)).map(({ id, colorSlot }) => ({
    id, slot: colorSlot, little: little.includes(id), computer: 0, ...helpFor(behind(id), little.includes(id)),
  }))
  return { ...state, golfers: [...people, ...computers] }
}

// Everybody still has a chance on the last hole: whoever is behind plays to a bigger hole, and their first putt
// is free, or the first two. The TV and their phone say so. A little one always has a bigger hole, and that's only said (`told`) when
// they're behind, too.
const helpFor = (behind, little) => ({
  told: behind >= BEHIND[0],
  wide: Math.min(BEHIND.length, BEHIND.filter(points => behind >= points).length + (little ? 1 : 0)),
  free: FREE_FROM.filter(points => behind >= points).length,
})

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

// Alone against the computer the holes won decide, so no hole is worth more than another.
const isLast = state => state.at === state.holes.length - 1
const isDouble = state => isLast(state) && !(state.golfers.some(({ computer }) => computer) && state.golfers.filter(({ computer }) => !computer).length === 1)

function count(state, { putts, best }, now) {
  const twice = isDouble(state) ? 2 : 1
  const points = {}
  const strokes = {}
  const extra = []
  state.golfers.forEach(({ id }, i) => {
    const mine = putts[i]
    strokes[id] = { strokes: mine.strokes, in: mine.in !== null, ace: Boolean(mine.ace) }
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
  const found = best && { ...best, by: state.golfers[best.by].id, slot: state.golfers[best.by].slot, computer: state.golfers[best.by].computer, at: state.at }
  const against = nextAgainst(state.against, state.golfers.map(({ id, computer, little }) => ({ id: computer ? null : id, little, score: points[id] })))
  return {
    state: {
      ...state, step: 'count', before: state.totals, totals, card, last: { points, strokes, extra },
      against,
      best: better(state.best, found) ? found : state.best, dueAt: now + COUNT_MS,
    },
    points: Object.fromEntries(people.map(({ id }) => [id, points[id]])),
    keep: keepAgainst(against),
    window: true,
  }
}

const better = (old, found) => Boolean(found) && (!old || Number(found.ace) - Number(old.ace) > 0 || (found.ace === old.ace && found.far > old.far))

function next(state, seats, now) {
  if (state.at < state.holes.length - 1) return play(state, seats, now)
  if (state.best && state.best.far >= BEST_FROM) {
    return { state: { ...state, step: 'best', dueAt: now + BEST_MS + Math.round(state.best.path.length * 1000 / STEPS) }, window: true }
  }
  return finish(state, seats)
}

const finish = (state, seats) => ({ state: { ...state, step: 'over', moment: momentOf(state, seats), dueAt: null }, window: true })

const strokesOf = (state, id) => Object.values(state.card[id] ?? {})
const acesOf = (state, id) => strokesOf(state, id).filter(({ ace }) => ace).length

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
  return { text: `${played.length} ${played.length === 1 ? 'hole' : 'holes'} in ${strokes} ${strokes === 1 ? 'stroke' : 'strokes'}!` }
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
  if (state.step !== 'over' && !early) return null
  const alone = aloneEnding(state.against, seats)
  if (alone) return alone
  const moment = early ? momentOf(state, seats, true) : state.moment
  if (moment) return { moment }
  // Nobody has a point, for example when every hole was skipped: then nobody is first.
  return early ? null : { moment: { text: 'Nobody got a ball in!', ids: [] }, standings: seats.map(({ id }) => ({ id, place: null })) }
}

const pill = state => (state.step === 'ready' ? '' : `Hole ${Math.max(0, state.at) + 1} of ${state.holes.length}`)

// What the TV needs to draw a hole.
const drawn = ({ floors, blocks = [], rocks = [], sand = [], water = [], slopes = [], jumps = [], movers = [], tunnel = null, tee, cup }) =>
  ({ floors, blocks, rocks, sand, water, slopes, jumps, movers, tunnel, tee, cup })

// Who gets help on the next hole, for the card: { p2: [sizes bigger, free putts] }.
const helpNext = (state, seats) => (isLast(state) ? {}
  : Object.fromEntries(withGolfers(state, seats).golfers.filter(({ told }) => told).map(({ id, wide, free }) => [id, [wide, free]])))

export function tv(state, { seats }) {
  const hole = holeOf(state)
  const golfers = state.golfers.map(({ id, slot, computer, wide, free, told }) => ({
    id, slot, name: computer ? RIVAL_NAMES[computer - 1] : null, ...(state.step === 'play' ? { wide: told ? wide : 0, free } : {}),
  }))
  const view = { step: state.step, golfers, pill: pill(state) }
  if (state.step === 'play') return { ...view, name: hole.name, par: hole.par, double: isDouble(state) }
  if (state.step === 'count') {
    return {
      ...view, name: hole.name, par: hole.par, double: isDouble(state), many: state.holes.length, nextDouble: isDouble({ ...state, at: state.at + 1 }),
      totals: state.totals, last: state.last, versus: roundsAgainst(state.against), help: helpNext(state, seats),
      card: Object.fromEntries(golfers.map(({ id }) => [id, state.holes.map((_, i) => {
        const one = state.card[id]?.[i]
        return !one ? null : one.in ? one.strokes : 0
      })])),
      // Which holes were in one: after a free putt one stroke isn't.
      aces: Object.fromEntries(golfers.map(({ id }) => [id, state.holes.map((_, i) => i).filter(i => state.card[id]?.[i]?.ace)]).filter(([, list]) => list.length > 0)),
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
    wide: state.step === 'play' && me.told && me.wide > 0,
    free: state.step === 'play' ? me.free : 0,
    alone: state.golfers.length === 1,
    points: state.last?.points[player.id] ?? null,
    strokes: state.last?.strokes[player.id]?.strokes ?? 0,
    holed: state.last?.strokes[player.id]?.in ?? false,
    ace: state.last?.strokes[player.id]?.ace ?? false,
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
const WAVE_STEPS = 15 // At most two waves a second.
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
  wayToCup(groundOf(hole), ...hole.tee) // The first look works out the whole hole, so not in the middle of a putt.
  const spots = shuffle(teeSpots(hole, state.golfers.length), random)
  return {
    hole: hole.id,
    step: 0,
    left: TIME_STEPS[state.time],
    last: LAST_STEPS[state.time],
    ended: null, // The step it ended,
    show: END_STEPS, // and how long everybody still looks at it.
    golfers: state.golfers.map(({ id, little, computer, wide = 0, free = 0 }, i) => ({
      id, little, computer: computer > 0, strength: state.against.strength, gone: false,
      ball: { ...newBall(...spots[i]), wide },
      from: spots[i], // Where the last putt was played,
      putt: null, // and that putt: { start, path }, the step and where the ball was in every second one.
      free, putts: 0, strokes: 0, ace: false, in: null, wet: 0, aim: null, wish: null, fired: null, plan: null, wave: 0,
      climbed: null, // The slope this putt went up,
      rolledBack: false, // and it came down again on the same side.
    })),
    best: null,
    looks: [], // The helped putts being worked out.
    events: [], // [step, event, golfer, how hard]
  }
}

export function step(world, inputs, random) {
  world.step += 1
  const ground = groundOf(HOLES.find(({ id }) => id === world.hole))
  const { golfers } = world
  const open = world.step > INTRO_STEPS && world.ended === null && world.left > 0
  const tellOf = i => (what, hard = 0) => world.events.push([world.step, EVENTS[what], i, Math.round(hard)])
  golfers.forEach((golfer, i) => {
    pull(golfer, golfer.computer ? decide(world, golfer, ground, open, random) : inputs[golfer.id], world.step, tellOf(i))
  })
  if (open) lookAhead(world, ground)
  golfers.forEach((golfer, i) => {
    const tell = tellOf(i)
    if (golfer.wish && open && canPutt(golfer) && !(golfer.wish.look?.at > world.step)) {
      const { turn, power, look } = golfer.wish
      const to = look ? look.best.turn : turn
      golfer.from = [golfer.ball.x, golfer.ball.y]
      golfer.putt = { start: world.step, path: [Math.round(golfer.ball.x), Math.round(golfer.ball.y)] }
      golfer.wish = null
      golfer.plan = null
      golfer.putts += 1
      golfer.climbed = null
      golfer.rolledBack = false
      if (golfer.putts > golfer.free) golfer.strokes += 1
      putt(golfer.ball, to, power)
      tell('putt', power * 100)
    } else if (golfer.wish && world.step > INTRO_STEPS && !canPutt(golfer) && (golfer.wish.left -= 1) <= 0) golfer.wish = null // Before that it waits.
    move(world, golfer, i, ground, tell)
  })
  tellTime(world)
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

const canPutt = ({ ball, in: done, wet, gone }) => done === null && wet === 0 && !gone && !ball.rolling && !ball.tunnel

// A thumb: pulled back it aims, and letting go is a press with the thumb where it was last.
function pull(golfer, thumb, step, tell) {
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
  if (golfer.in !== null) {
    if (step >= golfer.wave) tell('cheer')
    if (step >= golfer.wave) golfer.wave = step + WAVE_STEPS
    return
  }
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

// The putt a little one meant: of those a little to the left and right of where they aimed, the one that ends best. Round
// corners and water too, because it's the end that counts. Whoever is behind gets the same for their free putts.
const turnFor = ({ free, putts, little }) => (putts < free ? FREE_TURN : little ? LITTLE_TURN : 0)

// Eight at once would take longer than a step has. So everybody's tries stand in one line, and `at` is the step in which
// all of these are done: that's when this ball rolls, and what each try goes by. For one alone it's this step.
function lookAhead(world, ground) {
  for (const golfer of world.golfers) {
    const { wish, ball } = golfer
    if (!wish || !canPutt(golfer) || turnFor(golfer) === 0) continue
    if (wish.look && wish.look.x === ball.x && wish.look.y === ball.y) continue // A crab may have kicked it since.
    world.looks = world.looks.filter(look => look !== wish.look)
    const ahead = world.looks.reduce((sum, { done }) => sum + PARTS.length - done, 0)
    wish.look = { golfer, wish, x: ball.x, y: ball.y, done: 0, best: null, at: world.step + Math.ceil((ahead + PARTS.length) / TRIES) - 1 }
    world.looks.push(wish.look)
  }
  for (let left = TRIES; left > 0; left--) {
    world.looks = world.looks.filter(({ golfer, wish, done }) => golfer.wish === wish && done < PARTS.length)
    if (world.looks.length === 0) return
    tryPart(ground, world.looks[0])
  }
}

function tryPart(ground, look) {
  const { golfer, wish, at } = look
  const turn = wish.turn + PARTS[look.done] * turnFor(golfer)
  const { ball: end } = tryPutt(ground, golfer.ball, turn, wish.power, at - 1)
  const far = end.in ? -1 : end.wet ? Infinity : wayToCup(ground, end.x, end.y)
  if (!look.best || far < look.best.far - 1) look.best = { far, turn }
  look.done = end.in ? PARTS.length : look.done + 1
}

const isOn = ({ box: [x, y, wide, high] }, ball) => ball.x >= x && ball.x <= x + wide && ball.y >= y && ball.y <= y + high
const along = ({ push }, x, y) => push[0] * x + push[1] * y

function move(world, golfer, i, ground, tell) {
  const { ball } = golfer
  if (golfer.wet > 0) {
    golfer.wet -= 1
    if (golfer.wet === 0) Object.assign(ball, newBall(...golfer.from), { wide: ball.wide })
    return
  }
  if (golfer.in !== null) return
  if (ball.rolling && !ball.air) golfer.climbed ??= ground.hole.slopes?.find(slope => slope.box && isOn(slope, ball) && along(slope, ball.dx, ball.dy) < 0) ?? null
  const flat = Math.hypot(ball.dx, ball.dy) // What it had before a step that ends it.
  stepBall(ground, ball, world.step, (what, hard) => {
    if (what === 'in' && golfer.putts === 1) tell('ace')
    else if (what !== 'in') tell(what, hard)
    else tell('in', flat)
  })
  if (golfer.putt && ball.rolling && world.step % 2 === 0) golfer.putt.path.push(Math.round(ball.x), Math.round(ball.y))
  if (golfer.climbed && !ball.rolling) {
    const { box: [x, y, wide, high] } = golfer.climbed
    golfer.rolledBack = along(golfer.climbed, ball.x - x - wide / 2, ball.y - y - high / 2) > 0
  }
  if (ball.wet) {
    golfer.strokes += 1
    golfer.wet = WET_STEPS
    golfer.putt = null
  }
  if (!ball.in) return
  golfer.in = world.step
  golfer.strokes = Math.max(1, golfer.strokes) // A crab can do it, too.
  golfer.aim = golfer.wish = null
  golfer.ace = golfer.putts === 1
  if (golfer.ace) world.show = ACE_STEPS
  if (!golfer.putt) return
  const { path } = golfer.putt
  path.push(Math.round(ball.x), Math.round(ball.y))
  let far = 0
  for (let n = 2; n < path.length; n += 2) far += Math.hypot(path[n] - path[n - 2], path[n + 1] - path[n - 1])
  const found = { by: i, ace: golfer.ace, far: Math.round(far), path: path.slice(0, 400), start: golfer.putt.start }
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
//  [x and y times 2, state, strokes or -1 while the next putt is free, which way its arrow points in degrees or -1,
//   how strong in % or how high it flies in %, for each golfer],
//  [event, golfer, how hard, for each new one]]
export function frame(world, since) {
  const { step, left, ended, golfers, events } = world
  const phase = ended !== null ? 2 : step <= INTRO_STEPS ? 0 : 1
  return [
    [step, phase, Math.ceil(left / STEPS)],
    golfers.flatMap(({ ball, putts, free, strokes, in: done, wet, gone, aim }) => [
      Math.round(ball.x * 2), Math.round(ball.y * 2),
      done !== null ? STATES.in : gone ? STATES.gone : wet > 0 ? STATES.wet : ball.tunnel ? STATES.tunnel
        : (ball.rolling ? STATES.rolling : STATES.still) + (ball.air > 0 ? STATES.air : 0),
      done === null && strokes === 0 && putts < free ? -1 : strokes, aim ? (Math.round(aim.turn * 180 / Math.PI) + 360) % 360 : -1,
      aim ? Math.round(aim.power * 100) : ball.air > 0 ? Math.round(Math.sin(ball.air / ball.fly * Math.PI) * 100) : 0,
    ]),
    events.filter(([at]) => at > since).flatMap(([, event, golfer, hard]) => [event, golfer, hard]),
  ]
}

// For the phone of whoever is in: [strokes, place so far, 1 for a hole in one]. Fewer strokes are better, and then whoever was in first.
// Before that, once they putted: [0, 1 when the ball rolled back down, how many of the next putts are free].
export function note({ golfers }, id) {
  const me = golfers.find(golfer => golfer.id === id)
  if (!me || (me.in === null && me.putts === 0)) return null
  if (me.in === null) return [0, Number(me.rolledBack), Math.max(0, me.free - me.putts)]
  const before = golfers.filter(other => other.in !== null && (other.strokes < me.strokes || (other.strokes === me.strokes && other.in < me.in)))
  return [me.strokes, before.length + 1, Number(me.ace)]
}

export const scene = ({ hole }) => ({ hole: drawn(HOLES.find(({ id }) => id === hole)) })

export function over({ step, ended, show, golfers, best }) {
  if (ended === null || step < ended + show) return null
  return { putts: golfers.map(({ strokes, in: done, ace }) => ({ strokes, in: done, ace })), best }
}
