import {
  LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, NOSE,
  RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_KNEE, RIGHT_SHOULDER,
} from '../../body/body.mjs'

export const [HAND, BOTH, CLAP, DUCK, HOP, STRETCH, FISH, OPPOSITE] = Array.from({ length: 8 }, (_, i) => i)
export const DUELS = [HAND, BOTH, DUCK, CLAP, HOP, FISH, OPPOSITE]

const middle = (a, b) => a && b ? a.map((n, i) => (n + b[i]) / 2) : null
const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const max = values => Math.max(...values.filter(Number.isFinite), -Infinity)
const both = (a, b) => a === null || b === null ? null : Math.min(a, b)

export function readPose({ joints, points }) {
  if (!joints || !points) return null
  const top = middle(joints[LEFT_SHOULDER], joints[RIGHT_SHOULDER])
  const hips = middle(joints[LEFT_HIP], joints[RIGHT_HIP])
  if (!top || !points[LEFT_SHOULDER] || !points[RIGHT_SHOULDER]) return null
  const span = length(joints[LEFT_SHOULDER], joints[RIGHT_SHOULDER])
  const torso = Math.max(4, hips ? length(top, hips) : span * 1.4)
  const high = i => joints[i] ? (top[1] - joints[i][1]) / torso : null
  const legs = [[LEFT_HIP, LEFT_KNEE, LEFT_FOOT], [RIGHT_HIP, RIGHT_KNEE, RIGHT_FOOT]]
  const legHeights = legs.map(leg => leg.map(i => joints[i]?.[1]))
    .filter(leg => !leg.includes(undefined))
  const stands = legHeights.length > 0 && legHeights.every(([hip, knee, foot]) =>
    knee - hip > torso * 0.5 && foot - hip > torso * 1.35)
  const elbows = [LEFT_ELBOW, RIGHT_ELBOW]
  const wrists = [LEFT_HAND, RIGHT_HAND]
  const arms = wrists.map((joint, i) => {
    const wrist = high(joint)
    const elbow = high(elbows[i])
    if (wrist === null || elbow === null) return null
    const hand = points[joint]
    const bend = points[elbows[i]]
    if (!hand || !bend) return null
    const shoulder = points[i ? RIGHT_SHOULDER : LEFT_SHOULDER]
    const way = Math.sign(shoulder[0] - points[i ? LEFT_SHOULDER : RIGHT_SHOULDER][0])
    const out = (hand[0] - shoulder[0]) * way / 125
    const elbowOut = (bend[0] - shoulder[0]) * way / 125
    return { wrist, elbow, out, elbowOut }
  })
  const hands = wrists.map(i => points[i])
  return {
    top: top[1], hip: hips?.[1], nose: joints[NOSE]?.[1], feet: [LEFT_FOOT, RIGHT_FOOT].map(i => joints[i]?.[1]),
    span, torso, stands, arms, hands, joints,
    centre: (points[LEFT_SHOULDER][0] + points[RIGHT_SHOULDER][0]) / 2,
    leftArm: points[LEFT_SHOULDER][0] < points[RIGHT_SHOULDER][0] ? 0 : 1,
    down: arms.every(arm => arm && arm.wrist < -0.63 && arm.elbow < -0.13 && arm.out < 0.5),
  }
}

export function changedPlayer(a, b) {
  if (!a || !b || a.hip === undefined || b.hip === undefined) return false
  const size = b.torso / a.torso
  const width = b.span / Math.max(1, a.span)
  return (size < 0.73 && width < 0.76) || (size > 1.38 && width > 1.34)
}

// A quiet start has room for small camera tremors. Take the second largest displacement so one wild joint cannot
// release or reset it. Use fixed reference joints here so a slow wave can't move the reference along with itself.
export function motion(a, b) {
  const distance = a.joints.slice(0, LEFT_KNEE).flatMap((joint, i) =>
    joint && b.joints[i] ? [length(joint, b.joints[i]) / a.torso] : [])
  return distance.sort((x, y) => y - x)[1] ?? 0
}

function rise(before, after, torso) {
  return before === undefined || after === undefined ? null : (before - after) / torso
}

// Progress reaches 1 at the judging line. Missing joints produce null, never a low score or an instant crossing.
export function progress(kind, way, pose, rest) {
  const { arms, hands, torso } = pose
  const raised = arms.map(arm => arm && Math.min((arm.wrist + 0.7) / 1.02, (arm.elbow + 0.52) / 0.46))
  if (kind === HAND) return raised.some(Number.isFinite) ? max(raised) : null
  if (kind === BOTH) return both(...raised)
  if (kind === CLAP) {
    if (both(...raised) === null) return null
    return Math.min(...raised, (1.46 - length(...hands) / 125) / 0.94)
  }
  if (kind === FISH || kind === STRETCH) {
    const arm = arms[way < 0 ? pose.leftArm : 1 - pose.leftArm]
    return arm && Math.min(arm.out / 0.70, arm.elbowOut / 0.29, (0.70 - Math.abs(arm.wrist)) / 0.37)
  }

  const top = rise(rest.top, pose.top, torso)
  const head = rise(rest.nose, pose.nose, torso)
  const hip = rise(rest.hip, pose.hip, torso)
  if (kind === HOP) {
    const feet = pose.feet.map((foot, i) => rise(rest.feet[i], foot, torso))
    if (hip === null || feet.some(foot => foot === null)) return null
    return Math.min(top / 0.24, hip / 0.24, ...feet.map(foot => foot / 0.14))
  }
  // A seated bow can move the shoulders and head without moving the hips.
  if (head === null) return null
  return Math.min(-top / 0.23, -head / 0.26)
}

export function crossed(before, after) {
  if (!before || before.value >= 1 || after.value < 1) return null
  return before.at + (after.at - before.at) * (1 - before.value) / (after.value - before.value)
}

export function openedClap(closed, open) {
  // The next picture may already show open hands. Both wrists have to move apart while both elbows stay up.
  if (progress(BOTH, 0, open, open) < 1) return false
  return open.hands.every(([x], i) => {
    const away = i === open.leftArm ? -1 : 1
    return ((x - open.centre) - (closed.hands[i][0] - closed.centre)) * away >= 9
  })
}
