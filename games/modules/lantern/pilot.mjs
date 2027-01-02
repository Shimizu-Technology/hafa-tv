// Made-up runners, for the tuning probes and the tests (bot.test.mjs), and for a demo on the TV (games/demo.mjs). They aim from
// the warning, occasionally pick too late, and tire near the wave.
import { randomFor } from './course.mjs'
import { LANE, MOVE, PACE } from './tuning.mjs'

const { middle } = LANE
const { open, jump, duck } = MOVE

const FLARE_MS = [36_300, 36_900] // In a demo: both arms up, once.

export const PROFILES = {
  idle: { miss: [1, 1, 1], delay: 480, jitter: 0, greed: 0 },
  clumsy: { miss: [0.14, 0.18, 0.23], delay: 630, jitter: 450, greed: 0.25 },
  ordinary: { miss: [0.024, 0.045, 0.15], delay: 470, jitter: 165, greed: 0.24 },
  good: { miss: [0.006, 0.02, 0.045], delay: 340, jitter: 125, greed: 0.52 },
  flat: { miss: [0.06, 0.06, 0.06], delay: 430, jitter: 160, greed: 0.23, flat: true },
  exact: { miss: [0, 0, 0], delay: 320, jitter: 0, greed: 0 },
}

// `finds`: where no lane is open they step to one with a jump or a duck. The levels have such gates, the course for measuring hasn't.
export function pilot(profile, seed, strategy = 'natural', finds = false) {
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
      const near = [target, middle, 0, 2].filter(lane => Math.abs(lane - target) <= 1)
      const free = near.filter(lane => row.lanes[lane] === open)
      const possible = finds && free.length === 0 ? near.filter(lane => row.lanes[lane] !== MOVE.block) : free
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

// Who plays in a demo on the TV (games/demo.mjs): with these settings, and one of these for each place. It's given what the TV
// gets, the clock of the run, and how long ago what they see was, and says how they stand.
export const demo = {
  settings: ({ people, pace, level }) => ({ people: people === 2 ? 'two' : 'one', pace, level: level ? `level-${level}` : 'fixed' }),
  player({ place, pace: asked, level, seconds }) {
    const pace = asked === 'fast' && level ? 'standard' : asked // As the run has it.
    const play = pilot(PROFILES.good, 23 + place, 'plan', true)
    return (frame, clock, late) => {
      const runner = frame[4][2][place]
      const rows = (runner?.[9] ?? []).map(([id, at, a, b, c, reward, spark]) => ({ id, at, lanes: [a, b, c], reward, spark, tier: pace }))
      if (clock >= seconds * 1000) { // Their time is up, so they run into whatever comes.
        const next = rows.find(row => row.at > clock - late - 120)
        return { side: (Math.max(LANE.left, next?.lanes.findIndex(lane => lane !== open) ?? middle) - middle) * 0.65 }
      }
      const how = play(rows, clock - late, runner?.[11])
      return clock > FLARE_MS[0] && clock < FLARE_MS[1] ? { ...how, left: 1, right: 1 } : how
    }
  },
}
