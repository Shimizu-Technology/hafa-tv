// Bubble Pop: you're in a lagoon, bubbles rise around you, and what you touch pops. Everything but the round is in
// games/body/body.mjs.
//
// Big slow ones first, small quick ones later. More of them come to somebody who gets them all, and fewer to somebody who
// doesn't, so a small child and a quick uncle both have their hands full. A golden one counts three. A jellyfish tingles:
// that hand glows and pops nothing for a moment. Nobody loses anything.

import { CENTRES, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_SHOULDER, NOSE, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP, RIGHT_SHOULDER, bodyGame, clamp } from '../../body/body.mjs'

export const SECONDS = 60
export const [BUBBLE, GOLDEN, JELLY] = [1, 2, 3]
export const TINGLE_MS = 1_500
const STEP_S = 1 / 30
const POP_STEPS = 6 // A pop is in so many frames, so a TV that leaves one out still shows it.
const BOTTOM = 540
const MOST = 18 // At once.

// Where a bubble is gone: under the number on the left, and under the small mirror on the right. The same as in screen.js.
const topAt = x => (x < 160 ? 130 : x > 730 ? 235 : 45)

// What touches, and how large it is on the stage. The first two are the hands.
const TOUCHES = [[LEFT_HAND, 30], [RIGHT_HAND, 30], [LEFT_FOOT, 20], [RIGHT_FOOT, 20], [NOSE, 40]]
const BODY_WIDE = 52 // From the middle of somebody to their side. Bubbles slide around that, and never through.
// From somebody's middle to the edge of a new bubble: beside a hanging hand, so it takes a reach, and within an arm of a
// child or of somebody on a chair. For two there's a little less room.
const NEAREST = 128
const FIRST = { 1: [[410, 460]], 2: [[420, 490], [590, 420]] } // How high they are, left and right of each.
const FURTHER = { 1: 60, 2: 20 }

// From the first second to the last: how large, how quick (pixels a second), and how long until the next one.
const RADIUS = [54, 32]
const SPEED = [78, 158]
const GAP_S = [1.05, 0.62]
const GOLDEN_EVERY = 8
const JELLY_FROM = 15 // seconds
const JELLY_EVERY = 6

const between = ([first, last], t) => first + (last - first) * t

function begin({ people, little, random }) {
  const round = {
    people, little,
    bubbles: [], // { n, kind, x, y, r, speed, sways, from: when a jellyfish may tingle again }
    pops: [], // { n, kind, x, y, who, steps }
    came: 0,
    bag: [], // Whose turn it is, and on which side: everybody gets the same.
    nextAt: 600,
    golden: 0,
    each: [0, 0],
    pace: little ? 0.85 : 1, // More come above 1, fewer below.
    tingles: Array.from({ length: people }, () => [0, 0]), // Until when, for each hand.
    before: Array(people).fill(null), // Where everything of them was a step ago.
    at: 0,
  }
  // The first ones wait there while it counts 3, 2, 1, and none of them under the number.
  CENTRES[people].forEach((middle, i) => [0, 1].forEach(right => {
    round.bubbles.push({ ...newBubble(round, middle, right ? 1 : -1, 0, random), y: FIRST[people][i][right] })
  }))
  return round
}

function nextTurn(round, places, random) {
  if (!places.some(({ here }) => here)) return null
  for (;;) {
    if (round.bag.length === 0) {
      for (const who of places.keys()) for (const side of [-1, 1]) round.bag.splice(Math.floor(random() * (round.bag.length + 1)), 0, { who, side })
    }
    const turn = round.bag.pop()
    if (places[turn.who].here) return turn
  }
}

function newBubble(round, middle, side, at, random) {
  const share = clamp(at / (SECONDS * 1000), 0, 1)
  const slow = round.little ? 0.8 : 1
  round.came += 1
  const kind = round.came % GOLDEN_EVERY === 0 ? GOLDEN
    : at > JELLY_FROM * 1000 && round.came % JELLY_EVERY === 3 ? JELLY : BUBBLE
  const r = kind === JELLY ? 40 : Math.round(between(RADIUS, share) * (kind === GOLDEN ? 0.8 : 0.92 + random() * 0.16))
  return {
    n: round.came, kind, r,
    x: clamp(middle + side * (NEAREST + r + random() * FURTHER[round.people]), r + 10, 950 - r),
    y: BOTTOM + r,
    speed: between(SPEED, share) * slow * (kind === GOLDEN ? 1.15 : 1),
    sways: random() * 6,
    from: 0,
  }
}

// How far a place is from the way something went in this step.
function distance([x, y], [ax, ay], [bx, by]) {
  const [wx, wy] = [bx - ax, by - ay]
  const size = wx * wx + wy * wy
  const t = size === 0 ? 0 : clamp(((x - ax) * wx + (y - ay) * wy) / size, 0, 1)
  return Math.hypot(x - ax - wx * t, y - ay - wy * t)
}

const middleOf = (a, b) => (a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : null)

// Nothing passes through somebody: it slides to the side it's on.
function around(bubble, points) {
  const neck = middleOf(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])
  if (!neck) return
  const hips = middleOf(points[LEFT_HIP], points[RIGHT_HIP]) ?? [neck[0], neck[1] + 120]
  const room = BODY_WIDE + bubble.r
  const from = distance([bubble.x, bubble.y], neck, hips)
  if (from >= room) return
  bubble.x += Math.sign(bubble.x - (neck[0] + hips[0]) / 2 || 1) * Math.min(14, room - from)
}

function play(round, places, { at, left, random }) {
  round.at = at
  // None that couldn't be reached any more.
  const turn = at >= round.nextAt && left > 2_500 && round.bubbles.length < MOST ? nextTurn(round, places, random) : null
  if (turn) {
    const middle = places[turn.who].points?.[NOSE]?.[0] ?? CENTRES[round.people][turn.who]
    round.bubbles.push(newBubble(round, middle, turn.side, at, random))
    const count = places.filter(({ here }) => here).length
    round.nextAt = at + between(GAP_S, at / (SECONDS * 1000)) * 1000 / round.pace / (count === 2 ? 1.7 : 1)
  }
  for (const bubble of round.bubbles) {
    bubble.y -= bubble.speed * STEP_S
    bubble.x += Math.cos(at / 700 + bubble.sways) * 0.7
    for (const { here, points } of places) if (here && points) around(bubble, points)
  }
  places.forEach((place, who) => {
    const points = place.here ? place.points : null
    if (points) touch(round, who, points, round.before[who] ?? points, at)
    round.before[who] = points
  })
  round.pops = round.pops.map(pop => ({ ...pop, steps: pop.steps + 1 })).filter(({ steps }) => steps < POP_STEPS)
  round.bubbles = round.bubbles.filter(({ kind, x, y, popped }) => {
    if (popped) return false
    if (y > topAt(x)) return true
    if (kind !== JELLY) round.pace = Math.max(0.65, round.pace - 0.06)
    return false
  })
}

function touch(round, who, points, before, at) {
  TOUCHES.forEach(([joint, size], t) => {
    if (!points[joint]) return
    const isHand = t < 2
    if (isHand && at < round.tingles[who][t]) return
    for (const bubble of round.bubbles) {
      if (bubble.popped || distance([bubble.x, bubble.y], before[joint] ?? points[joint], points[joint]) > size + bubble.r) continue
      if (bubble.kind === JELLY) {
        if (!isHand || at < bubble.from) continue
        round.tingles[who][t] = at + TINGLE_MS
        bubble.from = at + TINGLE_MS
        return
      }
      bubble.popped = true
      round.pops.push({ n: bubble.n, kind: bubble.kind, x: bubble.x, y: bubble.y, who, steps: -1 })
      round.each[who] += bubble.kind === GOLDEN ? 3 : 1
      round.golden += bubble.kind === GOLDEN ? 1 : 0
      round.pace = Math.min(2.2, round.pace + 0.02)
    }
  })
}

// [[all of them, A's, B's], [1 for each hand that tingles: A left, A right, B left, B right],
//  [number, kind, x, y, radius] for each bubble, [number, kind, x, y, who popped it] for each pop of the last moment]
function show({ each, tingles, bubbles, pops, at }) {
  return [
    [each[0] + each[1], ...each],
    tingles.flat().map(until => (at < until ? 1 : 0)),
    bubbles.flatMap(({ n, kind, x, y, r }) => [n, kind, Math.round(x), Math.round(y), r]),
    pops.flatMap(({ n, kind, x, y, who }) => [n, kind, Math.round(x), Math.round(y), who]),
  ]
}

// True, whoever reads it.
export function line(results) {
  const { score, golden, each } = results.at(-1)
  if (score === 0) return 'So many bubbles!'
  if (results.length > 1 && score > Math.max(...results.slice(0, -1).map(one => one.score))) return 'Your most bubbles yet!'
  if (each[0] > 0 && each[0] === each[1]) return 'Both the same!'
  if (golden > 1) return `${golden} golden ones!`
  return each[1] > 0 ? 'Great teamwork!' : 'Splendid popping!'
}

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: SECONDS,
  unit: ['bubble', 'bubbles'],
  begin,
  play,
  show,
  result: ({ each, golden }) => ({ score: each[0] + each[1], each, golden }),
  line,
})
