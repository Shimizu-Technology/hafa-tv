import { LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_ELBOW, RIGHT_ELBOW, LEFT_HAND, RIGHT_HAND, LEFT_HIP, RIGHT_HIP, TURNED, clamp } from '../../body/body.mjs'

const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]
const GAP = 545 // A missed look at 6 fps can still be part of a swing.
const BLINK = 545 // A moment without joints is not yet a new bowler.

export const newSwing = () => ({ last: null, anchor: null, heldAt: null, aim: 0, hand: -1, arms: [null, null] })

function read(place) {
  if (!place?.here || !place.points) return null
  const p = place.points
  const a = p[LEFT_SHOULDER], b = p[RIGHT_SHOULDER]
  if (!a || !b) return null
  const leftHip = p[LEFT_HIP], rightHip = p[RIGHT_HIP]
  const shoulders = midpoint(a, b)
  const size = Math.max(35, leftHip && rightHip ? distance(shoulders, midpoint(leftHip, rightHip)) : distance(a, b) * 1.4)
  const arms = ARMS.map(([s, e, h], i) => {
    if (!p[h]) return null
    const x = (p[h][0] - p[s][0]) / size
    const y = (p[h][1] - p[s][1]) / size
    const elbow = p[e] && (p[e][1] - p[s][1]) / size
    const out = x * (i === 0 ? -1 : 1)
    return { x, y, elbow, out, reach: Math.abs(p[h][0] - shoulders[0]) / size, low: y >= 0.985 && out <= 0.54 }
  })
  return {
    at: place.seenAt, shoulders, size, arms, side: place.side, lean: place.lean,
    width: Math.abs(a[0] - b[0]) / size, crouch: place.crouch ?? 0,
    hands: [p[LEFT_HAND], p[RIGHT_HAND]],
  }
}

function changesStance(look, anchor) {
  return anchor && (Math.abs(look.shoulders[1] - anchor.shoulders[1]) > look.size * 0.31
    || Math.abs(look.crouch - anchor.crouch) > 24
    || Math.abs(look.width - anchor.width) > 0.4
    || Math.abs(look.size / anchor.size - 1) > 0.35)
}

function steady(look, anchor) {
  if (!anchor || changesStance(look, anchor) || distance(look.shoulders, anchor.shoulders) > look.size * 0.18 || Math.abs(look.side - anchor.side) > 14) return false
  return look.arms.every((arm, i) => arm === null || anchor.arms[i] === null || distance([arm.x, arm.y], [anchor.arms[i].x, anchor.arms[i].y]) < 0.19)
}

function swing(from, arm, at) {
  if (!arm || arm.out > 0.66) return null
  if (!from || arm.low && (from.rises === 0 || arm.y >= from.low.y - 0.07)) {
    return arm.low ? { low: arm, at, rises: 0, best: arm.y, ready: Boolean(from) } : null
  }
  const ms = at - from.at
  if (ms > 1000 || from.rises === 0 && ms < 115 && arm.y < 0.73 || arm.y - from.best > 0.19 || Math.abs(arm.x - from.low.x) > 0.40) return swing(null, arm, at)
  // Count distinct pictures that advanced the wrist by more than the usual jitter.
  const progress = from.best - arm.y >= 0.075
  const rises = from.rises + (progress ? 1 : 0)
  const best = progress ? arm.y : from.best
  const lift = from.low.y - arm.y
  const speed = lift * 1000 / Math.max(1, ms)
  const elbowMoves = from.low.elbow !== null && arm.elbow !== null && from.low.elbow - arm.elbow >= 0.13
  const clear = lift >= 0.39 && arm.reach <= 0.73 && arm.y <= 0.68 && arm.y >= -0.12 && speed >= 0.49 && speed < 4.4
  return { ...from, rises, best, lift, ms, throwIt: clear && ms >= 110 && (rises >= 2 || elbowMoves) }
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
    if (armsUp || !look.arms.some(arm => arm && arm.y >= 0.56)) { state.anchor = null; return null }
    if (!steady(look, state.anchor)) state.anchor = look
    return look.at - state.anchor.at >= 600 ? { ready: true } : null
  }
  // The camera sees arms during a turn or a change of seat too. Re-arm after the new stance.
  const bothRising = was && look.arms.every((arm, i) => arm && was.arms[i] && was.arms[i].y - arm.y > 0.055)
  const handsTogether = left && right && distance(left, right) < look.size * 0.27
  if (changesStance(look, state.anchor) || handsTogether || bothRising && look.arms.every(arm => arm.y < 0.79)) return { settle: true }
  if (bothRising) return null

  const target = clamp(look.side * 0.018 + look.lean * 0.023, -2.45, 2.45)
  state.aim += (target - state.aim) * Math.min(1, (was ? look.at - was.at : 33) / 370)
  for (const [i, arm] of look.arms.entries()) {
    const moved = state.arms[i] = swing(state.arms[i], arm, look.at)
    if (moved?.lift > 0.08 && moved.rises > 0) state.hand = i
    if (!moved?.throwIt) continue
    const speed = moved.lift * 1000 / moved.ms
    const steer = (arm.x - moved.low.x) * 0.37 + look.lean * 0.004
    return { aim: state.aim, steer, hand: i, power: clamp((speed - 0.55) / 2.7, 0, 1) }
  }
  return null
}
