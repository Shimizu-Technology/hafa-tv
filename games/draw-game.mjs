// Draw and Guess behind the registry. The rules are in draw.mjs; this only connects them to the room.
// Its numbered stroke batches, the stage before still counting for the drawer, the queue for
// latecomers, its skip reasons and its TV events belong to this game and aren't for new ones.

import {
  DRAW_MIN_PLAYERS,
  addLatecomerToDrawQueue,
  advanceDrawToGuess,
  advanceDrawToWatch,
  applyTurnDrawBatch,
  applyTurnDrawClear,
  drawNextDeadline,
  finishDrawReveal,
  finishDrawTurnToReveal,
  projectDrawForPhone,
  projectDrawForTv,
  removePlayerFromDrawQueue,
  shouldEndDrawGuessEarly,
  startDrawGame,
  submitDrawGuess,
} from './draw.mjs'
import { MAX_DRAWING_LINES, MAX_DRAWING_POINTS } from './drawing.mjs'
import { packRow, timeRow } from './settings.mjs'
import { endGameToResults, newStage } from './stages.mjs'

const packOf = state => state.packs.get(state.game.packId)
const DRAWING_COMMANDS = new Set(['draw-batch', 'draw-clear', 'skip'])

function reveal(state, now, events, reason = null) {
  const { game, players, clearedRevision } = finishDrawTurnToReveal(
    state.game,
    state.players,
    now,
    reason === null ? null : { reason },
  )
  if (clearedRevision !== null) {
    events.push({ type: 'draw-cleared', stageNumber: state.stageNumber, revision: clearedRevision })
  }
  if (reason !== null) events.push({ type: 'turn-skipped', stageNumber: state.stageNumber + 1, reason })
  return newStage(state, 'reveal', events, { game, players })
}

const drawing = game => game.stage === 'draw-watch' || game.stage === 'draw-guess'
const turnIsOn = game => game.stage === 'ready' || drawing(game)

export const drawGame = Object.freeze({
  id: 'draw',
  title: 'Draw and Guess',
  goal: 'One draws. The rest tap the answer!',
  howTo: [
    { picture: 'how-phone-draw', size: 64, x: 27, y: 50, move: 'still' },
    { picture: 'how-phone-choices', size: 64, x: 73, y: 50, move: 'still' },
    { picture: 'how-thumb', size: 28, x: 36, y: 56, move: 'sway' },
    { picture: 'how-thumb', size: 28, x: 85, y: 73, move: 'bob', later: true },
  ],
  group: 'everyone',
  order: 30,
  min: DRAW_MIN_PLAYERS,
  options: packs => [
    packRow(packs, 'What to draw'),
    {
      key: 'length',
      label: 'Turns',
      value: 'once',
      values: [{ value: 'once', label: 'One each' }, { value: 'twice', label: 'Two each' }],
    },
    timeRow,
  ],

  start(state, { pack, length, time }, now, random, events) {
    const game = startDrawGame(state.packs.get(pack), state.players, now, random, { drawLength: length, time })
    return newStage(state, game.stage, events, { game })
  },
  deadline: drawNextDeadline,

  advance(state, now, random, events, wentAway) {
    const { game } = state
    const { turn } = game
    if (turnIsOn(game) && wentAway.some(p => p.id === turn.drawerId)) {
      return reveal(state, now, events, 'drawer-away')
    }
    if (game.stage === 'ready' && now >= turn.endsAt) {
      return newStage(state, 'draw-watch', events, { game: advanceDrawToWatch(game, state.stageNumber + 1, now) })
    }
    if (game.stage === 'draw-watch' && now >= turn.endsAt) {
      return newStage(state, 'draw-guess', events, { game: advanceDrawToGuess(game, now) })
    }
    if (game.stage === 'draw-guess') {
      if (!turn.hasDrawn && turn.noDrawAt !== null && now >= turn.noDrawAt) {
        return reveal(state, now, events, 'nothing-drawn')
      }
      if (now >= turn.deadlineAt || (wentAway.length > 0 && shouldEndDrawGuessEarly(game, state.players))) {
        return reveal(state, now, events)
      }
    }
    if (game.stage === 'reveal' && now >= turn.endsAt) {
      const next = finishDrawReveal(game, packOf(state), state.players, now, random)
      return next.done
        ? endGameToResults(state, next.endReason, next.endMessage, events)
        : newStage(state, 'ready', events, { game: next.game })
    }
    return state
  },

  seat(state, player, change, now, random, events) {
    if (change === 'joined' || change === 'back') {
      return { ...state, game: addLatecomerToDrawQueue(state.game, player.id) }
    }
    const next = { ...state, game: removePlayerFromDrawQueue(state.game, player.id) }
    if (turnIsOn(next.game) && next.game.turn.drawerId === player.id) {
      return reveal(next, now, events, change === 'removed' ? 'drawer-removed' : 'drawer-left')
    }
    return shouldEndDrawGuessEarly(next.game, next.players) ? reveal(next, now, events) : next
  },

  // Drawing goes on through the 5 s mark, so what was sent before it still counts.
  alsoStage: (game, stage, command) =>
    DRAWING_COMMANDS.has(command) && game.stage === 'draw-guess' && game.turn.drawWatchStageNumber === stage,

  canSkip: state => drawing(state.game),
  skip: (state, now, random, by, events) => reveal(state, now, events, 'host-skipped'),
  turnPlayerId: game => (turnIsOn(game) ? game.turn.drawerId : null),

  commands: {
    answer(state, player, command, now, events) {
      const result = submitDrawGuess(state.game, packOf(state), player.id, command.choice, now)
      if (!result.ok) return result
      let next = { ...state, game: result.game }
      if (!result.duplicate) {
        events.push({
          type: 'player-answered',
          playerId: player.id,
          stageNumber: state.stageNumber,
          finished: result.finished,
        })
      }
      if (result.finished && shouldEndDrawGuessEarly(next.game, next.players)) next = reveal(next, now, events)
      return { ok: true, reply: result.reply, state: next }
    },

    'draw-batch'(state, player, command, now, events) {
      const result = applyTurnDrawBatch(state.game, player.id, { seq: command.seq, ops: command.ops }, now)
      if (!result.ok) {
        return {
          ...result,
          ...(result.expectedSeq !== undefined ? { details: { expectedSeq: result.expectedSeq } } : {}),
        }
      }
      const { pointCount, lines } = result.drawing
      let next = { ...state, game: result.game }
      if (!result.duplicate) {
        events.push({
          type: 'draw-batch',
          stageNumber: state.stageNumber,
          seq: command.seq,
          ops: result.normalizedOps,
          pointCount,
          lineCount: lines.length,
          full: pointCount >= MAX_DRAWING_POINTS || lines.length >= MAX_DRAWING_LINES,
        })
        // Everyone may have guessed before the first line. The turn waited for it.
        if (!state.game.turn.hasDrawn && shouldEndDrawGuessEarly(next.game, next.players)) next = reveal(next, now, events)
      }
      return {
        ok: true,
        reply: {
          accepted: true,
          duplicate: result.duplicate,
          expectedSeq: result.expectedSeq,
          pointsAdded: result.pointsAdded,
        },
        state: next,
      }
    },

    'draw-clear'(state, player, command, now, events) {
      const result = applyTurnDrawClear(state.game, player.id)
      if (!result.ok) return result
      events.push({ type: 'draw-cleared', stageNumber: state.stageNumber, revision: result.revision })
      return {
        ok: true,
        reply: { cleared: true, revision: result.revision },
        state: { ...state, game: result.game },
      }
    },
  },

  tv: (state, now) => projectDrawForTv(state.game, packOf(state), state.players, now),
  phone: (state, player, now) =>
    projectDrawForPhone(state.game, packOf(state), player, state.players, state.hostId, now),
})
