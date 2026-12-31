// Foggy Photo: a window, fogged up, and behind it one of the family's own photos. Hands wipe it clear like a cloth. Then
// two names hang under it, and whoever stands there leans, steps or points to one and holds it for a second. The less was
// wiped, the more stars. Right, wrong or nothing at all: the photo clears up with its name.
//
// games/body/body.mjs does everything but the round itself, glass.mjs has the fog, and Photo Reveal (../photo/rules.mjs)
// chooses the photos and the wrong names, by the same rules as for itself.
//
// Every photo is a live round of its own, because only the room knows photos and it says which one may be on the TV. So the
// room's state keeps step 'play' for all of them, and `foggy` in it says how far they are. What must hold:
// - Only the TV's view has a `photoId`, never more than the one of now, and only while it's played.
// - Names are in the TV's view only: the two to choose from, once it's time to, and those that have been shown. Which of the
//   two is right is not in it. A frame says that with a 0 or a 1, once it's been answered. A frame, a world and a phone never
//   have a name.
// - A photo that's taken away or called something else is out of the view at once, also from the row at the end, and the
//   round goes on with another.

import { CENTRES, LEFT_SHOULDER, NOSE, bodyGame, clamp, follow } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { checkPhotos as hasEnough, drawNextPhoto, normalizePhotos, photosNeeded as whatIsMissing, playableRoundsLeft } from '../photo/rules.mjs'
import { WIPERS, bitsOf, fogUp, handOf, newGlass, onGlass, shareOf, shouldersOf, torsoOf, wipe } from './glass.mjs'

export const PHOTOS = 6
export const [WIPES, ASKS, SHOWS, ROW] = Array(4).keys() // Only fog, two names under it, the photo with its name, and all of them.

// ---------------------------------------------------------------- one photo

const [ASK_FIRST_MS, ASK_LATEST_MS, ASK_SHARE] = [1_800, 3_600, 0.3] // The names come when so much is clear, or then.
const END_MS = 9_600
const LATE_MS = 600 // So long it waits for a picture from before the end.
const GRACE_MS = 1_400 // And so long for somebody who's holding it already.
const SHOW_MS = 3_000
export const PART_MS = END_MS + GRACE_MS + SHOW_MS
export const ROW_MS = 6_000
export const MOST_MS = 145_000 // All photos of a round together, however often everybody goes away. As the base has it for one.
export const HOLD_MS = 1_000
const FOG_MS = 320
const ALONE_MS = 1_500

// How much of the glass has been wiped, and how many stars that leaves. Somebody who saw nothing can't have known it.
const SEEN = 0.2
const STARS = [[0.45, 5], [0.6, 4], [0.75, 3], [Infinity, 2]]
export const starsFor = share => (share < SEEN ? 1 : STARS.find(([most]) => share <= most)[1])

const newTally = () => ({ score: 0, each: [0, 0], shown: 0, known: 0, quick: 0 })
const newPerson = () => ({
  seenAt: -Infinity, joints: null, same: 0, torsos: [], torso: 0,
  from: [], // Where each of WIPERS was when it last wiped.
  hasAll: false, hands: [], trail: [], grain: 1, ways: [], arm: null, held: null, bodies: [], home: [0, 0], free: [0, 0, 0], space: [null, null], aim: 0,
  // `ways`: how far over each hand was in every picture so far. `arm`: the hand they answer with, or null for a lean,
  // and `held`: since when.
  over: [-Infinity, -Infinity], // When they were last over to the left and to the right.
})

// `right` is where the right name hangs, 0 or 1. The names themselves stay in the room.
export function beginPhoto({ people, random, part = 0, right = 0, tally = newTally(), from = part * PART_MS }) {
  return {
    people, part, right, from, tally: { ...tally, each: [...tally.each] },
    phase: WIPES, since: from, at: from, glass: newGlass(), fogAt: 0,
    doodle: Math.floor(random() * 4),
    each: Array.from({ length: people }, newPerson), hereAt: Array(people).fill(from - ALONE_MS / 2),
    meter: 0, lookedAt: -Infinity, // Below 0 it fills on the left, above on the right.
    answer: -1, stars: 0, isOver: false,
  }
}

// ---------------------------------------------------------------- what a new picture says

const GAP_MS = 600 // After so long it may be somebody else, and nobody knows what they did.
const SAME_MS = 300 // One picture may come twice, with another guess of its time. So long apart it's somebody very still.
const TREND_MS = 450
const median = list => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]

function look(round, one, i, place) {
  if (!place.here || !place.points || place.seenAt <= one.seenAt + 5) return null
  const joints = String(place.joints)
  if (joints === one.joints && place.seenAt - one.same < SAME_MS) return null
  if (place.seenAt - one.seenAt > GAP_MS) Object.assign(one, { ...newPerson(), hasAll: one.hasAll })
  const ms = Math.min(300, place.seenAt - one.seenAt)
  Object.assign(one, { seenAt: place.seenAt, joints, same: place.seenAt })
  const shoulders = shouldersOf(place.points)
  const now = torsoOf(place.points)
  if (now === null) return null
  one.torsos = [...one.torsos, now].slice(-5)
  one.torso = one.torso === 0 ? now : one.torso + (median(one.torsos) - one.torso) * 0.35
  const { torso } = one
  // How much of them 1 % of the picture is: joints come in whole ones, so somebody small in it seems to tremble more.
  const [nose, shoulder] = [NOSE, LEFT_SHOULDER].map(joint => place.points[joint] && [place.points[joint][1], place.joints[joint][1]])
  if (nose && shoulder && nose[1] !== shoulder[1]) one.grain = clamp((shoulder[0] - nose[0]) / (shoulder[1] - nose[1]) * 125 / torso / FIRM.grain, 1, FIRM.most)
  // Around their own shoulders and as if everybody were equally large.
  const own = at => at && [(at[0] - shoulders[0]) * 125 / torso, (at[1] - shoulders[1]) * 125 / torso]
  const hands = [0, 1].map(side => own(handOf(place.points, side, torso)))
  const elbows = [3, 4].map(joint => own(place.points[joint]))
  one.hands = [...one.hands.filter(([at]) => at > place.seenAt - OTHER[0]), [place.seenAt, ...hands]]
  one.trail = [...one.trail.filter(([at]) => at > place.seenAt - FIRM.ms), one.hands.at(-1)]
  one.ways.push([place.seenAt, ...[1, 2].map(n => calmed(one.hands.slice(-3).map(at => at[n]).filter(Boolean))[0])])
  one.bodies = [...one.bodies.filter(([at]) => at > place.seenAt - TREND_MS), [place.seenAt, overOf(place)[0]]]
  return { ms, points: place.points, shoulders, torso, hands, elbows }
}

function wipeWith(round, one, i, seen) {
  WIPERS.forEach(({ of, wide, least }, n) => {
    const at = of(seen.points, seen.torso)
    if (!at) { one.from[n] = null; return }
    const to = onGlass(at, { ...seen, centre: CENTRES[round.people][i], people: one.hasAll ? 1 : round.people, i: one.hasAll ? 0 : i })
    const from = one.from[n]
    if (from && Math.hypot(to[0] - from[0], to[1] - from[1]) < least) return
    if (from) wipe(round.glass, from, to, wide, round.at)
    one.from[n] = to
  })
}

// ---------------------------------------------------------------- which one they mean

const OUT = [102, 86] // An arm that points: the hand so far to the side of the middle of the shoulders, and to stay an answer,
const ACROSS = [42, 26] // or so far on the other side of it,
const LEVEL = [-110, 140] // about as high as they are. The names hang low, so many point down.
const STILL = [48, 75] // And still, and to stay an answer. A hand that wipes isn't.
const OTHER = [900, 45] // Nor is it an answer while the other one still wipes, however slowly.
const TREMBLES = 14 // Most hands do, so much. STILL and OTHER are for those, and 1.2 times larger for every bit more.
const RESTS = 85 // As low as this it rests, and may tremble as it likes.
const HANGS = [0.85, 0.65] // Less far out than this for how low it is, and it only hangs.
const MOVED = 60
const BUSY = 110 // So far in TREND_MS: that arm wipes. Or as slowly as in OTHER.
// Whoever points has to be really still at the end: in so many ms no further than that from the middle of it, on average, or
// it's a hand that rubs beside a sign. By up to `most` times more for somebody small in the picture, where 1 % of it is more
// than `grain` of theirs.
const FIRM = { ms: 1_500, by: 15.5, least: 4, lapse: 500, grain: 7, most: 1.3 }
// And a slow hand turns around at the side for as long as one that points stays there. So one that's no further out than it
// was so many ms before fills more slowly the slower it was: at full speed from so far in a second.
const FURTHER = { by: 45, before: 700, for: 700 }
const SLOW = { ms: 2_500, each: 240, pace: 130, least: 0.45 }
const ALMOST = 0.95 // So full it waits for that.
const TURN = [[27, 23], [62, 60]] // A lean and a step together, and a lean, more than before. Whoever is wiping has to mean it more.
const SWAY = [300, 42] // And held: who sways more than this in so many ms doesn't mean anything yet.
const BACK = 1_200 // Nor does somebody who was over on the other side so shortly ago: they sway.
const HOME = 45 // So far beside the middle somebody may stand or sit crookedly.
const LINE = 6 // Two of them share the picture: nobody answers from where the other half begins, in % of it.

const calmed = list => [0, 1].map(k => list.reduce((sum, at) => sum + at[k], 0) / list.length)

// How far a hand went lately. A few pictures in a row together, where there are enough: trembling isn't moving.
const travel = (hands, n, since = TREND_MS) => {
  const all = hands.filter(([at]) => at > hands.at(-1)[0] - since).map(one => one[1 + n]).filter(Boolean)
  const few = Math.max(1, Math.floor(all.length / 4))
  const seen = all.slice(few - 1).map((_, k) => calmed(all.slice(k, k + few)))
  const size = k => Math.max(...seen.map(at => at[k])) - Math.min(...seen.map(at => at[k]))
  return seen.length === 0 ? 0 : Math.hypot(size(0), size(1))
}

// Whoever has done something ever since this photo came doesn't answer with it: an arm on an armrest, or a crooked back.
// Whoever began before the names hung there does: they knew it already. So each arm and the body is `free` once it hasn't.
const fresh = (one, n, way) => {
  if (way === 0) one.free[n] += 1
  return one.free[n] >= 2 ? way : 0
}

// The space a hand has been in since this photo came. One in a sling or on an armrest has hardly been anywhere.
function hasMoved(one, n, hand) {
  const was = one.space[n] ??= [...hand, ...hand]
  one.space[n] = [Math.min(was[0], hand[0]), Math.min(was[1], hand[1]), Math.max(was[2], hand[0]), Math.max(was[3], hand[1])]
  const [left, top, right, low] = one.space[n]
  return Math.max(hand[0] - left, right - hand[0], hand[1] - top, low - hand[1]) >= MOVED
}

// How much a hand trembles: how far each picture is from where the two before it were going.
function trembleOf(hands, n) {
  const seen = hands.map(at => at[1 + n]).filter(Boolean)
  const off = seen.slice(2).map((at, k) => Math.hypot(at[0] - 2 * seen[k + 1][0] + seen[k][0], at[1] - 2 * seen[k + 1][1] + seen[k][1]))
  return off.reduce((sum, by) => sum + by, 0) / Math.max(1, off.length)
}

const moreFor = (one, n) => (trembleOf(one.hands, n) - TREMBLES) * 1.2

// Whether that arm still wipes, however slowly.
function isBusy(one, n) {
  const seen = one.hands.map(at => at[1 + n]).filter(Boolean)
  return seen.length > 0 && calmed(seen)[1] < RESTS && travel(one.hands, n, OTHER[0]) > OTHER[1] + moreFor(one, n)
}

// Both hands the same way out: whoever claps or folds them, and doesn't point.
const isLikeOther = (hand, other, own) => Boolean(other) && other[1] < RESTS && Math.abs(hand[0] * own + other[0] * own) < 45

function pointsTo(round, one, i, seen, body) {
  const { elbows } = seen
  const isAlone = round.people === 1 || one.hasAll
  const hands = seen.hands.map((hand, side) => hand && calmed(one.hands.slice(-3).map(at => at[1 + side]).filter(Boolean)))
  // An arm that only hangs is beside whoever leans the other way.
  const isOut = hands.map((hand, side) => {
    const out = hand ? hand[0] * (side * 2 - 1) : 0
    const stays = one.aim === side * 2 - 1 ? 1 : 0
    return out >= OUT[stays] && out - 46 >= hand[1] * HANGS[stays]
  })
  const ways = hands.map((hand, side) => {
    if (!hand) return 0
    const own = side * 2 - 1
    const moved = hasMoved(one, side, hand)
    const isLevel = hand[1] >= LEVEL[0] && hand[1] <= LEVEL[1]
    // Over their own chest, for somebody with one arm. Next to somebody only outwards, and an arm in a sling goes along with
    // whoever leans.
    const isAcross = isLevel && (isAlone || side !== i) && body === 0 && hand[0] * own <= -ACROSS[one.aim === -own ? 1 : 0] && elbows[side] && elbows[side][0] * own <= 30
    const way = fresh(one, side, isLevel && isOut[side] ? own : isAcross ? -own : 0)
    return moved && travel(one.hands, side) <= STILL[way !== 0 && one.aim === way ? 1 : 0] + moreFor(one, side) && !isBusy(one, 1 - side) && !(isOut[side] && isLikeOther(hand, hands[1 - side], own)) ? way : 0
  })
  if (!isAlone) {
    const out = i * 2 - 1
    one.arm = ways[i] === out ? i : 1 - i
    return ways[one.arm] === out && !isOut[1 - i] ? out : 0
  }
  one.arm = ways[0] !== 0 ? 0 : 1
  return isOut[0] && isOut[1] ? 0 : ways[0] + ways[1] === 0 ? 0 : ways[0] || ways[1]
}

// How far over they are, with a step or a lean or a little of both, in % of a trunk. And the lean alone, which is small but
// steady for somebody on a sofa, whose hips nobody sees.
const overOf = ({ side, lean }) => [side + lean / 2, lean]

function leansTo(one, place) {
  const isWiping = [0, 1].some(n => travel(one.hands, n) > BUSY || isBusy(one, n))
  const [over, lean] = overOf(place).map((by, k) => (by - one.home[k]) / TURN[isWiping ? 1 : 0][k])
  const most = Math.abs(over) >= Math.abs(lean) ? over : lean
  const way = fresh(one, 2, Math.abs(most) >= 1 ? Math.sign(most) : 0)
  if (way !== 0) one.over[way > 0 ? 1 : 0] = one.seenAt
  if (way !== 0 && one.seenAt - one.over[way > 0 ? 0 : 1] < BACK) return 0
  const recent = one.bodies.filter(([at]) => at > one.seenAt - SWAY[0]).map(([, by]) => by)
  return Math.max(...recent) - Math.min(...recent) > SWAY[1] ? 0 : way
}

const nearLine = (round, place) => {
  const [a, b] = [place.joints[1], place.joints[2]]
  return round.people === 2 && a && b && Math.abs((a[0] + b[0]) / 2 - 50) < LINE
}

function aimOf(round, one, i, place, seen) {
  const isNear = !one.hasAll && nearLine(round, place)
  const body = leansTo(one, place)
  const way = pointsTo(round, one, i, seen, body)
  const aim = isNear || (way !== 0 && body !== 0 && way !== body) ? 0 : way || body
  if (way === 0 || body !== 0) one.arm = null
  else if (one.held?.arm === one.arm && one.held.way === way && one.seenAt - one.held.at <= FIRM.lapse) one.held.at = one.seenAt
  else one.held = { arm: one.arm, way, from: one.seenAt, at: one.seenAt }
  // Where they stand anyway is no answer, as long as it isn't far from the middle. Once the names hang there it's learnt
  // slowly, or a small lean would be where they stand before it's an answer.
  if (round.phase === WIPES || aim === 0) {
    const slow = round.phase !== WIPES ? 10_000 : one.seenAt - round.from < 1_000 ? 500 : 2_000
    const share = 1 - Math.exp(-seen.ms / slow)
    one.home = overOf(place).map((by, k) => Math.max(-HOME, Math.min(HOME, one.home[k] + (by - one.home[k]) * share)))
  }
  return round.phase === ASKS && seen.at >= round.since ? aim : 0
}

// Whether the hand they point with has been further out lately than it ever was while it wiped.
function isFurther({ arm, aim, ways, held, seenAt }) {
  const outs = ways.filter(at => !Number.isNaN(at[1 + arm])).map(at => [at[0], at[1 + arm] * aim])
  const before = outs.filter(([at]) => at < held.from - FURTHER.before).map(([, x]) => x)
  const now = outs.filter(([at]) => at > seenAt - FURTHER.for).map(([, x]) => x)
  return before.length > 0 && now.reduce((sum, x) => sum + x, 0) / now.length > Math.max(...before) + FURTHER.by
}

// Whether it has stayed in one place, however far out: how far it was from the middle of all that, on average. A hand that
// rubs a small spot beside a sign is never far from there, and still goes to and fro. One that trembles does so around it.
function isStill(one) {
  const seen = one.trail.map(at => at[1 + one.arm]).filter(Boolean)
  const [x, y] = calmed(seen)
  return seen.length >= FIRM.least && Math.sqrt(seen.reduce((sum, at) => sum + (at[0] - x) ** 2 + (at[1] - y) ** 2, 0) / seen.length) <= FIRM.by * one.grain
}

// And how fast it was before it was there, on the way over and back, as a share. A look now and then, or trembling would count.
function paceOf({ arm, ways, held }) {
  const end = held.from
  const seen = []
  for (const [at, ...x] of ways) {
    if (at < end - SLOW.ms || at > end || Number.isNaN(x[arm]) || at - (seen.at(-1)?.[0] ?? -Infinity) < SLOW.each) continue
    seen.push([at, x[arm]])
  }
  const all = seen.slice(1).reduce((sum, [, x], k) => sum + Math.abs(x - seen[k][1]), 0)
  return seen.length < 2 ? SLOW.least : Math.max(SLOW.least, Math.min(1, all / (seen.at(-1)[0] - seen[0][0]) * 1_000 / SLOW.pace))
}

// It fills while they hold it and runs out while they don't, so a picture or two that are wrong decide nothing. Two of them:
// the same way together, twice as slowly by one alone, and not at all against each other.
function fill(round, places) {
  const here = round.each.filter((one, i) => places[i].here)
  const newest = Math.max(-Infinity, ...here.map(({ seenAt }) => seenAt))
  if (newest <= Math.max(round.lookedAt, round.since)) return
  const ms = Math.min(300, newest - Math.max(round.lookedAt, round.since))
  round.lookedAt = newest
  const ways = here.map(({ aim }) => aim).filter(aim => aim !== 0)
  const isOne = ways.length > 0 && ways.every(way => way === ways[0])
  const toZero = by => { round.meter = Math.sign(round.meter) * Math.max(0, Math.abs(round.meter) - by) || 0 }
  if (!isOne) return toZero(ms)
  if (round.meter * ways[0] < 0) return toZero(ms * 2)
  const pointing = here.filter(one => one.aim !== 0 && one.arm !== null)
  round.meter += ways[0] * ms * (ways.length === here.length ? 1 : 0.5) * Math.min(1, ...pointing.filter(one => !isFurther(one)).map(paceOf))
  if (!pointing.every(isStill)) round.meter = ways[0] * Math.min(Math.abs(round.meter), HOLD_MS * ALMOST)
}

// ---------------------------------------------------------------- step by step

const to = (round, phase, at) => { round.phase = phase; round.since = at }

function show(round, at, answer) {
  const { tally, right } = round
  to(round, SHOWS, at)
  round.answer = answer
  tally.shown += 1
  if (answer !== right) return
  round.stars = starsFor(shareOf(round.glass))
  tally.known += 1
  tally.score += round.stars
  if (round.stars === 5) tally.quick += 1
  round.each.forEach((one, i) => { if (one.aim === answer * 2 - 1) tally.each[i] += 1 })
}

export function playPhoto(round, places, { at, random }) {
  round.at = at
  const ms = at - round.from
  if (round.phase === SHOWS) { round.isOver = at - round.since >= SHOW_MS; return }
  // Whoever is left alone has the whole window, or half of it would stay foggy for good.
  places.forEach(({ here }, i) => { if (here) round.hereAt[i] = at })
  round.each.forEach((one, i) => {
    const hasAll = round.people === 2 && at - round.hereAt[1 - i] >= ALONE_MS
    if (hasAll !== one.hasAll) Object.assign(one, { hasAll, from: [] })
  })
  round.each.forEach((one, i) => {
    const seen = look(round, one, i, places[i])
    if (seen === null) { if (!places[i].here) one.aim = 0; return }
    seen.at = places[i].seenAt
    wipeWith(round, one, i, seen)
    one.aim = aimOf(round, one, i, places[i], seen)
  })
  if (at >= round.fogAt) {
    round.fogAt = at + FOG_MS
    fogUp(round.glass, at, random)
  }
  if (round.phase === WIPES) {
    if (ms >= ASK_LATEST_MS || (ms >= ASK_FIRST_MS && shareOf(round.glass) >= ASK_SHARE)) to(round, ASKS, at)
    return
  }
  fill(round, places)
  if (Math.abs(round.meter) >= HOLD_MS) return show(round, at, round.meter > 0 ? 1 : 0)
  const isHeard = places.every((place, i) => !place.here || round.each[i].seenAt >= round.from + END_MS)
  if (ms >= END_MS + GRACE_MS || (ms >= END_MS && round.meter === 0 && (isHeard || ms >= END_MS + LATE_MS))) show(round, at, -1)
}

// [phase, which photo, seconds of the round when that began, in 10 ms, stars it's worth now, all stars so far, how full it is
//   from -100 on the left to 100, the answer (-1 none, 0 left, 1 right), the right one (-1 while nobody may know), how many
//   were known, which drawing a finger makes, [for each place: how long their trunk is, and to which side they lean now, 1 when they have both halves],
//   the glass]
export function showPhoto(round) {
  const { phase, part, since, tally, glass, answer, right, each } = round
  const isShown = phase === SHOWS
  return [
    phase, part ?? 0, Math.round(since / 10), isShown ? round.stars : phase === ROW ? 0 : starsFor(phase === WIPES ? Math.max(SEEN, shareOf(glass)) : shareOf(glass)), tally.score,
    Math.round(round.meter / HOLD_MS * 100), answer, isShown ? right : -1, tally.known, round.doodle,
    each.map(({ torso, aim, hasAll }) => [Math.round(torso), aim, hasAll ? 1 : 0]), phase === ROW ? [] : bitsOf(glass),
  ]
}

const game = bodyGame({
  sit: true,
  seconds: Math.ceil((PHOTOS * PART_MS + ROW_MS) / 1000),
  unit: ['star', 'stars'],
  begin: ({ people, random }) => beginPhoto({ people, random }),
  play: playPhoto,
  isDone: round => round.isOver,
  show: showPhoto,
  result: round => round.tally,
  line(results) {
    const { score, known, shown, quick } = results.at(-1)
    const before = results.slice(0, -1).map(one => one.score)
    if (known === 0) return shown > 0 ? 'Those were tricky ones!' : 'Come and wipe!'
    if (known === shown && shown > 1) return 'You knew every one!'
    if (before.length > 0 && score > Math.max(...before)) return 'Your best one yet!'
    if (quick >= 2) return `${quick} through thick fog!`
    return `${known} of ${shown} known!`
  },
  tv: ofPhotos,
})

// ---------------------------------------------------------------- the photos, in the room

export const checkPhotos = hasEnough
export const photosNeeded = whatIsMissing

// Only while it's played, and only what's in the list now. The two names come when the signs for them do.
function ofPhotos({ step, foggy }) {
  if (step !== 'play') return { photos: [] }
  const { photo, asks, serial, part, total, row } = foggy
  return {
    ...(photo ? { photoId: photo.id, photoStep: 4, kind: photo.kind, ...(asks ? { choices: photo.choices } : {}) } : {}),
    serial, part, total,
    photos: row.map(({ serial: n, name, known }) => ({ serial: n, name, known })),
  }
}

const start0 = { total: 0, part: 0, serial: 0, photo: null, asks: false, gone: false, going: false, spent: 0, tally: newTally(), sizes: null, usedIds: [], lowKindUsed: [], row: [] }

// The next photo, or null. Photo Reveal's own choice of the answer and of the one wrong name for two.
function deal(foggy, random) {
  const drawn = drawNextPhoto(foggy.pool, foggy.usedIds, foggy.lowKindUsed, foggy.eveningUsed, random)
  if (!drawn) return null
  const { id, kind, name, label } = drawn.photo
  const next = {
    ...foggy, serial: foggy.serial + 1, asks: false, gone: false,
    photo: { id, kind, name, label, choices: drawn.littleChoices },
    usedIds: [...foggy.usedIds, id], lowKindUsed: drawn.nextLowKindUsed,
    eveningUsed: [...foggy.eveningUsed.filter(other => other !== id), id],
  }
  return { ...next, total: Math.min(PHOTOS, next.part + 1 + playableRoundsLeft(next.pool, next.usedIds, next.lowKindUsed)) }
}
// The game writes every name one way, so each photo's own label is kept beside it: whoever only changes a capital there has
// renamed it too.
function poolOf(list) {
  const own = new Map()
  for (const { id, name } of (Array.isArray(list) ? list : []).flatMap(one => normalizePhotos([one]))) if (!own.has(id)) own.set(id, name)
  return normalizePhotos(list).map(photo => ({ ...photo, label: own.get(photo.id) }))
}

const usedNow = ({ photo }) => (photo && photo.id.length <= 40 ? { used: [photo.id] } : {})

// Kindly, when the photos are gone.
const toEnd = state => ({ ...state, step: 'over', dueAt: null, camera: null, on: false, foggy: { ...state.foggy, photo: null, row: [], isShort: true } })

// Whatever brought them there: a round begins with its first photo.
function goOn(before, result, random) {
  if (!result.state || result.state.step !== 'play' || before.step === 'play') return result
  const { pool, eveningUsed, serial } = before.foggy
  const foggy = deal({ ...start0, pool, eveningUsed, serial }, random)
  return foggy ? { ...result, state: { ...result.state, foggy }, ...usedNow(foggy) } : { ...result, state: toEnd(result.state) }
}

export function start(args) {
  const { state } = game.start(args)
  // No two games count their photos from the same number: a TV that was away while a new one began would take the new
  // photo for the one it still has.
  const foggy = { ...start0, serial: Math.floor(args.now), pool: poolOf(args.photos), eveningUsed: (args.used ?? []).filter(id => typeof id === 'string') }
  const next = { ...state, foggy }
  return { state: hasEnough(args.photos).ok ? next : toEnd(next) }
}

export function advance(state, args) {
  const { outcome, seats, house, random } = args
  if (state.step !== 'play') return goOn(state, game.advance(state, args), random)
  const { foggy } = state
  const { judged = false, going = false, sizes = null, part = null, spent = foggy.spent } = outcome
  const tally = outcome.result ?? foggy.tally
  // A photo that nobody was shown the name of is played again, with another one.
  const isRow = part === null
  const row = judged && foggy.photo ? [...foggy.row, { serial: foggy.serial, id: foggy.photo.id, kind: foggy.photo.kind, name: foggy.photo.name, label: foggy.photo.label, known: tally.known > foggy.tally.known }] : foggy.row
  const next = { ...foggy, photo: null, gone: false, row, tally, sizes, spent, going: foggy.going || going, part: foggy.part + (judged ? 1 : 0) }
  // A line that's down just now is no reason to stop: the next photo waits for them as this one would have.
  const goesOn = ['done', 'time'].includes(outcome.why) && !state.closed && [...seats, house].some(one => one?.id === state.camera)
  if (goesOn && !isRow) {
    const dealt = next.part < PHOTOS && spent * STEP_MS + PART_MS <= MOST_MS ? deal(next, random) : null
    if (dealt) return { state: { ...state, foggy: dealt }, window: true, ...usedNow(dealt) }
    if (row.length > 0) return { state: { ...state, foggy: { ...next, serial: next.serial + 1 } }, window: true }
  }
  const ended = game.advance({ ...state, foggy: { ...next, row: [] } }, args)
  return hasEnough(next.pool).ok ? ended : { ...ended, state: toEnd(ended.state) }
}

export const act = (state, args) => goOn(state, game.act(state, args), args.random)
export const seat = (state, args) => goOn(state, game.seat(state, args), args.random)

export function skip(state, args) {
  // Of the row at the end only the looking is skipped, and not what they have.
  if (state.step === 'play' && state.foggy.photo === null && !state.foggy.gone) {
    return game.advance({ ...state, foggy: { ...state.foggy, row: [] } }, { ...args, outcome: { why: 'done', quiet: false, result: state.foggy.tally } })
  }
  const result = goOn(state, game.skip(state, args), args.random)
  return result.state?.step === 'rest' ? { ...result, state: { ...result.state, foggy: { ...result.state.foggy, photo: null, row: [] } } } : result
}

// The list has changed. What's gone from it is gone from the view with this, and the live round hears it in `step`.
export function photos(state, { photos: list }) {
  if (state.step === 'over') return { state }
  const pool = poolOf(list)
  const { photo, row } = state.foggy
  // Still there, with the very label it had, and every name that's shown is still written so on some photo of its kind.
  const isWritten = (kind, name) => pool.some(one => one.kind === kind && one.label === name)
  const isSame = was => pool.some(({ id, kind, label }) => id === was.id && kind === was.kind && label === was.label) && isWritten(was.kind, was.name)
  const isGone = photo !== null && (!isSame(photo) || !photo.choices.every(name => isWritten(photo.kind, name)))
  const next = {
    ...state,
    foggy: { ...state.foggy, pool, row: row.filter(isSame), ...(isGone ? { photo: null, gone: true } : {}) },
  }
  return { state: state.step === 'play' || hasEnough(list).ok ? next : toEnd(next) }
}

// It's time to choose: the round says so, and only then the two names go to the TV.
export const tell = state => (state.kind === 'play' && state.round.phase === ASKS ? 1 : null)
export const told = state => ({ state: state.step === 'play' && state.foggy.photo ? { ...state, foggy: { ...state.foggy, asks: true } } : state })

export function finished(state, args) {
  const end = game.finished(state, args)
  if (!end || !state.foggy.isShort || state.results.length > 0) return end
  return { ...end, moment: { title: 'See you next time!', text: 'Not enough photos to play yet', ids: [] } }
}

// ---------------------------------------------------------------- the live round of one photo

export function world(state, args) {
  const made = game.world(state, args)
  if (made?.kind !== 'play') return made
  const { photo, part, tally, sizes, going, total, spent } = state.foggy
  const right = photo ? photo.choices.indexOf(photo.name) : 0
  made.round = beginPhoto({ people: made.round.people, random: args.random, part, right, tally })
  made.total = total
  if (!photo) Object.assign(made.round, { phase: ROW, part: null })
  // The base's own clock goes on too, so all of them together have the time one round has.
  if (photo) Object.assign(made, { step: spent, wentAt: going ? spent * STEP_MS : null })
  if (going) {
    // No second 3, 2, 1. The clock goes on where this one's time begins, for the bar at the top.
    Object.assign(made, { clock: Math.round(part * PART_MS / STEP_MS), begun: true })
    made.crowd.people.forEach((person, i) => { person.size = sizes?.[i] ?? null })
  }
  return made
}

export function step(state, inputs, random, room = null) {
  if (state.kind !== 'play') return game.step(state, inputs, random, room)
  if (room?.foggy?.gone && !room.closed) { state.step += 1; state.end = 'done'; return state }
  if (state.round.phase !== ROW) return game.step(state, inputs, random, room)
  // While all of them hang there, nobody has to stand anywhere.
  state.step += 1
  if (room?.closed) { state.end = 'closed'; return state }
  follow(state.crowd, inputs[state.who], state.step * STEP_MS, false)
  state.clock += 1
  if (state.step * STEP_MS >= ROW_MS) state.end = 'done'
  return state
}

export function over(state) {
  const outcome = game.over(state)
  if (outcome === null || state.kind !== 'play') return outcome
  const { round, crowd, clock } = state
  return { ...outcome, part: round.part, judged: round.phase === SHOWS, going: clock > 0, spent: state.step, sizes: crowd.people.map(({ size }) => size && [...size]) }
}

export function frame(state) {
  const numbers = game.frame(state)
  if (state.kind === 'play') numbers[1][2] = Math.round((state.total * PART_MS + ROW_MS) / STEP_MS)
  return numbers
}

export const { body, actions, deadline, tv, phone, scene } = game
