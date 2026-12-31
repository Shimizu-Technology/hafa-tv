// Plug the Leaks: water squirts into a glass-bottomed boat, and whoever stands there holds the holes shut with hands, feet,
// knees, elbows and head, until a small crab has hammered something into each. Holes that open together are on one crack:
// they have to be held together, and poses.mjs makes them so that it's a pose. games/body/body.mjs does everything but the
// round itself.

import { CENTRES, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, MOST_SECONDS, RIGHT_HIP, RIGHT_SHOULDER, bodyGame, clamp, follow } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { BODY, FOOT, HEAD, KINDS, KNEE, NAMES, fit, holderOf, measure } from './poses.mjs'

// ---------------------------------------------------------------- the chapters

export const [DRIPS, SAWFISH, OCTOPUS, WAVE, FINAL, HOME] = [1, 2, 3, 4, 5, 6]
const CHAPTERS = [[DRIPS, 0], [SAWFISH, 20_000], [OCTOPUS, 41_000], [WAVE, 60_000]]
const FINAL_FROM = 71_000 // Whoever is free from here on gets the last ones,
const FINAL_AT = 74_500 // and from here on everybody.
const LAST_MS = 82_000
const HOME_MS = 6_800 // The boat from outside, with everything that's stuck in it.
const WORLD_MS = 143_000 // The whole live round with all its pauses. The base ends one at 145 s, and at 150 s the server stops the game.
const SHORTEST_RIDE_MS = 2_000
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
const SLIPS_MS = 150 // One that's seen somewhere else for a moment too: a camera is wrong now and then,
const SLIPS = 2 // and one picture alone never says so.
const LETS_GO = 0.6 // How fast it's undone while they don't hold everything.
const HELP_MS = [6_000, 3_500] // So long open, and a crab does the first one by itself, and then the next.
const GONE_MS = 1_500
const IDLE = 2
const RISES = 0.05 // In a second, for each hole that's open. Full is 1, up to the shoulders.
const PUMPS = 0.05
const SLOWER = 0.6 // In high water the crabs swim, and it takes so much longer.
export const THINGS = 14 // What a crab puts in: screen.js draws them.
const NEAR = 72 // Something in the wall nearer to a new hole than this falls out.
const AWAY = { 1: [150, 150], 2: [28, 14] } // They'd better stand no further than this from the middle of their place, outward and inward.
const MOVES = { stands: 32, sits: 8 } // So far somebody steps or leans for a pose.

export const [NOTHING, WARNS, OPEN, SHUT] = Array(4).keys()

const newArm = () => ({ seenAt: null, isGone: false, fails: 0, back: 0, out: 0 })
const newLane = () => ({
  points: 0, poses: 0, idle: 0, hereMs: 0, lostMs: Infinity, seenAt: -Infinity, isFresh: false,
  body: { ...BODY }, x: null, sees: [-Infinity, Infinity], arms: [newArm(), newArm()],
  legs: [], calmMs: 0, looks: 0, size: null, sizeAt: 0, scale: 8, otherSince: null, legless: false, lifts: 0, hasLifted: false, isSeated: false, anewAt: null, isFitted: true,
  sat: false, stoodStill: false, isNew: false, // How they were at the hello, and that it's somebody else since then, or may be.
  wave: null, freeAt: FIRST_MS, decks: {}, past: [], way: 1, count: 0,
})

const chapterAt = at => CHAPTERS.findLast(([, from]) => at >= from)[0]
// After long pauses the last ones come earlier, so that there's always time for the way home.
const lastOf = round => Math.min(LAST_MS, round.until - HOME_MS - REST_MS - 300)
const earlier = (round, ms) => ms - LAST_MS + lastOf(round)

export function beginRound({ people, little, random }) {
  // One number for everything that differs from round to round: play() may be called without a `random` of its own.
  const seeds = Array.from({ length: 64 }, random)
  return {
    people, little, at: 0, phase: DRIPS, since: 0, water: 0, highest: 0, surge: 0,
    lanes: Array.from({ length: people }, newLane),
    joint: null, joints: 0, ids: 0, final: false,
    things: [], thing: Math.floor(random() * THINGS),
    until: Infinity, // When all of it has to be over, on this round's own clock. Every pause brings it nearer.
    home: null, seeds, drawn: 0,
  }
}
const chance = round => round.seeds[round.drawn++ % round.seeds.length]

// ---------------------------------------------------------------- who stands there

const FRESH_MS = 1_200 // Without a picture for so long it may be somebody else who comes.
const LEGS_MS = 2_500
const CALM_MS = 450 // So long after a foot was in the air both are down again.
const OTHER = 1.28 // So many times larger or smaller from one picture to the next, their shoulders and their trunk, and for OTHER_MS: that's somebody else.
const OTHER_MS = 400
const WALKS = 1.45 // Whoever steps nearer gets so many times larger in a second, and pictures may be lost on the way.
const SIZE_MS = 150
const LOOKS = 5 // Pictures to know how somebody is.
const SETTLES_MS = 4_000 // The stage takes a while to get used to somebody else's size. Nobody waits longer than this.
const [UNSEEN_MS, SEEN_AGAIN] = [4_000, 4] // A hand that isn't there for so long, and in how many pictures in a row it is again.
const LIFTED = 0.22 // One foot so much higher than the other, in trunks, is in the air.
const FAILS = 2 // So often in a row a crab had to help the same arm: they have only one just now.

const between = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const trunkOf = points => {
  const [a, b, c, d] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP].map(joint => points[joint])
  if (!a || !b || !c || !d) return null
  const [top, low] = [between(a, b), between(c, d)]
  return Math.max(1, Math.hypot(top[0] - low[0], top[1] - low[1]))
}

// How large somebody is in the picture: their trunk and how broad their shoulders are. A crouch or a turn changes one of
// them, a child in an adult's place both.
function isSomebodyElse(lane, points, joints, seenAt) {
  const other = joints.findIndex((at, n) => at && points[n] && Math.abs(at[1] - joints[LEFT_SHOULDER][1]) >= 5)
  if (other >= 0) lane.scale = (points[other][1] - points[LEFT_SHOULDER][1]) / (joints[other][1] - joints[LEFT_SHOULDER][1])
  const trunk = trunkOf(points)
  if (trunk === null) return false
  const now = [trunk, Math.max(1, Math.abs(points[LEFT_SHOULDER][0] - points[RIGHT_SHOULDER][0]))].map(size => size / lane.scale)
  const ms = seenAt - lane.sizeAt
  lane.sizeAt = seenAt
  if (lane.size === null) { lane.size = now; return false }
  // It has to be a leap: whoever walks grows a little with each picture. After the leap they stay that large.
  const least = lane.otherSince === null ? OTHER * WALKS ** (ms / 1000) : OTHER
  const more = now.map((size, i) => size / lane.size[i])
  if (more.every(n => n > least) || more.every(n => n < 1 / least)) return seenAt - (lane.otherSince ??= seenAt) >= OTHER_MS
  lane.otherSince = null
  lane.size = lane.size.map((size, i) => size + (now[i] - size) * (1 - Math.exp(-ms / SIZE_MS)))
  return false
}

// From here on as if they had just come.
const measureAnew = (lane, at) => Object.assign(lane, {
  body: { ...BODY }, x: null, arms: [newArm(), newArm()], legs: [], looks: 0, size: null, otherSince: null, legless: false, lifts: 0, hasLifted: false, isSeated: false, anewAt: at, isFitted: false, isNew: true, stoodStill: false,
})

// Do they stand? On a chair the thighs come towards the camera, and behind a table there are none. As strict as the base
// when it decides it (games/body/people.mjs), for every leg there is, and over some seconds: one picture trembles too much.
// Whoever may be sitting is taken to sit.
function legsLike({ legs }) {
  return [1, 2].map(side => legs.filter(one => one.trunk !== null && one[side] !== null)).map((looks, i) => {
    const sum = of => looks.reduce((all, one) => all + of(one), 0)
    return { count: looks.length, trunk: sum(one => one.trunk), knee: sum(one => one[i + 1][0]), foot: sum(one => one[i + 1][1]) }
  }).filter(({ count }) => count >= LOOKS).map(({ trunk, knee, foot }) => [knee / trunk, foot / trunk])
}
function stands(lane) {
  if (lane.sat && !lane.isNew) return false
  const seen = legsLike(lane)
  return seen.length > 0 && seen.every(([knee, foot]) => knee > 0.5 && foot > 1.35)
}
// Legs that hang down from a high stool look just like that. So a crab that had to help with a foot or a knee once says that
// there are none for the wall, until a foot really was in the air.
const usesLegs = lane => stands(lane) && !lane.legless
function followLegs(lane, points) {
  const [a, b, trunk] = [points[LEFT_FOOT], points[LEFT_FOOT + 1], trunkOf(points)]
  lane.lifts = a && b && trunk && Math.abs(a[1] - b[1]) > trunk * LIFTED ? lane.lifts + 1 : 0
  if (lane.lifts >= SEEN_AGAIN) Object.assign(lane, { legless: false, hasLifted: true })
}
const isLeg = ({ part }) => part === FOOT || part === KNEE

// For the TV's stool, and never a guess: the thighs come towards the camera, or the feet are much too high. What's between
// that and standing gets neither a stool nor holes for legs.
function sitsForSure(lane) {
  const seen = legsLike(lane)
  const more = lane.isSeated ? 0.05 : 0 // It doesn't come and go.
  return seen.length > 0 && seen.every(([knee, foot]) => knee < 0.42 + more || foot < 1 + more)
}
const tallOf = points => {
  const [a, b, c, d] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP].map(joint => points[joint])
  return a && b && c && d ? between(c, d)[1] - between(a, b)[1] : null
}
const legOf = (points, side) => {
  const [hip, knee, foot] = [LEFT_HIP, LEFT_KNEE, LEFT_FOOT].map(joint => points[joint + side]?.[1])
  return hip === undefined || knee === undefined || foot === undefined ? null : [knee - hip, foot - hip]
}
// While a foot is on a hole in the wall, it says nothing about chairs.
const isCalm = ({ wave, isFitted }, seenAt) => !isFitted || wave === null || !KINDS[wave.kind].legs || (wave.state === SHUT && seenAt > wave.shutAt + CALM_MS)

// Which arms can they use? Not one that nobody sees, and not one that a crab had to help again and again. As soon as it's
// there, or reaches out for something, it can again.
function followArms(lane, points, seenAt) {
  lane.arms.forEach((arm, side) => {
    const [shoulder, hand] = [points[LEFT_SHOULDER + side], points[LEFT_HAND + side]]
    arm.seenAt ??= seenAt
    if (!hand) { arm.back = 0; if (seenAt - arm.seenAt > UNSEEN_MS) arm.isGone = true; return }
    arm.seenAt = seenAt
    arm.back += 1
    if (arm.isGone && arm.back >= SEEN_AGAIN) arm.isGone = false
    // Up, or out to its own side. In a sling it's at the chest, or on the other side.
    const [out, down] = shoulder ? [(hand[0] - shoulder[0]) * (side ? 1 : -1), hand[1] - shoulder[1]] : [0, 0]
    const isOut = down < lane.body.arm * -0.3 || (out > lane.body.arm * 0.5 && down < lane.body.arm * 0.65)
    arm.out = isOut ? arm.out + 1 : 0
    if (arm.out >= SEEN_AGAIN) arm.fails = 0
  })
}
const armOf = joint => (joint >= LEFT_ELBOW && joint < LEFT_HIP ? (joint - LEFT_ELBOW) % 2 : null)
// Whoever does nothing with either of them has two all the same.
function isWithout({ arms }, joint) {
  const side = armOf(joint)
  const isOff = arm => arm.isGone || arm.fails >= FAILS
  return side !== null && isOff(arms[side]) && !isOff(arms[1 - side])
}

// How far to both sides the camera sees, on the stage and from their centre: a hand out there couldn't hold anything. Two
// of them have half of the picture each.
const EDGE = 4 // In % of the picture.
const LINE = 2
function edges(points, joints, i, people) {
  const seen = points.flatMap((at, n) => (at && joints[n] ? [[joints[n][0], at[0]]] : [])).sort((a, b) => a[0] - b[0])
  const [[from, left], [to, right]] = [seen[0], seen.at(-1)]
  if (to - from < 4) return null
  const scale = (right - left) / (to - from)
  const [low, high] = [people === 2 && i === 1 ? 50 + LINE : EDGE, people === 2 && i === 0 ? 50 - LINE : 100 - EDGE]
  return [low, high].map(x => left + (x - from) * scale)
}

function look(round, lane, i, { here, points, joints, seenAt }, at) {
  lane.isFresh = false
  if (!here || !points) { lane.lostMs += STEP_MS; lane.hereMs = 0; return }
  lane.lostMs = 0
  lane.hereMs += STEP_MS
  if (seenAt <= lane.seenAt) return
  const gap = seenAt - lane.seenAt
  // While nobody's there the clock stands still, so a long absence looks like a short one.
  if ((gap > FRESH_MS || lane.stoodStill) && lane.size !== null) measureAnew(lane, at)
  Object.assign(lane, { seenAt, isFresh: true, stoodStill: false })
  const [a, b] = [points[LEFT_SHOULDER], points[RIGHT_SHOULDER]]
  if (!a || !b) return
  if (isSomebodyElse(lane, points, joints ?? points, seenAt)) measureAnew(lane, at)
  lane.looks += 1
  lane.body = measure(lane.body, points)
  followArms(lane, points, seenAt)
  followLegs(lane, points)
  if (joints) lane.sees = edges(points, joints, i, round.people) ?? lane.sees
  if (isCalm(lane, seenAt)) {
    lane.calmMs += Math.min(gap, 200)
    lane.legs = lane.legs.filter(one => one.at > lane.calmMs - LEGS_MS)
    // How tall the trunk is, and not how long: whoever leans has no shorter legs.
    lane.legs.push({ at: lane.calmMs, trunk: tallOf(points), 1: legOf(points, 0), 2: legOf(points, 1) })
  }
  lane.isSeated = sitsForSure(lane)
  // The hips stay when somebody leans.
  const pair = points[LEFT_HIP] && points[RIGHT_HIP] ? [LEFT_HIP, RIGHT_HIP] : [LEFT_SHOULDER, RIGHT_SHOULDER]
  const x = between(points[pair[0]], points[pair[1]])[0]
  lane.x = lane.x === null ? x : lane.x + (x - lane.x) * 0.25
  // The stage is right for them when their trunk is about as long and their shoulders as high as everybody's.
  if (lane.anewAt !== null && (at - lane.anewAt > SETTLES_MS || (Math.abs((trunkOf(points) ?? 125) / 125 - 1) < 0.2 && Math.abs(between(a, b)[1] - 205) < 30))) lane.anewAt = null
  if (!lane.isFitted && lane.looks >= LOOKS) { lane.isFitted = true; takeOver(round, lane, points, at) }
}

// Somebody else stands there now: what they can't reach, a crab shuts at once.
function takeOver(round, lane, points, at) {
  const { wave } = lane
  if (wave === null || wave.state === SHUT) return
  const trunk = trunkOf(points) ?? 125
  const isNear = (from, to, far) => from && Math.hypot(from[0] - to[0], from[1] - to[1]) <= far
  for (const hole of wave.holes) {
    const to = [hole.x, hole.y]
    const fits = isLeg(hole) ? stands(lane)
      : hole.part === HEAD ? isNear(points[0], to, trunk * 0.9)
        : isNear(points[LEFT_SHOULDER], to, trunk * 1.4) || isNear(points[RIGHT_SHOULDER], to, trunk * 1.4)
    if (!fits) Object.assign(hole, { helped: true, by: null })
  }
  if (wave.holes.every(({ helped }) => helped)) shut(round, lane, at)
}

// ---------------------------------------------------------------- new holes

const outward = i => (i === 0 ? -1 : 1)

// Where a hole may be: in their own part of the camera's picture and of the wall. Up there on the right is the small mirror.
const WALL = [50, 910]
const MIRROR = 836
const BESIDE = 62 // Between two of them nothing is nearer to the middle.
function roomOf(round, lane, i) {
  const low = Math.max(lane.sees[0], round.people === 2 && i === 1 ? 480 + BESIDE : WALL[0])
  const high = Math.min(lane.sees[1], round.people === 2 && i === 0 ? 480 - BESIDE : WALL[1])
  return y => [low, y < 190 ? Math.min(high, MIRROR) : high]
}

function wishOf(round, lane, i) {
  const [out, inner] = AWAY[round.people]
  const centre = CENTRES[round.people][i]
  return centre + clamp((lane.x - centre) * outward(i), round.people === 1 ? -out : -inner, out) * outward(i)
}

// The next kind, never the same ones in the same order, and all of a deck before one comes again.
function nextKind(round, lane, chapter) {
  const who = usesLegs(lane) ? 'stands' : 'sits'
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

// The octopus pulls out what's in the wall already: the ones from longest ago, that they can reach from where they are now.
function pulledOut(lane, room) {
  const isUp = usesLegs(lane)
  const could = lane.past.filter(({ kind, at, holes }) => holes.length > 1 && Math.abs(at - lane.x) <= (isUp ? 40 : 20) && (isUp || !KINDS[kind].legs) &&
    holes.every(({ x, y, joint }) => !isWithout(lane, joint) && x >= room(y)[0] && x <= room(y)[1]))
  if (could.length === 0) return null
  const [first] = could
  lane.past = lane.past.filter(one => one !== first)
  return first
}

// The pose that's due, to the side that's due. When it doesn't fit there, the other side, and then another pose: any that
// takes as much, and at last a single hole. Whoever has only one arm gets one with head and feet, where that arm is enough.
function choose(round, lane, i, kind, way, room, isFixed) {
  const isUp = usesLegs(lane)
  const body = { ...lane.body, floor: isUp ? lane.body.floor ?? BODY.floor : null }
  const where = { x: lane.x, wish: wishOf(round, lane, i), move: isUp ? MOVES.stands : MOVES.sits, room }
  const good = holes => holes.filter(([, , , joint]) => !isWithout(lane, joint)).length
  const best = name => {
    const ways = isFixed || (round.people === 2 && KINDS[name].goes) ? [outward(i)] : [way, -way]
    return ways.map(to => ({ kind: name, way: to, holes: fit(name, to, body, where) }))
      .filter(({ holes }) => holes !== null && good(holes) > 0).sort((a, b) => good(b.holes) - good(a.holes))[0] ?? null
  }
  const first = best(kind)
  const wanted = Math.min(2, KINDS[kind].holes(way).length)
  if (first !== null && good(first.holes) >= wanted) return first
  if (lane.arms.some((_, side) => isWithout(lane, LEFT_HAND + side))) {
    const list = isUp ? ['karate', 'flamingo', 'windmill', 'starfish', 'peek'] : ['peek', 'lookout', 'lighthouse', 'robot']
    const from = lane.count % list.length
    for (const name of [...list.slice(from), ...list.slice(0, from)]) {
      const other = best(name)
      if (other !== null && good(other.holes) >= wanted) return other
    }
  }
  if (first !== null) return first
  for (const name of [...(isUp ? ['karate', 'flamingo', 'hooray', 'disco', 'peek'] : ['hooray', 'disco', 'peek', 'chicken']), ...ONE]) {
    const other = best(name)
    if (other !== null) return other
  }
  return null
}

const GRID = 4 // Every place in the wall is a multiple of this, so that a frame has room for all the plugs.
const onGrid = n => Math.round(n / GRID) * GRID

// true when there's one now. In a corner where nothing fits there's none.
function open(round, lane, i, at, joint = null) {
  const chapter = joint?.final ? FINAL : round.phase === FINAL ? FINAL : chapterAt(at)
  const { warn, hold } = HOLES[chapter]
  const room = roomOf(round, lane, i)
  const old = chapter === OCTOPUS ? pulledOut(lane, room) : null
  let made = old
  if (!old) {
    lane.count += 1
    // For both the same one, as in a mirror, if both can do it.
    const isShared = joint?.kind && (usesLegs(lane) || !KINDS[joint.kind].legs)
    const kind = isShared ? joint.kind : nextKind(round, lane, chapter === OCTOPUS ? SAWFISH : chapter)
    lane.way = -lane.way
    const isFixed = round.people === 2 && Boolean(KINDS[kind].goes || joint)
    made = choose(round, lane, i, kind, isFixed ? outward(i) : lane.count === 1 && chance(round) < 0.5 ? -lane.way : lane.way, room, isFixed)
    if (made === null) { lane.freeAt = at + REST_MS; return false }
    made.holes = made.holes.map(([x, y, part, hand]) => ({ x: onGrid(x), y: onGrid(y), part, joint: hand, thing: round.thing++ % THINGS }))
  }
  if (joint) joint.kind ??= made.kind
  const holes = made.holes.map(({ x, y, part, joint: hand, thing }) => ({ x, y, part, joint: hand, thing, by: null, lost: 0, misses: 0, helped: isWithout(lane, hand) }))
  for (const one of round.things) if (!one.gone && holes.some(({ x, y }) => Math.hypot(one.x - x, one.y - y) < NEAR)) one.gone = true
  lane.wave = {
    id: ++round.ids, chapter, kind: made.kind, way: made.way, state: WARNS, by: old ? OCTOPUS : chapter === OCTOPUS ? DRIPS : chapter,
    opens: at + warn, need: hold * (round.little ? 0.8 : 1), done: 0, shutAt: 0, openMs: 0, realMs: 0, helps: 0, joint, holes,
  }
  return true
}

function openNext(round, lane, i, at) {
  if (lane.wave !== null || at < lane.freeAt || lane.hereMs < 300 || lane.x === null || lane.anewAt !== null) return
  const isFinal = at >= earlier(round, FINAL_FROM)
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
  if (isFinal) { enter(round, FINAL, at); lane.hadFinal = true }
  const joint = { final: isFinal, left }
  if (!open(round, lane, i, at, joint)) return
  if (!isFinal && round.phase !== WAVE) round.joints += 1
  round.joint = joint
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
    if (joint !== null) { Object.assign(hole, { by: joint, lost: 0, misses: 0 }); continue }
    if (hole.by === null) continue
    hole.lost += STEP_MS
    if (lane.isFresh) hole.misses += 1
    const isThere = here && points
    if (hole.lost > (isThere && points[hole.by] ? SLIPS_MS : LOST_MS) && (!isThere || hole.misses >= SLIPS)) hole.by = null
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
  for (const hole of wave.holes) {
    if (hole.helped) continue
    if (armOf(hole.joint) !== null) lane.arms[armOf(hole.joint)].fails = 0
    if (isLeg(hole)) lane.hasLifted = true
  }
  for (const { x, y, thing } of wave.holes) round.things.push({ x, y, thing, gone: false })
  lane.past.push({ kind: wave.kind, way: wave.way, at: lane.x ?? 0, holes: wave.holes })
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
  const waits = wave.joint ? wave.joint.left.some(n => round.lanes[n].lostMs < GONE_MS && round.lanes[n].anewAt === null && counts(round.lanes[n])) : false
  if (!waits && group.every(other => other.wave.state !== WARNS && (other.wave.state === SHUT || isHeld(other.wave)))) {
    wave.done += STEP_MS / (1 + SLOWER * round.water)
    if (wave.done >= wave.need) shut(round, lane, at)
    return
  }
  // The other one is lost for a moment, and it's all held here: it waits.
  if (isHeld(wave) && group.every(other => other === lane || other.lostMs > 0 || other.wave.state === SHUT || isHeld(other.wave)) && group.some(other => other.lostMs > 0)) return
  wave.done = Math.max(0, wave.done - STEP_MS * LETS_GO)
  // Nobody waits long for the other one: help comes twice as fast to whoever isn't there yet.
  const isAwaited = group.length > 1 && !isHeld(wave) && group.some(other => other !== lane && other.wave.state === OPEN && isHeld(other.wave))
  wave.openMs += STEP_MS * (isAwaited ? 2 : 1)
  wave.realMs += STEP_MS
  const open = wave.holes.filter(({ by, helped }) => by === null && !helped)
  if (open.length === 0) return
  const hole = open.at(-1) // The feet and the like come last in a pose, and they're the hardest.
  const arm = lane.arms[armOf(hole.joint)]
  // An arm that couldn't the last time either gets it sooner, and so does a foot that nobody ever saw in the air. But for
  // that one they have all of the time, whoever waits.
  const isFirstLeg = isLeg(hole) && !lane.hasLifted
  if (isFirstLeg && wave.realMs < HELP_MS[1]) return
  if (wave.openMs < (arm?.fails > 0 || isFirstLeg ? HELP_MS[1] : HELP_MS[0] * (round.little ? 0.75 : 1)) + wave.helps * HELP_MS[1]) return
  hole.helped = true
  if (arm) arm.fails += 1
  if (isLeg(hole)) lane.legless = true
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
    look(round, lane, i, places[i], at)
    const { wave } = lane
    if (wave?.state === WARNS && at >= wave.opens) wave.state = OPEN
    if (wave?.state === SHUT && at >= lane.freeAt) lane.wave = null
    if (wave?.state === WARNS || wave?.state === OPEN) hold(round, lane, places[i])
  })
  for (const lane of round.lanes) if (lane.wave?.state === OPEN) work(round, lane, at)
  // Time's up for whatever is still open: for the last ones, and at the very end.
  const last = lastOf(round)
  const isFinal = lane => Boolean(lane.wave?.joint?.final)
  for (const lane of round.lanes) {
    if (lane.wave && lane.wave.state !== SHUT && (at >= last || (at >= earlier(round, FINAL_AT) && !isFinal(lane)))) shutWithout(round, lane, at)
  }
  if (at < last) round.lanes.forEach((lane, i) => openNext(round, lane, i, at))
  flow(round, at)
  if (round.phase === FINAL && !round.lanes.some(({ wave }) => wave) && !round.joint?.left.some(i => round.lanes[i].hereMs > 0)) goHome(round, at)
  else if (at >= last + REST_MS) goHome(round, at)
}

function goHome(round, at) {
  round.home = at
  Object.assign(round, { phase: HOME, since: at })
}
// Whatever the pauses took: a shorter ride, or none.
const isOver = ({ home, at, until }) => home !== null && (at >= Math.min(home + HOME_MS, until) || until - home < SHORTEST_RIDE_MS)

const tenth = ms => Math.round(ms / 10)

// [chapter, since when, water 0 to 100, [who sits: 1 for the first and 2 for the second one, and 4 and 8 for whose legs are in
// the picture, ...the things in the wall], a list for each place]. Times in 10 ms.
//   a thing: x / 4, y / 4 and what it is as one number, so that all of them fit in every frame, and a TV that comes late has
//     them too.
//   a place: [points], and with holes: [points, state, kind, way, who made them, when they open, when they were shut,
//     how far the crab is 0 to 100, 1 when both have to hold, and for each hole x, y, which part, thing, held by joint + 1, 0 or -1 for a crab]
const packed = ({ x, y, thing }) => (x / GRID * 135 + y / GRID) * THINGS + thing
export function showRound(round) {
  const sitting = round.lanes.reduce((bits, lane, i) => bits | (lane.isSeated ? 1 << i : 0) | (legsLike(lane).length > 0 ? 4 << i : 0), 0)
  return [round.phase, tenth(round.since), Math.round(round.water * 100), [sitting, ...round.things.filter(({ gone }) => !gone).map(packed)],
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
  if (state.kind !== 'play' || round.home === null) {
    if (state.kind === 'play') {
      if (state.still) for (const lane of round.lanes) lane.stoodStill = true
      round.until = (state.clock - state.step) * STEP_MS + WORLD_MS
      // Whoever sat at the hello, or wasn't seen to stand.
      state.crowd.people.forEach(({ middle }, i) => { round.lanes[i].sat = middle?.stands === false })
    }
    return game.step(state, inputs, random, room)
  }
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
  if (state.kind === 'play') numbers[1][2] = Math.round((state.round.home ?? lastOf(state.round)) / STEP_MS)
  return numbers
}
