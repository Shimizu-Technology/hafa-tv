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
const MIRROR = 788
const isRight = ({ kind, x, r }) => x + r * WIDER[kind] > MIRROR
function topOf(bubble) {
  const wide = bubble.r * WIDER[bubble.kind]
  return bubble.x - wide < 165 ? 112 + wide : isRight(bubble) ? 224 + wide : 45
}
const [CALM_Y, CALM] = [340, 0.35] // Under the mirror there's less of the way up, so from here on they take their time.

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

// Whoever only stands or sits there pops nothing: the way up of a new bubble is outside of their hands and feet, wherever
// they rest. A hand rests that has been as far out as now for a while.
const RESTS_MS = 700
const AS_FAR = 25
const HANGING = 102 // How far out a hanging hand gets, with all of its size.
const CLEAR = 20
// But whoever plays always has something in reach: so far above and below their shoulders they still get to it. Under the
// mirror it's only below.
const [HIT, HIT_UNDER] = [75, 95]
const OUTSIDE = [...TOUCHES, [LEFT_ELBOW, LIMB_WIDE], [RIGHT_ELBOW, LIMB_WIDE]]

// The first ones wait beside each hand, and rise by themselves: how large, and how high left and right of each.
const FIRST = { 1: { r: 50, y: [[385, 385]] }, 2: { r: 44, y: [[385, 458], [458, 385]] } } // Not under the 3, 2, 1.
const FIRST_NEAR = 114
const FIRST_CLEAR = 12
const [SMALL, SMALLEST] = [26, 20]
const UNDER = 36 // As large as they are under the mirror.
const SHRINK = 2 // Pixels in a step, while they slide.
const [SWAY, ASIDE] = [0.35, 10] // A little to both sides of its way, and never further than that.

// From the first second to the last: how large, how quick (pixels a second), and how long until the next one.
const RADIUS = [54, 32]
const SPEED = [78, 158]
const GAP_S = [1.05, 0.62]
const GOLDEN_EVERY = 8
const [JELLY_FROM, JELLY_TO] = [15_000, 45_000] // None in the way of the gold.
const JELLY_EVERY = 6
const [LOW, HURRY] = [390, 170] // The next one of somebody who has nothing else rises at least so quickly until it's up here.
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
    bubbles: [], // { n, who: beside whom it came, kind, x, y, r, speed, sways, drift, from: when a jellyfish may tingle again,
    //   slips: until when, first: on which side, until it's beside their hand, trail: [{ at, x, y, r }] }
    gone: [], // The ones at the top. A picture from before may still show a hand on them.
    pops: [], // { n, kind, x, y, who, steps }
    came: 0,
    bag: [], // Whose turn it is, and on which side: everybody gets the same.
    nextAt: 0,
    golden: 0,
    each: [0, 0],
    pace: little ? 0.85 : 1, // More come above 1, fewer below.
    tingles: Array.from({ length: people }, () => [-Infinity, -Infinity]), // Until when, for each hand.
    before: Array(people).fill(null), // Their last picture: { at, points }.
    seen: Array(people).fill(-Infinity), // When it was taken, also when they're gone since.
    arms: Array(people).fill(SHORT_ARM),
    rests: Array.from({ length: people }, () => [null, null]), // On each side, { least, most, since }: how far out they get.
    isWave: false,
    at: 0,
  }
  const { r, y } = FIRST[people]
  CENTRES[people].forEach((middle, who) => [-1, 1].forEach((side, right) => {
    const first = { ...newBubble(round, who, middle + side * (FIRST_NEAR + r), 0), r, y: y[who][right], first: { side } }
    round.bubbles.push({ ...first, trail: [{ at: 0, x: first.x, y: first.y, r }] })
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

const kindOf = (round, n, at) => (round.isWave || n % GOLDEN_EVERY === 0 ? GOLDEN
  : at > JELLY_FROM && at < JELLY_TO && n % JELLY_EVERY === 3 ? JELLY : BUBBLE)

function sizeOf(round, kind, at, random) {
  if (round.isWave) return WAVE.r
  return kind === JELLY ? 40 : Math.round(between(RADIUS, clamp(at / (SECONDS * 1000), 0, 1)) * (kind === GOLDEN ? 0.8 : 0.92 + random() * 0.16))
}

function newBubble(round, who, x, at, kind = BUBBLE, r = 0) {
  round.came += 1
  return {
    n: round.came, who, kind, r, x, y: BOTTOM + r,
    speed: (round.isWave ? WAVE.speed : between(SPEED, clamp(at / (SECONDS * 1000), 0, 1)) * (kind === GOLDEN ? 1.15 : 1)) * (round.little ? 0.8 : 1),
    sways: (round.came % 2) * Math.PI - at / 700, drift: 0,
    from: -Infinity, slips: 0, first: null, trail: [{ at, x, y: BOTTOM + r, r }],
  }
}

const middleAt = (round, { points }, who) => middleOf(points?.[LEFT_SHOULDER], points?.[RIGHT_SHOULDER])?.[0] ?? CENTRES[round.people][who]

// How far out somebody's hands and feet get on this side.
function outOf(round, who, side) {
  const rest = round.rests[who][side < 0 ? 0 : 1]
  return Math.max(HANGING, rest && round.at - rest.since >= RESTS_MS ? rest.most : 0)
}

// Where a bubble of this size can rise beside somebody, or null: past their own hands, as near as their arms need it, and
// not into somebody else. `share` is how far out of what's possible. Gives where it is, and how large there's room for.
function laneFor(round, places, who, side, { kind, r: most }, share, isFirst = false) {
  const middle = middleAt(round, places[who], who)
  const out = outOf(round, who, side)
  // An arm that's held out never pushes it past what that arm gets to. Then it pops there by itself, and that's fine.
  const upTo = (near, r, high) => Math.min(near, SHOULDER + Math.floor(Math.sqrt((round.arms[who] + TOUCHES[0][1] + r) ** 2 - high ** 2)) - r)
  const free = isFirst ? Math.max(FIRST_NEAR, out + FIRST_CLEAR) : Math.max(NEAREST, out + CLEAR)
  const near = upTo(free, most, HIT)
  const room = near => Math.floor((side < 0 ? middle - near : 960 - middle - near) / 2) - 5
  // One that's a little smaller may just fit beside the mirror.
  const beside = side < 0 ? 0 : Math.floor((MIRROR - ASIDE - middle - near) / (1 + WIDER[kind]))
  let r = Math.min(most, room(near), beside >= SMALL ? beside : most)
  let x = middle + side * (near + r + share * Math.max(0, Math.min(FURTHER[round.people], SHOULDER + round.arms[who] - SPARE - near)))
  const isUnder = isRight({ kind, r, x: x + ASIDE })
  if (isUnder) {
    // Here they get less high, so they come as near as they can.
    const nearer = upTo(Math.max(FIRST_NEAR, out + FIRST_CLEAR), UNDER, HIT_UNDER)
    r = Math.min(most, room(nearer), UNDER)
    x = middle + side * (nearer + r)
  }
  if (r < SMALLEST) return null
  x = clamp(x, r + 10, 950 - r)
  const isFree = places.every((place, other) => {
    if (other === who || !place.here) return true
    const way = x - middleAt(round, place, other)
    return Math.abs(way) - r >= outOf(round, other, Math.sign(way) || 1) + FIRST_CLEAR
  })
  return isFree ? { x, r, drift: isUnder || isFirst || near < free ? 0 : SWAY } : null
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
function measure(round, who, points, at) {
  for (const arm of ARMS) {
    const [shoulder, elbow, hand] = arm.map(joint => points[joint])
    if (!shoulder || !elbow || !hand) continue
    round.arms[who] += Math.max(0, lengthOf(shoulder, elbow) + lengthOf(elbow, hand) - round.arms[who]) * 0.1
  }
  const neck = middleOf(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])
  if (!neck) return
  round.rests[who] = round.rests[who].map((rest, right) => {
    const far = Math.max(...OUTSIDE.map(([joint, size]) => (points[joint] ? (right ? 1 : -1) * (points[joint][0] - neck[0]) + size : 0)))
    if (rest === null) return { least: far, most: far, since: -Infinity } // At "go" everybody is as they are.
    const [least, most] = [Math.min(rest.least, far), Math.max(rest.most, far)]
    return most - least > AS_FAR ? { least: far, most: far, since: at } : { ...rest, least, most }
  })
}

function comeUp(round, places, at, random) {
  const here = [...places.keys()].filter(who => places[who].here)
  const turns = round.isWave ? here.flatMap(who => [{ who, side: -1 }, { who, side: 1 }])
    : round.nextAt === 0 ? here.map(who => ({ who, side: random() < 0.5 ? -1 : 1 })) // Behind the first ones, one for everybody.
      : [nextTurn(round, places, random)].filter(Boolean)
  if (turns.length === 0 || round.bubbles.length + turns.length > MOST) return
  for (const { who, side } of turns) {
    const kind = kindOf(round, round.came + 1, at)
    const r = sizeOf(round, kind, at, random)
    const share = random()
    // Where there's no way up, between two people or beside the mirror, it's on their other side. And before somebody gets
    // nothing at all, it's right beside them, away from the other one, wherever their hand is.
    const outer = who === 0 ? -1 : 1
    const [way, lane] = [side, -side].map(way => [way, laneFor(round, places, who, way, { kind, r }, share)]).find(([, lane]) => lane)
      ?? [outer, { x: clamp(middleAt(round, places[who], who) + outer * (FIRST_NEAR + UNDER), UNDER + 10, 950 - UNDER), r: UNDER, drift: 0 }]
    const bubble = { ...newBubble(round, who, lane.x, at, kind, lane.r), drift: lane.drift }
    // In the wave there's one there already, so it comes halfway to the next.
    if (round.isWave && way !== side) bubble.trail[0].y = bubble.y += bubble.speed * WAVE_GAP_MS / 2000
    round.bubbles.push(bubble)
  }
  round.nextAt = at + (round.isWave ? WAVE_GAP_MS : between(GAP_S, at / (SECONDS * 1000)) * 1000 / round.pace / (here.length === 2 ? 1.7 : 1))
}

// Before "go" nobody knows where their hands will be. So the first ones slide beside them then.
function comeBeside(round, places, bubble) {
  const { who, first } = bubble
  if (first.x === undefined) {
    if (!places[who].here || round.rests[who][0] === null) return
    const lane = laneFor(round, places, who, first.side, bubble, 0, true)
    if (!lane) { bubble.popped = true; return } // No room for it between two people.
    Object.assign(first, { x: lane.x, r: lane.r })
  }
  bubble.x += clamp(first.x - bubble.x, -PUSH, PUSH)
  bubble.r = Math.max(first.r, bubble.r - SHRINK)
  if (bubble.x === first.x && bubble.r === first.r) bubble.first = null
}

function rise(round, places, bubble, at, hurries) {
  bubble.y -= (hurries ? Math.max(HURRY, bubble.speed) : bubble.speed) * STEP_S * (isRight(bubble) && bubble.y < CALM_Y ? CALM : 1)
  if (bubble.first) comeBeside(round, places, bubble)
  else {
    const [x, y] = [bubble.x, bubble.y]
    bubble.x += Math.cos(at / 700 + bubble.sways) * bubble.drift
    for (const { here, points } of places) if (here && points) around(bubble, points, at)
    // However many arms and legs it touches, it only goes so far.
    const share = Math.min(1, PUSH / (Math.hypot(bubble.x - x, bubble.y - y) || 1))
    ;[bubble.x, bubble.y] = mix([x, y], [bubble.x, bubble.y], share)
  }
  bubble.trail.push({ at, x: bubble.x, y: bubble.y, r: bubble.r })
  if (bubble.trail[1]?.at <= at - KEEP_MS) bubble.trail.shift()
}

function play(round, places, { at, left, random }) {
  round.at = at
  if (at >= WAVE_FROM && !round.isWave) Object.assign(round, { isWave: true, nextAt: at })
  const news = places.map(({ here, points, seenAt }, who) => {
    if (!here || !points) { round.before[who] = null; return null }
    const before = round.before[who]
    if (seenAt <= round.seen[who]) return null // Nothing new, or it came after a newer one.
    round.seen[who] = seenAt
    measure(round, who, points, at)
    round.before[who] = { at: seenAt, points }
    return { now: round.before[who], before: before && seenAt - before.at <= ONE_WAY_MS ? before : round.before[who] }
  })
  // Everybody as in their newest picture, also when an older one came after it.
  const poses = places.map(({ here }, who) => ({ here, points: round.before[who]?.points }))
  if (at >= round.nextAt && left > LAST_MS) comeUp(round, poses, at, random)
  const next = round.isWave ? [] : places.map((_, who) => round.bubbles.filter(one => one.who === who && one.kind !== JELLY).sort((a, b) => a.y - b.y)[0])
  for (const bubble of round.bubbles) rise(round, poses, bubble, at, bubble.y > LOW && next.includes(bubble))
  pop(round, news.flatMap((one, who) => (one ? touchesOf(round, who, one.now, one.before) : [])).sort((a, b) => a.at - b.at))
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

// Where it was then, and how large.
function whereAt(trail, at) {
  const next = trail.findIndex(one => one.at >= at)
  if (next <= 0) return [trail.at(next).x, trail.at(next).y, trail.at(next).r]
  const [a, b] = [trail[next - 1], trail[next]]
  const share = (at - a.at) / (b.at - a.at)
  return [...mix([a.x, a.y], [b.x, b.y], share), a.r + (b.r - a.r) * share]
}

// When something that goes from a to b in this time first is that near to [0, 0], as a share of the way, or null.
function firstWithin(near, a, b) {
  if (Math.hypot(a[0], a[1]) <= near) return 0
  const [wx, wy] = [b[0] - a[0], b[1] - a[1]]
  const size = wx * wx + wy * wy
  const half = a[0] * wx + a[1] * wy
  const root = half * half - size * (a[0] * a[0] + a[1] * a[1] - near * near)
  const share = size === 0 || root < 0 ? -1 : (-half - Math.sqrt(root)) / size
  return share >= 0 && share <= 1 ? share : null
}

// A picture is late, and the bubble has risen since. So both are taken where they were from the last picture to this one,
// piece by piece of the bubble's way, also for a bubble that's gone by now. Gives every bubble a hand, a foot or a head got
// to, when, and where the bubble was.
function touchesOf(round, who, now, before) {
  return TOUCHES.flatMap(([joint, size], t) => {
    if (!now.points[joint]) return []
    const last = before.points[joint] ? before : now
    const handAt = at => (now.at === last.at ? now.points[joint] : mix(last.points[joint], now.points[joint], (at - last.at) / (now.at - last.at)))
    return [...round.bubbles, ...round.gone].flatMap(bubble => {
      const { trail } = bubble
      const [from, to] = [Math.max(last.at, trail[0].at), Math.min(now.at, trail.at(-1).at)]
      if (from > to) return []
      const times = [from, ...trail.map(({ at }) => at).filter(at => at > from && at < to), to]
      const ways = times.map(at => {
        const [hand, there] = [handAt(at), whereAt(trail, at)]
        return [hand[0] - there[0], hand[1] - there[1], there[2]]
      })
      for (let i = 1; i < times.length; i++) {
        const share = firstWithin(size + Math.max(ways[i - 1][2], ways[i][2]), ways[i - 1], ways[i])
        if (share === null) continue
        const at = times[i - 1] + (times[i] - times[i - 1]) * share
        return [{ at, bubble, who, hand: t < 2 ? t : null, place: whereAt(trail, at) }]
      }
      return []
    })
  })
}

// In the order they happened: behind a jellyfish that hand pops nothing.
function pop(round, touches) {
  for (const { at, bubble, who, hand, place: [x, y] } of touches) {
    if (bubble.popped || (hand !== null && at < round.tingles[who][hand])) continue
    if (bubble.kind === JELLY) {
      if (hand !== null && at >= bubble.from) round.tingles[who][hand] = bubble.from = round.at + TINGLE_MS
      continue
    }
    bubble.popped = true
    round.pops.push({ n: bubble.n, kind: bubble.kind, x, y, who, steps: -1 })
    round.each[who] += bubble.kind === GOLDEN ? 3 : 1
    round.golden += bubble.kind === GOLDEN ? 1 : 0
    round.pace = Math.min(2.2, round.pace + 0.02)
  }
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
