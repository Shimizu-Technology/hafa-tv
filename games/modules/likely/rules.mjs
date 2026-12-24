// Pure rules for Who's Most Likely To (`likely`).
//
// Core invariants:
// - Who voted for whom NEVER leaves the server in any byte:
//   - `tv()` and `phone()` expose only aggregate vote counts (`counts`, in seat order) and `winners`,
//     never voter->target maps.
//   - During `vote`, only `votedCount` and `voterCount` are broadcast (never `votedIds`).
//   - Even a voter's own phone receives only `voted: true|false` (never their target id) and `act` replies `{ voted: true }`.
//   - No points are awarded at all (titles only), so scores can never unmask secret votes.
// - Nobody ends the game feeling left out:
//   - `finished()` ranks nobody (`place: null` for every seat in the room).
//   - Every player receives one title from what they won (preferring solo and strongest wins, distinct when possible),
//     or a distinct kind fallback title (starting with "Suspiciously Innocent") if they won nothing.
// - Everyone in the room when a question starts is on the ballot (away or not), so a player whose phone locked
//   stays on the TV and can still vote if they return before voting closes.
// - Someone who leaves or is removed is left out of the count; during reveal, winners recompute from remaining counts.
// - Little player is checked at the start of each round; when any Little player is in the room, only children's lines play.
// - Questions come from `loadWords()` via `./questions.mjs` and `used` prevents repeats across games in an evening.

import { allDone, littleOnes, shuffle } from '../../rounds.mjs'
import { QUESTIONS } from './questions.mjs'

export const QUESTION_COUNTS = Object.freeze({
  q5: 5,
  q8: 8,
  q12: 12,
})
export const DEFAULT_QUESTIONS = 8
export const INTRO_MS = 5_000
export const PROMPT_MS = 4_000
export const VOTE_MS = 15_000
export const TALLY_MS = 4_000
export const SHOW_MS = 9_000
export const EMPTY_SHOW_MS = 4_000
export const FALLBACK_TITLE = 'Suspiciously Innocent'
export const FALLBACK_TITLES = Object.freeze([
  'Suspiciously Innocent',
  'Keeping It Smooth',
  'Quietly Unbothered',
  'Totally Off the Hook',
  'Under the Radar',
  'Mystery Guest',
  'Low-Key Legend',
  'Too Cool to Catch',
])
export const MAX_TITLE_LETTERS = 28

export const actions = Object.freeze({
  vote: Object.freeze({
    from: 'any',
    fields: Object.freeze({
      pick: Object.freeze({ min: 0, max: 7 }),
    }),
  }),
})

function trimTitle(raw, fallback) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return fallback
  const chars = [...text]
  return chars.length <= MAX_TITLE_LETTERS ? text : chars.slice(0, MAX_TITLE_LETTERS).join('').trim()
}

// Single input layout: an array of `{ id, text, title, kids }`.
function normalizeQuestions(raw) {
  if (!Array.isArray(raw)) return []
  const list = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i]
    if (!entry || typeof entry !== 'object') continue
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!text || !id || seen.has(id)) continue
    seen.add(id)
    list.push({
      id,
      text,
      title: trimTitle(entry.title, 'Most Likely'),
      kids: Boolean(entry.kids),
    })
  }
  return list
}

// Order questions with unseen ones first (shuffled), then oldest-used ones if the pool wraps.
function orderPool(all, used, random) {
  const usedIndex = new Map(used.map((id, i) => [id, i]))
  const fresh = shuffle(all.filter(q => !usedIndex.has(q.id)), random)
  const seenBefore = all
    .filter(q => usedIndex.has(q.id))
    .sort((a, b) => usedIndex.get(a.id) - usedIndex.get(b.id))
  return [...fresh, ...seenBefore]
}

function pickNextQuestion(pool, usedIds, needKids) {
  const used = new Set(usedIds)
  if (needKids) {
    const kidPick = pool.find(q => q.kids && !used.has(q.id))
    if (kidPick) return kidPick
  }
  const anyPick = pool.find(q => !used.has(q.id))
  if (!anyPick) throw new Error('likely: not enough questions in data')
  return anyPick
}

function startQuestion(state, seats, now) {
  const needKids = littleOnes(seats).length > 0
  const question = pickNextQuestion(state.pool, state.usedIds, needKids)
  // Everyone currently in the room is on the ballot, away or not, so returning players can still vote.
  const who = seats.map(seat => seat.id)
  const nextNumber = state.roundNumber + 1
  return {
    state: {
      ...state,
      phase: 'prompt',
      roundNumber: nextNumber,
      usedIds: [...state.usedIds, question.id],
      dueAt: now + PROMPT_MS,
      round: {
        question,
        who,
        candidates: [...who],
        votes: {},
        counts: null,
        winners: null,
        totalVotes: 0,
        hadVotes: false,
      },
    },
    window: true,
    used: [question.id],
  }
}

function computeWinners(counts) {
  let maxVotes = 0
  for (const item of counts) {
    if (item.count > maxVotes) maxVotes = item.count
  }
  if (maxVotes === 0) return { maxVotes: 0, winners: [] }
  return {
    maxVotes,
    winners: counts.filter(item => item.count === maxVotes).map(item => item.id),
  }
}

function recordRoundWins(priorWins, roundNumber, title, winners, maxVotes, totalVotes) {
  const wins = {}
  for (const [id, list] of Object.entries(priorWins)) {
    const kept = list.filter(entry => entry.round !== roundNumber)
    if (kept.length > 0) wins[id] = kept
  }
  if (winners.length === 0) return wins
  const share = totalVotes > 0 ? maxVotes / totalVotes : 0
  const solo = winners.length === 1
  for (const winnerId of winners) {
    const prev = wins[winnerId] ?? []
    wins[winnerId] = [
      ...prev,
      {
        round: roundNumber,
        title,
        votes: maxVotes,
        share,
        solo,
      },
    ]
  }
  return wins
}

function tallyRound(state, seats, now) {
  const { round } = state
  const presentIds = new Set(seats.map(seat => seat.id))
  const tally = new Map()
  for (const id of round.candidates) {
    if (id !== null && presentIds.has(id)) tally.set(id, 0)
  }

  let totalVotes = 0
  for (const [voterId, targetId] of Object.entries(round.votes)) {
    if (presentIds.has(voterId) && targetId !== null && tally.has(targetId)) {
      tally.set(targetId, tally.get(targetId) + 1)
      totalVotes++
    }
  }

  const counts = [...tally.entries()].map(([id, count]) => ({ id, count }))
  const { maxVotes, winners } = computeWinners(counts)
  const wins = recordRoundWins(state.wins, state.roundNumber, round.question.title, winners, maxVotes, totalVotes)

  const hasVotes = totalVotes > 0
  return {
    state: {
      ...state,
      phase: hasVotes ? 'tally' : 'show',
      dueAt: now + (hasVotes ? TALLY_MS : EMPTY_SHOW_MS),
      wins,
      round: {
        ...round,
        counts,
        winners,
        totalVotes,
        hadVotes: hasVotes,
      },
    },
    window: true,
  }
}

function finishGame(state, seats) {
  return {
    state: {
      ...state,
      phase: 'done',
      dueAt: null,
      seatOrder: seats.map(seat => seat.id),
    },
  }
}

function countActiveVoters(seats, who) {
  return seats.filter(seat => who.includes(seat.id) && !seat.away).length
}

function countVotesFromActive(seats, who, votes) {
  const activeIds = new Set(seats.filter(seat => who.includes(seat.id) && !seat.away).map(seat => seat.id))
  let n = 0
  for (const voterId of Object.keys(votes)) {
    if (activeIds.has(voterId)) n++
  }
  return n
}

function assignTitles(seatOrder, wins) {
  const sortedWins = new Map()
  for (const id of seatOrder) {
    const list = [...(wins[id] ?? [])]
    list.sort((a, b) => {
      if (a.solo !== b.solo) return a.solo ? -1 : 1
      if (b.share !== a.share) return b.share - a.share
      if (b.votes !== a.votes) return b.votes - a.votes
      return b.round - a.round
    })
    sortedWins.set(id, list)
  }

  // Assign players with fewer distinct won titles first so unique titles don't collide unnecessarily.
  const order = [...seatOrder].sort((a, b) => {
    const da = new Set(sortedWins.get(a).map(w => w.title)).size
    const db = new Set(sortedWins.get(b).map(w => w.title)).size
    if (da !== db) return da - db
    return seatOrder.indexOf(a) - seatOrder.indexOf(b)
  })

  const usedTitles = new Set()
  const assigned = new Map()

  for (const id of order) {
    const list = sortedWins.get(id)
    if (list.length === 0) continue
    const unique = list.find(w => !usedTitles.has(w.title))
    const chosen = unique ? unique.title : list[0].title
    usedTitles.add(chosen)
    assigned.set(id, chosen)
  }

  // Give each player who won nothing a distinct kind fallback title (starting with "Suspiciously Innocent").
  let fallbackIdx = 0
  for (const id of seatOrder) {
    if (assigned.has(id)) continue
    assigned.set(id, FALLBACK_TITLES[fallbackIdx % FALLBACK_TITLES.length])
    fallbackIdx++
  }

  return assigned
}

export function start({ seats, options = {}, data = {}, used = [], now, random }) {
  const total = QUESTION_COUNTS[options?.questions] ?? DEFAULT_QUESTIONS
  const all = normalizeQuestions(data?.questions ?? QUESTIONS)
  if (all.length < total) {
    throw new Error(`likely: need at least ${total} questions, got ${all.length}`)
  }

  // Keep enough ordered kids questions AND general questions so Little can toggle on any round
  // while avoiding questions already played earlier in the evening (`used`).
  const ordered = orderPool(all, used, random)
  const kidsPool = ordered.filter(q => q.kids).slice(0, total)
  const generalPool = ordered.slice(0, total)
  const seen = new Set()
  const pool = []
  for (const q of [...generalPool, ...kidsPool]) {
    if (!seen.has(q.id)) {
      seen.add(q.id)
      pool.push(q)
    }
  }

  return {
    state: {
      phase: 'intro',
      roundNumber: 0,
      total,
      dueAt: now + INTRO_MS,
      pool,
      usedIds: [],
      seatOrder: seats.map(seat => seat.id),
      wins: {},
      round: null,
    },
  }
}

export function deadline(state) {
  return state.dueAt
}

export function advance(state, { seats, now }) {
  const seatOrder = seats.map(seat => seat.id)
  const synced = { ...state, seatOrder }

  if (synced.phase === 'intro') {
    return startQuestion(synced, seats, now)
  }

  if (synced.phase === 'prompt') {
    return {
      state: {
        ...synced,
        phase: 'vote',
        dueAt: now + VOTE_MS,
      },
      window: true,
    }
  }

  if (synced.phase === 'vote') {
    return tallyRound(synced, seats, now)
  }

  if (synced.phase === 'tally') {
    const hasWinners = (synced.round?.winners?.length ?? 0) > 0
    return {
      state: {
        ...synced,
        phase: 'show',
        dueAt: now + (hasWinners ? SHOW_MS : EMPTY_SHOW_MS),
      },
      window: true,
    }
  }

  if (synced.phase === 'show') {
    if (synced.roundNumber < synced.total) {
      return startQuestion(synced, seats, now)
    }
    return finishGame(synced, seats)
  }

  return { state: synced }
}

export function act(state, { seats, player, action, now }) {
  if (state.phase !== 'vote' || !state.round) return { refuse: 'not-now' }
  if (!state.round.who.includes(player.id)) return { refuse: 'not-you' }
  if (Object.hasOwn(state.round.votes, player.id)) return { refuse: 'already' }

  const { pick } = action
  if (pick < 0 || pick >= state.round.candidates.length) return { refuse: 'bad-choice' }
  const targetId = state.round.candidates[pick]
  if (targetId === null) return { refuse: 'bad-choice' }

  const votes = { ...state.round.votes, [player.id]: targetId }
  const nextState = {
    ...state,
    seatOrder: seats.map(seat => seat.id),
    round: {
      ...state.round,
      votes,
    },
  }

  if (allDone(seats, nextState.round.who, id => Object.hasOwn(votes, id))) {
    return {
      ...tallyRound(nextState, seats, now),
      reply: { voted: true },
    }
  }

  return {
    state: nextState,
    reply: { voted: true },
  }
}

export function seat(state, { seats, player, change, now }) {
  const seatOrder = seats.map(s => s.id)
  let next = { ...state, seatOrder }

  if (change === 'left' || change === 'removed') {
    const wins = { ...next.wins }
    delete wins[player.id]
    next = { ...next, wins }

    if (next.round) {
      const wasCandidate = next.round.candidates.includes(player.id)
      const candidates = next.round.candidates.map(id => (id === player.id ? null : id))
      const votes = {}
      for (const [voterId, targetId] of Object.entries(next.round.votes)) {
        if (voterId !== player.id && targetId !== player.id) votes[voterId] = targetId
      }

      if (next.phase === 'tally' || next.phase === 'show') {
        // Leave the departed player out of the count and recompute winners from whoever remains.
        const counts = (next.round.counts ?? []).filter(item => item.id !== player.id)
        const totalVotes = counts.reduce((sum, item) => sum + item.count, 0)
        const { maxVotes, winners } = computeWinners(counts)
        const updatedWins = recordRoundWins(
          next.wins,
          next.roundNumber,
          next.round.question.title,
          winners,
          maxVotes,
          totalVotes,
        )
        const dueAt = next.phase === 'show' && winners.length === 0
          ? Math.min(next.dueAt, now + EMPTY_SHOW_MS)
          : next.dueAt
        next = {
          ...next,
          dueAt,
          wins: updatedWins,
          round: {
            ...next.round,
            candidates,
            votes,
            counts,
            winners,
            totalVotes,
          },
        }
        return { state: next }
      }

      next = {
        ...next,
        round: {
          ...next.round,
          candidates,
          votes,
        },
      }
      if (next.phase === 'vote') {
        if (allDone(seats, next.round.who, id => Object.hasOwn(next.round.votes, id))) {
          return tallyRound(next, seats, now)
        }
        if (wasCandidate) return { state: next, window: true }
      }
    }
  }

  if (next.phase === 'vote' && next.round && change === 'away') {
    if (allDone(seats, next.round.who, id => Object.hasOwn(next.round.votes, id))) {
      return tallyRound(next, seats, now)
    }
  }

  return { state: next }
}

export function skip(state, { seats, now }) {
  if (state.phase !== 'prompt' && state.phase !== 'vote') {
    return { refuse: 'not-now' }
  }
  const synced = { ...state, seatOrder: seats.map(s => s.id) }
  if (synced.roundNumber < synced.total) {
    return startQuestion(synced, seats, now)
  }
  return finishGame(synced, seats)
}

export function tv(state, { seats }) {
  if (state.phase === 'intro') {
    return {
      phase: 'intro',
      pill: 'Get Ready',
      total: state.total,
      durationMs: INTRO_MS,
    }
  }

  const pill = `Question ${state.roundNumber} of ${state.total}`

  if (state.phase === 'prompt') {
    return {
      phase: 'prompt',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      candidates: state.round.candidates.filter(id => id !== null),
      durationMs: PROMPT_MS,
    }
  }

  if (state.phase === 'vote') {
    return {
      phase: 'vote',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      candidates: state.round.candidates.filter(id => id !== null),
      votedCount: countVotesFromActive(seats, state.round.who, state.round.votes),
      voterCount: countActiveVoters(seats, state.round.who),
      durationMs: VOTE_MS,
    }
  }

  if (state.phase === 'tally') {
    return {
      phase: 'tally',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      counts: state.round.counts,
      durationMs: TALLY_MS,
    }
  }

  return {
    phase: 'show',
    pill,
    round: state.roundNumber,
    total: state.total,
    question: state.round.question.text,
    title: state.round.question.title,
    counts: state.round.counts,
    winners: state.round.winners,
    hadVotes: state.round.hadVotes,
    durationMs: state.round.winners.length > 0 ? SHOW_MS : EMPTY_SHOW_MS,
  }
}

export function phone(state, { seats, player }) {
  if (state.phase === 'intro') {
    return {
      phase: 'intro',
      pill: 'Get Ready',
      total: state.total,
      durationMs: INTRO_MS,
    }
  }

  if (!state.round || !state.round.who.includes(player.id)) {
    return null
  }

  const pill = `Question ${state.roundNumber} of ${state.total}`

  if (state.phase === 'prompt') {
    return {
      phase: 'prompt',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      durationMs: PROMPT_MS,
    }
  }

  if (state.phase === 'vote') {
    return {
      phase: 'vote',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      candidates: state.round.candidates,
      voted: Object.hasOwn(state.round.votes, player.id),
      votedCount: countVotesFromActive(seats, state.round.who, state.round.votes),
      voterCount: countActiveVoters(seats, state.round.who),
      durationMs: VOTE_MS,
    }
  }

  if (state.phase === 'tally') {
    return {
      phase: 'tally',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      durationMs: TALLY_MS,
    }
  }

  return {
    phase: 'show',
    pill,
    round: state.roundNumber,
    total: state.total,
    question: state.round.question.text,
    title: state.round.question.title,
    counts: state.round.counts,
    winners: state.round.winners,
    hadVotes: state.round.hadVotes,
    durationMs: state.round.winners.length > 0 ? SHOW_MS : EMPTY_SHOW_MS,
  }
}

export function finished(state, { seats, early = false } = {}) {
  if (state.phase !== 'done' && !early) return null
  const order = Array.isArray(seats) ? seats.map(seat => seat.id) : state.seatOrder
  const assigned = assignTitles(order, state.wins)
  const anyWon = order.some(id => (state.wins[id]?.length ?? 0) > 0)
  const standings = order.map(id => ({
    id,
    place: null,
    note: assigned.get(id) ?? FALLBACK_TITLE,
  }))
  return {
    standings,
    moment: {
      text: anyWon ? 'The family has spoken!' : 'Everyone stayed off the hook!',
      ids: [...order],
    },
  }
}
