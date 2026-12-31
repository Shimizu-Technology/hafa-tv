// The stage outline puts every body at much the same scale. Raw shoulder
// height is kept separately, since the stage slowly recentres a bent body.
import {
  LEFT_ELBOW, LEFT_HAND, LEFT_HIP, LEFT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND, RIGHT_HIP, RIGHT_SHOULDER,
} from '../../body/people.mjs'

export const [DUCK, FREEZE, POP, CATCH, SAVE, DODGE, FLAP, WIPE, CLAP, STAR, HOLD, SWING, WAVE, LEAN] = Array.from({ length: 14 }, (_, i) => i)
export const MOVES = ['Duck!', 'Freeze!', 'Pop!', 'Catch!', 'Save!', 'Dodge!', 'Flap!', 'Wipe!', 'Clap!', 'Star!', 'Hold!', 'Swing!', 'Wave!', 'Lean!']

export const CUE_MS = 1_000
export const WAKE_MS = 2_750
const GAP_MS = 390 // Two missed looks at 6/s are a gap, even if the server has the earlier pose.
const PAIR_MS = 55
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]

const mean = (a, b) => (a + b) / 2
const mid = (points, a, b) => points[a] && points[b] && [mean(points[a][0], points[b][0]), mean(points[a][1], points[b][1])]
const emptyArm = () => ({ low: -Infinity, high: Infinity, left: Infinity, right: -Infinity, topAt: 0, set: null })

export function fresh() {
  return { at: -Infinity, anchor: null, raw: null, before: [], span: 0, last: null, arms: ARMS.map(() => [emptyArm(), emptyArm()]),
    since: null, calm: [], stirred: false, eligible: false, progress: 0, hit: false }
}

function sample({ points, joints, at }) {
  const shoulders = mid(points, LEFT_SHOULDER, RIGHT_SHOULDER)
  const hips = mid(points, LEFT_HIP, RIGHT_HIP)
  const rawShoulders = mid(joints, LEFT_SHOULDER, RIGHT_SHOULDER)
  if (!shoulders || !rawShoulders) return null
  const rawHips = mid(joints, LEFT_HIP, RIGHT_HIP)
  const width = Math.abs(points[RIGHT_SHOULDER][0] - points[LEFT_SHOULDER][0])
  const torso = Math.max(48, hips ? Math.hypot(shoulders[0] - hips[0], shoulders[1] - hips[1]) : width * 1.55)
  const rawTorso = Math.max(7, rawHips ? Math.abs(rawHips[1] - rawShoulders[1]) : width * 0.20)
  const trunk = (shoulders[0] - (hips?.[0] ?? shoulders[0])) / torso
  const arms = ARMS.map(([s, e, h]) => {
    const p = points[h] ?? points[e]
    if (!p || !points[s]) return null
    // Use the visible elbow when a hand leaves the image. Never compare the
    // location of an elbow directly to a prior wrist.
    return { x: (p[0] - shoulders[0]) / torso, y: (p[1] - shoulders[1]) / torso, hand: Boolean(points[h]),
      elbow: points[e] && { x: (points[e][0] - shoulders[0]) / torso, y: (points[e][1] - shoulders[1]) / torso, hand: false } }
  })
  return { at, torso, rawTorso, shoulders, rawShoulders, trunk, arms }
}

function smooth(a, b) {
  if (!a || b.at - a.at > 220) return b
  const blend = (p, q) => q.map((n, i) => mean(p[i], n))
  return { ...b, rawShoulders: blend(a.rawShoulders, b.rawShoulders), shoulders: blend(a.shoulders, b.shoulders),
    trunk: mean(a.trunk, b.trunk), arms: b.arms.map((arm, i) => {
      const was = a.arms[i]
      return !arm || !was || was.hand !== arm.hand ? arm : { ...arm, x: mean(was.x, arm.x), y: mean(was.y, arm.y) }
    }) }
}

function steady(track, yes, at, ms = PAIR_MS, x = 0, y = 0) {
  const was = track.set
  if (!yes) track.set = null
  else if (!was || at - was.last > GAP_MS || Math.hypot(x - was.x, y - was.y) > 0.26) track.set = { at, last: at, x, y }
  else was.last = at
  return !!track.set && at - track.set.at >= ms
}

function freeze(lane, look, ms, base) {
  const { at } = look
  if (ms < WAKE_MS) {
    const moved = look.arms.some((arm, i) => {
      const before = base.arms[i]
      if (!arm || !before) return false
      const hands = arm.hand && before.hand
      const [a, b] = hands ? [arm, before] : [arm.elbow, before.elbow]
      return a && b && Math.hypot(a.x - b.x, a.y - b.y) > (hands ? 0.39 : 0.28)
    })
    lane.stirSince = moved ? lane.stirSince ?? at : null
    lane.stirred ||= lane.stirSince !== null && at - lane.stirSince >= PAIR_MS
    return false
  }
  if (ms < WAKE_MS + 1_480) return false
  lane.eligible = true
  const first = lane.calm[0] ?? look
  const armsMove = first.arms.some((arm, i) => {
    const now = look.arms[i]
    return arm && now && arm.hand === now.hand && Math.hypot(now.x - arm.x, now.y - arm.y) > 0.34
  })
  const bodyMoves = Math.abs(look.rawShoulders[1] - first.rawShoulders[1]) / first.rawTorso > 0.19 ||
    Math.abs(look.trunk - first.trunk) > 0.18
  if (armsMove || bodyMoves || !lane.calm.length) lane.calm = [look]
  return lane.stirred && at - lane.calm[0].at >= 740
}

function armMove(kind, lane, look, i, arm) {
  if (!arm) return false
  const track = lane.arms[i][arm.hand ? 0 : 1]
  const { at } = look
  const { x, y, hand } = arm
  const anchor = lane.anchor?.arms[i]
  const base = arm.hand ? anchor : anchor?.elbow ?? anchor
  const start = base?.hand === hand ? base : (track.first ??= arm)
  const rise = Math.max(start.y, Number.isFinite(track.low) ? track.low : start.y) - y
  const stretch = Math.abs(x) - Math.abs(start.x)
  const swept = Math.max(Math.abs(x - start.x), x - track.left, track.right - x)
  const toward = Math.abs(start.x) - Math.abs(x)
  const wentUp = y < track.high
  if (wentUp) { track.high = y; track.topAt = at }
  track.low = Math.max(track.low, y)
  track.left = Math.min(track.left, x)
  track.right = Math.max(track.right, x)
  const lift = hand ? 1 : 0.68
  const lowStart = Math.max(start.y, track.low)
  const startsLow = lowStart >= 0.43 * lift
  let yes
  switch (kind) {
    case POP: {
      const height = startsLow && y < 0.53 * lift ? rise / lift : 0
      if (height >= 0.18) lane.progress = Math.max(lane.progress, height >= 0.48 ? 3 : height >= 0.32 ? 2 : 1)
      yes = height >= 0.48
      break
    }
    case CATCH: // Scoop with a hand at the belly or higher.
      yes = startsLow && y >= -0.20 && y <= 0.61 * lift && rise >= 0.28 * lift && Math.abs(x) < 0.94
      return steady(track, yes, at, 170, x, y)
    case SAVE: // A palm out. An elbow moving out also works if the wrist is cropped.
      yes = startsLow && y <= 0.53 * lift && Math.abs(x) >= 0.43 && stretch >= 0.14 * lift
      break
    case FLAP:
      yes = y >= 0.18 * lift && y - track.high >= 0.27 * lift && at - track.topAt < 1_650 && track.high < 0.39 && Math.abs(x) > 0.37 &&
        track.low - track.high >= 0.47 * lift
      break
    case WIPE:
      yes = y >= -0.10 && y <= 0.47 * lift && swept >= 0.37 * lift && Math.abs(x - start.x) >= 0.20 * lift
      break
    case CLAP:
      yes = toward >= 0.155 * lift && Math.abs(x) <= (hand ? 0.50 : 0.49) && y > 0.18 * lift && y < 0.94
      break
    case STAR:
      yes = startsLow && y <= -0.24 * lift && rise >= 0.33 * lift && Math.abs(x) > 0.30
      break
    case HOLD:
      yes = startsLow && y < 0.48 * lift && y > -0.20 && rise >= 0.23 * lift && Math.abs(x) >= 0.42
      return steady(track, yes, at, 620, x, y)
    case SWING:
      yes = startsLow && y <= 0.54 * lift && rise >= 0.49 * lift && y > -0.48
      break
    case WAVE: {
      // Look for a return stroke high in the lane. A permanently raised arm
      // has neither a stroke nor a reversal.
      if (y > 0.23) { track.wave = null; return false }
      const wave = track.wave ??= { x, furthest: x, way: 0 }
      if (!wave.way && Math.abs(x - wave.x) > 0.18 * lift) wave.way = Math.sign(x - wave.x)
      if (wave.way && (x - wave.furthest) * wave.way > 0) wave.furthest = x
      return wave.way !== 0 && (wave.furthest - x) * wave.way >= 0.15 * lift
    }
    default:
      return false
  }
  // For gestures with a path, a second picture confirms a candidate even if
  // the hand is already on its way back from the apex.
  if (yes) track.again ??= at
  else if (at - (track.again ?? -Infinity) > 240) track.again = null
  return track.again != null && at - track.again >= PAIR_MS
}

export function lookAt(lane, place, kind, ms, way) {
  if (lane.hit || !place?.here || !place.points || !place.joints || place.seenAt <= lane.at) return
  const raw = sample({ ...place, at: place.seenAt })
  if (!raw) return
  if (raw.at - lane.at > GAP_MS) {
    lane.calm = []
    lane.since = null
    lane.span = 0
    lane.last = null
    lane.arms = ARMS.map(() => [emptyArm(), emptyArm()])
    lane.raw = null
    if (raw.at - lane.at > 900) {
      lane.anchor = null
      lane.before = []
      lane.stirred = false
      lane.stirSince = null
    }
  }
  const now = smooth(lane.raw, raw)
  Object.assign(lane, { at: now.at, raw })
  if (ms < CUE_MS) {
    lane.before.push(now)
    if (lane.before.length > 16) lane.before.shift()
    // The middle of the cue gives a natural body reference. One poor
    // detection right before the start cannot spoil the rest of the move.
    lane.anchor = lane.before[Math.floor(lane.before.length / 2)]
    return
  }
  const base = lane.anchor ??= now
  // Count coverage only with fresh evidence. One late glimpse cannot crack a coconut.
  const step = lane.last === null ? 0 : now.at - lane.last
  lane.last = now.at
  lane.span += Math.min(210, step)
  if (kind === FREEZE) {
    lane.hit = freeze(lane, now, ms, base)
    return
  }
  const needsArm = kind !== DUCK && kind !== DODGE && kind !== LEAN
  if (!needsArm || now.arms.some(Boolean)) lane.eligible = true
  if (kind === DUCK || kind === DODGE || kind === LEAN) {
    const down = (now.rawShoulders[1] - base.rawShoulders[1]) / base.rawTorso
    const tilt = now.trunk - base.trunk
    const shift = (now.shoulders[0] - base.shoulders[0]) / base.torso
    const yes = kind === DUCK ? down >= 0.105 : kind === LEAN ? tilt * way >= 0.095
      : tilt * way >= 0.13 || shift * way >= 0.19
    lane.since = yes ? lane.since ?? now.at : null
    lane.hit = lane.since !== null && now.at - lane.since >= PAIR_MS
  } else {
    lane.hit = now.arms.map((arm, i) => {
      const hit = armMove(kind, lane, now, i, arm)
      return kind === FLAP && arm?.hand ? armMove(kind, lane, now, i, arm.elbow) || hit : hit
    }).some(Boolean)
  }
}
