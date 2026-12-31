import { bodyGame } from '../../body/body.mjs'
import { CATCH, CUE_MS, DUCK, FLAP, MOVES, POP, SAVE, fresh, lookAt } from './moves.mjs'

export const SECONDS = 90
export const TURNS = 10
export const [DEMO, PLAY, REACT, FINALE] = [0, 1, 2, 3]
export const [OPEN, HIT, MISS, AWAY] = [0, 1, 2, 3]
const LATE = 650
const REACTION = 850
// In MOVES order: bends, stop and go, lifts, reaches, and rhythmic arms.
const FAMILY = [0, 1, 2, 2, 3, 0, 4, 3, 4, 2, 3, 2, 4, 0]
const EASY = [DUCK, POP, CATCH, SAVE, FLAP]

function deck(random, little) {
  const cards = MOVES.map((_, i) => i)
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  if (little) {
    const i = cards.findIndex(card => EASY.includes(card))
    cards.unshift(...cards.splice(i, 1))
  }
  // Keep a little variety even in unlucky shuffles. Both players see this deck.
  for (let n = 1; n < cards.length; n++) {
    const i = cards.findIndex((card, index) => index >= n && FAMILY[card] !== FAMILY[cards[n - 1]])
    if (i >= 0) cards.splice(n, 0, ...cards.splice(i, 1))
  }
  return cards
}

function next(round, since) {
  const n = round.cards.length
  const previous = round.cards.at(-1)
  const retry = n >= 3 && round.retries < 3
    ? round.cards.find(card => card.outcome === MISS && !card.retried && !card.retry && card.n < n - 1 &&
      FAMILY[card.kind] !== FAMILY[previous.kind] && card.duration < 8_000)
    : null
  if (retry) { retry.retried = true; round.retries++ }
  const kind = retry?.kind ?? round.deck.shift()
  const pace = 7_850 - 82 * n + round.help
  const duration = retry ? Math.min(8_000, Math.max(pace, retry.duration + 350)) : Math.min(8_000, Math.max(7_100, pace))
  const card = {
    n, kind, since, duration, retry: !!retry, way: round.random() < 0.5 ? -1 : 1,
    until: since + duration - LATE - REACTION, phase: DEMO, outcome: OPEN, lanes: Array.from({ length: round.people }, fresh),
  }
  round.cards.push(card)
  return card
}

export function begin({ people, little, random }) {
  const round = { people, random, deck: deck(random, little), cards: [], help: 0, retries: 0, score: 0,
    each: [0, 0], shells: 5, at: 0, finale: null, cameraOff: false }
  next(round, 0)
  return round
}

function finish(round, card) {
  card.phase = REACT
  const lanes = card.lanes.map(lane => lane.hit ? HIT : lane.eligible && lane.span >= 600 && card.until - lane.at <= 440 ? MISS : AWAY)
  card.lanes.forEach((lane, i) => {
    lane.outcome = lanes[i]
    if (lane.hit) round.each[i]++
  })
  if (lanes.includes(MISS)) {
    card.outcome = MISS
    round.shells = Math.max(0, round.shells - 1)
    round.help = Math.min(300, round.help + 140)
  } else if (lanes.includes(HIT)) {
    card.outcome = HIT
    round.score++
    round.help = Math.max(-100, round.help - 90)
  } else card.outcome = AWAY
}

export function play(round, places, { at }) {
  round.at = at
  if (round.finale !== null) return
  let card = round.cards.at(-1)
  const end = card.since + card.duration
  if (at >= end) {
    if (card.phase !== REACT) finish(round, card)
    if (round.cards.length === TURNS) { round.finale = end; return }
    card = next(round, end)
  }
  if (card.phase === REACT) return
  if (at >= card.until + LATE) { finish(round, card); return }
  if (at >= card.since + CUE_MS) card.phase = PLAY
  for (const [i, lane] of card.lanes.entries()) {
    const place = places[i]
    const when = place?.seenAt
    if (when >= card.since && when <= card.until) {
      const way = round.people === 2 ? (i === 0 ? -1 : 1) : card.way
      lookAt(lane, place, card.kind, when - card.since, way)
      if (lane.hit && lane.wonAt === undefined) lane.wonAt = Math.round(at - card.since)
    }
  }
  // Pay off a shared hit as soon as everybody has earned it. The cards and
  // finale still keep their time, even when the whole room is very quick.
  if (card.lanes.every(lane => lane.hit)) finish(round, card)
}

export function show(round) {
  const card = round.cards.at(-1)
  // All the TV needs, including if its first picture comes partway through.
  // [move, phase, index, start, duration, coconuts, score, direction, places, card results]
  return [card.kind, round.finale === null ? card.phase : FINALE, card.n, round.finale ?? card.since,
    card.duration, round.shells, round.score, card.way,
    card.lanes.map(lane => [lane.outcome ?? (lane.hit ? HIT : OPEN), lane.progress, lane.wonAt ?? -1]),
    round.cards.map(card => card.outcome)]
}

export function result({ score, each, shells }) { return { score, each, shells } }

function line(results) {
  const { score, shells } = results.at(-1)
  if (score === TURNS) return 'That calls for a coconut parade!'
  if (shells === 0) return 'The coconuts turned into snacks!'
  return 'Who wants a turn?'
}

const game = bodyGame({
  sit: true, seconds: SECONDS, unit: ['move', 'moves'], begin, play, show, result, line,
  // Let a round already underway reach its finale if the picture is empty.
  // A camera that is explicitly stopped still ends through the base's usual path.
  settling: round => round.at > 0 && !round.cameraOff,
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, frame, scene, over } = game

export function step(state, inputs, random, room) {
  if (state.kind === 'play' && room?.closed) state.round.cameraOff = true
  return game.step(state, inputs, random, room)
}
