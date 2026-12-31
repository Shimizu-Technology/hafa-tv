// The stage outline puts every body at much the same scale. Raw shoulder
// height is kept separately, since the stage slowly recentres a bent body.
import {
  LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_SHOULDER, NOSE, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_SHOULDER,
} from '../../body/people.mjs'

export const [DUCK, FREEZE, POP, CATCH, SAVE, DODGE, FLAP, WIPE, CLAP, STAR, HOLD, SWING, WAVE, LEAN] = Array.from({ length: 14 }, (_, i) => i)
export const MOVES = ['Duck!', 'Freeze!', 'Pop!', 'Catch!', 'Save!', 'Dodge!', 'Flap!', 'Wipe!', 'Clap!', 'Star!', 'Hold!', 'Swing!', 'Wave!', 'Lean!']

export const CUE_MS = 1_000
export const WAKE_MS = 2_750
const GAP_MS = 390 // Two missed looks at 6/s are a gap, even if the server has the earlier pose.
const PAIR_MS = 55
const QUIET_MS = 1_015
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]

const mean = (a, b) => (a + b) / 2
const average = (items, read) => items.reduce((sum, item) => sum + read(item), 0) / items.length
const mid = (points, a, b) => points[a] && points[b] && [mean(points[a][0], points[b][0]), mean(points[a][1], points[b][1])]
const emptyArm = () => ({ low: -Infinity, high: Infinity, left: Infinity, right: -Infinity, topAt: 0, set: null })

export function fresh() {
  return { at: -Infinity, anchor: null, raw: null, before: [], span: 0, last: null, arms: ARMS.map(() => [emptyArm(), emptyArm()]),
    since: null, hole: 0, lastMs: CUE_MS, calm: [], calmHands: [[], []], eligible: false, progress: 0, hit: false }
}

function sample({ points, joints, at, jumped }, scale) {
  const shoulders = mid(points, LEFT_SHOULDER, RIGHT_SHOULDER)
  const hips = mid(points, LEFT_HIP, RIGHT_HIP)
  const rawShoulders = mid(joints, LEFT_SHOULDER, RIGHT_SHOULDER)
  if (!shoulders || !rawShoulders) return null
  const rawHips = mid(joints, LEFT_HIP, RIGHT_HIP)
  const feet = mid(joints, LEFT_FOOT, RIGHT_FOOT)
  const width = Math.abs(points[RIGHT_SHOULDER][0] - points[LEFT_SHOULDER][0])
  const torso = Math.max(48, hips ? Math.hypot(shoulders[0] - hips[0], shoulders[1] - hips[1]) : width * 1.55)
  const rawTorso = Math.max(7, rawHips ? Math.abs(rawHips[1] - rawShoulders[1]) : width * 0.20)
  const trunk = (shoulders[0] - (hips?.[0] ?? shoulders[0])) / torso
  const unit = scale ?? torso
  const arms = ARMS.map(([s, e, h]) => {
    const p = points[h] ?? points[e]
    if (!p || !points[s]) return null
    // Use the visible elbow when a hand leaves the image. Never compare the
    // location of an elbow directly to a prior wrist.
    return { x: (p[0] - shoulders[0]) / unit, y: (p[1] - shoulders[1]) / unit, hand: Boolean(points[h]),
      elbow: points[e] && { x: (points[e][0] - shoulders[0]) / unit, y: (points[e][1] - shoulders[1]) / unit, hand: false } }
  })
  return { at, torso, rawTorso, shoulders, rawShoulders, trunk, arms, jumped, nose: joints[NOSE]?.[1] ?? null, headX: joints[NOSE]?.[0] ?? null, hip: rawHips?.[1] ?? null, feet: feet?.[1] ?? null }
}

function smooth(a, b) {
  if (!a || b.at - a.at > 220) return b
  const blend = (p, q) => q.map((n, i) => mean(p[i], n))
  return { ...b, rawShoulders: blend(a.rawShoulders, b.rawShoulders), shoulders: blend(a.shoulders, b.shoulders),
    trunk: mean(a.trunk, b.trunk),
    headX: a.headX === null || b.headX === null ? b.headX : mean(a.headX, b.headX), hip: a.hip === null || b.hip === null ? b.hip : mean(a.hip, b.hip), nose: a.nose === null || b.nose === null ? b.nose : mean(a.nose, b.nose), arms: b.arms.map((arm, i) => {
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

const height = one => (2 * one.rawShoulders[1] + (one.hip ?? one.rawShoulders[1]) + (one.nose ?? one.rawShoulders[1])) / 4

function timeBins(looks) {
  const buckets = []
  for (const look of looks) {
    const i = Math.floor((look.at - looks[0].at) / 145)
    ;(buckets[i] ??= []).push(look)
  }
  return buckets.filter(Boolean)
}

const spanOf = values => values.length < 2 ? 0 : Math.max(...values) - Math.min(...values)

function stillness(bins, base, trim = false) {
  const range = values => {
    if (!trim || values.length < 7) return spanOf(values)
    values.sort((a, b) => a - b)
    return values.at(-2) - values[1]
  }
  const body = [
    range(bins.map(bin => average(bin, height))) / base.rawTorso,
    range(bins.map(bin => average(bin, one => one.trunk))),
    range(bins.map(bin => average(bin, one => one.shoulders[0]))) / base.torso,
  ]
  const arms = ARMS.flatMap((_, i) => [true, false].map(hand => {
    const present = bins.map(bin => bin.map(one => hand ? one.arms[i] : one.arms[i]?.elbow)
      .filter(arm => arm?.hand === hand)).filter(bin => bin.length > 0)
    const axis = key => range(present.map(bin => average(bin, arm => arm[key])))
    return Math.hypot(axis('x'), axis('y'))
  }))
  return [...body, ...arms]
}

function freeze(lane, look, ms, base) {
  if (ms < WAKE_MS + 90) {
    // The crab needs to see movement first. Keep the real joint travel for
    // comparison with the quiet beat, since a shaky camera jitters in both.
    ;(lane.wiggles ??= []).push(look)
    return false
  }
  if (ms < WAKE_MS + 1_065) return false
  lane.eligible = true
  const { at } = look
  lane.calm.push(look)
  while (lane.calm.length > 1 && at - lane.calm[1].at >= QUIET_MS) lane.calm.shift()
  if (!lane.wiggles?.length || at - lane.calm[0].at < QUIET_MS || lane.calm.some(one => one.jumped)) return false

  const quiet = stillness(timeBins(lane.calm), base)
  const limits = [Math.max(0.96 / base.rawTorso, 0.075), 0.15, 0.19, 0.46, 0.35, 0.46, 0.35]
  if (quiet.some((n, i) => n > limits[i])) return false
  const feet = lane.calm.filter(one => one.feet !== null)
  if (feet.length >= 4 && spanOf(feet.map(one => one.feet)) > 1.35 && spanOf(feet.map(height)) > 0.91) {
    const bodyCentre = average(feet, height), footCentre = average(feet, one => one.feet)
    const sway = feet.map(one => [height(one) - bodyCentre, one.feet - footCentre])
    const shared = average(sway, ([body, foot]) => body * foot)
    const strength = Math.sqrt(average(sway, ([body]) => body ** 2) * average(sway, ([, foot]) => foot ** 2))
    if (shared > strength * 0.45) return false
  }

  // A bounce, sway or a free arm can catch its attention. The change must
  // exceed both a small visible distance and the noise during the hold.
  if (!lane.wiggleRange) {
    const prep = timeBins(lane.wiggles)
    lane.wiggleRange = stillness(prep, base, true)
    const heads = prep.map(bin => bin.filter(one => one.headX !== null)).filter(bin => bin.length > 0)
    lane.headTravel = spanOf(heads.map(bin => average(bin, one => one.headX))) * 1.3 / base.rawTorso
  }
  const prepSpan = lane.wiggles.at(-1).at - lane.wiggles[0].at
  const sparse = prepSpan > 0 && (lane.wiggles.length - 1) * 110 < prepSpan
  // A few looks are less likely to land near the peak of a small sway or clap.
  const floor = sparse ? [0.057, 0.112, 0.15, 0.215, 0.189, 0.215, 0.189]
    : [0.064, 0.126, 0.172, 0.245, 0.221, 0.245, 0.221]
  const contrast = [0.028, 0.045, 0.07, 0.09, 0.07, 0.09, 0.07]
  const large = index => lane.wiggleRange[index] > Math.max(floor[index], quiet[index] * 1.34 + contrast[index])
  if (large(0) || large(1) && lane.wiggleRange[2] > 0.097 || large(2) && lane.wiggleRange[1] > 0.088) return true
  if (lane.headTravel > 0.28 && lane.wiggleRange[1] > Math.max(0.10, quiet[1] * 1.25 + 0.04)) return true
  return ARMS.some((_, i) => {
    const wrist = i * 2 + 3
    if (large(wrist) && lane.wiggleRange[wrist + 1] > (sparse ? 0.125 : 0.155)) return true
    return large(wrist + 1) && (lane.wiggleRange[wrist] > (sparse ? 0.22 : 0.27) || !lane.wiggles.some(one => one.arms[i]?.hand))
  })
}

function armMove(kind, lane, look, i, arm) {
  if (!arm) return false
  const track = lane.arms[i][arm.hand ? 0 : 1]
  const { at } = look
  const { x, y, hand } = arm
  const seen = track.recent ??= []
  seen.push({ x, y, at })
  while (seen.length > 1 && at - seen[0].at > 230) seen.shift()
  const heldX = average(seen, one => one.x), heldY = average(seen, one => one.y)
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
  const went = calm ? Math.hypot(heldX - rest.x, heldY - rest.y) : 0
  const changedHeight = calm && Math.abs(heldY - rest.y)
  const highStart = start.y < -0.45 * lift
  // A lifted arm can start the next move from there. Require a clear change
  // across nearby looks, since a raised wrist accentuates camera jitter.
  const veryHigh = anchor?.hand && anchor.y < -0.76
  const leftHighPose = !(highStart || veryHigh) || went >= (hand ? 0.25 : 0.22) && seen.length >= 2
  const habitual = lane.sideways?.[i]
  const wrist = hand ? { x: heldX, y: heldY } : look.arms[i]
  const stillWaving = habitual && wrist?.y >= habitual.lowY - 0.20 && wrist.y <= habitual.highY + 0.19 &&
    wrist.x >= habitual.lowX - 0.26 && wrist.x <= habitual.highX + 0.26
  const startsLow = lowStart >= 0.43 * lift
  let yes
  if ((!leftHighPose || stillWaving) && kind !== WAVE && kind !== WIPE && kind !== CLAP) return false
  switch (kind) {
    case POP: {
      const height = startsLow && y < 0.53 * lift ? rise / lift : 0
      if (height >= 0.18) lane.progress = Math.max(lane.progress, height >= 0.48 ? 3 : height >= 0.32 ? 2 : 1)
      yes = height >= 0.48 || (went >= 0.30 * lift && changedHeight >= 0.17 * lift && y < 0.53 * lift)
      if (yes) lane.progress = 3
      break
    }
    case CATCH: // Scoop with a hand at the belly or higher.
      yes = y <= 0.70 * lift && Math.abs(x) < 1.1 && (startsLow && rise >= 0.24 * lift && y >= -0.20 || went >= 0.22 * lift && y >= -0.98 && (changedHeight >= 0.12 * lift || Math.abs(x) < 0.49))
      return steady(track, yes, at, 135, x, y)
    case SAVE: // A palm out. An elbow moving out also works if the wrist is cropped.
      yes = startsLow && y <= 0.53 * lift && Math.abs(x) >= 0.43 && stretch >= 0.14 * lift ||
        y <= 0.80 * lift && went >= 0.23 * lift && (changedHeight >= 0.16 * lift || stretch >= 0.25 * lift && y >= 0.03)
      break
    case FLAP:
      // Chicken wings can move at the elbows while the wrists stay in front.
      yes = !hand && y - track.high >= (habitual ? 0.34 : 0.22) && y >= -0.06 && at - track.topAt < 1_450 &&
        track.high < 0.44 && Math.abs(x) > 0.35
      yes ||= calm && start.y < 0.05 && y >= -0.045 && y - start.y >= (habitual ? 0.46 : 0.36) * lift && Math.abs(x) >= 0.34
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
        went >= (hand ? 0.18 : 0.155) && (y <= -0.25 * lift && Math.abs(x) > 0.39 || y <= 0.37 * lift && Math.abs(x) >= 0.84 * lift)
      return steady(track, yes, at, habitual ? 365 : 135, x, y, habitual ? 0.13 : 0.24)
    case HOLD:
      yes = startsLow && y < 0.48 * lift && y > -0.20 && rise >= 0.23 * lift && Math.abs(x) >= 0.42 ||
        went >= 0.17 && y < 0.72 * lift && y > -0.96
      return steady(track, yes, at, 570, x, y, 0.145)
    case SWING:
      yes = startsLow && y <= 0.54 * lift && rise >= 0.49 * lift && y > -0.48 ||
        calm && y <= 0.87 * lift && (rise >= 0.195 * lift || y >= 0.015 && swept >= 0.35 * lift && went >= 0.27 * lift) ||
        calm && y >= 0.13 && y <= 0.88 * lift && y - start.y >= 0.30 * lift
      break
    case WAVE: {
      // Look for a return stroke high in the lane. A permanently raised arm
      // has neither a stroke nor a reversal.
      if (y > 0.47) { track.wave = null; return false }
      if (!track.wave || at - track.wave.at > 1_760) track.wave = { x, furthest: x, way: 0, at, turns: 0 }
      const wave = track.wave
      if (!wave.way && Math.abs(x - wave.x) > 0.080 * lift) wave.way = Math.sign(x - wave.x)
      if (wave.way && (x - wave.furthest) * wave.way > 0) wave.furthest = x
      const back = (wave.furthest - x) * wave.way
      if (back < 0.068 * lift) return false
      const reach = Math.abs(wave.furthest - wave.x)
      if (reach >= (y < -0.72 ? 0.20 : 0.149) * lift && back >= 0.093 * lift) return true
      if (y > -0.68 && y < 0.14 && reach >= 0.095 * lift) return true
      wave.turns++
      wave.x = wave.furthest
      wave.furthest = x
      wave.way *= -1
      return wave.turns >= (y < -0.72 ? 3 : 2)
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

function sideways(looks, i) {
  const wrists = looks.map(look => look.arms[i]).filter(arm => arm?.hand)
  if (wrists.length < 3) return null
  const lowX = Math.min(...wrists.map(arm => arm.x)), highX = Math.max(...wrists.map(arm => arm.x))
  const lowY = Math.min(...wrists.map(arm => arm.y)), highY = Math.max(...wrists.map(arm => arm.y))
  // Repeating the same high side-to-side motion through the word and the
  // scene is a wave. A different height or reach can start the new move.
  return highX - lowX > 0.18 && highY - lowY < 0.46 && highY < 0.42 ? { lowX, highX, lowY, highY } : null
}

export function lookAt(lane, place, kind, ms, way) {
  if (lane.hit || !place?.here || !place.points || !place.joints || place.seenAt <= lane.at) return
  // Remeasuring torso length every picture makes a motionless raised hand
  // appear to move much farther than a hand at the chest.
  const raw = sample({ ...place, at: place.seenAt }, lane.unit)
  if (!raw) return
  lane.unit ??= raw.torso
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
      lane.wiggles = null
      lane.wiggleRange = null
      lane.calmHands = [[], []]
      lane.sideways = null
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
    const heads = early.filter(look => look.headX !== null)
    lane.anchor = { ...middle, shoulders: [0, 1].map(i => average(early, look => look.shoulders[i])),
      rawShoulders: [0, 1].map(i => average(early, look => look.rawShoulders[i])),
      trunk: average(early, look => look.trunk), nose: nose.length ? average(nose, look => look.nose) : null,
      headX: heads.length ? average(heads, look => look.headX) : null }
    const quiet = early.slice(-Math.ceil(early.length * 0.67))
    lane.calmHands = [0, 1].map(i => [rested(quiet, i, true), rested(quiet, i, false)])
    lane.sideways = [0, 1].map(i => sideways(lane.before, i))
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
    const head = now.headX === null || base.headX === null ? shift : (now.headX - base.headX) * 1.3 / base.rawTorso
    const yes = kind === DUCK ? down >= 0.114 || nod >= 0.158 || down >= 0.062 && nod >= 0.098 : kind === LEAN ? (tilt * way >= 0.104 || tilt * way >= 0.056 && shift * way >= 0.115) && head * way >= 0.119
      : (tilt * way >= 0.14 || shift * way >= 0.205) && head * way >= 0.15
    lane.since = yes ? lane.since ?? now.at : null
    const confirm = kind === DUCK ? 105 : kind === DODGE ? 150 : 181
    lane.hit = lane.since !== null && now.at - lane.since >= confirm
  } else {
    lane.hit = kind === CLAP && together(now, lane) || now.arms.map((arm, i) => {
      const hit = armMove(kind, lane, now, i, arm)
      const elbowHelps = kind === FLAP || kind === HOLD || kind === STAR
      return elbowHelps && arm?.hand ? armMove(kind, lane, now, i, arm.elbow) || hit : hit
    }).some(Boolean)
  }
}
