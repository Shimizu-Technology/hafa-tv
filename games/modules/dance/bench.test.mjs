// What the tests of Dance Along share: a whole song with a look inside, and pictures that come late, seldom, trembling or in
// the wrong order. `node games/modules/dance/bench.test.mjs` says what lazy and good dancers get. No tests in here.

import { fileURLToPath } from 'node:url'
import { STEP_MS } from '../../live/world.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { dancer } from './bot.test.mjs'
import * as dance from './rules.mjs'

// a and b: as in games/test-body.mjs, null for nobody and undefined for no news. A picture gets there `age` ms after it was
// taken, a number or (ms, random) => ms, `fps` a second. times: how much it trembles, 1 as recorded. hides: ms => joints.
export function play({ song = 'island', people = 1, a, b = null, seed = 1, age = 150, torso = 21, fps = 30, times = 0, hides = () => [], onStep = () => {} }) {
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const { state } = dance.start({ seats, options: { people: people === 2 ? 'two' : 'one', song }, now: 0 })
  const random = mulberry32(seed)
  const world = dance.world({ ...state, step: 'play', camera: 'p1', on: true, round: 1 }, { seats, random })
  const camera = newCamera({ count: people, torso })
  const { round } = world
  const onTheWay = []
  let [news, newsAt, next] = [null, 0, 0]
  while (dance.over(world) === null) {
    const ms = world.clock * STEP_MS
    if (world.step >= next) {
      next += 30 / fps
      const now = { step: 'play', ms: world.step * STEP_MS, clock: world.clock, still: world.still, show: dance.showDance(round) }
      const hows = [a(now), b?.(now) ?? null]
      if (hows[0] !== undefined) {
        const more = camera(...hows)
        if (times > 0) tremble(more, { picture: world.step + seed * 40, times, torso })
        for (const joint of hides(ms)) more[10 + joint * 2] = more[11 + joint * 2] = -1
        const late = Math.max(1, Math.round((typeof age === 'function' ? age(ms, random) : age) / STEP_MS))
        onTheWay.push({ more, late, due: world.step + late })
      }
    }
    const come = onTheWay.filter(({ due }) => due <= world.step)
    if (come.length > 0) {
      come.forEach(one => onTheWay.splice(onTheWay.indexOf(one), 1))
      const { more, late } = come.at(-1)
      news = [...more]
      news[1] = Math.round(late * STEP_MS)
      newsAt = world.step
    }
    dance.step(world, { p1: { more: news, moreMs: (world.step - newsAt) * STEP_MS, pressed: false } }, random)
    onStep(round, world)
  }
  return { round, plan: round.plan, world, ...dance.over(world).result }
}

const swing = (ms, speed) => Math.sin(ms / speed)
export const LAZY = {
  'stands still': () => ({}),
  'sits still': () => ({ sits: true }),
  'arms up all the time': () => ({ left: 'up', right: 'up' }),
  'arms out all the time': () => ({ left: [320, 205], right: [640, 205] }),
  'waves one hand': ({ ms }) => ({ right: [570 + swing(ms, 130) * 50, 100] }),
  'waves both, quickly': ({ ms }) => ({ left: [390 + swing(ms, 90) * 50, 100], right: [570 + swing(ms, 90) * 50, 100] }),
  'flails up and down': ({ ms }) => ({ left: [380, 200 + swing(ms, 160) * 120], right: [580, 200 + swing(ms, 160) * 120] }),
  'flails, one after the other': ({ ms }) => ({ left: [380, 200 + swing(ms, 230) * 120], right: [580, 200 - swing(ms, 230) * 120] }),
  'hops about, arms hanging': ({ ms }) => ({ side: swing(ms, 310) * 0.4, duck: Math.abs(swing(ms, 210)) * 0.3 }),
}
export const DANCERS = {
  'dances well': dancer(0, 1),
  'follows by eye, 350 ms behind': dancer(0, 1, { late: 350, size: 0.9, off: 15, slow: 0.7, drifts: 40 }),
  'on a chair, small movements': dancer(0, 1, { late: 300, size: 0.65, off: 15, slow: 0.7, drifts: 60, sits: true }),
  'a child of five': dancer(0, 1, { late: 380, size: 0.7, off: 25, slow: 1.8, drifts: 110, misses: 4 }),
  'gets every second move': dancer(0, 1, { late: 300, size: 0.8, off: 20, slow: 1, misses: 2 }),
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === 'numbers') {
  const looks = [{ fps: 30, times: 1 }, { fps: 10, times: 1, age: 250 }, { fps: 6, times: 2, age: (_, random) => 250 + random() * 250 }]
  for (const [name, a] of Object.entries({ ...LAZY, ...DANCERS })) {
    const cells = ['island', 'disco', 'party'].map(song => looks.map((look, i) => {
      const { score, full, plan } = play({ song, a, seed: i + 1, ...look })
      return `${score}/${plan.length * 3} ${full}%`.padEnd(12)
    }).join(' '))
    console.log(name.padEnd(32), cells.join(' | '))
  }
}
