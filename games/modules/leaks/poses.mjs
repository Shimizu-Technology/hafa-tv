// The holes of Plug the Leaks, made from poses: every group of holes is where the hands, feet, knees, elbows and head of
// somebody in one pose are. So there's always a way to hold all of them, and poses.test.mjs proves it for small and large.
//
// Everything is in pixels of the stage, counted from somebody's middle: x to the TV's right, y as it is there. A torso is
// 125 and shoulders are at y 205, whoever stands there. `way` is 1 or -1, the side the pose goes to.
// Nobody has to crouch for any of them.

import {
  LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, NOSE, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_KNEE, RIGHT_SHOULDER, clamp,
} from '../../body/body.mjs'

const TORSO = 125
export const SHOULDERS_Y = 205

// What's different from one person to the next. `floor` is where their feet are, `null` for whoever has none in the picture.
export const BODY = Object.freeze({ wide: 46, nose: 62, arm: 116, floor: 510 })
const HIPS = 26

// An arm: how far the hand is from the shoulder, sideways and down, as a share of its length. No arm is ever stretched out
// all the way. `wing` is an elbow up and out, with the hand at the chest.
const ARMS = { up: [0.68, -0.68], out: [0.96, 0.02], low: [0.78, 0.56] }

// how: { x: a step, over: a lean, arms: [on the TV's left, on its right], leg: null, 'wide' or 'knee', way }
export function pose({ x = 0, over = 0, arms = ['hang', 'hang'], leg = null, way = 1 } = {}, { wide, nose, arm, floor } = BODY) {
  const middle = x + over
  const limb = [-1, 1].map((side, i) => {
    const from = [middle + side * wide, SHOULDERS_Y]
    if (arms[i] === 'hang') return [from, [from[0] + side * 24, SHOULDERS_Y + arm * 0.5], [from[0] + side * 26, SHOULDERS_Y + arm]]
    if (arms[i] === 'wing') return [from, [from[0] + side * arm * 0.5, SHOULDERS_Y + 4], [from[0] - side * 14, SHOULDERS_Y + 36]]
    const [across, down] = ARMS[arms[i]]
    return [from, [from[0] + side * (arm * across * 0.5 + 8), SHOULDERS_Y + arm * down * 0.5 + 8], [from[0] + side * arm * across, SHOULDERS_Y + arm * down]]
  })
  const hips = SHOULDERS_Y + TORSO
  let legs = [null, null, null, null]
  if (floor !== null) {
    const knees = [-1, 1].map(side => [x + side * (HIPS + 4), (hips + floor) / 2])
    const feet = [-1, 1].map(side => [x + side * (HIPS + 6), floor])
    const i = way < 0 ? 0 : 1
    if (leg === 'wide') {
      feet[i] = [way * 116, floor - 34] // Against the wall, just over the floor. On the floor beside it will do.
      knees[i] = [(x + way * HIPS + feet[i][0]) / 2 + way * 6, (hips + feet[i][1]) / 2]
    }
    if (leg === 'knee') {
      knees[i] = [x + way * (HIPS + 74), hips + (floor - hips) * 0.3]
      feet[i] = [x + way * 40, hips + (floor - hips) * 0.72]
    }
    legs = [...knees, ...feet]
  }
  return [[x + over * 1.4, SHOULDERS_Y - nose], limb[0][0], limb[1][0], limb[0][1], limb[1][1], limb[0][2], limb[1][2], [x - HIPS, hips], [x + HIPS, hips], ...legs]
}

// ---------------------------------------------------------------- the kinds

export const [HAND, FOOT, KNEE, ELBOW, HEAD] = [1, 2, 3, 4, 5]

const arms = (way, there, other) => (way < 0 ? [there, other] : [other, there])
const hand = way => [HAND, way < 0 ? LEFT_HAND : RIGHT_HAND]
const elbow = way => [ELBOW, way < 0 ? LEFT_ELBOW : RIGHT_ELBOW]
const foot = way => [FOOT, way < 0 ? LEFT_FOOT : RIGHT_FOOT]
const knee = way => [KNEE, way < 0 ? LEFT_KNEE : RIGHT_KNEE]
const head = [HEAD, NOSE]
const STEP = 20 // With a leg out the weight goes over there a little.
const HEAD_STEP = 26
const HEAD_LEAN = 38

// how(way): the pose. holes(way): which of its joints have one. legs: only for somebody who stands. goes: the pose goes to a
// side, so of two people each goes to their own.
export const KINDS = {
  // One hole.
  reach: { how: way => ({ arms: arms(way, 'up', 'hang') }), holes: way => [hand(way)] },
  point: { how: way => ({ arms: arms(way, 'out', 'hang') }), holes: way => [hand(way)] },
  low: { how: way => ({ arms: arms(way, 'low', 'hang') }), holes: way => [hand(way)] },
  wing: { how: way => ({ arms: arms(way, 'wing', 'hang') }), holes: way => [elbow(way)] },
  toe: { legs: true, goes: true, how: way => ({ x: STEP * way, leg: 'wide', way }), holes: way => [foot(way)] },
  // Two.
  hooray: { how: () => ({ arms: ['up', 'up'] }), holes: () => [hand(-1), hand(1)] },
  plane: { how: () => ({ arms: ['out', 'out'] }), holes: () => [hand(-1), hand(1)] },
  disco: { how: way => ({ arms: arms(way, 'up', 'low') }), holes: way => [hand(way), hand(-way)] },
  chicken: { how: () => ({ arms: ['wing', 'wing'] }), holes: () => [elbow(-1), elbow(1)] },
  karate: { legs: true, goes: true, how: way => ({ x: STEP * way, arms: arms(way, 'hang', 'out'), leg: 'wide', way }), holes: way => [hand(-way), foot(way)] },
  flamingo: { legs: true, goes: true, how: way => ({ arms: arms(way, 'hang', 'up'), leg: 'knee', way }), holes: way => [hand(-way), knee(way)] },
  peek: { goes: true, how: way => ({ x: HEAD_STEP * way, over: HEAD_LEAN * way, arms: arms(way, 'hang', 'out'), way }), holes: way => [head, hand(-way)] },
  // Three.
  starfish: { legs: true, goes: true, how: way => ({ x: STEP * way, arms: ['up', 'up'], leg: 'wide', way }), holes: way => [hand(-1), hand(1), foot(way)] },
  surfer: { legs: true, goes: true, how: way => ({ x: STEP * way, arms: ['out', 'out'], leg: 'wide', way }), holes: way => [hand(-1), hand(1), foot(way)] },
  windmill: { legs: true, goes: true, how: way => ({ x: STEP * way, arms: arms(way, 'up', 'low'), leg: 'wide', way }), holes: way => [hand(way), hand(-way), foot(way)] },
  lighthouse: { goes: true, how: way => ({ x: HEAD_STEP * way, over: HEAD_LEAN * way, arms: arms(way, 'low', 'out'), way }), holes: way => [head, hand(-way), hand(way)] },
  robot: { goes: true, how: way => ({ x: HEAD_STEP * way, over: HEAD_LEAN * way, arms: arms(way, 'wing', 'up'), way }), holes: way => [head, hand(-way), elbow(way)] },
}
export const NAMES = Object.keys(KINDS) // A kind's number in a frame.

// Two people side by side stay out of each other's way: nothing nearer to the middle than this, from where each stands.
const INNER = 132
// Up there on the right is the small mirror.
const UP_THERE = 118
const OUTER = 214

// Where the holes are, from somebody's middle: [[x, y, part], …]. `inner` is the side with the other one, or 0 when alone.
export function holesFor(name, way, body = BODY, inner = 0) {
  const { how, holes } = KINDS[name]
  const points = pose(how(way), body)
  return holes(way).map(([part, joint]) => {
    const [x, y] = points[joint]
    const [most, least] = [y < 190 ? UP_THERE : OUTER, inner === 0 ? null : INNER]
    const side = Math.sign(x)
    return [Math.round(clamp(Math.abs(x), 0, side === inner ? Math.min(most, least) : most) * side), Math.round(y), part]
  })
}

// The same pose with each of those joints right on its hole, which may have moved a little nearer than the pose has it.
export function onto(name, way, holes, body = BODY) {
  const points = pose(KINDS[name].how(way), body)
  KINDS[name].holes(way).forEach(([part, joint], n) => {
    points[joint] = [holes[n][0], holes[n][1]]
    if (part !== HAND) return
    const from = points[joint - 4]
    points[joint - 2] = [(from[0] + holes[n][0]) / 2 + Math.sign(holes[n][0]) * 8, (from[1] + holes[n][1]) / 2 + 8]
  })
  return points
}

// ---------------------------------------------------------------- who holds what

// Each joint that can hold a hole shut, how near it has to come, and from where on it has let go again. That's further off,
// so a camera that trembles lets nothing go.
const HOLDERS = [
  ...[LEFT_HAND, RIGHT_HAND].map(joint => [joint, 46, 64]),
  ...[LEFT_ELBOW, RIGHT_ELBOW].map(joint => [joint, 40, 58]),
  ...[LEFT_FOOT, RIGHT_FOOT].map(joint => [joint, 54, 70]),
  ...[LEFT_KNEE, RIGHT_KNEE].map(joint => [joint, 46, 62]),
  [NOSE, 46, 64],
]

// The head as it's drawn: never off its neck. games/body/art.js.
export function headOf(points) {
  const [a, b, nose] = [points[LEFT_SHOULDER], points[RIGHT_SHOULDER], points[NOSE]]
  if (!nose || !a || !b) return nose
  const y = (a[1] + b[1]) / 2
  return [nose[0], clamp(nose[1], y - 110, y - 46)]
}

// The joint that holds this hole shut, or null. `held` is the one that did until now. Any joint will do for any hole.
export function holderOf(points, [x, y], held = null, more = 0) {
  let best = null
  for (const [joint, near, far] of HOLDERS) {
    const at = joint === NOSE ? headOf(points) : points[joint]
    if (!at) continue
    const way = Math.hypot(at[0] - x, at[1] - y)
    if (way <= (joint === held ? far : near) + more && (best === null || way < best.way)) best = { joint, way }
  }
  return best?.joint ?? null
}

// ---------------------------------------------------------------- how somebody is built

const ease = (from, to, share) => from + (to - from) * share
const NARROWEST = { wide: [38, 54], nose: [50, 80], arm: [94, 132], floor: [440, 540] }

// Learned while they play, a little with each picture. An arm that points at the camera looks short, so it gets longer
// quickly and shorter slowly.
export function measure(body, points) {
  const [a, b] = [points[LEFT_SHOULDER], points[RIGHT_SHOULDER]]
  if (!a || !b) return body
  const next = { ...body }
  const learn = (key, value, share) => { next[key] = ease(body[key] ?? BODY[key], clamp(value, ...NARROWEST[key]), share) }
  learn('wide', Math.abs(a[0] - b[0]) / 2, 0.03)
  if (points[NOSE]) learn('nose', (a[1] + b[1]) / 2 - points[NOSE][1], 0.03)
  for (const side of [0, 1]) {
    const [shoulder, bend, end] = [LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND].map(joint => points[joint + side])
    if (!bend || !end) continue
    const long = (Math.hypot(bend[0] - shoulder[0], bend[1] - shoulder[1]) + Math.hypot(end[0] - bend[0], end[1] - bend[1])) * 0.93
    learn('arm', long, long > next.arm ? 0.06 : 0.01)
  }
  const feet = [points[LEFT_FOOT], points[RIGHT_FOOT]].filter(Boolean).map(([, y]) => y)
  if (feet.length > 0) learn('floor', Math.max(...feet), 0.05)
  return next
}

// On a chair the thighs come towards the camera, and behind a table there are none.
export const hasLegs = points => [0, 1].some(side => {
  const [hip, bend, end] = [LEFT_HIP, LEFT_KNEE, LEFT_FOOT].map(joint => points[joint + side]?.[1])
  return end !== undefined && bend !== undefined && hip !== undefined && bend - hip > 50 && end - hip > 140
})
