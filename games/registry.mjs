// Every game the room can play: the two older ones, each with its own adapter, and the ones in
// games/modules/, which all go through the one contract in module-game.mjs.

import { drawGame } from './draw-game.mjs'
import { matchGame } from './match-game.mjs'
import { moduleGame } from './module-game.mjs'

export function createGames(modules = []) {
  return new Map([matchGame, drawGame, ...modules.map(moduleGame)].map(game => [game.id, game]))
}
