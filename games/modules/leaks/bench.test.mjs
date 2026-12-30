// What the tests of Plug the Leaks share: whole rounds with made-up people, and late, missing and trembling pictures.
// No tests in here.

import assert from 'node:assert/strict'
import { CENTRES } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { person } from './bot.test.mjs'
import { onto, pose } from './poses.mjs'
import * as leaks from './rules.mjs'
import { beginRound, playRound } from './rules.mjs'

const wave = (ms, fast) => Math.sin(ms / fast)
// Who does the same all the time, whatever comes. x is the middle of their place.
export const LAZY = {
  'never moves': (_, x, sits) => ({ sits }),
  'arms up all the time': (_, x, sits) => ({ sits, left: 'up', right: 'up' }),
  'arms in a V all the time': (_, x, sits) => ({ sits, left: [x - 124, 126], right: [x + 124, 126] }),
  'arms out all the time': (_, x, sits) => ({ sits, left: [x - 158, 207], right: [x + 158, 207] }),
  'waves with both hands all the time': (ms, x, sits) => ({ sits, left: [x - 110 - wave(ms, 140) * 45, 105], right: [x + 110 + wave(ms, 140) * 45, 105] }),
  'swings both arms up and down all the time': (ms, x, sits) => {
    const turn = wave(ms, 260) * 1.3
    return { sits, left: [x - 46 - Math.cos(turn) * 116, 205 - Math.sin(turn) * 116], right: [x + 46 + Math.cos(turn) * 116, 205 - Math.sin(turn) * 116] }
  },
}
export const lazy = name => ({ ms, i, count, sits }) => LAZY[name](ms, CENTRES[count][i], sits)

// Somebody who plays. `slow`: ms to understand where the holes are, `moves`: to get there.
export function player(how = {}) {
  let one = null
  return ({ ms, show, i, count, sits }) => {
    one ??= person(i, count, { sits, clumsy: 0, ...how })
    return one({ show, still: false, clock: ms * 30 / 1000 })
  }
}

// One round. people: a function for each place: ({ ms, show, round, i, count, sits }) => how they stand on the bench, null
// for nobody, undefined for no news from the phone. `ms` is when the picture is taken; it gets there `age` later, which may
// also be ms => ms. `times`: how much they tremble, 1 being as recorded from a real camera. `hides`: ms => joints of the first one.
// `wide`: the picture's width in % of its height, 56 for an upright phone. `alter(numbers, { ms, world })`: changes what's sent.
export function play({ people, sits = [], seed = 1, age = 150, torso = 21, fps = 30, times = 0, wide = 133, little = false, hides = () => [], alter = () => {}, onStep = () => {} }) {
  const count = people.length
  const seats = [{ id: 'p1', colorSlot: 0, little, away: false }]
  const { state } = leaks.start({ seats, options: { people: count === 2 ? 'two' : 'one' }, now: 0 })
  const random = mulberry32(seed)
  const world = leaks.world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  const camera = newCamera({ count, torso, wide })
  const ageAt = typeof age === 'function' ? age : () => age
  const onTheWay = []
  let [news, newsAt, next, show] = [null, 0, 0, []]
  while (leaks.over(world) === null) {
    const ms = world.clock * STEP_MS
    if (world.step >= next) {
      next += 30 / fps
      const hows = people.map((one, i) => one({ ms, show, round: world.round, world, i, count, sits: Boolean(sits[i]) }))
      if (!hows.includes(undefined)) {
        const more = camera(...hows)
        if (times > 0) tremble(more, { picture: world.step + seed * 7, times, torso })
        for (const joint of hides(ms)) more[10 + joint * 2] = more[11 + joint * 2] = -1
        alter(more, { ms, world })
        const late = Math.max(1, Math.round(ageAt(ms) / STEP_MS))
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
    leaks.step(world, { p1: { more: news, moreMs: (world.step - newsAt) * STEP_MS, pressed: false } }, random)
    show = leaks.frame(world)[4]
    onStep(world.round, world, show)
  }
  return { ...leaks.over(world), round: world.round, world }
}

// ---------------------------------------------------------------- one picture at a time, without a camera

// Places for `playRound`, exactly as a test wants them. looks: for each place its points from its centre, or null for nobody.
export function table({ people = 1, seed = 1, little = false } = {}) {
  const round = beginRound({ people, little, random: mulberry32(seed) })
  const show = (at, ...looks) => playRound(round, Array.from({ length: people }, (_, i) => {
    const points = looks[i] ?? null
    if (!points) return { here: false, points: null, seenAt: -Infinity }
    return { here: true, points: points.map(p => p && [p[0] + CENTRES[people][i], p[1]]), seenAt: at - 150 }
  }), { at })
  // Goes on step by step for so long, everybody as `look` says.
  const go = (ms, look = () => pose()) => {
    for (const to = round.at + ms; round.at < to && round.home === null;) show(round.at + 1000 / 30, ...Array.from({ length: people }, (_, i) => look(i)))
  }
  const until = (is, look) => { for (let n = 0; !is(); n++) { assert.ok(n < 3_000, 'it never came'); go(1, look) } }
  const holds = i => {
    const { wave } = round.lanes[i]
    return wave ? onto(wave.kind, wave.way, wave.holes.map(({ x, y }) => [x - CENTRES[people][i], y])) : pose()
  }
  // One picture, which stays for so long.
  const picture = (ms, looks) => {
    const seenAt = round.at - 100
    for (const to = round.at + ms; round.at < to - 1;) {
      playRound(round, Array.from({ length: people }, (_, i) => ({ here: true, points: looks[i].map(p => p && [p[0] + CENTRES[people][i], p[1]]), seenAt })), { at: round.at + 1000 / 30 })
    }
  }
  return { round, show, go, until, holds, picture }
}

export const mean = list => list.reduce((all, one) => all + one, 0) / list.length
