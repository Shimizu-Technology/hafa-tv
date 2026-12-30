// A standing player and a seated player for the camera bench and the simulation.
import { CENTRES, JOINTS } from '../../body/body.mjs'

function person(place, count) {
  const x = CENTRES[count][place]
  const sits = place === 1
  return ({ show, still, ms }) => {
    if (still || show[0] < 0 || !show[5]?.[place]) return { sits }
    const [id, , , left, right, tilt] = show[5][place]
    // Leave a few mistakes for the live demo. The bench doesn't have a feet-apart input.
    if ((show[0] === 1 && place === 0) || (show[0] === 3 && place === 1)) return { sits }
    if (id === 6) return { sits, left: [x - 131, 140], right: [x + 131, 140], elbows: [[x - 125, 218], [x + 125, 218]] }
    const lean = Math.tan(tilt * Math.PI / 180) * 2.5
    function hand(side, angle) {
      const a = angle * Math.PI / 180
      const sway = Math.sin(ms / 145) * 2
      return [x + side * (46 + Math.cos(a) * 103) + lean * 50, 205 + Math.sin(a) * 103 + sway]
    }
    return { sits, lean, left: hand(-1, left), right: hand(1, right) }
  }
}

function cameraBody(how, place, count) {
  if (!how) return [4, 0, 0, 0, 0, 0, 0, ...Array(JOINTS * 2).fill(-1)]
  const x = CENTRES[count][place]
  const over = (how.lean ?? 0) * 50
  const shoulders = [[x - 46 + over, 205], [x + 46 + over, 205]]
  const hands = [how.left ?? [x - 71, 327], how.right ?? [x + 71, 327]]
  const elbows = how.elbows ?? shoulders.map((from, i) => from.map((value, axis) => (value + hands[i][axis]) / 2))
  const legs = how.sits ? Array(4).fill(null) : [[x - 31, 420], [x + 31, 420], [x - 32, 510], [x + 32, 510]]
  const joints = [[x + over, 143], ...shoulders, ...elbows, ...hands, [x - 26, 330], [x + 26, 330], ...legs]
  const middle = count === 1 ? 50 : 25 + place * 50
  return [0, 0, 0, 0, 0, 0, 0, ...joints.flatMap(at => at ?
    [Math.round(100 - middle - (at[0] - x) / 8), Math.round(32 + (at[1] - 205) / 6)] : [-1, -1])]
}

const poses = {
  1: [person(0, 1)],
  2: [person(0, 2), person(1, 2)],
}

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
    const [a, b] = frame?.[0] === 2
      ? poses[count].map(pose => pose({ show: frame[4], still: frame[1][1] !== 0, ms: frame[1][0] * 1000 / 30 }))
      : [{}, count === 2 ? { sits: true } : null]
    return { more: [2, 220, 133, ...cameraBody(a, 0, count), ...cameraBody(b, 1, count)] }
  },
}
