// Pure rules for Charades (`charades`).
//
// Turn flow:
//   1. `ready` (5 s): TV shows "Get ready" and the actor's animal; actor's phone receives the first
//      word (plus a picture when Little); guessers wait; latecomers see "You're in next".
//   2. `acting` (45 s or 60 s): big clock on TV; actor taps `got-it` or `pass` (up to 2 passes).
//      Every fresh word raises the stage window so a double tap cannot skip a word.
//   3. `pick` (up to 8 s, 3+ active players): clock pauses honestly while the actor picks who
//      guessed first, "Everyone", or "Oops, not yet" (`undo`) to return to the same word & clock.
//      With 2 players (1 active guesser), `got-it` skips `pick` and holds a 3 s `undo` window
//      before committing the point.
//   4. `turn-reveal` (3 s): time is up (or < 2 s left after a guess); TV shows the last word and
//      who is up next for 3 s, then the next actor starts.
//
// Secret invariant:
//   No active or pending word/picture ever appears in `tv()`, in any guesser's `phone()`, or in
//   an action reply before that word is done (`got-it` settled, `pass`, or time up).

import { littleOnes, shuffle, whoPlays } from '../../rounds.mjs'

export const READY_MS = 5_000
export const TURN_MS_SHORT = 45_000
export const TURN_MS_LONG = 60_000
export const WORD_REVEAL_MS = 3_000
export const PICK_TIMEOUT_MS = 8_000
export const MIN_NEXT_WORD_MS = 2_000
export const MAX_PASSES = 2
export const MAX_TURNS = 16
export const GOAL_LINE = 'Act it out. No talking!'
const MAX_USED_ID_LENGTH = 40

// Static objects follow animals, characters, actions, and instruments for Little players
// (works automatically with both the 17 base pictures and PR #123's 55 pictured charades words).
const LITTLE_STATIC_PICTURES = new Set([
  'banana', 'coconut', 'egg', 'flower', 'house', 'tree', 'boat', 'car', 'ball', 'shoe', 'umbrella',
])

function hash32(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36).padStart(7, '0')
}

function makeUsedId(kind, text) {
  const prefix = kind === 'pic' ? 'p:' : 'w:'
  const clean = text.trim().toLowerCase()
  const raw = `${prefix}${clean}`
  if (raw.length <= MAX_USED_ID_LENGTH) return raw
  return `${raw.slice(0, MAX_USED_ID_LENGTH - 8)}#${hash32(clean)}`
}

export const actions = Object.freeze({
  'got-it': Object.freeze({ from: 'any', fields: Object.freeze({}) }),
  pass: Object.freeze({ from: 'any', fields: Object.freeze({}) }),
  undo: Object.freeze({ from: 'any', fields: Object.freeze({}) }),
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
  const source = data?.words ?? data?.charades
  if (!source || typeof source !== 'object') {
    throw new Error('charades requires { pictures, easy, middle, hard } in data/words.json')
  }
  const words = []
  for (const level of ['easy', 'middle', 'hard']) {
    if (!Array.isArray(source[level])) continue
    for (const raw of source[level]) {
      const word = typeof raw === 'string' ? raw.trim() : ''
      if (word) words.push({ id: makeUsedId('word', word), word, level, picture: null })
    }
  }
  const pictures = []
  if (Array.isArray(source.pictures)) {
    for (const raw of source.pictures) {
      const key = typeof raw === 'string' ? raw.trim() : ''
      if (key) pictures.push({ id: makeUsedId('pic', key), word: pictureLabel(key), level: 'easy', picture: key })
    }
  }
  const uniqueWords = uniqueEntries(words)
  const uniquePictures = uniqueEntries(pictures)
  if (uniqueWords.length === 0 && uniquePictures.length === 0) {
    throw new Error('charades requires at least one word in data/words.json')
  }
  return {
    words: uniqueWords.length > 0 ? uniqueWords : uniquePictures,
    pictures: uniquePictures,
  }
}

function shuffleLittlePool(pool, random) {
  const first = pool.filter(entry => entry.picture && !LITTLE_STATIC_PICTURES.has(entry.picture))
  const rest = pool.filter(entry => !entry.picture || LITTLE_STATIC_PICTURES.has(entry.picture))
  return [...shuffle(first, random), ...shuffle(rest, random)]
}

function levelTiers(allWords, wordsOption) {
  const easy = allWords.filter(e => e.level === 'easy')
  const middle = allWords.filter(e => e.level === 'middle')
  const hard = allWords.filter(e => e.level === 'hard')
  if (wordsOption === 'easy') return [easy, middle, hard].filter(tier => tier.length > 0)
  if (wordsOption === 'hard') return [hard, middle, easy].filter(tier => tier.length > 0)
  return [allWords]
}

function orderTieredPool(tiers, used, random) {
  const usedPos = new Map()
  for (let i = 0; i < used.length; i++) usedPos.set(used[i], i)
  const freshByTier = tiers.flatMap(tier => shuffle(tier.filter(entry => !usedPos.has(entry.id)), random))
  const primary = tiers[0] ?? []
  const rest = tiers.slice(1).flat()
  const stalePrimary = primary
    .filter(entry => usedPos.has(entry.id))
    .sort((a, b) => usedPos.get(a.id) - usedPos.get(b.id))
  const staleRest = rest
    .filter(entry => usedPos.has(entry.id))
    .sort((a, b) => usedPos.get(a.id) - usedPos.get(b.id))
  return [...freshByTier, ...stalePrimary, ...staleRest]
}

function orderPool(pool, used, random, prioritizeAnimals = false) {
  const usedPos = new Map()
  for (let i = 0; i < used.length; i++) usedPos.set(used[i], i)
  const fresh = pool.filter(entry => !usedPos.has(entry.id))
  const stale = pool
    .filter(entry => usedPos.has(entry.id))
    .sort((a, b) => usedPos.get(a.id) - usedPos.get(b.id))
  const orderedFresh = prioritizeAnimals ? shuffleLittlePool(fresh, random) : shuffle(fresh, random)
  return [...orderedFresh, ...stale]
}

function buildPools({ words, pictures }) {
  const easy = words.filter(e => e.level === 'easy')
  const littlePool = pictures.length > 0 ? pictures : (easy.length > 0 ? easy : words)
  return { normalPool: words, littlePool }
}

function drawWord(state, isLittle, random, avoidWord = null) {
  const deckKey = isLittle ? 'littleDeck' : 'normalDeck'
  const usedSet = new Set(state.usedWords)
  let deck = [...state[deckKey]]
  let chosenIndex = deck.findIndex(entry => !usedSet.has(entry.id) && entry.word !== avoidWord)

  if (chosenIndex === -1) {
    const fresh = isLittle
      ? orderPool(state.littlePool, state.usedWords, random, true)
      : orderTieredPool(levelTiers(state.normalPool, state.options.words), state.usedWords, random)
    chosenIndex = fresh.findIndex(entry => entry.word !== avoidWord)
    if (chosenIndex === -1) chosenIndex = 0
    deck = fresh
  }

  const chosen = deck[chosenIndex]
  const nextDeck = [...deck.slice(0, chosenIndex), ...deck.slice(chosenIndex + 1)]
  const usedWords = [...state.usedWords.filter(id => id !== chosen.id), chosen.id]
  return {
    card: { word: chosen.word, picture: chosen.picture },
    usedId: chosen.id,
    patch: { [deckKey]: nextDeck, usedWords },
  }
}

function seatedGuessersFor(turn, seats) {
  const seated = new Set(seats.map(seat => seat.id))
  return turn.who.filter(id => id !== turn.actorId && seated.has(id))
}

// Someone away when their turn arrives moves to the end of the queue once; dropped only if still away then.
function popNextActor(queue, seats) {
  const byId = new Map(seats.map(seat => [seat.id, seat]))
  const rest = [...queue]
  while (rest.length > 0) {
    const next = rest.shift()
    const seat = byId.get(next.id)
    if (!seat) continue
    if (!seat.away) return { entry: next, remainingQueue: rest }
    if (!next.deferred) {
      rest.push({ ...next, deferred: true })
    }
  }
  return { entry: null, remainingQueue: [] }
}

function peekNextActorId(queue, seats) {
  const { entry } = popNextActor(queue, seats)
  return entry ? entry.id : null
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
  // Everyone already seated at turn start is in the turn (so a guesser whose phone locked on the
  // couch stays pickable); latecomers joining later are still kept out until the next turn.
  const who = seats.map(seat => seat.id)
  if (!who.includes(actorId)) who.push(actorId)
  const actorLittle = littleOnes(seats).includes(actorId)
  const { card, usedId, patch } = drawWord(state, actorLittle, random, null)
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
      passesLeft: MAX_PASSES,
      wordIndex: 1,
      scored: 0,
      passed: 0,
      current: card,
      pendingWord: null,
      pickCandidates: [],
      pendingUndo: null,
      lastReveal: null,
    },
  }
  return { state: nextState, window: true, used: [usedId] }
}

function mergePoints(a, b) {
  if (!a || Object.keys(a).length === 0) return b || {}
  if (!b || Object.keys(b).length === 0) return a
  const out = { ...a }
  for (const [id, n] of Object.entries(b)) out[id] = (out[id] ?? 0) + n
  return out
}

function applyPoints(state, actorId, guesserIds, { countFamily = true } = {}) {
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
      ...(countFamily ? { familyTotal: state.familyTotal + 1 } : {}),
    },
  }
}

function flushPendingUndo(state) {
  const pending = state.turn?.pendingUndo
  if (!pending) return { state, points: {} }
  const guessers = pending.guesserId ? [pending.guesserId] : []
  const { points, patch } = applyPoints(state, state.turn.actorId, guessers, { countFamily: false })
  return {
    state: {
      ...state,
      ...patch,
      turn: { ...state.turn, pendingUndo: null },
    },
    points,
  }
}

function settlePick(state, seats, guesserIds, guesserLabel, now, random) {
  const { turn } = state
  const { points, patch: scorePatch } = applyPoints(state, turn.actorId, guesserIds)
  // Clock is genuinely paused during pick: returns exact remaining ms it showed.
  const nextClockLeftMs = Math.max(0, turn.clockLeftMs ?? 0)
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

  if (nextClockLeftMs < MIN_NEXT_WORD_MS) {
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
          scored: turn.scored + 1,
          current: null,
          pendingWord: null,
          pickCandidates: [],
          pendingUndo: null,
          lastReveal,
        },
      },
      points,
      window: true,
    }
  }

  const { card, usedId, patch: deckPatch } = drawWord(state, turn.actorLittle, random, doneWord.word)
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
        wordIndex: turn.wordIndex + 1,
        scored: turn.scored + 1,
        current: card,
        pendingWord: null,
        pickCandidates: [],
        pendingUndo: null,
        lastReveal,
      },
    },
    points,
    window: true,
    used: [usedId],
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

function phaseDurationMs(state, turn) {
  if (turn.phase === 'ready') return READY_MS
  if (turn.phase === 'acting') return turn.pendingUndo ? null : state.turnDurationMs
  if (turn.phase === 'pick') return null
  if (turn.phase === 'turn-reveal') return WORD_REVEAL_MS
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

export function start({ seats, options = {}, data = {}, used = [], now, random }) {
  const wordsOption = options.words === 'easy' || options.words === 'hard' ? options.words : 'mixed'
  const turnsOption = options.turns === 'once' || options.turns === 'twice' ? options.turns : 'auto'
  const timeOption = options.time === 's60' ? 's60' : 's45'
  const turnDurationMs = timeOption === 's60' ? TURN_MS_LONG : TURN_MS_SHORT

  const normalized = normalizeWords(data)
  const { normalPool, littlePool } = buildPools(normalized)
  const seatIds = seats.map(seat => seat.id)
  const initialActors = whoPlays(seats)
  const actors = initialActors.length > 0 ? initialActors : seatIds
  const roundsPerPlayer = turnsOption === 'once' ? 1 : turnsOption === 'twice' ? 2 : (actors.length <= 3 ? 2 : 1)

  const turnQueue = []
  for (let pass = 1; pass <= roundsPerPlayer; pass++) {
    for (const id of actors) {
      if (turnQueue.length < MAX_TURNS) turnQueue.push({ id, pass, deferred: false })
    }
  }

  const zeroMap = Object.fromEntries(seatIds.map(id => [id, 0]))
  const baseState = {
    done: false,
    hadActing: false,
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
    normalDeck: orderTieredPool(levelTiers(normalPool, wordsOption), used, random),
    littleDeck: orderPool(littlePool, used, random, true),
    usedWords: [],
    turn: null,
  }

  return startNextTurn(baseState, seats, now, random)
}

export function deadline(state) {
  if (state.done || !state.turn) return null
  const { turn } = state
  if (turn.phase === 'acting' && turn.pendingUndo) {
    return Math.min(turn.endsAt, turn.pendingUndo.until)
  }
  return turn.endsAt
}

export function advance(state, { seats, now, random }) {
  if (state.done || !state.turn) return { state }
  const { turn } = state

  if (turn.phase === 'ready') {
    return {
      state: {
        ...state,
        hadActing: true,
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
    // Pending 2-player 3 s undo window expired before turn end: commit point without disturbing stage.
    if (turn.pendingUndo && now < turn.endsAt) {
      const { state: committed, points } = flushPendingUndo(state)
      const clearReveal = committed.turn.lastReveal && now >= committed.turn.lastReveal.until
      return {
        state: clearReveal ? { ...committed, turn: { ...committed.turn, lastReveal: null } } : committed,
        points,
      }
    }

    const { state: flushed, points } = flushPendingUndo(state)
    const revealSeq = flushed.revealSeq + 1
    const lastReveal = {
      seq: revealSeq,
      word: flushed.turn.current.word,
      picture: flushed.turn.actorLittle ? flushed.turn.current.picture : null,
      outcome: 'time-up',
      guesserId: null,
      until: now + WORD_REVEAL_MS,
    }
    return {
      state: {
        ...flushed,
        revealSeq,
        turn: {
          ...flushed.turn,
          phase: 'turn-reveal',
          endsAt: now + WORD_REVEAL_MS,
          clockLeftMs: 0,
          current: null,
          pendingUndo: null,
          lastReveal,
        },
      },
      ...(Object.keys(points).length > 0 ? { points } : {}),
      window: true,
    }
  }

  if (turn.phase === 'pick') {
    const seated = new Set(seats.map(seat => seat.id))
    const active = turn.pickCandidates.filter(id => seated.has(id))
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

  if (action.type === 'undo') {
    if (turn.phase === 'pick') {
      const nextClockLeftMs = Math.max(0, turn.clockLeftMs ?? 0)
      return {
        state: {
          ...state,
          turn: {
            ...turn,
            phase: 'acting',
            endsAt: now + nextClockLeftMs,
            clockLeftMs: null,
            current: turn.pendingWord,
            pendingWord: null,
            pickCandidates: [],
            lastReveal: null,
          },
        },
        window: true,
        reply: { outcome: 'undone' },
      }
    }
    if (turn.phase === 'acting' && turn.pendingUndo && now < turn.pendingUndo.until) {
      return {
        state: {
          ...state,
          familyTotal: Math.max(0, state.familyTotal - 1),
          turn: {
            ...turn,
            scored: Math.max(0, turn.scored - 1),
            pendingUndo: null,
            lastReveal: null,
          },
        },
        window: true,
        reply: { outcome: 'undone' },
      }
    }
    return { refuse: 'not-now' }
  }

  if (action.type === 'got-it') {
    if (turn.phase !== 'acting') return { refuse: 'not-now' }
    const { state: base, points: flushedPoints } = flushPendingUndo(state)
    const activeTurn = base.turn
    const guessers = seatedGuessersFor(activeTurn, seats)
    if (guessers.length <= 1) {
      const guesserId = guessers[0] ?? null
      const revealSeq = base.revealSeq + 1
      const doneWord = activeTurn.current
      const lastReveal = {
        seq: revealSeq,
        word: doneWord.word,
        picture: activeTurn.actorLittle ? doneWord.picture : null,
        outcome: 'got-it',
        guesserId,
        until: now + WORD_REVEAL_MS,
      }
      const remainingMs = Math.max(0, activeTurn.endsAt - now)
      if (remainingMs < MIN_NEXT_WORD_MS) {
        const { points: nowPoints, patch: scorePatch } = applyPoints(base, activeTurn.actorId, guesserId ? [guesserId] : [])
        return {
          state: {
            ...base,
            ...scorePatch,
            revealSeq,
            turn: {
              ...activeTurn,
              phase: 'turn-reveal',
              endsAt: now + WORD_REVEAL_MS,
              clockLeftMs: 0,
              scored: activeTurn.scored + 1,
              current: null,
              pendingUndo: null,
              lastReveal,
            },
          },
          points: mergePoints(flushedPoints, nowPoints),
          window: true,
          reply: { outcome: 'got-it', guesserId },
        }
      }

      const { card, usedId, patch: deckPatch } = drawWord(base, activeTurn.actorLittle, random, doneWord.word)
      return {
        state: {
          ...base,
          ...deckPatch,
          familyTotal: base.familyTotal + 1,
          revealSeq,
          turn: {
            ...activeTurn,
            wordIndex: activeTurn.wordIndex + 1,
            scored: activeTurn.scored + 1,
            current: card,
            pendingUndo: {
              word: doneWord.word,
              guesserId,
              until: now + WORD_REVEAL_MS,
            },
            lastReveal,
          },
        },
        ...(Object.keys(flushedPoints).length > 0 ? { points: flushedPoints } : {}),
        window: true,
        used: [usedId],
        reply: { outcome: 'got-it', guesserId },
      }
    }

    return {
      state: {
        ...base,
        turn: {
          ...activeTurn,
          phase: 'pick',
          clockLeftMs: Math.max(0, activeTurn.endsAt - now),
          endsAt: now + PICK_TIMEOUT_MS,
          pendingWord: activeTurn.current,
          current: null,
          pickCandidates: guessers,
          pendingUndo: null,
          lastReveal: null,
        },
      },
      ...(Object.keys(flushedPoints).length > 0 ? { points: flushedPoints } : {}),
      window: true,
      reply: { outcome: 'pick' },
    }
  }

  if (action.type === 'pick') {
    if (turn.phase !== 'pick') return { refuse: 'not-now' }
    const seated = new Set(seats.map(seat => seat.id))
    const activeCandidates = turn.pickCandidates.filter(id => seated.has(id))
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
    const { state: base, points: flushedPoints } = flushPendingUndo(state)
    const activeTurn = base.turn
    const revealSeq = base.revealSeq + 1
    const doneWord = activeTurn.current
    const lastReveal = {
      seq: revealSeq,
      word: doneWord.word,
      picture: activeTurn.actorLittle ? doneWord.picture : null,
      outcome: 'pass',
      guesserId: null,
      until: now + WORD_REVEAL_MS,
    }
    const { card, usedId, patch: deckPatch } = drawWord(base, activeTurn.actorLittle, random, doneWord.word)
    const nextPasses = activeTurn.passesLeft - 1
    return {
      state: {
        ...base,
        ...deckPatch,
        revealSeq,
        turn: {
          ...activeTurn,
          passesLeft: nextPasses,
          wordIndex: activeTurn.wordIndex + 1,
          passed: activeTurn.passed + 1,
          current: card,
          pendingUndo: null,
          lastReveal,
        },
      },
      ...(Object.keys(flushedPoints).length > 0 ? { points: flushedPoints } : {}),
      window: true,
      used: [usedId],
      reply: { outcome: 'pass', passesLeft: nextPasses },
    }
  }

  return { refuse: 'unknown' }
}

function enqueueLatecomer(state, playerId) {
  let queue = [...state.turnQueue]
  const canAdd = () => state.turnsStarted + queue.length < MAX_TURNS
  if (state.roundsPerPlayer === 1) {
    if (canAdd()) queue.push({ id: playerId, pass: 1, deferred: false })
    return queue
  }
  if (state.currentPass === 1 && canAdd()) {
    let insertAt = 0
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].pass === 1 && !queue[i].deferred) insertAt = i + 1
    }
    queue = [...queue.slice(0, insertAt), { id: playerId, pass: 1, deferred: false }, ...queue.slice(insertAt)]
  }
  if (canAdd()) queue.push({ id: playerId, pass: 2, deferred: false })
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
    const { state: flushed, points: flushedPoints } = flushPendingUndo(state)
    const seatIds = flushed.seatIds.filter(id => id !== player.id)
    const scores = { ...flushed.scores }
    const actorPoints = { ...flushed.actorPoints }
    const guesserPoints = { ...flushed.guesserPoints }
    delete scores[player.id]
    delete actorPoints[player.id]
    delete guesserPoints[player.id]
    const turnQueue = flushed.turnQueue.filter(entry => entry.id !== player.id)
    const cleaned = { ...flushed, seatIds, scores, actorPoints, guesserPoints, turnQueue }

    if (player.id === flushed.turn.actorId) {
      const next = startNextTurn(cleaned, seats, now, random)
      return Object.keys(flushedPoints).length > 0 ? { ...next, points: flushedPoints } : next
    }

    const who = flushed.turn.who.filter(id => id !== player.id)
    const pickCandidates = flushed.turn.pickCandidates.filter(id => id !== player.id)
    const nextState = { ...cleaned, turn: { ...flushed.turn, who, pickCandidates } }
    if (flushed.turn.phase === 'pick') {
      const seated = new Set(seats.map(s => s.id))
      if (pickCandidates.filter(id => seated.has(id)).length === 0) {
        const settled = settlePick(nextState, seats, [], null, now, random)
        return { ...settled, points: mergePoints(flushedPoints, settled.points) }
      }
    }
    return Object.keys(flushedPoints).length > 0 ? { state: nextState, points: flushedPoints } : { state: nextState }
  }

  if (change === 'away') {
    if (player.id === turn.actorId && turn.phase !== 'turn-reveal') {
      const { state: flushed, points: flushedPoints } = flushPendingUndo(state)
      const next = startNextTurn(flushed, seats, now, random)
      return Object.keys(flushedPoints).length > 0 ? { ...next, points: flushedPoints } : next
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
  const cleaned = state.turn.pendingUndo
    ? { ...state, familyTotal: Math.max(0, state.familyTotal - 1) }
    : state
  return startNextTurn(cleaned, seats, now, random)
}

export function tv(state, { seats, now }) {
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
    ...(turn.phase === 'turn-reveal' ? { nextActorId: peekNextActorId(state.turnQueue, seats) } : {}),
    turnNumber: state.turnsStarted,
    totalTurns,
    durationMs: phaseDurationMs(state, turn),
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
    ...(turn.phase === 'turn-reveal' ? { nextActorId: peekNextActorId(state.turnQueue, seats) } : {}),
    turnNumber: state.turnsStarted,
    totalTurns,
    durationMs: phaseDurationMs(state, turn),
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
    const undo = turn.phase === 'acting' && turn.pendingUndo && now < turn.pendingUndo.until
      ? { word: turn.pendingUndo.word, showMs: Math.max(0, turn.pendingUndo.until - now) }
      : null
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
      undo,
      reveal: visibleReveal(turn, now),
    }
  }

  if (turn.phase === 'pick') {
    const seated = new Set(seats.map(seat => seat.id))
    return {
      ...base,
      role: 'actor',
      little: turn.actorLittle,
      doneWord: turn.pendingWord.word,
      donePicture: turn.actorLittle ? turn.pendingWord.picture : null,
      guessers: turn.pickCandidates.filter(id => seated.has(id)),
    }
  }

  return {
    ...base,
    role: 'actor',
    little: turn.actorLittle,
    reveal: visibleReveal(turn, now),
  }
}

export function finished(state, { seats, early = false } = {}) {
  if (!state.done && !early) return null

  const isEarly = Boolean(early && !state.done)
  const total = isEarly && state.turn?.pendingUndo
    ? Math.max(0, state.familyTotal - 1)
    : state.familyTotal
  if (isEarly && total === 0) return null

  const ids = Array.isArray(seats) ? seats.map(seat => seat.id) : state.seatIds
  const order = new Map(ids.map((id, index) => [id, index]))
  const sorted = [...ids].sort((a, b) => {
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

  if (total === 0) {
    let text = '0 words this time — try Easy!'
    if (!state.hadActing) text = 'No words played this round.'
    else if (state.options.words === 'easy') text = '0 words this time — great warm-up!'
    return {
      moment: { text, ids: [] },
      standings,
    }
  }
  const topIds = standings
    .filter(entry => entry.place === 1 && (state.scores[entry.id] ?? 0) > 0)
    .map(entry => entry.id)
  return {
    moment: {
      text: isEarly
        ? `${total} word${total === 1 ? '' : 's'} guessed so far!`
        : `${total} word${total === 1 ? '' : 's'} guessed together!`,
      ids: topIds,
    },
    standings,
  }
}
