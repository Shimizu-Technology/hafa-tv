// What the tests of Crab Freeze share: a whole round with a look inside, and the trembling of a real camera on made-up people.
// games/camera/recorded.json has the joints of somebody who stands, hops and lunges in two free videos. No tests in here.

import { readFileSync } from 'node:fs'
import { STEP_MS } from '../../live/world.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import * as crab from './rules.mjs'

export const recorded = JSON.parse(readFileSync(new URL('../../camera/recorded.json', import.meta.url)))
export const JOINTS = [1, 2, 7, 8, 11, 12] // Shoulders, hips, feet: what was recorded.
export const TORSO = 15.5 // Of whoever stands there, in % of the picture's height.

// How far each recorded joint is from where it is on average, in torsos.
const standing = recorded.lunges.filter(([ms]) => ms > 500 && ms < 6_000).map(([, joints]) => joints)
const average = standing[0].map((_, i) => standing.reduce((sum, joints) => sum + joints[i], 0) / standing.length)
const LENT = { 0: 1, 3: 1, 4: 0, 5: 1, 6: 4, 9: 2, 10: 4 } // The others borrow it from one of those, half as much again.
function trembling(joint, picture) {
  const own = JOINTS.indexOf(joint)
  const k = (own < 0 ? LENT[joint] : own) * 3
  const round = 2 * (standing.length - 1)
  const n = (picture + (own < 0 ? 37 : 0)) % round
  const now = standing[n < standing.length ? n : round - n] // There and back, so it never leaps.
  return [0, 1].map(i => (now[k + i] - average[k + i]) / 10 / TORSO * (own < 0 ? 1.5 : 1))
}

// Puts it on the numbers of a camera, for the first or for both of them.
export function tremble(more, { picture, times, torso, isAway = () => false }) {
  for (const place of [0, 1]) for (let joint = 0; joint < 13; joint++) {
    const i = 10 + place * 33 + joint * 2
    if (more[i] < 0) continue
    let [x, y] = trembling(joint, picture + place * 50).map(way => way * times * torso)
    if (isAway(joint)) [x, y] = [x + torso * 0.9, y - torso * 0.5]
    more[i] = Math.max(0, Math.min(100, Math.round(more[i] + x / 1.33)))
    more[i + 1] = Math.max(0, Math.min(100, Math.round(more[i + 1] + y)))
  }
}

// One round, with a look inside. a and b: ({ ms, phase, plan, round }) => how they stand, null for nobody, undefined for no
// news from the phone. `ms` is when the picture is taken, and it gets there `age` later. `age` may also be (ms, plan) => ms,
// so pictures can overtake each other. `times`: how much they tremble, 1 being as recorded.
// `hides`: ms => the joints of the first one that aren't found.
export function play({ people = 1, a, b = null, seed = 1, age = 100, torso = 21, fps = 30, times = 0, from = 0, hides = () => [], thumb = null, onStep = () => {} }) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = crab.start({ seats, options: { people: people === 2 ? 'two' : 'one' }, now: 0 })
  const random = mulberry32(seed)
  const world = crab.world({ ...state, step: 'play', camera: thumb ? null : 'p1', thumb: thumb ? 'p1' : null, on: true, round: 1 }, { seats, random })
  const camera = newCamera({ count: people, torso })
  const { round } = world
  const { plan } = round
  const ageAt = typeof age === 'function' ? ms => age(ms, plan) : () => age
  const onTheWay = []
  let news = null
  let newsAt = 0
  let next = 0
  while (crab.over(world) === null) {
    const clock = world.clock * STEP_MS
    const nowAt = ms => ({ ms, phase: plan.find(({ to }) => ms < to) ?? plan.at(-1), plan, round })
    if (thumb) crab.step(world, { p1: { x: 0, y: 0, pressed: false, ...thumb(nowAt(clock)) } }, random)
    else {
      // The people see the TV when the picture is taken, so it's made then, and waits for as long as it takes to get here.
      if (world.step >= next) {
        next += 30 / fps
        const hows = [a(nowAt(clock)), b?.(nowAt(clock)) ?? null]
        if (hows[0] !== undefined) {
          const more = camera(...hows)
          if (times > 0) tremble(more, { picture: world.step + from, times, torso })
          for (const joint of hides(clock)) more[10 + joint * 2] = more[11 + joint * 2] = -1
          const late = Math.max(1, Math.round(ageAt(clock) / STEP_MS))
          onTheWay.push({ more, late, due: world.step + late })
        }
      }
      const come = onTheWay.findIndex(({ due }) => due <= world.step)
      if (come >= 0) {
        // Of two that come in one step the server has only the last.
        const all = onTheWay.filter(({ due }) => due <= world.step)
        const { more, late } = all.at(-1)
        all.forEach(one => onTheWay.splice(onTheWay.indexOf(one), 1))
        news = more
        news[1] = Math.round(late * STEP_MS)
        newsAt = world.step
      }
      crab.step(world, { p1: { more: news, moreMs: (world.step - newsAt) * STEP_MS, pressed: false } }, random)
    }
    onStep(round, world, nowAt(clock).phase)
  }
  return { round, plan, ...crab.over(world).result, crab: world }
}
