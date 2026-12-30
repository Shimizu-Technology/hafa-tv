import { LEFT_HAND, RIGHT_HAND, bodyGame } from '../../body/body.mjs'

export const [MANGO, PAPAYA, GUAVA, RING, PALM, CLIFF, OWL] = Array(7).keys()
const [FRUIT, BONUS, BUMP, FINISH] = [1, 2, 3, 4]
const [COMING, PAST, TAKEN] = [0, 1, 2]

const SECONDS = 75
const SWARM_AT = 65_000
const FLIGHT_MS = 3_600
const FRESH_MS = 620
const EDGE_MS = 220
const LAST_LOOK_MS = 320
const PASS_MS = 500
const CUE_MS = 1_500
const CUE_LEAD_MS = 950
const WING_CHANGE = 9
const STROKE_MS = 2_300
const CREST_MS = 670
const DOUBLE_MS = 2_400
const FLOAT_MS = 3_000
const TUMBLE_MS = 1_030
const TOP = 258
const WATER = 432

// [seconds into this stretch, x, y, kind]. The stretches have their own rise and fall, so they also work in
// a different order. Leave time after the last fruit for a turn into the next stretch.
const OPENING = [
  [3.4, 480, 382, MANGO], [4.2, 439, 419, MANGO],
  [5.9, 413, 335, MANGO], [6.7, 378, 279, MANGO], [7.5, 400, 268, MANGO],
]
const STRETCHES = [
  [
    [0.8, 390, 415, PAPAYA], [1.6, 340, 387, PAPAYA], [2.4, 301, 338, PAPAYA],
    [4.0, 555, 386, PALM], [5.1, 318, 286, GUAVA], [5.9, 366, 338, GUAVA], [6.7, 416, 412, GUAVA],
  ],
  [
    [0.7, 530, 289, GUAVA], [1.5, 552, 268, GUAVA], [2.3, 618, 318, GUAVA],
    [4.0, 352, 368, PALM], [5.2, 630, 387, PAPAYA], [6.1, 600, 426, PAPAYA], [7.0, 555, 408, PAPAYA],
  ],
  [
    [0.8, 390, 366, MANGO], [1.7, 424, 316, MANGO],
    [3.7, 474, 275, RING], [4.7, 516, 279, GUAVA], [5.6, 554, 326, GUAVA], [6.5, 594, 374, GUAVA],
  ],
  [
    [0.7, 591, 420, PAPAYA], [1.5, 638, 387, PAPAYA], [2.3, 674, 345, PAPAYA],
    [4.1, 574, 338, OWL], [5.3, 468, 275, MANGO], [6.2, 413, 282, MANGO], [7.0, 366, 348, MANGO],
  ],
  [
    [0.8, 405, 278, GUAVA], [1.6, 330, 311, GUAVA], [2.4, 303, 345, GUAVA],
    [4.0, 551, 392, CLIFF], [5.1, 336, 407, MANGO], [5.9, 382, 423, MANGO], [6.7, 423, 376, MANGO],
  ],
  [
    [0.7, 562, 407, PAPAYA], [1.5, 615, 341, PAPAYA],
    [3.7, 586, 281, RING], [4.7, 545, 284, GUAVA], [5.6, 506, 329, GUAVA], [6.5, 460, 378, GUAVA],
  ],
  [
    [0.8, 405, 312, MANGO], [1.6, 368, 271, MANGO], [2.4, 398, 268, MANGO],
    [4.0, 429, 337, OWL], [5.1, 535, 341, PAPAYA], [5.9, 592, 387, PAPAYA], [6.7, 627, 423, PAPAYA],
  ],
]
const RAIN = [
  [0.7, 430, 275, GUAVA], [1.5, 384, 303, MANGO], [2.3, 347, 347, PAPAYA], [3.1, 387, 397, MANGO],
  [3.9, 464, 426, GUAVA], [4.7, 543, 413, PAPAYA],
  [5.6, 620, 365, MANGO], [6.4, 593, 317, PAPAYA], [7.2, 548, 273, GUAVA],
  [8.1, 491, 317, MANGO], [9.0, 447, 381, PAPAYA],
]

function makeCourse(random) {
  const pieces = STRETCHES.slice()
  for (let i = pieces.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    const piece = pieces[i]
    pieces[i] = pieces[j]
    pieces[j] = piece
  }
  const course = []
  function add(stretch, start, mirror) {
    for (const [time, x, y, kind] of stretch) {
      course.push({ id: course.length, at: start + Math.round(time * 1000),
        x: mirror ? 960 - x : x, y, kind, state: COMING, leftAt: 0 })
    }
  }
  add(OPENING, 0, random() < 0.5)
  pieces.forEach((stretch, i) => add(stretch, 8_650 + i * 8_000, random() < 0.5))
  add(RAIN, SWARM_AT, random() < 0.5)
  return course
}

const clamp = (n, low, high) => Math.max(low, Math.min(high, n))
const ease = (value, target, dt, speed) => target + (value - target) * Math.exp(-dt * speed)
const control = (n, dead, full) => Math.sign(n) * clamp((Math.abs(n) - dead) / (full - dead), 0, 1)
const near = (x, y, item, wide, high) => Math.hypot((x - item.x) / wide, (y - item.y) / high) <= 1
const hazard = kind => kind >= PALM

export function startFlight(random) {
  return {
    course: makeCourse(random),
    next: 0, ahead: [], trail: [], events: [], seq: 0,
    at: 0, x: 480, y: 354, height: 354, vx: 0, bank: 0, wings: 0, spread: false,
    sample: -Infinity, stroke: null, lastFlap: -Infinity, flapAt: -Infinity, floatTo: 0, foldedSince: null, bumpTo: 0,
    fruit: 0, rings: 0, catches: 0, flyingHome: false, cue: 0, cueAt: 0,
  }
}

function flap(round, seenAt) {
  if (seenAt - round.lastFlap < 255 || round.at < round.bumpTo) return
  if (seenAt - round.lastFlap <= DOUBLE_MS) round.floatTo = round.at + FLOAT_MS
  round.lastFlap = seenAt
  round.flapAt = round.at
  round.height = Math.max(TOP, round.height - 56)
}

function readWings(round, place) {
  const { seenAt, left, right, joints } = place
  if (joints === null) {
    if (place.jumped) flap(round, seenAt)
    return
  }
  if (!joints?.[LEFT_HAND] || !joints?.[RIGHT_HAND]) {
    round.stroke = null
    return
  }
  if (seenAt <= round.sample + 10) return
  // A flap is an upstroke and downstroke on both arms. Compare angles, so distance and size don't matter.
  const w = round.stroke
  if (!w || seenAt - round.sample > 310 || seenAt - w.at > STROKE_MS || (w.up && seenAt - w.crest > CREST_MS)) {
    round.stroke = { at: seenAt, lowL: left, lowR: right, highL: left, highR: right, up: false }
    return
  }
  if (!w.up) {
    // Keep the trough and crest from a single look, so alternating banks don't add up to a flap.
    if (left + right < w.lowL + w.lowR) Object.assign(w, { at: seenAt, lowL: left, lowR: right })
    if (left - w.lowL >= WING_CHANGE && right - w.lowR >= WING_CHANGE) {
      Object.assign(w, { up: true, highL: left, highR: right, crest: seenAt })
    }
    return
  }
  if (left + right > w.highL + w.highR) Object.assign(w, { highL: left, highR: right, crest: seenAt })
  if (w.highL - left < WING_CHANGE || w.highR - right < WING_CHANGE) return
  flap(round, seenAt)
  round.stroke = { at: seenAt, lowL: left, lowR: right, highL: left, highR: right, up: false }
}

function fly(round, place, dt) {
  const fresh = place?.here && round.at - place.seenAt <= FRESH_MS
  const thumb = fresh && place.joints === null
  const arms = fresh && !thumb && place.joints?.[LEFT_HAND] && place.joints?.[RIGHT_HAND]
  if (fresh) {
    readWings(round, place)
    if (place.seenAt > round.sample + 10) round.sample = place.seenAt
  } else {
    round.stroke = null
  }
  const lean = fresh ? control(place.lean, 20, 67) : 0
  const wingsOut = arms && Math.min(place.left, place.right) > 18
  const folded = arms && Math.max(place.left, place.right) < 20
  // A deep dip is still a bank. Both arms hanging return to pointing with one arm.
  if (folded) round.spread = false
  else if (wingsOut) round.spread = true
  let wing = 0
  if (arms && round.spread) wing = control(place.left - place.right, 11, 45)
  else if (arms && Math.max(place.left, place.right) >= 34) wing = control(place.right - place.left, 13, 48)
  const steer = thumb ? control(place.side, 8, 100) : Math.abs(wing) > Math.abs(lean) ? wing : lean
  round.foldedSince = folded ? round.foldedSince ?? round.at : null
  const diving = thumb ? place.crouch > 0
    : round.foldedSince !== null && round.at - round.foldedSince >= (round.at < round.floatTo ? 680 : 170)
  const speed = steer * (0.57 + 0.43 * Math.abs(steer)) * 208
  round.vx = fresh ? ease(round.vx, speed, dt, 5.8) : 0
  round.x = clamp(round.x + round.vx * dt, 156, 804)
  round.bank = ease(round.bank, round.vx / 208 * 25, dt, 7)
  round.wings = ease(round.wings, diving ? 34 : wingsOut ? 0 : 19, dt, 5)
  if (diving || round.at >= round.floatTo) {
    if (diving) round.floatTo = 0
    const sink = diving ? 59 : thumb ? 24 : 13
    round.height = Math.min(WATER, round.height + dt * sink)
  }
  round.y = ease(round.y, round.height, dt, 4.6)
  return fresh
}

function leave(item, at, state = PAST) {
  item.state = state
  item.leftAt = at
}

function tell(round, kind, x, y, fruit = 0) {
  round.events = [...round.events.slice(-2), [++round.seq, kind, Math.round(x), Math.round(y), round.at, fruit]]
}

function meetItem(round, item, seenAt, fresh) {
  const at = round.at
  if (!fresh || at < round.bumpTo) {
    leave(item, at)
    return
  }
  if (seenAt < item.at - EDGE_MS) return
  const past = round.trail.find(p => p.at >= seenAt)
  if (item.kind <= RING) {
    const bonus = item.kind === RING
    const rain = !bonus && item.at >= SWARM_AT
    const width = rain ? 130 : bonus ? 90 : 85
    const height = rain ? 110 : bonus ? 75 : 63
    if (past && near(past.x, past.y, item, width, height)) {
      round.fruit += bonus ? 3 : 1
      round.rings += Number(bonus)
      round.catches += Number(!bonus)
      tell(round, bonus ? BONUS : FRUIT, item.x, item.y, item.kind)
      leave(item, at, TAKEN)
    } else if (seenAt >= item.at + LAST_LOOK_MS) {
      leave(item, at)
    }
    return
  }
  // A bump needs a picture from after contact. Give a turn begun just at the edge a chance to clear it.
  if (seenAt < item.at + 120) return
  const contact = round.trail.find(p => p.at >= item.at)
  const width = item.kind === CLIFF ? 104 : item.kind === PALM ? 89 : 67
  const high = item.kind === OWL ? 46 : 74
  if (contact && past && near(contact.x, contact.y, item, width, high) && near(past.x, past.y, item, width, high)) {
    const drops = round.fruit > 0
    if (drops) round.fruit -= 1
    tell(round, BUMP, round.x, round.y, Number(drops))
    round.bumpTo = at + TUMBLE_MS
    leave(item, at, TAKEN)
  } else leave(item, at)
}

export function flyStep(round, [place], { at }) {
  const dt = (at - round.at) / 1000
  round.at = Math.round(at)
  const fresh = fly(round, place, dt)
  round.trail.push({ at, x: round.x, y: round.y })
  while (round.trail[0].at < at - 1_050) round.trail.shift()
  while (round.course[round.next]?.at - at <= FLIGHT_MS) round.ahead.push(round.course[round.next++])
  for (const item of round.ahead) {
    if (item.state !== COMING) continue
    if (at > item.at + LAST_LOOK_MS + FRESH_MS) leave(item, at)
    else if (at >= item.at || (!fresh && at >= item.at - EDGE_MS)) meetItem(round, item, place?.seenAt, fresh)
  }
  round.ahead = round.ahead.filter(item => item.state === COMING || at - item.leftAt < PASS_MS)
  updateCue(round)
  if (!round.flyingHome && at >= SWARM_AT) {
    round.flyingHome = true
    tell(round, FINISH, 480, 200)
  }
}

// Give a new instruction only for an object far enough away to act on. Once shown, keep it legible
// across a catch or a small change of height.
function updateCue(round) {
  const { ahead, at, y, cue, cueAt } = round
  if (cue !== 0 && at - cueAt < CUE_MS) return
  const next = ahead.find(item => item.state === COMING && !hazard(item.kind) && item.at - at >= CUE_LEAD_MS)
  const gap = next ? next.y - y : 0
  const want = gap < -42 ? 1 : gap > 58 ? -1 : 0
  const reached = cue === 1 ? gap > -16 : gap < 22
  if (want !== cue && (cue === 0 || reached || want === -cue)) {
    round.cue = want
    round.cueAt = at
  }
}

// [flight, fruit, objects, reactions, cue]. Positions and times are integers, and only nearby objects ride in a frame.
export const showFlight = round => [
  [round.x, round.y, round.bank, round.wings, Math.max(0, 430 - (round.at - round.flapAt)), Math.max(0, round.bumpTo - round.at)].map(Math.round),
  round.fruit,
  round.ahead.filter(item => item.state !== TAKEN).slice(0, 5)
    .map(({ id, kind, x, y, at, state, leftAt }) => [id, kind, x, y, at - round.at, state, state ? round.at - leftAt : 0]),
  round.events.filter(event => round.at - event[4] < 1_150).slice(-2),
  round.cue,
]

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = bodyGame({
  sit: true,
  seconds: SECONDS,
  unit: ['fruit', 'fruit'],
  thumb: true,
  begin: ({ random }) => startFlight(random),
  play: flyStep,
  show: showFlight,
  result: ({ fruit, rings, catches }) => ({ score: fruit, each: [fruit, 0], rings, catches }),
  line(results) {
    const { rings, catches } = results.at(-1)
    if (rings) return rings === 1 ? 'You flew through the fireflies!' : 'You found both firefly rings!'
    return catches > 0 ? 'That was a tasty flight!' : 'Look at those wings!'
  },
})
