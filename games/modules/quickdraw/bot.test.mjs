// Made-up camera poses for the bench, pictures and room simulation.
import { CENTRES } from '../../body/body.mjs'
import { helloThen, newCamera, PEOPLE } from '../../test-body.mjs'
import { BOTH, CLAP, DUCK, FISH, HAND, HOP, OPPOSITE, STRETCH } from './moves.mjs'
import { GO, TV_DELAY_MS } from './rules.mjs'

export function movePose(x, kind, side, amount, idle = {}) {
  const move = { ...idle }
  const blend = (a, b, t = amount) => a + (b - a) * t
  const arm = (s, end, elbow) => {
    move[s < 0 ? 'left' : 'right'] = [blend(x + s * 72, x + end[0]), blend(327, end[1])]
    move.elbows ??= [[x - 68, 276], [x + 68, 276]]
    move.elbows[s < 0 ? 0 : 1] = [blend(x + s * 68, x + elbow[0]), blend(276, elbow[1])]
  }
  if (kind === DUCK || kind === OPPOSITE) move.duck = amount * 0.68
  if (kind === HOP) move.jump = amount * 0.84
  if (kind === HAND || kind === BOTH) arm(side, [side * 73, 75], [side * 91, 150])
  if (kind === BOTH) arm(-side, [-side * 73, 75], [-side * 91, 150])
  if (kind === CLAP) {
    arm(-1, [-15, 77], [-68, 153])
    arm(1, [15, 77], [68, 153])
  }
  if (kind === FISH || kind === STRETCH) arm(side, [side * 165, 203], [side * 105, 199])
  return move
}

export function person(place, count, { sits = place === 1, reaction = 270 + place * 135, miss = true } = {}) {
  const x = CENTRES[count][place]
  const idle = { sits }
  return ({ show, clock, still }) => {
    if (still || show[1] !== GO || (miss && (place === 0 ? show[0] === 1 : show[0] === 4))) return idle
    const ms = clock * 1000 / 30
    const elapsed = ms - show[10] * 10 - TV_DELAY_MS - reaction
    const amount = Math.max(0, Math.min(1, elapsed / 210, (1050 - elapsed) / 280))
    return movePose(x, show[2][place], show[3][place], amount, idle)
  }
}

export default {
  length: [60, 740],
  pace: { camera: [2, 8], rest: [4, 9] },
  person,
  choose({ view }) {
    if (view.step !== 'camera') return null
    if (view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.body.role === 'camera') return ['camera', { on: 'yes' }]
    return null
  },
  async press(hand, _, fields) {
    const button = hand.page.getByRole('button', { name: fields.on === 'soon' ? 'This phone' : 'Turn the camera on', exact: true })
    if (await button.count() && await button.isEnabled()) await hand.tap(button)
  },
  steer({ frame, state, id, me }) {
    if (state?.camera !== id || !['meet', 'play', 'rest'].includes(state.step)) return null
    if (!me.quickDraw) {
      me.quickDraw = {
        camera: newCamera({ count: state.people }),
        people: Array.from({ length: state.people }, (_, i) => helloThen(person(i, state.people, { reaction: me.reactMs() }))),
        again: me.chance(0.45),
      }
    }
    const { camera, people, again } = me.quickDraw
    const now = { step: state.step, clock: frame?.[1]?.[0] ?? 0, still: frame?.[0] === 2 && frame[1][1] !== 0, show: frame?.[0] === 2 ? frame[4] : [] }
    const poses = people.map(react => state.step === 'rest' && !again ? PEOPLE.stand() : react(now))
    return { more: camera(...poses) }
  },
}
