import { CENTRES } from '../../body/body.mjs'
import { helloThen, newCamera, PEOPLE } from '../../test-body.mjs'

export function person(place, count, { sits = false, oneArm = false, dull = null, waveRate = 30 } = {}) {
  const x = CENTRES[count][place]
  const away = place === 1 ? 1 : -1
  return ({ clock, show }) => {
    const ms = Math.max(0, clock * 1000 / 30)
    const t = (ms % 10_000) / 1000
    const hand = (dx, y) => [x + dx, y]
    const lift = Math.sin(t * 4 + place) > 0.1
    const sway = Math.sin(t * 4)
    let left, right, elbows, lean = 0
    const mode = dull ?? ['clap', 'lift', 'sway', 'paint', 'echo', 'lift', 'pose', 'perch'][show[1]]
    if (mode === 'clap' && lift) {
      left = hand(-18, 85)
      right = hand(20, 84)
    } else if (mode === 'lift' && lift) {
      left = hand(-76, 95)
    } else if (mode === 'up') {
      left = hand(-76, 93)
      right = hand(76, 93)
    } else if (mode === 'sway') {
      lean = sway * 0.7
      left = hand(-92 + 37 * sway, 200)
    } else if (mode === 'paint' || mode === 'echo' || mode === 'wave') {
      const fast = mode === 'wave' ? waveRate : 4
      const wave = Math.sin(ms / 1000 * fast)
      left = hand(-95 + 47 * wave, 206 + 67 * Math.cos(ms / 1000 * fast))
      right = hand(91 - 36 * wave, 202 - 71 * Math.cos(ms / 1000 * fast))
    } else if (mode === 'pose' && t > 0.8) {
      left = hand(-82, 122)
      right = hand(87, 178)
    } else if (mode === 'perch' && t > 0.8) {
      const h = hand(away * 110, 231)
      if (away === -1 || oneArm) left = hand(-110, 231)
      else right = h
      elbows = [left && hand(-77, 232), right && hand(77, 232)]
    }
    return { sits, lean, elbows, left, right: oneArm ? null : right }
  }
}

export default {
  length: [55, 1000],
  pace: { camera: [2, 8], rest: [5, 12] },
  person,
  choose({ view, me }) {
    if (view.step !== 'camera') return null
    if (view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.body.role !== 'camera') return null
    me.silly = null
    return ['camera', { on: 'yes' }]
  },
  press() {},
  steer({ frame, state, id, me }) {
    if (state?.camera !== id || !['meet', 'play', 'rest'].includes(state.step)) return null
    me.silly ??= {
      camera: newCamera({ count: state.people }),
      players: Array.from({ length: state.people }, (_, i) => helloThen(person(i, state.people, { sits: me.chance(0.3) }))),
    }
    const now = { step: state.step, clock: frame?.[1]?.[0] ?? 0, show: frame?.[0] === 2 ? frame[4] : [] }
    const poses = me.silly.players.map(play => state.step === 'rest' ? PEOPLE.stand() : play(now))
    return { x: 0, y: 0, more: me.silly.camera(...poses) }
  },
}
