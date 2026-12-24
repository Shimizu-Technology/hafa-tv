// Every game the room can play: the two older ones, each with its own adapter, and the ones in
// games/modules/, which all go through the one contract in module-game.mjs. Each has its option rows.

import { drawGame } from './draw-game.mjs'
import { matchGame } from './match-game.mjs'
import { moduleGame } from './module-game.mjs'

export function createGames({ modules = [], packs = new Map(), year } = {}) {
  const older = [matchGame, drawGame].map(game => ({ ...game, options: game.options(packs) }))
  return new Map([...older, ...modules.map(module => moduleGame({ ...module, year }))].map(game => [game.id, game]))
}
