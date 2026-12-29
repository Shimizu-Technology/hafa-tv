// A look from the model, in; a Pier Run pose and maybe one jump, out. All x and y are in picture heights.
// MediaPipe names joints from the player's side. Facing either lens, their right is at the small x.
import { createJumps } from './jump.mjs'

export const SIGN = Object.freeze({ good: 0, back: 1, nearer: 2, middle: 3, nobody: 4, dark: 5 })
const NONE = { sign: SIGN.nobody, side: 0, crouch: 0, lean: 0, left: 0, right: 0, jump: false }
const LOST_MS = 1_200
const LEARN_MS = 450
const DUCK = 0.22
const UP = 0.12

const mean = (a, b) => (a + b) / 2
const mix = (from, to, by) => from + (to - from) * by
const fixed = (value, lo = -100, hi = 100) => Math.round(Math.max(lo, Math.min(hi, value)))
const point = (joints, i) => joints[i]?.length === 3 && joints[i].every(Number.isFinite) && joints[i][2] >= 0.5 ? joints[i] : null
const atEdge = ([x, y], width) => x < 0.015 || x > width - 0.015 || y < 0.015 || y > 0.985

function upperBody(joints, arms, width) {
  let left = point(joints, 11)
  let right = point(joints, 12)
  if (!left && !right) return null
  // An unseen shoulder predicted just outside the picture can still tell us the person is cut off.
  if (!left && joints[11]?.every(Number.isFinite) && atEdge(joints[11], width)) left = joints[11]
  if (!right && joints[12]?.every(Number.isFinite) && atEdge(joints[12], width)) right = joints[12]
  if (!left || !right) return null
  const span = Math.hypot(left[0] - right[0], left[1] - right[1])
  if (span < 0.024 || left[0] < right[0]) return null
  const x = mean(left[0], right[0])
  const y = mean(left[1], right[1])
  const head = point(joints, 0)
  const lh = point(joints, 23)
  const rh = point(joints, 24)
  const hip = lh && rh ? [mean(lh[0], rh[0]), mean(lh[1], rh[1])] : null
  // A shoulder span gives a seated player a scale even when the sofa hides both hips.
  const size = arms || !hip ? span * 1.15 : Math.max(span * 0.65, Math.hypot(x - hip[0], y - hip[1]))
  const ankles = [point(joints, 27), point(joints, 28)]
  return { joints, x, y, head, hip, size, span, ankles, left, right, tilt: right[1] - left[1] }
}

function framing(body, width, arms) {
  const { x, head, hip, ankles, size, span, left, right } = body
  if (!head || head[1] < 0.04 || span > Math.min(width * 0.66, 0.39) || atEdge(left, width) || atEdge(right, width)) return SIGN.back
  if (x < width * 0.16 || x > width * 0.84) return SIGN.middle
  if (arms) return size < 0.036 ? SIGN.nearer : SIGN.good
  if (!hip || ankles.some(a => !a) || ankles.some(a => a[1] > 0.985)) return SIGN.back
  if (Math.max(...ankles.map(a => a[1])) - head[1] < 0.18 || size < 0.035) return SIGN.nearer
  return SIGN.good
}

function arm(joints, i, shoulder) {
  const wrist = point(joints, i)
  if (!wrist) return { height: 0, rise: null }
  const rise = shoulder[1] - wrist[1]
  const angle = Math.atan2(rise, Math.abs(shoulder[0] - wrist[0]))
  return { height: fixed(50 + 100 * angle / Math.PI, 0), rise }
}

// Match the last player before considering anybody new. The extra pose lets the model's order change without
// handing the game to the nearer centre of the picture or the first body it happened to see.
function match(bodies, last, at) {
  const dt = Math.min(0.12, (at - last.at) / 1000)
  let best = null
  let distance = Infinity
  for (const body of bodies) {
    const size = body.span / last.span
    if (size < 0.68 || size > 1.48) continue
    const far = Math.hypot(body.x - last.x, (body.y - last.y) * 0.6) / last.size
    if (far > 0.42 + 5 * dt) continue
    const score = far + Math.abs(Math.log(size))
    if (score < distance) { best = body; distance = score }
  }
  return best
}

export function createMoves({ arms = false } = {}) {
  const jumps = createJumps()
  let last = null
  let seenAt = -Infinity
  let oldWidth = null
  let base = null
  let learning = null
  let duck = false
  let jumpedAt = -Infinity
  let readyToRaise = false
  let inRest = false

  function relearn() {
    base = learning = null
    duck = false
    jumpedAt = -Infinity
    readyToRaise = false
    jumps.reset()
  }

  function armsJump(at, rise) {
    if (rise === null) {
      readyToRaise = false
      return false
    }
    if (rise <= -0.22) readyToRaise = true
    if (!readyToRaise || rise <= 0.04) return false
    readyToRaise = false
    return !duck && at - jumpedAt >= 650
  }

  function see({ at, width, bodies, dark = false, rest = false }) {
    if (at <= seenAt) return NONE
    seenAt = at
    if ((oldWidth !== null && Math.abs(width - oldWidth) > 0.15) || (last && at - last.at >= LOST_MS)) {
      last = null
      relearn()
    }
    if (rest && !inRest) relearn()
    inRest = rest
    oldWidth = width

    const people = dark ? [] : bodies.map(joints => upperBody(joints, arms, width)).filter(Boolean)
    const body = last ? match(people, last, at) : people.reduce((first, next) => {
      // Start with a person who fits, then prefer the foreground over somebody passing behind.
      const rank = item => (framing(item, width, arms) === SIGN.good ? 1 : 0) + item.span
      return !first || rank(next) > rank(first) ? next : first
    }, null)
    if (!body) {
      learning = null
      readyToRaise = false
      return dark ? { ...NONE, sign: SIGN.dark } : NONE
    }

    const before = last
    const sign = framing(body, width, arms)
    const { x, y, size, span, head, hip, tilt, joints } = body
    last = { x, y, size, span, at }
    const left = arm(joints, 15, body.left)
    const right = arm(joints, 16, body.right)
    if (sign !== SIGN.good) {
      learning = null
      readyToRaise = false
      return { ...NONE, sign }
    }

    const axis = hip ? hip[0] - x : tilt
    if (!base) {
      if (!learning || Math.abs(learning.y - y) > size * 0.10 || Math.abs(learning.x - x) > size * 0.15) {
        learning = { at, x, y, size, head: head[1], axis }
      }
      if (at - learning.at >= LEARN_MS) base = { ...learning, centre: learning.x }
    }

    const rise = left.rise === null || right.rise === null ? null : Math.min(left.rise, right.rise) / (base?.size ?? size)
    let low = 0
    let jump = false
    let side = 0
    let lean = 0
    let crouch = 0
    if (base) {
      const down = (y - base.y) / base.size
      const headDown = (head[1] - base.head) / base.size
      low = arms ? Math.min(down, headDown) : down
      duck = low >= (duck ? UP : DUCK)
      crouch = duck ? fixed(60 + (low - UP) * 100, 60) : fixed(low / DUCK * 59, 0, 59)
    }
    jump = arms ? armsJump(at, rise) : Boolean(jumps.see({ at, joints, duck }))
    if (base) {
      if (jump) jumpedAt = at
      side = fixed((base.x - x) / base.size * 100)
      lean = fixed((axis - base.axis) / base.size * 230)
      const settled = before && Math.abs(y - before.y) < base.size * 0.04 && Math.abs(x - before.x) < base.size * 0.04
      if (settled && !duck && !jump && !jumps.inAir() && at - jumpedAt >= 650 && Math.abs(low) < 0.16) {
        const drift = Math.min(0.04, (at - before.at) / 5_000)
        base.y = mix(base.y, y, drift)
        base.head = mix(base.head, head[1], drift)
        base.size = mix(base.size, size, drift)
        if (Math.abs(x - base.centre) < base.size * 0.28) base.x = mix(base.x, x, drift)
      }
    }
    return { sign, side, crouch, lean, left: left.height, right: right.height, jump }
  }

  return see
}

// The same held gesture counts once in this rest, even when it was raised before the TV asked.
export function createRestGesture() {
  let since = null
  let lastAt = -Infinity
  let sent = false
  return ({ at, rest, ready, left, right, sign }) => {
    if (!rest) sent = false
    if (at - lastAt > 250) since = null
    lastAt = at
    if (!rest || sign !== SIGN.good || left < 75 || right < 75) since = null
    else since ??= at
    if (sent || !ready || since === null || at - since < 1_000) return false
    sent = true
    return true
  }
}
