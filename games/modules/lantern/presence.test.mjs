import assert from 'node:assert/strict'
import test from 'node:test'
import { STEP_MS } from '../../live/world.mjs'
import { pilot, PROFILES } from './bot.test.mjs'
import { randomFor } from './course.mjs'
import { begin, isDone, play, result, show, waitForRunner } from './run.mjs'
import { CAMERA_BLINK_MS, RUN_MS, SEAT_WAIT_MS } from './tuning.mjs'

const phases = ['hello', 'count-in', 'go', 'between gates', 'gate', 'last gate', 'finish', 'pause', 'resume count']
const lengths = [50, 300, 1_500, 3_000, 7_900, 8_300, 20_000, 60_000]
const positions = { 'count-in': -2_100, go: -300, 'between gates': 11_100, gate: 3_680, 'last gate': 59_180, finish: 59_950 }
const THREE_COUNT_AND_RETURN_MS = 6_000

function simulate({ people, phase, length, noise, mode = 'good', seed, pace = 'standard', stagger = null }) {
  const watch = people - 1
  const round = begin({ people, options: { pace, course: 'fixed' } })
  const random = randomFor(seed)
  const steer = round.runners.map(runner => pilot(PROFILES.exact, 23 + runner.seat, 'plan'))
  const compound = phase === 'pause' || phase === 'resume count'
  const firstGap = compound ? 5_500 : Infinity
  const roundGap = compound ? firstGap + (phase === 'pause' ? 2_000 : 4_000) : null
  let began = phase === 'hello' ? -800 : roundGap
  let latestReturn = null
  let longestReturn = 0
  let waiting = false
  let lastBody = []
  let courseTick = -90
  let lastCount = 4
  let lastCountChange = -1
  let wallMs = 0
  const rising = Array(people).fill(false)
  const transitions = []

  for (let tick = 0; tick < 9_000 && !isDone(round) && round.at < RUN_MS; tick++) {
    wallMs = tick * STEP_MS
    const at = (courseTick + 1) * STEP_MS
    if (began === null && at >= positions[phase]) began = wallMs
    const scheduled = began !== null && wallMs >= began && wallMs < began + length
    const firstAbsence = wallMs >= firstGap && wallMs < firstGap + 3_000
    if (began !== null && wallMs >= began + length && !firstAbsence) latestReturn ??= wallMs

    if (tick % 2 === 0 || lastBody.length === 0) {
      lastBody = round.runners.map(runner => {
        const evading = mode === 'evade' && runner.rows.some(row =>
          row.lanes.some(Boolean) && at > row.at - 300 && at < row.at + 250)
        const missedLook = random() < noise
        const staggered = stagger !== null && began !== null && wallMs >= began && wallMs < began + length + runner.seat * stagger
        const away = firstAbsence || staggered || scheduled && (stagger === null && (runner.seat === watch || compound)) || evading
        if (away || missedLook) {
          return { here: false }
        }
        const capture = at - 120
        const visible = runner.rows.filter(row => row.at >= capture - 120 && row.at - capture <= 3_100)
        const move = mode === 'good' && at >= 0 ? steer[runner.seat](visible, capture, runner.route) : {}
        const jumped = Boolean(move.jump) && !rising[runner.seat]
        rising[runner.seat] = Boolean(move.jump)
        return { here: true, seenAt: capture, side: (move.side ?? 0) * 100, crouch: (move.duck ?? 0) * 100,
          left: 0, right: 0, jumped }
      })
    } else {
      lastBody = lastBody.map(place => ({ ...place, jumped: false }))
    }

    const count = waitForRunner(round, lastBody, at, wallMs)
    if (count > 0 && count !== lastCountChange) {
      assert.ok(count <= lastCount, 'a lost look cannot restart a return count')
      lastCount = count
      lastCountChange = count
    }
    if (count === 0) {
      if (waiting && latestReturn !== null) longestReturn = Math.max(longestReturn, wallMs - latestReturn)
      lastCount = 4
      lastCountChange = -1
      courseTick++
      if (at > 0) play(round, lastBody, { at, wallAt: wallMs })
    }
    waiting = count !== 0

    for (const runner of round.runners) {
      if (runner.retiredAt === null || transitions[runner.seat]) continue
      transitions[runner.seat] = true
      assert.ok(!runner.here && wallMs - runner.missingAt >= SEAT_WAIT_MS)
      assert.ok(round.runners.some(other => other !== runner && other.active && other.here))
      assert.ok(!show(round)[2].some(data => data[20] === runner.seat), 'retired seat leaves the course picture')
    }
  }
  return { round, longestReturn, latestReturn, wallMs, waiting, outcomes: result(round).runners }
}

for (const people of [1, 2]) {
  test(`Lantern Run presence sweep with ${people} camera seat(s)`, { timeout: 60_000 }, t => {
    let cases = 0
    let maxWait = 0
    for (const phase of phases) for (const length of lengths) for (const noise of [0, 0.02, 0.05, 0.10]) {
      const label = JSON.stringify({ people, phase, length, noise })
      const run = simulate({ people, phase, length, noise, seed: ++cases })
      maxWait = Math.max(maxWait, run.longestReturn)
      assert.ok(run.longestReturn <= THREE_COUNT_AND_RETURN_MS, label)
      if (run.waiting && run.latestReturn !== null) assert.ok(run.wallMs - run.latestReturn <= THREE_COUNT_AND_RETURN_MS, label)
      if (noise >= 0.05) continue
      for (const one of run.outcomes) {
        const seat = run.round.runners[one.seat]
        const goneAtFinish = seat.missingAt !== null && run.round.presenceAt - seat.missingAt > CAMERA_BLINK_MS
        if (!one.left) assert.equal(one.delivered, !goneAtFinish, `${label} seat ${one.seat} hp ${one.health}`)
      }
      assert.ok(run.outcomes.length, label)
    }
    for (const mode of ['still', 'evade']) for (const noise of [0, 0.02, 0.05, 0.10]) for (const pace of ['easy', 'standard', 'fast']) {
      const run = simulate({ people, phase: 'between gates', length: 50, noise, mode, pace, seed: ++cases })
      assert.ok(run.outcomes.every(one => !one.delivered), `${mode} must earn a delivery in ${pace}`)
    }
    t.diagnostic(`${cases} trials, longest completed return ${Math.round(maxWait)} ms`)
  })
}

test('staggered returns share the full eight-second allowance after a shared wait', { timeout: 60_000 }, t => {
  let cases = 0
  for (const phase of phases) for (const length of [2_000, 6_000, 9_000, 30_000, 60_000]) {
    for (const stagger of [100, 500, 2_500, 4_000, 7_000]) {
      const run = simulate({ phase, length, stagger, people: 2, noise: 0, seed: ++cases })
      assert.ok(run.outcomes.every(one => !one.left), `${phase}: both away ${length} ms, second returns ${stagger} ms later`)
    }
  }
  t.diagnostic(`${cases} staggered returns`)
})
