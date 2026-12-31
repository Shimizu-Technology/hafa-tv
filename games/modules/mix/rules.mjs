import { bodyGame } from '../../body/body.mjs'
import {
  CATCH, CLAP, CUE_MS, DODGE, DUCK, FLAP, FREEZE, LEAN, MOVES, POP, SAVE, STAR, SWING, WIPE, fresh, lookAt,
} from './moves.mjs'

export const SECONDS = 90
export const MIN_TURNS = 11
export const MAX_TURNS = 16
export const BOSS_AT = 75_000
export const PARADE_AT = 86_000
export const WORD_MS = 820
export const PAYOFF_MS = 1_400
export const WIPE_MS = 165
export const [DEMO, PLAY, REACT, PARADE, RALLY, BOSS] = [0, 1, 2, 3, 4, 5]
export const [OPEN, HIT, MISS, AWAY] = [0, 1, 2, 3]
const LATE = 650
const MIN_NEW_CARD = 4_200
const FREEZE_ROOM = 5_630
const BOSS_READ = 420
const BOSS_BEAT = 2_620
// In MOVES order: bends, start and stop, lifts, reaches, and rhythmic arms.
const FAMILY = [0, 1, 2, 2, 3, 0, 4, 3, 4, 2, 3, 2, 4, 0]
const EASY = [DUCK, POP, CATCH, SAVE, FLAP]
const BOSS_MOVES = [DUCK, CLAP, STAR, LEAN, DODGE, POP, SAVE, CATCH, WIPE, SWING]

function deck(random, little) {
  const cards = MOVES.map((_, i) => i)
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  if (little) cards.unshift(...cards.splice(cards.findIndex(card => EASY.includes(card)), 1))
  return cards
}

function deal(round, force) {
  if (!round.deck.length) round.deck = deck(round.random, false)
  const previous = round.cards.at(-1)?.kind
  // Leave all unplayed moves in the deck, including slower cards that will fit later.
  let i = round.deck.findIndex(kind => kind !== previous && FAMILY[kind] !== FAMILY[previous] && force(kind))
  if (i < 0) i = round.deck.findIndex(kind => kind !== previous && force(kind))
  return i < 0 ? null : round.deck.splice(i, 1)[0]
}

function neededRoom(round, kind) {
  const family = FAMILY[kind]
  const learnt = round.tempo.map(one => Math.max(...one[family], ...one.last.slice(-2), 0))
  // A slow player or a slow move keeps its room as the beat speeds up.
  return Math.max(2_900, ...learnt.map(ms => ms + 670), kind === FREEZE ? FREEZE_ROOM : 0)
}

function newCard(round, { kind, n, since, until, retry = false, boss = false, contact = since }) {
  const visit = round.visits[kind]++
  const variant = (round.variants[kind] + visit) % 2
  return { kind, n, since, until, retry, boss, variant, contact, way: round.random() < 0.5 ? -1 : 1,
    phase: boss ? BOSS : DEMO, outcome: OPEN, resolved: null, lanes: Array.from({ length: round.people }, () => ({ ...fresh(), quick: boss })) }
}

function next(round, since) {
  const n = round.cards.length
  const left = BOSS_AT - since
  if (n >= MAX_TURNS || left < MIN_NEW_CARD) return null
  const previous = round.cards.at(-1)
  // Reserve enough time for the first eleven scenes. A long Freeze never
  // starts in a slot where it would be cut short.
  const share = Math.floor(left / Math.max(1, MIN_TURNS - n))
  const reserve = n < 4 ? 1_140 : 0
  const tail = LATE + PAYOFF_MS + WIPE_MS
  let budget = Math.min(left, share + reserve) - tail
  const fits = kind => neededRoom(round, kind) <= budget
  if (n < MIN_TURNS && !round.deck.some(fits)) budget = left - tail
  const retry = n >= 2 && round.retries < 3 ? round.cards.find(card =>
    card.outcome === MISS && !card.retried && !card.retry && card.n < n - 1 && card.kind !== previous.kind &&
    fits(card.kind) && card.until - card.since + 350 <= budget) : null
  if (retry) { retry.retried = true; round.retries++ }
  const kind = retry?.kind ?? deal(round, fits)
  if (kind === null) return null
  const base = Math.round(5_100 - 1_940 * Math.min(1, since / (BOSS_AT - 9_000)))
  const room = Math.max(base, neededRoom(round, kind))
  const window = retry ? Math.max(room, retry.until - retry.since + 500) : room
  // A target has to travel into reach. A very fast gesture gets lane feedback
  // at once while the target closes the last stretch. A later gesture cuts
  // straight to the payoff. This also keeps a very fast room at sixteen cards.
  const travel = Math.min(3_140, Math.max(WORD_MS, left / (MAX_TURNS - n) - PAYOFF_MS - WIPE_MS))
  const card = newCard(round, { kind, n, since, until: since + Math.min(budget, window),
    retry: !!retry, contact: since + travel })
  round.cards.push(card)
  round.current = card
  return card
}

export function begin({ people, little, random }) {
  const first = deck(random, little)
  const round = {
    people, random, deck: first, cards: [], current: null, retries: 0, score: 0, each: [0, 0], shells: 5, at: 0,
    boss: null, rally: null, blindSince: null, paused: false, cameraOff: false,
    visits: MOVES.map(() => 0), variants: MOVES.map(() => Number(random() >= 0.5)),
    tempo: Array.from({ length: people }, () => ({ 0: [], 1: [], 2: [], 3: [], 4: [], last: [] })),
  }
  next(round, 0)
  return round
}

function finish(round, card, at) {
  card.resolved = at
  if (!card.boss) card.phase = REACT
  const lanes = card.lanes.map(lane => lane.hit ? HIT : lane.eligible && lane.span >= 600 && lane.hole <= 580 && !lane.lost && card.until - lane.at <= 440 ? MISS : AWAY)
  const value = card.kind === POP && card.variant && !card.boss ? 3 : 1
  card.lanes.forEach((lane, i) => {
    lane.outcome = lanes[i]
    if (!lane.hit) return
    round.each[i] += value
    if (!card.boss && Number.isFinite(lane.took)) {
      const one = round.tempo[i]
      const histories = card.kind === FREEZE ? [one[FAMILY[card.kind]]] : [one.last, one[FAMILY[card.kind]]]
      for (const history of histories) {
        history.push(lane.took)
        if (history.length > 3) history.shift()
      }
    }
  })
  if (lanes.includes(HIT)) {
    card.outcome = HIT
    round.score += value
  } else if (lanes.includes(MISS)) {
    card.outcome = MISS
    round.shells = Math.max(0, round.shells - 1)
  } else card.outcome = AWAY
}

function judge(round, card, places, at) {
  if (card.resolved !== null) return
  for (const [i, lane] of card.lanes.entries()) {
    const place = places[i]
    const when = place?.seenAt
    if (at >= card.since + (card.boss ? BOSS_READ : CUE_MS)) {
      if (!place?.here) lane.missingSince ??= at
      if (lane.missingSince !== undefined && at - lane.missingSince >= 550) lane.lost = true
      if (place?.here) lane.missingSince = undefined
    }
    if (when < card.since || when > card.until || !place?.here) continue
    const way = round.people === 2 ? (i === 0 ? -1 : 1) : card.way
    const ms = when - card.since + (card.boss ? CUE_MS - BOSS_READ : 0)
    lookAt(lane, place, card.kind, ms, way)
    if (lane.hit && lane.wonAt === undefined) {
      lane.wonAt = Math.round(at - card.since)
      lane.took = when - card.since
    }
  }
  if ((at >= card.contact && card.lanes.every(lane => lane.hit)) || at >= card.until + LATE) finish(round, card, at)
}

function startBoss(round) {
  const seen = [...new Set(round.cards.map(card => card.kind))]
  const played = seen.filter(kind => BOSS_MOVES.includes(kind))
  // Favour clear changes of silhouette from beat to beat.
  const chosen = []
  while (chosen.length < 4) {
    const i = played.findIndex(kind => FAMILY[kind] !== FAMILY[chosen.at(-1)])
    const pick = played.splice(Math.max(0, i), 1)[0]
    // Even an unusually slow round with few cards can take part.
    chosen.push(pick ?? seen.find(kind => !chosen.includes(kind)) ?? seen[chosen.length % seen.length])
  }
  return chosen.map((kind, i) => {
    const since = BOSS_AT + i * BOSS_BEAT
    return newCard(round, { kind, n: MAX_TURNS + i, since, until: Math.min(PARADE_AT - LATE, since + BOSS_BEAT + 300), boss: true })
  })
}

export function play(round, places, { at }) {
  round.at = at
  if (places.some(place => place?.here)) round.blindSince = null
  else round.blindSince ??= at
  if (round.paused) {
    const cards = round.boss ?? [round.current]
    for (const card of cards) {
      if (card?.resolved === null) card.lanes = card.lanes.map(lane => lane.hit ? lane : { ...fresh(), hole: Infinity, quick: card.boss })
    }
    round.paused = false
  }
  if (at >= PARADE_AT) {
    for (const card of round.boss ?? []) judge(round, card, places, at)
    return
  }
  if (at >= BOSS_AT) {
    round.boss ??= startBoss(round)
    for (const card of round.boss) if (card.since <= at) judge(round, card, places, at)
    return
  }
  if (round.rally !== null) return
  let card = round.current
  if (card.resolved !== null && at >= card.resolved + PAYOFF_MS + WIPE_MS) {
    card = next(round, at)
    if (!card) { round.rally = at; round.boss = startBoss(round); return }
  }
  if (card.phase === DEMO && at >= card.since + WORD_MS) card.phase = PLAY
  judge(round, card, places, at)
}

export function show(round) {
  const { at } = round
  const boss = round.boss
  const last = boss?.findLast(card => card.since <= at)
  const card = last ?? round.current
  const phase = at >= PARADE_AT ? PARADE : last ? BOSS : round.rally !== null ? RALLY : card.phase
  const since = phase === PARADE ? PARADE_AT : phase === RALLY ? round.rally : card.since
  const speed = Number(at >= 24_000) + Number(at >= 49_000)
  // [move, phase, serial, start, act window, coconuts, score, direction,
  //  lane reactions, outcome, variant, payoff start, tempo, boss cues, retry, travel time]
  return [card.kind, phase, card.n, Math.round(since), Math.round(card.until - card.since), round.shells, round.score, card.way,
    card.lanes.map(lane => [lane.outcome ?? (lane.hit ? HIT : OPEN), lane.progress, lane.wonAt ?? -1]),
    card.outcome, card.variant, card.resolved === null ? -1 : Math.round(card.resolved), speed,
    boss?.map(beat => [beat.kind, beat.outcome]) ?? [], Number(card.retry), Math.round(card.contact - card.since)]
}

export function result({ score, each, shells }) { return { score, each, shells } }

function line(results) {
  return results.at(-1).shells ? 'Coconut parade!' : 'The coconuts turned into snacks!'
}

const game = bodyGame({
  sit: true, seconds: SECONDS, unit: ['point', 'points'], begin, play, show, result, line,
  // Brief gaps can finish an animation, then the base pauses the game clock.
  settling: round => round.at > 0 && !round.cameraOff &&
    (round.blindSince === null || round.at - round.blindSince < 2_900),
})

export const { body, actions, start, deadline, advance, act, seat, skip, tv, phone, finished, world, frame, scene, over } = game

export function step(state, inputs, random, room) {
  if (state.kind === 'play') {
    if (room?.closed) state.round.cameraOff = true
    if (state.still) state.round.paused = true
  }
  return game.step(state, inputs, random, room)
}
