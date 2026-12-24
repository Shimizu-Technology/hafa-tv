// What the room and every kind of game share: how a new stage begins and how a game ends.

export function newStage(state, stage, events, { game = state.game, players = state.players } = {}) {
  const stageNumber = state.stageNumber + 1
  events.push({ type: 'stage-changed', status: 'playing', game: game.kind, stage, stageNumber })
  return { ...state, status: 'playing', stageNumber, game, players }
}

export function endGameToResults(state, endReason, endMessage, events, fixed = {}) {
  const prevGame = state.game
  const stageNumber = state.stageNumber + 1
  const lastResult = {
    game: prevGame ? prevGame.kind : null,
    packId: prevGame ? prevGame.packId : null,
    packKind: prevGame ? prevGame.packKind : null,
    endReason,
    endMessage: endMessage ?? null,
    participantIds: state.players.map(p => p.id),
    ...fixed,
  }
  events.push({ type: 'game-ended', stageNumber, reason: endReason, message: endMessage ?? null })
  events.push({ type: 'stage-changed', status: 'results', game: lastResult.game, stage: 'results', stageNumber })
  return { ...state, status: 'results', stageNumber, game: null, lastResult }
}
