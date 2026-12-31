// Somebody who plays Plug the Leaks well, for the bench, its pictures and the simulation. The first one stands and the second sits.
import { CENTRES, LEFT_HIP, NOSE, RIGHT_HIP } from '../../body/body.mjs'
import { newCamera } from '../../test-body.mjs'
import { NAMES, onto } from './poses.mjs'
import { OPEN, WARNS } from './rules.mjs'

const SHOW = 4 // Where the places begin in what the game shows.
export const LANE = 9 // Where the holes begin in a place, and how many numbers each has.
export const EACH = 5

// The holes of a place, from its centre.
export const holesOf = (lane, centre) => Array.from({ length: Math.max(0, (lane.length - LANE) / EACH) }, (_, n) => {
  const [x, y, part, thing, by] = lane.slice(LANE + n * EACH)
  return { x: x - centre, y, part, thing, by }
})

// How they stand on the bench for 13 points from their centre.
export function standsLike(points, centre, sits = false) {
  const at = n => points[n] && [points[n][0] + centre, points[n][1]]
  const x = (points[LEFT_HIP][0] + points[RIGHT_HIP][0]) / 2
  const over = (points[NOSE][0] - x) / 1.4
  return { sits, side: x / 125, lean: over / 50, elbows: [at(3), at(4)], left: at(5), right: at(6), legs: [9, 10, 11, 12].map(at) }
}

// `slow`: how long they take to understand, and `moves` to get there. clumsy: they do nothing about every so many-th group.
export function person(place, count, { sits = place === 1, slow = 500, moves = 450, clumsy = 9 } = {}) {
  const centre = CENTRES[count][place]
  let last = null
  let since = 0
  return ({ show, still, clock }) => {
    const lane = show?.[SHOW + place]
    const ms = clock * 1000 / 30
    if (still || !(lane?.length > 1) || ![WARNS, OPEN].includes(lane[1])) return { sits }
    const holes = holesOf(lane, centre)
    if (last !== lane[5]) [last, since] = [lane[5], ms]
    const n = Math.round(lane[5] / 100) + place
    const t = Math.max(0, Math.min(1, (ms - since - slow) / moves))
    if (t === 0 || (clumsy > 0 && n % clumsy === 0)) return { sits }
    const to = onto(NAMES[lane[2]], lane[3], holes.map(({ x, y }) => [x, y]))
    const from = onto(NAMES[lane[2]], lane[3], holes.map(({ x, y }) => [x * 0.5, y + 70]))
    return standsLike(t === 1 ? to : from.map((at, i) => at && at.map((value, k) => value + ((to[i]?.[k] ?? value) - value) * t)), centre, sits)
  }
}

export default {
  length: [10, 1250],
  pace: { camera: [2, 4], rest: [3, 7] },
  person,
  choose({ view }) {
    if (view.step === 'camera' && view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.step === 'camera' && view.body.role === 'camera') return ['camera', { on: 'yes' }]
    if (view.step === 'rest' && !view.last && view.waitMs <= 0 && view.body.role === 'camera') return ['again', {}]
    return null
  },
  press() {},
  steer({ state, frame, id, me }) {
    if (state?.camera !== id) return null
    const count = state.people
    me.people ??= [person(0, count), count === 2 ? person(1, 2) : () => null]
    me.sends ??= newCamera({ count, age: 220 })
    const now = { show: frame?.[0] === 2 ? frame[4] : [], still: frame?.[0] === 2 && frame[1][1] !== 0, clock: frame?.[1]?.[0] ?? 0 }
    return { more: me.sends(...me.people.map(one => one(now))) }
  },
}
