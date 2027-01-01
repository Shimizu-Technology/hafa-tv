// Deterministic render and rules bench. It feeds the same numbers as an active live round.
import { createIntent } from '../../camera/intent.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { randomFor } from './course.mjs'
import { begin, cueMotion, isDone, play, result } from './run.mjs'
import { PACE } from './tuning.mjs'
import { pilot, PROFILES } from './bot.test.mjs'

export function race({ people = 1, seed = 1, profile = 'ordinary', fixed = true, tier = 'standard', every = 2, strategy = 'natural', sample = () => {}, gap = () => false, posture = action => action } = {}) {
  const round = begin({ people, options: { seed, pace: tier, course: fixed ? 'fixed' : 'evening' } })
  const rng = randomFor(seed + 100)
  const bots = Array.from({ length: people }, (_, i) => pilot(PROFILES[i === 0 ? profile : 'good'], seed * 137 + i, strategy))
  const last = Array(people).fill(null)
  const rising = Array(people).fill(false)
  const inputs = Array.from({ length: people }, createIntent)
  for (let tick = 0; tick <= 1_800 && !isDone(round); tick++) {
    const at = tick * STEP_MS
    const places = round.runners.map((runner, i) => {
      if (gap(at, i)) return { here: false }
      if (tick % every !== 0) return last[i] && { ...last[i], jumped: false }
      const age = Math.round(115 + rng() * 40) + (every >= 5 ? 12 : 0)
      const seenAt = at - age
      const visible = runner.rows.filter(row => row.at - seenAt <= PACE[row.tier].lead + age && row.at >= seenAt - 120 && row.at - seenAt <= PACE[row.tier].lead + 750)
      const action = posture(bots[i](visible, seenAt, runner.route), seenAt, i)
      const jumped = !rising[i] && Boolean(action.jump)
      rising[i] = Boolean(action.jump)
      const flare = strategy === 'plan' && runner.sparks === 2 &&
        runner.rows.some(row => row.archAt && seenAt >= row.archAt - 440 && seenAt <= row.archAt + 260)
      return last[i] = { here: true, seenAt, side: action.side * 100, crouch: action.duck * 100,
        left: flare ? 95 : 0, right: flare ? 95 : 0, jumped }
    })
    places.forEach((pose, i) => {
      const code = pose?.here ? inputs[i]({ ...pose, jump: pose.jumped, sign: 0 }, pose.seenAt) : inputs[i](null, at)
      cueMotion(round, i, code)
    })
    play(round, places, { at })
    sample(round, places, at)
  }
  return { round, results: result(round).runners }
}
