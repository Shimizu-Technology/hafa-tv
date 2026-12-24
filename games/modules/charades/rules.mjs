// Pure rules for Charades (`charades`).
//
// Turn flow:
//   1. `ready` (5 s): TV shows "Get ready" and the actor's animal; actor's phone shows the first
//      word (plus a picture when Little); guessers wait; latecomers see "You're in next".
//   2. `acting` (45 s or 60 s): big clock on TV; actor taps `got-it` or `pass` (up to 2 passes).
//      Every fresh word raises the stage window so a double tap cannot skip a word.
//   3. `pick` (up to 8 s, 3+ active players): clock pauses (up to 18 s total per turn) while the
//      actor taps who guessed first (or "Everyone"). With 1 active guesser, `got-it` credits both
//      immediately without an extra screen.
//   4. `turn-reveal` (3 s): time is up; TV shows the last word for 3 s, then the next actor starts.
//
// Secret invariant:
//   No active word or picture ever appears in `tv()`, in any guesser's `phone()`, or in an action
//   reply before that word is done (`got-it` settled, `pass`, or time up).

import { littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const READY_MS = 5_000
export const TURN_MS_SHORT = 45_000
export const TURN_MS_LONG = 60_000
export const WORD_REVEAL_MS = 3_000
export const PICK_TIMEOUT_MS = 8_000
export const MAX_PICK_PAUSE_MS = 18_000
export const MAX_PASSES = 2
export const MAX_TURNS = 16
export const GOAL_LINE = 'Act it out. No talking!'

export const actions = Object.freeze({
  'got-it': Object.freeze({ from: 'any', fields: Object.freeze({}) }),
  pass: Object.freeze({ from: 'any', fields: Object.freeze({}) }),
  pick: Object.freeze({
    from: 'any',
    fields: Object.freeze({
      guesser: Object.freeze({ letters: 16 }),
    }),
  }),
})

function pictureLabel(key) {
  return key
    .split('-')
    .map(part => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join(' ')
}

function normalizeEntry(raw, fallbackLevel = 'easy') {
  if (typeof raw === 'string') {
    const word = raw.trim()
    return word ? { word, level: fallbackLevel, picture: null } : null
  }
  if (!raw || typeof raw !== 'object') return null
  const word = typeof raw.word === 'string' ? raw.word.trim() : ''
  if (!word) return null
  const rawLevel = raw.level ?? raw.difficulty ?? fallbackLevel
  const level = rawLevel === 'hard' ? 'hard' : rawLevel === 'middle' || rawLevel === 'medium' ? 'middle' : 'easy'
  const rawPicture = raw.picture ?? raw.art ?? null
  const picture = typeof rawPicture === 'string' && rawPicture.trim() !== '' ? rawPicture.trim() : null
  return { word, level, picture }
}

function uniqueEntries(list) {
  const seen = new Set()
  const unique = []
  for (const entry of list) {
    const key = entry.word.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(entry)
  }
  return unique
}

function normalizeWords(data) {
  const source = data?.words ?? data
  const words = []
  const pictures = []

  if (Array.isArray(source)) {
    for (const item of source) {
      const entry = normalizeEntry(item, 'easy')
      if (entry) words.push(entry)
    }
  } else if (source && typeof source === 'object') {
    if (Array.isArray(source.pictures)) {
      for (const item of source.pictures) {
        const key = typeof item === 'string' ? item.trim() : ''
        if (key) pictures.push({ word: pictureLabel(key), level: 'easy', picture: key })
      }
    }
    if (Array.isArray(source.words)) {
      for (const item of source.words) {
        const entry = normalizeEntry(item, 'easy')
        if (entry) words.push(entry)
      }
    } else {
      for (const [bucket, level] of [['easy', 'easy'], ['middle', 'middle'], ['medium', 'middle'], ['hard', 'hard']]) {
        if (!Array.isArray(source[bucket])) continue
        for (const item of source[bucket]) {
          const entry = normalizeEntry(item, level)
          if (entry) words.push(entry)
        }
      }
    }
  }

  const uniqueWords = uniqueEntries(words)
  const uniquePictures = uniqueEntries(pictures.length > 0 ? pictures : uniqueWords.filter(e => e.picture !== null))
  if (uniqueWords.length === 0 && uniquePictures.length === 0) {
    throw new Error('charades requires at least one word in data/words.json')
  }
  return {
    words: uniqueWords.length > 0 ? uniqueWords : uniquePictures,
    pictures: uniquePictures,
  }
}

function buildPools({ words, pictures }, wordsOption) {
  const easy = words.filter(e => e.level === 'easy')
  const hard = words.filter(e => e.level === 'hard')
  let normalPool
  if (wordsOption === 'easy') normalPool = easy.length > 0 ? easy : words
  else if (wordsOption === 'hard') normalPool = hard.length > 0 ? hard : words
  else normalPool = words
  const littlePool = pictures.length > 0 ? pictures : (easy.length > 0 ? easy : words)
  return { normalPool, littlePool }
}

function drawWord(state, isLittle, random, avoidWord = null) {
  const deckKey = isLittle ? 'littleDeck' : 'normalDeck'
  const poolKey = isLittle ? 'littlePool' : 'normalPool'
  const usedSet = new Set(state.usedWords)
  let deck = [...state[deckKey]]
  let chosenIndex = deck.findIndex(entry => !usedSet.has(entry.word) && entry.word !== avoidWord)

  if (chosenIndex === -1) {
    // Pool exhausted or remaining entries were already seen in the other pool: reshuffle cleanly.
    const fresh = shuffle(state[poolKey], random)
    chosenIndex = fresh.findIndex(entry => entry.word !== avoidWord)
    if (chosenIndex === -1) chosenIndex = 0
    deck = fresh
  }

  const chosen = deck[chosenIndex]
  const nextDeck = [...deck.slice(0, chosenIndex), ...deck.slice(chosenIndex + 1)]
  const usedWords = usedSet.has(chosen.word) ? state.usedWords : [...state.usedWords, chosen.word]
  return {
    card: { word: chosen.word, picture: chosen.picture },
    patch: { [deckKey]: nextDeck, usedWords },
  }
}

function activeGuessersFor(turn, seats) {
  const present = new Set(seats.filter(seat => !seat.away).map(seat => seat.id))
  return turn.who.filter(id => id !== turn.actorId && present.has(id))
}

function popNextActor(queue, seats) {
  const byId = new Map(seats.map(seat => [seat.id, seat]))
  const rest = [...queue]
  while (rest.length > 0) {
    const next = rest.shift()
    const seat = byId.get(next.id)
    if (seat && !seat.away) return { entry: next, remainingQueue: rest }
  }
  return { entry: null, remainingQueue: [] }
}

function startNextTurn(state, seats, now, random) {
  const { entry, remainingQueue } = popNextActor(state.turnQueue, seats)
  if (!entry) {
    return {
      state: { ...state, done: true, turnQueue: [], turn: null },
      window: true,
    }
  }
  const actorId = entry.id
  const whoSet = new Set(whoPlays(seats))
  whoSet.add(actorId)
  const who = seats.filter(seat => whoSet.has(seat.id)).map(seat => seat.id)
  const actorLittle = littleOnes(seats).includes(actorId)
  const { card, patch } = drawWord(state, actorLittle, random, null)
  const nextState = {
    ...state,
    ...patch,
    done: false,
    turnsStarted: state.turnsStarted + 1,
    currentPass: entry.pass,
    turnQueue: remainingQueue,
    turn: {
      actorId,
      actorLittle,
      who,
      phase: 'ready',
      endsAt: now + READY_MS,
      clockLeftMs: null,
      pickStartedAt: null,
      pickPauseUsedMs: 0,
      passesLeft: MAX_PASSES,
      wordIndex: 1,
      scored: 0,
      passed: 0,
      current: card,
      pendingWord: null,
      pickCandidates: [],
      lastReveal: null,
    },
  }
  return { state: nextState, window: true }
}

function applyPoints(state, actorId, guesserIds) {
  const points = {}
  const scores = { ...state.scores }
  const actorPoints = { ...state.actorPoints }
  const guesserPoints = { ...state.guesserPoints }

  if (state.seatIds.includes(actorId)) {
    points[actorId] = (points[actorId] ?? 0) + 1
    scores[actorId] = (scores[actorId] ?? 0) + 1
    actorPoints[actorId] = (actorPoints[actorId] ?? 0) + 1
  }
  for (const id of guesserIds) {
    if (id === actorId || !state.seatIds.includes(id)) continue
    points[id] = (points[id] ?? 0) + 1
    scores[id] = (scores[id] ?? 0) + 1
    guesserPoints[id] = (guesserPoints[id] ?? 0) + 1
  }
  return {
    points,
    patch: {
      scores,
      actorPoints,
      guesserPoints,
      familyTotal: state.familyTotal + 1,
    },
  }
}

function settlePick(state, seats, guesserIds, guesserLabel, now, random) {
  const { turn } = state
  const { points, patch: scorePatch } = applyPoints(state, turn.actorId, guesserIds)
  const elapsed = Math.max(0, now - (turn.pickStartedAt ?? now))
  const remainingBudget = Math.max(0, MAX_PICK_PAUSE_MS - turn.pickPauseUsedMs)
  const paused = Math.min(elapsed, remainingBudget)
  const nextClockLeftMs = Math.max(0, (turn.clockLeftMs ?? 0) - (elapsed - paused))
  const nextPickPauseUsedMs = turn.pickPauseUsedMs + paused
  const revealSeq = state.revealSeq + 1
  const doneWord = turn.pendingWord
  const lastReveal = {
    seq: revealSeq,
    word: doneWord.word,
    picture: turn.actorLittle ? doneWord.picture : null,
    outcome: 'got-it',
    guesserId: guesserLabel,
    until: now + WORD_REVEAL_MS,
  }

  if (nextClockLeftMs <= 0) {
    return {
      state: {
        ...state,
        ...scorePatch,
        revealSeq,
        turn: {
          ...turn,
          phase: 'turn-reveal',
          endsAt: now + WORD_REVEAL_MS,
          clockLeftMs: 0,
          pickStartedAt: null,
          pickPauseUsedMs: nextPickPauseUsedMs,
          scored: turn.scored + 1,
          current: null,
          pendingWord: null,
          pickCandidates: [],
          lastReveal,
        },
      },
      points,
      window: true,
    }
  }

  const { card, patch: deckPatch } = drawWord(state, turn.actorLittle, random, doneWord.word)
  return {
    state: {
      ...state,
      ...scorePatch,
      ...deckPatch,
      revealSeq,
      turn: {
        ...turn,
        phase: 'acting',
        endsAt: now + nextClockLeftMs,
        clockLeftMs: null,
        pickStartedAt: null,
        pickPauseUsedMs: nextPickPauseUsedMs,
        wordIndex: turn.wordIndex + 1,
        scored: turn.scored + 1,
        current: card,
        pendingWord: null,
        pickCandidates: [],
        lastReveal,
      },
    },
    points,
    window: true,
  }
}

function visibleReveal(turn, now) {
  if (!turn.lastReveal) return null
  if (turn.phase === 'turn-reveal') {
    return {
      seq: turn.lastReveal.seq,
      word: turn.lastReveal.word,
      picture: turn.lastReveal.picture,
      outcome: turn.lastReveal.outcome,
      guesserId: turn.lastReveal.guesserId,
      showMs: Math.max(0, turn.endsAt - now),
    }
  }
  if (turn.phase === 'acting' && now < turn.lastReveal.until) {
    return {
      seq: turn.lastReveal.seq,
      word: turn.lastReveal.word,
      picture: turn.lastReveal.picture,
      outcome: turn.lastReveal.outcome,
      guesserId: turn.lastReveal.guesserId,
      showMs: Math.max(0, turn.lastReveal.until - now),
    }
  }
  return null
}

function phaseDurationMs(state, phase) {
  if (phase === 'ready') return READY_MS
  if (phase === 'acting') return state.turnDurationMs
  if (phase === 'pick') return null
  if (phase === 'turn-reveal') return WORD_REVEAL_MS
  return null
}

function clockLeft(turn, now) {
  if (turn.phase === 'acting') return Math.max(0, turn.endsAt - now)
  if (turn.phase === 'pick') return Math.max(0, turn.clockLeftMs ?? 0)
  if (turn.phase === 'turn-reveal') return 0
  return null
}

function totalTurnsCount(state) {
  return state.turnsStarted + state.turnQueue.length
}

export function start({ seats, options = {}, data = {}, now, random }) {
  const wordsOption = options.words === 'easy' || options.words === 'hard' ? options.words : 'mixed'
  const turnsOption = options.turns === 'once' || options.turns === 'twice' ? options.turns : 'auto'
  const timeOption = options.time === 's60' ? 's60' : 's45'
  const turnDurationMs = timeOption === 's60' ? TURN_MS_LONG : TURN_MS_SHORT

  const entries = normalizeWords(data)
  const { normalPool, littlePool } = buildPools(entries, wordsOption)
  const seatIds = seats.map(seat => seat.id)
  const initialActors = whoPlays(seats)
  const actors = initialActors.length > 0 ? initialActors : seatIds
  const roundsPerPlayer = turnsOption === 'once' ? 1 : turnsOption === 'twice' ? 2 : (actors.length <= 3 ? 2 : 1)

  const turnQueue = []
  for (let pass = 1; pass <= roundsPerPlayer; pass++) {
    for (const id of actors) {
      if (turnQueue.length < MAX_TURNS) turnQueue.push({ id, pass })
    }
  }

  const zeroMap = Object.fromEntries(seatIds.map(id => [id, 0]))
  const baseState = {
    done: false,
    options: { words: wordsOption, turns: turnsOption, time: timeOption },
    roundsPerPlayer,
    turnDurationMs,
    seatIds,
    scores: zeroMap,
    actorPoints: zeroMap,
    guesserPoints: zeroMap,
    familyTotal: 0,
    revealSeq: 0,
    turnsStarted: 0,
    currentPass: 1,
    turnQueue,
    normalPool,
    littlePool,
    normalDeck: shuffle(normalPool, random),
    littleDeck: shuffle(littlePool, random),
    usedWords: [],
    turn: null,
  }

  return startNextTurn(baseState, seats, now, random)
}

export function deadline(state) {
  if (state.done || !state.turn) return null
  return state.turn.endsAt
}

export function advance(state, { seats, now, random }) {
  if (state.done || !state.turn) return { state }
  const { turn } = state

  if (turn.phase === 'ready') {
    return {
      state: {
        ...state,
        turn: {
          ...turn,
          phase: 'acting',
          endsAt: now + state.turnDurationMs,
        },
      },
      window: true,
    }
  }

  if (turn.phase === 'acting') {
    const revealSeq = state.revealSeq + 1
    const lastReveal = {
      seq: revealSeq,
      word: turn.current.word,
      picture: turn.actorLittle ? turn.current.picture : null,
      outcome: 'time-up',
      guesserId: null,
      until: now + WORD_REVEAL_MS,
    }
    return {
      state: {
        ...state,
        revealSeq,
        turn: {
          ...turn,
          phase: 'turn-reveal',
          endsAt: now + WORD_REVEAL_MS,
          clockLeftMs: 0,
          current: null,
          lastReveal,
        },
      },
      window: true,
    }
  }

  if (turn.phase === 'pick') {
    const present = new Set(seats.filter(seat => !seat.away).map(seat => seat.id))
    const active = turn.pickCandidates.filter(id => present.has(id))
    const label = active.length > 0 ? 'everyone' : null
    return settlePick(state, seats, active, label, now, random)
  }

  if (turn.phase === 'turn-reveal') {
    return startNextTurn(state, seats, now, random)
  }

  return { state }
}

export function act(state, { seats, player, action, now, random }) {
  if (state.done || !state.turn) return { refuse: 'not-now' }
  const { turn } = state
  if (player.id !== turn.actorId) return { refuse: 'not-you' }

  if (action.type === 'got-it') {
    if (turn.phase !== 'acting') return { refuse: 'not-now' }
    const guessers = activeGuessersFor(turn, seats)
    if (guessers.length <= 1) {
      const guesserId = guessers[0] ?? null
      const { points, patch: scorePatch } = applyPoints(state, turn.actorId, guesserId ? [guesserId] : [])
      const revealSeq = state.revealSeq + 1
      const doneWord = turn.current
      const lastReveal = {
        seq: revealSeq,
        word: doneWord.word,
        picture: turn.actorLittle ? doneWord.picture : null,
        outcome: 'got-it',
        guesserId,
        until: now + WORD_REVEAL_MS,
      }
      const { card, patch: deckPatch } = drawWord(state, turn.actorLittle, random, doneWord.word)
      return {
        state: {
          ...state,
          ...scorePatch,
          ...deckPatch,
          revealSeq,
          turn: {
            ...turn,
            wordIndex: turn.wordIndex + 1,
            scored: turn.scored + 1,
            current: card,
            lastReveal,
          },
        },
        points,
        window: true,
        reply: { outcome: 'got-it', guesserId },
      }
    }

    return {
      state: {
        ...state,
        turn: {
          ...turn,
          phase: 'pick',
          clockLeftMs: Math.max(0, turn.endsAt - now),
          pickStartedAt: now,
          endsAt: now + PICK_TIMEOUT_MS,
          pendingWord: turn.current,
          current: null,
          pickCandidates: guessers,
          lastReveal: null,
        },
      },
      window: true,
      reply: { outcome: 'pick' },
    }
  }

  if (action.type === 'pick') {
    if (turn.phase !== 'pick') return { refuse: 'not-now' }
    const present = new Set(seats.filter(seat => !seat.away).map(seat => seat.id))
    const activeCandidates = turn.pickCandidates.filter(id => present.has(id))
    let guesserIds
    let label
    if (action.guesser === 'everyone') {
      guesserIds = activeCandidates
      label = activeCandidates.length > 0 ? 'everyone' : null
    } else if (activeCandidates.includes(action.guesser)) {
      guesserIds = [action.guesser]
      label = action.guesser
    } else {
      return { refuse: 'bad-choice' }
    }
    const settled = settlePick(state, seats, guesserIds, label, now, random)
    return { ...settled, reply: { outcome: 'picked', guesserId: label } }
  }

  if (action.type === 'pass') {
    if (turn.phase !== 'acting') return { refuse: 'not-now' }
    if (turn.passesLeft <= 0) return { refuse: 'not-now' }
    const revealSeq = state.revealSeq + 1
    const doneWord = turn.current
    const lastReveal = {
      seq: revealSeq,
      word: doneWord.word,
      picture: turn.actorLittle ? doneWord.picture : null,
      outcome: 'pass',
      guesserId: null,
      until: now + WORD_REVEAL_MS,
    }
    const { card, patch: deckPatch } = drawWord(state, turn.actorLittle, random, doneWord.word)
    const nextPasses = turn.passesLeft - 1
    return {
      state: {
        ...state,
        ...deckPatch,
        revealSeq,
        turn: {
          ...turn,
          passesLeft: nextPasses,
          wordIndex: turn.wordIndex + 1,
          passed: turn.passed + 1,
          current: card,
          lastReveal,
        },
      },
      window: true,
      reply: { outcome: 'pass', passesLeft: nextPasses },
    }
  }

  return { refuse: 'unknown' }
}

function enqueueLatecomer(state, playerId) {
  let queue = [...state.turnQueue]
  const canAdd = () => state.turnsStarted + queue.length < MAX_TURNS
  if (state.roundsPerPlayer === 1) {
    if (canAdd()) queue.push({ id: playerId, pass: 1 })
    return queue
  }
  if (state.currentPass === 1 && canAdd()) {
    let insertAt = 0
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].pass === 1) insertAt = i + 1
    }
    queue = [...queue.slice(0, insertAt), { id: playerId, pass: 1 }, ...queue.slice(insertAt)]
  }
  if (canAdd()) queue.push({ id: playerId, pass: 2 })
  return queue
}

export function seat(state, { seats, player, change, now, random }) {
  if (state.done || !state.turn) return { state }
  const { turn } = state

  if (change === 'joined') {
    if (state.seatIds.includes(player.id)) return { state }
    return {
      state: {
        ...state,
        seatIds: [...state.seatIds, player.id],
        scores: { ...state.scores, [player.id]: 0 },
        actorPoints: { ...state.actorPoints, [player.id]: 0 },
        guesserPoints: { ...state.guesserPoints, [player.id]: 0 },
        turnQueue: enqueueLatecomer(state, player.id),
      },
    }
  }

  if (change === 'left' || change === 'removed') {
    const seatIds = state.seatIds.filter(id => id !== player.id)
    const scores = { ...state.scores }
    const actorPoints = { ...state.actorPoints }
    const guesserPoints = { ...state.guesserPoints }
    delete scores[player.id]
    delete actorPoints[player.id]
    delete guesserPoints[player.id]
    const turnQueue = state.turnQueue.filter(entry => entry.id !== player.id)
    const cleaned = { ...state, seatIds, scores, actorPoints, guesserPoints, turnQueue }

    if (player.id === turn.actorId) {
      return startNextTurn(cleaned, seats, now, random)
    }

    const who = turn.who.filter(id => id !== player.id)
    const pickCandidates = turn.pickCandidates.filter(id => id !== player.id)
    const nextState = { ...cleaned, turn: { ...turn, who, pickCandidates } }
    if (turn.phase === 'pick') {
      const present = new Set(seats.filter(s => !s.away).map(s => s.id))
      if (pickCandidates.filter(id => present.has(id)).length === 0) {
        return settlePick(nextState, seats, [], null, now, random)
      }
    }
    return { state: nextState }
  }

  if (change === 'away') {
    if (player.id === turn.actorId && turn.phase !== 'turn-reveal') {
      return startNextTurn(state, seats, now, random)
    }
    if (turn.phase === 'pick' && turn.pickCandidates.includes(player.id)) {
      const pickCandidates = turn.pickCandidates.filter(id => id !== player.id)
      const nextState = { ...state, turn: { ...turn, pickCandidates } }
      const present = new Set(seats.filter(s => !s.away).map(s => s.id))
      if (pickCandidates.filter(id => present.has(id)).length === 0) {
        return settlePick(nextState, seats, [], null, now, random)
      }
      return { state: nextState }
    }
    return { state }
  }

  if (change === 'back') {
    if (!state.seatIds.includes(player.id) || turn.who.includes(player.id)) return { state }
    const whoSet = new Set([...turn.who, player.id])
    const who = seats.filter(s => whoSet.has(s.id)).map(s => s.id)
    return { state: { ...state, turn: { ...turn, who } } }
  }

  return { state }
}

export function skip(state, { seats, now, random }) {
  if (state.done || !state.turn) return { refuse: 'not-now' }
  return startNextTurn(state, seats, now, random)
}

export function tv(state, { now }) {
  if (state.done || !state.turn) {
    return {
      phase: 'done',
      goal: GOAL_LINE,
      familyTotal: state.familyTotal,
    }
  }
  const { turn } = state
  const totalTurns = totalTurnsCount(state)
  return {
    phase: turn.phase,
    pill: `Turn ${state.turnsStarted} of ${totalTurns}`,
    goal: GOAL_LINE,
    actorId: turn.actorId,
    turnNumber: state.turnsStarted,
    totalTurns,
    durationMs: phaseDurationMs(state, turn.phase),
    clockLeftMs: clockLeft(turn, now),
    passesLeft: turn.passesLeft,
    familyTotal: state.familyTotal,
    turnScore: turn.scored,
    reveal: visibleReveal(turn, now),
  }
}

export function phone(state, { seats, player, now }) {
  if (state.done || !state.turn) {
    return {
      role: 'done',
      phase: 'done',
      familyTotal: state.familyTotal,
    }
  }
  const { turn } = state
  if (!turn.who.includes(player.id)) return null

  const totalTurns = totalTurnsCount(state)
  const base = {
    phase: turn.phase,
    pill: `Turn ${state.turnsStarted} of ${totalTurns}`,
    actorId: turn.actorId,
    turnNumber: state.turnsStarted,
    totalTurns,
    durationMs: phaseDurationMs(state, turn.phase),
    clockLeftMs: clockLeft(turn, now),
    familyTotal: state.familyTotal,
    turnScore: turn.scored,
  }

  if (player.id !== turn.actorId) {
    return {
      ...base,
      role: 'guesser',
      reveal: visibleReveal(turn, now),
    }
  }

  if (turn.phase === 'ready' || turn.phase === 'acting') {
    return {
      ...base,
      role: 'actor',
      little: turn.actorLittle,
      passesLeft: turn.passesLeft,
      card: {
        word: turn.current.word,
        picture: turn.actorLittle ? turn.current.picture : null,
        index: turn.wordIndex,
      },
      reveal: visibleReveal(turn, now),
    }
  }

  if (turn.phase === 'pick') {
    const present = new Set(seats.filter(s => !s.away).map(s => s.id))
    return {
      ...base,
      role: 'actor',
      little: turn.actorLittle,
      doneWord: turn.pendingWord.word,
      donePicture: turn.actorLittle ? turn.pendingWord.picture : null,
      guessers: turn.pickCandidates.filter(id => present.has(id)),
    }
  }

  return {
    ...base,
    role: 'actor',
    little: turn.actorLittle,
    reveal: visibleReveal(turn, now),
  }
}

export function finished(state) {
  if (!state.done) return null

  const order = new Map(state.seatIds.map((id, index) => [id, index]))
  const sorted = [...state.seatIds].sort((a, b) => {
    const diff = (state.scores[b] ?? 0) - (state.scores[a] ?? 0)
    if (diff !== 0) return diff
    return (order.get(a) ?? 0) - (order.get(b) ?? 0)
  })

  const maxActed = sorted.reduce((best, id) => Math.max(best, state.actorPoints[id] ?? 0), 0)
  const maxGuessed = sorted.reduce((best, id) => Math.max(best, state.guesserPoints[id] ?? 0), 0)

  const standings = []
  for (let i = 0; i < sorted.length; i++) {
    const id = sorted[i]
    const score = state.scores[id] ?? 0
    const place = i > 0 && (state.scores[sorted[i - 1]] ?? 0) === score
      ? standings[i - 1].place
      : i + 1
    const acted = state.actorPoints[id] ?? 0
    const guessed = state.guesserPoints[id] ?? 0
    const bestActor = maxActed > 0 && acted === maxActed
    const bestGuesser = maxGuessed > 0 && guessed === maxGuessed
    let note = null
    if (bestActor && bestGuesser) note = `Best actor (${acted}) & guesser (${guessed})`
    else if (bestActor) note = `Best actor (${acted})`
    else if (bestGuesser) note = `Best guesser (${guessed})`
    else if (acted > 0 || guessed > 0) note = `${acted} acted, ${guessed} guessed`
    standings.push(note === null ? { id, place } : { id, place, note })
  }

  const total = state.familyTotal
  if (total === 0) {
    return {
      moment: { text: '0 words this time — try Easy!', ids: [] },
      standings,
    }
  }
  const topIds = standings.filter(entry => entry.place === 1).map(entry => entry.id)
  return {
    moment: {
      text: `${total} word${total === 1 ? '' : 's'} guessed together!`,
      ids: topIds,
    },
    standings,
  }
}
