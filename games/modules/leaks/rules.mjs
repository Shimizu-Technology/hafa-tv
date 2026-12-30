// Plug the Leaks: water squirts into a glass-bottomed boat, and whoever stands there holds the holes shut with hands, feet,
// knees, elbows and head, until a small crab has hammered something into each. Holes that open together are on one crack:
// they have to be held together, and poses.mjs makes them so that it's a pose. games/body/body.mjs does everything but the
// round itself.

import { CENTRES, LEFT_HIP, LEFT_SHOULDER, MOST_SECONDS, RIGHT_HIP, RIGHT_SHOULDER, bodyGame, clamp, follow } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { BODY, KINDS, NAMES, hasLegs, holderOf, holesFor, measure } from './poses.mjs'

// ---------------------------------------------------------------- the chapters

export const [DRIPS, SAWFISH, OCTOPUS, WAVE, FINAL, HOME] = [1, 2, 3, 4, 5, 6]
const CHAPTERS = [[DRIPS, 0], [SAWFISH, 20_000], [OCTOPUS, 41_000], [WAVE, 60_000]]
const FINAL_FROM = 71_000 // Whoever is free from here on gets the last ones,
const FINAL_AT = 74_500 // and from here on everybody.
const LAST_MS = 82_000
const HOME_MS = 6_800 // The boat from outside, with everything that's stuck in it.
const TOGETHER = [14_000, 31_000, 51_000] // Two of them: from here on the next ones need both at the same time.

// warn: how long one sees where it will be. hold: how long it takes a crab.
const HOLES = {
  [DRIPS]: { warn: 700, hold: 1_500 },
  [SAWFISH]: { warn: 1_500, hold: 1_800 },
  [OCTOPUS]: { warn: 1_400, hold: 1_900 },
  [WAVE]: { warn: 800, hold: 2_300 },
  [FINAL]: { warn: 1_200, hold: 3_000 },
}
const ONE = ['reach', 'point', 'low']
const DECKS = {
  [DRIPS]: { stands: ['toe', 'hooray', 'disco', 'plane'], sits: ['wing', 'hooray', 'disco', 'plane'] },
  [SAWFISH]: { stands: ['karate', 'peek', 'flamingo', 'disco', 'hooray'], sits: ['chicken', 'peek', 'disco', 'hooray', 'plane'] },
  [WAVE]: { stands: ['windmill', 'lighthouse', 'surfer', 'robot'], sits: ['robot', 'lighthouse'] },
  [FINAL]: { stands: ['starfish'], sits: ['lighthouse'] },
}
const FIRST_MS = 600
const REST_MS = 750 // From one plugged to the next.
const SURGE = 0.28 // What a great wave washes in.

// ---------------------------------------------------------------- holding, water and help

const LOST_MS = 400 // A hand that isn't seen for a moment still holds.
const SLIPS_MS = 150 // One that's seen somewhere else for a moment too: a camera is wrong now and then.
const LETS_GO = 0.6 // How fast it's undone while they don't hold everything.
const HELP_MS = [6_000, 3_500] // So long open, and a crab does the first one by itself, and then the next.
const GONE_MS = 1_500
const IDLE = 2
const RISES = 0.05 // In a second, for each hole that's open. Full is 1, up to the shoulders.
const PUMPS = 0.05
const SLOWER = 0.6 // In high water the crabs swim, and it takes so much longer.
export const THINGS = 14 // What a crab puts in: screen.js draws them.
const NEAR = 72 // Something in the wall nearer to a new hole than this falls out.
const LEGS_MS = 2_500
const AWAY = { 1: [150, 150], 2: [28, 14] } // The holes are around where somebody stands, up to so far outward and inward.

export const [NOTHING, WARNS, OPEN, SHUT] = Array(4).keys()

const newLane = () => ({
  points: 0, poses: 0, idle: 0, body: { ...BODY }, x: 0, sees: [-Infinity, Infinity], seenAt: -Infinity, stood: [], hereMs: 0, lostMs: Infinity,
  wave: null, freeAt: FIRST_MS, decks: {}, past: [], way: 1, count: 0,
})

const chapterAt = at => CHAPTERS.findLast(([, from]) => at >= from)[0]
const stands = lane => lane.stood.length >= 5

export function beginRound({ people, little, random }) {
  // One number for everything that differs from round to round: play() may be called without a `random` of its own.
  const seeds = Array.from({ length: 64 }, random)
  return {
    people, little, at: 0, phase: DRIPS, since: 0, water: 0, highest: 0, surge: 0,
    lanes: Array.from({ length: people }, newLane),
    joint: null, joints: 0, ids: 0, final: false,
    things: [], thing: Math.floor(random() * THINGS), latest: -Infinity, // `latest`: when the last one was hammered in.
    home: null, seeds, drawn: 0,
  }
}
const chance = round => round.seeds[round.drawn++ % round.seeds.length]

// How far to both sides the camera sees, on the stage and from their centre: a hand out there couldn't hold anything.
const EDGE = 4 // In % of the picture.
function edges(points, joints, centre) {
  const seen = points.flatMap((at, n) => (at && joints[n] ? [[joints[n][0], at[0]]] : [])).sort((a, b) => a[0] - b[0])
  const [[from, left], [to, right]] = [seen[0], seen.at(-1)]
  if (to - from < 4) return null
  const scale = (right - left) / (to - from)
  return [left - (from - EDGE) * scale - centre, right + (100 - EDGE - to) * scale - centre]
}

function look(round, lane, i, { here, points, joints, seenAt }) {
  if (!here || !points) { lane.lostMs += STEP_MS; lane.hereMs = 0; return }
  lane.lostMs = 0
  lane.hereMs += STEP_MS
  if (seenAt <= lane.seenAt) return
  lane.seenAt = seenAt
  lane.body = measure(lane.body, points)
  if (joints) lane.sees = edges(points, joints, CENTRES[round.people][i]) ?? lane.sees
  lane.stood = lane.stood.filter(at => at > seenAt - LEGS_MS)
  if (hasLegs(points)) lane.stood.push(seenAt)
  // The hips stay when somebody leans.
  const pair = points[LEFT_HIP] && points[RIGHT_HIP] ? [LEFT_HIP, RIGHT_HIP] : [LEFT_SHOULDER, RIGHT_SHOULDER]
  if (!points[pair[0]] || !points[pair[1]]) return
  lane.x += ((points[pair[0]][0] + points[pair[1]][0]) / 2 - CENTRES[round.people][i] - lane.x) * 0.25
}

// ---------------------------------------------------------------- new holes

const outward = i => (i === 0 ? -1 : 1)

function anchorOf(round, lane, i) {
  const [out, inner] = AWAY[round.people]
  if (round.people === 1) return clamp(Math.round(lane.x), -out, out)
  return Math.round(clamp(lane.x * outward(i), -inner, out)) * outward(i)
}

// The next kind, never the same ones in the same order, and all of a deck before one comes again.
function nextKind(round, lane, chapter) {
  const who = stands(lane) ? 'stands' : 'sits'
  if (chapter === DRIPS && lane.count <= 3) {
    return lane.count === 3 ? DECKS[DRIPS][who][0] : ONE[(Math.floor(round.seeds[0] * ONE.length) + lane.count) % ONE.length]
  }
  const key = `${chapter}${who}`
  let deck = lane.decks[key]
  if (!deck || deck.length === 0) {
    const all = DECKS[chapter][who]
    const list = chapter === DRIPS ? all.slice(1) : all
    const from = Math.floor(chance(round) * list.length)
    deck = lane.decks[key] = [...list.slice(from), ...list.slice(0, from)]
  }
  return deck.shift()
}

// The octopus pulls out what's in the wall already: the ones from longest ago, that are where they stand now.
function pulledOut(lane, anchor) {
  const could = lane.past.filter(({ kind, at, holes }) => holes.length > 1 && Math.abs(at - anchor) <= 45 && (stands(lane) || !KINDS[kind].legs))
  if (could.length === 0) return null
  const [first] = could
  lane.past = lane.past.filter(one => one !== first)
  return first
}

function open(round, lane, i, at, joint = null) {
  const chapter = joint?.final ? FINAL : round.phase === FINAL ? FINAL : chapterAt(at)
  const { warn, hold } = HOLES[chapter]
  const anchor = anchorOf(round, lane, i)
  const centre = CENTRES[round.people][i]
  const inner = round.people === 1 ? 0 : -outward(i)
  lane.count += 1
  let kind, way
  let holes = null
  const old = chapter === OCTOPUS ? pulledOut(lane, anchor) : null
  if (old) ({ kind, way } = old)
  else {
    // For both the same one, as in a mirror, if both can do it.
    const isShared = joint?.kind && (stands(lane) || !KINDS[joint.kind].legs)
    kind = isShared ? joint.kind : nextKind(round, lane, chapter === OCTOPUS ? SAWFISH : chapter)
    lane.way = -lane.way
    way = round.people === 2 && (KINDS[kind].goes || joint) ? outward(i) : lane.count === 1 && chance(round) < 0.5 ? -lane.way : lane.way
  }
  if (joint) joint.kind ??= kind
  const body = stands(lane) ? { ...lane.body, floor: lane.body.floor ?? BODY.floor } : { ...lane.body, floor: null }
  holes = old ? old.holes.map(({ x, y, part, thing }) => ({ x, y, part, thing }))
    : holesFor(kind, way, body, inner).map(([x, y, part]) => ({ x: Math.round(clamp(x + anchor, ...lane.sees)) + centre, y, part, thing: round.thing++ % THINGS }))
  for (const one of round.things) if (!one.gone && holes.some(({ x, y }) => Math.hypot(one.x - x, one.y - y) < NEAR)) one.gone = true
  round.latest = at // The TV hears of what's gone.
  lane.wave = {
    id: ++round.ids, chapter, kind, way, anchor, state: WARNS, by: old ? OCTOPUS : chapter === OCTOPUS ? DRIPS : chapter,
    opens: at + warn, need: hold * (round.little ? 0.8 : 1), done: 0, shutAt: 0, openMs: 0, helps: 0, joint,
    holes: holes.map(hole => ({ ...hole, by: null, lost: 0, helped: false })),
  }
}

function openNext(round, lane, i, at) {
  if (lane.wave !== null || at < lane.freeAt || lane.hereMs < 300) return
  const isFinal = at >= FINAL_FROM
  if (isFinal && lane.hadFinal) return
  const isDue = isFinal || round.phase === WAVE || at >= TOGETHER[round.joints]
  if (round.people === 1) {
    if (isFinal) { round.phase === FINAL || enter(round, FINAL, at); lane.hadFinal = true }
    return open(round, lane, i, at, isFinal ? { final: true, left: [] } : null)
  }
  if (round.joint?.left.includes(i)) {
    const { joint } = round
    joint.left = joint.left.filter(n => n !== i)
    if (joint.final) lane.hadFinal = true
    return open(round, lane, i, at, joint)
  }
  if (!isDue) return open(round, lane, i, at)
  // Whoever is free first begins, and the other one comes as soon as theirs are shut.
  const left = round.lanes.flatMap((other, n) => (n !== i && other.lostMs < GONE_MS ? [n] : []))
  if (!isFinal && round.phase !== WAVE) round.joints += 1
  if (isFinal) { enter(round, FINAL, at); lane.hadFinal = true }
  round.joint = { final: isFinal, left }
  open(round, lane, i, at, round.joint)
}

function enter(round, phase, at) {
  if (round.phase === phase) return
  Object.assign(round, { phase, since: at })
  if (phase >= WAVE) round.surge = SURGE
}

// ---------------------------------------------------------------- holding them

function hold(round, lane, { here, points }) {
  const { wave } = lane
  const more = round.little ? 8 : 0
  for (const hole of wave.holes) {
    if (hole.helped) continue
    const joint = here && points ? holderOf(points, [hole.x, hole.y], hole.by, more) : null
    if (joint !== null) { hole.by = joint; hole.lost = 0; continue }
    if (hole.by === null) continue
    hole.lost += STEP_MS
    if (hole.lost > (here && points?.[hole.by] ? SLIPS_MS : LOST_MS)) hole.by = null
  }
}

const isHeld = ({ holes }) => holes.every(({ by, helped }) => by !== null || helped)

function shut(round, lane, at) {
  const { wave } = lane
  const mine = wave.holes.filter(({ helped }) => !helped).length
  lane.points += mine
  if (mine >= 2 && mine === wave.holes.length) lane.poses += 1
  lane.idle = mine > 0 ? 0 : lane.idle + 1
  Object.assign(wave, { state: SHUT, shutAt: at })
  lane.freeAt = at + REST_MS
  round.latest = at
  for (const { x, y, thing } of wave.holes) round.things.push({ x, y, thing, gone: false })
  lane.past.push({ kind: wave.kind, way: wave.way, at: wave.anchor, holes: wave.holes })
}

// The crabs do all that are left by themselves.
function shutWithout(round, lane, at) {
  lane.wave.holes.forEach(hole => { hole.helped = true })
  shut(round, lane, at)
}

function work(round, lane, at) {
  const { wave } = lane
  const isThere = lane.lostMs <= LOST_MS
  if (lane.lostMs > GONE_MS) return shutWithout(round, lane, at)
  if (!isThere) return // Nobody knows, so nothing is undone either.
  // Whoever has let the crabs do everything for a while just watches, and nobody waits for them.
  const counts = other => other === lane || other.idle < IDLE
  const group = wave.joint ? round.lanes.filter(other => other.wave?.joint === wave.joint && counts(other)) : [lane]
  const waits = wave.joint ? wave.joint.left.some(n => round.lanes[n].lostMs < GONE_MS && counts(round.lanes[n])) : false
  if (!waits && group.every(other => other.wave.state !== WARNS && (other.wave.state === SHUT || isHeld(other.wave)))) {
    wave.done += STEP_MS / (1 + SLOWER * round.water)
    if (wave.done >= wave.need) shut(round, lane, at)
    return
  }
  wave.done = Math.max(0, wave.done - STEP_MS * LETS_GO)
  // Nobody waits long for the other one: help comes twice as fast to whoever isn't there yet.
  const isAwaited = group.length > 1 && !isHeld(wave) && group.some(other => other !== lane && other.wave.state === OPEN && isHeld(other.wave))
  wave.openMs += STEP_MS * (isAwaited ? 2 : 1)
  if (wave.openMs < HELP_MS[0] * (round.little ? 0.75 : 1) + wave.helps * HELP_MS[1]) return
  const open = wave.holes.filter(({ by, helped }) => by === null && !helped)
  if (open.length === 0) return
  open.at(-1).helped = true // The feet and the like come last in a pose, and they're the hardest.
  wave.helps += 1
  if (wave.holes.every(({ helped }) => helped)) shut(round, lane, at)
}

function flow(round, at) {
  const seconds = STEP_MS / 1000
  const open = round.lanes.reduce((sum, { wave, lostMs }) => sum + (wave?.state === OPEN && lostMs === 0 && at > wave.opens + 400
    ? wave.holes.filter(({ by, helped }) => by === null && !helped).length : 0), 0)
  const washed = Math.min(round.surge, 0.25 * seconds)
  round.surge -= washed
  const change = washed > 0 ? washed : open > 0 ? RISES * open / round.people * seconds : -PUMPS * seconds
  round.water = clamp(round.water + change, 0, 1)
  round.highest = Math.max(round.highest, round.water)
}

// ---------------------------------------------------------------- step by step

export function playRound(round, places, { at }) {
  round.at = at
  if (round.home !== null) return
  if (round.phase !== FINAL) enter(round, chapterAt(at), at)
  round.lanes.forEach((lane, i) => {
    look(round, lane, i, places[i])
    const { wave } = lane
    if (wave?.state === WARNS && at >= wave.opens) wave.state = OPEN
    if (wave?.state === SHUT && at >= lane.freeAt) lane.wave = null
    if (wave?.state === WARNS || wave?.state === OPEN) hold(round, lane, places[i])
  })
  for (const lane of round.lanes) if (lane.wave?.state === OPEN) work(round, lane, at)
  // Time's up for whatever is still open: for the last ones, and at the very end.
  const isFinal = lane => Boolean(lane.wave?.joint?.final)
  for (const lane of round.lanes) {
    if (lane.wave && lane.wave.state !== SHUT && (at >= LAST_MS || (at >= FINAL_AT && !isFinal(lane)))) shutWithout(round, lane, at)
  }
  if (at < LAST_MS) round.lanes.forEach((lane, i) => openNext(round, lane, i, at))
  flow(round, at)
  if (round.phase === FINAL && !round.lanes.some(({ wave }) => wave) && !round.joint?.left.some(i => round.lanes[i].hereMs > 0)) goHome(round, at)
  else if (at >= LAST_MS + REST_MS) goHome(round, at)
}

function goHome(round, at) {
  round.home = at
  Object.assign(round, { phase: HOME, since: at })
}
const isOver = ({ home, at }) => home !== null && at >= home + HOME_MS

const tenth = ms => Math.round(ms / 10)

// [chapter, since when, water 0 to 100, one of the things in the wall, a list for each place]. Times in 10 ms.
//   a thing: [number, how many there are, x, y, what it is, 1 when it's gone]. They come one after the other, again and
//     again, so a TV that comes late has them all too. Just after a change it's the last few.
//   a place: [points], and with holes: [points, state, kind, way, who made them, when they open, when they were shut,
//     how far the crab is 0 to 100, 1 when both have to hold, and for each hole x, y, which part, thing, held by joint + 1, 0 or -1 for a crab]
export function showRound(round) {
  const { things, at } = round
  const n = at - round.latest < 500 && things.length > 8 ? things.length - 1 - Math.floor(at / STEP_MS) % 8 : Math.floor(at / STEP_MS) % Math.max(1, things.length)
  const thing = things[n]
  return [round.phase, tenth(round.since), Math.round(round.water * 100), thing ? [n, things.length, thing.x, thing.y, thing.thing, thing.gone ? 1 : 0] : [],
    ...round.lanes.map(({ points, wave }) => (wave === null ? [points] : [
      points, wave.state, NAMES.indexOf(wave.kind), wave.way, wave.by, tenth(wave.opens), tenth(wave.shutAt), Math.min(100, Math.round(wave.done / wave.need * 100)), round.people === 2 && wave.joint ? 1 : 0,
      ...wave.holes.flatMap(({ x, y, part, thing: what, by, helped }) => [x, y, part, what, helped ? -1 : by === null ? 0 : by + 1]),
    ]))]
}

const sum = (list, key) => list.reduce((all, one) => all + one[key], 0)

const game = bodyGame({
  sit: true,
  seconds: MOST_SECONDS,
  unit: ['plug', 'plugs'],
  begin: beginRound,
  play: playRound,
  isDone: isOver,
  show: showRound,
  result: ({ lanes, highest }) => ({ score: sum(lanes, 'points'), each: [0, 1].map(i => lanes[i]?.points ?? 0), poses: sum(lanes, 'poses'), wet: Math.round(highest * 100) }),
  line(results) {
    const { score, poses, wet } = results.at(-1)
    const before = results.slice(0, -1).map(one => one.score)
    if (score === 0) return 'The crabs kept you afloat!'
    if (before.length > 0 && score > Math.max(...before)) return 'Your best one yet!'
    if (wet >= 95) return 'Up to your neck, and afloat!'
    if (poses >= 3) return `${poses} silly poses, still afloat!`
    return 'Still afloat!'
  },
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, scene, over } = game

// While the boat sails home nobody has to stand anywhere.
export function step(state, inputs, random, room = null) {
  const { round } = state
  if (state.kind !== 'play' || round.home === null) return game.step(state, inputs, random, room)
  state.step += 1
  if (room?.closed) { state.end = 'closed'; return state }
  follow(state.crowd, inputs[state.who], state.step * STEP_MS, false)
  state.clock += 1
  round.at = state.clock * STEP_MS
  if (isOver(round)) state.end = 'done'
  return state
}

// The bar at the top runs out when the boat sails home.
export function frame(state) {
  const numbers = game.frame(state)
  if (state.kind === 'play') numbers[1][2] = Math.round((state.round.home ?? LAST_MS) / STEP_MS)
  return numbers
}
