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
const WING_CHANGE = 9
const STROKE_MS = 1_600
const DOUBLE_MS = 2_400
const FLOAT_MS = 4_500
const TUMBLE_MS = 1_030
const TOP = 239
const WATER = 432

// [arrival in seconds, x, y, kind]. A row shows where to fly before the next obstacle is in reach.
// There is fruit along the water throughout. The high rings are optional and have clear runway for two flaps.
const COURSE = [
  [3.8, 480, 403, MANGO], [4.5, 480, 418, MANGO], [5.2, 480, 429, MANGO],
  [8, 449, 416, MANGO], [8.7, 412, 424, MANGO], [9.4, 375, 430, MANGO],
  [13.1, 578, 386, PALM],
  [15.5, 386, 406, PAPAYA], [16.2, 344, 418, PAPAYA], [16.9, 308, 427, PAPAYA],
  [20.5, 300, 380, PALM],
  [22.8, 444, 418, MANGO], [23.5, 485, 426, MANGO], [24.2, 526, 430, MANGO],
  [28.4, 540, 295, RING],
  [31.0, 569, 354, GUAVA], [31.7, 603, 381, GUAVA], [32.4, 636, 407, GUAVA],
  [35.5, 676, 326, OWL],
  [37.9, 565, 395, PAPAYA], [38.6, 523, 410, PAPAYA], [39.3, 480, 424, PAPAYA],
  [42.9, 349, 394, CLIFF],
  [45.4, 548, 403, GUAVA], [46.1, 593, 418, GUAVA], [46.8, 635, 428, GUAVA],
  [50.8, 609, 287, RING],
  [54.4, 557, 410, PAPAYA], [55.1, 516, 423, PAPAYA], [55.8, 475, 429, PAPAYA],
  [58.3, 534, 350, OWL],
  [61.7, 340, 392, PALM],
  [63.6, 439, 410, MANGO], [64.3, 480, 422, PAPAYA], [65.0, 521, 430, GUAVA],
  [68.5, 521, 388, MANGO], [69.2, 480, 410, PAPAYA], [69.9, 439, 426, GUAVA],
  [72.4, 465, 420, MANGO], [73.1, 480, 432, PAPAYA], [73.8, 495, 432, GUAVA],
]

const clamp = (n, low, high) => Math.max(low, Math.min(high, n))
const ease = (value, target, dt, speed) => target + (value - target) * Math.exp(-dt * speed)
const control = (n, dead, full) => Math.sign(n) * clamp((Math.abs(n) - dead) / (full - dead), 0, 1)
const near = (x, y, item, wide, high) => Math.hypot((x - item.x) / wide, (y - item.y) / high) <= 1
const hazard = kind => kind >= PALM

export function startFlight(random) {
  const mirror = random() < 0.5
  return {
    course: COURSE.map(([time, x, y, kind], id) => ({
      id, at: Math.round(time * 1000), x: mirror ? 960 - x : x, y, kind, state: COMING, leftAt: 0,
    })),
    next: 0, ahead: [], trail: [], events: [], seq: 0,
    at: 0, x: 480, y: 354, height: 354, vx: 0, bank: 0, wings: 0,
    sample: -Infinity, stroke: null, lastFlap: -Infinity, flapAt: -Infinity, floatTo: 0, bumpTo: 0,
    fruit: 0, rings: 0, catches: 0, flyingHome: false,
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
  if (!w || seenAt - round.sample > 310 || seenAt - w.at > STROKE_MS) {
    round.stroke = { at: seenAt, lowL: left, lowR: right, highL: left, highR: right, up: false }
    return
  }
  if (!w.up) {
    // Keep the trough and crest from a single look, so alternating banks don't add up to a flap.
    if (left + right < w.lowL + w.lowR) Object.assign(w, { at: seenAt, lowL: left, lowR: right })
    if (left - w.lowL >= WING_CHANGE && right - w.lowR >= WING_CHANGE) {
      Object.assign(w, { up: true, highL: left, highR: right })
    }
    return
  }
  if (left + right > w.highL + w.highR) Object.assign(w, { highL: left, highR: right })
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
  const lean = fresh ? control(place.lean, 10, 62) : 0
  const wing = arms ? control(place.right - place.left, 12, 44) : 0
  // Use the stronger cue. A slight opposing movement can't cancel a deliberate lean or raised arm.
  const steer = thumb ? control(place.side, 8, 100) : Math.abs(wing) > Math.abs(lean) ? wing : lean
  const glide = arms && Math.min(place.left, place.right) > 28
  round.vx = fresh ? ease(round.vx, steer * 225, dt, 4.9) : 0
  round.x = clamp(round.x + round.vx * dt, 156, 804)
  round.bank = ease(round.bank, round.vx / 225 * 25, dt, 7)
  round.wings = ease(round.wings, glide ? 0 : 19, dt, 5)
  if (round.at >= round.floatTo) {
    round.height = Math.min(WATER, round.height + dt * (!fresh || glide || thumb ? 9 : 23))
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
    if (past && near(past.x, past.y, item, 62, item.kind === RING ? 49 : 52)) {
      const bonus = item.kind === RING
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
  if (!round.flyingHome && at >= SWARM_AT) {
    round.flyingHome = true
    tell(round, FINISH, 480, 200)
  }
}

// [flight, fruit, objects, reactions]. Positions and times are integers, and only nearby objects ride in a frame.
export const showFlight = round => [
  [round.x, round.y, round.bank, round.wings, Math.max(0, 430 - (round.at - round.flapAt)), Math.max(0, round.bumpTo - round.at)].map(Math.round),
  round.fruit,
  round.ahead.map(({ id, kind, x, y, at, state, leftAt }) => [id, kind, x, y, at - round.at, state, state ? round.at - leftAt : 0]),
  round.events,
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
