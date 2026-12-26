// Eel Feast: everyone steers a glowing eel in one lagoon. Eating makes it longer. Whoever swims into somebody
// else's body bursts into food for all, and is back small after two seconds.
//
// ready -> play, a live round -> count, how long everybody got -> play again or over.
// wait: nobody there for a round, because the phones are locked. The room ends the game after a while.
// The room allows a live round 150 s, so three minutes are two rounds of a minute and a half.
//
// For later: with 300 ms of delay a phone hardly ever wins. That matters for guests far away.

import { computerThumb, newMind } from './computer.mjs'
import { LAGOON, STEPS, bodyOf, headOf, rimAt, roomFor, swim } from './lagoon.mjs'
import { RIVAL_NAMES, computerPlayers, nextStrength } from '../../rivals.mjs'
import { littleOnes, whoPlays } from '../../rounds.mjs'

export { STEPS }

const READY_MS = 6_500
const COUNT_MS = 7_500
const LENGTHS = { one: [60], two: [120], three: [90, 90] } // Seconds of each round.
const MOST = 8 // eels at a time

export const actions = {}

// How good the computer is goes along from game to game, as long as the same people play: a game is only one or two
// rounds. Little players have a number of their own.
const LITTLE = 'little-'
const BIG = 'big-'
const FIRST = { [BIG]: 0.22, [LITTLE]: 0.1 } // Weaker than in other games: a slow thumb should win about one first game in three.
const idsOf = list => list.map(({ id }) => id).sort().join()

export function start({ seats, options, kept, now }) {
  const state = {
    step: 'ready', round: 0, lengths: LENGTHS[options.length], speed: options.speed, rivals: options.rivals, eels: [],
    strength: kept?.ids === idsOf(seats) ? kept.strength : FIRST,
    totals: {}, best: {}, caught: {}, result: null, dueAt: now + READY_MS,
  }
  return { state: withEels(state, seats) }
}

// Everybody in the room, and the computer's eels in the colours nobody has. They take the last colours: whoever
// joins gets the first free one.
function withEels(state, seats) {
  const little = littleOnes(seats)
  const here = whoPlays(seats)
  const free = [7, 6, 5, 4, 3, 2, 1, 0].filter(slot => !seats.some(({ colorSlot }) => colorSlot === slot))
  const computers = computerPlayers({ people: here.length, rivals: state.rivals, free: free.length })
  const people = seats.map(({ id, colorSlot }) => ({ id, key: id, name: null, slot: colorSlot, little: little.includes(id), away: !here.includes(id) }))
  return {
    ...state,
    against: here.some(id => little.includes(id)) ? LITTLE : BIG,
    eels: [...people, ...free.slice(0, computers).map((slot, i) => ({ id: null, key: `computer-${i}`, name: RIVAL_NAMES[i], slot, little: false, away: false }))],
  }
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, outcome }) {
  if (state.step === 'ready') return play(state, seats, now)
  if (state.step === 'play') return count(state, outcome.eels, now)
  return next(state, seats, now)
}

function play(state, seats, now) {
  const step = whoPlays(seats).length === 0 ? 'wait' : 'play'
  const round = state.round + (step === 'play' ? 1 : 0)
  return { state: withEels({ ...state, step, round, result: null, dueAt: null }, seats), window: true }
}

const most = (list, who) => Math.max(0, ...who.map(id => list[id] ?? 0))
const people = state => state.eels.filter(eel => eel.id !== null).map(eel => eel.id)
const computers = state => state.eels.filter(eel => eel.id === null).map(eel => eel.key) // `key` is an eel's name in the lists.

function count(state, eels, now) {
  const result = {}
  const [totals, best, caught] = [{ ...state.totals }, { ...state.best }, { ...state.caught }]
  state.eels.forEach(({ key }, i) => {
    result[key] = eels[i] ?? { longest: 0, caught: 0, points: 0 }
    totals[key] = (totals[key] ?? 0) + result[key].points
    best[key] = Math.max(best[key] ?? 0, result[key].longest)
    caught[key] = (caught[key] ?? 0) + result[key].caught
  })
  const points = Object.fromEntries(people(state).map(id => [id, result[id].points]))
  const after = { ...state, step: 'count', result, totals, best, caught, dueAt: now + COUNT_MS }
  if (computers(state).length === 0) return { state: after, points, window: true }
  const lead = Math.max(...Object.values(points)) - Math.max(...computers(state).map(key => result[key].points))
  const { against } = state
  const strength = { ...state.strength, [against]: nextStrength(state.strength[against], lead === 0 ? null : lead > 0, against === LITTLE) }
  return { state: { ...after, strength }, points, window: true, keep: { ids: people(state).sort().join(), strength } }
}

function next(state, seats, now) {
  if (state.round < state.lengths.length) return play(state, seats, now)
  return { state: { ...state, step: 'over', dueAt: null }, window: true }
}

// One line that says why the winner won. The room's results know nothing of computers: when one was longer than
// everybody, nobody gets a first place there. Whoever only came in after the last round didn't play, and has no place.
// With more than one person here nothing in it says "you", because everybody reads it.
function endOf({ totals, best, caught, eels }, seats) {
  const here = seats.map(({ id }) => id)
  const played = here.filter(id => best[id] > 0)
  const top = most(totals, played)
  const rival = most(totals, eels.filter(eel => eel.id === null).map(eel => eel.key))
  if (top === 0 && rival === 0) return null
  const winners = played.filter(id => totals[id] === top)
  const alone = here.length === 1
  if (rival >= top) {
    const standings = [...here].sort((a, b) => (totals[b] ?? 0) - (totals[a] ?? 0)).map(id => ({ id, place: null }))
    if (played.length === 0) return { moment: { text: 'The computer won!', ids: [] }, standings }
    if (alone) return { moment: { text: rival > top ? `The computer won, ${rival} to ${top}.` : `Level with the computer at ${top}!`, ids: winners }, standings }
    const title = rival > top ? 'The computer won!' : 'A tie with the computer!'
    return { moment: { title, text: `${rival} to ${top}.`, ids: winners }, standings }
  }
  if (rival > 0 && played.length === 1) {
    if (alone) return { moment: { text: `You beat the computer, ${top} to ${rival}!` } }
    return { moment: { text: `Beat the computer, ${top} to ${rival}!`, ids: winners }, standings: [{ id: winners[0], place: 1 }] }
  }
  if (winners.length > 1) return { moment: { text: 'They share it!' } }
  const [id] = winners
  const prey = `${caught[id]} ${caught[id] === 1 ? 'eel' : 'eels'}`
  return { moment: { text: caught[id] > 0 ? `Grew to ${best[id]} and caught ${prey}!` : `Grew to ${best[id]}!` } }
}

export const act = () => ({ refuse: 'unknown' })

// Whoever comes in the middle of a round gets an eel at once, here and in the world (`newcomers`).
export function seat(state, { seats, player, change, now }) {
  if (state.step === 'ready') return { state: withEels(state, seats) }
  if (state.step === 'wait' && whoPlays(seats).length > 0) return play(state, seats, now)
  if (state.step !== 'play' || change !== 'joined') return { state }
  return { state: { ...state, eels: [...state.eels, { id: player.id, key: player.id, name: null, slot: player.colorSlot, little: false, away: false }] } }
}

export function skip(state, { seats, now }) {
  if (state.step === 'wait') return { refuse: 'not-now' }
  if (state.step === 'ready') return play(state, seats, now)
  return next(state, seats, now)
}

export const finished = (state, { seats, early }) => (state.step === 'over' ? endOf(state, seats) ?? {} : early ? endOf(state, seats) : null)

const pill = state => (state.lengths.length > 1 && state.round > 0 ? `Round ${state.round} of ${state.lengths.length}` : '')

export const tv = state => ({
  step: state.step,
  eels: state.eels.map(({ id, name, slot }) => ({ id, name, slot })),
  before: state.step === 'play' && state.round > 1 ? state.eels.map(({ key }) => state.totals[key] ?? 0) : [],
  result: state.step === 'count' ? state.eels.map(({ key }) => state.result[key]) : [],
  pill: pill(state),
})

export function phone(state, { player }) {
  const me = state.eels.find(({ id }) => id === player.id)
  if (!me) return null
  const all = state.result ? Object.values(state.result).map(({ points }) => points) : []
  const mine = state.result?.[player.id]
  return {
    step: state.step,
    slot: me.slot,
    points: mine?.points ?? null,
    longest: mine?.longest ?? 0,
    caught: mine?.caught ?? 0,
    first: Boolean(mine) && mine.points > 0 && mine.points === Math.max(...all),
    shared: all.filter(points => points === mine?.points).length > 1,
    against: computers(state).length,
    pill: pill(state),
  }
}

// --- The live round ---

export const WAIT_STEPS = 3 * STEPS // 3, 2, 1: everyone finds their own eel.
export const END_STEPS = 70 // Time to see who was longest.
const REMEMBER_STEPS = 31 // `frame` is never asked for changes older than one second.
export const RUSH_STEPS = 20 * STEPS // The last part, with much more food.

// `size` counts bites of plankton. The drawn body grows a little for every BITES of them, and everybody sees one
// more for every POINT of them, which keeps a good round of two minutes near a hundred.
export const BITES = 6
export const POINT = 10
export const START_SIZE = 10 * BITES
export const LEAST_SIZE = 8 * BITES // No dash makes an eel shorter than this.
const DASH_BITES = 2 // So much of its length stays behind as food
const DASH_STEPS = 6 // for so many steps of dashing.
export const BACK_STEPS = 2 * STEPS
const PLACE_STEPS = 24 // This long before it's back, everyone can see where.
export const GLOW_STEPS = 2 * STEPS
const CROWD = 6 // From so many eels up they glow longer,
const CROWD_GLOW_STEPS = 4 * STEPS
const CROWD_LONG = 0.75 // and are drawn shorter, so that there's water left to swim in.
const LITTLE_MORE_STEPS = 2 * STEPS // A little player glows so much longer.

const APART = 8 // So far from a body, and from a head a little more, a head isn't in it any more.
const HEADS_APART = 14

const REACH = 14 // Food this far from the head is eaten. With less, an eel could go round and round a piece for ever.
const LITTLE_REACH = 24
const SOFT_HEAD = 0.45 // Two eels may brush. A head has to be this far in before it counts,
const SOFT_HEADS = 0.65 // and two heads this close.

const FOOD = 44 // Plankton in the lagoon, and for each eel so many more.
const FOOD_EACH = 8
const REGROW_STEPS = 4 // One new piece in so many steps, or in every step of the last part.
const FEW = 2 // So many eels have it all to themselves:
const SLOW_REGROW_STEPS = 11 // food grows slower for them,
const TREAT_STEPS = 12 * STEPS // and something falls into the middle so often, and draws them together:
const TREAT = 8 // so many pieces.
const RUSH = 1.7
const PER_STEP = 5 // A long eel turns into food over a few steps, and never too much of it for one frame.
const PIECES = [4, 34]
const CRUMBS = 8 // A small eel leaves only these bites, so that bursting often feeds nobody.
const LEFT = 0.7 // of what it had grown is there to eat after it bursts
const FEAST = 1.6 // and so much more when it wore the crown.
const CROWN_FROM = 11 // points. Before that nobody leads yet.

export const EVENTS = { burst: 0, back: 1, dash: 2, small: 3, treat: 4 }
export const STATES = { out: 1, gone: 2, glow: 4, dash: 8, crown: 16 }

// How long an eel is in the picture. The longest ones grow slower.
export const longOf = (size, eels = 1) => {
  const n = size / BITES
  return (48 + 5.4 * Math.min(n, 60) + 2.6 * Math.max(0, Math.min(n, 160) - 60)) * (eels >= CROWD ? CROWD_LONG : 1)
}

const newEel = more => ({
  on: false, gone: false, x: LAGOON.x, y: LAGOON.y, way: 0, head: headOf(START_SIZE), look: -1, size: START_SIZE, long: 0,
  swum: 0, trail: [], out: 0, glow: 0, dashed: 0, dash: false, tried: false, longest: 0, ate: 0, bursts: 0, ...more,
})

export function world(state, { random }) {
  if (state.step !== 'play') return null
  const made = {
    step: 0,
    left: state.lengths[state.round - 1] * STEPS,
    endedAt: WAIT_STEPS + state.lengths[state.round - 1] * STEPS,
    speed: state.speed,
    room: 0,
    strength: state.strength[state.against],
    eels: state.eels.map(({ id, key, little, away = false }) => newEel({
      id, little, gone: away, computer: id === null, mind: id === null ? newMind() : null, before: state.totals?.[key] ?? 0,
    })),
    crown: -1,
    food: new Map(), // id -> { id, x, y, value, owner, at, falls }. owner: an eel, or -1 for plankton
    named: 0,
    pieces: [], // What burst, on its way to being food.
    through: new Set(), // 'a b' for each two that are in each other since one of them glowed: see `apart`
    lost: [], // [step, id, who ate it]
    events: [], // [step, event, eel, and for a burst whose body it was, or -1]
  }
  made.room = roomFor(swimming(made).length)
  // Around the lagoon, one behind the other, in a new order each round.
  const eels = swimming(made)
  const places = eels.map((_, i) => i)
  for (let i = places.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]]
  }
  eels.forEach((eel, i) => {
    const at = turn => ({ x: LAGOON.x + Math.cos(turn) * 320 * made.room, y: LAGOON.y + Math.sin(turn) * 145 * made.room })
    const turn = places[i] / eels.length * Math.PI * 2 - Math.PI / 2
    Object.assign(eel, at(turn), { on: true, glow: GLOW_STEPS, longest: START_SIZE, long: longOf(START_SIZE, eels.length) })
    // Its body lies along the same curve.
    const body = [at(turn)]
    let far = 0
    for (let back = turn; far < eel.long;) {
      back -= 0.01
      const [to, from] = [at(back), body.at(-1)]
      const step = Math.hypot(to.x - from.x, to.y - from.y)
      far += step
      body.push({ ...to, far })
    }
    eel.way = Math.atan2(body[0].y - body[1].y, body[0].x - body[1].x)
    eel.swum = far
    eel.trail = body.reverse().map(({ x, y, far: back = 0 }) => [x, y, eel.swum - back])
  })
  for (let i = 0; i < foodFor(made); i++) grow(made, random)
  for (const food of made.food.values()) food.at = -REMEMBER_STEPS
  return made
}

const swimming = ({ eels }) => eels.filter(eel => !eel.gone)
const foodFor = world => Math.round((FOOD * Math.min(1, world.room) + FOOD_EACH * Math.min(MOST, swimming(world).length)) * (world.left <= RUSH_STEPS ? RUSH : 1))

function put(world, x, y, value, owner, falls = false) {
  do world.named = (world.named + 1) % 1000
  while (world.food.has(world.named))
  world.food.set(world.named, { id: world.named, x: Math.round(x), y: Math.round(y), value, owner, at: world.step, falls })
}

function somewhere(world, random, margin) {
  for (;;) {
    const x = LAGOON.x + (random() * 2 - 1) * LAGOON.halfWide * world.room
    const y = LAGOON.y + (random() * 2 - 1) * LAGOON.halfHigh * world.room
    if (rimAt(x, y, world.room).far >= margin) return { x, y }
  }
}

// Plankton comes in small clouds: half of it near some that is there. In the last part it falls in from the rim
// and is worth two.
function grow(world, random) {
  let at = somewhere(world, random, 34)
  if (random() < 0.5) {
    const near = [...world.food.values()][Math.floor(random() * world.food.size)]
    if (near?.owner === -1) {
      const cloud = { x: near.x + (random() - 0.5) * 90, y: near.y + (random() - 0.5) * 90 }
      if (rimAt(cloud.x, cloud.y, world.room).far >= 34) at = cloud
    }
  }
  const late = world.step > 0 && world.left <= RUSH_STEPS
  put(world, at.x, at.y, late ? 2 : 1, -1, late)
}

function treat(world, random) {
  let lying = 0
  for (const { falls } of world.food.values()) if (falls) lying += 1
  if (lying > TREAT / 2) return // They haven't been there yet.
  const first = random() * Math.PI * 2
  for (let n = 0; n < TREAT; n++) {
    const [turn, far] = [first + n * 2.4, 10 + 16 * Math.sqrt(n) + random() * 8]
    put(world, LAGOON.x + Math.cos(turn) * far, LAGOON.y + Math.sin(turn) * far, 2, -1, true)
  }
  world.events.push([world.step, EVENTS.treat, -1])
}

export function step(world, inputs, random) {
  world.step += 1
  const { eels } = world
  const playing = world.step > WAIT_STEPS && world.left > 0
  newcomers(world, inputs)
  world.room = Math.max(world.room, roomFor(swimming(world).length)) // It never gets smaller around anybody.
  eels.forEach((eel, i) => {
    const thumb = eel.computer
      ? eel.gone ? null : world.step > WAIT_STEPS && eel.on ? computerThumb(world, i, world.strength, random) : NOBODY
      : inputs[eel.id]
    if (!thumb || thumb.away) return leave(world, eel, i, random)
    if (eel.gone) Object.assign(eel, { gone: false, out: eel.longest > 0 ? BACK_STEPS : PLACE_STEPS + 1 })
    const push = thumb.held ? Math.min(1, Math.hypot(thumb.x, thumb.y)) : 0
    const want = push > 0 ? Math.atan2(thumb.y, thumb.x) : null
    eel.look = want === null ? -1 : (Math.round(want / Math.PI * 18) + 36) % 36
    if (world.step <= WAIT_STEPS) return
    if (eel.on) glide(world, eel, i, want, push, playing && thumb.button)
    else if (playing) comeBack(world, eel, i, random)
  })
  const few = swimming(world).length <= FEW // Now, and not by the lagoon: that stays as big as it was for three.
  if (playing) {
    world.left -= 1
    eat(world)
    touch(world, random)
    crown(world)
    if ((world.left <= RUSH_STEPS || world.step % (few ? SLOW_REGROW_STEPS : REGROW_STEPS) === 0) && plankton(world) < foodFor(world)) grow(world, random)
  }
  if (playing && few && world.left > RUSH_STEPS && (world.step - WAIT_STEPS) % TREAT_STEPS === 0) treat(world, random)
  for (const piece of world.pieces.splice(0, PER_STEP)) put(world, ...piece)
  const old = world.step - REMEMBER_STEPS
  while (world.events.length > 0 && world.events[0][0] <= old) world.events.shift()
  while (world.lost.length > 0 && world.lost[0][0] <= old) world.lost.shift()
  return world
}

const NOBODY = { x: 0, y: 0, held: false, button: false, away: false }

function plankton({ food }) {
  let n = 0
  for (const { owner } of food.values()) if (owner === -1) n += 1
  return n
}

// Somebody the round didn't start with. There are eight colours, and somebody with a locked phone keeps theirs: when
// people and computers together are more than that, a computer makes room.
function newcomers(world, inputs) {
  const seats = Object.keys(inputs).length
  for (const id of Object.keys(inputs)) {
    if (world.eels.some(eel => eel.id === id)) continue
    world.eels.push(newEel({ id, little: false, computer: false, mind: null, before: 0, out: PLACE_STEPS + 1 }))
  }
  for (;;) {
    const computers = world.eels.filter(eel => eel.computer && !eel.gone)
    if (computers.length === 0 || seats + computers.length <= MOST) return
    leave(world, computers.at(-1), world.eels.indexOf(computers.at(-1)), () => 0.5)
  }
}

function leave(world, eel, i, random) {
  if (eel.gone) return
  // Nobody has swum yet: it just isn't there, and gets no points until it is.
  if (world.step <= WAIT_STEPS) Object.assign(eel, { on: false, trail: [], glow: 0, longest: 0 })
  else if (eel.on) burst(world, i, -1, random)
  Object.assign(eel, { gone: true, look: -1 })
}

function glide(world, eel, i, want, push, button) {
  eel.glow = Math.max(0, eel.glow - 1)
  if (button && eel.size > LEAST_SIZE) {
    if (!eel.dash) world.events.push([world.step, EVENTS.dash, i])
    eel.dash = true
    eel.dashed += 1
    if (eel.dashed % DASH_STEPS === 0) {
      eel.size -= DASH_BITES
      const [x, y] = eel.trail[0]
      if (rimAt(x, y, world.room).far > 14) put(world, x, y, DASH_BITES, i)
    }
  } else {
    if (button && !eel.dash && !eel.tried) world.events.push([world.step, EVENTS.small, i])
    eel.dash = false
  }
  eel.tried = button
  const to = swim(eel, want, push, eel.dash, world.speed, world.room)
  eel.swum += Math.hypot(to.x - eel.x, to.y - eel.y)
  Object.assign(eel, to, { head: headOf(eel.size) })
  const long = longOf(eel.size, swimming(world).length)
  eel.long += Math.max(-4, Math.min(2.5, long - eel.long))
  eel.trail.push([eel.x, eel.y, eel.swum])
  while (eel.trail.length > 2 && eel.trail[1][2] < eel.swum - eel.long) eel.trail.shift()
}

function comeBack(world, eel, i, random) {
  eel.out -= 1
  if (eel.out === PLACE_STEPS) {
    // Of a few places the one farthest from everybody.
    let best = null
    for (let n = 0; n < 20; n++) {
      const at = somewhere(world, random, 70)
      let free = 400
      for (const other of world.eels) {
        if (!other.on) continue
        for (let k = other.trail.length - 1; k >= 0; k -= 6) free = Math.min(free, Math.hypot(other.trail[k][0] - at.x, other.trail[k][1] - at.y))
      }
      if (!best || free > best.free) best = { ...at, free }
    }
    Object.assign(eel, { x: best.x, y: best.y, way: Math.atan2(LAGOON.y - best.y, LAGOON.x - best.x) })
  }
  if (eel.out > 0) return
  Object.assign(eel, {
    on: true, size: START_SIZE, longest: Math.max(eel.longest, START_SIZE), long: 0, swum: 0, trail: [[eel.x, eel.y, 0]], glow: (swimming(world).length >= CROWD ? CROWD_GLOW_STEPS : GLOW_STEPS) + (eel.little ? LITTLE_MORE_STEPS : 0),
    dash: false, dashed: 0, head: headOf(START_SIZE), mind: eel.computer ? newMind() : null,
  })
  world.events.push([world.step, EVENTS.back, i])
}

function eat(world) {
  const { eels, food } = world
  for (const { id, x, y, value, owner, at } of food.values()) {
    if (world.step - at < 6) continue // It has to be seen first.
    let who = -1
    let nearest = Infinity
    for (let i = 0; i < eels.length; i++) {
      const eel = eels[i]
      if (!eel.on || Math.abs(eel.x - x) > 50 || Math.abs(eel.y - y) > 50) continue // Far more than anybody's reach.
      const far = Math.hypot(eel.x - x, eel.y - y) - eel.head - (eel.little ? LITTLE_REACH : REACH)
      if (far < 0 && far < nearest) [who, nearest] = [i, far]
    }
    if (who === -1) continue
    const eel = eels[who]
    eel.size += value
    eel.longest = Math.max(eel.longest, eel.size)
    if (owner !== -1 && owner !== who) eel.ate += value
    food.delete(id)
    world.lost.push([world.step, id, who])
  }
}

// The longest it has been, and half of what it ate that came from others: that has made it longer already.
function pointsOf({ longest, ate }) {
  return { longest: Math.floor(longest / POINT), points: Math.floor(longest / POINT) + Math.floor(ate / POINT / 2) }
}

const heads = (a, b, more = 0) => Math.hypot(a.x - b.x, a.y - b.y) < (a.head + b.head) * SOFT_HEADS + more

// Is this one's head in the other one's body?
function into(eel, other, more = 0) {
  const close = bodyOf(other.size) + eel.head * SOFT_HEAD + more
  const neck = other.swum - other.head
  return other.trail.some(([x, y, at]) => at < neck && Math.abs(x - eel.x) < close && Math.hypot(x - eel.x, y - eel.y) < close)
}

// A glow goes out on time, but nobody bursts because of that: two that are in each other when it does, whichever
// one's head it is, do nothing to each other until they're apart. For everybody else the glow is over, so nobody
// stays safe by following a tail.
function apart({ eels, through }) {
  eels.forEach((a, i) => {
    for (let n = i + 1; n < eels.length; n++) {
      const b = eels[n]
      const pair = `${i} ${n}`
      if (!a.on || !b.on || (a.glow === 0 && b.glow === 0 && !through.has(pair))) through.delete(pair)
      else if (heads(a, b, HEADS_APART) || into(a, b, APART) || into(b, a, APART)) through.add(pair)
      else through.delete(pair)
    }
  })
}

const safe = ({ through }, i, n) => through.has(i < n ? `${i} ${n}` : `${n} ${i}`)

// All heads at once, so nobody's place in the list is worth anything.
function touch(world, random) {
  const { eels } = world
  apart(world)
  const out = new Map() // who bursts -> on whose body, or -1
  eels.forEach((eel, i) => {
    if (!eel.on || eel.glow > 0) return
    eels.forEach((other, n) => {
      if (n === i || !other.on || other.glow > 0 || out.has(i) || safe(world, i, n)) return
      if (heads(eel, other)) {
        if (eel.size <= other.size) out.set(i, eel.size < other.size ? n : -1)
      } else if (into(eel, other)) out.set(i, n)
    })
  })
  for (const [i, by] of out) {
    if (by !== -1) eels[by].bursts += 1
    burst(world, i, by, random)
  }
}

function burst(world, i, by, random) {
  const eel = world.eels[i]
  const worth = (CRUMBS + Math.max(0, eel.size - START_SIZE) * LEFT) * (world.crown === i ? FEAST : 1)
  const pieces = Math.max(PIECES[0], Math.min(PIECES[1], Math.round(worth / 4)))
  for (let n = 0; n < pieces; n++) {
    const [x, y] = eel.trail[Math.floor((1 - n / pieces) * (eel.trail.length - 1))]
    const at = { x: x + (random() - 0.5) * 26, y: y + (random() - 0.5) * 26 }
    const rim = rimAt(at.x, at.y, world.room)
    const inside = Math.max(0, 26 - rim.far)
    // Whole numbers that add up to what it's worth.
    const value = Math.max(1, Math.round(worth * (n + 1) / pieces) - Math.round(worth * n / pieces))
    world.pieces.push([at.x - rim.nx * inside, at.y - rim.ny * inside, value, i])
  }
  world.events.push([world.step, EVENTS.burst, i, by])
  Object.assign(eel, { on: false, out: BACK_STEPS, trail: [], dash: false, glow: 0, size: START_SIZE })
  if (world.crown === i) world.crown = -1
}

// Whoever is leading wears it, as under the lagoon: nobody else while they're out. When two are level it stays.
function crown(world) {
  const { eels } = world
  const points = eels.map(eel => eel.before + pointsOf(eel).points)
  const most = Math.max(...points)
  const leads = i => i !== -1 && points[i] === most && eels[i].on
  world.crown = most < CROWN_FROM ? -1 : leads(world.crown) ? world.crown : eels.findIndex((_, i) => leads(i))
}

// What a piece of food looks like: 0 plankton, -1 plankton that falls in, or 1 + whose it was, and 20 more for a big one.
const kindOf = ({ value, owner, falls }) => (owner === -1 ? (falls ? -1 : 0) : 1 + owner + (value > 4 ? 40 : value > 2 ? 20 : 0))

const stateOf = (world, eel, i) => (eel.on ? 0 : STATES.out) + (eel.gone ? STATES.gone : 0) + (eel.glow > 0 ? STATES.glow : 0) +
  (eel.dash ? STATES.dash : 0) + (world.crown === i ? STATES.crown : 0)

// [[what's on: 0 wait, 1 play, 2 the end, its seconds left, 1 in the last part, `room` in hundredths],
//  [x, y, how long in the picture, where the thumb points, state, points, for each eel],
//  [id, x, y, kind, for each new food], [id, who ate it], [event, eel, whose body or -1],
//  the way since the last frame for each eel, when that was more than three steps ago]
// While an eel is out, x and y are where it comes back, or -1 as long as nobody knows.
export function frame(world, since) {
  const { step, left, eels, food, lost, events } = world
  const clock = step < WAIT_STEPS ? [0, Math.ceil((WAIT_STEPS - step) / STEPS)] : left > 0 ? [1, Math.ceil(left / STEPS)] : [2, 0]
  const fresh = []
  for (const one of food.values()) if (one.at > since) fresh.push(one.id, one.x, one.y, kindOf(one))
  return [
    [...clock, left <= RUSH_STEPS ? 1 : 0, Math.round(world.room * 100)],
    eels.flatMap((eel, i) => {
      const placed = eel.on || (!eel.gone && eel.out <= PLACE_STEPS)
      return [placed ? Math.round(eel.x) : -1, placed ? Math.round(eel.y) : -1, Math.round(eel.on ? eel.long : 0), eel.look,
        stateOf(world, eel, i), pointsOf(eel).points]
    }),
    fresh,
    lost.filter(([at]) => at > since).flatMap(([, id, who]) => [id, who]),
    events.filter(([at]) => at > since).flatMap(([, event, eel, by = -1]) => [event, eel, by]),
    step - since > 3 ? eels.map(({ on, trail }) => (on ? wayOf(trail.slice(-(step - since)), 3) : [])) : [],
  ]
}

const wayOf = (trail, every) => trail.filter((_, i) => (trail.length - 1 - i) % every === 0).flatMap(([x, y]) => [Math.round(x), Math.round(y)])

export const scene = ({ eels, food }) => ({
  ways: eels.map(({ on, trail }) => (on ? wayOf(trail, 2) : [])),
  food: [...food.values()].flatMap(one => [one.id, one.x, one.y, kindOf(one)]),
})

export const over = ({ left, step, endedAt, eels }) => (left > 0 || step < endedAt + END_STEPS ? null
  : { eels: eels.map(eel => ({ ...pointsOf(eel), caught: eel.bursts })) })
