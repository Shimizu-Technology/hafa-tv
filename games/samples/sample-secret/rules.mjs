// Secret Clue: one player sees a secret word and nobody else does. Everyone types one clue, the one with
// the word a true one and the others a bluff. Then everybody votes for the clue they believe.
//
// A round goes write -> vote -> show. `players` is who plays it, fixed when it starts.

import { allDone, littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

const WRITE_MS = { normal: 45_000, long: 90_000 }
const LITTLE_EXTRA_MS = 15_000 // The gentle help: more time to type when a little player is in.
const VOTE_MS = 25_000
const SHOW_MS = 7_000
const RIGHT = 2 // For voting for the true clue, and for the one who wrote it.

export const actions = {
  write: { from: 'any', fields: { text: { letters: 30 } } },
  vote: { from: 'any', fields: { entry: { min: 0, max: 7 } } },
  hide: { from: 'crown', fields: { entry: { min: 0, max: 7 } } },
}

export function start({ seats, options, data, used, now, random }) {
  const rounds = options.rounds === 'one' ? 1 : 2
  // First the words nobody has seen this evening. With too few left, the list starts again from the oldest.
  const fresh = shuffle(data.words.filter(word => !used.includes(word)), random)
  const words = [...fresh, ...used].slice(0, rounds)
  return startRound({ words, round: 0, time: options.time }, seats, now, random)
}

function startRound({ words, round, time }, seats, now, random) {
  const players = whoPlays(seats)
  const extra = littleOnes(seats).length > 0 ? LITTLE_EXTRA_MS : 0
  const state = {
    words, time, round: round + 1, step: 'write',
    players,
    knower: shuffle(players, random)[0] ?? null,
    clues: {}, // player id -> text
    entries: [], // once voting starts: { by, text, hidden }
    votes: {}, // player id -> index in entries
    dueAt: now + WRITE_MS[time] + extra,
  }
  return { state, window: true, used: [words[round]] } // Used once it's shown, so an early end wastes none.
}

export const deadline = state => state.dueAt

export function advance(state, { seats, now, random }) {
  if (state.step === 'write') return startVote(state, now, random)
  if (state.step === 'vote') return showWord(state, now)
  if (state.round === state.words.length) return { state: { ...state, step: 'over', dueAt: null } }
  return startRound(state, seats, now, random)
}

function startVote(state, now, random) {
  const entries = shuffle(Object.entries(state.clues), random).map(([by, text]) => ({ by, text, hidden: false }))
  if (entries.length < 2) return showWord({ ...state, entries }, now)
  return { state: { ...state, step: 'vote', entries, dueAt: now + VOTE_MS }, window: true }
}

// Points come here and not at the vote: scores are on every screen, so they would give it away.
function showWord(state, now) {
  const right = Object.keys(state.votes).filter(id => state.entries[state.votes[id]].by === state.knower)
  const points = Object.fromEntries(right.map(id => [id, RIGHT]))
  if (right.length > 0) points[state.knower] = RIGHT
  return { state: { ...state, step: 'show', dueAt: now + SHOW_MS }, points, window: true }
}

export function act(state, { seats, player, action, now, random }) {
  if (action.type === 'hide') {
    if (state.step === 'write' || !state.entries[action.entry]) return { refuse: 'not-now' }
    const entries = state.entries.map((entry, i) => (i === action.entry ? { ...entry, hidden: true } : entry))
    return { state: { ...state, entries } }
  }

  if (!state.players.includes(player.id)) return { refuse: 'not-you' }

  if (action.type === 'write') {
    if (state.step !== 'write') return { refuse: 'not-now' }
    if (Object.hasOwn(state.clues, player.id)) return { refuse: 'already' }
    const next = { ...state, clues: { ...state.clues, [player.id]: action.text } }
    return moveOn(next, seats, now, random) ?? { state: next, reply: { clue: action.text } }
  }

  if (state.step !== 'vote') return { refuse: 'not-now' }
  if (Object.hasOwn(state.votes, player.id)) return { refuse: 'already' }
  const entry = state.entries[action.entry]
  if (!entry || entry.hidden || entry.by === player.id) return { refuse: 'bad-choice' }
  const next = { ...state, votes: { ...state.votes, [player.id]: action.entry } }
  return moveOn(next, seats, now, random) ?? { state: next }
}

// Nobody left to wait for: go on before the time is up.
function moveOn(state, seats, now, random) {
  if (state.step === 'write' && allDone(seats, state.players, id => Object.hasOwn(state.clues, id))) {
    return startVote(state, now, random)
  }
  if (state.step === 'vote' && allDone(seats, state.players, id => Object.hasOwn(state.votes, id))) {
    return showWord(state, now)
  }
  return null
}

// Someone joined, left, went away or came back. Only a missing player can mean we're done waiting.
export function seat(state, { seats, now, random }) {
  return moveOn(state, seats, now, random) ?? { state }
}

export function skip(state, { now }) {
  if (state.step !== 'write' && state.step !== 'vote') return { refuse: 'not-now' }
  return { state: { ...state, step: 'show', votes: {}, dueAt: now + SHOW_MS } }
}

// What everybody may see. Who wrote a clue and what the word was stay in here until the round is shown.
function common(state) {
  const shown = state.step === 'show' || state.step === 'over'
  return {
    pill: `Word ${state.round} of ${state.words.length}`,
    step: state.step,
    ...(state.step === 'write' ? { durationMs: WRITE_MS[state.time] } : {}),
    ...(state.step === 'vote' ? { durationMs: VOTE_MS } : {}),
    entries: state.entries.map(({ by, text, hidden }) => ({
      text: hidden ? null : text,
      ...(shown ? { by, right: by === state.knower } : {}),
    })),
    ...(shown ? { word: state.words[state.round - 1], knower: state.knower } : {}),
  }
}

export function tv(state) {
  const done = state.step === 'write' ? state.clues : state.step === 'vote' ? state.votes : {}
  return { ...common(state), done: Object.keys(done) }
}

export function phone(state, { player }) {
  if (!state.players.includes(player.id)) return null
  const mine = state.entries.findIndex(entry => entry.by === player.id)
  return {
    ...common(state),
    ...(player.id === state.knower ? { secret: state.words[state.round - 1] } : {}),
    clue: state.clues[player.id] ?? null,
    mine: mine === -1 ? null : mine,
    vote: state.votes[player.id] ?? null,
  }
}

export function finished(state) {
  return state.step === 'over' ? { moment: { text: 'Best at spotting the true clue' } } : null
}
