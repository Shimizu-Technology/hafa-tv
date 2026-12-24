// Pure rules for Who's Most Likely To (`likely`).
//
// Core invariants:
// - Who voted for whom NEVER leaves the server in any byte:
//   - `tv()` and `phone()` expose only aggregate vote counts (`counts`) and `winners`, never voter->target maps.
//   - During `vote`, only `votedCount` and `voterCount` are broadcast (never `votedIds`).
//   - Even a voter's own phone receives only `voted: true|false` (never their target id) and `act` replies `{ voted: true }`.
//   - Crowd-match points (+1 for choosing with the biggest group) are accumulated privately and committed once at
//     game end so per-round score deltas on `players[i].score` can never reveal who voted for a round's winner.
// - Nobody ends the game feeling left out:
//   - `finished()` ranks nobody (`place: null` for every seat in the room).
//   - Every player receives one title from what they won (preferring solo and unique titles), or
//     "Suspiciously Innocent" if they won nothing. Points show small underneath.
// - Little player is checked at the start of each round; when any Little player is in the room, only questions
//   marked for children are drawn.
// - Someone who leaves stays on the current question's ballot (so indices never shift mid-tap) and is gone from
//   the next question. Someone who is removed disappears immediately without shifting indices.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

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
export const WRAP_MS = 1_500
export const FALLBACK_TITLE = 'Suspiciously Innocent'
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

function normalizeQuestions(data) {
  const raw = Array.isArray(data?.questions)
    ? data.questions
    : Array.isArray(data?.questions?.lines)
      ? data.questions.lines
      : Array.isArray(data?.likely)
        ? data.likely
        : Array.isArray(data?.likely?.lines)
          ? data.likely.lines
          : Array.isArray(data?.questions?.entries)
            ? data.questions.entries
            : Array.isArray(data?.likely?.entries)
              ? data.likely.entries
              : []
  const list = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i]
    if (!entry || typeof entry !== 'object') continue
    const text = typeof (entry.text ?? entry.prompt ?? entry.question) === 'string'
      ? (entry.text ?? entry.prompt ?? entry.question).trim()
      : ''
    if (!text) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `q-${i + 1}`
    if (seen.has(id)) continue
    seen.add(id)
    const title = trimTitle(entry.title ?? entry.award, 'Most Likely')
    const kids = Boolean(entry.kids ?? entry.little ?? entry.children)
    list.push({ id, text, title, kids })
  }
  return list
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

function roundParticipants(seats) {
  const active = whoPlays(seats)
  return active.length > 0 ? active : seats.map(seat => seat.id)
}

function startQuestion(state, seats, now) {
  const needKids = littleOnes(seats).length > 0
  const question = pickNextQuestion(state.pool, state.usedIds, needKids)
  const who = roundParticipants(seats)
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
      },
    },
    window: true,
  }
}

function tallyRound(state, now) {
  const { round } = state
  const tally = new Map()
  for (const id of round.candidates) {
    if (id !== null) tally.set(id, 0)
  }

  let totalVotes = 0
  for (const targetId of Object.values(round.votes)) {
    if (targetId !== null && tally.has(targetId)) {
      tally.set(targetId, tally.get(targetId) + 1)
      totalVotes++
    }
  }

  let maxVotes = 0
  for (const count of tally.values()) {
    if (count > maxVotes) maxVotes = count
  }

  const winners = maxVotes > 0
    ? [...tally.entries()].filter(([, count]) => count === maxVotes).map(([id]) => id)
    : []
  const winnerSet = new Set(winners)

  const counts = [...tally.entries()].map(([id, count]) => ({ id, count }))

  // Accumulate crowd-match points privately on the server; released once at game end.
  const crowdPoints = { ...state.crowdPoints }
  if (winners.length > 0) {
    for (const [voterId, targetId] of Object.entries(round.votes)) {
      if (winnerSet.has(targetId)) {
        crowdPoints[voterId] = (crowdPoints[voterId] ?? 0) + 1
      }
    }
  }

  // Record won titles for each round winner.
  const wins = { ...state.wins }
  if (winners.length > 0) {
    const share = totalVotes > 0 ? maxVotes / totalVotes : 0
    const solo = winners.length === 1
    for (const winnerId of winners) {
      const prior = wins[winnerId] ?? []
      wins[winnerId] = [
        ...prior,
        {
          round: state.roundNumber,
          title: round.question.title,
          votes: maxVotes,
          share,
          solo,
        },
      ]
    }
  }

  const hasVotes = totalVotes > 0
  return {
    state: {
      ...state,
      phase: hasVotes ? 'tally' : 'show',
      dueAt: now + (hasVotes ? TALLY_MS : EMPTY_SHOW_MS),
      crowdPoints,
      wins,
      round: {
        ...round,
        counts,
        winners,
        totalVotes,
      },
    },
    window: true,
  }
}

function filterPoints(crowdPoints, seats) {
  const present = new Set(seats.map(seat => seat.id))
  const out = {}
  for (const [id, n] of Object.entries(crowdPoints)) {
    if (present.has(id) && n > 0) out[id] = n
  }
  return out
}

function finishGame(state, seats) {
  return {
    state: {
      ...state,
      phase: 'done',
      dueAt: null,
      seatOrder: seats.map(seat => seat.id),
    },
    points: filterPoints(state.crowdPoints, seats),
  }
}

function countActiveVoters(seats, who) {
  const active = seats.filter(seat => who.includes(seat.id) && !seat.away)
  return active.length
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
    if (list.length === 0) {
      assigned.set(id, FALLBACK_TITLE)
      continue
    }
    const unique = list.find(w => !usedTitles.has(w.title))
    const chosen = unique ? unique.title : list[0].title
    usedTitles.add(chosen)
    assigned.set(id, chosen)
  }

  return assigned
}

export function start({ seats, options = {}, data = {}, now, random }) {
  const total = QUESTION_COUNTS[options?.questions] ?? DEFAULT_QUESTIONS
  const all = normalizeQuestions(data)
  if (all.length < total) {
    throw new Error(`likely: need at least ${total} questions, got ${all.length}`)
  }

  // Keep enough shuffled kids questions AND shuffled general questions in state so Little can toggle on any round.
  const shuffledAll = shuffle(all, random)
  const kidsPool = shuffledAll.filter(q => q.kids).slice(0, total)
  const generalPool = shuffledAll.slice(0, total)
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
      crowdPoints: {},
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
    return tallyRound(synced, now)
  }

  if (synced.phase === 'tally') {
    return {
      state: {
        ...synced,
        phase: 'show',
        dueAt: now + SHOW_MS,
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

  if (synced.phase === 'wrap') {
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
      ...tallyRound(nextState, now),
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

  if (change === 'removed') {
    const wins = { ...next.wins }
    delete wins[player.id]
    const crowdPoints = { ...next.crowdPoints }
    delete crowdPoints[player.id]
    next = { ...next, wins, crowdPoints }

    if (next.round) {
      const wasCandidate = next.round.candidates.includes(player.id)
      const candidates = next.round.candidates.map(id => (id === player.id ? null : id))
      const votes = {}
      for (const [voterId, targetId] of Object.entries(next.round.votes)) {
        if (voterId !== player.id && targetId !== player.id) votes[voterId] = targetId
      }
      const counts = next.round.counts
        ? next.round.counts.filter(item => item.id !== player.id)
        : null
      const winners = next.round.winners
        ? next.round.winners.filter(id => id !== player.id)
        : null
      next = {
        ...next,
        round: {
          ...next.round,
          candidates,
          votes,
          counts,
          winners,
        },
      }
      if (next.phase === 'vote') {
        if (allDone(seats, next.round.who, id => Object.hasOwn(next.round.votes, id))) {
          return tallyRound(next, now)
        }
        if (wasCandidate) return { state: next, window: true }
      }
    }
  }

  if (next.phase === 'vote' && next.round && (change === 'left' || change === 'removed' || change === 'away')) {
    if (allDone(seats, next.round.who, id => Object.hasOwn(next.round.votes, id))) {
      return tallyRound(next, now)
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
  // Skipping the last question moves to a brief wrap beat so advance() commits prior rounds' points cleanly.
  return {
    state: {
      ...synced,
      phase: 'wrap',
      dueAt: now + WRAP_MS,
      round: null,
    },
    window: true,
  }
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

  if (state.phase === 'show') {
    return {
      phase: 'show',
      pill,
      round: state.roundNumber,
      total: state.total,
      question: state.round.question.text,
      title: state.round.question.title,
      counts: state.round.counts,
      winners: state.round.winners,
      durationMs: state.round.totalVotes > 0 ? SHOW_MS : EMPTY_SHOW_MS,
    }
  }

  return {
    phase: 'wrap',
    pill: 'Final Titles',
    total: state.total,
    durationMs: WRAP_MS,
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

  if (state.phase === 'wrap' || state.phase === 'done') {
    return {
      phase: 'wrap',
      pill: 'Final Titles',
      total: state.total,
      durationMs: WRAP_MS,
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
    durationMs: state.round.totalVotes > 0 ? SHOW_MS : EMPTY_SHOW_MS,
  }
}

export function finished(state) {
  if (state.phase !== 'done') return null
  const assigned = assignTitles(state.seatOrder, state.wins)
  const anyWon = state.seatOrder.some(id => (state.wins[id]?.length ?? 0) > 0)
  const standings = state.seatOrder.map(id => ({
    id,
    place: null,
    note: assigned.get(id) ?? FALLBACK_TITLE,
  }))
  return {
    standings,
    moment: {
      text: anyWon ? 'The family has spoken!' : 'Everyone stayed suspiciously innocent!',
      ids: [...state.seatOrder],
    },
  }
}
