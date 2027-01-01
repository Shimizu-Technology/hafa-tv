// Aim from the warning, occasionally pick too late, and tire near the wave. These are tuning probes, not people.
import { newCamera, PEOPLE } from '../../test-body.mjs'
import { randomFor } from './course.mjs'
import { LANE, MOVE, PACE } from './tuning.mjs'

const { middle } = LANE
const { open, jump, duck } = MOVE

export const PROFILES = {
  idle: { miss: [1, 1, 1], delay: 480, jitter: 0, greed: 0 },
  clumsy: { miss: [0.14, 0.18, 0.23], delay: 630, jitter: 450, greed: 0.25 },
  ordinary: { miss: [0.024, 0.045, 0.15], delay: 470, jitter: 165, greed: 0.24 },
  good: { miss: [0.006, 0.02, 0.045], delay: 340, jitter: 125, greed: 0.52 },
  flat: { miss: [0.06, 0.06, 0.06], delay: 430, jitter: 160, greed: 0.23, flat: true },
  exact: { miss: [0, 0, 0], delay: 320, jitter: 0, greed: 0 },
}

export function pilot(profile, seed, strategy = 'natural') {
  const random = randomFor(seed)
  let latest = null, target = middle
  let plan = { row: null }
  return (rows, clock, route = 0) => {
    const row = rows.find(row => row.at > clock - 120)
    if (!row) return { side: (target - middle) * 0.65 }
    const signature = row.id + ':' + row.lanes.join('')
    if (signature !== latest) {
      latest = signature
      const speed = PACE[row.tier]
      const stage = clock < 14_000 ? 0 : clock < 34_000 ? 1 : 2
      const errors = profile.miss[stage]
      const skip = random() < errors
      const tired = stage === 2 && !profile.flat ? Math.min(1, (clock - 34_000) / 20_000) : 0
      const time = (random() * 2 - 1) * profile.jitter + tired * profile.delay * 0.2
      const possible = [target, middle, 0, 2].filter(lane => Math.abs(lane - target) <= 1 && row.lanes[lane] === open)
      const after = rows.find(one => one.at > row.at)
      const reward = row.reward >= 0 && Math.abs(row.reward - target) <= 1
      const tempted = row.reward >= 0 && random() < profile.greed
      const chooseReward = reward && (strategy === 'plan' ? (row.spark || row.lanes[row.reward] === open) : strategy === 'natural' && tempted)
      const future = row.high > 0 && strategy === 'plan' ? row.high - 1 : after?.spark ? after.reward : row.spark ? row.reward : -1
      const toward = strategy === 'plan' && future >= 0 ? [...possible].sort((a, b) => Math.abs(a - future) - Math.abs(b - future))[0] : undefined
      const conservative = strategy === 'safe' && row.high > 0 ? possible.find(lane => lane !== row.high - 1) : undefined
      const candidate = skip ? target : chooseReward ? row.reward : toward ?? conservative ?? possible[0] ?? target
      const lane = row.high < 0 && route > 0 ? route - 1 : row.high < 0 && route < 0 && candidate === -route - 1 ? possible.find(one => one !== candidate) ?? middle : candidate
      const move = skip ? open : row.lanes[lane]
      const lead = row.roller && row.lanes.includes(MOVE.block) ? 1600 : speed.lead
      plan = { row, lane, move, time, readAt: row.at - lead + profile.delay + Math.max(0, time) }
    }
    if (clock >= plan.readAt) target = plan.lane
    const inTime = clock - row.at - plan.time
    return {
      side: (target - middle) * 0.65,
      jump: Number(plan.move === jump && inTime >= -290 && inTime <= 20),
      duck: Number(plan.move === duck && inTime >= -350 && inTime <= 120),
    }
  }
}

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
