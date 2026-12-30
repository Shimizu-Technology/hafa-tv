// Bubble Pop: you're in a lagoon, bubbles rise around you, and what you touch pops. Everything but the round is in
// games/body/body.mjs.
//
// Big slow ones first, small quick ones later. More of them come to somebody who gets them all, and fewer to somebody who
// doesn't, so a small child and a quick uncle both have their hands full. A golden one counts three. A jellyfish tingles:
// that hand glows and pops nothing for a moment. The last ten seconds are all gold. Nobody loses anything.

import {
  CENTRES, LEFT_ELBOW, LEFT_FOOT, LEFT_HAND, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, NOSE, RIGHT_ELBOW, RIGHT_FOOT, RIGHT_HAND, RIGHT_HIP,
  RIGHT_KNEE, RIGHT_SHOULDER, bodyGame, clamp,
} from '../../body/body.mjs'

export const SECONDS = 60
export const [BUBBLE, GOLDEN, JELLY] = [1, 2, 3]
export const TINGLE_MS = 1_500
const STEP_S = 1 / 30
const POP_STEPS = 6 // A pop is in so many frames, so a TV that leaves one out still shows it.
const BOTTOM = 540
const MOST = 18 // At once.

// Where a bubble is gone: before any of its picture is under the number on the left, or under or beside the small mirror on
// the right. As long as it's there it's seen and it counts, and then neither: the TV paints what's in `show`.
const WIDER = { [BUBBLE]: 1.14, [GOLDEN]: 1.14, [JELLY]: 1.54 } // How far its picture goes, for a radius of 1.
const isRight = ({ kind, x, r }) => x + r * WIDER[kind] > 788
function topOf(bubble) {
  const wide = bubble.r * WIDER[bubble.kind]
  return bubble.x - wide < 165 ? 112 + wide : isRight(bubble) ? 224 + wide : 45
}
const [CALM_Y, CALM] = [420, 0.5] // Under the mirror there's less of the way up, so from here on they take their time.

// What touches, and how large it is on the stage. The first two are the hands.
const TOUCHES = [[LEFT_HAND, 30], [RIGHT_HAND, 30], [LEFT_FOOT, 20], [RIGHT_FOOT, 20], [NOSE, 40]]
const BODY_WIDE = 52 // From the middle of somebody to their side. Bubbles slide around that, and never through.
const ARMS = [[LEFT_SHOULDER, LEFT_ELBOW, LEFT_HAND], [RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_HAND]]
const LEGS = [[LEFT_HIP, LEFT_KNEE, LEFT_FOOT], [RIGHT_HIP, RIGHT_KNEE, RIGHT_FOOT]]
const LIMBS = [...ARMS, ...LEGS].flatMap(([a, b, c]) => [[a, b], [b, c]])
const LIMB_WIDE = 13
const PUSH = 14 // Pixels in a step, so it looks soft.
const SLIDE = 3 // Along an arm, or a bubble would stay under it.
const SLIPS_MS = 1_000 // Held up for so long, between two people for example, it slips by for as long.

// From somebody's middle to the edge of a new bubble: beside a hanging hand, so it takes a reach. The further their arms
// get, the further some of them are. For two there's a little less room.
const NEAREST = 128
const FURTHER = { 1: 60, 2: 20 }
const SHORT_ARM = 100 // Until their arms were seen: a small child's, from the shoulder to the hand.
const SHOULDER = 46 // From somebody's middle.
const SPARE = 8

// The first ones wait just outside each hanging hand, and rise by themselves: how large, and how high left and right of each.
const FIRST = { 1: { r: 50, y: [[385, 385]] }, 2: { r: 44, y: [[385, 458], [458, 385]] } } // Not under the 3, 2, 1.
const FIRST_NEAR = 114

// From the first second to the last: how large, how quick (pixels a second), and how long until the next one.
const RADIUS = [54, 32]
const SPEED = [78, 158]
const GAP_S = [1.05, 0.62]
const GOLDEN_EVERY = 8
const [JELLY_FROM, JELLY_TO] = [15_000, 45_000] // None in the way of the gold.
const JELLY_EVERY = 6
const LAST_MS = 3_700 // Nothing comes that couldn't be reached any more.

// The golden wave at the end: one on each side of everybody at once, as low as the others.
export const WAVE_FROM = (SECONDS - 10) * 1000
const WAVE_GAP_MS = 1_200
const WAVE = { r: 40, speed: 140 }

const KEEP_MS = 1_000 // Where a bubble was, for so long: a picture is up to so old when it comes.
const ONE_WAY_MS = 500 // Between two pictures further apart than this nobody knows how a hand went.

const between = ([first, last], t) => first + (last - first) * t

function begin({ people, little, random }) {
  const round = {
    people, little,
    bubbles: [], // { n, kind, x, y, r, speed, sways, drift, from: when a jellyfish may tingle again, slips: until when, trail: [{ at, x, y }] }
    gone: [], // The ones at the top. A picture from before may still show a hand on them.
    pops: [], // { n, kind, x, y, who, steps }
    came: 0,
    bag: [], // Whose turn it is, and on which side: everybody gets the same.
    nextAt: 600,
    golden: 0,
    each: [0, 0],
    pace: little ? 0.85 : 1, // More come above 1, fewer below.
    tingles: Array.from({ length: people }, () => [0, 0]), // Until when, for each hand.
    before: Array(people).fill(null), // Their last picture: { at, points }.
    arms: Array(people).fill(SHORT_ARM),
    isWave: false,
    at: 0,
  }
  const { r, y } = FIRST[people]
  CENTRES[people].forEach((middle, i) => [-1, 1].forEach((side, right) => {
    const first = { ...newBubble(round, i, middle, side, 0, random), r, x: middle + side * (FIRST_NEAR + r), y: y[i][right], drift: 0 }
    round.bubbles.push({ ...first, trail: [{ at: 0, x: first.x, y: first.y }] })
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

function newBubble(round, who, middle, side, at, random) {
  const share = clamp(at / (SECONDS * 1000), 0, 1)
  round.came += 1
  const kind = round.isWave || round.came % GOLDEN_EVERY === 0 ? GOLDEN
    : at > JELLY_FROM && at < JELLY_TO && round.came % JELLY_EVERY === 3 ? JELLY : BUBBLE
  const r = round.isWave ? WAVE.r : kind === JELLY ? 40 : Math.round(between(RADIUS, share) * (kind === GOLDEN ? 0.8 : 0.92 + random() * 0.16))
  // Under the mirror they get less high, so there they come as near as they can.
  const isUnder = middle + side * NEAREST + 2 * r > 788
  const further = isUnder ? 0 : clamp(SHOULDER + round.arms[who] - SPARE - NEAREST, 4, FURTHER[round.people])
  const bubble = {
    n: round.came, kind, r,
    x: clamp(middle + side * ((isUnder ? FIRST_NEAR : NEAREST) + r + random() * further), r + 10, 950 - r),
    y: BOTTOM + r,
    speed: (round.isWave ? WAVE.speed : between(SPEED, share) * (kind === GOLDEN ? 1.15 : 1)) * (round.little ? 0.8 : 1),
    sways: random() * 6,
    drift: isUnder ? 0.2 : 0.7,
    from: 0,
    slips: 0,
  }
  return { ...bubble, trail: [{ at, x: bubble.x, y: bubble.y }] }
}

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
const lengthOf = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// The place on the way from a to b that's nearest.
function nearestOn([x, y], a, b) {
  const [wx, wy] = [b[0] - a[0], b[1] - a[1]]
  const size = wx * wx + wy * wy
  return mix(a, b, size === 0 ? 0 : clamp(((x - a[0]) * wx + (y - a[1]) * wy) / size, 0, 1))
}

const middleOf = (a, b) => (a && b ? mix(a, b, 0.5) : null)

// Nothing passes through somebody: it slides to the side of the body it's on, and bumps off an arm or a leg.
function around(bubble, points, at) {
  const neck = middleOf(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])
  if (neck) {
    const hips = middleOf(points[LEFT_HIP], points[RIGHT_HIP]) ?? [neck[0], neck[1] + 120]
    const here = [bubble.x, bubble.y]
    const over = BODY_WIDE + bubble.r - lengthOf(here, nearestOn(here, neck, hips))
    if (over > 0) bubble.x += Math.sign(bubble.x - (neck[0] + hips[0]) / 2 || 1) * Math.min(PUSH, over)
  }
  const [{ at: since, y }] = bubble.trail
  if (at - since >= SLIPS_MS && y - bubble.y < bubble.speed * 0.25) bubble.slips = at + SLIPS_MS
  for (const [from, to] of at < bubble.slips ? [] : LIMBS) {
    const [a, b] = [points[from], points[to]]
    if (!a || !b) continue
    const here = [bubble.x, bubble.y]
    const near = nearestOn(here, a, b)
    const far = lengthOf(here, near)
    const over = LIMB_WIDE + bubble.r - far
    if (over <= 0) continue
    const push = Math.min(PUSH, over)
    bubble.x += (far > 0 ? (here[0] - near[0]) / far : 0) * push + (b[0] - a[0]) / (lengthOf(a, b) || 1) * SLIDE
    bubble.y += (far > 0 ? (here[1] - near[1]) / far : 1) * push
  }
  bubble.x = clamp(bubble.x, bubble.r, 960 - bubble.r)
}

// Their arms never look longer than they are, but one picture may be wrong.
function measure(round, who, points) {
  for (const arm of ARMS) {
    const [shoulder, elbow, hand] = arm.map(joint => points[joint])
    if (!shoulder || !elbow || !hand) continue
    round.arms[who] += Math.max(0, lengthOf(shoulder, elbow) + lengthOf(elbow, hand) - round.arms[who]) * 0.1
  }
}

function comeUp(round, places, at, random) {
  const here = [...places.keys()].filter(who => places[who].here)
  const turns = round.isWave ? here.flatMap(who => [{ who, side: -1 }, { who, side: 1 }]) : [nextTurn(round, places, random)].filter(Boolean)
  if (turns.length === 0 || round.bubbles.length + turns.length > MOST) return
  for (const { who, side } of turns) {
    const { points } = places[who]
    const middle = points && middleOf(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])?.[0]
    round.bubbles.push(newBubble(round, who, middle ?? CENTRES[round.people][who], side, at, random))
  }
  round.nextAt = at + (round.isWave ? WAVE_GAP_MS : between(GAP_S, at / (SECONDS * 1000)) * 1000 / round.pace / (here.length === 2 ? 1.7 : 1))
}

function play(round, places, { at, left, random }) {
  round.at = at
  if (at >= WAVE_FROM && !round.isWave) Object.assign(round, { isWave: true, nextAt: at })
  if (at >= round.nextAt && left > LAST_MS) comeUp(round, places, at, random)
  for (const bubble of round.bubbles) {
    bubble.y -= bubble.speed * STEP_S * (isRight(bubble) && bubble.y < CALM_Y ? CALM : 1)
    bubble.x += Math.cos(at / 700 + bubble.sways) * bubble.drift
    for (const { here, points } of places) if (here && points) around(bubble, points, at)
    bubble.trail.push({ at, x: bubble.x, y: bubble.y })
    if (bubble.trail[1].at <= at - KEEP_MS) bubble.trail.shift()
  }
  places.forEach(({ here, points, seenAt }, who) => {
    if (!here || !points) { round.before[who] = null; return }
    const before = round.before[who]
    if (before && seenAt <= before.at) return // Nothing new.
    measure(round, who, points)
    const now = { at: seenAt, points }
    touch(round, who, now, before && seenAt - before.at <= ONE_WAY_MS ? before : now)
    round.before[who] = now
  })
  round.pops = round.pops.map(pop => ({ ...pop, steps: pop.steps + 1 })).filter(({ steps }) => steps < POP_STEPS)
  const isLeft = ({ popped }) => !popped
  round.gone = round.gone.filter(isLeft).filter(({ kind, trail }) => {
    if (trail.at(-1).at >= at - KEEP_MS) return true
    if (kind !== JELLY) round.pace = Math.max(0.65, round.pace - 0.06)
    return false
  })
  round.bubbles = round.bubbles.filter(isLeft)
  round.gone.push(...round.bubbles.filter(bubble => bubble.y <= topOf(bubble)))
  round.bubbles = round.bubbles.filter(bubble => bubble.y > topOf(bubble))
}

function whereAt(trail, at) {
  const next = trail.findIndex(one => one.at >= at)
  if (next <= 0) return [trail.at(next).x, trail.at(next).y]
  const [a, b] = [trail[next - 1], trail[next]]
  return mix([a.x, a.y], [b.x, b.y], (at - a.at) / (b.at - a.at))
}

// A picture is late, and the bubble has risen since. So both are taken where they were from the last picture to this one,
// also a bubble that's gone by now.
function touch(round, who, now, before) {
  TOUCHES.forEach(([joint, size], t) => {
    if (!now.points[joint]) return
    const isHand = t < 2
    if (isHand && now.at < round.tingles[who][t]) return
    const last = before.points[joint] ? before : now
    const handAt = at => (now.at === last.at ? now.points[joint] : mix(last.points[joint], now.points[joint], (at - last.at) / (now.at - last.at)))
    for (const bubble of [...round.bubbles, ...round.gone]) {
      const { trail } = bubble
      const times = [Math.max(last.at, trail[0].at), Math.min(now.at, trail.at(-1).at)]
      if (bubble.popped || times[0] > times[1]) continue
      const [a, b] = times.map(at => {
        const [hand, there] = [handAt(at), whereAt(trail, at)]
        return [hand[0] - there[0], hand[1] - there[1]]
      })
      if (Math.hypot(...nearestOn([0, 0], a, b)) > size + bubble.r) continue
      if (bubble.kind === JELLY) {
        if (!isHand || now.at < bubble.from) continue
        round.tingles[who][t] = bubble.from = round.at + TINGLE_MS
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
  if (golden >= 10) return `${golden} golden ones!`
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
