import { LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_ELBOW, RIGHT_ELBOW, LEFT_HAND, RIGHT_HAND, LEFT_HIP, RIGHT_HIP, TURNED, clamp } from '../../body/body.mjs'

const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]
const GAP = 545 // A missed look at 6 fps can still be part of a swing.
const BLINK = 545 // A moment without joints is not yet a new bowler.
const HIGH_HAND = 0.10 // Near the shoulder, above a normal wind-up.
const HOLD_MS = 500
const AMBIGUOUS_HOLD_MS = 920
const MAX_HOLD_MS = 1060
const FOLLOW_MS = 520

export const newSwing = () => ({ last: null, anchor: null, heldAt: null, motion: null, motionAt: null, stride: null, aim: 0, hand: -1, arms: [null, null], candidates: [null, null] })

function read(place) {
  if (!place?.here || !place.points) return null
  const p = place.points
  const a = p[LEFT_SHOULDER], b = p[RIGHT_SHOULDER]
  if (!a || !b) return null
  const leftHip = p[LEFT_HIP], rightHip = p[RIGHT_HIP]
  const shoulders = midpoint(a, b)
  const size = Math.max(35, leftHip && rightHip ? distance(shoulders, midpoint(leftHip, rightHip)) : distance(a, b) * 1.4)
  const arms = ARMS.map(([s, e, h]) => {
    if (!p[h]) return null
    const x = (p[h][0] - p[s][0]) / size
    const y = (p[h][1] - p[s][1]) / size
    const elbow = p[e] && (p[e][1] - p[s][1]) / size
    return { x, y, elbow }
  })
  return {
    at: place.seenAt, shoulders, size, arms, side: place.side, lean: place.lean,
    width: distance(a, b) / size, seated: !p[9] && !p[10],
    hands: [p[LEFT_HAND], p[RIGHT_HAND]],
  }
}

function changesStance(look, anchor) {
  return anchor && (look.seated !== anchor.seated || Math.abs(look.shoulders[0] - anchor.shoulders[0]) > look.size * 0.80
    || Math.abs(look.shoulders[1] - anchor.shoulders[1]) > look.size * 0.62
    || Math.abs(look.width - anchor.width) > 0.70
    || Math.abs(look.size / anchor.size - 1) > 0.44)
}

function steadyBody(look, anchor) {
  return anchor && !changesStance(look, anchor) && distance(look.shoulders, anchor.shoulders) <= look.size * 0.26 && Math.abs(look.side - anchor.side) <= 20
}

function steady(look, anchor) {
  return steadyBody(look, anchor) && look.arms.every((arm, i) => arm === null || anchor.arms[i] === null
    || distance([arm.x, arm.y], [anchor.arms[i].x, anchor.arms[i].y]) < 0.28)
}

function lowLook(arm, look) {
  return arm.y >= 0.53 ? { low: arm, at: look.at, x: look.shoulders[0], best: arm.y, rises: 0 } : null
}

// Keep the lowest recent look, then accept its rise through the belly. There is no prescribed finish
// height or sideways path: a bowler can lunge, swing across their body, or follow through overhead.
function swing(from, arm, look) {
  if (!arm) return null
  const start = lowLook(arm, look)
  if (!from || look.at - from.at > 1050) return start
  if (arm.y >= from.low.y - 0.11 && from.rises === 0) {
    return { ...from, at: look.at, x: look.shoulders[0], low: arm.y > from.low.y ? arm : from.low }
  }
  if (arm.y > from.best + 0.24 || Math.abs(look.shoulders[0] - from.x) > look.size * 0.32) return start

  const advanced = from.best - arm.y >= 0.08
  const rises = from.rises + Number(advanced)
  const lift = from.low.y - arm.y
  const ms = look.at - from.at
  const elbowMoves = from.low.elbow !== null && arm.elbow !== null && from.low.elbow - arm.elbow >= 0.12
  const clear = lift >= 0.32 && arm.y <= 0.68 && lift * 1000 / ms >= 0.36
  return { ...from, best: advanced ? arm.y : from.best, rises, lift, ms, throwIt: clear && (rises >= 2 || elbowMoves) }
}

// From the front, a backswing can look like a release. Wait for either the visible follow-through
// or a dip and a second rise. If that second rise never comes, use the first movement.
function release(state, i, moved, arm, look) {
  if (!arm) return null
  const pending = state.candidates[i]
  // Going back with a bent elbow tends to leave the forearm lower than the upper arm.
  const bentForward = arm.elbow !== null && arm.elbow > arm.y * 0.56 + 0.05
  const followThrough = arm.y <= HIGH_HAND || arm.y <= 0.23 && bentForward
  let shot = null
  if (moved?.throwIt) {
    const speed = moved.lift * 1000 / moved.ms
    const steer = clamp((arm.x - moved.low.x) * 0.37, -0.35, 0.35) + look.lean * 0.004
    shot = { aim: state.aim, steer, hand: i, power: clamp((speed - 0.55) / 2.7, 0, 1) }
    if (followThrough || pending?.downAt != null) return shot
  }
  if (!pending) {
    if (shot) state.candidates[i] = { shot, at: look.at, peak: arm.y, peakAt: look.at, bentForward, downAt: null }
    return null
  }
  if (pending.downAt !== null) return look.at - pending.downAt >= FOLLOW_MS ? pending.shot : null
  if (followThrough) return pending.shot
  if (arm.y > pending.peak + 0.28) {
    pending.downAt = look.at
    state.arms[i] = lowLook(arm, look)
    return null
  }
  if (arm.y < pending.peak - 0.075) Object.assign(pending, { peak: arm.y, peakAt: look.at, bentForward })
  const held = bentForward && pending.bentForward ? HOLD_MS : AMBIGUOUS_HOLD_MS
  return look.at - pending.peakAt >= held || look.at - pending.at >= MAX_HOLD_MS ? pending.shot : null
}

function recordMotion(state, look) {
  const before = state.motion
  const moved = before && look.arms.some((arm, i) => {
    const prior = before.arms[i]
    if (!arm || !prior) return false
    const shift = distance([arm.x, arm.y], [prior.x, prior.y])
    const elbow = arm.elbow !== null && prior.elbow !== null && Math.abs(arm.elbow - prior.elbow) > 0.09
    return shift > 0.35 || shift > 0.23 && elbow
  })
  if (moved) state.motionAt = look.at
  if (!before || moved || look.at - before.at > 1600) state.motion = look
}

export function pose(state, place, at, since, phase) {
  if (phase === 'aim' && place?.sign === TURNED) return { settle: true }
  const look = read(place)
  if (!look || at - look.at > 1080) {
    if (state.last ? at - state.last.heardAt < BLINK : at - since < 1080) return null
    Object.assign(state, newSwing())
    return phase === 'aim' ? { settle: true } : null
  }
  if (look.at < since || look.at <= (state.last?.at ?? -Infinity)) return null
  if (state.last && look.at - state.last.at > GAP) {
    Object.assign(state, newSwing())
    if (phase === 'aim') return { settle: true }
  }
  const was = state.last
  look.heardAt = at
  state.last = look
  recordMotion(state, look)
  const [left, right] = look.hands
  state.hand = left && (!right || left[1] > right[1]) ? 0 : right ? 1 : -1
  const armsUp = look.arms.some(arm => arm && arm.y < -0.55)
  if (phase === 'next') {
    const raised = look.arms.some(arm => arm && arm.y <= 0.035)
    state.heldAt = raised ? state.heldAt ?? look.at : null
    if (raised && look.at - state.heldAt >= 800) return { ready: true }
    if (look.at - since < 12_000) return null
    if (!steady(look, state.anchor)) state.anchor = look
    return look.at - state.anchor.at >= 3_000 ? { ready: true } : null
  }
  if (phase === 'settle') {
    if (armsUp || !look.arms.some(arm => arm && arm.y >= 0.45)) { state.anchor = null; return null }
    if (!steadyBody(look, state.anchor)) state.anchor = look
    return look.at - state.anchor.at >= 600 ? { ready: true } : null
  }
  if (changesStance(look, state.anchor)) return { settle: true }
  // A wrist travels with its owner when they walk across the lane. Clear the low
  // reference when the shoulders themselves travel quickly to a new place.
  const stride = state.stride ??= look
  const walking = Math.abs(look.shoulders[0] - stride.shoulders[0]) > look.size * 0.30
  if (walking || look.at - stride.at >= 320) state.stride = look
  if (walking) {
    state.arms.fill(null)
    state.candidates.fill(null)
  }

  const target = clamp(look.side * 0.018 + look.lean * 0.023, -2.45, 2.45)
  state.aim += (target - state.aim) * Math.min(1, (was ? look.at - was.at : 33) / 370)
  for (const [i, arm] of look.arms.entries()) {
    const moved = state.arms[i] = swing(state.arms[i], arm, look)
    if (moved?.lift > 0.08 && moved.rises > 0) state.hand = i
    if (walking) continue
    const shot = release(state, i, moved, arm, look)
    if (shot) return shot
  }
  return null
}
