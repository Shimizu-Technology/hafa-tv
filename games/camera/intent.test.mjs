import assert from 'node:assert/strict'
import test from 'node:test'
import { createCameraInput } from './input.mjs'
import { createIntent, INTENT } from './intent.mjs'
import { createRestGesture } from './moves.mjs'

const stand = { sign: 0, side: 0, crouch: 0, left: 0, right: 0, jump: false }

test('a gradual step, bend, rise and arms report starts rather than waiting for a scoring pose', () => {
  const see = createIntent()
  assert.equal(see(stand, 0), 0)
  assert.equal(see({ ...stand, side: -8 }, 33), 0)
  assert.equal(see({ ...stand, side: -17 }, 66), INTENT.left)
  assert.equal(see({ ...stand, side: -19 }, 99), 0)
  assert.equal(see({ ...stand, side: -20, crouch: 38 }, 132), INTENT.duck)
  assert.equal(see({ ...stand, side: -20, lifting: true }, 165), INTENT.jump)
  assert.equal(see({ ...stand, side: -20, jump: true }, 198), 0)
  assert.equal(see({ ...stand, side: -20, left: 61, right: 60 }, 231), INTENT.arms)
  assert.equal(see({ ...stand, sign: 4 }, 264), 0)
  assert.equal(see({ ...stand, side: 80 }, 297), 0)
})

test('an early send uses the existing pose payload and does not advance the jump button', async () => {
  const packets = []
  const more = [2, 90, 133, ...Array(66).fill(0)]
  const wire = createCameraInput({
    now: () => 200, aim: () => ({ connection: 'fixture', round: 4 }),
    post: async packet => { packets.push(packet); return { ok: true } },
    read: () => more, answered: () => {}, setTimer: () => Symbol(), clearTimer: () => {},
  })
  wire.intent([INTENT.left, INTENT.duck])
  assert.deepEqual(packets, [{ connection: 'fixture', round: 4, n: 1, x: INTENT.left, y: INTENT.duck, button: 0, more }])
  await Promise.resolve()
  wire.release()
})

test('an armed flare at the end of the run cannot accidentally restart it', () => {
  const ready = createRestGesture({ holdMs: 700, neutral: true })
  const resting = (at, arms, seen = true) => ready({
    at, rest: true, ready: true, left: arms, right: arms, sign: 0, outline: Array(26).fill(seen ? 50 : -1),
  })
  for (let at = 0; at < 1_000; at += 100) assert.equal(resting(at, 100), false)
  for (let at = 1_000; at < 1_360; at += 30) assert.equal(resting(at, 0, false), false)
  for (let at = 1_360; at <= 2_160; at += 100) assert.equal(resting(at, 100), false)
  assert.equal(resting(2_200, 0), false)
  for (let at = 2_300; at < 3_000; at += 100) assert.equal(resting(at, 100), false)
  assert.equal(resting(3_000, 100), true)
  assert.equal(resting(3_100, 100), false)
})
