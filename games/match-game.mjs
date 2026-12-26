// Picture Match-Up behind the registry. The rules are in match.mjs; this only connects them to the room.
// Its early reveal, 750 ms of grace and faded choices belong to this game and aren't for new ones.

import {
  MATCH_MIN_PLAYERS,
  advanceMatchToQuestion,
  finishMatchQuestionToReveal,
  finishMatchReveal,
  matchNextDeadline,
  projectMatchForPhone,
  projectMatchForTv,
  shouldEndMatchQuestionEarly,
  startMatchGame,
  submitMatchAnswer,
} from './match.mjs'
import { packRow, timeRow } from './settings.mjs'
import { phoneHowTo } from './shelf.mjs'
import { endGameToResults, newStage } from './stages.mjs'

const packOf = state => state.packs.get(state.game.packId)

function reveal(state, now, events) {
  return newStage(state, 'reveal', events, finishMatchQuestionToReveal(state.game, state.players, now))
}

export const matchGame = Object.freeze({
  id: 'match',
  title: 'Picture Match-Up',
  goal: 'Match the picture on the TV!',
  howTo: phoneHowTo('choices', 66, 80),
  group: 'little',
  order: 20,
  min: MATCH_MIN_PLAYERS,
  options: packs => [
    packRow(packs, 'Pictures'),
    {
      key: 'length',
      label: 'Questions',
      value: 'normal',
      values: [{ value: 'short', label: '5' }, { value: 'normal', label: '8' }, { value: 'long', label: '12' }],
    },
    timeRow,
  ],

  start(state, { pack, length, time }, now, random, events) {
    const game = startMatchGame(state.packs.get(pack), state.players, now, random, { matchLength: length, time })
    return newStage(state, game.stage, events, { game })
  },
  deadline: matchNextDeadline,

  advance(state, now, random, events, wentAway) {
    const { game } = state
    if (game.stage === 'get-ready' && now >= game.question.endsAt) {
      return newStage(state, 'question', events, { game: advanceMatchToQuestion(game, now) })
    }
    if (game.stage === 'question' && (
      now >= game.question.deadlineAt ||
      (wentAway.length > 0 && shouldEndMatchQuestionEarly(game, state.players))
    )) {
      return reveal(state, now, events)
    }
    if (game.stage === 'reveal' && now >= game.question.endsAt) {
      const next = finishMatchReveal(game, packOf(state), state.players, now, random)
      return next.done
        ? endGameToResults(state, next.endReason, next.endMessage, events)
        : newStage(state, 'get-ready', events, { game: next.game })
    }
    return state
  },

  seat(state, player, change, now, random, events) {
    const gone = change === 'left' || change === 'removed'
    return gone && shouldEndMatchQuestionEarly(state.game, state.players) ? reveal(state, now, events) : state
  },

  commands: {
    answer(state, player, command, now, events) {
      const result = submitMatchAnswer(state.game, packOf(state), player.id, command.choice, now)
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
      if (result.finished && shouldEndMatchQuestionEarly(next.game, next.players)) next = reveal(next, now, events)
      return { ok: true, reply: result.reply, state: next }
    },
  },

  tv: (state, now) => projectMatchForTv(state.game, packOf(state), state.players, now),
  phone: (state, player, now) => projectMatchForPhone(state.game, packOf(state), player, now),
})
