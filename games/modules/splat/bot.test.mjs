// Somebody who plays Splat! well, for the bench, its pictures and the simulation. The first one stands and the second sits.
import { CENTRES, JOINTS } from '../../body/body.mjs'
import { KINDS, NAMES, pose } from './patterns.mjs'

// How they stand on the bench for a pose of patterns.mjs. `legs`: null for whoever sits.
export function standsLike(how, centre, sits = false) {
  const points = pose(how).map(at => [at[0] + centre, at[1]])
  return {
    sits, side: (how.x ?? 0) / 125, duck: (how.down ?? 0) / 80, lean: (how.over ?? 0) / 50,
    left: points[5], right: points[6], elbows: [points[3], points[4]],
  }
}

// clumsy: they don't get out of the way of every so many-th one, so that there's something to see.
export function person(place, count, { sits = place === 1, clumsy = 4, stars = true } = {}) {
  return ({ show, still, clock }) => {
    const lane = show?.[4 + place]
    if (still || !(show[0] >= 0) || !(lane?.length > 4)) return { sits }
    const [kind, way] = [KINDS[NAMES[lane[4]]], lane[5]]
    if (clock * 10 / 3 < show[2] + 70 || (show[0] + 2 + place) % clumsy === 0) return { sits }
    return standsLike(stars && lane[11].length > 0 ? kind.starHow(way) : kind.how(way), CENTRES[count][place], sits)
  }
}

function numbersOf(how, place, count) {
  if (!how) return [4, 0, 0, 0, 0, 0, 0, ...Array(JOINTS * 2).fill(-1)]
  const centre = CENTRES[count][place]
  const middle = count === 1 ? 50 : 25 + place * 50
  const { side = 0, duck = 0, lean = 0, sits, left, right } = how
  const [x, y, over] = [centre + side * 125, 205 + duck * 80, lean * 50]
  const hands = [left ?? [x - 72, y + 122], right ?? [x + 72, y + 122]]
  const elbows = how.elbows ?? [[x - 70, y + 61], [x + 70, y + 61]]
  const legs = sits ? [null, null, null, null] : [[x - 30, 420], [x + 30, 420], [x - 32, 510], [x + 32, 510]]
  const joints = [[x + over * 1.4, y - 62], [x - 46 + over, y], [x + 46 + over, y], ...elbows, ...hands, [x - 26, y + 125], [x + 26, y + 125], ...legs]
  return [0, 0, 0, 0, 0, 0, 0, ...joints.flatMap(at => (at ? [Math.round(100 - middle - (at[0] - centre) / 8), Math.round(32 + (at[1] - 205) / 6)] : [-1, -1]))]
}

const people = { 1: [person(0, 1)], 2: [person(0, 2), person(1, 2)] }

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
  async press(hand, action, fields) {
    const name = action === 'again' ? 'Play again' : fields.on === 'soon' ? 'This phone' : 'Turn the camera on'
    const button = hand.page.getByRole('button', { name, exact: true })
    if (await button.count() > 0 && await button.isEnabled()) await hand.tap(button)
  },
  steer({ state, frame, id }) {
    if (state?.camera !== id) return null
    const count = state.people
    const [a, b = null] = people[count].map(one => (frame?.[0] === 2 ? one({ show: frame[4], still: frame[1][1] !== 0, clock: frame[1][0] }) : { sits: false }))
    return { more: [2, 220, 133, ...numbersOf(a, 0, count), ...numbersOf(b, 1, count)] }
  },
}
