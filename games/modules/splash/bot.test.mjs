// How people play Color Splash, for the harness in games/try. No tests in here.

const NEAR = 60

export default {
  length: [165, 210],

  // To what lies on the floor, when it's worth the walk, and otherwise to somewhere else. A little one often
  // forgets where they were going.
  steer({ frame, state, id, me }) {
    const i = state.crabs.findIndex(crab => crab.id === id)
    const [x, y] = frame[1].slice(i * 4)
    const far = place => Math.hypot(place.x - x, place.y - y)
    if (!me.goal || far(me.goal) < NEAR || me.chance(me.typeName === 'little' ? 0.08 : 0.02)) {
      me.goal = { x: 60 + me.pick(840), y: 60 + me.pick(420) }
      const things = Array.from({ length: frame[3].length / 4 }, (_, n) => ({ x: frame[3][n * 4 + 1], y: frame[3][n * 4 + 2] }))
      const [nearest] = things.sort((a, b) => far(a) - far(b))
      if (nearest && me.knows()) me.goal = nearest
    }
    const push = { good: 1, slow: 0.6 }[me.typeName] ?? 0.85
    const way = far(me.goal) || 1
    return { x: (me.goal.x - x) / way * push, y: (me.goal.y - y) / way * push, down: false }
  },
}
