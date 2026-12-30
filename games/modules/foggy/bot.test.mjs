// Somebody who plays Foggy Photo well, for the bench, its pictures and the simulation: wipes with both hands, and leans to
// the right name once enough is clear. The first one stands and the second sits.
import { CENTRES, JOINTS } from '../../body/body.mjs'
import { jointsOf } from '../../test-body.mjs'

const [WIPES, ASKS, SHOWS, ROW] = Array(4).keys()

// Both hands go around the whole glass, each on its own side. On the stage, for somebody whose middle is at `centre`.
export function wiping(ms, centre, { fast = 1, one = false } = {}) {
  const t = ms / 1000 * fast
  const at = way => {
    const wide = 26 + 94 * (0.5 - 0.5 * Math.cos(t * 5.2 + (way > 0 ? 0 : 0.9)))
    return [centre + way * wide, 206 + 92 * Math.sin(t * 1.55 + (way > 0 ? 0 : 1.2))]
  }
  return one ? { right: at(1) } : { left: at(-1), right: at(1) }
}

// `right`: 0 or 1, the side of the right name. `misses`: they take the other one for every so many-th photo.
export function person(place, count, { sits = place === 1, clear = 0.4, misses = 4 } = {}) {
  let began = 0
  return ({ show, still, clock, right }) => {
    if (still || !(show?.[0] >= WIPES)) return { sits }
    if (show[0] === WIPES) began = show[2]
    const ms = clock * 100 / 3 - began * 10
    if (show[0] === SHOWS) return { sits, ...(show[6] === show[7] ? { left: 'up', right: 'up' } : {}) }
    const cells = show[11].reduce((sum, bits) => sum + bits.toString(2).replaceAll('0', '').length, 0)
    if (show[0] === ASKS && (cells / 570 >= clear || ms > 6_500) && ms > 2_600) {
      // Without anybody who tells them which one is right, as on the bench: a guess that isn't always the same.
      const side = right ?? (show[1] * 7 + 3) % 5 % 2
      const way = ((show[1] + 1) % misses === 0 ? 1 - side : side) * 2 - 1
      return { sits, side: sits ? 0 : way * 0.55, lean: way * 0.95 }
    }
    return { sits, ...wiping(ms + place * 700, CENTRES[count][place]) }
  }
}

function numbersOf(how, place, count) {
  if (!how) return [4, 0, 0, 0, 0, 0, 0, ...Array(JOINTS * 2).fill(-1)]
  const centre = CENTRES[count][place]
  const middle = count === 1 ? 50 : 25 + place * 50
  const joints = jointsOf(how, centre).flatMap(at => (at ? [Math.round(100 - middle - (at[0] - centre) / 8), Math.round(32 + (at[1] - 205) / 6)] : [-1, -1]))
  return [0, Math.round((how.side ?? 0) * 100), 0, Math.round((how.lean ?? 0) * 100), 0, 0, 0, ...joints]
}

const people = { 1: [person(0, 1)], 2: [person(0, 2), person(1, 2)] }

export default {
  length: [10, 1250],
  pace: { camera: [2, 4], rest: [3, 7] },
  person,
  pictures: [
    ['a-fog', ({ show, ms }) => show[0] === WIPES && ms - show[2] * 10 > 500 && ms - show[2] * 10 < 1_000],
    ['b-wipe', ({ show, ms }) => show[0] === WIPES && ms - show[2] * 10 > 1_500],
    ['c-names', ({ show, ms }) => show[0] === ASKS && ms - show[2] * 10 > 500 && show[5] === 0],
    ['d-lean', ({ show }) => show[0] === ASKS && Math.abs(show[5]) >= 50],
    ['e-wiper', ({ show, ms }) => show[0] === SHOWS && ms - show[2] * 10 > 150],
    ['f-name', ({ show, ms }) => show[0] === SHOWS && ms - show[2] * 10 > 1_300],
    ['g-wrong', ({ show, ms }) => show[0] === SHOWS && show[6] !== show[7] && ms - show[2] * 10 > 900],
    ['h-gecko', ({ show, ms }) => show[0] === WIPES && show[1] % 2 === 1 && ms - show[2] * 10 > 1_700],
    ['i-row', ({ show, ms }) => show[0] === ROW && ms - show[2] * 10 > 3_000],
  ],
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
    const { photo } = state.foggy
    const right = photo ? photo.choices.indexOf(photo.name) : 0
    const [a, b = null] = people[count].map(one => (frame?.[0] === 2 ? one({ show: frame[4], still: frame[1][1] !== 0, clock: frame[1][0], right }) : { sits: false }))
    return { more: [2, 220, 133, ...numbersOf(a, 0, count), ...numbersOf(b, 1, count)] }
  },
}
