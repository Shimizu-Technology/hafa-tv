import { NOSE, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, STOPS, MOST_SECONDS, bodyGame } from '../../body/body.mjs'

// Left is the player's left on the TV. Arm angles turn down from straight out, hip angles turn from vertical.
export const SHAPES = [
  [-89, -89, 0, 0], // Arms up
  [0, 0, 0, 0], // Arms wide
  [-89, 0, 0, 0], // One up, one out
  [0, -89, 0, 0],
  [-18, 78, -21, 0], // Lean toward the outstretched arm
  [78, -18, 21, 0],
  [-27, -27, 0, 0], // Strong arms, elbows out and fists up
  [-36, -36, 0, 22], // Star, both feet down
]
const STRONG_ARMS = 6
const STAR = 7
const CHANGE_WALL = 7
const WALLS = [
  [0, 1], [0, 1], [2, 3], [4, 5], [2, 3, 6],
  [4, 5, 6], [2, 3, 7], [2, 3, 4, 5, 6], [2, 3, 6, 7], [4, 5, 6, 7],
]
const TOGETHER = [0, 4, 9]
const DURATIONS = [7600, 7400, 7200, 7000, 6800, 6600, 6400, 7000, 6000, 5800]
const ROUND_MS = DURATIONS.reduce((sum, ms) => sum + ms, 0)
const REACTION = 1850
const BEFORE = 500
const AFTER = 450
const WAIT = 1100
const FRESH = 650
const STANCE_MEMORY = 1900
const GAP = 700
const PREVIEW = 1500
const RETRY = 2200
const GLIDE = 320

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
    if (out < 0.23 || up < 0.20 || drift > 0.57 || hand[1] > shoulder[1] + tall * 0.10) return BONK
    return out >= 0.34 && up >= 0.32 && drift <= 0.32 ? PERFECT : THROUGH
  }
  const rise = shoulder[1] - hand[1]
  const direction = angle(-rise, (hand[0] - shoulder[0]) * way)
  if (target === -89) {
    const head = points[NOSE]
    const byHead = head && hand[1] <= head[1] + tall * 0.21 && Math.abs(hand[0] - head[0]) <= tall * 0.6
    const reaching = rise >= tall * 0.32 && direction >= -132 && direction <= -37
    if (!byHead && !reaching) return BONK
    return rise >= tall * 0.51 && direction >= -113 && direction <= -54 ? PERFECT : THROUGH
  }
  const error = difference(direction, target)
  return error <= 17.2 ? PERFECT : error <= 33 ? THROUGH : BONK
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
    grades.push(error <= 7.8 ? PERFECT : error <= 13 ? THROUGH : BONK)
  } else if (lean) grades.push(null)
  const mask = grades.reduce((bits, grade, i) => grade >= THROUGH ? bits | 1 << i : bits, 0)
  let grade = grades.includes(null) ? null : Math.min(...grades)
  if (!spread) return { mask, grade }

  // Feet apart can make a star perfect. An upper-body fit still gets through.
  const legs = [leg(points, 0), leg(points, 1)]
  const feetApart = legs.every(part => part && part.upper >= 12 && part.lower >= 8 &&
    part.upper < 90 && part.lower < 90 && difference(part.upper, part.lower) <= 32)
  if (grade === PERFECT && !feetApart) grade = THROUGH
  return { mask: feetApart ? mask | 4 : mask, grade }
}

const pick = (list, random) => list[Math.floor(random() * list.length)]
const standing = (tracker, at) => at - tracker.ready <= STANCE_MEMORY && !tracker.seated

export function startRound(people) {
  return {
    index: -1, next: 0, lanes: [], each: [0, 0], perfect: 0, bonks: 0,
    players: Array.from({ length: people }, () => ({
      seen: -Infinity, looks: [], ready: -Infinity, seated: false, shortSince: null, rollX: 0, rollY: 0, lean: 0,
    })),
    emptyAt: null, paused: false, extension: 0, glide: null,
    approach: 0, contact: 0, stars: [0, 0],
  }
}

const newLane = id => ({
  id, exposed: null, seen: -Infinity, mask: 0, best: PENDING, after: false, outcome: PENDING, resolved: null, shown: false, change: null,
})

function openWall(round, random) {
  const index = round.index + 1
  const eligible = round.players.map((tracker, i) => standing(tracker, round.next) && round.lanes[i]?.id !== STAR)
  const choices = eligible.map((stand, i) => {
    const options = WALLS[index].filter(id => (id !== STAR || stand) && id !== round.lanes[i]?.id)
    // Save a guaranteed chance for the last two walls if no star has come up yet.
    return stand && index >= 8 && round.stars[i] === 0 ? [STAR] : options
  })
  const shared = choices[1] && TOGETHER.includes(index) && choices[0].filter(id => choices[1].includes(id))
  const common = shared?.length ? pick(shared, random) : null
  const first = common ?? pick(choices[0], random)
  const other = choices[1]?.filter(id => id !== first)
  const ids = choices.length === 1 ? [first] : [first, common ?? pick(other.length ? other : choices[1], random)]
  round.arrival = round.next + DURATIONS[index] - REACTION
  round.swap = index === CHANGE_WALL ? round.arrival - 3500 : null
  round.opened = round.next
  round.glide = null
  round.next += DURATIONS[index]
  round.index = index
  round.lanes = ids.map((id, i) => {
    if (id === STAR) round.stars[i] += 1
    const lane = newLane(id)
    lane.previous = round.previous?.[i]
    return lane
  })
  round.previous = ids
}

function replace(round, lane, i, at, random) {
  const choices = WALLS[CHANGE_WALL].filter(id => id !== lane.id && id !== lane.previous)
  const id = pick(choices, random)
  Object.assign(lane, newLane(id), { shown: lane.shown, exposed: lane.exposed, seen: lane.seen, change: at })
  round.previous[i] = id
}

function trackPose(player, points, seenAt) {
  if (!points || seenAt <= player.seen) return
  const gap = seenAt - player.seen
  player.seen = seenAt
  const axis = torso(points)
  if (!axis) return
  const a = points[LEFT_HIP], b = points[LEFT_HIP + 1]
  // Hip heights are quantized. Average the hip line before taking its camera angle.
  const dx = b[0] - a[0]
  if (dx > 1) {
    player.rollX += (dx - player.rollX) * 0.05
    player.rollY += (b[1] - a[1] - player.rollY) * 0.05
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
  const delay = Math.min(MOST_SECONDS * 1000 - ROUND_MS - round.extension, Math.max(frozen, at + RETRY - round.arrival))
  round.extension += delay
  // Move the start and arrival together for the frozen interval so the wall cannot skip ahead.
  round.opened += Math.min(frozen, delay)
  round.glide = { at, from: round.approach }
  round.arrival += delay
  round.next += delay
  // A switch still leaves the full preview after a pause, even if the wall was far away when we stopped.
  if (round.swap !== null) {
    round.swap = Math.max(at + 250, round.swap + delay)
    const more = Math.min(MOST_SECONDS * 1000 - ROUND_MS - round.extension, Math.max(0, round.swap + 3500 - round.arrival))
    round.extension += more
    round.arrival += more
    round.next += more
  }
  round.lanes.forEach(lane => {
    if (lane.outcome === PENDING) Object.assign(lane, { exposed: null, seen: -Infinity, mask: 0, best: PENDING, after: false })
  })
}

function settle(round, lane, i, at, outcome) {
  lane.outcome = outcome
  lane.resolved = at
  if (outcome >= THROUGH) round.each[i] += 1
  if (outcome === PERFECT) round.perfect += 1
  if (outcome === BONK) round.bonks += 1
}

export function playWall(round, places, { at, random }) {
  const pictures = places.map((place, i) => {
    const { seenAt } = place
    const points = place.here && !STOPS.includes(place.sign) && at - seenAt <= FRESH ? place.points : null
    trackPose(round.players[i], points, seenAt)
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
  if (at >= round.next && round.index < WALLS.length - 1) openWall(round, random)
  const { arrival } = round
  round.at = at
  const approach = 100 * clamp((at - round.opened) / (arrival - round.opened), 0, 1)
  if (round.glide && at - round.glide.at >= GLIDE) round.glide = null
  // Near contact the wall may need to back up farther. Ease from its last visible position.
  const glide = round.glide
  const blend = glide ? (at - glide.at) / GLIDE : 1
  round.approach = Math.round(glide ? glide.from + (approach - glide.from) * blend : approach)
  round.contact = Math.round(Math.max(0, at - arrival) / 10)
  const switching = round.swap !== null && at >= round.swap
  if (switching) round.swap = null

  places.forEach(({ seenAt }, i) => {
    const lane = round.lanes[i]
    if (lane.outcome !== PENDING) return
    const points = pictures[i]
    lane.shown ||= Boolean(points)
    const left = arrival - at
    const sat = lane.id === STAR && round.players[i].seated
    if (switching || (sat && left >= 3500)) replace(round, lane, i, at, random)

    const fresh = points && measure(points, lane.id, round.players[i].lean)
    if (points && seenAt > lane.seen) {
      if (seenAt - lane.seen >= GAP) lane.exposed = seenAt
      lane.seen = seenAt
      lane.mask = fresh.mask
    } else if (!points) lane.mask = 0

    if (fresh && fresh.grade !== null && seenAt >= arrival - BEFORE && seenAt <= arrival + AFTER &&
        (lane.change === null || seenAt >= lane.change)) {
      lane.best = Math.max(lane.best, fresh.grade)
      lane.after ||= seenAt >= arrival
    }
    if (left > 0) return
    if (lane.exposed === null) return settle(round, lane, i, at, SINK)
    if (lane.best === PERFECT) return settle(round, lane, i, at, PERFECT)
    if (!(points && seenAt > arrival + AFTER) && -left < WAIT) return
    // A miss needs a usable post-contact look and time to have seen the shape. A seated player can pass with arms alone.
    const canBonk = lane.exposed <= arrival - PREVIEW && lane.after && points && !(lane.id === STAR && round.players[i].seated)
    settle(round, lane, i, at, lane.best === THROUGH ? THROUGH : canBonk ? BONK : SINK)
  })
}

// Wall number, approach %, time since contact in centiseconds, both scores, then each cutout and its result.
export const showWall = ({ index, approach, contact, each, lanes, at }) =>
  [index, approach, contact, ...each, lanes.map(({ id, mask, outcome, resolved, shown, change }) =>
    [id, mask, outcome, ...SHAPES[id], resolved === null ? 0 : Math.round((at - resolved) / 10), Number(shown),
      Number(change !== null && at - change < 1150)])]

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step: bodyStep, frame: bodyFrame, scene, over } = bodyGame({
  sit: true,
  seconds: MOST_SECONDS,
  isDone: round => round.index === WALLS.length - 1 && round.at >= round.next,
  unit: ['shape', 'shapes'],
  begin: ({ people }) => startRound(people),
  play: playWall,
  show: showWall,
  result: ({ each, perfect, bonks }) => ({ score: each[0] + each[1], each, perfect, bonks }),
  line(results) {
    const { score, perfect, bonks } = results.at(-1)
    if (perfect >= 4) return 'What a run of perfect fits!'
    if (score >= 6) return 'You made it through the reef!'
    if (bonks > 2) return 'Look at all those coral hats!'
    return score ? 'Nice shapes!' : 'Another wall, another try!'
  },
})

// The shared clock stops during a real pause. Report that pause even if the last cached photo
// made the gap look shorter on the game clock.
export function step(state, inputs, random, room) {
  if (state.kind === 'play' && state.still) state.round.paused = true
  return bodyStep(state, inputs, random, room)
}

// The base reserves extra time for interrupted walls. Keep the TV's timer on the actual round schedule.
export function frame(state) {
  const picture = bodyFrame(state)
  if (state.kind === 'play') picture[1][2] = (ROUND_MS + state.round.extension) * 30 / 1000
  return picture
}
