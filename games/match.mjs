// Pure rules for Picture Match-Up.
//
// Stages & timing:
// - 5 (short), 8 (normal, default), or 12 (long) questions per game; answers never repeat within a game.
// - Each question has 4 fair choices (respecting symmetric `avoid`) in random positions, same for everyone.
// - Stages:
//   1. `get-ready` (3 s): TV shows 3-2-1 and preloads the next picture; phones show countdown only.
//   2. `question` (normal: 30 s kids / 20 s words; relaxed: 45 s kids / 30 s words; +750 ms server grace deadline):
//      - Kids' pack: wrong choice fades (repeated tap on faded choice costs nothing); right answer awards 10/6/3/1.
//      - Word packs: 1 try only; right answer awards 10 + ceil(5 * clampedTimeLeft / fullTime); no answer reveal until `reveal`.
//      - Ends early once every non-away eligible player is finished, provided at least 1 eligible player is connected.
//      - With nobody connected, the clock runs out.
//   3. `reveal` (4 s): commits round points to player scores, reveals right choice and points won.
// - Three consecutive questions with no tap from anyone go to `results` ('idle-rounds').
// - Late joiners (joined after `get-ready` began) cannot answer the current question and play from the next question.
//
// Exports:
// - MATCH_MIN_PLAYERS, MATCH_QUESTIONS, MATCH_LENGTH_COUNTS, MATCH_GET_READY_MS,
//   MATCH_QUESTION_KIDS_MS, MATCH_QUESTION_WORDS_MS, MATCH_QUESTION_KIDS_RELAXED_MS,
//   MATCH_QUESTION_WORDS_RELAXED_MS, MATCH_REVEAL_MS
// - startMatchGame(pack, players, now, random, options?)
// - submitMatchAnswer(game, pack, playerId, choice, now)
// - shouldEndMatchQuestionEarly(game, players)
// - advanceMatchToQuestion(game, now)
// - finishMatchQuestionToReveal(game, players, now)
// - finishMatchReveal(game, pack, players, now, random)
// - matchNextDeadline(game)
// - projectMatchForTv(game, pack, players, now)
// - projectMatchForPhone(game, pack, player, now)

import {
  formatChoicesForPhone,
  formatChoicesForReveal,
  pickQuestionChoices,
  shuffle,
} from './packs.mjs'
import {
  ANSWER_GRACE_MS,
  MAX_IDLE_ROUNDS,
  scoreKidsAnswer,
  scoreWordAnswer,
} from './scoring.mjs'

export const MATCH_MIN_PLAYERS = 1
export const MATCH_QUESTIONS = 8
export const MATCH_LENGTH_COUNTS = Object.freeze({
  short: 5,
  normal: 8,
  long: 12,
})
export const MATCH_GET_READY_MS = 3_000
export const MATCH_QUESTION_KIDS_MS = 30_000
export const MATCH_QUESTION_WORDS_MS = 20_000
export const MATCH_QUESTION_KIDS_RELAXED_MS = 45_000
export const MATCH_QUESTION_WORDS_RELAXED_MS = 30_000
export const MATCH_REVEAL_MS = 4_000

function matchQuestionDurationMs(packKind, time) {
  if (time === 'relaxed') {
    return packKind === 'kids' ? MATCH_QUESTION_KIDS_RELAXED_MS : MATCH_QUESTION_WORDS_RELAXED_MS
  }
  return packKind === 'kids' ? MATCH_QUESTION_KIDS_MS : MATCH_QUESTION_WORDS_MS
}

function makeQuestionState(pack, answerKey, players, now, random, displayDurationMs) {
  const { choices, answerIndex } = pickQuestionChoices(pack, answerKey, random)
  const answerEntry = pack.byKey.get(answerKey)
  const eligiblePlayerIds = players.map(p => p.id)
  const responses = {}
  for (const id of eligiblePlayerIds) {
    responses[id] = {
      finished: false,
      fadedChoices: [],
      selectedChoice: null,
      correct: false,
      pendingPoints: 0,
    }
  }
  return {
    promptKey: answerEntry.key,
    promptWord: answerEntry.word ?? null,
    choices,
    answerIndex,
    eligiblePlayerIds,
    responses,
    hasAnyTap: false,
    roundPoints: {},
    startedAt: now,
    endsAt: now + MATCH_GET_READY_MS,
    displayDurationMs,
    displayEndsAt: null,
    deadlineAt: null,
  }
}

export function startMatchGame(pack, players, now, random, options = {}) {
  const matchLength = options?.matchLength ?? 'normal'
  const totalQuestions = Object.hasOwn(MATCH_LENGTH_COUNTS, matchLength)
    ? MATCH_LENGTH_COUNTS[matchLength]
    : MATCH_QUESTIONS
  const questionDurationMs = matchQuestionDurationMs(pack.kind, options?.time ?? 'normal')
  const questionKeys = shuffle(pack.entries, random)
    .slice(0, totalQuestions)
    .map(entry => entry.key)

  const question = makeQuestionState(pack, questionKeys[0], players, now, random, questionDurationMs)
  return {
    kind: 'match',
    packId: pack.id,
    packKind: pack.kind,
    stage: 'get-ready',
    questionIndex: 0,
    totalQuestions: questionKeys.length,
    questionDurationMs,
    questionKeys,
    consecutiveIdleRounds: 0,
    question,
  }
}

export function advanceMatchToQuestion(game, now) {
  const displayDurationMs = game.question.displayDurationMs
  const displayEndsAt = now + displayDurationMs
  const deadlineAt = displayEndsAt + ANSWER_GRACE_MS
  return {
    ...game,
    stage: 'question',
    question: {
      ...game.question,
      startedAt: now,
      displayEndsAt,
      deadlineAt,
      endsAt: deadlineAt,
    },
  }
}

export function submitMatchAnswer(game, pack, playerId, choice, now) {
  if (game.stage !== 'question') {
    return { ok: false, status: 409, code: 'wrong-stage', game }
  }
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) {
    return { ok: false, status: 400, code: 'invalid-choice', game }
  }
  const q = game.question
  const existing = q.responses[playerId]
  if (!existing) {
    return { ok: false, status: 403, code: 'not-in-round', game }
  }

  // Already finished: repeated tap returns the first result without changing score.
  if (existing.finished) {
    return {
      ok: true,
      status: 200,
      duplicate: true,
      finished: true,
      reply: {
        accepted: true,
        finished: true,
        choice: existing.selectedChoice,
        ...(pack.kind === 'kids' ? { faded: false } : {}),
        duplicate: true,
      },
      game,
    }
  }

  if (pack.kind === 'kids') {
    // Repeated tap on an already-faded choice costs nothing.
    if (existing.fadedChoices.includes(choice)) {
      return {
        ok: true,
        status: 200,
        duplicate: true,
        finished: false,
        reply: {
          accepted: true,
          finished: false,
          faded: true,
          choice,
          duplicate: true,
        },
        game,
      }
    }

    const isRight = choice === q.answerIndex
    const nextResponse = isRight
      ? {
          ...existing,
          finished: true,
          selectedChoice: choice,
          correct: true,
          pendingPoints: scoreKidsAnswer(existing.fadedChoices.length),
        }
      : {
          ...existing,
          fadedChoices: [...existing.fadedChoices, choice],
        }

    const nextGame = {
      ...game,
      question: {
        ...q,
        hasAnyTap: true,
        responses: {
          ...q.responses,
          [playerId]: nextResponse,
        },
      },
    }

    return {
      ok: true,
      status: 200,
      duplicate: false,
      finished: isRight,
      reply: {
        accepted: true,
        finished: isRight,
        faded: !isRight,
        choice,
        duplicate: false,
      },
      game: nextGame,
    }
  }

  // Word pack: single try, speed bonus clamped to 0..fullDurationMs.
  // Never reveal whether the tap was correct until `reveal`.
  const isRight = choice === q.answerIndex
  const pendingPoints = isRight
    ? scoreWordAnswer(now, q.displayEndsAt, q.displayDurationMs)
    : 0
  const nextResponse = {
    ...existing,
    finished: true,
    selectedChoice: choice,
    correct: isRight,
    pendingPoints,
  }
  const nextGame = {
    ...game,
    question: {
      ...q,
      hasAnyTap: true,
      responses: {
        ...q.responses,
        [playerId]: nextResponse,
      },
    },
  }

  return {
    ok: true,
    status: 200,
    duplicate: false,
    finished: true,
    reply: {
      accepted: true,
      finished: true,
      choice,
      duplicate: false,
    },
    game: nextGame,
  }
}

export function shouldEndMatchQuestionEarly(game, players) {
  if (game.stage !== 'question') return false
  const q = game.question
  const eligible = players.filter(p => Object.hasOwn(q.responses, p.id))
  const nonAway = eligible.filter(p => !p.away)
  const hasConnected = nonAway.some(p => p.connected)
  if (!hasConnected) return false
  return nonAway.every(p => q.responses[p.id].finished)
}

export function finishMatchQuestionToReveal(game, players, now) {
  const q = game.question
  const roundPoints = {}
  const nextPlayers = players.map(player => {
    const resp = q.responses[player.id]
    const pts = resp ? resp.pendingPoints : 0
    if (resp) roundPoints[player.id] = pts
    return pts > 0 ? { ...player, score: player.score + pts } : player
  })

  const consecutiveIdleRounds = q.hasAnyTap ? 0 : game.consecutiveIdleRounds + 1

  const nextGame = {
    ...game,
    stage: 'reveal',
    consecutiveIdleRounds,
    question: {
      ...q,
      roundPoints,
      startedAt: now,
      endsAt: now + MATCH_REVEAL_MS,
    },
  }

  return { game: nextGame, players: nextPlayers }
}

export function finishMatchReveal(game, pack, players, now, random) {
  if (game.consecutiveIdleRounds >= MAX_IDLE_ROUNDS) {
    return { done: true, endReason: 'idle-rounds', endMessage: null, game: null }
  }
  const nextIndex = game.questionIndex + 1
  if (nextIndex >= game.totalQuestions) {
    return { done: true, endReason: 'completed', endMessage: null, game: null }
  }
  const nextQuestion = makeQuestionState(
    pack,
    game.questionKeys[nextIndex],
    players,
    now,
    random,
    game.questionDurationMs,
  )
  return {
    done: false,
    game: {
      ...game,
      stage: 'get-ready',
      questionIndex: nextIndex,
      question: nextQuestion,
    },
  }
}

export function matchNextDeadline(game) {
  if (!game) return null
  if (game.stage === 'get-ready' || game.stage === 'reveal') {
    return game.question.endsAt
  }
  if (game.stage === 'question') {
    return game.question.deadlineAt
  }
  return null
}

export function projectMatchForTv(game, pack, players, now) {
  const q = game.question
  const base = {
    game: 'match',
    packId: pack.id,
    packKind: pack.kind,
    stage: game.stage,
    questionNumber: game.questionIndex + 1,
    totalQuestions: game.totalQuestions,
  }

  if (game.stage === 'get-ready') {
    return {
      ...base,
      timeLeftMs: Math.max(0, q.endsAt - now),
      durationMs: MATCH_GET_READY_MS,
      preloadKey: q.promptKey,
    }
  }

  if (game.stage === 'question') {
    return {
      ...base,
      timeLeftMs: Math.max(0, q.displayEndsAt - now),
      durationMs: q.displayDurationMs,
      promptKey: q.promptKey,
      playerProgress: players.map(p => ({
        playerId: p.id,
        eligible: Object.hasOwn(q.responses, p.id),
        done: Boolean(q.responses[p.id]?.finished),
      })),
    }
  }

  // reveal
  return {
    ...base,
    timeLeftMs: Math.max(0, q.endsAt - now),
    durationMs: MATCH_REVEAL_MS,
    promptKey: q.promptKey,
    ...(pack.kind === 'words' ? { word: q.promptWord } : {}),
    answerIndex: q.answerIndex,
    choices: formatChoicesForReveal(q.choices, pack.kind),
    roundPoints: players
      .filter(p => Object.hasOwn(q.roundPoints, p.id))
      .map(p => ({ playerId: p.id, points: q.roundPoints[p.id] })),
  }
}

export function projectMatchForPhone(game, pack, player, now) {
  const q = game.question
  const resp = q.responses[player.id]
  const base = {
    game: 'match',
    packId: pack.id,
    packKind: pack.kind,
    stage: game.stage,
    questionNumber: game.questionIndex + 1,
    totalQuestions: game.totalQuestions,
  }

  if (!resp) {
    // Late joiner: never receives choices or unrevealed answer.
    const timeLeftMs = game.stage === 'question'
      ? Math.max(0, q.displayEndsAt - now)
      : Math.max(0, q.endsAt - now)
    const durationMs = game.stage === 'get-ready'
      ? MATCH_GET_READY_MS
      : game.stage === 'question'
        ? q.displayDurationMs
        : MATCH_REVEAL_MS

    if (game.stage === 'reveal') {
      return {
        ...base,
        role: 'late-joiner',
        message: "You're in next",
        timeLeftMs,
        durationMs,
        answerIndex: q.answerIndex,
        ...(pack.kind === 'words' ? { word: q.promptWord } : {}),
      }
    }
    return {
      ...base,
      role: 'late-joiner',
      message: "You're in next",
      timeLeftMs,
      durationMs,
    }
  }

  if (game.stage === 'get-ready') {
    return {
      ...base,
      role: 'player',
      timeLeftMs: Math.max(0, q.endsAt - now),
      durationMs: MATCH_GET_READY_MS,
    }
  }

  if (game.stage === 'question') {
    return {
      ...base,
      role: resp.finished ? 'finished' : 'guesser',
      timeLeftMs: Math.max(0, q.displayEndsAt - now),
      durationMs: q.displayDurationMs,
      choices: formatChoicesForPhone(q.choices, pack.kind),
      finished: resp.finished,
      fadedChoices: [...resp.fadedChoices],
      selectedChoice: resp.selectedChoice,
    }
  }

  // reveal
  return {
    ...base,
    role: 'player',
    timeLeftMs: Math.max(0, q.endsAt - now),
    durationMs: MATCH_REVEAL_MS,
    choices: formatChoicesForPhone(q.choices, pack.kind),
    answerIndex: q.answerIndex,
    ...(pack.kind === 'words' ? { word: q.promptWord } : {}),
    selectedChoice: resp.selectedChoice,
    ownPoints: q.roundPoints[player.id] ?? 0,
    score: player.score,
  }
}
