// How people play Bubble Pop, for games/try and games/test-body.mjs: `person` stands in front of a camera, and in games/try
// the bot's phone is that camera, with `person` before it. No tests in here.

import { CENTRES } from '../../body/body.mjs'
import { helloThen, newCamera } from '../../test-body.mjs'

const [GOLDEN, JELLY] = [2, 3]
const LATE_MS = 350 // Nobody sees and moves at once.
const HAND_SPEED = 34 // Pixels of the stage in 1/30 s.

const goTo = (from, to) => {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1])
  return far <= HAND_SPEED ? to : [0, 1].map(k => from[k] + (to[k] - from[k]) / far * HAND_SPEED)
}

// `sits`: on a chair, without legs in the picture. `careful` 0 to 1: how well they keep away from a jellyfish. `arm`: how
// long. `at`: where their middle is, after so many ms. `holds`: the side, 0 or 1, of an arm they hold straight out after 6 s.
function person(place, count, { sits = false, careful = 0.8, arm = 150, at = () => CENTRES[count][place], holds = null } = {}) {
  let hands = null
  const seen = new Map() // When each bubble came near enough.
  return ({ show, clock, still, ms }) => {
    const middle = at(ms)
    const side = (middle - CENTRES[count][place]) / 125
    const down = 205 + Math.min(122, arm - 5)
    const hanging = [[middle - 72, down], [middle + 72, down]]
    if (show.length === 0 || clock < 0 || still) return { sits, side, left: hanging[0], right: hanging[1] }
    hands ??= hanging
    const bubbles = []
    for (let i = 0; i < show[2].length; i += 5) {
      const [n, kind, x, y, r] = show[2].slice(i, i + 5)
      if (Math.hypot(Math.abs(x - middle) - 46, y - 205) > arm + 30 + r || y > 380 || y < 90) continue
      if (!seen.has(n)) seen.set(n, ms)
      if (ms - seen.get(n) > LATE_MS) bubbles.push({ n, kind, x, y, r })
    }
    hands = hands.map((hand, side) => {
      if (side === holds && ms > 6_000) return [middle + (side ? 1 : -1) * (45 + arm), 215]
      // The one that's about to get away first, but a golden one before all.
      const [next] = bubbles.filter(({ n, kind, x }) => (x > middle) === (side === 1) && (kind !== JELLY || n % 10 >= careful * 10))
        .sort((a, b) => (b.kind === GOLDEN) - (a.kind === GOLDEN) || a.y - b.y)
      // An arm is only so long.
      const shoulder = [middle + (side ? 46 : -46), 205]
      const to = next ? [next.x, next.y] : hanging[side]
      const far = Math.hypot(to[0] - shoulder[0], to[1] - shoulder[1])
      return goTo(hand, far <= arm ? to : [0, 1].map(k => shoulder[k] + (to[k] - shoulder[k]) / far * arm))
    })
    return { left: hands[0], right: hands[1], sits, side }
  }
}

export default {
  length: [60, 700],
  pace: { camera: [2, 9], rest: [5, 12] },
  person,
  choose({ view, me }) {
    if (view.step !== 'camera') return null
    if (view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.body.role !== 'camera') return null
    me.camera = null
    return ['camera', { on: 'yes' }]
  },
  press() {}, // A browser of games/try has no camera. The game ends by itself then.
  steer({ frame, state, id, me }) {
    if (state?.camera !== id || !['meet', 'play', 'rest'].includes(state.step)) return null
    if (!me.camera) {
      const all = Array.from({ length: state.people }, (_, place) => helloThen(person(place, state.people, { sits: me.chance(0.3) })))
      Object.assign(me, { camera: newCamera({ count: state.people }), all, ticks: 0 })
    }
    if (me.stageRound !== `${state.step}${state.round}`) Object.assign(me, { stageRound: `${state.step}${state.round}`, more: me.chance(0.5) })
    me.ticks += 1
    if (state.step === 'rest' && !me.more) return { x: 0, y: 0, more: me.camera({}, state.people === 2 ? {} : null) } // Enough for today.
    const now = { step: state.step, ms: me.ticks * 1000 / 15, clock: frame?.[1]?.[0] ?? 0, still: frame?.[0] === 2 && frame[1][1] !== 0, show: frame?.[0] === 2 ? frame[4] : [] }
    return { x: 0, y: 0, more: me.camera(me.all[0](now), me.all[1]?.(now) ?? null) }
  },
}
