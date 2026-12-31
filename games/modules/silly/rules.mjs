import { bodyGame } from '../../body/body.mjs'
import { shuffle } from '../../packs.mjs'

export const TRICK_MS = 10_000
export const TRICKS = Object.freeze(['costume', 'stretch', 'waves', 'light', 'echo', 'sea', 'twins', 'parrot'])
const [COSTUME, STRETCH, WAVES, LIGHT, ECHO, SEA, TWINS, PARROT] = TRICKS.map((_, i) => i)
const handTrack = () => ({ base: null, calm: null, anchor: null, held: 0, seen: -Infinity, first: null, angle: 0, angleBase: 0, angleAnchor: 0, drift: 0, rawAnchor: null, settle: 0,
  recent: [], excursion: 0, armed: true })
const fresh = () => ({ seen: -Infinity, changedAt: -Infinity, clap: false, wiggle: 0, motionMs: 0, paid: 0,
  charge: 0, costume: 0, parrot: 0, birdAt: -Infinity, hands: [handTrack(), handTrack()], centre: handTrack(), shape: null, noise: 0, value: 0, apart: null })

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

function follow(hand, point, torso, at, dt, angle = 0, wrist = true) {
  if (!point) return null
  if (at - hand.seen > 600) Object.assign(hand, handTrack())
  hand.seen = at
  hand.base ??= point
  const blend = dt / (dt + 180)
  hand.calm = hand.calm ? point.map((n, i) => hand.calm[i] + (n - hand.calm[i]) * blend) : point
  hand.angle = hand.first === null ? angle : hand.angle + (angle - hand.angle) * blend
  hand.first ??= at
  // Between booths a wrist can already be raised. Let a lowered wrist set its new rest.
  if (at - hand.first <= 400 || wrist && hand.calm[1] > hand.base[1] + torso * 0.05) {
    hand.base = hand.calm
    hand.angleBase = hand.angle
  }
  const turn = hand.angle - hand.angleBase
  const travel = distance(hand.calm, hand.base) / torso
  const lift = (hand.base[1] - hand.calm[1]) / torso
  const moving = travel >= 0.23 && Math.abs(turn) >= 4
  if (travel <= 0.21 && Math.abs(turn) < 7) hand.armed = true
  hand.excursion = moving ? hand.excursion + dt : 0

  // Measure travel between filtered positions. A burst of noisy readings cannot earn a sweep.
  while (hand.recent.length && at - hand.recent[0].at > 950) hand.recent.shift()
  const sweep = hand.recent.some(sample => at - sample.at >= 140 &&
    Math.abs(hand.angle - sample.angle) >= 7 && distance(hand.calm, sample.point) >= torso * 0.16)
  const sideSweep = wrist && hand.recent.some(sample => {
    const age = at - sample.at
    const sideways = Math.abs(hand.calm[0] - sample.point[0]) / torso
    return age >= 100 && age <= 540 && (sideways >= 0.13 && Math.abs(hand.angle - sample.angle) >= 3 ||
      sideways >= 0.22 && hand.angle >= 62 && sample.angle >= 62)
  })
  hand.recent.push({ at, point: hand.calm, angle: hand.angle })
  if (!hand.anchor) {
    hand.anchor = hand.calm
    hand.angleAnchor = hand.angle
  }
  const shifted = (hand.angle >= 18 || hand.angleAnchor >= 18) && (distance(hand.calm, hand.anchor) > torso * 0.46 ||
    (Math.abs(hand.angle - hand.angleAnchor) >= 11 && distance(hand.calm, hand.anchor) > torso * 0.24))
  hand.drift = shifted ? hand.drift + dt : 0
  if (hand.drift >= 160) {
    hand.anchor = hand.calm
    hand.angleAnchor = hand.angle
    hand.held = hand.drift = 0
  } else hand.held += dt
  if (!hand.rawAnchor || distance(point, hand.rawAnchor) > torso * 0.34) {
    hand.rawAnchor = point
    hand.settle = 0
  } else hand.settle += dt
  return { travel, lift, turn, angle: hand.angle, sweep, sideSweep, still: hand.held >= 300, settled: hand.settle >= 320,
    sideways: Math.abs(hand.calm[0] - hand.base[0]) / torso }
}

function begin({ people, random }) {
  return { order: shuffle(TRICKS.map((_, i) => i), random), people, step: 0, track: Array.from({ length: people }, fresh),
    each: [0, 0], payAt: 500 }
}

function gesture(one, place, trick, dt) {
  const [head, a, b, , , left, right, hipA, hipB] = place.joints
  const torso = a && b && hipA && hipB ? Math.max(11, (distance(a, hipA) + distance(b, hipB)) / 2) : 16
  const at = place.seenAt
  if (a && b && head) {
    // Distances in the upper body change little while it moves as a unit. Their fast changes
    // tell us when the camera's wrists are likely to be wandering too.
    const shape = [Math.abs(a[0] - b[0]) * 1.25, a[1] - b[1],
      (head[0] - (a[0] + b[0]) / 2) * 1.25, head[1] - (a[1] + b[1]) / 2]
    one.shape ??= shape
    const jump = Math.max(...shape.map((n, i) => Math.abs(n - one.shape[i]))) / torso
    one.noise = Math.max(jump, one.noise * Math.exp(-dt / 1550))
    one.shape = shape.map((n, i) => one.shape[i] + (n - one.shape[i]) * dt / (dt + 760))
  }
  const noise = Math.max(0, one.noise - 0.09) * 4
  const arms = [left, right]
  const shoulders = [a, b]
  const angles = [place.left, place.right]
  const hands = shoulders.map((s, i) => {
    const w = arms[i]
    return follow(one.hands[i], w && s && [(w[0] - s[0]) * 1.25, w[1] - s[1]], torso, at, dt, angles[i])
  })
  const middle = a && b && [(a[0] + b[0]) * 0.65, (a[1] + b[1]) / 2]
  const sway = follow(one.centre, middle, torso, at, dt, place.lean + place.side, false)
  const hand = predicate => hands.some(move => move && move.angle >= 18 && predicate(move))
  const angleFloor = one.noise > 0.12 ? 18 : 14
  const lifting = move => move && move.lift >= 0.15 + noise && move.turn >= 3 && move.angle >= angleFloor
  const bending = move => move && (move.angle >= 18 || (move.angle >= angleFloor && move.lift >= 0.19))
  const sweep = hand(move => move.sweep && move.travel >= 0.16 + noise)
  const softSweep = move => move?.sideSweep && move.angle >= angleFloor && one.noise < 0.10
  const lift = Math.max(0, ...hands.map(move => lifting(move) ? move.lift - noise : 0))
  const lifted = hands.some(move => lifting(move) && move.settled)
  const higher = hand(move => lifting(move) && move.settled)
  const posed = hand(move => move.travel >= 0.2 + noise && Math.abs(move.turn) >= 7 && move.settled)
  if (trick === COSTUME) {
    const apart = left && right ? distance(left, right) / torso : null
    if (apart !== null) one.apart = Math.max(apart, (one.apart ?? apart) - dt / 4000)
    const close = apart !== null && apart < Math.max(7 / torso, 0.56)
    const together = close && one.apart - apart >= 0.42 + noise
    const clap = Boolean(together || close && hand(move => move.travel >= 0.24 + noise && move.turn >= 8))
    const wave = hands.some((move, i) => move && one.hands[i].armed && (
      bending(move) && move.sweep && move.travel >= 0.23 + noise && one.hands[i].excursion >= 160 && one.noise < 0.12 ||
      softSweep(move)
    ))
    if ((wave || clap && !one.clap) && at - one.changedAt >= 700) {
      one.costume = (one.costume + 1) % 6
      one.changedAt = at
      one.hands.forEach(track => { track.armed = false })
    }
    one.clap = clap
  }

  if (trick === PARROT) {
    const ready = i => arms[i] && (!head || arms[i][1] > head[1] + 3) && hands[i]?.still
    const perched = one.parrot - 1
    if (perched >= 0 && (hands[perched] ? !hands[perched].still : at - one.hands[perched].seen >= 600)) {
      one.parrot = 0
      one.birdAt = at
    }
    if (!one.parrot && at - one.birdAt >= 440) {
      // Prefer a held-out arm, and stay with it until that wrist moves.
      const arm = arms.findIndex((_, i) => ready(i) && hands[i].travel >= 0.3)
      const resting = arms.findIndex((_, i) => ready(i))
      one.parrot = 1 + (arm >= 0 ? arm : resting)
    }
  }
  const perchedOut = one.parrot > 0 && hand(move => move.travel >= 0.2 + noise && Math.abs(move.turn) >= 7 && move.settled)
  const swaying = sway?.sweep && sway.travel >= 0.16 + noise
  const smallSway = sway && one.noise < 0.12 && sway.sideways >= 0.11 + noise && Math.abs(sway.turn) >= 3
  const raising = move => lifting(move) && move.lift >= 0.18 + noise && move.turn >= 5 && move.angle >= 16
  const moving = trick === STRETCH ? hands.some(raising) : trick === WAVES ? swaying || smallSway : sweep || hands.some(softSweep)
  // A brief gap in the signal spends accumulated movement instead of restarting the gesture.
  one.motionMs = Math.max(0, Math.min(480, one.motionMs + (moving ? dt : -dt)))
  const target = one.motionMs < 260 ? 0
    : trick === STRETCH ? Math.max(0, Math.min(100, (lift - 0.13) * 185)) : 55
  one.wiggle += (target - one.wiggle) * dt / (dt + 220)
  const charge = Math.round(one.wiggle / 5) * 5
  if (charge === 0 || Math.abs(charge - one.charge) >= 10) one.charge = charge

  // The board rewards what each booth asks for. A sweep still gets a little credit in the other booths.
  return [
    at - one.changedAt < 720 ? 3 : 0,
    higher ? 3 : lifted ? 1 : 0,
    swaying ? 3 : sweep && one.paid < 2 ? 1 : 0,
    sweep && one.paid < 10 ? 2 : 0,
    sweep && one.paid < 10 ? 2 : 0,
    higher ? 3 : lifted ? 1 : 0,
    posed ? 3 : sweep && one.paid === 0 ? 1 : 0,
    perchedOut ? 3 : 0,
  ][trick]
}

function play(round, places, { at }) {
  const index = Math.min(TRICKS.length - 1, Math.floor(at / TRICK_MS))
  const trick = round.order[index]
  if (index !== round.step) {
    round.step = index
    round.track = Array.from({ length: round.people }, fresh)
    round.payAt = at + 500
  }
  const pay = at >= round.payAt
  if (pay) round.payAt = at + 500
  places.forEach((place, i) => {
    const one = round.track[i]
    if (!place.here || !place.joints || place.seenAt < index * TRICK_MS) {
      one.value = 0
      if (at - one.seen >= 600) one.parrot = 0
      return
    }
    if (place.seenAt > one.seen) {
      const dt = Math.min(200, place.seenAt - one.seen)
      one.seen = place.seenAt
      one.value = gesture(one, place, trick, dt)
    }
    if (pay) {
      // Limit repeated motion so the rest of the tricks still matter to the shared meter.
      const reward = Math.min(one.value, 16 - one.paid)
      round.each[i] += reward
      one.paid += reward
    }
  })
}

const score = each => each[0] + each[1]
const show = ({ order, step, each, track }) => [step, order[step], score(each),
  track.map(({ costume, charge, parrot }) => [costume, charge, parrot])]

const game = bodyGame({
  sit: true, seconds: TRICKS.length * TRICK_MS / 1000, unit: ['giggle', 'giggles'],
  begin, play, show,
  result: ({ each }) => ({ score: score(each), each }),
  line: results => results.at(-1)?.score ? 'What a show!' : 'Thanks for joining in!',
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, step, frame, scene, over } = game
