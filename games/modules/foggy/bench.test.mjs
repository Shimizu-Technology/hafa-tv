// What the tests of Foggy Photo share: made-up photos, whole rounds of six photos with made-up people, late, missing and
// trembling pictures, and a look inside. No tests in here.

import { CENTRES } from '../../body/body.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { newCamera } from '../../test-body.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { wiping } from './bot.test.mjs'
import { shareOf } from './glass.mjs'
import * as foggy from './rules.mjs'

export { wiping }
const { ASKS, PART_MS, SHOWS, WIPES } = foggy

const NAMES = ['Grandpa Sunny', 'Auntie Shell', 'Cousin Wave', 'Uncle Coral', 'Nana Breeze', 'Baby Star', 'Tata Reef', 'Nino Palm', 'Nina Cloud', 'Primo Moon']
export const PHOTOS = Array.from({ length: 24 }, (_, n) => ({ id: `made-up-${n}`, kind: 'person', name: NAMES[n % NAMES.length], year: 1980 + n }))

// Always the same, whatever hangs there.
export const LAZY = {
  'never moves': () => ({}),
  'arms always up': () => ({ left: 'up', right: 'up' }),
  'always leans left': () => ({ lean: -0.95 }),
  'always points right': ({ centre }) => ({ right: [centre + 175, 205] }),
  'both arms out': ({ centre }) => ({ left: [centre - 175, 205], right: [centre + 175, 205] }),
  'waves and never answers': ({ ms, centre }) => ({ right: [centre + 100 + Math.sin(ms / 140) * 40, 110] }),
  'wipes and never answers': ({ ms, centre }) => wiping(ms, centre),
  'sways from side to side': ({ ms }) => ({ lean: Math.sin(ms / 500), side: Math.sin(ms / 500) * 0.8 }),
  'jumps about': ({ ms }) => ({ jump: Math.max(0, Math.sin(ms / 240)), lean: Math.sin(ms / 310) }),
}
// Doesn't wipe, and takes one of the two as soon as they hang there.
export const guesser = ({ show, part, partMs }) => ({ lean: show[0] === ASKS && partMs > show[2] * 10 - part * PART_MS + 300 ? ((part * 5 + 1) % 3 ? 0.95 : -0.95) : 0 })

// Wipes, knows the photo once so much of it is clear (another share for each), needs `slow` ms and then holds the answer.
// `fast`: how quickly the hands go. `how`: 'lean', 'step' or 'point'.
export function player({ knows = [0.2, 0.5], slow = 700, fast = 1, how = 'lean', one = false, seed = 1 } = {}) {
  const random = mulberry32(seed)
  let photo = null
  return ({ part, serial, partMs, share, show, right, centre, sits, ms }) => {
    if (photo?.serial !== serial) photo = { serial, at: knows[0] + random() * (knows[1] - knows[0]), knew: null }
    if (show[0] === SHOWS || part === null) return {}
    if (share >= photo.at) photo.knew ??= partMs
    if (show[0] !== ASKS || photo.knew === null || partMs < photo.knew + slow) return wiping(ms, centre, { fast, one })
    const way = (right * 2 - 1) * Math.min(1, (partMs - photo.knew - slow) / 350) // Nobody is there at once.
    if (how === 'point') return way < 0 ? { left: [centre - 165, 210] } : { right: [centre + 165, 210] }
    return how === 'step' && !sits ? { side: way * 0.75 } : { lean: way * 0.9 }
  }
}

// One round of six photos and the row, as the room would play it. people: a function for each place, given
//   { ms (of the whole round, when the picture is taken), partMs, part, serial, phase, show, share, right, i, count, centre, sits, round, world }
// that says how they stand on the bench, null for nobody, undefined for no news from the phone. It gets there `age` later,
// which may also be (ms, round) => ms. `alter` may change the camera's numbers. `times`: how much they tremble, 1 being as
// recorded from a real camera. `list(ms)`: the photos there are then. onPart(state) sees each new state of the room.
export function play({ people, sits = [], seed = 1, age = 150, torso = 21, fps = 30, times = 0, photos = PHOTOS, hides = () => [], alter = () => {}, onStep = () => {}, onState = () => {}, list = null }) {
  const count = people.length
  const seats = [{ id: 'p1', colorSlot: 0, little: false, away: false }]
  const random = mulberry32(seed * 7_919)
  const args = { seats, random, now: 0, photos, used: [], options: { people: count === 2 ? 'two' : 'one' } }
  let { state } = foggy.start(args)
  Object.assign(state, { step: 'meet', camera: 'p1', on: true, round: 0 })
  state = foggy.advance(state, { ...args, outcome: { why: 'done', quiet: false, sizes: null, seen: [true, true], sits: [false, false], result: null } }).state
  if (state.step !== 'play') throw new Error(`Not the round but ${state.step}`)
  const camera = newCamera({ count, torso })
  const ageAt = typeof age === 'function' ? age : () => age
  const onTheWay = []
  const parts = []
  let [news, newsAt, next, tick, had] = [null, 0, 0, 0, photos]
  while (state.step === 'play') {
    onState(state)
    const world = foggy.world(state, { seats, random })
    const { round } = world
    let outcome = null
    while ((outcome = foggy.over(world)) === null) {
      const ms = tick * STEP_MS
      if (list && list(ms) !== had) {
        had = list(ms)
        ;({ state } = foggy.photos(state, { photos: had }))
        onState(state)
      }
      if (tick >= next) {
        next += 30 / fps
        const show = foggy.showPhoto(round)
        const hows = people.map((one, i) => one({
          ms, partMs: world.clock * STEP_MS - round.from, part: round.part, serial: state.foggy.serial, phase: round.phase, show, share: shareOf(round.glass), right: round.right,
          i, count, centre: CENTRES[count][i], sits: Boolean(sits[i]), round, world,
        })).map((how, i) => (how && sits[i] ? { ...how, sits: true } : how))
        if (!hows.includes(undefined)) {
          const more = camera(...hows)
          if (times > 0) tremble(more, { picture: tick + seed * 7, times, torso })
          for (const joint of hides(ms, round)) more[10 + joint * 2] = more[11 + joint * 2] = -1
          alter(more, { ms, round, world })
          const late = Math.max(1, Math.round(ageAt(ms, round) / STEP_MS))
          onTheWay.push({ more, late, due: tick + late })
        }
      }
      const here = onTheWay.filter(({ due }) => due <= tick)
      if (here.length > 0) {
        const { more, late } = here.at(-1)
        here.forEach(one => onTheWay.splice(onTheWay.indexOf(one), 1))
        news = more
        news[1] = Math.min(1000, Math.round(late * STEP_MS))
        newsAt = tick
      }
      foggy.step(world, { p1: { more: news, moreMs: (tick - newsAt) * STEP_MS, pressed: false } }, random, state)
      onStep(round, world, state)
      tick += 1
      if (tick > 5_000) throw new Error('The round never ends')
    }
    parts.push({ part: round.part, answer: round.answer, right: round.right, stars: round.stars, share: shareOf(round.glass), judged: round.phase === SHOWS, answerMs: round.phase === SHOWS ? round.since - round.from : null, why: outcome.why })
    ;({ state } = foggy.advance(state, { ...args, photos: undefined, outcome: { ...outcome, quiet: false } }))
  }
  return { state, result: state.results?.at(-1) ?? null, parts, ms: tick * STEP_MS }
}

export const mean = list => list.reduce((all, one) => all + one, 0) / list.length
export { WIPES, ASKS, SHOWS }
