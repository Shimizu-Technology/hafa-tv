// Synthetic keepers for the body bench and room simulation. They only see the targets after the run-up begins.
import { CENTRES } from '../../body/body.mjs'
import { helloThen, newCamera, PEOPLE } from '../../test-body.mjs'
import { BALLOON } from './rules.mjs'

export function person(place, count, { arm = 145, reaction = 390, sits = false, catches = true, rest = false, overshoot = 0 } = {}) {
  const centre = CENTRES[count][place]
  let shot = 0
  let first = 0
  let hands = []
  let last = -1
  let side = 0
  return ({ show, clock, still }) => {
    const ms = clock * 1000 / 30
    const down = [[centre - 72, 205 + Math.min(122, arm - 18)], [centre + 72, 205 + Math.min(122, arm - 18)]]
    const dt = Math.max(0, Math.min(180, ms - last))
    if (ms < last || clock <= 0) { shot = 0; hands = down; side = 0 }
    last = ms
    hands = hands.length ? hands : down
    const [turn = [], balls = []] = show[1]?.[place] ?? []
    const [n, who, kind, , , , impact] = turn
    if (n && n !== shot) { shot = n; first = ms }
    const goes = who === place && ms - first >= reaction && ms < impact + 520
    const hold = goes && kind === BALLOON && catches
    const foot = !sits && goes && balls.find(([, y]) => y > 410)
    const step = foot ? (foot[0] - centre - (foot[0] > centre ? 32 : -32)) / 125 : 0
    side += Math.min(1, dt / 225) * (step - side)
    let lean = 0
    if (hold) lean = (balls[0][0] < centre ? -1 : 1) * 0.47
    hands = hands.map((hand, i) => {
      const way = i ? 1 : -1
      const mark = goes && !foot ? balls.find(([x]) => hold || (x >= centre ? 1 : -1) === way) : null
      const stumble = mark && !hold ? overshoot * Math.max(0, 1 - Math.abs(ms - impact - 45) / 240) : 0
      const wanted = mark ? [mark[0] + way * (hold ? 22 : stumble * 0.7), mark[1] + stumble] : down[i]
      const start = [centre + way * 46 + lean * 50, 205]
      const reached = goTo(start, wanted, arm)
      return goTo(hand, reached, dt * 0.33)
    })
    if (still) return { sits }
    // A small side-to-side sway between turns makes the demonstrated keeper visibly ready.
    if (rest && !goes) lean = Math.sin(ms / 330) * 0.10
    return { sits, lean, side, left: hands[0], right: hands[1] }
  }
}

function goTo(from, to, most) {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1])
  return far <= most ? to : from.map((value, i) => value + (to[i] - value) * most / far)
}

export default {
  length: [60, 700],
  pace: { camera: [2, 8], rest: [5, 12] },
  person,
  choose({ view, me }) {
    if (view.step !== 'camera') return null
    if (view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.body.role !== 'camera') return null
    me.camera = null
    return ['camera', { on: 'yes' }]
  },
  press() {},
  steer({ frame, state, id, me }) {
    if (state?.camera !== id || !['meet', 'play', 'rest'].includes(state.step)) return null
    if (!me.camera) {
      const all = Array.from({ length: state.people }, (_, i) => {
        const sits = me.chance(0.3)
        const reacts = person(i, state.people, { sits, reaction: me.reactMs() + 250, arm: sits ? 130 : 146 })
        return helloThen(now => reacts(now))
      })
      Object.assign(me, { camera: newCamera({ count: state.people }), all, again: false })
    }
    const key = `${state.step}${state.round}`
    if (me.lastStep !== key) Object.assign(me, { lastStep: key, again: me.chance(0.45) })
    const now = { step: state.step, clock: frame?.[1]?.[0] ?? 0, still: frame?.[0] === 2 && frame[1][1] !== 0, show: frame?.[0] === 2 ? frame[4] : [] }
    const poses = me.all.map(react => state.step === 'rest' && !me.again ? PEOPLE.stand() : react(now))
    return { x: 0, y: 0, more: me.camera(...poses) }
  },
}
