// Goalkeeper sends only each turn's targets and outcomes. The shared body game owns the round clock and the camera.
import {
  CENTRES, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER,
  NOSE, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_SHOULDER, bodyGame, clamp,
} from '../../body/body.mjs'

export const [ARC, ROLL, BOUNCE, CURVE, DOUBLE, BALLOON, GOLD] = [1, 2, 3, 4, 5, 6, 7]
export const [SAVE, CATCH, GOAL, OUT] = [1, 2, 3, 4]
export const WINDOW = 240
export const [HAND, HEAD, BODY, FOOT] = [1, 2, 3, 4]
const NEAR_IMPACT = 180
const CLEAR_LOOK = 95 // At 6 Hz the nearest regular look is at most 84 ms from impact.
const BRUSH_MS = 100
const NEXT_LOOK = 210
const HOLD_MS = 130
const ARM_WINDOW = WINDOW + NEXT_LOOK
const CATCH_MS = 130
const WAIT_MS = 1_000 // The body base will no longer take a picture of this age.
const SHOW_MS = 1_450
const ARM = 137
const SHOULDERS = 205
const cameras = new WeakMap()

// The figures and targets share stage coordinates. Leave a buffer at the middle so two outstretched arms stay apart.
export const LANES = { 1: [[175, 785]], 2: [[58, 461], [499, 902]] }
const PATTERN = [
  [ARC, 'high'], [ROLL, 'low'], [BOUNCE, 'wide'], [ARC, 'cup'],
  [CURVE, 'high'], [BOUNCE, 'low'], [DOUBLE, 'high', 'wide'], [BALLOON, 'cup'], [CURVE, 'wide'],
  [ROLL, 'low'], [GOLD, 'high'], [DOUBLE, 'wide', 'low'], [BOUNCE, 'high'],
  [ARC, 'wide'], [ROLL, 'low'], [ARC, 'high'], [GOLD, 'cup'], [ARC, 'wide'],
]
const SOLO = [
  1100, 6200, 11300, 16400, 21100, 25150, 29200, 33250, 37300,
  41350, 44800, 48250, 51700, 55150, 58480, 61810, 65450, 69750,
]
const DOUBLES_OFFSET = 2000

function timetable(people, first) {
  if (people === 1) return SOLO.map((from, i) => [from, 0, i])
  const alternating = Array.from({ length: 30 }, (_, n) => {
    const i = Math.floor(n / 2)
    const second = n % 2
    const from = 1100 + Math.min(i, 4) * 4350 + Math.max(0, i - 4) * 4100
    return [from + second * DOUBLES_OFFSET, second ? 1 - first : first, i]
  })
  return alternating.concat([[65800, first, 16], [69750, 1 - first, 17]])
}

const average = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

export function begin({ people, little, random }) {
  const first = random() < 0.5 ? 0 : 1
  const ways = Array.from({ length: people }, () => random() < 0.5 ? -1 : 1)
  const turns = timetable(people, first).map(([from, who, i], n) => {
    const [kind, aim, other] = PATTERN[i]
    // Faster wind-ups make room for the same capture-time decision window on the busy end of the pitch.
    const windUp = i < 4 ? 1300 : i < 9 || i >= 16 ? 1180 : i < 13 ? 850 : 880
    const kick = from + windUp
    const impact = kick + Math.round((Math.max(1040, 1620 - i * 49) + (little ? 130 : 0)) / 10) * 10
    if (i < 2 || random() < 0.73) ways[who] *= -1
    const outside = who === 0 ? -1 : 1
    const way = people === 2 && kind !== DOUBLE && ways[who] !== outside && random() < 0.55 ? outside : ways[who]
    return {
      n: n + 1, who, from, kick, impact, kind,
      shooter: i < 4 ? 0 : i < 9 ? 1 : 2, penalty: i >= 16,
      aims: other ? [[aim, way], [other, -way]] : [[aim, way]],
      balls: null,
    }
  })
  return {
    at: 0, turns, next: 0, current: Array(people).fill(null), people, little, each: [0, 0],
    saves: 0, catches: 0, goals: 0, outs: 0,
    keepers: Array.from({ length: people }, () => ({ lookAt: -Infinity, points: null, arms: [ARM, ARM], standing: false })),
  }
}

const SIDES = [
  [LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_FOOT],
  [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_FOOT],
]

function rememberPose(keeper, { points, joints }) {
  keeper.points = points
  // A short arm or an occluded elbow shouldn't send the next shot offstage. Learn the lengths conservatively.
  SIDES.forEach(([s, e, h], i) => {
    if (!points[s] || !points[e] || !points[h]) return
    const length = gap(points[s], points[e]) + gap(points[e], points[h])
    keeper.arms[i] += (clamp(length, 105, 181) - keeper.arms[i]) * 0.12
  })
  keeper.standing = Boolean(joints && SIDES.every(([, , , h, k, f]) => (
    points[h] && points[k] && points[f] && points[k][1] - points[h][1] > 53 && points[f][1] - points[k][1] > 46
  )))
  keeper.room = joints
}

const REACH = { high: [0.68, -0.66], low: [0.69, 0.66], wide: [0.91, 0.08], cup: [0, -0.76] }

function target(round, turn, keeper, [aim, way]) {
  const centre = CENTRES[round.people][turn.who]
  const points = keeper.points
  const order = points?.[LEFT_SHOULDER]?.[0] > points?.[RIGHT_SHOULDER]?.[0] ? [1, 0] : [0, 1]
  const shoulders = points?.[LEFT_SHOULDER] && points[RIGHT_SHOULDER]
    ? order.map(i => points[SIDES[i][0]]) : [[centre - 43, SHOULDERS], [centre + 43, SHOULDERS]]
  const middle = average(...shoulders)
  const [min, max] = LANES[round.people][turn.who]
  const leftMargin = round.people === 2 && turn.who === 1 ? 50 : 30
  const rightMargin = round.people === 2 && turn.who === 0 ? 50 : 30
  const cup = aim === 'cup' && Boolean(points?.[LEFT_HAND] && points[RIGHT_HAND] && points[NOSE])
  const [across, up] = REACH[aim === 'cup' && !cup ? 'high' : aim]
  const bothFeet = keeper.standing && order.map(i => points[SIDES[i][5]])

  const spot = side => {
    const which = side < 0 ? 0 : 1
    const i = order[which]
    const [shoulder, , hand, , , foot] = SIDES[i]
    const [x, y] = shoulders[which]
    const edge = keeper.room?.[shoulder]?.[0]
    const room = Number.isFinite(edge) && edge > (round.people === 1 || turn.who === 0 ? 17 : 62)
      && edge < (round.people === 1 || turn.who === 1 ? 83 : 38)
    if (turn.kind === ROLL && bothFeet && room) {
      return { x: bothFeet[which][0] + side * (turn.n < 4 ? 65 : 82), y: bothFeet[which][1] - 21, watch: [foot] }
    }
    const arm = keeper.arms[i]
    return {
      x: cup ? middle[0] + side * 72 : x + side * arm * across, y: y + arm * up,
      watch: cup ? [LEFT_HAND, RIGHT_HAND, NOSE] : [hand],
    }
  }

  let aimed = spot(way)
  if (turn.kind !== DOUBLE) {
    const other = spot(-way)
    const visible = candidate => candidate.watch.every(i => points?.[i])
    const inGoal = candidate => candidate.x >= min + leftMargin && candidate.x <= max - rightMargin
    if (visible(other) && (!visible(aimed) || (!inGoal(aimed) && inGoal(other)))) aimed = other
  }
  const x = clamp(aimed.x, min + leftMargin, max - rightMargin)
  // Keep the whole target below the portrait mirror or the score board when it reaches those areas.
  const top = x < 254 ? 165 : x > 739 ? 275 : 102
  return {
    x: Math.round(x), y: Math.round(clamp(aimed.y, top, 484)), watch: aimed.watch,
    out: 0, ended: 0, part: 0, touchAt: null, caught: false, catchAt: null,
    sawImpact: false, lostAt: null, lostImpact: false, brushed: false, arms: [null, null],
  }
}

function segment(p, a, b) {
  if (!a || !b) return Infinity
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const along = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1)
  return gap(p, [a[0] + along * dx, a[1] + along * dy])
}

const close = (p, joint, range) => Boolean(joint && gap(p, joint) <= range)

function otherContact(p, points, padding) {
  if (close(p, points[NOSE], 56 + padding)) return HEAD
  const [l, r, h, k] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP].map(i => points[i])
  if (l && r && h && k && segment(p, average(l, r), average(h, k)) <= 62 + padding) return BODY
  return SIDES.some(([, , , hip, knee, foot]) => (
    segment(p, points[hip], points[knee]) <= 33 + padding || segment(p, points[knee], points[foot]) <= 29 + padding ||
    close(p, points[foot], 34 + padding)
  )) ? FOOT : 0
}

function armContact(ball, points, at, padding, inTime, nearImpact, little) {
  const p = [ball.x, ball.y]
  const reach = 7 + (little ? 6 : 0)
  const [left, right] = [points[LEFT_HAND], points[RIGHT_HAND]]
  if (inTime && close(p, left, 39 + padding) && close(p, right, 39 + padding) && gap(left, right) >= 14 &&
      (left[0] - p[0]) * (right[0] - p[0]) + (left[1] - p[1]) * (right[1] - p[1]) <= 0) ball.catchAt = at

  SIDES.forEach(([s, e, w], i) => {
    const shoulder = points[s], elbow = points[e], hand = points[w]
    const anchor = hand ?? elbow
    const distance = Math.min(hand ? gap(p, hand) - 39 : Infinity, segment(p, shoulder, elbow) - 31, segment(p, elbow, hand) - 31)
    if (!anchor || distance > reach + 12) { ball.arms[i] = null; return }
    const old = ball.arms[i]
    // Compare against the start of the hold as well as the preceding look. A fast swing across
    // the target cannot accumulate a hold just because the camera sends many pictures.
    const same = old && old.joint === (hand ? w : e) && at - old.at <= NEXT_LOOK &&
      gap(old.origin, anchor) <= (little ? 43 : 34) && gap(old.last, anchor) <= 12 + (at - old.at) * 0.20
    if (nearImpact) ball.brushed = true
    const hit = inTime && distance <= padding
    const arm = same ? old : { origin: anchor, since: at, hit: null, joint: hand ? w : e }
    arm.last = anchor
    arm.at = at
    if (hit && arm.hit === null) arm.hit = at
    ball.arms[i] = arm
  })

  const ready = arm => arm && arm.hit !== null && at - arm.since >= HOLD_MS
  if (ball.catchAt !== null && ball.arms.every(arm => ready(arm) && arm.since <= ball.catchAt)) ball.caught = true
  const touch = ball.arms.find(ready)
  return touch ? touch.hit : null
}

function finish(round, turn, ball, outcome, at) {
  ball.out = outcome
  ball.ended = Math.round(at)
  if (outcome === GOAL) round.goals += 1
  if (outcome === OUT) round.outs += 1
  if (outcome === SAVE || outcome === CATCH) {
    round.saves += 1
    round.each[turn.who] += turn.kind === GOLD ? 3 : 1
    if (outcome === CATCH) { round.catches += 1; round.each[turn.who] += 1 }
  }
}

function judge(round, turn, ball, points, seenAt, at) {
  if (ball.out) return
  const { impact } = turn
  const after = impact + WINDOW
  const distance = seenAt === null ? Infinity : Math.abs(seenAt - impact)
  if (seenAt !== null) {
    const visible = points && points[LEFT_SHOULDER] && points[RIGHT_SHOULDER] && ball.watch.every(i => points[i])
    const consecutiveLoss = !visible && ball.lostAt !== null
    ball.lostImpact ||= consecutiveLoss && (distance <= NEAR_IMPACT || Math.abs(ball.lostAt - impact) <= NEAR_IMPACT)
    ball.lostAt = visible ? null : seenAt
    ball.sawImpact ||= Boolean(visible && distance <= CLEAR_LOOK)
  }
  if (seenAt !== null && !points) ball.arms.fill(null)
  if (points && distance <= ARM_WINDOW) {
    const earlyOrLate = clamp((distance - 95) / (WINDOW - 95), 0, 1)
    const padding = 7 + (round.little ? 6 : 0) - 29 * earlyOrLate
    const inTime = distance <= WINDOW
    const hand = armContact(ball, points, seenAt, padding, inTime, distance <= BRUSH_MS, round.little)
    const other = inTime ? otherContact([ball.x, ball.y], points, padding) : 0
    if (ball.caught || (ball.touchAt === null && (hand !== null || other))) {
      ball.touchAt = hand ?? seenAt
      ball.part = ball.caught || hand !== null ? HAND : other
    }
  }
  if (at < impact) return
  const expired = at >= after + WAIT_MS
  const checking = ball.arms.some(arm => arm?.hit != null && (seenAt === null || seenAt - arm.hit <= NEXT_LOOK))
  const waited = points && seenAt !== null && seenAt >= after && (!checking || seenAt >= impact + ARM_WINDOW)
  if (ball.touchAt !== null && (ball.caught || seenAt !== null && seenAt >= Math.min(ball.touchAt + CATCH_MS, after) || expired)) {
    finish(round, turn, ball, ball.caught ? CATCH : SAVE, at)
  } else if (waited && (ball.brushed || ball.sawImpact && !ball.lostImpact)) {
    finish(round, turn, ball, ball.brushed ? OUT : GOAL, at)
  } else if (expired) {
    finish(round, turn, ball, OUT, at)
  }
}

export function play(round, places, { at }) {
  round.at = at
  const camera = cameras.get(round)
  const captureAt = camera?.word ? Math.round(at - camera.late) : null
  const observations = round.keepers.map((keeper, who) => {
    const place = places[who]
    const lookAt = camera ? captureAt : place?.seenAt ?? null
    // The shared loop may expose the same camera packet at several steps. A rounding change is not a new look.
    if (lookAt === null || lookAt <= keeper.lookAt + 2) return null
    keeper.lookAt = lookAt
    if (place?.here && place.points) rememberPose(keeper, place)
    return lookAt
  })
  const next = round.turns[round.next]
  if (next && at >= next.from) {
    const keeper = round.keepers[next.who]
    next.balls = next.aims.map(aim => target(round, next, keeper, aim))
    round.current[next.who] = next
    round.next += 1
  }
  round.current.forEach((turn, who) => {
    if (!turn) return
    const points = places[who]?.here ? places[who].points : null
    for (const ball of turn.balls) judge(round, turn, ball, points, observations[who], at)
  })
}

export function show(round) {
  const board = [round.each[0] + round.each[1], round.saves, round.next, round.people, round.turns.length]
  const latest = round.turns[round.next - 1]
  const lanes = round.current.map(turn => {
    if (!turn || (latest.penalty && turn !== latest) || turn.balls.every(ball => ball.out && round.at >= ball.ended + SHOW_MS)) return []
    const { n, who, kind, shooter, from, kick, impact, penalty, balls } = turn
    return [[n, who, kind, shooter, from, kick, impact, Number(penalty)], balls.map(({ x, y, out, ended, part }) => [x, y, out, ended, part])]
  })
  return [board, lanes]
}

export function result({ each, saves, catches, goals, outs }) {
  return { score: each[0] + each[1], each, saves, catches, goals, outs }
}

function line(results) {
  const { saves, catches } = results.at(-1)
  if (saves === 0) return 'The beach team will shoot again!'
  if (catches > 0) return catches === 1 ? 'One two-handed catch!' : `${catches} two-handed catches!`
  return saves === 1 ? 'One big save!' : `${saves} balls kept out!`
}

const game = bodyGame({
  sit: true, seconds: 75, unit: ['point', 'points'], begin, play, show, result, line,
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, step, frame, scene, over } = game

export function world(state, tools) {
  const active = game.world(state, tools)
  // The pose clock stops when a person is absent. The validated camera clock still records those pictures.
  if (active?.round) cameras.set(active.round, active.crowd)
  return active
}
