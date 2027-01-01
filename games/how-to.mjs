// The moment before a game: its goal and one moving drawing on every screen, at most 15 s. The crown
// player's tap or OK on the TV goes on at once. "Play again" of the game that just ended goes past it.
//
// While it's on, the room is `playing` with state.game = { kind, stage: 'how-to', options, endsAt }, and
// this stands in for the game (it answers the same calls as those in registry.mjs). The options are the
// ones that were shown when Start was pressed: what's changed now counts from the next game.

import { howToPictures } from './shelf.mjs'
import { newStage } from './stages.mjs'

export const HOW_TO_MS = 15_000

export const isHowTo = state => state.status === 'playing' && state.game?.stage === 'how-to'

export function showHowTo(state, game, options, now, durationMs, events) {
  return newStage(state, 'how-to', events, {
    game: { kind: game.id, stage: 'how-to', options, durationMs, endsAt: now + durationMs },
  })
}

// Without results: a how-to nobody waited for, or a game somebody stopped on the TV.
export function backToLobby(state, events) {
  const stageNumber = state.stageNumber + 1
  events.push({ type: 'stage-changed', status: 'lobby', game: null, stage: 'lobby', stageNumber })
  return { ...state, status: 'lobby', game: null, stageNumber }
}

const gameOf = state => state.games.get(state.game.kind)
const enough = (state, here) => state.players.filter(here).length >= gameOf(state).min
// With nobody left at all it waits for them: standstill.mjs.
const leftOver = (state, events) =>
  (enough(state, player => !player.away) || state.players.every(player => player.away) ? state : backToLobby(state, events))

export function goOn(state, now, random, events) {
  const { options } = state.game
  if (enough(state, player => player.connected)) return gameOf(state).start(state, options, now, random, events)
  // Somebody's phone just locked. Within 10 s they're back, which goes on, or away, which ends it.
  return { ...state, game: { ...state.game, endsAt: null } }
}

export const howTo = Object.freeze({
  deadline: ({ endsAt }) => endsAt,

  advance(state, now, random, events, wentAway) {
    if (wentAway.length > 0) return leftOver(state, events)
    const { endsAt } = state.game
    return endsAt !== null && now >= endsAt ? goOn(state, now, random, events) : state
  },

  seat(state, player, change, now, random, events) {
    if (change === 'left' || change === 'removed') return leftOver(state, events)
    return state.game.endsAt === null ? goOn(state, now, random, events) : state
  },

  end: (state, reason, message, events) => backToLobby(state, events), // Everyone left.

  tv: view,
  phone(state, player, now) {
    const { thumb } = gameOf(state)
    return { ...view(state, now), ...(thumb ? { thumb } : {}) }
  },
})

function view(state, now) {
  const { kind, durationMs, endsAt } = state.game
  const { title, goal, manifest, howTo } = gameOf(state)
  return {
    stage: 'how-to',
    game: kind,
    title,
    goal,
    pictures: howToPictures(manifest ?? { howTo }),
    durationMs,
    waiting: endsAt === null, // For a phone that only locked: it goes on as soon as that's back.
    timeLeftMs: endsAt === null ? 0 : Math.max(0, endsAt - now),
  }
}
