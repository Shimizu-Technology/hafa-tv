// Goalkeeper sends only each turn's targets and outcomes. The shared body game owns the round clock and the camera.
import {
  CENTRES, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER,
  NOSE, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_SHOULDER, bodyGame, clamp,
} from '../../body/body.mjs'

export const [ARC, ROLL, BOUNCE, CURVE, DOUBLE, BALLOON, GOLD] = [1, 2, 3, 4, 5, 6, 7]
export const [SAVE, CATCH, GOAL, OUT] = [1, 2, 3, 4]
export const WINDOW = 240
const NEAR_IMPACT = 145 // At 6 Hz there should still be a picture this close if the camera was following.
const CATCH_MS = 130
const WAIT_MS = 1_000 // The body base will no longer take a picture of this age.
const SHOW_MS = 1_450
const ARM = 137
const SHOULDERS = 205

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
    const way = ways[who]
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
    keepers: Array.from({ length: people }, () => ({ seenAt: -Infinity, points: null, arms: [ARM, ARM], standing: false })),
  }
}

const SIDES = [
  [LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_FOOT],
  [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_FOOT],
]

function follow(keeper, place) {
  if (!place?.here || !place.points || place.seenAt <= keeper.seenAt) return false
  const { points, joints, seenAt } = place
  keeper.seenAt = seenAt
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
  return true
}

const REACH = { high: [0.68, -0.66], low: [0.69, 0.66], wide: [0.91, 0.08], cup: [0, -0.76] }

function target(round, turn, keeper, [aim, way]) {
  const centre = CENTRES[round.people][turn.who]
  const points = keeper.points
  const shoulders = points?.[LEFT_SHOULDER] && points[RIGHT_SHOULDER]
    ? [points[LEFT_SHOULDER], points[RIGHT_SHOULDER]].sort((a, b) => a[0] - b[0])
    : [[centre - 43, SHOULDERS], [centre + 43, SHOULDERS]]
  const arms = points?.[LEFT_SHOULDER]?.[0] > points?.[RIGHT_SHOULDER]?.[0] ? keeper.arms.toReversed() : keeper.arms
  const middle = average(...shoulders)
  const [min, max] = LANES[round.people][turn.who]
  const [across, up] = REACH[aim]
  const feet = keeper.standing && [points[LEFT_FOOT], points[RIGHT_FOOT]].sort((a, b) => a[0] - b[0])
  const spot = side => {
    const which = side < 0 ? 0 : 1
    const arm = arms[which]
    const [x, y] = shoulders[which]
    const edge = keeper.room?.[side < 0 ? LEFT_SHOULDER : RIGHT_SHOULDER]?.[0]
    const hasRoom = Number.isFinite(edge) && edge > (round.people === 1 || turn.who === 0 ? 17 : 62)
      && edge < (round.people === 1 || turn.who === 1 ? 83 : 38)
    // Give a standing keeper a small sideways foot save. With cropped legs, a chair, or no
    // clear room in the frame, this same shot rolls into reach of their lower arm instead.
    if (turn.kind === ROLL && feet && hasRoom) {
      return [feet[which][0] + side * (turn.n < 4 ? 65 : 82), feet[which][1] - 21]
    }
    return [aim === 'cup' ? middle[0] + side * 72 : x + side * arm * across, y + arm * up]
  }
  let [x, y] = spot(way)
  // If A or B already moved out, send single balls into the open goal instead of reaching across a post.
  // Preserve the two distinct sides of a double, even when one side has less room.
  if (turn.kind !== DOUBLE && (x < min + 30 || x > max - 30 || (x > 775 && y < 188))) [x, y] = spot(-way)
  // Respect both the score board and the base's camera mirror, including the target ring.
  x = clamp(x, min + 30, max - 30)
  const top = x < 254 ? 165 : x > 739 ? 218 : 102
  return {
    x: Math.round(x), y: Math.round(clamp(y, top, 484)),
    out: 0, ended: 0, touch: null, caught: false, sawImpact: false,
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

function touches(ball, points, padding) {
  const p = [ball.x, ball.y]
  const a = points[LEFT_HAND]
  const b = points[RIGHT_HAND]
  const hand = close(p, a, 39 + padding)
  const other = close(p, b, 39 + padding)
  // Two hands have to meet the same ball in the same picture, with its centre between them.
  if (hand && other && gap(a, b) >= 14 &&
    (a[0] - p[0]) * (b[0] - p[0]) + (a[1] - p[1]) * (b[1] - p[1]) <= 0) return CATCH
  if (hand || other || close(p, points[NOSE], 56 + padding)) return SAVE
  const [l, r, h, k] = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP].map(i => points[i])
  if (l && r && h && k && segment(p, average(l, r), average(h, k)) <= 62 + padding) return SAVE
  return SIDES.some(([s, e, w, hip, knee, foot]) => (
    segment(p, points[s], points[e]) <= 31 + padding || segment(p, points[e], points[w]) <= 31 + padding ||
    segment(p, points[hip], points[knee]) <= 33 + padding || segment(p, points[knee], points[foot]) <= 29 + padding ||
    close(p, points[foot], 34 + padding)
  )) ? SAVE : 0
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

function judge(round, turn, ball, place, fresh, at) {
  if (ball.out) return
  const { impact } = turn
  const before = impact - WINDOW
  const after = impact + WINDOW
  const seenAt = place?.seenAt ?? -Infinity
  if (fresh && seenAt >= before && seenAt <= after) {
    const { points } = place
    ball.sawImpact ||= Math.abs(seenAt - impact) <= NEAR_IMPACT && Boolean(points[LEFT_SHOULDER] && points[RIGHT_SHOULDER])
    // At the edges of the time window, require a clearer overlap. A glancing wave well before or
    // after the ball arrives shouldn't count the same as a hand that is there for the ball.
    const earlyOrLate = clamp((Math.abs(seenAt - impact) - 95) / (WINDOW - 95), 0, 1)
    const hit = touches(ball, points, 7 + (round.little ? 6 : 0) - 29 * earlyOrLate)
    if (hit && ball.touch === null) ball.touch = seenAt
    ball.caught ||= hit === CATCH
  }
  if (at < impact) return
  if (ball.touch !== null && (ball.caught || seenAt >= Math.min(ball.touch + CATCH_MS, after) || at >= after + WAIT_MS)) {
    finish(round, turn, ball, ball.caught ? CATCH : SAVE, at)
  } else if (fresh && seenAt >= after && ball.sawImpact) {
    finish(round, turn, ball, GOAL, at)
  } else if (at >= after + WAIT_MS) {
    finish(round, turn, ball, OUT, at)
  }
}

export function play(round, places, { at }) {
  round.at = at
  const fresh = round.keepers.map((one, who) => follow(one, places[who]))
  const next = round.turns[round.next]
  if (next && at >= next.from) {
    const keeper = round.keepers[next.who]
    next.balls = next.aims.map(aim => target(round, next, keeper, aim))
    round.current[next.who] = next
    round.next += 1
  }
  round.current.forEach((turn, who) => {
    if (!turn) return
    for (const ball of turn.balls) judge(round, turn, ball, places[who], fresh[who], at)
  })
}

export function show(round) {
  const board = [round.each[0] + round.each[1], round.saves, round.next, round.people, round.turns.length]
  const latest = round.turns[round.next - 1]
  const lanes = round.current.map(turn => {
    if (!turn || (latest.penalty && turn !== latest) || turn.balls.every(ball => ball.out && round.at >= ball.ended + SHOW_MS)) return []
    const { n, who, kind, shooter, from, kick, impact, penalty, balls } = turn
    return [[n, who, kind, shooter, from, kick, impact, Number(penalty)], balls.map(({ x, y, out, ended }) => [x, y, out, ended])]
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

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true, seconds: 75, unit: ['point', 'points'], begin, play, show, result, line,
})
