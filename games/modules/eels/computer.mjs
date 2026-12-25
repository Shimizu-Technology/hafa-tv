// The computer's eels. They go through the same `swim` as everybody: one thumb and one button, from what is on
// the TV. What they decide reaches the eel REACT_STEPS later. That's the same as seeing it late (`seeLate`), without
// keeping eight copies of a lagoon full of eels.
//
// `strength`, 0 to 1, is how far ahead they look, how often they overlook an eel, how well they aim and how
// often they cut in front of somebody. It's never speed, size or luck.

import { REACT_STEPS, byStrength } from '../../rivals.mjs'
import { LAGOON, SPEED, bodyOf, between, rimAt, swim } from './lagoon.mjs'

const WAYS = [0, 0.4, -0.4, 0.8, -0.8, 1.3, -1.3, 1.9, -1.9, 2.6, -2.6, 3.1]
const TIRED_STEPS = 90 // Whatever it's after, it looks for something else after this long.
const NEAR = 210
const DASH_FROM = 110 // in bites, as `size` is

export const newMind = () => ({ next: 0, plans: [], goal: null, hunt: null, blind: 0, thumb: { x: 0, y: 0, held: false, button: false } })

// This step's thumb for eel `i`.
export function computerThumb(world, i, strength, random) {
  const eel = world.eels[i]
  const { mind } = eel
  if (world.step >= mind.next) {
    mind.next = world.step + Math.round(byStrength(strength, 9, 4))
    mind.plans.push({ at: world.step + REACT_STEPS, ...decide(world, eel, i, strength, random) })
  }
  while (mind.plans.length > 0 && mind.plans[0].at <= world.step) mind.thumb = mind.plans.shift()
  return mind.thumb
}

function decide(world, eel, i, strength, random) {
  const { mind } = eel
  const aim = hunting(world, eel, i, strength, random) ?? feeding(world, eel, strength, random)
  const wobble = (random() - 0.5) * (1 - strength) * 1.1
  const wish = Math.atan2(aim.y - eel.y, aim.x - eel.x) + wobble
  // Now and then it doesn't notice an eel in its way for a moment. That's how it bumps into one.
  if (mind.blind <= world.step && random() < (1 - strength) ** 2 * 0.2) mind.blind = world.step + Math.round(byStrength(strength, 30, 8))
  const { way, safe } = mind.blind > world.step ? { way: wish, safe: true } : freest(world, eel, i, wish, Math.round(byStrength(strength, 10, 34)), strength)
  if (!safe) mind.hunt = null
  return { x: Math.cos(way), y: Math.sin(way), held: true, button: aim.dash && safe && eel.size >= DASH_FROM }
}

const anywhere = ({ room }, wide, high, random) => ({
  x: LAGOON.x + (random() - 0.5) * wide * room, y: LAGOON.y + (random() - 0.5) * high * room,
})

// To the best food it can see from here. What's behind it is farther than it looks.
function feeding(world, eel, strength, random) {
  const { mind } = eel
  const eaten = mind.goal && mind.goal.id !== null && !world.food.has(mind.goal.id)
  if (!mind.goal || eaten || world.step > mind.goal.until) {
    // A weak one often just swims about for a while.
    if (random() < (1 - strength) * 0.8) {
      return mind.goal = { id: null, ...anywhere(world, 700, 320, random), until: world.step + 30 + random() * 40, dash: false }
    }
    let best = null
    for (const { id, x, y, value } of world.food.values()) {
      const far = Math.hypot(x - eel.x, y - eel.y)
      if (far > byStrength(strength, 150, 500) || rimAt(x, y, world.room).far < 26) continue
      const turn = Math.abs(between(eel.way, Math.atan2(y - eel.y, x - eel.x)))
      // Good ones leave alone what somebody else gets to first.
      const taken = random() < strength && world.eels.some(other => other !== eel && other.on && Math.hypot(x - other.x, y - other.y) < far - 10)
      const worth = (taken ? 0.25 : 1) * value / (far + turn * 45 + 25) * (1 + (random() - 0.5) * 1.8 * (1 - strength))
      if (!best || worth > best.worth) best = { id, x, y, value, far, worth }
    }
    mind.goal = best && { ...best, until: world.step + TIRED_STEPS, dash: best.value > 1 && best.far > 110 && random() < strength * 0.5 }
  }
  return mind.goal ?? { ...anywhere(world, 500, 240, random), dash: false }
}

// Cuts in front of somebody close by: to a place a little ahead of their head.
function hunting(world, eel, i, strength, random) {
  const { mind } = eel
  if (!mind.hunt && eel.size >= 90 && random() < 0.008 + 0.035 * strength) {
    const near = world.eels.map((_, n) => n).filter(n => {
      const other = world.eels[n]
      return n !== i && other.on && other.glow === 0 && Math.hypot(other.x - eel.x, other.y - eel.y) < NEAR
    })
    if (near.length > 0) mind.hunt = { who: near[Math.floor(random() * near.length)], until: world.step + 50 }
  }
  if (!mind.hunt) return null
  const other = world.eels[mind.hunt.who]
  if (!other.on || world.step > mind.hunt.until || Math.hypot(other.x - eel.x, other.y - eel.y) > NEAR * 1.4) {
    mind.hunt = null
    return null
  }
  const ahead = 55 + Math.hypot(other.x - eel.x, other.y - eel.y) * 0.35
  return { x: other.x + Math.cos(other.way) * ahead, y: other.y + Math.sin(other.way) * ahead, dash: random() < 0.3 + strength * 0.5 }
}

// Where it is once the thumbs that are on their way have arrived.
function soon(world, { x, y, way, head, dash, mind }) {
  let at = { x, y, way, head }
  let { thumb } = mind
  for (let step = world.step; step < world.step + REACT_STEPS; step++) {
    thumb = mind.plans.findLast(plan => plan.at <= step) ?? thumb
    at = { ...swim(at, thumb.held ? Math.atan2(thumb.y, thumb.x) : null, 1, dash && thumb.button, world.speed, world.room), head }
  }
  return at
}

// The way closest to the one it wants that doesn't end at another eel in the next `look` steps. It starts from
// where it will be when this decision counts, and expects the others to swim on as they do now.
function freest(world, eel, i, wish, look, strength) {
  const speed = SPEED[world.speed]
  const reach = (look + REACT_STEPS) * speed * 2 + 40
  const from = soon(world, eel)
  const walls = []
  const heads = []
  world.eels.forEach((other, n) => {
    if (n === i || !other.on || other.glow > 0 || Math.hypot(other.x - eel.x, other.y - eel.y) > reach + other.long) return
    const wide = bodyOf(other.size) + eel.head + 4
    for (let k = other.trail.length - 1; k >= 0; k -= 4) {
      const [x, y] = other.trail[k]
      if (Math.hypot(x - eel.x, y - eel.y) < reach) walls.push([x, y, wide])
    }
    heads.push([other.x, other.y, Math.cos(other.way), Math.sin(other.way), eel.head + other.head + 4 * strength])
  })
  if (heads.length === 0) return { way: wish, safe: true }
  let best = null
  for (const off of WAYS) {
    let at = from
    let free = look
    for (let step = 1; step <= look && free === look; step++) {
      at = { ...swim(at, wish + off, 1, false, world.speed, world.room), head: eel.head }
      if (step % 2 === 1) continue
      const time = step + REACT_STEPS
      const hit = walls.some(([x, y, wide]) => Math.hypot(x - at.x, y - at.y) < wide) ||
        // Where it has swum by then its body lies.
        heads.some(([x, y, dx, dy, wide]) => {
          const along = Math.max(0, Math.min(time * speed, (at.x - x) * dx + (at.y - y) * dy))
          return Math.hypot(x + dx * along - at.x, y + dy * along - at.y) < wide
        })
      if (hit) free = step
    }
    const cost = Math.abs(off) + (free < look ? 3 + 6 * (1 - free / look) : 0)
    if (!best || cost < best.cost) best = { cost, way: wish + off, safe: free === look }
  }
  return best
}
