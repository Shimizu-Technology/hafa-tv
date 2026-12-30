// Made-up bowlers for the camera bench. The left and right hands are mirrored stage coordinates.
import { newCamera } from '../../test-body.mjs'
import { AIM, NEXT } from './rules.mjs'

export function bowl({ show, clock, still }, { sits = false, slow = false, speed = 1, wait = 700 } = {}) {
  if (!show.length || clock < 0 || still) return { sits }
  const [phase, who, frame, [tick, , , rolls]] = show
  const ms = tick * 1000 / 30
  if (phase === NEXT) return ms > 850 ? { sits, left: 'up' } : { sits }
  if (phase !== AIM) return { sits }
  const hand = (who + rolls) % 2 ? 'left' : 'right'
  const side = hand === 'left' ? -1 : 1
  const aim = [0.28, -0.32, 0.7, -0.75, 0.4, -0.3][(rolls + frame + who) % 6]
  const move = Math.max(0, (ms - wait) % 2300)
  const t = Math.max(0, Math.min(1, (move - 300) / (slow ? 500 : 410 / speed)))
  const lift = (slow ? 58 : 122) * t
  const returnHand = Math.max(0, Math.min(1, (move - 1320) / 230))
  return { sits, lean: aim * 0.34, [hand]: [480 + side * 71, 324 - lift * (1 - returnHand)] }
}

export default {
  length: [50, 710],
  pace: { camera: [2, 9] },
  person: () => bowl,
  choose({ view, me }) {
    if (view.step !== 'camera') return null
    if (view.cameraId === null) return ['camera', { on: 'soon' }]
    if (view.body.role !== 'camera') return null
    me.camera = null
    return ['camera', { on: 'yes' }]
  },
  press() {}, // The simulator supplies joints. A browser without a camera has none to send.
  steer({ frame, state, id, me }) {
    if (state?.camera !== id || !['meet', 'play', 'rest'].includes(state.step)) return null
    if (!me.camera) Object.assign(me, { camera: newCamera({ age: me.chance(0.3) ? 250 : 110 }), sits: me.chance(0.4) })
    const now = { clock: frame?.[1]?.[0] ?? 0, still: frame?.[0] === 2 && frame[1][1] !== 0, show: frame?.[0] === 2 ? frame[4] : [] }
    const how = state.step === 'play' ? bowl(now, { sits: me.sits, slow: me.sits }) : state.step === 'rest' && !state.results.at(-1)?.done
      ? { sits: me.sits, left: 'up', right: 'up' } : { sits: me.sits }
    return { x: 0, y: 0, more: me.camera(how) }
  },
}
