// Made-up people who play Shape Up, for a demo on the TV (games/demo.mjs). They get into the shape that the wall shows, each in their own time,
// miss one now and then, and are glad when they're through. There's no camera and no picture of anybody, so Pip is in the hole.
import { CENTRES } from '../../body/body.mjs'
import { THROUGH } from './rules.mjs'
import { NONE, SHAPES, STRONG_ARMS } from './look/shapes.js'

const ARM = 103, TURN_MS = 480
const MISSES = [[6], [2, 7]] // Walls, from 0. So two of them don't end level.
const SEES_MS = [520, 760]
const down = [72, 122], up = [60, -128]
// From the shoulder to the elbow and the hand, outward and down, then how far over the trunk is and how far apart the feet.
const STAND = [...half(down), ...down, ...half(down), ...down, 0, 0], GLAD = [...half(up), ...up, ...half(up), ...up, 0, 0]
function half([x, y]) { return [x / 2 + 10, y / 2] }

export function poseFor(id) {
  const [left, right, lean, legs] = SHAPES[id]
  const arm = degrees => {
    if (id === STRONG_ARMS) return [79, 13, 85, -65]
    const a = degrees * Math.PI / 180, hand = [Math.cos(a) * ARM, Math.sin(a) * ARM]
    return [hand[0] / 2, hand[1] / 2, ...hand]
  }
  return [...arm(left), ...arm(right), Math.tan(lean * Math.PI / 180) * 2.5, Math.tan(legs * Math.PI / 180) * 90]
}

// The same as games/made-up-body.mjs wants it, for somebody in this place.
function bodyAt(place, count, [a, b, c, d, e, f, g, h, lean, apart]) {
  const x = CENTRES[count][place], y = 205, over = lean * 50, at = (way, out, low) => [x + over + way * (46 + out), y + low]
  return { lean, left: at(-1, c, d), right: at(1, g, h), elbows: [at(-1, a, b), at(1, e, f)],
    legs: [[x - 30 - apart, 420], [x + 30 + apart, 420], [x - 32 - apart * 2, 510], [x + 32 + apart * 2, 510]] }
}

export const demo = {
  settings: ({ people, pace, level }) => ({ people: people === 2 ? 'two' : 'one', pace, level: level ? `level-${level}` : 'next' }),
  player({ place, people }) {
    const plans = [] // What they see, and when they begin to move for it.
    let from = STAND, to = STAND, began = -TURN_MS, seen = ''
    const poseAt = clock => { const t = Math.max(0, Math.min(1, (clock - began) / TURN_MS)), soft = t * t * (3 - 2 * t); return from.map((n, i) => n + (to[i] - n) * soft) }
    return (frame, clock, late) => {
      const [index, , , , , rows] = frame[4], [id, , outcome] = rows[place] ?? [] // None yet while it counts down.
      const key = id === undefined ? '' : `${index}:${id}:${outcome >= THROUGH ? 'glad' : outcome ? 'over' : 'on'}`
      if (key !== seen) {
        seen = key
        const pose = !key || id === NONE ? STAND : outcome >= THROUGH ? GLAD : outcome || MISSES[place].includes(index) ? STAND : poseFor(id)
        plans.push([clock + late + SEES_MS[place], pose])
        if (outcome) plans.push([clock + late + 1_700, STAND])
      }
      while (plans.length && clock >= plans[0][0]) { from = poseAt(clock); to = plans.shift()[1]; began = clock }
      return bodyAt(place, people, poseAt(clock))
    }
  },
}
