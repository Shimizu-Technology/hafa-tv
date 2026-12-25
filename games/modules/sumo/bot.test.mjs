// How people play Crab Sumo, for the harness in games/try and for rules.test.mjs. No tests in here.

const X = 480
const Y = 284
const OFF = 8
const THINK = 4 // Looks up this often, in thumbs of 1/15 s: about a quarter of a second.

export default {
  length: [105, 195], // Shorter alone: a round is over soon after the one person is off.
  button: '.sumo-bump',

  // On the island: get behind somebody, seen from the middle, and dash when they're close. Near the edge with
  // somebody close: back to the middle. On a float: go where a wave reaches the crab that's nearest the edge.
  steer({ frame, state, id, me }) {
    if (me.typeName in SIMPLE) return SIMPLE[me.typeName]({ frame, me, i: state.crabs.findIndex(crab => crab.id === id) })
    me.turns = (me.turns ?? 0) + 1
    const every = { good: 3, slow: 7, little: 6 }[me.typeName] ?? THINK
    if (me.thumb && me.turns % every !== 0) return { ...me.thumb, down: false }
    const [[phase, , radius], crabs] = frame
    const i = state.crabs.findIndex(crab => crab.id === id)
    const at = n => ({ n, x: crabs[n * 4], y: crabs[n * 4 + 1], state: crabs[n * 4 + 3], out: Math.hypot(crabs[n * 4] - X, crabs[n * 4 + 1] - Y) })
    const mine = at(i)
    const others = state.crabs.map((_, k) => at((k + me.turns) % state.crabs.length)).filter(({ n, state: on }) => n !== i && !(on & OFF))
    const far = other => Math.hypot(other.x - mine.x, other.y - mine.y)
    const go = (x, y, down = false) => {
      const shake = { good: 0.15, little: 0.9, slow: 0.5 }[me.typeName] ?? 0.35
      const turn = Math.atan2(y, x) + (me.pick(1000) / 1000 - 0.5) * shake * 2
      me.thumb = { x: Math.cos(turn) * 0.9, y: Math.sin(turn) * 0.9 }
      return { ...me.thumb, down }
    }
    if (phase !== 1 || others.length === 0) return go(X - mine.x, Y - mine.y, phase === 0 && me.chance(0.03))
    if (mine.state & OFF) {
      const [goal] = others.sort((a, b) => b.out - a.out)
      return go(X * 2 - goal.x - mine.x, Y * 2 - goal.y - mine.y, me.chance(me.typeName === 'little' ? 0.1 : 0.2))
    }
    const [near] = others.sort((a, b) => far(a) - far(b))
    if (mine.out > radius - 38 && me.knows()) return go(X - mine.x, Y - mine.y, far(near) < 90 && me.chance(0.1))
    if (me.typeName === 'little' && me.chance(0.3)) return go(me.pick(200) - 100, me.pick(200) - 100, me.chance(0.3))
    // Whoever is close and near the edge.
    if (me.goal === undefined || me.chance(0.15)) me.goal = others.sort((a, b) => far(a) - a.out * 0.8 - far(b) + b.out * 0.8)[0].n
    const goal = others.find(({ n }) => n === me.goal) ?? near
    const wayOut = goal.out > 10 ? { x: (goal.x - X) / goal.out, y: (goal.y - Y) / goal.out } : { x: 0, y: 0 }
    const behind = Math.min(45, far(goal) * 0.45)
    const to = { x: goal.x - wayOut.x * behind - mine.x, y: goal.y - wayOut.y * behind - mine.y }
    const lined = ((goal.x - mine.x) * wayOut.x + (goal.y - mine.y) * wayOut.y) / Math.max(1, far(goal))
    const dash = far(goal) < 125 && (lined > 0.2 || me.chance(0.15)) && me.chance({ good: 0.9, slow: 0.3, little: 0.35 }[me.typeName] ?? 0.55)
    return dash ? go(goal.x - mine.x, goal.y - mine.y, true) : go(to.x, to.y)
  },
}

// Three ways small children play. Nobody should win by one of the first two.
const SIMPLE = {
  // A phone nobody touches.
  untouched: () => null,
  // The thumb stays toward the middle and the button is never pressed.
  middle({ frame: [, crabs], me, i }) {
    me.turns = (me.turns ?? 0) + 1
    if (me.thumb && me.turns % 4 !== 1) return me.thumb
    const [x, y] = [X - crabs[i * 4], Y - crabs[i * 4 + 1]]
    const turn = Math.atan2(y, x) + (me.pick(1000) / 1000 - 0.5) * 0.9
    return me.thumb = Math.hypot(x, y) < 14 ? { x: 0, y: 0, down: false } : { x: Math.cos(turn) * 0.9, y: Math.sin(turn) * 0.9, down: false }
  },
  // Runs at the nearest crab and presses now and then.
  nearest({ frame: [, crabs], me, i }) {
    me.turns = (me.turns ?? 0) + 1
    if (me.thumb && me.turns % 5 !== 1) return { ...me.thumb, down: false }
    const ways = []
    for (let k = 0; k < crabs.length / 4; k++) {
      if (k !== i && !(crabs[k * 4 + 3] & OFF)) ways.push([crabs[k * 4] - crabs[i * 4], crabs[k * 4 + 1] - crabs[i * 4 + 1]])
    }
    const [[x, y] = [1, 0]] = ways.sort((a, b) => Math.hypot(...a) - Math.hypot(...b))
    const turn = Math.atan2(y, x) + (me.pick(1000) / 1000 - 0.5) * 0.9
    me.thumb = { x: Math.cos(turn) * 0.9, y: Math.sin(turn) * 0.9 }
    return { ...me.thumb, down: me.chance(0.25) }
  },
}

// One made-up person, for a test without the harness.
export function person(random, typeName = 'normal') {
  const chance = share => random() < share
  return {
    typeName, chance, pick: n => Math.floor(random() * n),
    knows: () => chance({ good: 0.97, slow: 0.6, little: 0.5 }[typeName] ?? 0.75),
  }
}
