// These are tuning probes, not people.
import { newCamera, PEOPLE } from '../../test-body.mjs'
import { PROFILES, pilot } from './pilot.mjs'

export { PROFILES, pilot }

function steer({ state, frame, id, me }) {
  if (state?.camera !== id) return null
  if (!me.lantern) me.lantern = {
    camera: newCamera({ count: state.people, age: 150 }),
    pilots: Array.from({ length: state.people }, (_, i) => pilot(PROFILES[me.typeName] ?? PROFILES.ordinary, i + 23)),
  }
  const numbers = frame?.[0] === 2 ? frame[4] : null
  const clock = (frame?.[1]?.[0] ?? 0) * 1000 / 30
  const poses = me.lantern.pilots.map((play, i) => {
    if (state.step === 'rest') return PEOPLE.up()
    const rows = numbers?.[2]?.[i]?.[9] ?? []
    const tier = state.options.pace
    return play(rows.map(([id, at, a, b, c, reward, spark]) => ({ id, at, lanes: [a, b, c], reward, spark, tier })), clock - 150, numbers?.[2]?.[i]?.[11])
  })
  return { more: me.lantern.camera(...poses) }
}

export default {
  steer,
  choose({ view }) {
    if (view.step === 'camera' && view.cameraId === null) return ['camera', { on: 'yes' }]
    return null
  },
  press() {},
  person: () => PEOPLE.stand,
}
