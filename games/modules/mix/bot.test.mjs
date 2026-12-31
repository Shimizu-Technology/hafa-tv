import { BOSS, DEMO, PLAY } from './rules.mjs'
import { camera, player, PROFILES } from './players.test.mjs'

export default {
  length: [10, 1100],
  pace: { camera: [2, 4], rest: [3, 6] },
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
  steer({ state, frame, id, me }) {
    if (state?.camera !== id) return null
    const count = state.people
    me.mixPeople ??= Array.from({ length: count }, (_, i) => player(124 + i, i === 0 ? PROFILES.adult : PROFILES.armrest, i, count))
    me.mixCamera ??= camera(count)
    me.mixAt = (me.mixAt ?? 0) + 67
    const ms = Math.round((frame?.[1]?.[0] ?? 0) * 1000 / 30)
    const show = frame?.[0] === 2 ? frame[4] : null
    const bodies = me.mixPeople.map((one, i) => one(show && [DEMO, PLAY, BOSS].includes(show[1]) ? {
      kind: show[0], since: ms - show[3] + (show[1] === BOSS ? 600 : 0), way: count === 1 ? show[7] : i === 0 ? -1 : 1,
      mode: (show[2] + i * 3) % 7 === 5 ? 'still' : 'honest',
    } : {}))
    return { more: me.mixCamera(bodies, me.mixAt, 250) }
  },
}
