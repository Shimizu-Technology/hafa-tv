import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createMoves, createRestGesture, SIGN } from './moves.mjs'

function person({ x = 0.55, y = 0.68, size = 0.2, down = 0, feet = 0, lean = 0, left = -0.6, right = -0.6, seated = false } = {}) {
  const joints = []
  const at = (i, across, high) => { joints[i] = [x + across * size, y - high * size, 1] }
  const shoulder = 1 + feet - down
  at(0, -lean, shoulder + 0.48)
  at(11, 0.37 - lean, shoulder)
  at(12, -0.37 - lean, shoulder)
  at(15, 0.5 - lean, shoulder + left)
  at(16, -0.5 - lean, shoulder + right)
  if (!seated) {
    at(23, 0.25, feet - down)
    at(24, -0.25, feet - down)
    at(27, 0.24, feet - 1.28)
    at(28, -0.24, feet - 1.28)
  }
  return joints
}

function camera(options, width = 1.1) {
  const see = createMoves(options)
  let at = 0
  const look = (...bodies) => see({ at: at += 33, width, bodies })
  const watch = (body, frames = 32) => Array.from({ length: frames }, () => look(body))
  return { look, watch, wait: ms => { at += ms } }
}

function travel(look, start, end, y = 0.68, size = 0.2) {
  let pose
  for (let i = 1; i <= 12; i++) pose = look(person({ x: start + (end - start) * i / 12, y, size }))
  return pose
}

test('a distant child fits in a fifth of the picture, a clipped player must back up, and a speck must come closer', () => {
  assert.equal(camera().look(person({ size: 0.073, y: 0.58 })).sign, SIGN.good)
  assert.equal(camera().look(person({ size: 0.04, y: 0.58 })).sign, SIGN.nearer)
  assert.equal(camera().look(person({ size: 0.22, y: 0.35 })).sign, SIGN.back)
  const clipped = person({ x: 0.13, seated: true })
  clipped[12] = [-0.01, 0.45, 0.2]
  assert.equal(camera({ arms: true }).look(clipped).sign, SIGN.back)
  assert.equal(camera().look(person({ x: 0.1 })).sign, SIGN.middle)
  assert.equal(camera().look().sign, SIGN.nobody)
  assert.equal(createMoves()({ at: 100, width: 1.1, bodies: [person()], dark: true }).sign, SIGN.dark)
})

test('a crouch holds through jitters, and rising from a long crouch without take-off is no jump', () => {
  const { look, watch } = camera()
  watch(person())
  assert.ok(look(person({ down: 0.21 })).crouch < 60)
  assert.ok(look(person({ down: 0.23 })).crouch >= 60)
  for (const down of [0.21, 0.18, 0.22, 0.125]) assert.ok(look(person({ down })).crouch >= 60)
  const crouches = watch(person({ down: 0.4 }), 240)
  assert.ok(crouches.every(pose => pose.crouch >= 60 && !pose.jump))
  assert.ok(look(person({ down: 0.11 })).crouch < 60)
  assert.ok(watch(person(), 8).every(({ jump }) => !jump))
})

test('a real take-off out of a held duck still jumps exactly once', () => {
  const { look, watch } = camera()
  watch(person())
  watch(person({ down: 0.36 }), 240)
  const motion = [
    { down: 0.24 }, { down: 0.07 }, { feet: 0.08 }, { feet: 0.16 }, { feet: 0.27 }, { feet: 0.31 },
    { feet: 0.29 }, { feet: 0.22 }, { feet: 0.12 }, { feet: 0.03 }, {},
  ]
  assert.equal(motion.map(move => look(person(move))).filter(({ jump }) => jump).length, 1)
})

test('jitter is small and a slow drift follows the standing height without losing the middle', () => {
  const { look, watch } = camera()
  watch(person())
  for (let i = 0; i < 300; i++) {
    const noise = (i % 2 === 0 ? -1 : 1) * 0.003
    const found = look(person({ y: 0.68 + i * 0.00014 + noise, x: 0.55 + noise }))
    assert.equal(found.jump, false)
    assert.ok(found.crouch < 30)
    assert.ok(Math.abs(found.side) <= 2)
  }
  assert.ok(travel(look, 0.55, 0.44, 0.722).side >= 50)
  assert.ok(travel(look, 0.44, 0.66, 0.722).side <= -50)
})

test('a passer-by cannot steal the body, and a much smaller player can take over after a pause', () => {
  const { look, watch, wait } = camera()
  const adult = person()
  watch(adult)
  for (let i = 0; i < 17; i++) {
    assert.equal(look(person({ size: 0.11, x: 0.64 - 0.015 * i, left: 0.7, right: 0.7 }), adult).side, 0)
  }
  const child = person({ size: 0.1, x: 0.72, y: 0.72, left: 0.5, right: 0.5 })
  assert.equal(look(child).sign, SIGN.nobody)
  wait(400)
  assert.equal(look(child).sign, SIGN.nobody)
  wait(800)
  assert.equal(watch(child).at(-1).side, 0, 'the child starts in their own middle')
  assert.ok(travel(look, 0.72, 0.66, 0.72, 0.1).side >= 50)
})

test('after a gap the same person can come back somewhere else', () => {
  const { look, watch, wait } = camera()
  watch(person())
  assert.equal(look().sign, SIGN.nobody)
  wait(1_200)
  assert.equal(watch(person({ x: 0.74 })).at(-1).side, 0)
  assert.ok(travel(look, 0.74, 0.61).side >= 50)
})

test('rest learns a new middle without passing control to someone behind the player', () => {
  const see = createMoves()
  const adult = person({ x: 0.57 })
  const moved = person({ x: 0.47 })
  const behind = person({ x: 0.61, size: 0.1 })
  for (let at = 0; at < 1_000; at += 40) see({ at, width: 1.1, bodies: [adult] })
  for (let i = 0; i < 5; i++) see({ at: 1_000 + 40 * i, width: 1.1, bodies: [person({ x: 0.55 - i * 0.02 })] })
  assert.ok(see({ at: 1_200, width: 1.1, bodies: [moved] }).side >= 50)
  let pose
  for (let at = 1_240; at < 2_000; at += 40) pose = see({ at, width: 1.1, bodies: [behind, moved], rest: true })
  assert.equal(pose.sign, SIGN.good)
  assert.equal(pose.side, 0)
})

test('seated play uses head and shoulders, counts a slow reach, and re-arms at the chest', () => {
  const { look, watch } = camera({ arms: true })
  const sit = move => person({ seated: true, ...move })
  assert.equal(watch(sit()).at(-1).sign, SIGN.good)
  look(sit({ lean: 0.3 }))
  assert.ok(look(sit({ lean: 0.57 })).side >= 50)
  look(sit({ lean: 0.3 }))
  assert.ok(look(sit({ down: 0.26 })).crouch >= 60)
  assert.ok(look(sit({ down: 0.09 })).crouch < 60)
  look(sit())
  const reach = i => look(sit({ left: i, right: i }))
  let found = 0
  for (let i = -0.6; i <= 0.75; i += 0.025) found += Number(reach(i).jump)
  assert.equal(found, 1)
  assert.ok(watch(sit({ left: 0.75, right: 0.75 })).every(({ jump }) => !jump))
  assert.equal(reach(-0.1).jump, false)
  assert.equal(reach(0.5).jump, false)
  reach(-0.5)
  assert.equal(reach(0.5).jump, true)
  const oneArm = look(sit({ left: -0.65, right: 0.7 }))
  assert.ok(oneArm.left < 20 && oneArm.right > 80)
  assert.equal(oneArm.jump, false)
})

test('both arms above 75 for a full second in rest gives one again', () => {
  const see = createRestGesture()
  const raise = (at, fields) => see({ at, rest: true, ready: true, left: 75, right: 75, sign: SIGN.good, ...fields })
  assert.equal(raise(100, { rest: false }), false)
  for (let at = 200; at <= 1_000; at += 200) assert.equal(raise(at, { ready: false }), false)
  assert.equal(raise(1_199, { ready: false }), false)
  assert.equal(raise(1_200), true)
  assert.equal(raise(3_000), false)
  assert.equal(raise(4_000, { rest: false }), false)
  assert.equal(raise(5_000), false)
  assert.equal(raise(5_999, { right: 74 }), false)
  for (let at = 6_000; at < 7_000; at += 200) assert.equal(raise(at), false)
  assert.equal(raise(7_000), true)
})

const recording = JSON.parse(readFileSync(new URL('./recorded.json', import.meta.url)))
function recorded(numbers, dx = 0) {
  if (!numbers) return null
  const joints = []
  recording.points.forEach((i, j) => {
    joints[i] = numbers.slice(j * 3, j * 3 + 3).map(value => value / 1000)
    joints[i][0] += dx
  })
  // The trial recorded only the joints it used. Add its framing point above the recorded shoulders.
  const [a, b] = [joints[11], joints[12]]
  joints[0] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.085, 1]
  return joints
}

test('recorded shoulders and feet give nine jumps, and moving toward the right shoulder is positive', () => {
  const see = createMoves()
  const jumps = []
  const width = 0.75
  for (const [at, numbers] of recording.hops) {
    const joints = recorded(numbers)
    if (joints) assert.ok(joints[12][0] < joints[11][0])
    const pose = see({ at, width, bodies: joints ? [joints] : [] })
    if (pose.jump) jumps.push(at)
  }
  assert.equal(jumps.length, 9)
  const { look, watch } = camera({}, width)
  const [, frame] = recording.hops[0]
  watch(recorded(frame))
  assert.ok(look(recorded(frame, -0.13)).side >= 50)
  assert.ok(look(recorded(frame)).side === 0)
  assert.ok(look(recorded(frame, 0.13)).side <= -50)
})

test('recorded lunges show a lowered pose without a jump', () => {
  const see = createMoves()
  const out = recording.lunges.map(([at, numbers]) => {
    const body = recorded(numbers)
    return see({ at, width: 0.75, bodies: body ? [body] : [] })
  })
  assert.ok(out.some(pose => pose.crouch >= 20))
  assert.ok(out.every(pose => !pose.jump))
})
