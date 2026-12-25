// Canoe Race: every canoe paddles up one wide channel by itself, and a thumb picks its line. First over the line wins.
//
// ready -> race, a live round -> places, the points -> race again or over.

import { RIVAL_NAMES, aloneEnding, byStrength, computerPlayers, firstAgainst, keepAgainst, nextAgainst, roundsAgainst, seeLate } from '../../rivals.mjs'
import { allDone, littleOnes, whoPlays } from '../../rounds.mjs'

const READY_MS = 11_000 // At most: the race starts as soon as everyone has tapped "I'm ready".
const PLACES_MS = 5_500
const RACES = { one: 1, three: 3, five: 5 }
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7] // A colour each. It stays theirs for the whole game.

export const actions = { ready: { from: 'any', fields: {} } }

export const start = ({ seats, options, kept, now }) => ({
  state: withPlayers({
    step: 'ready', race: 0, raced: 0, races: RACES[options.races], water: options.water, slots: {}, totals: {}, wins: {}, ready: [],
    before: null, rivals: options.rivals, against: firstAgainst(littleOnes(seats).length > 0, seats, kept), canoes: [], lanes: [], places: [], close: false, moment: null, dueAt: now + READY_MS,
  }, seats),
})

// Who's in the next race, and in which colour. A canoe whose id is null is the computer's.
function withPlayers(state, seats) {
  const slots = Object.fromEntries(seats.filter(({ id }) => id in state.slots).map(({ id }) => [id, state.slots[id]]))
  for (const { id } of seats) slots[id] ??= SLOTS.find(slot => !Object.values(slots).includes(slot))
  const playing = whoPlays(seats)
  const little = littleOnes(seats)
  const canoes = playing.map(id => ({ id, slot: slots[id], little: little.includes(id) }))
  const free = SLOTS.filter(slot => !Object.values(slots).includes(slot))
  const rivals = computerPlayers({ people: playing.length, rivals: state.rivals, free: free.length })
  for (const slot of free.slice(0, rivals)) canoes.push({ id: null, slot, little: false })
  return { ...state, slots, canoes }
}

const isLast = state => state.race === state.races
const withRivals = ({ canoes }) => canoes.some(({ id }) => id === null)
// Alone against the computer the races won decide, so no race is worth more points than another.
const isAlone = state => withRivals(state) && state.canoes.filter(({ id }) => id !== null).length === 1
const isDouble = state => isLast(state) && state.races > 1 && !isAlone(state) // So the last race can still turn everything round.

// While a race is on there's no deadline: the world says when it's over.
export const deadline = state => state.dueAt

export function advance(state, { seats, now, random, outcome }) {
  if (state.step === 'ready') return race(state, seats, random)
  if (state.step === 'race') return places(state, outcome, now)
  return next(state, seats, random)
}

function race(state, seats, random) {
  const after = withPlayers({ ...state, step: 'race', race: state.race + 1, places: [], close: false, dueAt: null }, seats)
  return { state: { ...after, lanes: shuffled(after.canoes.length, random) }, window: true }
}

// Which lane each canoe starts in, from the left.
export function shuffled(canoes, random) {
  const lanes = Array.from({ length: canoes }, (_, i) => i)
  for (let i = canoes - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [lanes[i], lanes[j]] = [lanes[j], lanes[i]]
  }
  return lanes
}

// 8 for the first canoe down to 1 for the last, however many there are.
export const pointsFor = (place, canoes) => (canoes < 2 ? 8 : Math.round(8 - 7 * (place - 1) / (canoes - 1)))

const pointsOf = state => Object.fromEntries(state.canoes.flatMap(({ id }, i) =>
  (id === null ? [] : [[id, pointsFor(state.places[i], state.canoes.length) * (isDouble(state) ? 2 : 1)]])))

function places(state, { places: order, close }, now) {
  const after = { ...state, step: 'places', places: order, close, dueAt: now + PLACES_MS }
  const points = pointsOf(after)
  const totals = { ...state.totals }
  const wins = { ...state.wins }
  for (const [id, n] of Object.entries(points)) totals[id] = (totals[id] ?? 0) + n
  state.canoes.forEach(({ id }, i) => { if (id !== null && order[i] === 1) wins[id] = (wins[id] ?? 0) + 1 })
  const against = nextAgainst(state.against, state.canoes.map(({ id, little }, i) => ({ id, little, score: -order[i] })))
  return {
    state: { ...after, raced: state.raced + 1, totals, wins, before: isLast(state) ? state.totals : null, against },
    points,
    keep: keepAgainst(against),
    window: true,
  }
}

const next = (state, seats, random) => (isLast(state)
  ? { state: { ...state, step: 'over', moment: momentOf(state, seats), dueAt: null }, window: true }
  : race(state, seats, random))

// One line that says why the winner won, for the races that were raced: a skipped one, or one cut short, gave no points.
// `before` is how things stood before the last one.
function momentOf({ totals, wins, before, raced, canoes, places, close }, seats, early = false) {
  const here = seats.map(({ id }) => id)
  const top = list => Math.max(...here.map(id => list[id] ?? 0))
  const most = top(totals)
  if (here.length === 0 || most === 0) return null
  const winners = here.filter(id => totals[id] === most)
  if (winners.length > 1) {
    // Level on points can also be two easy wins against one double one. Neck and neck is only for a finish like that.
    const together = !early && close && winners.every(id => places[canoes.findIndex(canoe => canoe.id === id)] <= 2)
    return { text: together ? 'Neck and neck to the end!' : 'All square! You share it!' }
  }
  const [winner] = winners
  if (raced === 1 && wins[winner]) return { text: 'First over the line!' }
  if (before && (before[winner] ?? 0) < top(before)) return { text: 'Came from behind in the last race!' }
  if (wins[winner] === raced) return { text: 'Won every race!' }
  const lead = most - Math.max(0, ...here.filter(id => id !== winner).map(id => totals[id] ?? 0))
  if (lead <= 3) return { text: `Won by just ${lead} ${lead === 1 ? 'point' : 'points'}!` }
  return { text: 'The fastest canoe on the water' }
}

const everyoneReady = (state, seats) =>
  allDone(seats, state.canoes.map(({ id }) => id).filter(id => id !== null), id => state.ready.includes(id))

export function act(state, { seats, player, random }) {
  if (state.step !== 'ready') return { refuse: 'not-now' }
  if (state.ready.includes(player.id)) return { refuse: 'already' }
  const after = { ...state, ready: [...state.ready, player.id] }
  return everyoneReady(after, seats) ? race(after, seats, random) : { state: after }
}

// Until the first race starts, whoever comes in can still be in it.
export function seat(state, { seats, random }) {
  if (state.step !== 'ready') return { state }
  const after = withPlayers(state, seats)
  return everyoneReady(after, seats) ? race(after, seats, random) : { state: after }
}

export const skip = (state, { seats, random }) => (state.step === 'ready' ? race : next)(state, seats, random)

// `early`: nobody is left to play. Then it says how the races so far went.
export function finished(state, { seats, early }) {
  const alone = early || state.step === 'over' ? aloneEnding(state.against, seats) : null
  if (alone) return alone
  if (state.step === 'over') return { moment: state.moment }
  const moment = early ? momentOf(state, seats, true) : null
  return moment && { moment }
}

function pill(state) {
  if (state.step === 'ready' || state.races === 1) return ''
  if (isLast(state)) return isDouble(state) ? 'Last race: double!' : 'Last race!'
  return `Race ${state.race} of ${state.races}`
}

function named(canoes) {
  const rivals = canoes.filter(({ id }) => id === null)
  return canoes.map(canoe => ({ id: canoe.id, slot: canoe.slot, ...(canoe.id === null ? { name: RIVAL_NAMES[rivals.indexOf(canoe)] } : {}) }))
}

export const tv = state => ({
  step: state.step,
  canoes: named(state.canoes),
  ready: state.step === 'ready' ? state.ready : [],
  race: state.race,
  double: isDouble(state),
  doubleNext: state.step === 'places' && isDouble({ ...state, race: state.race + 1 }),
  places: state.places,
  close: state.close,
  points: state.step === 'places' ? pointsOf(state) : {},
  against: state.step === 'places' ? roundsAgainst(state.against) : null,
  solo: state.against.alone || null, // Whose races those are.
  pill: pill(state),
})

export function phone(state, { player }) {
  const me = state.canoes.findIndex(({ id }) => id === player.id)
  if (me === -1) return null
  const counted = state.step === 'places'
  return {
    step: state.step,
    slot: state.canoes[me].slot,
    start: state.step === 'race' ? clamp((laneX(state, me) - MIDDLE) / REACH, -1, 1) : null, // The same place as on the TV.
    ready: state.ready.includes(player.id),
    double: isDouble(state),
    place: counted ? state.places[me] : null,
    close: counted && state.close,
    of: state.canoes.length,
    points: counted ? pointsOf(state)[player.id] : null,
    pill: pill(state),
  }
}

// --- The live race ---
//
// The picture is 960 by 540. x goes across it, and d is the way along the channel: the start is at 0, the finish at
// LENGTH. `cam` is the d at the bottom of the picture, so a canoe is `d - cam` pixels up from there.

const MIDDLE = 480
const HEIGHT = 540
export const SHORE = [70, 890] // Water between the two.
const REACH = 384 // How far a canoe gets from the middle.
export const LEAST_X = MIDDLE - REACH
export const MOST_X = MIDDLE + REACH
const FULL_PUSH = 0.7 // This far out is the shore: a short thumb reaches all of the water.

export const STEPS = 30 // in a second
export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: canoes only rock and turn, so everyone finds their own
export const RACE_STEPS = 75 * STEPS // at most
export const STOP_STEPS = 2 * STEPS // for a last look at the finish
const CLOSE_STEPS = 2
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.
export const LENGTH = 6_900

// Pixels a step, how many steps from wave to wave, how far a wave drifts, the narrowest way past a long reef, and how
// often there's nothing for a while.
const WATER = {
  calm: { speed: 4, waveEvery: 190, drift: 0, gap: 320, open: 0.3 },
  normal: { speed: 4.4, waveEvery: 135, drift: 0.6, gap: 250, open: 0.12 },
  wild: { speed: 4.7, waveEvery: 80, drift: 1.4, gap: 205, open: 0 },
}

const TURN = 6.5 // The most a canoe moves sideways in a step.
const TURNING = 0.2
const TURN_COST = 0.1 // A straight line is a little faster than a wobbly one.
const SPEEDING = 0.09

export const HALF_WIDTH = 20 // Of a canoe, against a reef.
const HALF_LENGTH = 34
const SIDE_BY_SIDE = 56 // Two canoes touch when they're closer than this,
const NOSE_TO_TAIL = 88 // and this.
const HARD = 4.5 // Closing in this fast is a bump. Slower than that they only lean on each other.
const BUMP_STEPS = 40 // until the next one
const PUSH = 0.7 // how far apart two in a line are moved, at most
const KNOCK = 3.4
const KNOCK_LITTLE = 1.2
const ROOM = 96 // From canoe to canoe behind the finish, so every place number can be read.

const LEAN = 5 // How hard a little player's canoe looks for the open water by itself.
const SCRAPE_STEPS = STEPS
const SCRAPE_LITTLE = 9
const SCRAPED = 0.5 // of the speed
const SLIDE = 7

const TOW = 0.05
const TOW_FAR = [50, 175]
const TOW_WIDE = 32
const WIND = 0.05 // for the last quarter of the pack,
const WIND_FAR = 0.32 // and up to this much more, the further back a canoe is.
const WIND_FAR_LITTLE = 0.36

const WAVE_WIDE = 88 // Half of it.
const WAVE_FAST = 1.34
const WAVE_FACE = [-16, 62] // Where a canoe rides it, from the crest.
const WAVE_SPOT = [6, 46]
const WAVE_STEPS = 9 * STEPS

// The pack stays in the picture: the first canoe is AHEAD up from the bottom, and nobody is ever less than BEHIND.
const AHEAD = 340
const BEHIND = 54
const FOLLOW = 0.1
const PACK = AHEAD - BEHIND

export const EVENTS = { bump: 0, scrape: 1, wave: 2, finish: 3 }
export const ON = { wave: 1, scrape: 2, gone: 4, tow: 8, wind: 16 }

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const byStart = (d, reefs) => reefs.map(([x, w, r, more = 0]) => ({ x, d: d + more, w, r }))

// A reef is a round one of radius r, or as wide as 2w more. Every way past one has room for two canoes and more.
// Each piece of the course gives its reefs, and how long it is.
const PIECES = {
  open: () => [[], 330],
  rock: (random, gap, side) => [[[MIDDLE + side * (40 + random() * 150), 0, 46 + random() * 18]], 300],
  bar: (random, gap, side) => [[[MIDDLE + side * random() * 90, 90 + random() * 60, 40]], 350],
  pair: (random, gap, side) => [[
    [MIDDLE - 165 + side * 30, 22, 44], [MIDDLE + 165 + side * 30, 22, 44, random() * 60],
  ], 340],
  gate(random, gap) {
    const at = MIDDLE + (random() * 2 - 1) * (REACH - gap / 2 - 40)
    return [[fromLeft(at - gap / 2), fromRight(at + gap / 2)], 380]
  },
  zigzag(random, gap, side) {
    const long = [fromLeft(SHORE[1] - gap - 20 - random() * 80), fromRight(SHORE[0] + gap + 20 + random() * 80)]
    const [first, second] = side < 0 ? long : long.reverse()
    return [[first, [...second, 330]], 730]
  },
}
// A reef that grows out of the sand.
const fromLeft = to => [(SHORE[0] + to - 36) / 2, (to - 36 - SHORE[0]) / 2, 36]
const fromRight = from => [(SHORE[1] + from + 36) / 2, (SHORE[1] - from - 36) / 2, 36]

// A new course every time. All six pieces come before any comes back, and never the same one twice in a row.
export function course(random, water, canoes) {
  const { gap: least, open } = WATER[water]
  const gap = least + Math.max(0, canoes - 4) * 28 // Eight need more room than two.
  const reefs = []
  let bag = []
  let last = null
  for (let d = 560; ;) {
    if (bag.length === 0) bag = Object.keys(PIECES)
    const fresh = bag.filter(name => name !== last)
    const name = random() < open ? 'open' : (fresh.length > 0 ? fresh : bag)[Math.floor(random() * (fresh.length || bag.length))]
    if (bag.includes(name)) bag.splice(bag.indexOf(name), 1)
    last = name
    const [more, long] = PIECES[name](random, gap, random() < 0.5 ? -1 : 1)
    if (d + long > LENGTH - 260) return reefs
    reefs.push(...byStart(d, more))
    d += long
  }
}

const laneX = ({ canoes, lanes }, i) => MIDDLE + ((lanes[i] + 0.5) / canoes.length - 0.5) * (REACH * 2 + 40)

// In the first race everyone starts level. After that whoever has the most points starts at the back. The computer's canoes
// have no points, so with them everyone always starts level.
function grid(state) {
  const { canoes, totals, race } = state
  const points = canoes.map(({ id }) => totals[id] ?? 0)
  return canoes.map((_, i) => ({
    x: laneX(state, i),
    d: -60 - (race > 1 && !withRivals(state) ? points.filter(n => n < points[i]).length * Math.min(26, 150 / (canoes.length - 1)) : 0),
  }))
}

export function world(state, { random }) {
  if (state.step !== 'race') return null
  const places = grid(state)
  return {
    step: 0,
    stopAt: WAIT_STEPS + RACE_STEPS,
    water: state.water,
    reefs: course(random, state.water, state.canoes.length),
    canoes: state.canoes.map(({ id, little }, i) => ({
      id, little, ...places[i], dx: 0, v: 0, target: places[i].x, held: false,
      gone: false, wave: null, tow: false, wind: false, scraped: 0, bumped: 0, time: null, thinkAt: 0,
    })),
    waves: [], // { n, x, d, dx, born }
    waveCount: 0,
    nextWave: WAIT_STEPS + 2 * STEPS,
    cam: -340,
    events: [], // [step, event, canoe]
    strength: state.against.strength,
    seen: [], // The last frames, for the computer's canoes.
  }
}

const racing = world => world.step > WAIT_STEPS && world.step <= world.stopAt
const here = world => world.canoes.filter(canoe => !canoe.gone)

export function step(world, inputs, random) {
  const picture = world.canoes.some(({ id }) => id === null) ? seeLate(world.seen, frame(world, world.step)) : null
  world.step += 1
  const on = racing(world)
  const { canoes } = world
  canoes.forEach((canoe, i) => {
    const thumb = canoe.id === null ? think(world, picture, i, random) : inputs[canoe.id]
    look(world, canoe, thumb)
  })
  if (on) moveWaves(world, random)
  helps(world)
  makeRoom(world)
  canoes.forEach((canoe, i) => paddle(world, canoe, i, on))
  bump(world)
  canoes.forEach((canoe, i) => reefs(world, canoe, i, on))
  for (const canoe of canoes) canoe.x = clamp(canoe.x, LEAST_X, MOST_X)
  if (on) finish(world)
  follow(world)
  while (world.events.length > 0 && world.events[0][0] <= world.step - REMEMBER_STEPS) world.events.shift()
  return world
}

function look(world, canoe, thumb) {
  const gone = canoe.id !== null && (!thumb || thumb.away)
  if (canoe.gone && !gone && canoe.time === null) {
    // Back again: from the end of the pack.
    canoe.d = Math.max(canoe.d, world.cam + BEHIND)
    canoe.target = canoe.x
  }
  canoe.gone = gone
  canoe.held = !gone && Boolean(thumb.held)
  // The thumb is where the canoe goes. Without one it keeps to the last line, so a tap is enough.
  if (canoe.held) canoe.target = MIDDLE + clamp(thumb.x / FULL_PUSH, -1, 1) * REACH
}

// The small things that keep the pack together: a tow behind someone, and wind for whoever is last.
function helps(world) {
  const pack = here(world).filter(canoe => canoe.time === null).sort((a, b) => b.d - a.d)
  const windy = pack.length > 1 ? Math.max(1, Math.floor(pack.length / 4)) : 0
  pack.forEach((canoe, i) => {
    canoe.wind = windy > 0 && canoe.d <= pack[pack.length - windy].d && pack[0].d - canoe.d > 60
    canoe.tow = pack.slice(0, i).some(other =>
      other.d - canoe.d > TOW_FAR[0] && other.d - canoe.d < TOW_FAR[1] && Math.abs(other.x - canoe.x) < TOW_WIDE)
  })
}

function paddle(world, canoe, i, on) {
  const { speed } = WATER[world.water]
  if (canoe.time !== null) {
    canoe.dx += (clamp((canoe.berth - canoe.x) * 0.14, -TURN, TURN) - canoe.dx) * TURNING
    canoe.x += canoe.dx
    park(canoe)
    return
  }
  if (canoe.gone) {
    // Nobody there: it drifts to the nearer side and stays behind.
    const side = canoe.x < MIDDLE ? LEAST_X : MOST_X
    canoe.dx = clamp((side - canoe.x) * 0.05, -2.5, 2.5)
    canoe.v *= 0.96
    canoe.x += canoe.dx
    canoe.d += canoe.v
    Object.assign(canoe, { wave: null, tow: false, wind: false, scraped: 0 })
    return
  }
  const wanted = clamp((canoe.target - canoe.x) * 0.14, -TURN, TURN)
  if (!on) {
    // Before the start and after the end the nose still turns with the thumb.
    canoe.dx += ((world.step <= WAIT_STEPS ? wanted : 0) - canoe.dx) * TURNING
    canoe.v *= 0.94
    canoe.d += canoe.v
    return
  }
  canoe.dx += (wanted - canoe.dx) * TURNING
  canoe.x += canoe.dx + lean(world, canoe)
  canoe.scraped = Math.max(0, canoe.scraped - 1)
  canoe.bumped = Math.max(0, canoe.bumped - 1)
  const back = clamp((world.cam + AHEAD - canoe.d) / PACK, 0, 1)
  let goal = speed * (1 - TURN_COST * Math.abs(canoe.dx) / TURN + (canoe.tow ? TOW : 0) + (canoe.wind ? WIND : 0) + (canoe.little ? WIND_FAR_LITTLE : WIND_FAR) * back * back)
  const wave = canoe.scraped > 0 ? null : world.waves.find(({ x, d }) =>
    Math.abs(x - canoe.x) < WAVE_WIDE && canoe.d - d > WAVE_FACE[0] && canoe.d - d < WAVE_FACE[1])
  if (wave) {
    if (canoe.wave !== wave.n) world.events.push([world.step, EVENTS.wave, i])
    // It's as fast as the wave, wherever it got on, and never slips off the front.
    const up = canoe.d - wave.d
    goal = Math.max(goal, speed * WAVE_FAST + (clamp(up, ...WAVE_SPOT) - up) * 0.06)
    canoe.x += wave.dx
    canoe.target = clamp(canoe.target + (canoe.held ? 0 : wave.dx), LEAST_X, MOST_X)
  }
  canoe.wave = wave ? wave.n : null
  if (canoe.scraped > 0) goal *= SCRAPED
  canoe.v += (goal - canoe.v) * (canoe.scraped > 0 ? 0.3 : SPEEDING)
  canoe.d = Math.max(canoe.d + canoe.v, world.cam + BEHIND)
}

// Behind the finish everyone still goes where the thumb is, as far as the others leave room. Nobody passes anybody there.
function makeRoom({ canoes }) {
  const row = canoes.filter(({ time }) => time !== null).sort((a, b) => a.x - b.x)
  let least = LEAST_X
  for (const canoe of row) {
    canoe.berth = Math.max(least, canoe.target)
    least = canoe.berth + ROOM
  }
  let most = MOST_X
  for (const canoe of row.reverse()) {
    canoe.berth = Math.min(most, canoe.berth)
    most = canoe.berth - ROOM
  }
}

// Over the line a canoe glides on a little, out of the way.
function park(canoe) {
  canoe.v = Math.max(0, (LENGTH + 104 - canoe.d) * 0.05)
  canoe.d += canoe.v
}

const outside = (canoe, { x, d, w, r }, more = 0) => {
  const across = Math.max(0, Math.abs(canoe.x - x) - w) / (r + HALF_WIDTH + more)
  const along = (canoe.d - d) / (r + HALF_LENGTH)
  return across ** 2 + along ** 2
}

// Which way round a reef: the nearer side, unless that side is sand.
export function wayRound({ x, w, r }, from) {
  if (x - w - r < SHORE[0] + 60) return 1
  if (x + w + r > SHORE[1] - 60) return -1
  return from < x ? -1 : 1
}

// A little player's canoe feels a reef coming and leans toward the open water.
function lean(world, canoe) {
  if (!canoe.little) return 0
  const reef = world.reefs.find(({ x, d, w, r }) =>
    d > canoe.d - 20 && d < canoe.d + 300 && Math.abs(canoe.x - x) < w + r + HALF_WIDTH + 14)
  return reef ? wayRound(reef, canoe.x) * LEAN : 0
}

// A reef never stops a canoe. It slides off to the open side, slowly for a second.
function reefs(world, canoe, i, on) {
  if (!on || canoe.gone || canoe.time !== null) return
  for (const reef of world.reefs) {
    if (Math.abs(reef.d - canoe.d) > 140 || outside(canoe, reef) >= 1) continue
    const way = wayRound(reef, canoe.x)
    canoe.x = clamp(canoe.x + way * SLIDE, LEAST_X, MOST_X)
    canoe.dx = way * 2
    if (outside(canoe, reef) < 1 && canoe.d < reef.d) {
      const across = Math.max(0, Math.abs(canoe.x - reef.x) - reef.w) / (reef.r + HALF_WIDTH)
      canoe.d = Math.max(world.cam + BEHIND, Math.min(canoe.d, reef.d - Math.sqrt(Math.max(0, 1 - across ** 2)) * (reef.r + HALF_LENGTH)))
    }
    if (canoe.scraped === 0) world.events.push([world.step, EVENTS.scrape, i])
    canoe.scraped = canoe.little ? SCRAPE_LITTLE : SCRAPE_STEPS
    canoe.wave = null
  }
}

// Two canoes that touch slide off to the sides. Nose to tail the front one is pushed on a little and the other waits a
// little, which keeps eight canoes in one gap apart. Neither is ever held up.
// Every push is worked out first and then all are given at once. One after the other, seat 8 would win more often than seat 1.
function bump(world) {
  const { canoes } = world
  const on = racing(world)
  const pushes = canoes.map(() => ({ x: 0, d: 0, dx: 0, hard: false }))
  for (let i = 0; i < canoes.length; i++) {
    for (let j = i + 1; j < canoes.length; j++) {
      const a = canoes[i]
      const b = canoes[j]
      if (a.gone || b.gone) continue
      const along = (b.d - a.d) / NOSE_TO_TAIL
      if (Math.abs(along) >= 1) continue
      const touch = SIDE_BY_SIDE * Math.sqrt(1 - along ** 2)
      const across = b.x - a.x
      if (Math.abs(across) >= touch) continue
      const side = across > 0 || (across === 0 && (i + world.step) % 2 === 0) ? 1 : -1
      const apart = Math.min(4, (touch - Math.abs(across)) / 2)
      const hard = on && a.bumped === 0 && b.bumped === 0 && (a.dx - b.dx) * side > HARD
      for (const [push, way] of [[pushes[i], -side], [pushes[j], side]]) {
        push.x += way * apart
        push.d += way * side * along * PUSH
        if (hard) Object.assign(push, { dx: push.dx + way, hard })
      }
      if (hard) world.events.push([world.step, EVENTS.bump, i])
    }
  }
  canoes.forEach((canoe, i) => {
    const { x, d, dx, hard } = pushes[i]
    canoe.x = clamp(canoe.x + x, LEAST_X, MOST_X)
    if (on && canoe.time === null) canoe.d += d
    if (!hard) return
    canoe.dx += clamp(dx, -1, 1) * (canoe.little ? KNOCK_LITTLE : KNOCK)
    canoe.bumped = BUMP_STEPS
  })
}

// Waves come from behind and are faster than any canoe. Whoever gets in front of one rides along.
function moveWaves(world, random) {
  const { speed, waveEvery, drift } = WATER[world.water]
  for (const wave of world.waves) {
    wave.d += speed * WAVE_FAST
    wave.x += wave.dx
    if (wave.x < SHORE[0] + WAVE_WIDE || wave.x > SHORE[1] - WAVE_WIDE) wave.dx = Math.abs(wave.dx) * (wave.x < MIDDLE ? 1 : -1)
  }
  world.waves = world.waves.filter(({ d, born }) => world.step - born < WAVE_STEPS && d < Math.min(LENGTH + 40, world.cam + 560))
  if (world.step < world.nextWave) return
  world.nextWave = world.step + Math.round(waveEvery * (0.75 + random() * 0.5))
  world.waveCount += 1
  world.waves.push({
    n: world.waveCount,
    x: SHORE[0] + WAVE_WIDE + random() * (SHORE[1] - SHORE[0] - WAVE_WIDE * 2),
    d: world.cam - 40,
    dx: (random() < 0.5 ? -1 : 1) * drift * (0.4 + random() * 0.6),
    born: world.step,
  })
}

function finish(world) {
  world.canoes.forEach((canoe, i) => {
    if (canoe.gone || canoe.time !== null || canoe.d < LENGTH) return
    // To a hundredth of a step, so two canoes are only level when nobody could tell.
    canoe.time = Math.round((world.step - (canoe.d - LENGTH) / canoe.v) * 100) / 100
    world.events.push([world.step, EVENTS.finish, i])
  })
  const left = here(world)
  if (left.length > 0 && left.every(canoe => canoe.time !== null)) world.stopAt = Math.min(world.stopAt, world.step)
}

function follow(world) {
  const pack = here(world)
  if (pack.length === 0) return
  const first = Math.max(...pack.map(canoe => canoe.d))
  const goal = Math.min(LENGTH, first) - AHEAD + WATER[world.water].speed / FOLLOW
  world.cam = Math.min(LENGTH - AHEAD, Math.max(world.cam, world.cam + (goal - world.cam) * FOLLOW))
}

// 1 for the first. Who isn't over the line yet comes after everyone who is, by how far they got.
export function placesOf({ canoes }) {
  const before = (a, b) => {
    if (a.time !== null || b.time !== null) return a.time !== null && (b.time === null || a.time < b.time)
    if (a.gone !== b.gone) return b.gone
    return Math.round(a.d) > Math.round(b.d)
  }
  return canoes.map(canoe => 1 + canoes.filter(other => before(other, canoe)).length)
}

// `close`: nobody on the sofa could tell who was first.
export function over(world) {
  if (world.step < world.stopAt + STOP_STEPS) return null
  const [first, second] = world.canoes.map(({ time }) => time).filter(time => time !== null).sort((a, b) => a - b)
  return { places: placesOf(world), close: second !== undefined && second - first < CLOSE_STEPS }
}

// Where to go from here, for the computer's canoes and for the bots that try the game: the line that misses the next
// reefs, isn't far, and has a wave on it. reefs: { x, d, w, r }. waves: { x, d }.
export function bestLine({ x, d, reefs, waves }, random, { far = 420, wobble = 30 } = {}) {
  let best = x
  let least = Infinity
  for (let to = LEAST_X + 8; to <= MOST_X - 8; to += 32) {
    let cost = Math.abs(to - x) * 0.3 + random() * wobble
    for (const reef of reefs) {
      const ahead = reef.d - d
      if (ahead < -40 || ahead > far) continue
      const inside = reef.w + reef.r + HALF_WIDTH + 12 - Math.abs(to - reef.x)
      if (inside > 0) cost += (260 + inside) * (1 - ahead / (far * 1.4))
    }
    for (const wave of waves) if (Math.abs(to - wave.x) < 60 && wave.d < d + 30 && wave.d > d - 260) cost -= 80
    if (cost < least) [best, least] = [to, cost]
  }
  return best
}

// The thumb that takes a canoe there.
export const thumbFor = x => clamp((x - MIDDLE) / REACH, -1, 1) * FULL_PUSH

// A computer canoe: a thumb that looks up now and then, at the frame the TV had a moment ago and the reefs in its picture.
// `strength` is how far ahead it looks, how sure its choice is and how often it looks, never how fast it is.
function think(world, picture, i, random) {
  const canoe = world.canoes[i]
  const { step, strength } = world
  if (step >= canoe.thinkAt) {
    canoe.thinkAt = step + Math.round(byStrength(strength, 24, 8) + random() * 8)
    const [, cam, canoes, waves] = picture
    const [x, up] = canoes.slice(i * 5)
    const shown = world.reefs.filter(({ d }) => d < cam + HEIGHT)
    const riding = random() < byStrength(strength, 0.1, 0.9) ? waves : []
    canoe.goal = bestLine({
      x, d: cam + up, reefs: shown, waves: riding.flatMap((_, n) => (n % 4 === 0 ? [{ x: riding[n + 1], d: cam + riding[n + 2] }] : [])),
    }, random, { far: byStrength(strength, 160, 420), wobble: byStrength(strength, 190, 15) })
  }
  return { x: thumbFor(canoe.goal), held: true }
}

// [[what's on: 0 wait, 1 race, 2 the end, and the seconds of the countdown], the d at the bottom of the picture,
//  [x, up from the bottom, way, state, place or 0, for each canoe], [number, x, up, steps old, for each wave],
//  [event, canoe, for each new one]]
// A canoe's way is its nose in steps of 5 degrees, to the right above 0. Its state adds up the numbers in ON.
export function frame(world, since) {
  const waiting = world.step < WAIT_STEPS
  const tenth = value => Math.round(value * 10) / 10
  const cam = tenth(world.cam)
  const places = world.canoes.some(({ time }) => time !== null) ? placesOf(world) : []
  return [
    [waiting ? 0 : world.step < world.stopAt ? 1 : 2, waiting ? Math.ceil((WAIT_STEPS - world.step) / STEPS) : 0],
    cam,
    world.canoes.flatMap((canoe, i) => [
      tenth(canoe.x),
      tenth(Math.max(-99, canoe.d - cam)),
      Math.round(Math.atan2(canoe.dx, Math.max(canoe.v, 4) * 1.6) / Math.PI * 36),
      (canoe.wave !== null ? ON.wave : 0) + (canoe.scraped > 0 ? ON.scrape : 0) + (canoe.gone ? ON.gone : 0) +
        (canoe.tow ? ON.tow : 0) + (canoe.wind ? ON.wind : 0),
      canoe.time === null ? 0 : places[i],
    ]),
    world.waves.flatMap(({ n, x, d, born }) => [n, tenth(x), tenth(d - cam), world.step - born]),
    world.events.filter(([at]) => at > since).flatMap(([, ...event]) => event),
  ]
}

export const scene = world => ({
  length: LENGTH,
  reefs: world.reefs.flatMap(({ x, d, w, r }) => [x, d, w, r].map(Math.round)),
})
