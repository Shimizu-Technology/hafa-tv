// A look from the model, in; a Pier Run pose and maybe one jump, out. All x and y are in picture heights.
// MediaPipe names joints from the player's side. Facing either lens, their right is at the small x.
import { createJumps, RULES, speedOf } from './jump.mjs'
import { createSign } from './signs.mjs'

export const SIGN = Object.freeze({ good: 0, back: 1, nearer: 2, middle: 3, nobody: 4, dark: 5, feet: 7, head: 8, turned: 10 })
const NONE = { sign: SIGN.nobody, side: 0, crouch: 0, lean: 0, left: 0, right: 0, jump: false }
const LOST_MS = 1_200
const KEEP_POSE_MS = 400
const KEEP_WRIST_MS = 200
const LEARN_MS = 450
const RELEARN_MS = 950
const RISEN_MS = 500
const LOW_AGAIN_MS = 3_600 // Longer than anybody has to stay down for a branch, from when it's first seen.
const SMOOTH_MS = 55
const STANCE_GAP_MS = 230
const CHAIR_ROLL = 0.03
const CHAIR_MOVE_MS = 1_500
const REST_CHAIR_MS = 500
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

function upperBody(joints, arms, width, reject, allowTurned = false) {
  let left = point(joints, 11)
  let right = point(joints, 12)
  if (!left && !right) return reject('No shoulders')
  // An unseen shoulder predicted just outside the picture can still tell us the person is cut off.
  if (!left && joints[11]?.every(Number.isFinite) && atEdge(joints[11], width)) left = joints[11]
  if (!right && joints[12]?.every(Number.isFinite) && atEdge(joints[12], width)) right = joints[12]
  if (!left || !right) return reject('One shoulder missing')
  const span = Math.hypot(left[0] - right[0], left[1] - right[1])
  if (span < 0.024) return reject('Shoulders too small')
  if (!allowTurned && left[0] < right[0]) return reject('Facing away')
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

function isTurned(joints) {
  const left = point(joints, 11)
  const right = point(joints, 12)
  if (!left || !right) return false
  const span = Math.hypot(left[0] - right[0], left[1] - right[1])
  if (left[0] >= right[0] && span >= 0.024) return false
  const y = mean(left[1], right[1])
  const hip = point(joints, 23) ?? point(joints, 24)
  const nose = point(joints, 0)
  // Tiny blurry shoulders alone cannot tell a turn from a player far away.
  return span >= 0.035 || (hip && hip[1] - y >= 0.046) || (nose && y - nose[1] >= 0.023)
}

function framing(body, width, arms, base, up) {
  const { head, hip, ankles, size, span, left, right } = body
  const shoulders = [left, right]
  if (span > Math.min(width * 0.66, 0.39) || shoulders.some(([x, y]) => x < 0 || x > width || y > 0.985)) return SIGN.back
  if (shoulders.some(joint => atSide(joint, width))) return SIGN.middle
  if (!up && (!head || head[1] < 0.04 || left[1] < 0.015 || right[1] < 0.015)) return SIGN.head
  if (!arms && (!hip || ankles.some(a => !a) || ankles.some(a => a[1] > 0.985))) return SIGN.feet
  return (base?.size ?? size) < (arms ? 0.036 : 0.046) ? SIGN.nearer : SIGN.good
}

function arm(joints, i, shoulder, at, previous) {
  const wrist = point(joints, i)
  if (!wrist) return at - (previous?.at ?? -Infinity) < KEEP_WRIST_MS ? previous : { height: 0, rise: null, at }
  const rise = shoulder[1] - wrist[1]
  const angle = Math.atan2(rise, Math.abs(shoulder[0] - wrist[0]))
  return { height: fixed(50 + 100 * angle / Math.PI, 0), rise, at }
}

// A few noisy pixels are a large part of a small child's shoulder span. Match to the smooth track
// with room for that error and for the distance they could have moved since the last good look.
function distance(body, track, at, useVelocity = false) {
  const seconds = (at - track.at) / 1_000
  const x = useVelocity ? track.rawX + track.vx * seconds : track.x
  const far = Math.hypot(body.x - x, (body.y - track.y) * 0.52)
  const room = Math.max(0.029, 0.59 * track.size) + 5 * seconds * track.size
  const scale = Math.abs(body.span - track.span) / Math.max(0.022, track.span * 0.34)
  if (far > 0.034 && scale > 0.57) return Infinity
  return far <= room && scale <= 1 ? far / room + 0.55 * scale : Infinity
}

// In a deep squat the model can take the shoulders for half as wide, and in a jump they open up while the smooth track
// is behind. Whoever is alone in the picture and still in the same place a look later is the same person.
function isStill(body, track, at) {
  const wide = body.span / track.rawSpan
  return at - track.at <= 100 && Math.hypot(body.x - track.rawX, body.y - track.rawY) <= Math.max(0.02, 0.3 * track.size) &&
    wide > 0.55 && wide < 1.8
}

function match(bodies, track, at) {
  let best = null
  let least = Infinity
  for (const body of bodies) {
    const score = distance(body, track, at)
    if (score < least) { best = body; least = score }
  }
  return best
}

const describe = ({ x, y, size, span, head, hip, ankles, tilt, left, right }, at) => ({
  at, x, y, size, span, head: head?.[1] ?? null, hip: hip?.[1] ?? null,
  floor: ankles.every(Boolean) ? mean(ankles[0][1], ankles[1][1]) : null,
  roll: 1 - (left[0] - right[0]) / span,
  headOverHip: head && hip ? Math.abs(head[0] - hip[0]) : null,
  axis: hip ? hip[0] - x : tilt,
})

function follow(look, previous) {
  if (!previous) return { ...look, rawX: look.x, rawY: look.y, rawSpan: look.span, vx: 0 }
  const elapsed = look.at - previous.at
  const by = 1 - Math.exp(-elapsed / SMOOTH_MS)
  const next = { ...look }
  for (const key of ['x', 'y', 'size', 'span', 'head', 'hip', 'floor', 'roll', 'axis']) {
    if (look[key] !== null && previous[key] !== null) next[key] = mix(previous[key], look[key], by)
  }
  next.rawX = look.x
  next.rawY = look.y
  next.rawSpan = look.span
  next.vx = elapsed > 0 ? (next.x - previous.x) * 1_000 / elapsed : previous.vx
  return next
}

function stance(looks) {
  const centre = key => {
    const ordered = looks.map(look => look[key]).filter(Number.isFinite).sort((a, b) => a - b)
    return ordered.length ? ordered[Math.floor(ordered.length / 2)] : null
  }
  return { x: centre('x'), y: centre('y'), head: centre('head'), hip: centre('hip'),
    floor: centre('floor'), axis: centre('axis'), size: centre('size'), span: centre('span') }
}

function changedHeight(look, base) {
  const scale = look.span / base.span
  const movedFloor = look.floor !== null && base.floor !== null &&
    Math.abs(look.y - base.y) > base.size * 0.24 && Math.abs(look.floor - base.floor) > base.size * 0.18
  if (scale >= 0.86 && scale <= 1.17 && !movedFloor) return false
  // Standing closer or a shorter player can change the scale. A squat, crawl or bow shortens the
  // projected trunk or legs even when the shoulder span also changes.
  const proportion = (length, original) => original > 0 && length / (original * scale) > 0.79 && length / (original * scale) < 1.24
  const hasTrunk = [look.head, look.hip, base.head, base.hip].every(Number.isFinite)
  if (hasTrunk && !proportion(look.hip - look.head, base.hip - base.head)) return false
  if (hasTrunk && look.floor !== null && base.floor !== null) {
    return proportion(look.floor - look.hip, base.floor - base.hip)
  }
  return look.roll < 0.09 && look.head !== null && base.head !== null && proportion(look.y - look.head, base.y - base.head)
}

// Somebody can still be bent over when the height is learned, like right after the camera was switched. Nobody
// stands taller than standing, so shoulders and head that stay up over the same feet were the real height. Where the
// legs aren't seen it can also be somebody who gets up from the chair, so what's learned here can go down again.
function standsTaller(look, base, arms) {
  const scale = look.span / base.span
  if (scale < 0.8 || scale > 1.25 || look.head === null || base.head === null) return false
  const up = Math.min(base.y - look.y, base.head - look.head) / base.size
  if (up < 0.24) return false
  if (arms) return up < 0.9 && look.roll < 0.09
  if ([look.floor, base.floor, look.hip, base.hip].includes(null) || Math.abs(look.floor - base.floor) >= base.size * 0.14) return false
  // Out of a squat the legs get longer, and out of a bow the back. Only nearer, everything grows like the shoulders.
  const longer = (from, to) => (look[to] - look[from]) / (base[to] - base[from]) / scale
  return Math.max(longer('hip', 'floor'), longer('head', 'hip')) > 1.12
}

function inStance(look, first) {
  if (!first || Math.abs(Math.log(look.span / first.span)) > 0.15) return true
  const down = (look.y - first.y) / first.size
  if (look.floor === null || first.floor === null) return true
  const floor = (look.floor - first.floor) / first.size
  // A rise with both ankles, or a dip above a fixed floor, doesn't teach a new standing height.
  return !(down < -0.09 && floor < -0.09) && (down < 0.19 || floor > 0.18)
}

const OUTLINE = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]

const WRISTS = [15, 16].map(index => OUTLINE.indexOf(index) * 2)

// `parts` of a % it goes by: a whole one on the way to the rules, and a tenth where a picture is cut out along it.
export function outlineOf(joints, width, parts = 1) {
  const share = n => Math.round(n * 100 * parts) / parts
  return OUTLINE.flatMap(i => {
    const joint = point(joints, i)
    if (!joint) return [-1, -1]
    const [x, y] = joint
    return x < 0 || x > width || y < 0 || y > 1 ? [-1, -1] : [share(x / width), share(y)]
  })
}

export function createMoves({ arms = false, outline = false, fine = false, preview = false, rejected = () => {}, assigned = false } = {}) {
  const jumps = createJumps()
  const heading = () => createSign({ holdMs: 300, initial: SIGN.good })
  let framingSign = heading()
  let facingSign = createSign({ holdMs: 300, initial: SIGN.nobody })
  let player = null
  let other = null
  let togetherAt = -Infinity
  let recent = []
  let pose = NONE
  let seenAt = -Infinity
  let oldWidth = null
  let base = null
  let learningOrigin = null
  let learning = []
  let newStance = []
  let risen = []
  let hasRisen = false
  let lowAgain = []
  let candidate = null
  let duck = false
  let jumpDuck = false
  let jumpedAt = -Infinity
  let readyToRaise = false
  let inRest = false
  let inMeet = false
  let chair = null
  let chairLooks = []
  let restChair = null
  let wrists = []

  function relearn() {
    base = null
    learningOrigin = null
    learning = []
    chairLooks = []
    restChair = null
    recent = []
    newStance = []
    risen = []
    hasRisen = false
    lowAgain = []
    candidate = null
    duck = false
    jumpDuck = false
    jumpedAt = -Infinity
    readyToRaise = false
    wrists = []
    framingSign = heading()
    jumps.reset()
  }

  function uprightChair(look) {
    return look.roll <= CHAIR_ROLL && (look.headOverHip === null || look.headOverHip <= look.span * 0.23)
  }

  function settleChair(look, width, quiet, meet) {
    if (chair !== null && !meet) return
    const size = base?.size ?? look.size
    const upright = chair === null ? look.roll <= CHAIR_ROLL : uprightChair(look)
    if (!quiet || !upright || (chair !== null && Math.abs(look.x - chair * width) <= size * 0.5)) {
      chairLooks = []
      return
    }
    const hold = chair === null ? LEARN_MS : CHAIR_MOVE_MS
    chairLooks = chairLooks.filter(sample => look.at - sample.at <= hold + STANCE_GAP_MS)
    const first = chairLooks[0]
    const last = chairLooks.at(-1)
    if (first && (!inStance(look, first) || Math.abs(look.x - first.x) > size * 0.18 ||
      look.at - last.at > STANCE_GAP_MS)) chairLooks = []

    chairLooks.push(look)
    if (!base || look.at - chairLooks[0].at < hold) return
    chair = stance(chairLooks).x / width
    chairLooks = []
  }

  function placeChairInRest(look, width, raised) {
    if (!raised || look.roll > CHAIR_ROLL) {
      restChair = null
      return
    }
    const { at, x } = look
    if (!restChair || at - restChair.last > STANCE_GAP_MS) restChair = { from: at, used: false }
    restChair.last = at
    if (restChair.used || at - restChair.from < REST_CHAIR_MS) return
    chair = x / width
    restChair.used = true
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
    if (assigned) {
      if (player && at - player.at >= LOST_MS) {
        player = null
        relearn()
      }
      return people[0] ?? null
    }
    // Whoever is all in the picture comes first, then somebody half in it, like an adult beside the phone, and
    // last somebody far too small to play.
    const tier = body => ({ [SIGN.good]: 2, [SIGN.nearer]: 0 })[framing(body, width, arms, null, false)] ?? 1
    const near = body => body.span / (1 + 5 * Math.abs(body.x / width - 0.5))
    const first = people.reduce((best, body) => !best || (tier(body) - tier(best) || near(body) - near(best)) > 0 ? body : best, null)
    if (!player || at - player.at >= LOST_MS || (rest && !inRest)) {
      if (first || rest !== inRest || player) relearn()
      player = other = null
      togetherAt = -Infinity
      return first
    }
    const knownOther = other && at - togetherAt < KEEP_POSE_MS
    let same = match(people, player, at)
    if (!same && !knownOther && people.length === 1 && isStill(people[0], player, at)) same = people[0]
    if (same && knownOther && people.length === 1 &&
      distance(same, other, at, true) <= distance(same, player, at) + 0.14) {
      // For a short occlusion keep the known second body separate, even when it crosses the middle.
      other = follow(describe(same, at), other)
      same = null
    }
    const whole = rest && first && same && first !== same && tier(first) > tier(same)
    const better = whole || (rest && first && same && first !== same && tier(first) === tier(same) && near(first) > 1.12 * near(same))
    if (!better) {
      candidate = null
      return same
    }
    const since = candidate && distance(first, candidate, at) < Infinity ? candidate.since : at
    candidate = { ...follow(describe(first, at), since === at ? null : candidate), since }
    if (at - since < (whole ? LOST_MS : KEEP_POSE_MS)) return same // An ankle behind a stool for a moment isn't leaving.
    relearn()
    player = other = null
    togetherAt = -Infinity
    return first
  }

  function see({ at, width, bodies, dark = false, rest = false, meet = false, centre = arms ? null : 0.5 }) {
    if (at <= seenAt) return NONE
    if (at - seenAt >= 500) facingSign = createSign({ holdMs: 300, initial: SIGN.nobody })
    seenAt = at
    if (oldWidth !== null && Math.abs(width - oldWidth) > 0.15) {
      player = other = null
      togetherAt = -Infinity
      relearn()
    }
    oldWidth = width
    if (meet && !inMeet) {
      chair = null
      chairLooks = []
    }
    inMeet = meet
    const reject = why => { rejected(why); return null }
    if (dark) for (const body of bodies) rejected('Too dark')
    const people = dark ? [] : bodies.map(joints => upperBody(joints, arms, width, reject)).filter(Boolean)
    const body = choose(people, width, at, rest)
    for (const person of people) if (person !== body) rejected(body ? 'Other body' : 'Didn’t match the player')
    if (inRest !== rest) {
      restChair = null
      chairLooks = []
    }
    inRest = rest
    const turned = !body && !dark && bodies.length === 1 && isTurned(bodies[0])
    if (!turned && facingSign.shown() === SIGN.turned) facingSign = createSign({ holdMs: 300, initial: SIGN.nobody })
    const facing = facingSign.see(turned ? SIGN.turned : SIGN.nobody, at)
    if (!body) {
      restChair = null
      framingSign.see(framingSign.shown(), at)
      if (dark) return { ...NONE, sign: SIGN.dark }
      if (facing === SIGN.turned) {
        return outline ? { ...NONE, sign: facing, outline: outlineOf(bodies[0], width) } : { ...NONE, sign: facing }
      }
      return player && at - player.at < KEEP_POSE_MS ? { ...pose, sign: SIGN.nobody, jump: false } : NONE
    }

    const before = player
    const look = describe(body, at)
    player = follow(look, before)
    // The model sometimes sees one person twice. That's nobody else. Whoever was seen beside the player before is.
    const isBeside = other && at - togetherAt < KEEP_POSE_MS
    const second = !assigned && people.find(item => item !== body &&
      (Math.hypot(item.x - body.x, item.y - body.y) >= 0.4 * Math.max(item.span, body.span) ||
        (isBeside && distance(item, other, at, true) < Infinity)))
    if (second) {
      other = follow(describe(second, at), at - togetherAt < KEEP_POSE_MS ? other : null)
      togetherAt = at
    }
    recent = recent.filter(sample => at - sample.at <= RULES.slopeMs)
    recent.push(look)
    const size = base?.size ?? player.size
    const verticalSpeed = speedOf(recent, 'y') / size
    const quiet = Math.abs(verticalSpeed) < 1.4

    const { joints, left, right } = body
    wrists = [arm(joints, 15, left, at, wrists[0]), arm(joints, 16, right, at, wrists[1])]
    const [a, b] = wrists
    const rise = a.rise === null || b.rise === null ? null : Math.min(a.rise, b.rise) / size

    if (!base && quiet && inStance(look, learningOrigin)) {
      learningOrigin ??= look
      learning = learning.filter(sample => at - sample.at <= 750)
      learning.push(look)
      if (at - learning[0].at >= LEARN_MS) base = stance(learning)
    }
    if (arms && centre === null) {
      if (rest) placeChairInRest(look, width, a.height >= 75 && b.height >= 75)
      else settleChair(look, width, quiet, meet)
    }
    if (newStance.length && at - newStance.at(-1).at > STANCE_GAP_MS) newStance = []
    if (base && quiet && !jumps.inAir() && at - jumpedAt >= 650 && changedHeight(player, base)) {
      newStance.push(look)
      if (at - newStance[0].at >= RELEARN_MS && newStance.length >= 8) {
        base = stance(newStance)
        newStance = []
        duck = jumpDuck = false
        jumps.reset()
      }
    }
    if (!base || jumps.inAir() || !standsTaller(player, base, arms)) risen = []
    else if (quiet) {
      risen.push(look)
      if (at - risen[0].at >= RISEN_MS && risen.length >= 6) {
        base = stance(risen)
        risen = []
        hasRisen = true
        lowAgain = []
        duck = jumpDuck = false
      }
    }

    const middle = base ?? learning[0] ?? learningOrigin ?? look
    const { y, head } = player
    const { x, axis } = look
    const rollDrop = arms ? player.roll * player.span : 0
    const down = (y - middle.y - 1.65 * rollDrop) / middle.size
    const headDown = head !== null && middle.head !== null ? (head - middle.head - 2.3 * rollDrop) / middle.size : down
    // A bow leads with the head. The shoulder tilt tells how much a side lean lowers both points.
    const low = arms ? Math.max(Math.min(down, headDown), Math.min(2.05 * down, 0.74 * headDown)) : down
    duck = low >= (duck ? UP : DUCK)
    const crouch = duck ? fixed(60 + (low - UP) * 100, 60) : fixed(low / DUCK * 59, 0, 59)
    // Keep take-off and its standing samples on the original capture times.
    jumpDuck = (look.y - middle.y) / middle.size >= (jumpDuck ? UP : DUCK)
    const jump = arms ? armsJump(at, rise) : Boolean(jumps.see({ at, joints, duck: Boolean(learningOrigin || base) && jumpDuck }))
    if (jump) jumpedAt = at
    // They only got up for a moment, or it was somebody taller. Low for so long is how they are.
    if (!hasRisen || low < (duck ? UP : 0.16)) lowAgain = []
    else if (quiet) {
      lowAgain = lowAgain.filter(sample => at - sample.at <= LOW_AGAIN_MS + 100)
      lowAgain.push(look)
      if (at - lowAgain[0].at >= LOW_AGAIN_MS) {
        base = stance(lowAgain.slice(-20))
        lowAgain = []
        duck = jumpDuck = false
        jumps.reset()
      }
    }
    const inAir = jumps.inAir() || at - jumpedAt < (arms ? 650 : 220)
    const middleX = centre === null ? (chair === null ? x : chair * width) : centre * width
    const side = fixed((middleX - x) / middle.size * 100)
    const lean = fixed((axis - middle.axis) / middle.size * 230)

    if (base && before && quiet && !duck && !inAir && !newStance.length && Math.abs(low) < 0.16) {
      const drift = Math.min(0.04, (at - before.at) / 5_000)
      base.y = mix(base.y, y, drift)
      if (head !== null && base.head !== null) base.head = mix(base.head, head, drift)
      base.size = mix(base.size, look.size, drift)
    }

    const framingBody = body.head && player.head !== null ? { ...body, head: [body.head[0], player.head] } : body
    const sign = framingSign.see(framing(framingBody, width, arms, base, inAir || verticalSpeed < -1.4), at)
    // An upward start may animate the runner before the jump detector has enough foot evidence to award a jump.
    const lifting = preview && !arms && base !== null && look.y < middle.y - middle.size * 0.045 && verticalSpeed < -1.65
    pose = { sign, side, crouch, lean, left: a.height, right: b.height, jump }
    if (lifting) pose.lifting = true
    return outline ? { ...pose, outline: outlineOf(joints, width), ...(fine && { fine: outlineOf(joints, width, 10) }) } : pose
  }

  return see
}

// Ranks two-body assignments together so a single detection never feeds both places. A face in the
// raw right half belongs to A because the TV reflects the picture.
export function createBodyMoves({ arms, people, preview, fine, rejected = () => {} }) {
  const options = { arms, outline: true, fine, preview, rejected }
  if (people !== 2) {
    const see = createMoves(options)
    return look => [see({ ...look, centre: 0.5 })]
  }
  const centres = [0.75, 0.25]
  const moves = centres.map(() => createMoves({ ...options, assigned: true }))
  let tracks = [null, null]
  let oldWidth = null
  let crossedAt = null
  let lastLook = -Infinity

  function cost(body, track, at) {
    if (!track) return Infinity
    // Keep the direction over a short overlap without predicting across the whole 1.2-second hold.
    const projectedAt = Math.min(at, track.at + 180)
    return distance(body, track, projectedAt, true)
  }

  return look => {
    const { width, at, bodies, dark } = look
    if (oldWidth !== null && Math.abs(oldWidth - width) > 0.15) tracks = [null, null]
    oldWidth = width
    const expire = track => track && at - track.at < LOST_MS ? track : null
    tracks = tracks.map(expire)
    const candidates = dark ? [] : bodies.map(joints => upperBody(joints, arms, width, rejected, true)).filter(Boolean)
    const distinct = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) >= 0.4 * Math.max(a.span, b.span)
    const scores = tracks.map(track => candidates.map(body => cost(body, track, at)))
    let chosen = [null, null]
    let best = Infinity
    for (let a = -1; a < candidates.length; a++) {
      for (let b = -1; b < candidates.length; b++) {
        if (a >= 0 && b >= 0 && (a === b || !distinct(candidates[a], candidates[b]))) continue
        const score = (a < 0 ? 4 : scores[0][a]) + (b < 0 ? 4 : scores[1][b])
        if (score < best) {
          best = score
          chosen = [candidates[a] ?? null, candidates[b] ?? null]
        }
      }
    }
    for (const i of [0, 1]) {
      if (tracks[i]) continue
      const other = chosen[1 - i]
      const unused = candidates.filter(body =>
        other ? distinct(body, other) : (body.x >= width / 2) === (i === 0))
      chosen[i] = unused.reduce((nearest, body) =>
        !nearest || Math.abs(body.x - centres[i] * width) < Math.abs(nearest.x - centres[i] * width) ? body : nearest, null)
    }
    if (!tracks[0] && !tracks[1] && chosen.filter(Boolean).length === 1) {
      const first = chosen.find(Boolean)
      const second = candidates.filter(body => distinct(first, body)).sort((a, b) => b.span - a.span)[0]
      if (second) chosen = [first, second].sort((a, b) => b.x - a.x)
    }
    const [a, b] = chosen
    if (!look.meet || at - lastLook > STANCE_GAP_MS) crossedAt = null
    lastLook = at
    const crossed = look.meet && a && b && a.x < width / 2 && b.x > width / 2 &&
      b.x - a.x >= Math.max(a.size, b.size)
    if (!crossed) crossedAt = null
    else {
      crossedAt ??= at
      if (at - crossedAt >= 700) {
        chosen.reverse()
        tracks.reverse()
        moves.reverse()
        crossedAt = null
      }
    }
    // A gap shorter than LOST_MS reserves the identity. Send nobody until that player is seen again.
    return chosen.map((body, i) => {
      if (body) tracks[i] = follow(describe(body, at), tracks[i])
      return moves[i]({ ...look, centre: centres[i], bodies: body ? [body.joints] : [] })
    })
  }
}

// The same held gesture counts once in this rest, even when it was raised before the TV asked.
export function createRestGesture({ holdMs = 1_000, neutral = false } = {}) {
  let armed = !neutral
  let since = null
  let lastAt = -Infinity
  let sent = false
  return ({ at, rest, ready, left, right, sign, outline }) => {
    if (!rest) { sent = false; armed = !neutral }
    if (at - lastAt > 250) since = null
    lastAt = at
    const visible = sign !== SIGN.nobody && sign !== SIGN.dark && (!neutral || sign !== SIGN.turned)
    const seen = !neutral || WRISTS.every(index => outline?.[index] >= 0)
    if (rest && visible && seen && left < 60 && right < 60) armed = true
    if (!rest || !visible || !seen || left < 75 || right < 75) since = null
    else if (armed) since ??= at
    if (sent || !ready || since === null || at - since < holdMs) return false
    sent = true
    return true
  }
}
