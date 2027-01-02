import { NOSE, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, STOPS, MOST_SECONDS, bodyGame } from '../../body/body.mjs'
import { levelNow, withLevels } from '../../levels.mjs'
import { levelOf, seedOf } from './levels.mjs'
import { LEFT_ARM, NONE, RIGHT_ARM, SHAPES, STAR, STRONG_ARMS, TRUNK_OR_LEGS, flipOf, movesOf, othersOf, partsOf } from './look/shapes.js'
import { AFTER, APART, ARM, BEFORE, BENT, DOUBT, DURATIONS, ENOUGH, FOLLOW, GAP, GOLDEN, KINDER, LEAN, LEAST, LEVELS, NEW, ON_TIME, PACES, PREVIEW, REACTION, RETRY, SHOWN, STAR_FROM, TWISTS, UP, WAIT } from './tuning.mjs'

export { SHAPES }
export { demo } from './pilot.mjs'
const lengthOf = pace => DURATIONS.reduce((sum, ms) => sum + Math.round(ms * PACES[pace].walls), 0)
const FRESH = 650
const STANCE_MEMORY = 1900
const GLIDE = 320
const ROLLS = 60 // So many looks, and it's known how the camera is turned.
const LATE_STEP = 4 // How much the delay of the TV's video may change in a step of 33 ms, and the most there may be of it.
const MOST_LATE = 500
const SIT_LEAD = 3500 // So long before the wall a star can still become something else for somebody who sits down.
const TURNS = ['', 'switch', 'late', 'flip', 'move'] // What a shape just did, by its number in a row of showWall.
const TURN_MS = 1150

export const [PENDING, SINK, BONK, THROUGH, PERFECT] = [0, 1, 2, 3, 4]

const angle = (y, x) => Math.atan2(y, x) * 180 / Math.PI
const difference = (a, b) => Math.abs((a - b + 540) % 360 - 180)
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])
const clamp = (n, min, max) => Math.max(min, Math.min(n, max))

function torso(points) {
  const left = points[LEFT_SHOULDER], right = points[LEFT_SHOULDER + 1]
  const leftHip = points[LEFT_HIP], rightHip = points[LEFT_HIP + 1]
  return left && right && leftHip && rightHip ? [mid(left, right), mid(leftHip, rightHip)] : null
}

function leg(points, side) {
  const hip = points[LEFT_HIP + side], knee = points[LEFT_KNEE + side], foot = points[LEFT_FOOT + side]
  if (!hip || !knee || !foot || length(hip, knee) < 1 || length(knee, foot) < 1) return null
  const way = side === 0 ? -1 : 1
  const upper = angle((knee[0] - hip[0]) * way, knee[1] - hip[1])
  const lower = angle((foot[0] - knee[0]) * way, foot[1] - knee[1])
  return { upper, lower, thigh: knee[1] - hip[1], shin: foot[1] - knee[1] }
}

// A short projected thigh relative to the shin is common on high seats. Missing joints give no evidence either way.
function stance(points, axis) {
  const legs = [leg(points, 0), leg(points, 1)]
  if (!axis || legs.includes(null)) return null
  const tall = length(...axis)
  return legs.every(({ thigh, shin, upper, lower }) =>
    thigh >= tall * 0.55 && thigh >= shin * 0.80 && shin >= tall * 0.43 &&
    Math.abs(upper) <= 35 && Math.abs(lower) <= 30 && difference(upper, lower) <= 28)
}

function armGrade(points, side, target, id, tall) {
  const shoulder = points[LEFT_SHOULDER + side], hand = points[LEFT_HAND + side]
  if (!shoulder || !hand || length(shoulder, hand) < 1) return null
  const way = side === 0 ? -1 : 1
  if (id === STRONG_ARMS) {
    const elbow = points[LEFT_ELBOW + side]
    if (!elbow || !tall) return null
    const out = (elbow[0] - shoulder[0]) * way / tall
    const up = (elbow[1] - hand[1]) / tall
    const drift = Math.abs(hand[0] - elbow[0]) / tall
    if (out < BENT.out[1] || up < BENT.up[1] || drift > BENT.drift[1] || hand[1] > shoulder[1] + tall * 0.10) return BONK
    return out >= BENT.out[0] && up >= BENT.up[0] && drift <= BENT.drift[0] ? PERFECT : THROUGH
  }
  const rise = shoulder[1] - hand[1]
  const direction = angle(-rise, (hand[0] - shoulder[0]) * way)
  if (target === -89) {
    const head = points[NOSE]
    const byHead = head && hand[1] <= head[1] + tall * 0.21 && Math.abs(hand[0] - head[0]) <= tall * 0.6
    const reaching = rise >= tall * UP.rise[1] && direction >= UP.from[1] && direction <= UP.to[1]
    if (!byHead && !reaching) return BONK
    return rise >= tall * UP.rise[0] && direction >= UP.from[0] && direction <= UP.to[0] ? PERFECT : THROUGH
  }
  const error = difference(direction, target)
  return error <= ARM[0] ? PERFECT : error <= ARM[1] ? THROUGH : BONK
}

const trunkAngle = ([a, b]) => angle(a[0] - b[0], b[1] - a[1])

export function measure(points, id, correctedLean) {
  const [left, right, lean, spread] = SHAPES[id]
  const axis = torso(points)
  const shoulders = [points[LEFT_SHOULDER], points[LEFT_SHOULDER + 1]]
  const tall = axis ? length(...axis) : shoulders.every(Boolean) ? length(...shoulders) * 1.4 : 0
  const grades = [armGrade(points, 0, left, id, tall), armGrade(points, 1, right, id, tall)]
  if (lean && axis) {
    const error = difference(correctedLean ?? trunkAngle(axis), lean)
    grades.push(error <= LEAN[0] ? PERFECT : error <= LEAN[1] ? THROUGH : BONK)
  } else if (lean) grades.push(null)
  const mask = [LEFT_ARM, RIGHT_ARM, TRUNK_OR_LEGS].reduce((bits, bit, i) => grades[i] >= THROUGH ? bits | bit : bits, 0)
  let grade = grades.includes(null) ? null : Math.min(...grades)
  if (!spread) return { mask, grade }

  // Feet apart can make a star perfect. An upper-body fit still gets through.
  const legs = [leg(points, 0), leg(points, 1)]
  const feetApart = legs.every(part => part && part.upper >= APART.upper && part.lower >= APART.lower &&
    part.upper < 90 && part.lower < 90 && difference(part.upper, part.lower) <= APART.bend)
  if (grade === PERFECT && !feetApart) grade = THROUGH
  return { mask: feetApart ? mask | TRUNK_OR_LEGS : mask, grade }
}

const count = bits => (bits & 1) + (bits >> 1 & 1) + (bits >> 2 & 1)
const pick = (list, random) => list[Math.floor(random() * list.length)]
const standing = (tracker, at) => at - tracker.ready <= STANCE_MEMORY && !tracker.seated

export function startRound(people, { pace = 'standard', level = 1 } = {}) {
  return {
    index: -1, next: 0, lanes: [], each: [0, 0], perfect: 0, bonks: 0, level, pace: PACES[pace] ? pace : 'standard',
    players: Array.from({ length: people }, () => ({
      seen: -Infinity, looks: [], ready: -Infinity, seated: false, shortSince: null, rolls: 0, rollX: 0, rollY: 0, lean: 0,
      level: 0, misses: 0, perfects: 0,
    })),
    emptyAt: null, paused: false, extension: 0, glide: null,
    approach: 0, contact: 0, shape: null, stars: 0, log: Array.from({ length: people }, () => []), late: null, lateGoal: 0, isBlind: false,
  }
}

const newLane = id => ({
  id, exposed: null, seen: -Infinity, mask: 0, best: PENDING, after: false, outcome: PENDING, resolved: null, shown: false, change: null, blind: false, fit: 0, fitAt: null,
  turns: [], how: 0, lead: 0,
})

// Both have the same shapes, so that it's fair and each can look at the other. A star is for people who stand:
// whoever is there has to. Somebody who has left keeps nobody from it.
function canStar(round, at) {
  const here = round.players.filter(({ seen }) => at - seen <= STANCE_MEMORY)
  return here.length > 0 && here.every(tracker => standing(tracker, at))
}

// The shapes of a wall, one after the other: [how it comes, shape], the first one from the beginning.
function shapesOf({ from, kind: twist }, { isSure, withStar, last, random }) {
  const may = ids => ids.filter(id => (id !== STAR || withStar) && id !== last)
  const choose = ids => (isSure && ids.includes(STAR) ? STAR : pick(ids, random))
  if (twist === 'late') return [['', NONE], ['late', choose(may(from))]]
  const first = pick(may(from).filter(id => id !== STAR && (twist !== 'flip' || flipOf(id) !== last)), random)
  if (twist === 'flip') return [['', first], ['flip', flipOf(first)]]
  if (twist === 'move') return [['', first], ['move', pick(may(movesOf(first)), random)]]
  const another = () => ['switch', choose(may(from).filter(id => othersOf(first).includes(id)))]
  if (twist === 'switch') return [['', first], another()]
  if (twist === 'golden') return [['', NONE], ['late', first], another()]
  return [['', choose(may(from))]]
}

// Since the shapes are the same for both, only the time is a player's own: a wall turns a little sooner for somebody who just missed two.
function timeOf(round, i) {
  const isAlone = round.players.length === 1, behind = Math.max(...round.each) - round.each[i]
  const level = isAlone ? round.players[0].level : Math.min(FOLLOW.most, round.players[i].level + Math.floor(behind / FOLLOW.behind))
  return PACES[round.pace].time * (level > 0 ? FOLLOW.more ** level : FOLLOW.less ** -level)
}

// The same level has the same walls every time: what's chosen hangs on its number only. (Somebody who sits gets another shape for a star.)
function openWall(round) {
  const index = round.index + 1, ms = Math.round(DURATIONS[index] * PACES[round.pace].walls), { walls, time } = levelOf(round.level)
  const wall = TWISTS[walls[index]], isNew = wall.lead && walls.indexOf(walls[index]) === index && !LEVELS.slice(0, round.level - 1).some(before => before.walls.includes(walls[index]))
  const withStar = round.shape !== STAR && canStar(round, round.next)
  const shapes = shapesOf(wall, { isSure: index >= STAR_FROM && round.stars === 0, withStar, last: round.shape, random: seedOf(round.level, index) })
  round.arrival = round.next + ms - REACTION
  round.opened = round.next
  round.glide = null
  round.next += ms
  round.index = index
  round.shape = shapes.at(-1)[1]
  if (round.shape === STAR) round.stars += 1
  const [[, first], ...rest] = shapes, most = round.arrival - round.opened - SHOWN[first === NONE ? 1 : 0]
  round.lanes = round.players.map((_, player) => {
    const lead = Math.round(Math.min(Math.max(LEAST, wall.lead * time * (isNew ? NEW : 1) * timeOf(round, player) || 0), most - (rest.length > 1 ? GOLDEN : 0)))
    return { ...newLane(first), turns: rest.map(([how, id], i) => ({ how, id, lead: lead + (i < rest.length - 1 ? GOLDEN : 0) })) }
  })
}

// Another shape on a wall that's already there.
function turn(lane, { how, id, lead }, at) {
  Object.assign(lane, newLane(id), { shown: lane.shown, exposed: lane.exposed, seen: lane.seen, change: at, turns: lane.turns, how: TURNS.indexOf(how), lead })
}

// Somebody sits, so there's no star for anybody: not one that's still to come, and not one that there's time to change.
function noStar(round, at) {
  const id = pick(TWISTS[levelOf(round.level).walls[round.index]].from.filter(id => id !== STAR && !round.lanes.some(lane => lane.id === id)), seedOf(round.level, round.index))
  round.shape = id
  for (const lane of round.lanes) {
    for (const next of lane.turns) if (next.id === STAR) next.id = id
    if (lane.id === STAR) turn(lane, { how: 'switch', id, lead: Math.round(round.arrival - at) }, at)
  }
}

function trackPose(player, points, seenAt, leans) {
  if (!points || seenAt <= player.seen) return
  const gap = seenAt - player.seen
  player.seen = seenAt
  const axis = torso(points)
  if (!axis) return
  const a = points[LEFT_HIP], b = points[LEFT_HIP + 1]
  // Hip heights are quantized. Average the hip line before taking its camera angle.
  // Whoever leans tilts their hips too. So while the wall asks for that, the camera stays as it was known before, or a lean would
  // be less and less of one the longer somebody holds it.
  const dx = b[0] - a[0]
  if (dx > 1 && (!leans || player.rolls < ROLLS)) {
    const part = Math.max(0.02, 1 / (player.rolls += 1)) // Of all there were at first, and then of the last few seconds.
    player.rollX += (dx - player.rollX) * part
    player.rollY += (b[1] - a[1] - player.rollY) * part
  }
  const roll = clamp(angle(player.rollY, player.rollX), -12, 12)
  if (gap >= GAP) player.lean = 0
  player.lean += (trunkAngle(axis) - roll - player.lean) * 0.17

  const tall = length(...axis)
  const knees = [points[LEFT_KNEE], points[LEFT_KNEE + 1]]
  // An offered star can change only on positive evidence of sitting. Wide straight legs and missing feet
  // cannot revoke it. The stricter feet-down test below still controls who gets offered one.
  const short = knees.every((knee, i) => knee && length(points[LEFT_HIP + i], knee) < tall * 0.45)
  if (short) {
    if (gap >= GAP) player.shortSince = null
    player.shortSince ??= seenAt
    if (seenAt - player.shortSince >= 200) {
      player.seated = true
      player.ready = -Infinity
      player.looks.length = 0
    }
  } else player.shortSince = null

  if (stance(points, axis)) {
    player.looks = player.looks.filter(t => seenAt - t <= STANCE_MEMORY)
    player.looks.push(seenAt)
    if (player.looks.length >= 4 && seenAt - player.looks[0] >= 320) {
      player.ready = seenAt
      player.seated = false
    }
  }
}

function restartWall(round, at) {
  const frozen = at - round.at
  // What the wall still has to do comes with its whole time after a pause, even if the wall was far away when we stopped.
  const lead = Math.max(0, ...round.lanes.flatMap(({ outcome, turns }) => (outcome === PENDING ? turns.map(({ lead }) => lead + 250) : [])))
  const wanted = Math.max(frozen, at + Math.max(RETRY, lead) - round.arrival), delay = Math.min(MOST_SECONDS * 1000 - lengthOf(round.pace) - round.extension, wanted)
  // There's no time left to show them this wall once more: whoever had its shape is through.
  if (delay < wanted) round.lanes.forEach((lane, i) => { if (lane.outcome === PENDING && lane.best >= THROUGH) settle(round, lane, i, at, lane.best) })
  round.extension += delay
  // Move the start and arrival together for the frozen interval so the wall cannot skip ahead.
  round.opened += Math.min(frozen, delay)
  round.glide = { at, from: round.approach }
  round.arrival += delay
  round.next += delay
  round.lanes.forEach(lane => {
    if (lane.outcome === PENDING) Object.assign(lane, { exposed: null, seen: -Infinity, mask: 0, best: PENDING, after: false, fit: 0, fitAt: null })
  })
}

// After a miss the wall says what was missing from the best they did, so its mask stays at that. And the log says it for each wall: the
// shape, how it went, the parts that were missing, when they had it, in ms before (-) or after the wall was there, or null, and how long before the wall
// the shape came, or 0 if it was there from the beginning.
function settle(round, lane, i, at, outcome) {
  lane.outcome = outcome
  if (outcome !== SINK) lane.mask = lane.fit
  round.log[i].push([lane.id, outcome, outcome === SINK ? 0 : partsOf(lane.id).reduce((bits, { bit }) => bits | bit, 0) & ~lane.fit, lane.fitAt === null ? null : Math.round(lane.fitAt - round.arrival), lane.lead])
  lane.resolved = at
  if (outcome >= THROUGH) round.each[i] += 1
  if (outcome === PERFECT) round.perfect += 1
  if (outcome === BONK) round.bonks += 1
  follow(round.players[i], outcome, round.players.length === 1)
}

// How the next walls are for this player. A wall that nobody was there for says nothing.
function follow(player, outcome, isAlone) {
  if (outcome === SINK) return
  player.misses = outcome === BONK ? player.misses + 1 : 0
  player.perfects = outcome === PERFECT ? player.perfects + 1 : 0
  const [least, most] = isAlone ? [-FOLLOW.alone, FOLLOW.alone] : [FOLLOW.least, FOLLOW.most]
  if (player.misses >= FOLLOW.misses) player.level = Math.min(Math.max(most, player.level), player.level + 1)
  if (player.perfects < FOLLOW.perfects) return
  player.level = Math.max(least, player.level - 1)
  player.perfects = 0
}

// With a video on the TV, people see the wall later than the rules do, and move that much later: `round.late`, in ms. So whatever
// they do is judged by what they saw then, and the same people get the same verdicts at any delay. The wall itself never waits.
export function late(world, ms, isBlind) {
  if (world.kind === 'play') Object.assign(world.round, { lateGoal: clamp(ms, 0, MOST_LATE), isBlind })
}

export function playWall(round, places, { at }) {
  round.late = round.late === null ? round.lateGoal : round.late + clamp(round.lateGoal - round.late, -LATE_STEP, LATE_STEP)
  const pictures = places.map((place, i) => {
    const { seenAt } = place
    const points = place.here && !STOPS.includes(place.sign) && at - seenAt <= FRESH ? place.points : null
    trackPose(round.players[i], points, seenAt, Boolean(SHAPES[round.lanes[i]?.id]?.[2]))
    return points
  })
  const everybodyOut = !pictures.some(Boolean)
  if (everybodyOut && round.lanes.some(lane => lane.shown && lane.outcome === PENDING)) {
    // The base clock pauses after a short wait. Hold the wall even during that wait, then give fresh preparation time.
    round.emptyAt ??= at
    return
  }
  if ((round.paused || (round.emptyAt !== null && at - round.emptyAt >= GAP)) &&
      round.lanes.some(lane => lane.shown && lane.outcome === PENDING)) restartWall(round, at)
  round.paused = false
  round.emptyAt = null
  if (at >= round.next) {
    round.lanes.forEach((lane, i) => { if (lane.outcome === PENDING) settle(round, lane, i, at, lane.best >= THROUGH ? lane.best : SINK) }) // So that each wall counts once and is in the log.
    if (round.index < DURATIONS.length - 1) openWall(round)
  }
  const { arrival } = round
  round.at = at
  const approach = 100 * clamp((at - round.opened) / (arrival - round.opened), 0, 1)
  if (round.glide && at - round.glide.at >= GLIDE) round.glide = null
  // Near contact the wall may need to back up farther. Ease from its last visible position.
  const glide = round.glide
  const blend = glide ? (at - glide.at) / GLIDE : 1
  round.approach = Math.round(glide ? glide.from + (approach - glide.from) * blend : approach)
  round.contact = Math.round(Math.max(0, at - arrival) / 10)
  const left = arrival - at, over = at - round.late - arrival // For the wall, and for those who see it later.
  const sits = round.shape === STAR && places.some((_, i) => pictures[i] && round.players[i].seated)
  if (sits && (left >= SIT_LEAD || !round.lanes.some(({ id }) => id === STAR))) noStar(round, at)
  for (const lane of round.lanes) while (lane.outcome === PENDING && lane.turns.length > 0 && left <= lane.turns[0].lead) turn(lane, lane.turns.shift(), at)

  places.forEach(({ seenAt }, i) => {
    const lane = round.lanes[i]
    if (lane.outcome !== PENDING) return
    const points = pictures[i], saw = seenAt - round.late, before = lane.seen - round.late
    lane.shown ||= Boolean(points)

    const fresh = points && (lane.id === NONE ? { mask: 0, grade: null } : measure(points, lane.id, round.players[i].lean))
    if (fresh?.grade >= THROUGH) lane.fitAt ??= saw
    else if (fresh && lane.best < THROUGH) lane.fitAt = null
    if (points && seenAt > lane.seen) {
      if (seenAt - lane.seen >= GAP) lane.exposed = saw
      lane.seen = seenAt
      lane.mask = fresh.mask
    } else if (!points) lane.mask = 0

    const counts = fresh && saw >= arrival - BEFORE && saw <= arrival + AFTER && (lane.change === null || saw >= lane.change)
    // An arm that was there has been, also when the camera lost the other one just then. The whole shape needs both.
    if (counts && (count(fresh.mask) > count(lane.fit) || (fresh.grade !== null && fresh.grade > lane.best))) lane.fit = fresh.mask
    if (counts && fresh.grade !== null) {
      // Whoever the camera lost for that very moment, and who's there when it sees them again, was in time.
      const isLate = saw > arrival + ON_TIME && before > arrival - DOUBT
      if (saw > before) lane.best = Math.max(lane.best, isLate ? Math.min(fresh.grade, THROUGH) : fresh.grade)
      lane.after ||= saw >= arrival
    }
    lane.blind ||= round.isBlind && over > -PREVIEW
    if (left > 0) return
    // Nothing gets better than this, so they're through the moment the wall is there.
    if (lane.best === PERFECT) return settle(round, lane, i, at, PERFECT)
    if (over < 0) return
    if (lane.exposed === null) return settle(round, lane, i, at, SINK)
    if (!(points && saw > arrival + AFTER) && over < WAIT) return
    // A miss needs a usable post-contact look and time to have seen the shape, on a picture that moved. A seated player can pass with arms alone.
    const canBonk = lane.exposed <= arrival - PREVIEW && lane.after && points && !lane.blind && !(lane.id === STAR && round.players[i].seated)
    settle(round, lane, i, at, lane.best === THROUGH ? THROUGH : canBonk ? BONK : SINK)
  })
}

// Wall number, approach %, time since contact in centiseconds, both scores, then each cutout and its result. A shape that hasn't come yet is NONE, and
// what it will be stays here. Its last number: what it just did, by its place in TURNS. And then which level it is.
export const showWall = ({ index, approach, contact, each, lanes, at, level }) =>
  [index, approach, contact, ...each, lanes.map(({ id, mask, outcome, resolved, shown, change, how }) =>
    [id, mask, outcome, ...(SHAPES[id] ?? [0, 0, 0, 0]), resolved === null ? 0 : Math.round((at - resolved) / 10), Number(shown),
      change !== null && at - change < TURN_MS ? how : 0]), level]

const game = bodyGame({
  sit: true,
  seconds: MOST_SECONDS,
  isDone: round => round.index === DURATIONS.length - 1 && round.at >= round.next,
  unit: ['shape', 'shapes'],
  begin: ({ people, options }) => startRound(people, { pace: options.pace, level: options.run?.level }),
  lastRound: () => false, // It goes on from level to level until they've had enough.
  pill: state => `Level ${levelNow(state)}`,
  play: playWall,
  show: showWall,
  result: ({ each, perfect, bonks, log, late, pace, players, level }) => ({ score: each[0] + each[1], each, perfect, bonks, walls: log, late: Math.round(late ?? 0), pace, level, isDone: Math.max(...each) >= ENOUGH, times: players.map(({ level }) => level) }),
  line(results) {
    const { score, perfect, each, level, isDone } = results.at(-1), most = Math.max(...each)
    if (isDone) return perfect >= 5 ? `What a run of perfect fits! Level ${level + 1} is open.` : `Level ${level} is done! Level ${level + 1} is open.`
    return most >= ENOUGH - 2 ? `So close! ${ENOUGH - most} more and level ${level} is done.` : score ? 'Nice shapes! The same walls again.' : 'Another wall, another try!'
  },
})

export const { body, actions, deadline, finished, scene, over } = game

// Whoever had too many misses to get there, was there until the end and was seen. The camera may have cost the others the walls they needed.
export const hasLost = (walls = []) => walls.length === DURATIONS.length && walls.filter(([, outcome]) => outcome === BONK).length > DURATIONS.length - ENOUGH
  && walls.slice(-2).some(([, outcome]) => outcome > SINK)

// Which level is on, and who has come how far: ../../levels.mjs.
export { reached } from '../../levels.mjs'
export const { start, act, skip, seat, advance } = withLevels(game, {
  losses: [KINDER.losses], isDone: ({ isDone }) => isDone, isLost: ({ walls }, places) => places.some(place => hasLost(walls[place])),
})

// Whoever needed more time in their last round begins with a little more, and the other way round, and so does somebody who has lost this level a few
// times.
export function world(state, context) {
  const next = game.world(state, context)
  if (next?.kind !== 'play') return next
  const { round } = next
  round.players.forEach((player, i) => {
    const last = state.results.findLast(({ who }) => who?.includes(state.up[i]))
    player.level = (last && round.players.length > 1 ? clamp(last.times[last.who.indexOf(state.up[i])], -FOLLOW.keep, FOLLOW.keep) : 0) + (state.options.run?.kind ? KINDER.level : 0)
  })
  return next
}

// What whoever plays alone did on this level before this evening's last round, for the picture at the end: { best, isBest }, or null the first time.
function ownBest({ results }) {
  const last = results.at(-1)
  const before = results.slice(0, -1).filter(one => one.level === last.level && one.who?.join() === last.who?.join()).map(({ score }) => score)
  return before.length > 0 ? { best: Math.max(last.score, ...before), isBest: last.score > Math.max(...before) } : null
}

// Which level is on, or in a rest the one that was, how many walls open the next one, and the level of whoever comes now.
const withLevel = (view, state) => ({ ...view, level: levelNow(state), levelNext: state.ahead ?? null, enough: ENOUGH })

export function tv(state, context) {
  const view = withLevel(game.tv(state, context), state)
  return view.step === 'rest' && view.result && view.people === 1 ? { ...view, own: ownBest(state) } : view
}

export const phone = (state, context) => withLevel(game.phone(state, context), state)

// The shared clock stops during a real pause. Report that pause even if the last cached photo
// made the gap look shorter on the game clock.
export function step(state, inputs, random, room) {
  if (state.kind === 'play' && state.still) state.round.paused = true
  return game.step(state, inputs, random, room)
}

// The base reserves extra time for interrupted walls. Keep the TV's timer on the actual round schedule.
export function frame(state) {
  const picture = game.frame(state)
  if (state.kind === 'play') picture[1][2] = (lengthOf(state.round.pace) + state.round.extension) * 30 / 1000
  return picture
}
