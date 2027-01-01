// Deterministic render and rules bench. It feeds the same numbers as an active live round.
import { createIntent } from '../../camera/intent.mjs'
import { STEP_MS } from '../../live/world.mjs'
import { course, distanceAt, eveningPhrase, EVENING_LENGTH, randomFor } from './course.mjs'
import { begin, cueMotion, isDone, play, result } from './run.mjs'
import world from './world.js'
import { OUTCOME, PACE, PIPS, STAGES } from './tuning.mjs'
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

// Compare variants with the same bot inputs, camera lag and entering lanes.
// The body keeps playing after a simulated KO so no gate is lost to sampling.
export function measurePhrases(tier, runs = 150) {
  const totals = STAGES.map(() => Array.from({ length: 5 }, () => ({ runs, hits: 0, judged: 0 })))
  for (const [chapter, phrases] of totals.entries()) for (const [index, tally] of phrases.entries()) {
    const card = Array.from({ length: EVENING_LENGTH }, (_, seed) => seed)
      .find(seed => eveningPhrase(seed, chapter).index === index)
    const rows = course(card, tier, chapter)
    for (let seed = 1; seed <= runs; seed++) {
      const bot = pilot(PROFILES.flat, seed * 137)
      const delay = randomFor(seed + 100)
      const intent = createIntent()
      const round = begin({ people: 1, options: { pace: tier } })
      const [runner] = round.runners
      runner.nextStage = STAGES.length
      runner.lane = runner.candidate = chapter === 0 ? 1 : seed % 3
      runner.motion[0] = runner.motion[1] = world.HafaLanternWorld.laneOf(runner.lane)
      runner.rows = rows.map(row => ({
        ...row, lanes: [...row.lanes], tier, status: OUTCOME.coming,
        cm: Math.round(distanceAt(row.at, tier) * 100),
      }))
      let previous = false
      let place
      const from = Math.max(0, Math.floor((rows[0].at - PACE[tier].lead - 800) / STEP_MS))
      for (let tick = from; tick * STEP_MS <= rows.at(-1).at + 500; tick++) {
        const at = tick * STEP_MS
        if (!place || tick % 2 === 0) {
          const age = 115 + Math.round(delay() * 40)
          const seenAt = at - age
          const visible = runner.rows.filter(row => row.at >= seenAt - 120 && row.at - at <= PACE[tier].lead)
          const action = bot(visible, seenAt, runner.route)
          const jumped = !previous && Boolean(action.jump)
          previous = Boolean(action.jump)
          place = { here: true, seenAt, side: action.side * 100, crouch: action.duck * 100,
            left: 0, right: 0, jumped }
          cueMotion(round, 0, intent({ ...place, jump: jumped, sign: 0 }, seenAt))
        } else place = { ...place, jumped: false }
        play(round, [place], { at })
        if (runner.endedAt !== null) { runner.endedAt = null; runner.health = PIPS }
      }
      for (const row of runner.rows) {
        if (!row.lanes.some(Boolean) || ![OUTCOME.clear, OUTCOME.hit, OUTCOME.shield].includes(row.status)) continue
        tally.judged++
        if (row.status !== OUTCOME.clear) tally.hits++
      }
    }
  }
  return totals
}
