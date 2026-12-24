// Every game the room can play.

import { drawGame } from './draw-game.mjs'
import { matchGame } from './match-game.mjs'

export function createGames() {
  return new Map([matchGame, drawGame].map(game => [game.id, game]))
}
