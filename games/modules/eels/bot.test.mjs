// How people play Eel Feast, for the harness in games/try and for rules.test.mjs. No tests in here.
//
// They know only what the TV shows, late, and they are not the computer's eels: computer.mjs has nothing to do
// with this file.

const MIDDLE = { x: 480, y: 246 }
const OUT = 1 | 2
const GLOW = 4

// What a person remembers of the TV: where every eel has been, and the food that lies about.
export function openEyes() {
  const seen = { eels: [], food: new Map(), scene: null }
  return {
    seen,
    take(frame, scene) {
      if (scene && scene !== seen.scene) {
        Object.assign(seen, { scene, food: new Map(), eels: scene.ways.map(way => ({ way: pairs(way) })) })
        for (let k = 0; k < scene.food.length; k += 4) seen.food.set(scene.food[k], { x: scene.food[k + 1], y: scene.food[k + 2], kind: scene.food[k + 3] })
      }
      const [clock, eels, fresh, lost] = frame
      seen.clock = clock
      for (let k = 0; k < fresh.length; k += 4) seen.food.set(fresh[k], { x: fresh[k + 1], y: fresh[k + 2], kind: fresh[k + 3] })
      for (let k = 0; k < lost.length; k += 2) seen.food.delete(lost[k])
      for (let i = 0; i < eels.length / 6; i++) {
        const [x, y, long, , state, points] = eels.slice(i * 6, i * 6 + 6)
        const eel = seen.eels[i] ??= { way: [] }
        Object.assign(eel, { x, y, long, points, on: !(state & OUT), glow: Boolean(state & GLOW) })
        if (!eel.on) eel.way = []
        else if (!eel.way.length || Math.hypot(x - eel.way.at(-1)[0], y - eel.way.at(-1)[1]) > 4) eel.way.push([x, y])
        let far = 0
        for (let k = eel.way.length - 1; k > 0; k--) {
          far += Math.hypot(eel.way[k][0] - eel.way[k - 1][0], eel.way[k][1] - eel.way[k - 1][1])
          if (far > long) { eel.way = eel.way.slice(k - 1); break }
        }
      }
    },
  }
}
const pairs = list => Array.from({ length: list.length / 2 }, (_, k) => [list[k * 2], list[k * 2 + 1]])

// late: thumbs (of 1/15 s) from seeing to doing. far: how many steps they look ahead. miss: how often they don't
// look at all. shake: how badly they aim.
const HOW = {
  good: { late: 3, far: 28, miss: 0.04, shake: 0.12, dash: 0.04 },
  normal: { late: 4, far: 20, miss: 0.16, shake: 0.3, dash: 0.03 },
  wanders: { late: 4, far: 20, miss: 0.16, shake: 0.3, dash: 0.03 },
  slow: { late: 7, far: 14, miss: 0.25, shake: 0.5, dash: 0.01 },
  little: { late: 7, far: 8, miss: 0.4, shake: 0.8, dash: 0.06 },
}
const OFF = [0, 0.5, -0.5, 1, -1, 1.6, -1.6, 2.4, -2.4]
const STEP = 3.5

export function steer(seen, i, me) {
  const how = HOW[me.typeName] ?? HOW.normal
  me.plans ??= []
  me.turns = (me.turns ?? 0) + 1
  if (me.turns % 2 === 1) me.plans.push({ at: me.turns + how.late, thumb: decide(seen, i, me, how) })
  while (me.plans.length > 0 && me.plans[0].at <= me.turns) me.thumb = me.plans.shift().thumb
  return me.thumb ?? null
}

const wayOf = ({ x, y, way }) => {
  const [bx, by] = way.at(-2) ?? [x - 1, y]
  return Math.atan2(y - by, x - bx)
}

function decide(seen, i, me, how) {
  const eel = seen.eels[i]
  if (!eel?.on) return { x: 0, y: 0, down: false }
  const far = place => Math.hypot(place.x - eel.x, place.y - eel.y)
  const way = wayOf(eel)
  if (me.goal && far(me.goal) < 28) seen.food.delete(me.goal.id) // Also when they missed on the TV who ate it.
  if (!me.goal || !seen.food.has(me.goal.id) || me.turns > me.until) {
    const worth = food => {
      const turn = Math.atan2(food.y - eel.y, food.x - eel.x) - way
      return (far(food) + Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 40) / (food.kind > 20 ? 2.5 : 1)
    }
    // One of the best, and not always the very best.
    const skip = me.typeName === 'little' ? me.pick(8) : me.pick(2)
    const best = []
    for (const [id, food] of seen.food) {
      const n = worth(food)
      if (best.length > skip && n >= best.at(-1).n) continue
      best.push({ n, id, food })
      best.sort((a, b) => a.n - b.n)
      if (best.length > skip + 1) best.pop()
    }
    const last = best.at(-1)
    me.goal = last ? { id: last.id, ...last.food } : { id: -1, ...MIDDLE }
    me.until = me.turns + 45
  }
  let turn = Math.atan2(me.goal.y - eel.y, me.goal.x - eel.x) + (me.pick(1000) / 1000 - 0.5) * how.shake
  if (!me.chance(how.miss)) turn = around(seen, i, me, turn, how)
  if (me.chance(how.dash)) me.dashing = me.turns + 8
  return { x: Math.cos(turn) * 0.9, y: Math.sin(turn) * 0.9, down: me.turns < (me.dashing ?? 0) && eel.long > 170 }
}

// The way nearest to the one they want with nobody in it, as far as they look.
function around(seen, i, me, wish, how) {
  const eel = seen.eels[i]
  const others = seen.eels.filter((other, n) => n !== i && other.on && !other.glow)
  const walls = others.flatMap(other => other.way.filter(([x, y], k) => k % 2 === 0 && Math.abs(x - eel.x) < 200 && Math.abs(y - eel.y) < 200))
  const heads = others.map(other => ({ x: other.x, y: other.y, way: wayOf(other) }))
  // They know what their thumb is doing, so they know about where they'll be.
  const thumb = me.thumb && Math.atan2(me.thumb.y, me.thumb.x)
  const swim = (at, to) => {
    const turn = Math.atan2(Math.sin(to - at.way), Math.cos(to - at.way)) * 0.4
    const next = at.way + Math.max(-0.15, Math.min(0.15, turn))
    return { x: at.x + Math.cos(next) * STEP, y: at.y + Math.sin(next) * STEP, way: next }
  }
  let from = { x: eel.x, y: eel.y, way: wayOf(eel) }
  for (let step = 0; step < how.late * 2; step++) from = swim(from, thumb ?? from.way)
  const free = to => {
    let at = from
    for (let step = 1; step <= how.far; step++) {
      at = swim(at, to)
      if (step % 3 !== 0) continue
      if (walls.some(([x, y]) => Math.hypot(x - at.x, y - at.y) < 23)) return step
      const later = (step + how.late * 2) * STEP
      if (heads.some(({ x, y, way }) => {
        const along = Math.max(0, Math.min(later, (at.x - x) * Math.cos(way) + (at.y - y) * Math.sin(way)))
        return Math.hypot(x + Math.cos(way) * along - at.x, y + Math.sin(way) * along - at.y) < 24
      })) return step
    }
    return Infinity
  }
  const ways = OFF.map(off => ({ to: wish + off, free: free(wish + off) }))
  return (ways.find(one => one.free === Infinity) ?? ways.sort((a, b) => b.free - a.free)[0]).to
}

export default {
  length: [130, 150],
  button: '.eels-dash',
  steer({ frame, scene, state, id, me }) {
    me.eyes ??= openEyes()
    me.eyes.take(frame, scene)
    return steer(me.eyes.seen, state.eels.findIndex(eel => eel.id === id), me)
  },
}

// One made-up person, for a test without the harness.
export function person(random, typeName = 'normal') {
  return { typeName, chance: share => random() < share, pick: n => Math.floor(random() * n) }
}
