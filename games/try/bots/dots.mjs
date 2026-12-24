// How Dots is played: the one to copy for a live game. See games/try/README.md.

export default {
  length: [30, 60],
  button: '.dots-splash',

  // Along the floor to the edge, and back on another line. `frame` is what the TV got last.
  steer({ frame, state, id, me }) {
    const [x, y] = frame[1].slice(state.players.indexOf(id) * 3)
    me.line ??= 60 + me.pick(420) // Everybody has a line of their own to start from.
    me.way = x < 60 ? 1 : x > 900 ? -1 : me.way ?? 1
    return { x: me.way, y: Math.sin(x / 90) + (me.line - y) / 300, down: me.chance(0.05) }
  },
}
