// How people play Star Reach, for games/try and games/test-body.mjs: `person` in front of a camera, `steer` with a thumb.
// No tests in here.

import { CENTRES } from '../../body/body.mjs'

const hang = null
const reachFor = (x, y, middle) => (x < middle ? { left: [x, y], right: hang } : { left: hang, right: [x, y] })

export default {
  length: [35, 300],
  pace: { camera: [2, 9], rest: [5, 12] },
  person(place, count) {
    const middle = CENTRES[count][place]
    let star = null
    let seenAt = 0
    return ({ show, clock, still, ms }) => {
      if (show.length === 0 || clock < 0 || still) return {}
      const [x, y] = show
      if (star !== `${x},${y}`) [star, seenAt] = [`${x},${y}`, ms]
      return ms - seenAt > 600 && Math.abs(x - middle) < 230 ? reachFor(x, y, middle) : {} // Nobody is quicker.
    }
  },
  choose({ view, me }) {
    if (view.step === 'camera') return view.cameraId === null ? ['thumb', {}] : null
    if (view.step !== 'rest' || view.last || view.waitMs > 0) return null
    return me.chance(0.5) ? [view.body.role === 'thumb' ? 'again' : 'thumb', {}] : null
  },
  async press(hand, action) {
    const button = hand.page.locator('.game-reach button', { hasText: action === 'again' ? 'Play again' : /my thumb|My turn/ })
    await hand.tap(button).catch(async error => { if (await button.count() > 0) throw error })
  },
  steer({ frame, state, id }) {
    if (state?.step !== 'play' || state.thumb !== id || frame?.[0] !== 2) return null
    return { x: (frame[4][0] - 480) / 160 * 0.7, y: 0, down: false }
  },
}
