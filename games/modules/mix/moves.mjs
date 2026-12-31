// The stage outline puts every body at much the same scale. Raw shoulder
// height is kept separately, since the stage slowly recentres a bent body.
import {
  LEFT_ELBOW, LEFT_HAND, LEFT_HIP, LEFT_SHOULDER, NOSE, RIGHT_ELBOW, RIGHT_HAND, RIGHT_HIP, RIGHT_SHOULDER,
} from '../../body/people.mjs'

export const [DUCK, FREEZE, POP, CATCH, SAVE, DODGE, FLAP, WIPE, CLAP, STAR, HOLD, SWING, WAVE, LEAN] = Array.from({ length: 14 }, (_, i) => i)
export const MOVES = ['Duck!', 'Freeze!', 'Pop!', 'Catch!', 'Save!', 'Dodge!', 'Flap!', 'Wipe!', 'Clap!', 'Star!', 'Hold!', 'Swing!', 'Wave!', 'Lean!']

export const CUE_MS = 1_000
export const WAKE_MS = 2_750
const GAP_MS = 390 // Two missed looks at 6/s are a gap, even if the server has the earlier pose.
const PAIR_MS = 55
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]

const mean = (a, b) => (a + b) / 2
const average = (items, read) => items.reduce((sum, item) => sum + read(item), 0) / items.length
const mid = (points, a, b) => points[a] && points[b] && [mean(points[a][0], points[b][0]), mean(points[a][1], points[b][1])]
const emptyArm = () => ({ low: -Infinity, high: Infinity, left: Infinity, right: -Infinity, topAt: 0, set: null })

export function fresh() {
  return { at: -Infinity, anchor: null, raw: null, before: [], span: 0, last: null, arms: ARMS.map(() => [emptyArm(), emptyArm()]),
    since: null, hole: 0, lastMs: CUE_MS, calm: [], calmHands: [[], []], stirred: false, eligible: false, progress: 0, hit: false }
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
  return { at, torso, rawTorso, shoulders, rawShoulders, trunk, arms, nose: joints[NOSE]?.[1] ?? null, hip: rawHips?.[1] ?? null }
}

function smooth(a, b) {
  if (!a || b.at - a.at > 220) return b
  const blend = (p, q) => q.map((n, i) => mean(p[i], n))
  return { ...b, rawShoulders: blend(a.rawShoulders, b.rawShoulders), shoulders: blend(a.shoulders, b.shoulders),
    trunk: mean(a.trunk, b.trunk), hip: a.hip === null || b.hip === null ? b.hip : mean(a.hip, b.hip), nose: a.nose === null || b.nose === null ? b.nose : mean(a.nose, b.nose), arms: b.arms.map((arm, i) => {
      const was = a.arms[i]
      return !arm || !was || was.hand !== arm.hand ? arm : { ...arm, x: mean(was.x, arm.x), y: mean(was.y, arm.y) }
    }) }
}

function steady(track, yes, at, ms, x, y, radius = 0.26) {
  const was = track.set
  if (!yes) track.set = null
  else if (!was || at - was.last > GAP_MS || Math.hypot(x - was.x, y - was.y) > radius) track.set = { at, last: at, x, y }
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
      if (!a || !b) return false
      const shift = Math.hypot(a.x - b.x, a.y - b.y)
      const elbow = arm.elbow && before.elbow && Math.hypot(arm.elbow.x - before.elbow.x, arm.elbow.y - before.elbow.y)
      return hands ? shift > 0.39 || shift > 0.25 && elbow > 0.09 : shift > 0.22
    })
    // Swaying or bouncing also gets the crab’s attention.
    const motion = lane.motion ??= []
    motion.push(look)
    while (motion.length > 1 && at - motion[0].at > 205) motion.shift()
    const centre = read => average(motion, read)
    const now = [centre(one => one.shoulders[0]) / base.torso, centre(one => one.trunk),
      centre(one => (one.rawShoulders[1] + (one.hip ?? one.rawShoulders[1])) / 2) / base.rawTorso]
    lane.sway = now.map((n, i) => [Math.min(n, lane.sway?.[i][0] ?? n), Math.max(n, lane.sway?.[i][1] ?? n)])
    const body = lane.sway.some(([low, high], i) => high - low > [0.20, 0.115, 0.087][i])
    lane.stirSince = moved || body ? lane.stirSince ?? at : null
    lane.stirred ||= lane.stirSince !== null && at - lane.stirSince >= 85
    return false
  }
  if (ms < WAKE_MS + 1_320) return false
  lane.eligible = true
  lane.calm.push(look)
  while (lane.calm.length > 1 && at - lane.calm[1].at >= 880) lane.calm.shift()
  if (!lane.stirred || at - lane.calm[0].at < 880) return false

  const spread = values => Math.max(...values) - Math.min(...values)
  // Use short time bins so a fast stream with extra trembling does not need
  // perfect individual frames. A hop still moves the head, hips and shoulders together.
  const buckets = []
  for (const one of lane.calm) {
    const i = Math.floor((one.at - lane.calm[0].at) / 130)
    ;(buckets[i] ??= []).push(one)
  }
  const bins = buckets.filter(Boolean)
  const height = one => (2 * one.rawShoulders[1] + (one.hip ?? one.rawShoulders[1]) + (one.nose ?? one.rawShoulders[1])) / 4
  if (spread(bins.map(bin => average(bin, height))) > Math.max(1.13, base.rawTorso * 0.086)) return false
  if (spread(bins.map(bin => average(bin, one => one.trunk))) > 0.15 ||
      spread(bins.map(bin => average(bin, one => one.shoulders[0]))) / base.torso > 0.19) return false
  return [0, 1].every(i => [true, false].every(hand => {
    const present = bins.map(bin => bin.map(one => hand ? one.arms[i] : one.arms[i]?.elbow)
      .filter(arm => arm?.hand === hand)).filter(bin => bin.length > 0)
    const spreadOf = key => spread(present.map(bin => average(bin, arm => arm[key])))
    return present.length < 2 || Math.hypot(spreadOf('x'), spreadOf('y')) <= (hand ? 0.46 : 0.35)
  }))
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
  // A hand can start at any height. Compare it with the same joint during the cue.
  const rest = lane.calmHands[i][hand ? 0 : 1] ?? (lane.quick || kind === STAR || kind === HOLD ? base : null)
  const calm = rest?.hand === hand
  const went = calm ? Math.hypot(x - rest.x, y - rest.y) : 0
  const startsLow = lowStart >= 0.43 * lift
  let yes
  switch (kind) {
    case POP: {
      const height = startsLow && y < 0.53 * lift ? rise / lift : 0
      if (height >= 0.18) lane.progress = Math.max(lane.progress, height >= 0.48 ? 3 : height >= 0.32 ? 2 : 1)
      yes = height >= 0.48 || (went >= 0.30 * lift && y < 0.53 * lift)
      if (yes) lane.progress = 3
      break
    }
    case CATCH: // Scoop with a hand at the belly or higher.
      yes = y <= 0.70 * lift && Math.abs(x) < 1.1 && (startsLow && rise >= 0.24 * lift && y >= -0.20 || went >= 0.22 * lift && y >= -0.98)
      return steady(track, yes, at, 135, x, y)
    case SAVE: // A palm out. An elbow moving out also works if the wrist is cropped.
      yes = startsLow && y <= 0.53 * lift && Math.abs(x) >= 0.43 && stretch >= 0.14 * lift ||
        y <= 0.80 * lift && went >= 0.27 * lift && (y <= 0.48 * lift || stretch >= 0.25 * lift)
      break
    case FLAP:
      // Chicken wings can move at the elbows while the wrists stay in front.
      yes = !hand && y - track.high >= 0.20 && at - track.topAt < 1_450 &&
        track.high < 0.44 && Math.abs(x) > 0.35
      yes ||= calm && start.y < 0.05 && y - start.y >= 0.36 * lift && Math.abs(x) >= 0.34
      yes ||= y >= 0.18 * lift && y - track.high >= 0.27 * lift && at - track.topAt < 1_650 && track.high < 0.39 && Math.abs(x) > 0.37 &&
        track.low - track.high >= 0.47 * lift
      break
    case WIPE:
      yes = y >= -0.10 && y <= 0.47 * lift && swept >= 0.37 * lift && Math.abs(x - start.x) >= 0.20 * lift ||
        calm && y >= -0.91 && y <= 0.62 * lift && track.right - track.left >= 0.21 * lift && went >= 0.15
      break
    case CLAP:
      yes = toward >= 0.205 * lift && Math.abs(x) <= (hand ? 0.50 : 0.49) && y > 0.18 * lift && y < 0.94
      break
    case STAR:
      yes = startsLow && y <= -0.24 * lift && rise >= 0.33 * lift && Math.abs(x) > 0.30 ||
        went >= (hand ? 0.18 : 0.155) && (y <= -0.15 * lift && Math.abs(x) > 0.30 || y <= 0.37 * lift && Math.abs(x) >= 0.84 * lift)
      break
    case HOLD:
      yes = startsLow && y < 0.48 * lift && y > -0.20 && rise >= 0.23 * lift && Math.abs(x) >= 0.42 ||
        went >= (hand ? 0.17 : 0.145) && y < 0.72 * lift && y > -0.96
      return steady(track, yes, at, 460, x, y, 0.18)
    case SWING:
      yes = startsLow && y <= 0.54 * lift && rise >= 0.49 * lift && y > -0.48 ||
        calm && y <= 0.87 * lift && (rise >= 0.195 * lift || swept >= 0.35 * lift && went >= 0.27 * lift) ||
        calm && y >= 0.13 && y <= 0.88 * lift && y - start.y >= 0.30 * lift
      break
    case WAVE: {
      // Look for a return stroke high in the lane. A permanently raised arm
      // has neither a stroke nor a reversal.
      if (y > 0.47) { track.wave = null; return false }
      if (!track.wave || at - track.wave.at > 1_380) track.wave = { x, furthest: x, way: 0, at }
      const wave = track.wave
      if (!wave.way && Math.abs(x - wave.x) > 0.088 * lift) wave.way = Math.sign(x - wave.x)
      if (wave.way && (x - wave.furthest) * wave.way > 0) wave.furthest = x
      return wave.way !== 0 && (wave.furthest - x) * wave.way >= 0.068 * lift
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

// Closing the distance between the hands works at any height.
function together({ arms: [a, b], at }, lane) {
  if (!a?.hand || !b?.hand) return false
  const gap = Math.hypot(a.x - b.x, a.y - b.y)
  if (!lane.clap || at - lane.clap.at > 1_400 || gap > lane.clap.gap) lane.clap = { gap, at }
  return gap <= 0.42 && lane.clap.gap - gap >= 0.27
}

// A quiet stretch provides a reference even when the wrist starts high.
function rested(before, i, hand) {
  const seen = before.map(look => hand ? look.arms[i] : look.arms[i]?.elbow).filter(arm => arm?.hand === hand)
  const spread = k => Math.max(...seen.map(arm => arm[k])) - Math.min(...seen.map(arm => arm[k]))
  const middle = k => average(seen, arm => arm[k])
  return seen.length >= 2 && spread('x') < 0.30 && spread('y') < 0.30
    ? { hand, x: middle('x'), y: middle('y') } : null
}

export function lookAt(lane, place, kind, ms, way) {
  if (lane.hit || !place?.here || !place.points || !place.joints || place.seenAt <= lane.at) return
  const raw = sample({ ...place, at: place.seenAt })
  if (!raw) return
  const activeGap = ms >= CUE_MS ? ms - Math.max(CUE_MS, lane.lastMs) : 0
  lane.hole = Math.max(lane.hole, activeGap)
  // Sparse cameras can miss two packets during an otherwise good quiet beat.
  if (raw.at - lane.at > (kind === FREEZE ? 610 : GAP_MS)) {
    lane.calm = []
    lane.since = null
    lane.span = 0
    lane.last = null
    lane.arms = ARMS.map(() => [emptyArm(), emptyArm()])
    lane.clap = null
    lane.raw = null
    if (raw.at - lane.at > 900) {
      lane.anchor = null
      lane.before = []
      lane.stirred = false
      lane.stirSince = null
      lane.sway = null
      lane.motion = null
      lane.calmHands = [[], []]
    }
  }
  const now = smooth(lane.raw, raw)
  Object.assign(lane, { at: now.at, raw })
  if (ms < CUE_MS) {
    lane.before.push(now)
    if (lane.before.length > 36) lane.before.shift()
    // Use the early cue frames to capture posture before the player reacts.
    const early = lane.before.filter(look => look.at - lane.before[0].at <= 550)
    const middle = early[Math.floor(early.length / 2)]
    const nose = early.filter(look => look.nose !== null)
    lane.anchor = { ...middle, shoulders: [0, 1].map(i => average(early, look => look.shoulders[i])),
      rawShoulders: [0, 1].map(i => average(early, look => look.rawShoulders[i])),
      trunk: average(early, look => look.trunk), nose: nose.length ? average(nose, look => look.nose) : null }
    const quiet = early.slice(-Math.ceil(early.length * 0.67))
    lane.calmHands = [0, 1].map(i => [rested(quiet, i, true), rested(quiet, i, false)])
    return
  }
  const base = lane.anchor ??= now
  lane.lastMs = ms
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
    const nod = now.nose === null || base.nose === null ? 0 : (now.nose - base.nose) / base.rawTorso
    const yes = kind === DUCK ? down >= 0.103 || nod >= 0.135 || down >= 0.055 && nod >= 0.091 : kind === LEAN ? tilt * way >= 0.135 || tilt * way >= 0.060 && shift * way >= 0.12
      : tilt * way >= 0.13 || shift * way >= 0.19
    lane.since = yes ? lane.since ?? now.at : null
    lane.hit = lane.since !== null && now.at - lane.since >= (kind === DUCK ? 90 : 115)
  } else {
    lane.hit = kind === CLAP && together(now, lane) || now.arms.map((arm, i) => {
      const hit = armMove(kind, lane, now, i, arm)
      const elbowHelps = kind === FLAP || kind === HOLD || kind === STAR
      return elbowHelps && arm?.hand ? armMove(kind, lane, now, i, arm.elbow) || hit : hit
    }).some(Boolean)
  }
}
