// How people play Crab Freeze, for games/try and games/test-body.mjs: `person` in front of a camera, `steer` with a thumb.
// No tests in here.

import { CENTRES } from '../../body/body.mjs'
import { DEEP, NAP, STOMP, TWIST, WAVE } from './rules.mjs'

const swing = (ms, speed) => Math.sin(ms / speed)
const dances = [
  (x, ms) => ({ left: [x - 80, 220 + swing(ms, 190) * 90], right: [x + 80, 220 - swing(ms, 190) * 90], side: swing(ms, 380) * 0.2 }),
  (x, ms) => ({ left: [x - 70, 130 + swing(ms, 160) * 50], right: [x + 70, 130 + swing(ms, 160) * 50], duck: 0.15 + swing(ms, 160) * 0.15 }),
]
const moves = {
  [WAVE]: (x, ms) => ({ right: [x + 90 + swing(ms, 130) * 55, 95], left: [x - 70, 250 + swing(ms, 200) * 20] }),
  [STOMP]: (x, ms) => ({ duck: Math.max(0, swing(ms, 120)) * 0.7, left: [x - 80, 260], right: [x + 80, 260] }),
  [TWIST]: (x, ms) => ({ lean: swing(ms, 170) * 0.6, left: [x - 60 + swing(ms, 170) * 60, 240], right: [x + 60 + swing(ms, 170) * 60, 240] }),
}
export const isAsleep = kind => kind === NAP || kind === DEEP

// late: how long it takes them to see that something changed. pose: how they stand while it looks.
export function dancer(x, { late = 450, pose = { left: [x - 90, 100], right: [x + 100, 250] }, dance = dances[x < 480 ? 1 : 0] } = {}) {
  const seen = []
  return ({ show, ms, clock, still }) => {
    if (show.length === 0 || clock < 0 || still) return {}
    if (seen.length > 0 && ms < seen.at(-1).ms) seen.length = 0 // A new round.
    seen.push({ ms, kind: show[0], invite: show[3] })
    while (seen.length > 1 && seen[1].ms <= ms - late) seen.shift()
    const [{ kind, invite }] = seen
    if (!isAsleep(kind)) return pose
    return (moves[invite] ?? dance)(x, ms)
  }
}

export default {
  length: [60, 700],
  pace: { camera: [2, 9], rest: [5, 12] },
  person: (place, count) => dancer(CENTRES[count][place]),
  choose({ view, me }) {
    if (view.step === 'camera') return view.cameraId === null ? ['thumb', {}] : null
    if (view.step !== 'rest' || view.last || view.waitMs > 0) return null
    return me.chance(0.5) ? [view.body.role === 'thumb' ? 'again' : 'thumb', {}] : null
  },
  async press(hand, action) {
    const button = hand.page.locator('.game-crab button', { hasText: action === 'again' ? 'Play again' : /my thumb|My turn/ })
    await hand.tap(button).catch(async error => { if (await button.count() > 0) throw error })
  },
  steer({ frame, state, id }) {
    if (state?.step !== 'play' || state.thumb !== id || frame?.[0] !== 2) return null
    return isAsleep(frame[4][0]) ? { x: Math.sin(frame[1][0] * 33 / 150) * 0.7, y: 0, down: false } : null
  },
}
