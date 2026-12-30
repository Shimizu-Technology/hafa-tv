// What the tests of Splat! share: whole rounds with made-up people, late, missing and trembling pictures, and a look inside.
// No tests in here.

import { CENTRES } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { standsLike } from './bot.test.mjs'
import { KINDS, pose } from './patterns.mjs'
import * as splat from './rules.mjs'

const { WAITS, beginRound, playRound } = splat

// Who does the same all the time, whatever comes.
export const LAZY = {
  'never moves': {},
  'is always down': { down: 64 },
  'always stands left': { x: -98 },
  'arms always up': { arms: ['up', 'up'] },
  'always hugs themselves': { arms: ['in', 'in'] },
}
// Up again after each one: for whoever ducks all the time that's how tall they are.
export const ducker = ({ ms, burst, i, count, sits }) => standsLike(burst && ms < burst.zero + 400 ? { down: 64 } : {}, CENTRES[count][i], sits)
export const lazy = how => ({ i, count, sits }) => standsLike(how, CENTRES[count][i], sits)

// Somebody who plays: sees a pattern on the TV, takes `slow` ms to understand it, and gets there within `moves` ms.
// `misses`: how many of a hundred they read wrong, and then they stand there. `takes`: how many of a hundred stars they try.
export function player({ slow = 600, moves = 700, misses = 0, takes = 100, seed = 1 } = {}) {
  const random = mulberry32(seed)
  let plan = null
  return ({ ms, lane, burst, i, count, sits }) => {
    if (!lane) { plan = null; return standsLike({}, CENTRES[count][i], sits) }
    if (plan?.n !== burst.n) plan = { n: burst.n, wrong: random() * 100 < misses, star: random() * 100 < takes }
    const { how, starHow } = KINDS[lane.name]
    const to = plan.wrong ? {} : (lane.star && plan.star ? starHow : how)(lane.way)
    const t = Math.max(0, Math.min(1, (ms - burst.opened - slow) / moves))
    if (t === 0) return standsLike({}, CENTRES[count][i], sits)
    const part = { ...to, x: (to.x ?? 0) * t, down: (to.down ?? 0) * t, over: (to.over ?? 0) * t }
    return standsLike(t < 0.6 ? { ...part, arms: ['hang', 'hang'] } : part, CENTRES[count][i], sits)
  }
}

// ---------------------------------------------------------------- one picture at a time, without a camera

// Pictures of one or two people for `playRound`, exactly when a test wants them.
export function table({ people = 1, seed = 1, little = false } = {}) {
  const round = beginRound({ people, little, random: mulberry32(seed) })
  const joints = (points, i) => points.map(at => at && [(people === 1 ? 50 : 25 + i * 50) + at[0] / 8, 32 + (at[1] - 205) / 6])
  // looks: for each place [seenAt, how, change] or null for nobody.
  const show = (at, ...looks) => playRound(round, Array.from({ length: people }, (_, i) => {
    const [seenAt, how, change = points => points] = looks[i] ?? [-Infinity, null]
    if (!how) return { here: false, sign: 4, seenAt, points: null, joints: null }
    const points = change(pose(how))
    return { here: true, sign: 0, seenAt, joints: joints(points, i), points: points.map(at => at && [at[0] + CENTRES[people][i], at[1]]) }
  }), { at })
  // Everybody stands there until so long before zero of the next burst.
  function until(before, how = {}) {
    for (let at = round.at + 33; ; at += 33) {
      if (round.burst && round.burst.lanes[0]?.out === WAITS && at > round.burst.zero - before) return round.burst
      show(at, ...Array(people).fill([at - 200, how]))
    }
  }
  return { round, show, until }
}

// ---------------------------------------------------------------- a whole round

// One round. people: a function for each place: ({ ms, lane, burst, round, i, count, sits }) => how they stand on the bench,
// null for nobody, undefined for no news from the phone. `ms` is when the picture is taken; it gets there `age` later, which
// may also be (ms, round) => ms. `alter` may change the camera's numbers. `times`: how much they tremble, 1 being as recorded from a real camera.
export function play({ people, sits = [], seed = 1, age = 150, torso = 21, fps = 30, times = 0, little = false, hides = () => [], alter = () => {}, onStep = () => {} }) {
  const count = people.length
  const seats = [{ id: 'p1', colorSlot: 0, little, away: false }]
  const { state } = splat.start({ seats, options: { people: count === 2 ? 'two' : 'one' }, now: 0 })
  const random = mulberry32(seed)
  const world = splat.world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  const camera = newCamera({ count, torso })
  const { round } = world
  const ageAt = typeof age === 'function' ? age : () => age
  const onTheWay = []
  let [news, newsAt, next] = [null, 0, 0]
  while (splat.over(world) === null) {
    const ms = world.clock * STEP_MS
    if (world.step >= next) {
      next += 30 / fps
      const { burst } = round
      const hows = people.map((one, i) => one({ ms, lane: burst?.lanes[i] ?? null, burst, round, world, i, count, sits: Boolean(sits[i]) }))
      if (!hows.includes(undefined)) {
        const more = camera(...hows)
        if (times > 0) tremble(more, { picture: world.step + seed * 7, times, torso })
        for (const joint of hides(ms, round)) more[10 + joint * 2] = more[11 + joint * 2] = -1
        alter(more, { ms, round, world })
        const late = Math.max(1, Math.round(ageAt(ms, round) / STEP_MS))
        onTheWay.push({ more, late, due: world.step + late })
      }
    }
    const here = onTheWay.filter(({ due }) => due <= world.step)
    if (here.length > 0) {
      const { more, late } = here.at(-1)
      here.forEach(one => onTheWay.splice(onTheWay.indexOf(one), 1))
      news = more
      news[1] = Math.min(1000, Math.round(late * STEP_MS))
      newsAt = world.step
    }
    splat.step(world, { p1: { more: news, moreMs: (world.step - newsAt) * STEP_MS, pressed: false } }, random)
    onStep(round, world)
  }
  return { ...splat.over(world), round, world, bursts: round.plan.length, most: round.plan.length + round.plan.filter(({ twist }) => twist === splat.STAR).length }
}

export const mean = list => list.reduce((all, one) => all + one, 0) / list.length
