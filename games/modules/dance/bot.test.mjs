// How people play Dance Along, for games/try, games/test-body.mjs and the tests: good ones, small ones and lazy ones.
// No tests in here.

import { CENTRES } from '../../body/body.mjs'
import { newCamera } from '../../test-body.mjs'
import { FIRST_POSE, INTRO, SONGS, poseAt } from './moves.mjs'
import { isFlipped, planOf } from './rules.mjs'

const TORSO = 125
const HANGING = [-58, 98, 58, 98, 0, 0]

// late: how far behind the dancer they are, in ms. size: how large they move, 1 being as the dancer. off: how far their hands
// are from where they should be, in hundredths of a torso. drifts: ms their rhythm wanders. slow: beats until they've seen that
// there's a new move. misses: every so many moves they go on with the one before. arms: [1, 0] leaves the right one hanging. sits: on a chair, with legs that aren't seen.
export function dancer(place, count, { late = 120, size = 1, off = 0, drifts = 0, slow = 0, misses = 0, pace = 1, only = null, arms = [1, 1], sits = false } = {}) {
  const x = CENTRES[count][place]
  return ({ show, ms, clock, still }) => {
    if (show.length === 0 || clock < 0 || still) return { sits }
    const [song] = show
    const plan = planOf(song)
    const at = clock * 1000 / 30 - late + Math.sin(ms / 2300) * drifts
    const beat = Math.max(0, at * SONGS[song].bpm / 60_000)
    let n = beat < INTRO ? 0 : plan.findLastIndex(slot => beat >= slot.from + slow)
    n = Math.max(0, n)
    if (misses > 0 && n > 0 && n % misses === misses - 1) n -= 1
    const slot = plan[n]
    const pose = only === null ? poseAt(slot.id, (beat - slot.from) * pace, isFlipped(slot, place, count), count === 2) : poseAt(only, beat * pace)
    return standAs(pose.map((to, i) => (i < 6 ? HANGING[i] + (to - HANGING[i]) * size * (i < 4 ? arms[i >> 1] : 1) : to)), x, { sits, off: slot.id >= FIRST_POSE ? off / 2 : off })
  }
}

// The six numbers of a pose as the bench wants them.
export function standAs([lx, ly, rx, ry, sway, bob], x, { sits = false, off = 0 } = {}) {
  const [middle, shoulders] = [x + sway * TORSO / 100, 205 + Math.max(0, bob) * TORSO / 100]
  const at = (a, b) => [middle + a * TORSO / 100, shoulders + b * TORSO / 100]
  return { side: sway / 100, duck: Math.max(0, shoulders - 205) / 80, left: at(lx - off * 0.7, ly + off * 0.7), right: at(rx - off * 0.6, ry + off * 0.8), sits }
}

const cameras = {}

export default {
  length: [10, 900],
  pace: { camera: [2, 4], rest: [3, 7] },
  person: (place, count) => dancer(place, count, place === 0 ? {} : { late: 260, size: 0.8, off: 15, sits: true }),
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
    const isRound = frame?.[0] === 2
    const now = { show: isRound ? frame[4] : [], clock: isRound ? frame[1][0] : -1, ms: isRound ? frame[1][0] * 1000 / 30 : 0, still: false }
    const camera = cameras[count] ??= newCamera({ count, age: 200 })
    const more = camera(...Array.from({ length: count }, (_, place) => dancer(place, count)(now)))
    return { more }
  },
}
