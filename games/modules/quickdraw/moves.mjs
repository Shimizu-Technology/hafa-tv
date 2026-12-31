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
    knee - hip > torso * 0.65 && foot - hip > torso * 1.35)
  const shoulders = [LEFT_SHOULDER, RIGHT_SHOULDER]
  const elbows = [LEFT_ELBOW, RIGHT_ELBOW]
  const wrists = [LEFT_HAND, RIGHT_HAND]
  const centre = (points[LEFT_SHOULDER][0] + points[RIGHT_SHOULDER][0]) / 2
  const horizontal = i => points[i] ? (points[i][0] - centre) / 125 : null
  const arms = wrists.map((joint, i) => ({
    wrist: high(joint), elbow: high(elbows[i]), handX: horizontal(joint), elbowX: horizontal(elbows[i]),
    shoulderX: horizontal(shoulders[i]),
  }))
  return {
    top: top[1], hip: hips?.[1], nose: joints[NOSE]?.[1], feet: [LEFT_FOOT, RIGHT_FOOT].map(i => joints[i]?.[1]),
    span, torso, stands, arms, joints,
  }
}

export function changedPlayer(a, b) {
  if (!a || !b || a.hip === undefined || b.hip === undefined) return false
  const size = b.torso / a.torso
  const width = b.span / Math.max(1, a.span)
  return (size < 0.73 && width < 0.76) || (size > 1.38 && width > 1.34)
}

const ARM_FIELDS = ['wrist', 'elbow', 'handX', 'elbowX']
const difference = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? a - b : null
const vertical = (now, rest, key) => {
  const d = difference(rest[key], now[key])
  return d === null ? null : d / rest.torso
}
const gap = pose => {
  const [a, b] = pose.arms
  return [a.wrist, b.wrist, a.handX, b.handX].every(Number.isFinite)
    ? Math.hypot(a.wrist - b.wrist, a.handX - b.handX) : null
}

export function calmPose(looks) {
  const median = values => {
    const good = values.filter(Number.isFinite).sort((a, b) => a - b)
    return good.length ? good[Math.floor(good.length / 2)] : null
  }
  const pose = looks.at(-1).pose
  const mid = key => median(looks.map(look => look.pose[key]))
  return {
    ...pose, top: mid('top'), hip: mid('hip'), nose: mid('nose'), torso: mid('torso'), span: mid('span'),
    feet: pose.feet.map((_, i) => median(looks.map(look => look.pose.feet[i]))),
    arms: pose.arms.map((arm, i) => ({
      ...arm, ...Object.fromEntries(ARM_FIELDS.map(key => [key, median(looks.map(look => look.pose.arms[i][key]))])),
    })),
  }
}

// Relative arms and vertical body travel distinguish a gesture from shifting your weight or stepping sideways.
export function motion(now, rest) {
  const changes = now.arms.flatMap((arm, i) => ARM_FIELDS.map(key => Math.abs(difference(arm[key], rest.arms[i][key]) ?? 0)))
  changes.push(...['top', 'hip', 'nose'].map(key => Math.abs(vertical(now, rest, key) ?? 0)))
  return changes.sort((a, b) => b - a)[1]
}

export function already(kind, way, pose) {
  if (pose.arms.some(arm => arm.wrist > 0.26 || (arm.wrist === null && arm.elbow > 0.09))) return true
  if (kind !== FISH && kind !== STRETCH) return false
  return pose.arms.some(arm => arm.handX !== null && arm.shoulderX * way > 0 && (arm.handX - arm.shoulderX) * way > 0.77 && Math.abs(arm.wrist ?? 2) < 0.64)
}

export function jumpedEarly(now, rest) {
  const lifts = now.arms.map((arm, i) => {
    const wrist = difference(arm.wrist, rest.arms[i].wrist)
    const elbow = difference(arm.elbow, rest.arms[i].elbow)
    return (wrist !== null && wrist >= 0.48 && (elbow ?? 0) >= 0.14) || (elbow ?? 0) >= 0.52
  })
  const top = vertical(now, rest, 'top')
  const nose = vertical(now, rest, 'nose')
  const hip = vertical(now, rest, 'hip')
  const close = difference(gap(rest), gap(now))
  const hands = now.arms.map((arm, i) => Math.abs(difference(arm.handX, rest.arms[i].handX) ?? 0))
  return lifts.some(Boolean) || (close >= 0.46 && hands.every(d => d >= 0.15)) ||
    (top <= -0.33 && nose <= -0.39) || (top >= 0.28 && hip >= 0.28)
}

function raised(arm, rest) {
  const wrist = difference(arm.wrist, rest.wrist)
  const elbow = difference(arm.elbow, rest.elbow)
  // An overhead wrist can leave the top of the picture. A risen elbow can carry that arm through the last part.
  if (wrist === null) return elbow === null ? null : Math.min(elbow / 0.32, (arm.elbow + 0.48) / 0.45)
  const corroboration = Math.max((elbow ?? 0) / 0.095, (0.72 - wrist) / 0.22)
  return Math.min(wrist / 0.31, (arm.wrist + 0.78) / 0.63, corroboration)
}

function point(arm, rest, way) {
  if (arm.handX === null || arm.wrist === null) {
    return rest.handX === null && arm.elbowX !== null && rest.elbowX !== null
      ? Math.min(0.7, (arm.elbowX - rest.elbowX) * way / 0.27) : null
  }
  return Math.min((arm.handX - (rest.handX ?? arm.shoulderX)) * way / 0.27, (arm.handX - arm.shoulderX) * way / 0.46,
    (1.02 - Math.abs(arm.wrist)) / 0.25)
}

// Progress reaches 1 at the judging line. Each gesture compares the current pose with this player's own calm pose.
export function progress(kind, way, pose, rest) {
  const { arms } = pose
  if (kind === HAND || kind === BOTH) {
    const lifts = arms.map((arm, i) => raised(arm, rest.arms[i]))
    return kind === BOTH ? both(...lifts) : lifts.some(Number.isFinite) ? max(lifts) : null
  }
  if (kind === CLAP) {
    const apart = gap(pose)
    const closed = difference(gap(rest), apart)
    if (closed === null) return null
    return Math.min(closed / 0.21, (1.12 - apart) / 0.64)
  }
  if (kind === FISH || kind === STRETCH) {
    const reaches = arms.map((arm, i) => point(arm, rest.arms[i], way))
    return reaches.some(Number.isFinite) ? max(reaches) : null
  }

  const top = vertical(pose, rest, 'top')
  if (kind === HOP) {
    const hip = vertical(pose, rest, 'hip')
    const feet = pose.feet.map((foot, i) => difference(rest.feet[i], foot)).filter(Number.isFinite)
    if (hip === null || feet.length === 0) return null
    return Math.min(top / 0.069, hip / 0.069, ...feet.map(foot => foot / rest.torso / 0.061))
  }
  const nose = vertical(pose, rest, 'nose')
  if (nose === null) return null
  const down = Math.min(-top / (rest.stands ? 0.095 : 0.062), -nose / 0.108)
  if (rest.stands || !rest.span || !pose.span || rest.top <= rest.nose) return down
  const sunk = 1 - (pose.top - pose.nose) / pose.span / ((rest.top - rest.nose) / rest.span)
  const near = pose.span / rest.span - 1
  return Math.max(down, Math.min(sunk / 0.3, near / 0.07))
}

// Hands that rest together have to open before they can clap. Both must leave the middle, so one bad wrist can't do it.
export function opensWider(now, rest) {
  const apart = gap(now)
  if (apart === null) return false
  const wide = gap(rest)
  if (apart < (wide === null ? 0.62 : wide + 0.12)) return false
  return now.arms.every((arm, i) => rest.arms[i].handX === null ||
    (arm.handX - rest.arms[i].handX) * Math.sign(arm.shoulderX) >= 0.06)
}

export function crossed(before, after) {
  if (!before || before.value >= 1 || after.value < 1) return null
  return before.at + (after.at - before.at) * (1 - before.value) / (after.value - before.value)
}

export function openedClap(closed, open) {
  // An actual short clap can reopen on the next picture, but a single bad wrist can't move both hands apart.
  return open.arms.every((arm, i) => {
    const away = Math.sign(arm.shoulderX)
    const moved = difference(arm.handX, closed.arms[i].handX)
    const level = difference(arm.wrist, closed.arms[i].wrist)
    return moved !== null && level !== null && moved * away >= 0.065 && Math.abs(level) < 0.31
  })
}

// If the link skips a pose, a clear second joint can corroborate the first one.
export function supported(kind, way, pose, rest) {
  if (kind === CLAP) {
    return pose.arms.every((arm, i) => {
      const toward = -Math.sign(arm.shoulderX)
      return (difference(arm.handX, rest.arms[i].handX) ?? 0) * toward >= 0.16
    })
  }
  if (kind === HAND || kind === BOTH) {
    const clear = pose.arms.map((arm, i) => {
      const base = rest.arms[i]
      return arm.wrist !== null && base.wrist !== null && raised(arm, base) >= 1 &&
        (difference(arm.elbow, base.elbow) ?? 0) >= 0.19
    })
    return kind === BOTH ? clear.every(Boolean) : clear.some(Boolean)
  }
  if (kind === FISH || kind === STRETCH) {
    return pose.arms.some((arm, i) => point(arm, rest.arms[i], way) >= 1 &&
      (difference(arm.elbowX, rest.arms[i].elbowX) ?? 0) * way >= 0.15)
  }
  return false
}
