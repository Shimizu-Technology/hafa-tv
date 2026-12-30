// Splat's balloons, and what they touch. Every pattern begins with a pose that is clear of it, so there's always a way out:
// patterns.test.mjs checks that for small and large people, on both sides.
//
// Everything is in pixels of the stage, counted from somebody's middle: x to the TV's right, y as it is there. A torso is
// 125 and shoulders are at y 205, whoever stands there. `way` is 1 or -1, the side the pose goes to.

import { LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, NOSE, RIGHT_HIP, RIGHT_SHOULDER, clamp } from '../../body/body.mjs'

const TORSO = 125
const SHOULDERS_Y = 205

// ---------------------------------------------------------------- how somebody can stand

// how: { x: a step, down: a crouch, over: a lean, arms: [on the TV's left, on its right] }, each 'hang', 'in', 'up' or 'out'
// body: what's different from one person to the next. `leg` is null for whoever has none in the picture.
export const BODY = { wide: 46, nose: 62, arm: 122, hips: 26, leg: 180 }

export function pose({ x = 0, down = 0, over = 0, arms = ['hang', 'hang'] } = {}, { wide, nose, arm, hips, leg } = BODY) {
  const y = SHOULDERS_Y + down
  const limb = [-1, 1].map((side, i) => {
    const from = [x + over + side * wide, y]
    const [elbow, hand] = {
      hang: [[side * (wide + 24), arm * 0.5], [side * (wide + 26), arm]],
      in: [[side * (wide + 8), arm * 0.5], [side * 20, arm * 0.42]],
      up: [[side * (wide + 26), -arm * 0.45], [side * (wide + 16), -arm]],
      out: [[side * (wide + arm * 0.5), 6], [side * (wide + arm * 0.96), 0]],
    }[arms[i]].map(([dx, dy]) => [x + over + dx, y + dy])
    return [from, elbow, hand]
  })
  const hipsY = y + TORSO
  const floor = SHOULDERS_Y + TORSO + leg
  const legs = leg === null ? [null, null, null, null]
    : [-1, 1].map(side => [x + side * (hips + 4 + down * 0.35), (hipsY + floor) / 2]).concat([-1, 1].map(side => [x + side * (hips + 6), floor]))
  return [[x + over * 1.4, y - nose], limb[0][0], limb[1][0], limb[0][1], limb[1][1], limb[0][2], limb[1][2], [x - hips, hipsY], [x + hips, hipsY], ...legs]
}

const STEP = 98
const DOWN = 64
const OVER = 42
const both = arm => [arm, arm]
const oneUp = way => (way < 0 ? ['up', 'hang'] : ['hang', 'up'])

// ---------------------------------------------------------------- what of them counts

// The parts of a body, as the paint goes on them.
export const [HEAD, CHEST, BELLY, LEFT_ARM, RIGHT_ARM, LEFT_PALM, RIGHT_PALM, LEFT_LEG, RIGHT_LEG, LEFT_SHOE, RIGHT_SHOE] = Array(11).keys()

const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]

// Thick lines, [part, from, to, radius], a little thinner than games/body/art.js draws them, so that a near miss is clear.
// Whatever isn't seen isn't in here. Without shoulders the TV draws nobody at all, and there's nothing to say: null.
export function bodyOf(points) {
  const [a, b] = [points[LEFT_SHOULDER], points[RIGHT_SHOULDER]]
  if (!a || !b) return null
  const top = middle(a, b)
  const hips = [points[LEFT_HIP], points[RIGHT_HIP]].filter(Boolean)
  const low = hips.length === 0 ? null : hips.length === 1 ? hips[0] : middle(...hips)
  const waist = low && middle(top, low)
  const parts = low ? [[CHEST, [top[0], top[1] + 14], waist, 44], [BELLY, waist, low, 47]] : [[CHEST, top, [top[0], top[1] + 30], 40]]
  const nose = points[NOSE]
  if (nose) {
    const head = [nose[0], clamp(nose[1], top[1] - 110, top[1] - 46)] // Where it's drawn.
    parts.push([HEAD, head, head, 42])
  }
  for (const side of [0, 1]) {
    const [shoulder, elbow, hand] = [LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND].map(joint => points[joint + side])
    if (elbow || hand) parts.push([LEFT_ARM + side, shoulder, elbow ?? middle(shoulder, hand), 12])
    if (hand) parts.push([LEFT_ARM + side, elbow ?? middle(shoulder, hand), hand, 12], [LEFT_PALM + side, hand, hand, 17])
    const [hip, knee, foot] = [LEFT_HIP, LEFT_KNEE, LEFT_FOOT].map(joint => points[joint + side])
    if (hip && knee) parts.push([LEFT_LEG + side, hip, knee, 14])
    if (hip && knee && foot) parts.push([LEFT_LEG + side, knee, foot, 13], [LEFT_SHOE + side, foot, foot, 15])
  }
  return parts
}

function farFrom([x, y], [ax, ay], [bx, by]) {
  const [dx, dy] = [bx - ax, by - ay]
  const t = dx === 0 && dy === 0 ? 0 : clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1)
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}

// How much room there is between a balloon and a body. Below 0 they touch.
export const roomFor = ([x, y, r], parts) => Math.min(...parts.map(([, from, to, thick]) => farFrom([x, y], from, to) - thick - r))
export const roomIn = (balloons, parts) => Math.min(...balloons.map(balloon => roomFor(balloon, parts)))

// [[balloon, part, how deep]], the deepest first.
export const touches = (balloons, parts) => balloons.flatMap(([x, y, r], n) =>
  parts.map(([part, from, to, thick]) => [n, part, r + thick - farFrom([x, y], from, to)]).filter(([, , deep]) => deep > 0))
  .sort((a, b) => b[2] - a[2])

export const HOLDS = 46 // A hand so near to a star has it.
export const holds = (points, [x, y]) => [LEFT_HAND, LEFT_HAND + 1].some(hand => points[hand] && Math.hypot(points[hand][0] - x, points[hand][1] - y) <= HOLDS)

// ---------------------------------------------------------------- the patterns

// how(way): the pose that is clear. balloons(way): [[x, y, radius]]. star(way) and starHow(way): where one is, and how
// somebody holds it and is clear too, where there's room for that. legs: only for somebody who stands. slides: it may come from the other side.
const sides = list => list.flatMap(([x, y, r]) => [[-x, y, r], [x, y, r]])
export const KINDS = {
  step: {
    legs: true, slides: true,
    how: way => ({ x: STEP * way }),
    balloons: way => [[-80 * way, 205, 62], [-84 * way, 340, 56]],
    star: way => [14 * way, 74], starHow: way => ({ x: STEP * way, arms: way < 0 ? ['hang', 'up'] : ['up', 'hang'] }),
  },
  duck: {
    legs: true,
    how: () => ({ down: DOWN }),
    balloons: () => [[0, 82, 58]],
    star: way => [150 * way, 270], starHow: way => ({ down: DOWN, arms: way < 0 ? ['out', 'hang'] : ['hang', 'out'] }),
  },
  arms: {
    how: () => ({ arms: both('in') }),
    balloons: () => sides([[112, 335, 47]]),
    star: way => [52 * way, 74], starHow: () => ({ arms: both('up') }),
  },
  foot: {
    legs: true,
    how: way => ({ x: STEP * way }),
    balloons: way => [[-60 * way, 470, 52]],
    star: way => [170 * way, 90], starHow: way => ({ x: STEP * way, arms: oneUp(way) }),
  },
  lean: {
    slides: true,
    how: way => ({ over: OVER * way }),
    balloons: way => [[-80 * way, 162, 60]],
    star: way => [122 * way, 88], starHow: way => ({ over: OVER * way, arms: oneUp(way) }),
  },
  arm: {
    slides: true,
    how: way => ({ arms: oneUp(way) }),
    balloons: way => [[112 * way, 335, 47], [-128 * way, 112, 54]],
    star: way => [66 * way, 76], starHow: way => ({ arms: oneUp(way) }),
  },
  tip: { // Lean, and the hand on that side has to go too.
    how: way => ({ over: OVER * way, arms: way < 0 ? ['in', 'hang'] : ['hang', 'in'] }),
    balloons: way => [[-80 * way, 162, 60], [125 * way, 335, 47]],
  },
  narrow: {
    how: () => ({ arms: both('in') }),
    balloons: () => sides([[130, 104, 54], [136, 218, 54], [114, 332, 49], [114, 440, 46]]),
  },
  gap: {
    legs: true,
    how: way => ({ x: 105 * way }),
    balloons: way => [-55, 266].flatMap(x => [[x * way, 118, 56], [x * way, 236, 56], [x * way, 354, 56], [x * way, 466, 50]]),
  },
  low: {
    legs: true,
    how: () => ({ down: DOWN }),
    balloons: way => [-1, 0, 1, 2].map(n => [n * 98 * way, 82, 58]),
    star: way => [150 * way, 278], starHow: way => ({ down: DOWN, arms: way < 0 ? ['out', 'hang'] : ['hang', 'out'] }),
  },
}

// The last ones: the whole sky, but for one pose. The balloons are found by filling it, as large as they fit.
const GREAT = {
  stretch: { legs: true, how: way => ({ x: 92 * way, arms: both('up') }) },
  small: { legs: true, how: way => ({ x: 70 * way, down: DOWN, arms: both('in') }) },
  reach: { how: way => ({ over: OVER * way, arms: oneUp(way) }) },
  bend: { how: way => ({ over: OVER * way, arms: both('in') }) },
}
const ROOM = 24 // Between them and the pose.
const [LARGEST, SMALLEST] = [60, 36]
const EACH = 9

function fill(how) {
  const parts = bodyOf(pose(how(1)))
  const list = []
  while (list.length < EACH) {
    let best = null
    for (let x = -130; x <= 235; x += 5) for (let y = 70; y <= 480; y += 5) {
      const r = Math.min(LARGEST, roomFor([x, y, 0], parts) - ROOM, ...list.map(one => Math.hypot(x - one[0], y - one[1]) - one[2] + 4))
      // The largest, and of those the one nearest to where somebody just stands.
      const worth = r * 4 - Math.hypot(x, (y - 250) * 0.5)
      if (r >= SMALLEST && (best === null || worth > best.worth)) best = { worth, one: [x, y, Math.floor(r)] }
    }
    if (best === null) break
    list.push(best.one)
  }
  return list
}
for (const [name, { legs = false, how }] of Object.entries(GREAT)) {
  const list = fill(how)
  KINDS[name] = { legs, great: true, how, balloons: way => list.map(([x, y, r]) => [x * way, y, r]) }
}

export const NAMES = Object.keys(KINDS) // A kind's number in a frame.
