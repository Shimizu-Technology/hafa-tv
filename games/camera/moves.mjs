// A look from the model, in; a Pier Run pose and maybe one jump, out. All x and y are in picture heights.
// MediaPipe names joints from the player's side. Facing either lens, their right is at the small x.
import { createJumps, RULES } from './jump.mjs'
import { createSign } from './signs.mjs'

export const SIGN = Object.freeze({ good: 0, back: 1, nearer: 2, middle: 3, nobody: 4, dark: 5 })
const NONE = { sign: SIGN.nobody, side: 0, crouch: 0, lean: 0, left: 0, right: 0, jump: false }
const LOST_MS = 1_200
const KEEP_POSE_MS = 400
const KEEP_WRIST_MS = 200
const LEARN_MS = 450
const RELEARN_MS = 950
const DUCK = 0.22
const UP = 0.12

const mean = (a, b) => (a + b) / 2
const mix = (from, to, by) => from + (to - from) * by
const fixed = (value, lo = -100, hi = 100) => Math.round(Math.max(lo, Math.min(hi, value)))
const point = (joints, i, seen = RULES.seen) => {
  const entry = joints[i]
  return entry?.length === 3 && entry.every(Number.isFinite) && entry[2] >= seen ? entry : null
}
const atSide = ([x], width) => x < 0.032 || x > width - 0.032
const atEdge = (joint, width) => atSide(joint, width) || joint[1] < 0.015 || joint[1] > 0.985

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
  const ankles = [point(joints, 27, RULES.feetSeen), point(joints, 28, RULES.feetSeen)]
  return { joints, x, y, head, hip, size, span, ankles, left, right, tilt: right[1] - left[1] }
}

function framing(body, width, arms, base, up) {
  const { head, hip, ankles, size, span, left, right } = body
  const shoulders = [left, right]
  if (span > Math.min(width * 0.66, 0.39) || shoulders.some(([x, y]) => x < 0 || x > width || y > 0.985)) return SIGN.back
  if (shoulders.some(joint => atSide(joint, width))) return SIGN.middle
  if (!up && (!head || head[1] < 0.04 || left[1] < 0.015 || right[1] < 0.015)) return SIGN.back
  if (!arms && (!hip || ankles.some(a => !a) || ankles.some(a => a[1] > 0.985))) return SIGN.back
  return (base?.size ?? size) < (arms ? 0.036 : 0.046) ? SIGN.nearer : SIGN.good
}

function arm(joints, i, shoulder, at, previous) {
  const wrist = point(joints, i)
  if (!wrist) return at - (previous?.at ?? -Infinity) < KEEP_WRIST_MS ? previous : { height: 0, rise: null, at }
  const rise = shoulder[1] - wrist[1]
  const angle = Math.atan2(rise, Math.abs(shoulder[0] - wrist[0]))
  return { height: fixed(50 + 100 * angle / Math.PI, 0), rise, at }
}

// Positions and scale together stop a crossing body from winning merely by being near the last x.
function match(bodies, last, at) {
  const dt = Math.min(0.05, (at - last.at) / 1000)
  let best = null
  let distance = 0.47 + 5 * dt
  for (const body of bodies) {
    const scale = Math.abs(Math.log(body.span / last.span))
    const far = Math.hypot(body.x - last.x, (body.y - last.y) * 0.54) / last.size
    const score = far + 2 * scale
    if (scale < 0.28 && score < distance) { best = body; distance = score }
  }
  return best
}

const describe = ({ x, y, size, span, head, hip, ankles, tilt }, at) => ({
  at, x, y, size, span, head: head?.[1] ?? null, hip: hip?.[1] ?? null,
  floor: ankles.every(Boolean) ? mean(ankles[0][1], ankles[1][1]) : null,
  axis: hip ? hip[0] - x : tilt,
})

function stance(looks) {
  const centre = key => {
    const ordered = looks.map(look => look[key]).filter(Number.isFinite).sort((a, b) => a - b)
    return ordered.length ? ordered[Math.floor(ordered.length / 2)] : null
  }
  const x = centre('x')
  return { x, centre: x, y: centre('y'), head: centre('head'), hip: centre('hip'),
    floor: centre('floor'), axis: centre('axis'), size: centre('size'), span: centre('span') }
}

function changedHeight(look, base) {
  const scale = look.span / base.span
  if (scale < 0.82 || scale > 1.2) return true
  if (Math.abs(look.y - base.y) < base.size * 0.24) return false
  if (look.floor !== null && base.floor !== null && Math.abs(look.floor - base.floor) > base.size * 0.18) return true
  if ([look.head, look.hip, base.head, base.hip].some(value => value === null)) return false
  const headToHip = (look.hip - look.head) / (base.hip - base.head)
  // A deep bow puts the head much further down than the hips. A shorter standing person brings both down.
  const hipsMoved = Math.abs(look.hip - base.hip) > base.size * 0.20
  return hipsMoved && (headToHip < 0.80 || headToHip > 1.23)
}

function inStance(look, first) {
  if (!first || Math.abs(Math.log(look.span / first.span)) > 0.15) return true
  const down = (look.y - first.y) / first.size
  if (look.floor === null || first.floor === null) return true
  const floor = (look.floor - first.floor) / first.size
  // A rise with both ankles, or a dip above a fixed floor, doesn't teach a new standing height.
  return !(down < -0.09 && floor < -0.09) && (down < 0.19 || floor > 0.18)
}

export function createMoves({ arms = false } = {}) {
  const jumps = createJumps()
  const heading = () => createSign({ holdMs: 300, initial: SIGN.good })
  let framingSign = heading()
  let last = null
  let pose = NONE
  let seenAt = -Infinity
  let oldWidth = null
  let base = null
  let learningOrigin = null
  let learning = []
  let newStance = []
  let candidate = null
  let duck = false
  let jumpedAt = -Infinity
  let readyToRaise = false
  let inRest = false
  let wrists = []

  function relearn() {
    base = null
    learningOrigin = null
    learning = []
    newStance = []
    candidate = null
    duck = false
    jumpedAt = -Infinity
    readyToRaise = false
    wrists = []
    framingSign = heading()
    jumps.reset()
  }

  function armsJump(at, rise) {
    if (rise === null) {
      readyToRaise = false
      return false
    }
    if (rise <= -0.22) readyToRaise = true
    if (!readyToRaise || rise <= 0.04 || duck || at - jumpedAt < 650) return false
    readyToRaise = false
    return true
  }

  function choose(people, width, at, rest) {
    const rank = body => body.span / (1 + 5 * Math.abs(body.x / width - 0.5))
    const first = people.reduce((best, body) => !best || rank(body) > rank(best) ? body : best, null)
    if (!last || at - last.at >= LOST_MS || (rest && !inRest)) {
      if (first || rest !== inRest || last) relearn()
      last = null
      return first
    }
    const same = match(people, last, at)
    const better = rest && first && same && first !== same && rank(first) > 1.12 * rank(same)
    if ((same && !better) || !first) {
      candidate = null
      return same
    }
    const next = describe(first, at)
    const since = candidate && match([first], candidate, at) ? candidate.since : at
    candidate = { ...next, since }
    if (at - since >= (better ? KEEP_POSE_MS : RELEARN_MS)) {
      relearn()
      last = null
      return first
    }
    return same
  }

  function see({ at, width, bodies, dark = false, rest = false }) {
    if (at <= seenAt) return NONE
    seenAt = at
    if (oldWidth !== null && Math.abs(width - oldWidth) > 0.15) {
      last = null
      relearn()
    }
    oldWidth = width
    const people = dark ? [] : bodies.map(joints => upperBody(joints, arms, width)).filter(Boolean)
    const body = choose(people, width, at, rest)
    inRest = rest
    if (!body) {
      framingSign.see(framingSign.shown(), at)
      if (dark) return { ...NONE, sign: SIGN.dark }
      return last && at - last.at < KEEP_POSE_MS ? { ...pose, sign: SIGN.nobody, jump: false } : NONE
    }

    const before = last
    const look = last = describe(body, at)
    const { x, y, head, size, axis } = look
    const { joints, left, right } = body
    wrists = [arm(joints, 15, left, at, wrists[0]), arm(joints, 16, right, at, wrists[1])]
    const [a, b] = wrists
    const rise = a.rise === null || b.rise === null ? null : Math.min(a.rise, b.rise) / (base?.size ?? size)
    const verticalSpeed = before ? (y - before.y) / size * 1_000 / (at - before.at) : 0
    const quiet = Math.abs(verticalSpeed) < 1.4

    if (!base && quiet && inStance(look, learningOrigin)) {
      learningOrigin ??= look
      learning = learning.filter(sample => at - sample.at <= 750)
      learning.push(look)
      if (at - learning[0].at >= LEARN_MS) base = stance(learning)
    }
    if (base && quiet && !jumps.inAir() && at - jumpedAt >= 650 && changedHeight(look, base)) {
      newStance.push(look)
      if (at - newStance[0].at >= RELEARN_MS) {
        const next = stance(newStance)
        relearn()
        base = next
      }
    } else newStance = []

    const middle = base ?? learning[0] ?? learningOrigin ?? look
    const down = (y - middle.y) / middle.size
    const headDown = head !== null && middle.head !== null ? (head - middle.head) / middle.size : down
    // A bow leads with the head, while a squat lowers both landmarks at about the same speed.
    const low = arms ? Math.max(Math.min(down, headDown), Math.min(2.05 * down, 0.74 * headDown)) : down
    duck = low >= (duck ? UP : DUCK)
    const crouch = duck ? fixed(60 + (low - UP) * 100, 60) : fixed(low / DUCK * 59, 0, 59)
    const jump = arms ? armsJump(at, rise) : Boolean(jumps.see({ at, joints, duck: Boolean(learningOrigin || base) && duck }))
    if (jump) jumpedAt = at
    const inAir = jumps.inAir() || at - jumpedAt < (arms ? 650 : 220)
    const side = fixed((middle.x - x) / middle.size * 100)
    const lean = fixed((axis - middle.axis) / middle.size * 230)

    if (base && before && quiet && !duck && !inAir && !newStance.length && Math.abs(low) < 0.16) {
      const drift = Math.min(0.04, (at - before.at) / 5_000)
      base.y = mix(base.y, y, drift)
      if (head !== null && base.head !== null) base.head = mix(base.head, head, drift)
      base.size = mix(base.size, size, drift)
      if (Math.abs(x - base.centre) < base.size * 0.28) base.x = mix(base.x, x, drift)
    }

    const sign = framingSign.see(framing(body, width, arms, base, inAir || verticalSpeed < -1.4), at)
    pose = { sign, side, crouch, lean, left: a.height, right: b.height, jump }
    return pose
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
    if (!rest || sign === SIGN.nobody || sign === SIGN.dark || left < 75 || right < 75) since = null
    else since ??= at
    if (sent || !ready || since === null || at - since < 1_000) return false
    sent = true
    return true
  }
}
