import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { STEP_MS } from '../../live/world.mjs'
import { begin, play, result } from './run.mjs'
import { race } from './replay.test.mjs'
import { LANE, RUN_MS, STAGES } from './tuning.mjs'
import world from './world.js'

const ramp = (time, start, duration) => Math.min(1, Math.max(0, (time - start) / duration))

function walk(side, { lane = LANE.middle, fps = 30, duration = 3_000, shift = 0 } = {}) {
  const round = begin({ people: 1, options: { pace: 'easy' } })
  const [runner] = round.runners
  runner.rows = []
  runner.nextStage = STAGES.length
  runner.lane = runner.candidate = lane
  runner.motion[0] = runner.motion[1] = world.HafaLanternWorld.laneOf(lane)
  const changed = []
  const gap = 1000 / fps
  let capture = -shift
  let person
  for (let tick = 0; tick * STEP_MS <= duration; tick++) {
    const at = tick * STEP_MS
    while (capture <= at + 0.001) {
      person = { here: true, side: side(capture), crouch: 0, left: 0, right: 0, seenAt: capture }
      capture += gap
    }
    const before = runner.lane
    play(round, [person], { at })
    if (runner.lane !== before) changed.push([at, runner.lane])
  }
  return { lane: runner.lane, changed }
}

test('ordinary sway does not switch lanes', t => {
  const amplitudes = [10, 15, 20]
  const speeds = [0.5, 1, 2]
  let trials = 0
  for (const amplitude of amplitudes) for (const hz of speeds) for (const fps of [8, 15, 30]) {
    for (const shift of [0, 9, 23]) {
      const { changed } = walk(at => amplitude * Math.sin(2 * Math.PI * hz * at / 1000) + 2 * Math.sin(at / 79),
        { fps, shift, duration: 60_000 })
      assert.deepEqual(changed, [], `±${amplitude}, ${hz} Hz, ${fps} looks/s`)
      trials++
    }
  }
  t.diagnostic(`${trials} one-minute trials at ±10/15/20% of a torso, 0.5–2 Hz, zero lane changes`)
})

test('a settled step, a middle overshoot and small or slow steps each move once', t => {
  const right = LANE.right
  const middle = LANE.middle
  const cases = [
    ['step to 55% settling at 26%', at => 55 * ramp(at, 400, 160) - 29 * ramp(at, 680, 240), middle, right],
    ['return from 65% landing at −21%', at => 65 - 86 * ramp(at, 400, 240), right, middle],
    ['30% step', at => 30 * ramp(at, 400, 160), middle, right],
    ['slow lean to 32%', at => 32 * ramp(at, 400, 1_500), middle, right],
  ]
  for (const [name, side, from, to] of cases) {
    const decisions = []
    for (const fps of [4, 8, 15, 30]) for (const shift of [0, 9, 23]) {
      const { lane, changed } = walk(side, { lane: from, fps, shift })
      assert.equal(lane, to, name)
      assert.deepEqual(changed.map(([, lane]) => lane), [to], name)
      decisions.push(Math.round(changed[0][0]))
    }
    t.diagnostic(`${name}: 12/12 single changes at ${Math.min(...decisions)}–${Math.max(...decisions)} ms across 4–30 looks/s`)
  }
})

test('somebody the camera lost just before the end reads that on the card, and not how many metres were missing', () => {
  const { motion, whyNot } = world.HafaLanternWorld
  const end = (lastSeen, moves = [5_000]) => {
    const round = begin({ people: 1, options: { pace: 'standard' } }), [runner] = round.runners
    Object.assign(runner, { rows: [], nextStage: STAGES.length, motion: motion.initial() })
    for (const at of [0, ...moves, lastSeen, RUN_MS - 400, RUN_MS]) play(round, [at <= lastSeen ? { here: true, side: 0, crouch: 0, left: 0, right: 0, seenAt: at, jumped: moves.includes(at) } : null], { at })
    return result(round).runners[0]
  }
  const gone = end(RUN_MS - 1_000)
  assert.deepEqual([gone.unseen, gone.delivered, gone.almost, gone.left], [true, false, false, false])
  assert.deepEqual(whyNot(gone), ['The camera lost you', 'at the very end'])
  const there = end(RUN_MS)
  assert.deepEqual([there.unseen, there.delivered, whyNot(there)], [false, true, null])
  assert.deepEqual([gone.score, gone.medal], [there.score, 1]) // What they earned is as ever.
  assert.deepEqual(whyNot(end(RUN_MS, [])), ['Step, jump and duck', 'to light the tower'])
  assert.equal(whyNot({ left: true }), null)
  for (const file of ['./scene.js', './look/signs.js']) assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), /whyNot\((one|result)\)/)
})

test('Gentle requires four moves spread through the thirds, and accepts small gestures', () => {
  const health = world.HafaLanternWorld.motion.initial()
  for (const actions of [[5_000], [5_000, 7_000, 9_000, 11_000], [5_000, 7_000, 25_000, 45_000]]) {
    const round = begin({ people: 1, options: { pace: 'easy' } })
    const [runner] = round.runners
    runner.rows = []
    runner.nextStage = STAGES.length
    runner.motion = health.slice()
    for (const at of [0, ...actions, RUN_MS]) play(round, [{
      here: true, side: 0, crouch: 0, left: 0, right: 0, seenAt: at, jumped: actions.includes(at),
    }], { at })
    const [one] = result(round).runners
    assert.equal(one.delivered, actions.at(-1) > 40_000)
    assert.equal(one.almost, !one.delivered, 'there with every lantern, but moved too little')
    assert.equal(one.health, 3)
  }

  for (let seed = 1; seed <= 30; seed++) {
    const { results: [runner] } = race({ tier: 'easy', profile: 'exact', strategy: 'plan', seed, posture(action) {
      return { ...action, side: action.side * (0.30 / 0.65), duck: action.duck * 0.50 }
    } })
    assert.ok(runner.delivered, `small-movement run ${seed}`)
  }
})
