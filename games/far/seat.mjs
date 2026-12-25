// What the room has to know about a player from far away. Their seat is like any other, with `far: true`, and the
// room asks here wherever that makes a difference.
//
// `state.far` says that the house is open to somebody from far away. It's only there while it is.

import { entryOf } from './list.mjs'

export const isFar = player => player?.far === true

// Everything such a player can say to the room. A new command isn't theirs until it's in here.
export const FAR_COMMANDS = Object.freeze([
  'connect', 'disconnect', 'set-name', 'answer', 'draw-batch', 'draw-clear', 'act', 'leave',
])
export const mayNot = (player, type) => isFar(player) && !FAR_COMMANDS.includes(type)

// Whoever can have the crown.
export const atHome = players => players.filter(player => !isFar(player))

const showsPhotos = game => Boolean(game.needs?.includes('photos'))

// Does this game have to wait? One with family photos as long as the house is open, and one that only works in the
// living room while somebody from far away is in.
export const hasToWait = (game, { far, players }) => Boolean(far) &&
  (showsPhotos(game) || (entryOf(game) === null && players.some(player => isFar(player) && !player.away)))

const gameOn = state => (state.status === 'playing' ? state.games.get(state.game.kind) : null)

// Somebody from far away can sit down, or come back, unless the game that's on is one for the living room.
export const canSitDown = state => Boolean(state.far) && (gameOn(state) === null || entryOf(gameOn(state)) !== null)

// The house opens, or closes again. Not while a game with family photos is on.
export function openOrClose(state, open) {
  if (typeof open !== 'boolean') return { refuse: 'invalid-far' }
  if (open && gameOn(state) && showsPhotos(gameOn(state))) return { refuse: 'photos-on' }
  const { far, ...rest } = state
  return { state: open ? { ...rest, far: true } : rest }
}
