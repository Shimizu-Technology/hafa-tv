// A made-up body in front of a camera: the numbers a camera's page would send of it. For the tests and bots (test-body.mjs),
// and for a demo on the TV (demo.mjs). How somebody stands, all of it optional:
//   { side: steps to the TV's right, in torsos     left, right: where that hand is on the stage of 960 by 540, or 'up'
//     elbows: [left, right], optional points on the same stage     legs: [knee, knee, foot, foot], the same
//     duck: 0 to 1    jump: 0 to 1, how high       sits: true, without legs     lean: -1 to 1     sign: a camera's sign }

import { CENTRES, JOINTS } from './body/body.mjs'

const TORSO = 125 // On the stage, as in games/body/people.mjs.
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

// Thirteen joints on the stage for somebody whose middle is at `centre`.
export function jointsOf(how, centre) {
  const { side = 0, left = null, right = null, duck = 0, jump = 0, lean = 0, sits = false, elbows = [], legs: given = [] } = how
  const x = centre + side * TORSO
  const y = 205 + duck * 80 - jump * 60
  const over = lean * 50
  const arm = (way, given) => {
    const from = [x + way * 46 + over, y]
    const hand = given === 'up' ? [x + way * 70 + over, y - 130] : given ?? [x + way * 72 + over, y + 122]
    return [from, elbows[way < 0 ? 0 : 1] ?? [(from[0] + hand[0]) / 2 + way * 14, (from[1] + hand[1]) / 2 + 10], hand]
  }
  const [a, b] = [arm(-1, left), arm(1, right)]
  const [hips, floor] = [y + TORSO, 510 - jump * 60]
  const legs = sits ? [null, null, null, null] : [-1, 1].map(way => [x + way * (30 + duck * 30), (hips + floor) / 2]).concat([-1, 1].map(way => [x + way * 32, floor])).map((at, i) => given[i] ?? at)
  return [[x + over * 1.4, y - 62], a[0], b[0], a[1], b[1], a[2], b[2], [x - 26, hips], [x + 26, hips], ...legs]
}

// `torso`: how large they are in the picture, in % of its height.
function numbersOf(how, { place, count, wide, torso, jumps }) {
  if (how === null || how.sign === 4) return [4, 0, 0, 0, 0, 0, 0, ...Array(JOINTS * 2).fill(-1)]
  const centre = CENTRES[count][place]
  const middle = count === 1 ? 50 : 25 + place * 50
  const scale = TORSO / torso
  const joints = jointsOf(how, centre).flatMap(at => {
    if (at === null) return [-1, -1]
    const x = Math.round(100 - middle - (at[0] - centre) / scale * 100 / wide) // A camera's picture isn't a mirror.
    const y = Math.round(32 + (at[1] - 205) / scale)
    return x < 0 || x > 100 || y < 0 || y > 100 ? [-1, -1] : [x, y]
  })
  const raised = hand => (hand === 'up' ? 100 : hand ? clamp(Math.round((327 - hand[1]) / 2.5), 0, 100) : 0)
  return [how.sign ?? 0, clamp(Math.round((how.side ?? 0) * 100), -100, 100), Math.round((how.duck ?? 0) * 100), Math.round((how.lean ?? 0) * 100), raised(how.left), raised(how.right), jumps % 100, ...joints]
}

// The numbers a camera page would send of them: 69, for one or two. Keeps count of the jumps.
export function newCamera({ count = 1, wide = 133, torso = 21, age = 60 } = {}) {
  const jumps = [0, 0]
  const wasUp = [false, false]
  return (a, b = null) => [2, age, wide, ...[a, b].flatMap((how, place) => {
    const isUp = (how?.jump ?? 0) > 0
    if (isUp && !wasUp[place]) jumps[place] += 1
    wasUp[place] = isUp
    return numbersOf(place < count ? how : null, { place, count, wide, torso, jumps: jumps[place] })
  })]
}

const wave = ms => Math.sin(ms / 140)
export const PEOPLE = {
  stand: () => ({}),
  wave: ({ ms }) => ({ right: [560 + wave(ms) * 40, 110] }),
  jump: ({ ms }) => ({ jump: Math.max(0, Math.sin(ms / 1500 * Math.PI * 2) * 2 - 1) }),
  duck: ({ ms }) => ({ duck: Math.max(0, Math.sin(ms / 1500 * Math.PI * 2)) }),
  aside: ({ ms }) => ({ side: Math.sin(ms / 900) * 0.9 }),
  up: () => ({ left: 'up', right: 'up' }),
  gone: () => null,
}
