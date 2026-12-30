import { LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_ELBOW, RIGHT_ELBOW, LEFT_HAND, RIGHT_HAND, LEFT_HIP, RIGHT_HIP, TURNED, clamp } from '../../body/body.mjs'

const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]
const GAP = 420 // A missed look at 6 fps can still be part of a swing.
const BLINK = 250 // A moment without joints is not yet a new bowler.

export const newSwing = () => ({ last: null, anchor: null, neutral: false, lock: null, heldAt: null, aim: 0, hand: -1, arms: [null, null] })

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
    return { x, y, elbow, down: y >= 0.28 || out >= 0.46 && y >= -0.52 && elbow !== null && elbow - y >= 0.26 }
  })
  return {
    at: place.seenAt, shoulders, size, arms, side: place.side, lean: place.lean,
    width: Math.abs(a[0] - b[0]) / size, crouch: place.crouch ?? 0,
    hands: [p[LEFT_HAND], p[RIGHT_HAND]],
  }
}

function changesStance(look, anchor) {
  return anchor && (Math.abs(look.shoulders[1] - anchor.shoulders[1]) > look.size * 0.21
    || Math.abs(look.crouch - anchor.crouch) > 24
    || Math.abs(look.width - anchor.width) > 0.24
    || Math.abs(look.size / anchor.size - 1) > 0.28)
}

function steady(look, anchor) {
  if (!anchor || changesStance(look, anchor) || distance(look.shoulders, anchor.shoulders) > look.size * 0.18 || Math.abs(look.side - anchor.side) > 14) return false
  return look.arms.every((arm, i) => arm === null || anchor.arms[i] === null || distance([arm.x, arm.y], [anchor.arms[i].x, anchor.arms[i].y]) < 0.19)
}

function swing(from, arm, at) {
  if (!arm) return null
  if (!from || arm.y > from.low.y + 0.04) return arm.down ? { low: arm, at, rises: 0, up: 0, down: 0, last: arm } : null
  const rise = from.last.y - arm.y
  if (from.rises === 0 && Math.abs(rise) < 0.023 && Math.abs(arm.y - from.low.y) < 0.06 && arm.down) return swing(null, arm, at)
  const up = from.up + Math.max(0, rise)
  const down = from.down + Math.max(0, -rise)
  const lift = from.low.y - arm.y
  const ms = at - from.at
  if (ms > 900 || down > 0.17) return arm.down ? swing(null, arm, at) : null
  const rises = from.rises + (rise > 0.018 ? 1 : 0)
  const clear = lift >= 0.28 && lift > up * 0.73 && lift * 1000 / Math.max(1, ms) >= 0.56
  const whole = ms >= 110 && rises >= 2 && (lift >= 0.55 || ms >= 310 || rise < 0.025)
  const elbowMoves = from.low.elbow === null || arm.elbow === null || from.low.elbow - arm.elbow >= 0.06
  const throwIt = clear && whole && (elbowMoves || lift >= 0.42)
  return { ...from, rises, up, down, last: arm, throwIt, lift, ms }
}

export function pose(state, place, at, since, phase) {
  if (phase === 'aim' && place?.sign === TURNED) return { settle: true }
  const look = read(place)
  if (!look || at - look.at > 700) {
    if (state.last ? at - state.last.heardAt < BLINK : at - since < 700) return null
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
    if (!armsUp || look.arms.every(arm => arm?.y < -0.55)) {
      state.neutral ||= look.arms.some(arm => arm?.down)
      state.heldAt = null
      return null
    }
    if (!state.neutral) return null
    state.heldAt ??= look.at
    return look.at - state.heldAt >= 150 ? { ready: true } : null
  }
  if (phase === 'settle') {
    if (armsUp || !look.arms.some(arm => arm?.down)) { state.anchor = null; return null }
    if (!steady(look, state.anchor)) state.anchor = look
    return look.at - state.anchor.at >= 600 ? { ready: true } : null
  }
  // The camera sees arms during a turn or a change of seat too. Re-arm after the new stance.
  const bothRising = was && look.arms.every((arm, i) => arm && was.arms[i] && was.arms[i].y - arm.y > 0.055)
  const handsTogether = left && right && distance(left, right) < look.size * 0.27
  if (changesStance(look, state.anchor) || bothRising || handsTogether) return { settle: true }

  const target = clamp(look.side * 0.018 + look.lean * 0.023, -2.45, 2.45)
  if (state.lock === null) state.aim += (target - state.aim) * Math.min(1, (was ? look.at - was.at : 33) / 370)
  const locking = look.arms.findIndex((arm, i) => arm?.y < -0.62 && Math.abs(arm.x) > 0.78 && look.arms[1 - i]?.down)
  state.heldAt = locking < 0 ? null : state.heldAt ?? look.at
  if (state.lock === null && state.heldAt !== null && look.at - state.heldAt >= 260) state.lock = 1 - locking

  state.hand = state.lock ?? state.hand
  for (const [i, arm] of look.arms.entries()) {
    if (state.lock !== null && state.lock !== i || locking === i) { state.arms[i] = null; continue }
    const moved = state.arms[i] = swing(state.arms[i], arm, look.at)
    if (moved?.lift > 0.08 && moved.rises > 0) state.hand = i
    if (!moved?.throwIt) continue
    const speed = moved.lift * 1000 / moved.ms
    const steer = (arm.x - moved.low.x) * 0.37 + look.lean * 0.004
    return { aim: state.aim, steer, hand: i, power: clamp((speed - 0.55) / 2.7, 0, 1) }
  }
  return null
}
