import { LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, STOPS, bodyGame } from '../../body/body.mjs'

// The left arm on the TV is the player's left. Arm angles turn down from straight out, hip angles turn from vertical.
export const SHAPES = [
  [-72, -72, 0, 0], // Arms up
  [0, 0, 0, 0], // Arms wide
  [-72, 0, 0, 0], // One up, one out
  [0, -72, 0, 0],
  [-18, 78, -21, 0], // Lean toward the outstretched arm
  [78, -18, 21, 0],
  [43, 43, 0, 0], // Low wings
  [-36, -36, 0, 22], // Star, both feet down
]
const STAR = 7
const WALLS = [
  [0, 1], [0, 1], [2, 3], [4, 5], [2, 3, 6],
  [4, 5, 6], [2, 3, 7], [4, 5, 6], [2, 3, 6, 7], [4, 5, 7],
]
const TOGETHER = [0, 4, 9]
const DURATIONS = [7600, 7400, 7200, 7000, 6800, 6600, 6400, 6200, 6000, 5800]
const SECONDS = DURATIONS.reduce((sum, ms) => sum + ms, 0) / 1000
const REACTION = 2300
const BEFORE = 500
const AFTER = 250
const WAIT = 950 // Allows a full picture window plus time for the camera and line.
const FRESH = 650

export const [PENDING, SINK, BONK, THROUGH, PERFECT] = [0, 1, 2, 3, 4]

const degrees = radians => radians * 180 / Math.PI
const angle = (y, x) => degrees(Math.atan2(y, x))
const difference = (a, b) => Math.abs((a - b + 540) % 360 - 180)
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])

function torso(points) {
  const left = points[LEFT_SHOULDER]
  const right = points[LEFT_SHOULDER + 1]
  const leftHip = points[LEFT_HIP]
  const rightHip = points[LEFT_HIP + 1]
  return left && right && leftHip && rightHip ? [mid(left, right), mid(leftHip, rightHip)] : null
}

function leg(points, side) {
  const hip = points[LEFT_HIP + side]
  const knee = points[LEFT_KNEE + side]
  const foot = points[LEFT_FOOT + side]
  if (!hip || !knee || !foot || length(hip, knee) < 1 || length(knee, foot) < 1) return null
  const way = side === 0 ? -1 : 1
  const upper = angle((knee[0] - hip[0]) * way, knee[1] - hip[1])
  const lower = angle((foot[0] - knee[0]) * way, foot[1] - knee[1])
  return { upper, lower, thigh: knee[1] - hip[1], shin: foot[1] - knee[1] }
}

// The base exposes joints, but no seated flag. An extended thigh and shin on both sides distinguish a standing
// silhouette from a chair or cropped feet. Require sustained evidence before offering the only leg pose.
function standing(points) {
  const axis = torso(points)
  if (!axis) return false
  const tall = length(...axis)
  return [0, 1].every(side => {
    const part = leg(points, side)
    return part && part.thigh >= tall * 0.47 && part.shin >= tall * 0.45 &&
      Math.abs(part.upper) <= 31 && difference(part.upper, part.lower) <= 27
  })
}

function measure(points, [left, right, lean, spread]) {
  const errors = [left, right].map((target, i) => {
    const shoulder = points[LEFT_SHOULDER + i]
    const hand = points[LEFT_HAND + i]
    if (!shoulder || !hand || length(shoulder, hand) < 1) return null
    return difference(angle(hand[1] - shoulder[1], (hand[0] - shoulder[0]) * (i === 0 ? -1 : 1)), target)
  })
  const limits = [33, 33]
  if (lean) {
    const axis = torso(points)
    errors.push(axis && difference(angle(axis[0][0] - axis[1][0], axis[1][1] - axis[0][1]), lean))
    limits.push(15)
  } else if (spread) {
    const legs = [leg(points, 0), leg(points, 1)]
    errors.push(legs.includes(null) ? null : Math.max(...legs.map(({ upper, lower }) =>
      Math.max(difference(upper, spread), difference(upper, lower)))))
    limits.push(15)
  }
  const mask = errors.reduce((bits, error, i) => error !== null && error <= limits[i] ? bits | 1 << i : bits, 0)
  const grade = errors.includes(null) ? null
    : errors.every((error, i) => error <= limits[i] * 0.52) ? PERFECT
    : mask === (1 << errors.length) - 1 ? THROUGH : BONK
  return { mask, grade }
}

const pick = (list, random) => list[Math.floor(random() * list.length)]

export function startRound(people) {
  return {
    index: -1, next: 0, lanes: [], each: [0, 0],
    stands: Array.from({ length: people }, () => ({ seen: -Infinity, since: null, count: 0, ready: -Infinity })),
    approach: 0, reaction: 0,
  }
}

function openWall(round, random) {
  const index = round.index + 1
  const choices = round.stands.map(({ ready }, i) => WALLS[index].filter(id =>
    (id !== STAR || ready >= round.next - FRESH) && id !== round.lanes[i]?.id))
  const shared = choices[1] && TOGETHER.includes(index) && choices[0].filter(id => choices[1].includes(id))
  const common = shared?.length ? pick(shared, random) : null
  const first = common ?? pick(choices[0], random)
  const other = choices[1]?.filter(id => id !== first)
  const ids = choices.length === 1 ? [first] : [first, common ?? pick(other.length ? other : choices[1], random)]
  round.arrival = round.next + DURATIONS[index] - REACTION
  round.next += DURATIONS[index]
  round.index = index
  round.lanes = ids.map(id => ({ id, seen: -Infinity, mask: 0, best: PENDING, after: false, outcome: PENDING }))
}

function trackStanding(tracker, points, seenAt) {
  if (seenAt <= tracker.seen) return
  const isStanding = points && standing(points)
  if (seenAt - tracker.seen > FRESH || !isStanding) {
    tracker.since = null
    tracker.count = 0
    tracker.ready = -Infinity
  }
  tracker.seen = seenAt
  if (!isStanding) return
  tracker.since ??= seenAt
  tracker.count += 1
  if (tracker.count >= 3 && seenAt - tracker.since >= 320) tracker.ready = seenAt
}

export function playWall(round, places, { at, random }) {
  if (at >= round.next && round.index < WALLS.length - 1) openWall(round, random)
  const { arrival } = round
  round.approach = Math.round(100 * Math.min(1, 1 - (arrival - at) / (DURATIONS[round.index] - REACTION)))
  round.reaction = Math.round(Math.max(0, at - arrival - WAIT) / 10)
  places.forEach((place, i) => {
    const lane = round.lanes[i]
    const { seenAt } = place
    const points = place.here && !STOPS.includes(place.sign) && at - seenAt <= FRESH ? place.points : null
    trackStanding(round.stands[i], points, seenAt)
    if (lane.outcome !== PENDING) return

    const fresh = points && measure(points, SHAPES[lane.id])
    if (seenAt >= lane.seen) {
      lane.seen = seenAt
      lane.mask = fresh ? fresh.mask : 0
    }
    if (fresh && fresh.grade !== null && seenAt >= arrival - BEFORE && seenAt <= arrival + AFTER) {
      lane.best = Math.max(lane.best, fresh.grade)
      lane.after ||= seenAt >= arrival
    }
    if (at < arrival + WAIT) return

    // A clear picture can earn a pass on either side of the wall. A miss needs a usable look at or after contact.
    lane.outcome = lane.best >= THROUGH ? lane.best : lane.after ? BONK : SINK
    if (lane.outcome >= THROUGH) round.each[i] += 1
  })
}

// Wall number, approach %, reaction time in centiseconds, both scores, then each cutout and its result.
export const showWall = ({ index, approach, reaction, each, lanes }) =>
  [index, approach, reaction, ...each, lanes.map(({ id, mask, outcome }) => [id, mask, outcome, ...SHAPES[id]])]

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: SECONDS,
  unit: ['shape', 'shapes'],
  begin: ({ people }) => startRound(people),
  play: playWall,
  show: showWall,
  result: ({ each }) => ({ score: each.reduce((a, b) => a + b, 0), each }),
  line: results => results.at(-1).score > 0 ? 'Nice shapes!' : 'Another wall, another try!',
})
