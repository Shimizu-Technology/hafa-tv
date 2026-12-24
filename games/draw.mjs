// Pure rules for Draw and Guess.
//
// Stages & timing:
// - Needs at least 2 connected players to start, and at least 2 connected at the start of every turn;
//   otherwise goes to `results` with "Draw and Guess needs 2 players."
// - Everyone connected at start draws once (max 8 turns) or twice (max 16 turns) in joining order,
//   but never more turns than the pack has words, and the same number for everyone where there are enough.
//   Latecomers are scheduled while total turns remain below the cap.
// - Answers never repeat within a game.
// - Stages per turn:
//   1. `ready` (5 s): TV shows "Drawing next" + drawer avatar; drawer sees prompt; others see "Watch the TV".
//   2. `draw-watch` (5 s): drawer can draw/clear; TV shows live drawing + turn bar; guesses are REFUSED.
//   3. `draw-guess` (55 s normal / 90 s relaxed, +750 ms server grace deadline): guessers receive 4 choices and can guess;
//      drawer cannot guess; speed bonus clamped to 0..displayDurationMs; kids' pack fades wrong choices (repeats free).
//      Ends early once every non-away eligible guesser is finished AND at least 1 eligible guesser is connected.
//   4. `reveal` (6 s): drawing stays visible on TV until next turn starts; points committed to scores;
//      drawer gets 10 points if at least one guesser got it right (except on host-skipped or nothing-drawn).
// - Skips:
//   - Drawer leaves or is removed: skipped at once; already-earned guesser points stay (removal also clears canvas).
//   - Drawer away for 10 s: skipped at once; already-earned points stay.
//   - Nothing drawn after 20 s from start of `draw-watch`: skipped at once; already-earned guesser points stay (0 for drawer).
//   - Host "Skip this drawing": clears drawing at once, ends turn with NO points for anyone.
// - Three consecutive turns with no line drawn and no guess tapped go to `results` ('idle-rounds').
//
// Exports:
// - DRAW_MIN_PLAYERS, DRAW_MAX_TURNS, DRAW_TWICE_MAX_TURNS, DRAW_READY_MS, DRAW_WATCH_MS,
//   DRAW_GUESS_MS, DRAW_GUESS_RELAXED_MS, DRAW_NO_DRAW_SKIP_MS, DRAW_REVEAL_MS,
//   DRAW_TOO_FEW_MESSAGE
// - startDrawGame(pack, players, now, random, options?)
// - addLatecomerToDrawQueue(game, playerId)
// - removePlayerFromDrawQueue(game, playerId)
// - advanceDrawToWatch(game, stageNumber, now)
// - advanceDrawToGuess(game, now)
// - submitDrawGuess(game, pack, playerId, choice, now)
// - applyTurnDrawBatch(game, playerId, batch, now)
// - applyTurnDrawClear(game, playerId)
// - shouldEndDrawGuessEarly(game, players)
// - finishDrawTurnToReveal(game, players, now, skipInfo?)
// - finishDrawReveal(game, pack, players, now, random)
// - drawNextDeadline(game)
// - projectDrawForTv(game, pack, players, now)
// - projectDrawForPhone(game, pack, player, players, hostId, now)

import {
  applyDrawBatch,
  clearDrawing,
  createDrawing,
  drawerCanvasStatus,
  drawingSnapshot,
} from './drawing.mjs'
import {
  formatChoicesForPhone,
  formatChoicesForReveal,
  pickQuestionChoices,
  shuffle,
} from './packs.mjs'
import {
  ANSWER_GRACE_MS,
  DRAWER_POINTS,
  MAX_IDLE_ROUNDS,
  scoreKidsAnswer,
  scoreWordAnswer,
} from './scoring.mjs'

export const DRAW_MIN_PLAYERS = 2
export const DRAW_MAX_TURNS = 8
export const DRAW_TWICE_MAX_TURNS = 16
export const DRAW_READY_MS = 5_000
export const DRAW_WATCH_MS = 5_000
export const DRAW_GUESS_MS = 55_000
export const DRAW_GUESS_RELAXED_MS = 90_000
export const DRAW_NO_DRAW_SKIP_MS = 20_000
export const DRAW_REVEAL_MS = 6_000
export const DRAW_TOO_FEW_MESSAGE = 'Draw and Guess needs 2 players.'

// Someone who dropped off a moment ago keeps their turn. Ten seconds later they're away and skipped.
function pickNextDrawer(turnQueue, players) {
  const byId = new Map(players.map(p => [p.id, p]))
  const rest = [...turnQueue]
  while (rest.length > 0) {
    const candidateId = rest.shift()
    const player = byId.get(candidateId)
    if (player && !player.away) {
      return { drawerId: candidateId, remainingQueue: rest }
    }
  }
  return { drawerId: null, remainingQueue: [] }
}

function makeTurnState(pack, answerKey, drawerId, players, now, random, guessDurationMs = DRAW_GUESS_MS) {
  const { choices, answerIndex } = pickQuestionChoices(pack, answerKey, random)
  const answerEntry = pack.byKey.get(answerKey)
  const eligibleGuesserIds = players.filter(p => p.id !== drawerId).map(p => p.id)
  const responses = {}
  for (const id of eligibleGuesserIds) {
    responses[id] = {
      finished: false,
      fadedChoices: [],
      selectedChoice: null,
      correct: false,
      pendingPoints: 0,
    }
  }
  return {
    drawerId,
    promptKey: answerEntry.key,
    promptWord: answerEntry.word ?? null,
    choices,
    answerIndex,
    eligibleGuesserIds,
    responses,
    hasDrawn: false,
    hasAnyGuess: false,
    skipped: false,
    skipReason: null,
    correctPlayerIds: [],
    roundPoints: {},
    drawing: null,
    drawWatchStageNumber: null,
    startedAt: now,
    drawStartedAt: null,
    noDrawAt: null,
    displayDurationMs: guessDurationMs,
    displayEndsAt: null,
    deadlineAt: null,
    endsAt: now + DRAW_READY_MS,
  }
}

export function startDrawGame(pack, players, now, random, options = {}) {
  const wantsTwo = options?.drawLength === 'twice'
  const guessDurationMs = options?.time === 'relaxed' ? DRAW_GUESS_RELAXED_MS : DRAW_GUESS_MS
  const connectedSorted = players
    .filter(p => p.connected)
    .sort((a, b) => a.joinedOrder - b.joinedOrder)
  const baseOrder = connectedSorted.map(p => p.id)
  const words = pack.entries.length
  const roundsPerPlayer = wantsTwo && baseOrder.length * 2 <= words ? 2 : 1
  const maxTurns = Math.min(roundsPerPlayer === 2 ? DRAW_TWICE_MAX_TURNS : DRAW_MAX_TURNS, words)
  const initialQueue = (roundsPerPlayer === 2 ? [...baseOrder, ...baseOrder] : baseOrder).slice(0, maxTurns)
  const promptPool = shuffle(pack.entries, random).map(e => e.key)

  const { drawerId, remainingQueue } = pickNextDrawer(initialQueue, players)
  if (!drawerId) {
    return null
  }
  const [answerKey, ...remainingPrompts] = promptPool
  const turn = makeTurnState(pack, answerKey, drawerId, players, now, random, guessDurationMs)

  return {
    kind: 'draw',
    packId: pack.id,
    packKind: pack.kind,
    stage: 'ready',
    roundsPerPlayer,
    maxTurns,
    guessDurationMs,
    turnNumber: 1,
    turnsCompleted: 0,
    turnQueue: remainingQueue,
    drawnPlayerIds: [drawerId],
    remainingPrompts,
    consecutiveIdleRounds: 0,
    turn,
  }
}

export function addLatecomerToDrawQueue(game, playerId) {
  if (!game || game.kind !== 'draw') return game
  const roundsPerPlayer = game.roundsPerPlayer ?? 1
  const maxTurns = game.maxTurns ?? DRAW_MAX_TURNS
  const totalPlanned = drawTotalTurns(game)
  if (totalPlanned >= maxTurns) return game

  let existingCount = 0
  for (const id of game.drawnPlayerIds) {
    if (id === playerId) existingCount++
  }
  for (const id of game.turnQueue) {
    if (id === playerId) existingCount++
  }
  if (existingCount >= roundsPerPlayer) return game

  const toAdd = Math.min(roundsPerPlayer - existingCount, maxTurns - totalPlanned)
  if (toAdd <= 0) return game

  if (toAdd === 1) {
    return {
      ...game,
      turnQueue: [...game.turnQueue, playerId],
    }
  }

  // Two turns to add: place the first at the end of the first round (before any
  // player repeats) and the second at the end of the queue.
  const seen = new Set(game.drawnPlayerIds)
  let roundBreak = -1
  for (let i = 0; i < game.turnQueue.length; i++) {
    if (seen.has(game.turnQueue[i])) {
      roundBreak = i
      break
    }
    seen.add(game.turnQueue[i])
  }
  const nextQueue = [...game.turnQueue]
  if (roundBreak !== -1) {
    nextQueue.splice(roundBreak, 0, playerId)
  } else {
    nextQueue.push(playerId)
  }
  nextQueue.push(playerId)
  return {
    ...game,
    turnQueue: nextQueue,
  }
}

export function removePlayerFromDrawQueue(game, playerId) {
  if (!game || game.kind !== 'draw') return game
  if (!game.turnQueue.includes(playerId)) return game
  return {
    ...game,
    turnQueue: game.turnQueue.filter(id => id !== playerId),
  }
}

export function advanceDrawToWatch(game, stageNumber, now) {
  return {
    ...game,
    stage: 'draw-watch',
    turn: {
      ...game.turn,
      drawing: createDrawing(now),
      drawWatchStageNumber: stageNumber,
      startedAt: now,
      drawStartedAt: now,
      noDrawAt: now + DRAW_NO_DRAW_SKIP_MS,
      endsAt: now + DRAW_WATCH_MS,
    },
  }
}

export function advanceDrawToGuess(game, now) {
  const displayEndsAt = now + game.turn.displayDurationMs
  const deadlineAt = displayEndsAt + ANSWER_GRACE_MS
  return {
    ...game,
    stage: 'draw-guess',
    turn: {
      ...game.turn,
      startedAt: now,
      displayEndsAt,
      deadlineAt,
      endsAt: deadlineAt,
    },
  }
}

export function applyTurnDrawBatch(game, playerId, batch, now) {
  if (game.stage !== 'draw-watch' && game.stage !== 'draw-guess') {
    return { ok: false, status: 409, code: 'wrong-stage', game }
  }
  if (game.turn.drawerId !== playerId) {
    return { ok: false, status: 403, code: 'not-drawer', game }
  }
  const result = applyDrawBatch(game.turn.drawing, batch, now)
  if (!result.ok) {
    return {
      ok: false,
      status: result.status,
      code: result.code,
      ...(result.message ? { message: result.message } : {}),
      ...(result.expectedSeq !== undefined ? { expectedSeq: result.expectedSeq } : {}),
      game,
    }
  }
  const hasDrawn = game.turn.hasDrawn || result.pointsAdded > 0
  const nextGame = {
    ...game,
    turn: {
      ...game.turn,
      drawing: result.drawing,
      hasDrawn,
    },
  }
  return {
    ok: true,
    status: 200,
    duplicate: result.duplicate,
    expectedSeq: result.expectedSeq,
    pointsAdded: result.pointsAdded,
    normalizedOps: result.normalizedOps,
    drawing: result.drawing,
    game: nextGame,
  }
}

export function applyTurnDrawClear(game, playerId) {
  if (game.stage !== 'draw-watch' && game.stage !== 'draw-guess') {
    return { ok: false, status: 409, code: 'wrong-stage', game }
  }
  if (game.turn.drawerId !== playerId) {
    return { ok: false, status: 403, code: 'not-drawer', game }
  }
  const cleared = clearDrawing(game.turn.drawing)
  const nextGame = {
    ...game,
    turn: {
      ...game.turn,
      drawing: cleared.drawing,
    },
  }
  return {
    ok: true,
    status: 200,
    revision: cleared.revision,
    game: nextGame,
  }
}

export function submitDrawGuess(game, pack, playerId, choice, now) {
  if (game.stage !== 'draw-guess') {
    return { ok: false, status: 409, code: 'wrong-stage', game }
  }
  if (game.turn.drawerId === playerId) {
    return { ok: false, status: 403, code: 'drawer-cannot-guess', game }
  }
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) {
    return { ok: false, status: 400, code: 'invalid-choice', game }
  }
  const turn = game.turn
  const existing = turn.responses[playerId]
  if (!existing) {
    return { ok: false, status: 403, code: 'not-in-round', game }
  }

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

    const isRight = choice === turn.answerIndex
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
      turn: {
        ...turn,
        hasAnyGuess: true,
        responses: {
          ...turn.responses,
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

  // Word pack: single try, speed bonus clamped to 0..55 s, no answer reveal before `reveal`.
  const isRight = choice === turn.answerIndex
  const pendingPoints = isRight
    ? scoreWordAnswer(now, turn.displayEndsAt, turn.displayDurationMs)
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
    turn: {
      ...turn,
      hasAnyGuess: true,
      responses: {
        ...turn.responses,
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

export function shouldEndDrawGuessEarly(game, players) {
  if (game.stage !== 'draw-guess') return false
  const turn = game.turn
  // A lucky guess at a blank canvas doesn't end the turn or pay the drawer.
  if (!turn.hasDrawn) return false
  const eligible = players.filter(p => Object.hasOwn(turn.responses, p.id))
  const nonAway = eligible.filter(p => !p.away)
  // Require at least one connected guesser to end early.
  const hasConnectedGuesser = nonAway.some(p => p.connected)
  if (!hasConnectedGuesser) return false
  return nonAway.every(p => turn.responses[p.id].finished)
}

export function finishDrawTurnToReveal(game, players, now, skipInfo = null) {
  const turn = game.turn
  const skipped = Boolean(skipInfo)
  const skipReason = skipInfo?.reason ?? null
  const noPoints = skipReason === 'host-skipped'
  const shouldClearCanvas = skipReason === 'host-skipped' || skipReason === 'drawer-removed'

  let drawing = turn.drawing
  let clearedRevision = null
  if (shouldClearCanvas && drawing) {
    const cleared = clearDrawing(drawing)
    drawing = cleared.drawing
    clearedRevision = cleared.revision
  }

  const roundPoints = {}
  const correctPlayerIds = []

  if (!noPoints) {
    for (const [playerId, resp] of Object.entries(turn.responses)) {
      if (resp.correct) correctPlayerIds.push(playerId)
      roundPoints[playerId] = resp.pendingPoints
    }
    const drawerEarns = correctPlayerIds.length > 0 && turn.hasDrawn
    roundPoints[turn.drawerId] = drawerEarns ? DRAWER_POINTS : 0
  } else {
    for (const playerId of Object.keys(turn.responses)) {
      roundPoints[playerId] = 0
    }
    roundPoints[turn.drawerId] = 0
  }

  const nextPlayers = players.map(player => {
    const pts = roundPoints[player.id] ?? 0
    return pts > 0 ? { ...player, score: player.score + pts } : player
  })

  const wasIdle = !turn.hasDrawn && !turn.hasAnyGuess && skipReason !== 'host-skipped'
  const consecutiveIdleRounds = wasIdle ? game.consecutiveIdleRounds + 1 : 0

  const nextGame = {
    ...game,
    stage: 'reveal',
    turnsCompleted: game.turnsCompleted + 1,
    consecutiveIdleRounds,
    turn: {
      ...turn,
      drawing,
      skipped,
      skipReason,
      correctPlayerIds,
      roundPoints,
      startedAt: now,
      endsAt: now + DRAW_REVEAL_MS,
    },
  }

  return { game: nextGame, players: nextPlayers, clearedRevision }
}

export function finishDrawReveal(game, pack, players, now, random) {
  if (game.consecutiveIdleRounds >= MAX_IDLE_ROUNDS) {
    return { done: true, endReason: 'idle-rounds', endMessage: null, game: null }
  }

  const present = players.filter(p => !p.away).length
  if (present < DRAW_MIN_PLAYERS) {
    return {
      done: true,
      endReason: 'too-few-players',
      endMessage: DRAW_TOO_FEW_MESSAGE,
      game: null,
    }
  }

  const { drawerId, remainingQueue } = pickNextDrawer(game.turnQueue, players)
  if (!drawerId || game.remainingPrompts.length === 0) {
    return { done: true, endReason: 'completed', endMessage: null, game: null }
  }

  const [answerKey, ...remainingPrompts] = game.remainingPrompts
  // Drops the previous turn's drawing as the next turn starts.
  const nextTurn = makeTurnState(
    pack,
    answerKey,
    drawerId,
    players,
    now,
    random,
    game.guessDurationMs ?? DRAW_GUESS_MS,
  )

  return {
    done: false,
    game: {
      ...game,
      stage: 'ready',
      turnNumber: game.turnNumber + 1,
      turnQueue: remainingQueue,
      drawnPlayerIds: [...game.drawnPlayerIds, drawerId],
      remainingPrompts,
      turn: nextTurn,
    },
  }
}

export function drawNextDeadline(game) {
  if (!game) return null
  const turn = game.turn
  if (game.stage === 'ready' || game.stage === 'draw-watch' || game.stage === 'reveal') {
    return turn.endsAt
  }
  if (game.stage === 'draw-guess') {
    if (!turn.hasDrawn && turn.noDrawAt !== null) {
      return Math.min(turn.deadlineAt, turn.noDrawAt)
    }
    return turn.deadlineAt
  }
  return null
}

function drawTotalTurns(game) {
  return game.turnsCompleted + (game.stage === 'reveal' ? 0 : 1) + game.turnQueue.length
}

export function projectDrawForTv(game, pack, players, now) {
  const turn = game.turn
  const base = {
    game: 'draw',
    packId: pack.id,
    packKind: pack.kind,
    stage: game.stage,
    turnNumber: game.turnNumber,
    totalTurns: drawTotalTurns(game),
    drawerId: turn.drawerId,
  }

  if (game.stage === 'ready') {
    return {
      ...base,
      timeLeftMs: Math.max(0, turn.endsAt - now),
      durationMs: DRAW_READY_MS,
    }
  }

  if (game.stage === 'draw-watch') {
    const drawTotalMs = DRAW_WATCH_MS + turn.displayDurationMs
    const drawEndsAt = turn.drawStartedAt + drawTotalMs
    return {
      ...base,
      timeLeftMs: Math.max(0, turn.endsAt - now),
      durationMs: DRAW_WATCH_MS,
      drawTimeLeftMs: Math.max(0, drawEndsAt - now),
      drawDurationMs: drawTotalMs,
      drawing: drawingSnapshot(turn.drawing),
    }
  }

  if (game.stage === 'draw-guess') {
    const drawTotalMs = DRAW_WATCH_MS + turn.displayDurationMs
    const drawEndsAt = turn.drawStartedAt + drawTotalMs
    return {
      ...base,
      timeLeftMs: Math.max(0, turn.displayEndsAt - now),
      durationMs: turn.displayDurationMs,
      drawTimeLeftMs: Math.max(0, drawEndsAt - now),
      drawDurationMs: drawTotalMs,
      drawing: drawingSnapshot(turn.drawing),
      playerProgress: players
        .filter(p => p.id !== turn.drawerId)
        .map(p => ({
          playerId: p.id,
          eligible: Object.hasOwn(turn.responses, p.id),
          done: Boolean(turn.responses[p.id]?.finished),
        })),
    }
  }

  // reveal
  return {
    ...base,
    timeLeftMs: Math.max(0, turn.endsAt - now),
    durationMs: DRAW_REVEAL_MS,
    drawing: turn.drawing ? drawingSnapshot(turn.drawing) : null,
    skipped: turn.skipped,
    skipReason: turn.skipReason,
    ...(turn.skipped ? { message: 'Skipped' } : {}),
    promptKey: turn.promptKey,
    ...(pack.kind === 'words' ? { word: turn.promptWord } : {}),
    answerIndex: turn.answerIndex,
    choices: formatChoicesForReveal(turn.choices, pack.kind),
    correctPlayerIds: [...turn.correctPlayerIds],
    roundPoints: players
      .filter(p => Object.hasOwn(turn.roundPoints, p.id))
      .map(p => ({ playerId: p.id, points: turn.roundPoints[p.id] })),
  }
}

export function projectDrawForPhone(game, pack, player, players, hostId, now) {
  const turn = game.turn
  const isHost = player.id === hostId
  const drawer = players.find(p => p.id === turn.drawerId)
  const drawerSummary = drawer
    ? { id: drawer.id, avatar: drawer.avatar, name: drawer.name }
    : { id: turn.drawerId, avatar: null, name: null }

  const base = {
    game: 'draw',
    packId: pack.id,
    packKind: pack.kind,
    stage: game.stage,
    turnNumber: game.turnNumber,
    totalTurns: drawTotalTurns(game),
  }

  // Drawer view (never sees choices or drawing lines back, only the prompt + canvas limits)
  if (player.id === turn.drawerId) {
    const prompt = pack.kind === 'words'
      ? { key: turn.promptKey, word: turn.promptWord }
      : { key: turn.promptKey }

    if (game.stage === 'ready') {
      return {
        ...base,
        role: 'drawer',
        timeLeftMs: Math.max(0, turn.endsAt - now),
        durationMs: DRAW_READY_MS,
        prompt,
      }
    }

    if (game.stage === 'draw-watch' || game.stage === 'draw-guess') {
      const drawTotalMs = DRAW_WATCH_MS + turn.displayDurationMs
      const drawEndsAt = turn.drawStartedAt + drawTotalMs
      const timeLeftMs = game.stage === 'draw-watch'
        ? Math.max(0, turn.endsAt - now)
        : Math.max(0, turn.displayEndsAt - now)
      return {
        ...base,
        role: 'drawer',
        timeLeftMs,
        durationMs: game.stage === 'draw-watch' ? DRAW_WATCH_MS : turn.displayDurationMs,
        drawTimeLeftMs: Math.max(0, drawEndsAt - now),
        drawDurationMs: drawTotalMs,
        prompt,
        canvas: drawerCanvasStatus(turn.drawing),
      }
    }

    // reveal for drawer
    return {
      ...base,
      role: 'drawer',
      timeLeftMs: Math.max(0, turn.endsAt - now),
      durationMs: DRAW_REVEAL_MS,
      skipped: turn.skipped,
      skipReason: turn.skipReason,
      ...(turn.skipped ? { message: 'Skipped' } : {}),
      prompt,
      ownPoints: turn.roundPoints[player.id] ?? 0,
      score: player.score,
    }
  }

  const resp = turn.responses[player.id]
  const canSkipDrawing = isHost && (game.stage === 'draw-watch' || game.stage === 'draw-guess')

  // Late joiner
  if (!resp) {
    const timeLeftMs = game.stage === 'draw-guess'
      ? Math.max(0, turn.displayEndsAt - now)
      : Math.max(0, turn.endsAt - now)
    const durationMs = game.stage === 'ready'
      ? DRAW_READY_MS
      : game.stage === 'draw-watch'
        ? DRAW_WATCH_MS
        : game.stage === 'draw-guess'
          ? turn.displayDurationMs
          : DRAW_REVEAL_MS

    if (game.stage === 'reveal') {
      return {
        ...base,
        role: 'late-joiner',
        message: "You're in next",
        drawer: drawerSummary,
        timeLeftMs,
        durationMs,
        skipped: turn.skipped,
        skipReason: turn.skipReason,
        answerIndex: turn.answerIndex,
        ...(pack.kind === 'words' ? { word: turn.promptWord } : {}),
      }
    }

    return {
      ...base,
      role: 'late-joiner',
      message: "You're in next",
      drawer: drawerSummary,
      timeLeftMs,
      durationMs,
      ...(canSkipDrawing ? { canSkipDrawing: true } : {}),
    }
  }

  // Eligible guesser
  if (game.stage === 'ready') {
    return {
      ...base,
      role: 'guesser',
      drawer: drawerSummary,
      message: 'Watch the TV',
      timeLeftMs: Math.max(0, turn.endsAt - now),
      durationMs: DRAW_READY_MS,
    }
  }

  if (game.stage === 'draw-watch') {
    return {
      ...base,
      role: 'guesser',
      drawer: drawerSummary,
      message: 'Watch the TV',
      timeLeftMs: Math.max(0, turn.endsAt - now),
      durationMs: DRAW_WATCH_MS,
      ...(canSkipDrawing ? { canSkipDrawing: true } : {}),
    }
  }

  if (game.stage === 'draw-guess') {
    return {
      ...base,
      role: resp.finished ? 'finished' : 'guesser',
      drawer: drawerSummary,
      timeLeftMs: Math.max(0, turn.displayEndsAt - now),
      durationMs: turn.displayDurationMs,
      choices: formatChoicesForPhone(turn.choices, pack.kind),
      finished: resp.finished,
      fadedChoices: [...resp.fadedChoices],
      selectedChoice: resp.selectedChoice,
      ...(canSkipDrawing ? { canSkipDrawing: true } : {}),
    }
  }

  // reveal for guesser
  return {
    ...base,
    role: 'guesser',
    drawer: drawerSummary,
    timeLeftMs: Math.max(0, turn.endsAt - now),
    durationMs: DRAW_REVEAL_MS,
    skipped: turn.skipped,
    skipReason: turn.skipReason,
    ...(turn.skipped ? { message: 'Skipped' } : {}),
    choices: formatChoicesForPhone(turn.choices, pack.kind),
    answerIndex: turn.answerIndex,
    ...(pack.kind === 'words' ? { word: turn.promptWord } : {}),
    selectedChoice: resp.selectedChoice,
    ownPoints: turn.roundPoints[player.id] ?? 0,
    score: player.score,
  }
}
