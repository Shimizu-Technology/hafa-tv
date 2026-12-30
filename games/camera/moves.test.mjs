import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { act as pierAct, start as pierStart, step as pierStep, world as pierWorld } from '../modules/pier/rules.mjs'
import { createBodyMoves, createMoves, createRestGesture, outlineOf, SIGN } from './moves.mjs'
import { createRotation } from './rotation.mjs'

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
  assert.equal(camera().watch(person({ size: 0.04, y: 0.58 })).at(-1).sign, SIGN.nearer)
  assert.equal(camera().watch(person({ size: 0.22, y: 0.35 })).at(-1).sign, SIGN.head)
  const clipped = person({ x: 0.13, seated: true })
  clipped[12] = [-0.01, 0.45, 0.2]
  assert.equal(camera({ arms: true }).watch(clipped).at(-1).sign, SIGN.back)
  assert.equal(camera().watch(person({ x: 0.1 })).at(-1).sign, SIGN.middle)
  assert.equal(camera().look().sign, SIGN.nobody)
  assert.equal(createMoves()({ at: 100, width: 1.1, bodies: [person()], dark: true }).sign, SIGN.dark)
})

test('a crouch holds through jitters, and rising from a long crouch without take-off is no jump', () => {
  const { look, watch } = camera()
  watch(person())
  assert.ok(watch(person({ down: 0.21 }), 8).at(-1).crouch < 60)
  assert.ok(watch(person({ down: 0.23 }), 8).at(-1).crouch >= 60)
  for (const down of [0.21, 0.18, 0.22, 0.125]) assert.ok(look(person({ down })).crouch >= 60)
  const crouches = watch(person({ down: 0.4 }), 240)
  assert.ok(crouches.every(pose => pose.crouch >= 60 && !pose.jump))
  assert.ok(watch(person({ down: 0.11 }), 8).at(-1).crouch < 60)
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
  assert.equal(watch(child).at(-1).side, -100, 'the child is right of the picture middle')
  assert.equal(travel(look, 0.72, 0.55, 0.72, 0.1).side, 0)
})

test('after a gap the same person can come back somewhere else', () => {
  const { look, watch, wait } = camera()
  watch(person())
  assert.equal(look().sign, SIGN.nobody)
  wait(1_200)
  assert.equal(watch(person({ x: 0.74 })).at(-1).side, -95)
  assert.equal(travel(look, 0.74, 0.55).side, 0)
})

test('a player who waits at the side in rest can walk back to the same picture middle', () => {
  const see = createMoves()
  let at = 0
  const look = (x, rest = false) => see({ at: at += 40, width: 1.1, bodies: [person({ x })], rest })
  for (let i = 0; i < 25; i++) assert.equal(look(0.55).side, 0)
  for (let i = 1; i <= 10; i++) look(0.55 - i * 0.011)
  assert.equal(look(0.44).side, 55)
  for (let i = 0; i < 75; i++) assert.equal(look(0.44, true).side, 55)
  for (let i = 1; i <= 10; i++) look(0.44 + i * 0.011, true)
  assert.equal(look(0.55, true).side, 0)
  assert.equal(look(0.55).side, 0)
})

test('the seated middle is fixed through rest and changes at the next hello', () => {
  const see = createMoves({ arms: true })
  let at = 0
  const look = (x, step = 'play') => see({
    at: at += 40, width: 1.1, bodies: [person({ x, seated: true })], rest: step === 'rest', meet: step === 'meet',
  })
  for (let i = 0; i < 15; i++) assert.equal(look(0.68, 'meet').side, 0)
  for (let i = 1; i <= 10; i++) look(0.68 - i * 0.008)
  const atSide = look(0.60).side
  assert.ok(atSide >= 40)
  for (let i = 0; i < 75; i++) assert.equal(look(0.60, 'rest').side, atSide)
  assert.equal(look(0.60, 'meet').side, 0)
})

test('the seated middle learns a settled position during hello, including a second seat', () => {
  const see = createMoves({ arms: true })
  let at = 0
  const look = (x, step = 'meet') => see({
    at: at += 40, width: 1.1, bodies: [person({ x, seated: true })], rest: step === 'rest', meet: step === 'meet',
  })

  for (let i = 0; i < 20; i++) assert.equal(look(0.24 + i * 0.02).side, 0, 'walking in must not become the middle')
  for (let i = 0; i < 20; i++) assert.equal(look(0.64).side, 0)
  for (let i = 1; i <= 5; i++) look(0.64 + i * 0.012)
  for (let i = 0; i < 20; i++) assert.ok(look(0.70).side <= -30, 'a small shift does not teach a new seat')

  for (let i = 1; i <= 8; i++) look(0.70 + i * 0.0125)
  assert.ok(look(0.8).side <= -80, 'arriving is not enough to teach a new seat')
  for (let i = 0; i < 30; i++) assert.ok(look(0.8).side <= -80, 'the replacement needs 1.5 seconds')
  for (let i = 0; i < 15; i++) look(0.8)
  assert.equal(look(0.8).side, 0, 'the new settled seat is still part of hello')

  for (let i = 1; i <= 12; i++) look(0.8 - i * 0.01, 'play')
  const atSide = look(0.68, 'play').side
  for (let i = 0; i < 25; i++) assert.equal(look(0.68, 'play').side, atSide)
  for (let i = 0; i < 25; i++) assert.equal(look(0.68, 'rest').side, atSide)
  assert.ok(atSide >= 60, 'play and rest keep the seated middle')
})

test('both arms up in rest settle the chair after half a second with level shoulders', () => {
  const see = createMoves({ arms: true })
  let at = 0
  const get = (x, raised = false, angle = 0) => {
    const body = person({ x, left: raised ? 0.7 : -0.6, right: raised ? 0.7 : -0.6, seated: true })
    return angle ? rollAround(body, angle, [x, 0.72]) : body
  }
  const look = (b, rest = false) => see({ at: at += 40, width: 1.1, bodies: [b], meet: !rest, rest })
  for (let i = 0; i < 18; i++) look(get(0.55))
  for (let i = 1; i <= 10; i++) look(get(0.55 + i * 0.013), true)
  for (let i = 0; i < 24; i++) assert.equal(look(get(0.68), true).side, -76)
  for (let i = 0; i < 20; i++) look(get(0.68, true, Math.PI / 6), true)
  assert.ok(look(get(0.68), true).side <= -70, 'tilted shoulders cannot set a new chair')
  for (let i = 0; i < 13; i++) assert.ok(look(get(0.68, true), true).side <= -70)
  assert.equal(look(get(0.68, true), true).side, 0)
  for (let i = 1; i <= 8; i++) look(get(0.68 + i * 0.01, true), true)
  assert.ok(look(get(0.76, true), true).side <= -40, 'the same held gesture only sets the chair once')
})

for (const [lean, tilt] of [[7, 0], [12, 0], [16, 0], [0, 8], [0, 12]]) {
  test(`a seat ${lean}° off with a phone tilted ${tilt}° learns a middle in hello and rest`, () => {
    const see = createMoves({ arms: true })
    let at = 0
    function look(x, rest, raised = false) {
      const body = person({ x, seated: true, left: raised ? 0.85 : -0.6, right: raised ? 0.85 : -0.6 })
      body[23] = [x + 0.05, 0.74, 1]
      body[24] = [x - 0.05, 0.74, 1]
      const shift = 0.30 * Math.tan(lean * Math.PI / 180)
      for (const i of [0, 11, 12, 15, 16]) body[i][0] += shift
      const joints = rollAround(body, tilt * Math.PI / 180, [x, 0.74])
      return see({ at: at += 40, width: 1.1, bodies: [joints], meet: !rest, rest })
    }

    for (let i = 0; i < 45; i++) assert.equal(look(0.5, false).side, 0)
    for (let i = 1; i <= 10; i++) look(0.5 + i * 0.012, false)
    assert.ok(look(0.62, true).side <= -60, 'the first seat was learned')
    for (let i = 0; i < 13; i++) assert.ok(look(0.62, true, true).side <= -60)
    assert.equal(look(0.62, true, true).side, 0, 'the raised arms set the new seat')
    for (let i = 1; i <= 10; i++) look(0.62 - i * 0.012, true)
    assert.ok(look(0.5, true).side >= 60, 'side is now relative to the new seat')
  })
}

test('seated play uses head and shoulders, counts a slow reach, and re-arms at the chest', () => {
  const { look, watch } = camera({ arms: true })
  const sit = move => person({ seated: true, ...move })
  assert.equal(watch(sit()).at(-1).sign, SIGN.good)
  look(sit({ lean: 0.3 }))
  assert.ok(look(sit({ lean: 0.57 })).side >= 50)
  look(sit({ lean: 0.3 }))
  assert.ok(watch(sit({ down: 0.26 }), 5).at(-1).crouch >= 60)
  assert.ok(watch(sit({ down: 0.09 }), 7).at(-1).crouch < 60)
  watch(sit(), 4)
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
  assert.deepEqual(jumps, [2560, 4659, 6727, 8827, 10928, 13060, 15151, 17248, 19349])
  const { look, watch } = camera({}, width)
  const [, frame] = recording.hops[0]
  const joints = recorded(frame)
  const center = width / 2 - (joints[11][0] + joints[12][0]) / 2
  watch(recorded(frame, center))
  assert.ok(look(recorded(frame, center - 0.13)).side >= 50)
  assert.equal(look(recorded(frame, center)).side, 0)
  assert.ok(look(recorded(frame, center + 0.13)).side <= -50)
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

// At zero degrees the worker gives these same recorded or simulated model joints to createMoves.
function rotationReplay() {
  const rotation = createRotation()
  const moves = createMoves({ outline: true })
  return look => {
    assert.equal(rotation.next(), 0, 'no wrong-angle inference during play')
    const { use } = rotation.see(look.bodies, look.at)
    return moves({ ...look, bodies: use ? look.bodies : [] })
  }
}

test('confirmed rotation preserves signs, crouches, jumps and outlines from the recorded looks', () => {
  for (const frames of [recording.hops, recording.lunges]) {
    const baseline = createMoves({ outline: true })
    const rotated = rotationReplay()
    for (const [at, numbers] of frames) {
      const body = recorded(numbers)
      const look = { at, width: 0.75, bodies: body ? [body] : [] }
      assert.deepEqual(rotated(look), baseline(look), 'recorded look at ' + at)
    }
  }
})

test('confirmed rotation preserves Pier Run takeoffs, crouches, bows, and cropping', () => {
  const baseline = createMoves({ outline: true })
  const rotated = rotationReplay()
  const counts = new Set()
  const width = 1.1
  let jumps = 0
  for (let at = 0; at < 10_000; at += 33) {
    const beat = at % 2_500
    // The 400 ms takeoff follows the Pier browser fixture.
    const up = beat >= 1_400 && beat <= 1_800 ? 0.11 * Math.sin((beat - 1_400) / 400 * Math.PI) : 0
    const duck = at >= 3_000 && at < 3_600 ? 0.7 : 0
    const body = person({ down: duck, feet: up / 0.2 })
    if (at >= 5_200 && at < 5_600) {
      const y = body[11][1]
      body[0] = [0.78, y + 0.01, 1]
      body[23] = [0.30, y + 0.05, 1]
      body[24] = [0.24, y + 0.05, 1]
    }
    if (at >= 6_900 && at < 7_500) body[0][2] = 0.1
    if (at >= 8_000 && at < 8_700) body[27][1] = 1.02
    const look = { at, width, bodies: [body] }
    const pose = baseline(look)
    assert.deepEqual(rotated(look), pose, 'made-up look at ' + at)
    counts.add(pose.sign)
    jumps += Number(pose.jump)
  }
  assert.ok(counts.has(SIGN.head) && counts.has(SIGN.feet))
  assert.ok(jumps >= 2)
})

test('an 800 ms sideways lean stays on the confirmed angle and reaches the move detector', () => {
  const baseline = createMoves({ outline: true })
  const rotated = rotationReplay()
  const width = 1.1
  const standing = person()
  const [x0, y0] = [0.55, standing[11][1]]
  const lean = standing.map(([x, y, visibility]) =>
    [x0 + (y - y0) * 0.99 + (x - x0) * 0.1, y0 + (y - y0) * 0.1 - (x - x0) * 0.99, visibility])
  for (let at = 0; at < 2_700; at += 40) {
    const look = { at, width, bodies: [at >= 1_200 && at < 2_000 ? lean : standing] }
    assert.deepEqual(rotated(look), baseline(look), 'sideways lean and return at ' + at)
  }
})

test('a recorded player returns on the same look after 300 ms and 1,000 ms gaps', async t => {
  const baselineFile = process.env.HAFA_CAMERA_RECOVERY_BASELINE
  const baselineMoves = baselineFile ? (await import(baselineFile)).createMoves : createMoves
  const movement = ({ sign, crouch, jump }) => [sign, crouch, jump]
  for (const duration of [300, 1_000]) {
    const delays = []
    for (const frames of [recording.hops, recording.lunges]) {
      for (const requestedAt of [2_000, 4_000, 6_000, 8_000, 10_000]) {
        const from = frames.find(([at]) => at >= requestedAt)[0]
        const until = from + duration
        const baseline = baselineMoves({ outline: true })
        const rotated = rotationReplay()
        let first = null
        for (const [at, numbers] of frames) {
          const body = at < from || at >= until ? recorded(numbers) : null
          const look = { at, width: 0.75, bodies: body ? [body] : [] }
          const expected = baseline(look)
          const actual = rotated(look)
          assert.deepEqual(movement(actual), movement(expected))
          if (at >= until && body && actual.sign !== SIGN.nobody) {
            first = at
            break
          }
        }
        assert.notEqual(first, null)
        delays.push(first - until)
      }
    }
    t.diagnostic(JSON.stringify({ gapMs: duration, trials: delays.length, earliestMsAfterGap: Math.min(...delays),
      latestMsAfterGap: Math.max(...delays), addedMsAgainstBaseline: 0 }))
  }
})

// A small room seen by a pinhole camera. Metres go in, picture heights come out, just as in the worker.
function player(view, { height = 1.15, distance = 2.6, across = 0, sway = 0, ...move } = {}) {
  const zoom = 0.74 / distance
  const size = height * 0.36 * zoom
  return person({
    x: view.width / 2 + (across + sway) * zoom,
    y: 0.51 + view.cameraHeight * zoom - 1.28 * size,
    size, ...move,
  })
}

function frames(fps, seconds, sample, options = {}) {
  const { makeMoves = createMoves, width = 0.75, cameraHeight = 0.66, arms = false } = options
  const see = makeMoves({ arms })
  const view = { width, cameraHeight }
  return Array.from({ length: Math.floor(fps * seconds) }, (_, frame) => {
    const at = frame * 1_000 / fps
    const { bodies, ...fields } = sample(at / 1_000, body => player(view, body), frame)
    return { t: at / 1_000, ...see({ at, width, bodies, ...fields }) }
  })
}

const ramp = (t, start, end) => Math.max(0, Math.min(1, (t - start) / (end - start)))
const hold = (t, begin, end, ease = 0.18) => ramp(t, begin - ease, begin) * (1 - ramp(t, end, end + ease))
const hop = (t, start, rise = 0.34, duration = 0.43) => {
  const f = (t - start) / duration
  return f >= 0 && f <= 1 ? 4 * rise * f * (1 - f) : 0
}

const courses = [
  {
    name: 'child at the edge', seconds: 7, width: 0.52, cameraHeight: 0.52, jumps: [1.7, 5.5],
    ducks: [[4.05, 4.7]], barrels: [[2.9, 3.55]],
    sample(t, make, i) {
      const body = make({
        height: 1.19, distance: 1.75, across: -0.46 * hold(t, 2.65, 3.65, 0.35),
        down: 0.48 * hold(t, 3.95, 4.8), feet: hop(t, 1.7) + hop(t, 5.5),
      })
      if (i % 13 === 0) body[27][2] = 0.39
      return { bodies: [body] }
    },
  },
  {
    name: 'distant child swaying', seconds: 7, jumps: [1.5, 5.35],
    ducks: [[2.55, 3.1]], barrels: [[3.95, 4.55]],
    sample(t, make) {
      return { bodies: [make({
        height: 0.97, distance: 3.44, sway: 0.07 * Math.sin(t * 11),
        across: -0.34 * hold(t, 3.9, 4.65, 0.35), down: 0.58 * hold(t, 2.45, 3.2),
        feet: hop(t, 1.5, 0.4) + hop(t, 5.35, 0.4),
      })] }
    },
  },
  {
    name: 'seated grandparent and a sibling', seconds: 7, arms: true, width: 1,
    jumps: [1.65, 5.1], ducks: [[3.05, 3.6]], barrels: [[4.05, 4.48]],
    sample(t, make) {
      const raised = hold(t, 1.78, 2.05) + hold(t, 5.23, 5.57)
      const body = make({
        height: 1.6, distance: 2.8, seated: true, lean: 0.66 * hold(t, 4, 4.55, 0.3),
        down: 0.45 * hold(t, 2.98, 3.7), left: -0.62 + raised * 1.37, right: -0.6 + raised * 1.35,
      })
      if (t > 1.68 && t < 1.82) body[16][2] = 0.25
      const sibling = t > 4.18 && t < 4.4 ? [make({ height: 1.3, distance: 1.6, across: 0.07 })] : []
      return { bodies: t > 4.20 && t < 4.33 ? sibling : [...sibling, body] }
    },
  },
]

function scoreCourse(course, fps, makeMoves) {
  const poses = frames(fps, course.seconds, course.sample, { ...course, makeMoves })
  const found = poses.filter(p => p.jump)
  const matched = new Set()
  let falseJumps = 0
  for (const { t } of found) {
    const i = course.jumps.findIndex((start, j) => !matched.has(j) && t >= start - 0.14 && t < start + 0.45)
    if (i < 0) falseJumps++
    else matched.add(i)
  }
  const inWindow = ([start, end]) => poses.filter(({ t }) => t >= start && t <= end)
  const ducks = course.ducks.filter(window => inWindow(window).every(({ crouch }) => crouch >= 60)).length
  const barrels = course.barrels.filter(window => inWindow(window).every(({ side }) => side >= 50)).length
  const snapped = course.ducks.flatMap(inWindow).filter(({ crouch }) => crouch === 0).length +
    course.barrels.flatMap(inWindow).filter(({ side }) => side === 0).length
  return { made: course.jumps.length, counted: matched.size, falseJumps, ducks, barrels, snapped }
}

const rates = [24, 30, 60]
for (const course of courses) {
  for (const fps of rates) {
    test(`room simulator: ${course.name}, ${fps} looks/s`, () => {
      assert.deepEqual(scoreCourse(course, fps, createMoves), {
        made: course.jumps.length, counted: course.jumps.length, falseJumps: 0,
        ducks: course.ducks.length, barrels: course.barrels.length, snapped: 0,
      })
    })
  }
}

if (process.env.HAFA_MOVES_BEFORE) {
  const before = await import(process.env.HAFA_MOVES_BEFORE)
  const row = stats => [stats.made, stats.counted, stats.falseJumps, stats.ducks, stats.barrels, stats.snapped].join(' | ')
  console.log('| Player | Looks/s | Version | Jumps made | Counted | False jumps | Ducks passed | Barrels passed | Zero-pose looks |')
  console.log('| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const course of courses) for (const fps of rates) for (const [label, make] of [['Before', before.createMoves], ['After', createMoves]]) {
    console.log(`| ${course.name} | ${fps} | ${label} | ${row(scoreCourse(course, fps, make))} |`)
  }
}

test('framing is delayed, the head can cross the top during a jump, and a dim ankle still counts', () => {
  let crossedTop = false
  const poses = frames(30, 5, (t, make) => {
    const body = make({ height: 1.35, distance: 1.57, feet: hop(t, 1.2, 0.48) + hop(t, 2.7, 0.48) })
    if (body[0][1] < 0.04) crossedTop = true
    if (t > 3.25 && t < 3.4) body[27][2] = 0.33
    if (t > 3.9) body[27][2] = 0.1
    return { bodies: [body] }
  }, { cameraHeight: 0.42 })
  assert.ok(crossedTop)
  assert.equal(poses.filter(({ jump }) => jump).length, 2)
  assert.ok(poses.filter(({ t }) => t >= 0.6 && t < 4.15).every(({ sign }) => sign === SIGN.good))
  assert.equal(poses.at(-1).sign, SIGN.feet)
})

test('a child swaying around the picture middle still makes the first side step', () => {
  const poses = frames(30, 5.2, (t, make) => {
    const wave = t % 0.44 / 0.44
    const sway = 0.07 * (1 - 4 * Math.abs(wave - 0.5))
    return { bodies: [make({ height: 1.08, sway, across: -0.33 * ramp(t, 4.3, 4.7) })] }
  }, { width: 1 })
  assert.ok(poses.filter(({ t }) => t >= 4.71 && t <= 4.92).every(({ side }) => side >= 50))
})

test('a duck during the first half second never becomes the standing height', () => {
  const { watch } = camera()
  watch(person(), 7)
  const down = watch(person({ down: 0.48 }), 50)
  assert.ok(down.slice(3).every(({ crouch }) => crouch >= 60))
  const stood = watch(person())
  assert.ok(stood.every(({ jump }) => !jump))
  assert.ok(stood.slice(8).every(({ crouch }) => crouch < 18))
})

test('whoever was bent over when the height was learned can stand up and duck again', () => {
  for (const down of [0.3, 0.48, 0.7]) {
    const { watch } = camera()
    watch(person({ down }))
    const stood = watch(person(), 40)
    assert.ok(stood.every(({ jump }) => !jump), `standing up from ${down} is no jump`)
    assert.ok(watch(person({ down: 0.45 }), 12).slice(6).every(({ crouch }) => crouch >= 60), `a duck after ${down}`)
    assert.ok(watch(person(), 20).slice(8).every(({ crouch }) => crouch < 18))
  }
  const seated = camera({ arms: true })
  seated.watch(person({ seated: true, down: 0.5 }))
  seated.watch(person({ seated: true }), 40)
  assert.ok(seated.watch(person({ seated: true, down: 0.5 }), 12).slice(6).every(({ crouch }) => crouch >= 60))
})

test('a wrong taller height goes away again: up from the chair, a stretch, a step nearer, somebody taller in front', () => {
  for (const [name, down, frames] of [['up from the chair', -0.75, 25], ['a stretch', -0.28, 22], ['a slow way up', -0.6, 60]]) {
    const { look, watch } = camera({ arms: true })
    watch(person({ seated: true }))
    watch(person({ seated: true, down }), frames)
    assert.ok(watch(person({ seated: true }), 150).slice(130).every(({ crouch }) => crouch < 18), name)
    watch(person({ seated: true, down: 0.5 }), 6)
    assert.ok(look(person({ seated: true, down: 0.5 })).crouch >= 60, `${name}: a bow counts`)
    watch(person({ seated: true }), 12)
    assert.ok(watch(person({ seated: true, left: 0.6, right: 0.6 }), 6).some(({ jump }) => jump), `${name}: both arms count`)
  }
  const child = camera()
  child.watch(person({ down: 0.4 }))
  child.watch(person(), 40)
  assert.ok(child.watch(person({ down: 0.45 }), 100).slice(6).every(({ crouch }) => crouch >= 60), 'down for 3.3 s, as long as a branch is in sight')
  const near = camera()
  near.watch(person())
  near.watch(person({ size: 0.228, y: 0.65 }), 22)
  assert.ok(near.watch(person(), 30).slice(10).every(({ crouch }) => crouch < 18), 'nearer and back')
  const taller = camera()
  taller.watch(person())
  taller.watch(person().map((joint, i) => joint && (i < 23 ? [joint[0], joint[1] - 0.06, 1] : i < 25 ? [joint[0], joint[1] - 0.04, 1] : joint)), 22)
  assert.ok(taller.watch(person(), 150).slice(130).every(({ crouch }) => crouch < 18), 'somebody taller')
})

test('jumps, tiptoes and getting up from the chair for a moment do not raise the learned height', () => {
  const { look, watch } = camera()
  watch(person())
  for (let i = 0; i < 6; i++) for (const feet of [0.1, 0.22, 0.31, 0.31, 0.22, 0.1, 0, 0]) look(person({ feet }))
  watch(person({ feet: 0.18 }), 40)
  assert.ok(watch(person(), 30).slice(8).every(({ crouch }) => crouch < 18))
  const seated = camera({ arms: true })
  seated.watch(person({ seated: true }))
  seated.watch(person({ seated: true, down: -1.2 }), 60)
  assert.ok(seated.watch(person({ seated: true }), 30).slice(8).every(({ crouch }) => crouch < 18))
})

test('a closer player or a quick handoff can learn a lower stance while a real long duck stays held', () => {
  const poses = frames(30, 14.8, (t, make) => {
    if (t > 1.9 && t < 2.3) return { bodies: [] }
    const close = ramp(t, 5, 5.55)
    return { bodies: [make({
      height: t < 2 ? 1.68 : 1.19,
      distance: t < 2 ? 3.1 : 2.95 - close * 0.6,
      down: 0.47 * hold(t, 7.8, 13.3, 0.26),
    })] }
  })
  assert.ok(poses.filter(({ t }) => t > 4.0 && t < 4.8 || t > 7.15 && t < 7.5).every(({ crouch }) => crouch < 18))
  assert.ok(poses.filter(({ t }) => t > 8 && t < 13.3).every(({ crouch }) => crouch >= 60))
  assert.ok(poses.filter(({ t }) => t > 13.7).every(({ crouch, jump }) => crouch < 18 && !jump))
})

test('in rest a taller child waiting in the middle takes over from the one who steps aside', () => {
  const poses = frames(30, 5, (t, make) => {
    const first = make({ height: 1.15, across: -0.52 * ramp(t, 1, 2) })
    const next = make({ height: 1.31, across: 0, left: 0.75, right: 0.75 })
    return { rest: t > 2.4, bodies: t > 2.2 ? [first, next] : [first] }
  })
  assert.ok(poses.filter(({ t }) => t > 3.65).every(({ left, right, side }) => left >= 75 && right >= 75 && Math.abs(side) < 12))
})

test('seated: a bow counts, a lost wrist keeps the raised arms, and a fast second reach counts once it is due', () => {
  const poses = frames(60, 4, (t, make) => {
    let reach = hold(t, 1.31, 1.43, 0.08) + hold(t, 1.81, 2.45, 0.08)
    const body = make({ seated: true, left: -0.62 + reach * 1.38, right: -0.62 + reach * 1.38 })
    if (t > 1.22 && t < 1.37 || t > 2.01 && t < 2.13) body[16][2] = 0.1
    if (t >= 2.8 && t <= 3.6) {
      const metres = 0.74 / 2.6
      body[0][1] += 0.18 * metres
      for (const i of [11, 12, 15, 16]) body[i][1] += 0.07 * metres
    }
    return { bodies: [body] }
  }, { arms: true })
  const jumped = poses.filter(({ jump }) => jump)
  assert.equal(jumped.length, 2)
  assert.ok(jumped[1].t < 2.12 && jumped[1].t - jumped[0].t >= 0.649)
  assert.ok(poses.filter(({ t }) => t > 2.04 && t < 2.12).every(({ right }) => right >= 75))
  assert.ok(poses.some(({ t, crouch }) => t > 3.1 && t < 3.5 && crouch >= 60))
})

test('one wrist disappearing briefly does not restart the held rest gesture', () => {
  const again = createRestGesture()
  const poses = frames(30, 2.6, (t, make) => {
    const body = make({ seated: true, left: 0.75, right: 0.75 })
    if (t > 0.8 && t < 0.95) body[15][2] = 0.1
    return { bodies: [body], rest: true }
  }, { arms: true })
  const fired = poses.filter(({ t, ...pose }) => again({ ...pose, at: t * 1000, rest: true, ready: true }))
  assert.equal(fired.length, 1)
  assert.ok(fired[0].t < 1.2)
})

test('a seated bow can go down further at the head than at the shoulders', () => {
  const { watch } = camera({ arms: true })
  watch(person({ seated: true }))
  const bow = person({ seated: true })
  bow[0][1] += 0.18 * 0.33
  for (const i of [11, 12, 15, 16]) bow[i][1] += 0.07 * 0.33
  assert.ok(watch(bow, 8).at(-1).crouch >= 60)
})

test('a similar-sized sibling at the old position cannot take over a briefly hidden player', () => {
  const poses = frames(30, 3, (t, make) => {
    const player = make({ left: 0.7, right: -0.6 })
    const sibling = make({ distance: 2.15, across: 0.145, left: -0.6, right: 0.7 })
    return { bodies: t > 1.4 && t < 1.62 ? [sibling] : [player] }
  }, { arms: true })
  const gap = poses.filter(({ t }) => t > 1.4 && t < 1.62)
  assert.ok(gap.every(({ left, right }) => left >= 75 && right < 25), 'hold the tracked player’s arms through the gap')
})

// The long runs use independent, seeded x/y errors with a standard deviation of 0.005 picture heights.
function jointNoise(seed) {
  let state = seed
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const value = () => {
    let sum = -3
    for (let i = 0; i < 6; i++) sum += random()
    return sum * Math.SQRT2 * 0.005
  }
  return bodies => bodies.map(body => body.map(([x, y, seen]) => [x + value(), y + value(), seen]))
}

function rollAround(body, angle, pivot) {
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  return body.map(([x, y, seen]) => {
    const dx = x - pivot[0]
    const dy = y - pivot[1]
    return [pivot[0] + dx * cos - dy * sin, pivot[1] + dx * sin + dy * cos, seen]
  })
}

for (const [degrees, shoulderDegrees] of [[25, 25], [32, 32], [25, 12], [32, 13]]) {
  for (const held of [300, 500, 1_500]) {
    for (const direction of [-1, 1]) {
      test(`Pier Run hello preserves the chair through a ${direction * degrees}° lean with ${shoulderDegrees}° shoulders held for ${held} ms`, () => {
        const player = { id: 'made-up', colorSlot: 0 }
        const seats = [player]
        const start = pierStart({ seats, options: { moves: 'arms' }, now: 0 }).state
        const state = pierAct(start, { seats, player, now: 0, action: { type: 'camera', on: 'yes' } }).state
        const world = pierWorld(state, { seats })
        const see = createMoves({ arms: true })
        const pivot = [0.55, 0.48 + 1.65 * 0.148]
        let leanAt = null
        let pose
        for (let i = 0; i < 300; i++) {
          const at = i * 1_000 / 30
          if (world.part === 4) leanAt ??= at
          const raising = world.part === 2
          const base = person({ seated: true, down: world.part === 3 ? 0.37 : 0,
            left: raising ? 0.75 : -0.6, right: raising ? 0.75 : -0.6 })
          const amount = leanAt === null ? 0 : Math.min(1, (at - leanAt) / 130, Math.max(0, (leanAt + 130 + held + 130 - at) / 130))
          const flatter = degrees !== shoulderDegrees
          if (flatter) {
            base[23] = [pivot[0] + 0.05, pivot[1], 1]
            base[24] = [pivot[0] - 0.05, pivot[1], 1]
          }
          const body = rollAround(base, direction * degrees * Math.PI / 180 * amount, pivot)
          if (flatter) {
            const middle = [11, 12].reduce(([x, y], i) => [x + body[i][0] / 2, y + body[i][1] / 2], [0, 0])
            const flat = rollAround(body, direction * (shoulderDegrees - degrees) * Math.PI / 180 * amount, middle)
            for (const i of [11, 12]) body[i] = flat[i]
          }
          pose = see({ at, width: 1.1, bodies: [body], meet: world.end === null })
          const { sign, side, crouch, lean, left, right, jump } = pose
          if (world.end === null) pierStep(world, { [player.id]: { pressed: jump, more: [sign, side, crouch, lean, left, right, 0, 110] } })
          if (world.end !== null && leanAt !== null && at - leanAt > held + 480) break
        }
        assert.equal(world.end, 'done', 'a player can finish the real hello')
        assert.equal(pose.side, 0, 'the upright seat still has its original middle')
      })
    }
  }
}

const MARKS = Array.from({ length: 10 }, (_, i) => 2.4 + i * 7.1)
function longRun(makeMoves, height, arms, fps, seed) {
  const noise = jointNoise(seed)
  const distance = height < 1.45 ? 3.55 + (seed % 5) * 0.13 : 3.25 + (seed % 5) * 0.13
  const shots = frames(fps, 75, (t, make) => {
    const lap = Math.floor((t - MARKS[0]) / 7.1)
    const beat = t - (MARKS[lap] ?? MARKS[0])
    const way = lap % 2 === 0 ? 1 : -1
    const side = hold(beat, 4.0, 4.8, 0.33) * way
    const reach = hold(beat, 0.48, 0.81, 0.23)
    const base = make({
      height, distance, across: arms ? 0 : -side * height * 0.245,
      sway: 0.024 * Math.sin(t * 5 + seed),
      down: 0.53 * hold(beat, 2.0, 2.78, 0.22),
      feet: arms ? 0 : hop(beat, 0.35, 0.43, 0.40),
      seated: arms,
      left: -0.67 + reach * 1.48, right: -0.67 + reach * 1.48,
    })
    const shoulderY = (base[11][1] + base[12][1]) / 2
    const span = base[11][0] - base[12][0]
    const hips = [(base[11][0] + base[12][0]) / 2, shoulderY + 1.65 * span]
    const body = arms ? rollAround(base, -side * 32 * Math.PI / 180, hips) : base
    if (lap % 4 === 1 && beat > 0.49 && beat < 0.59 && arms) body[15][2] = 0.18
    const lost = lap % 4 === 2 && beat > 4.36 && beat < 4.56
    return { bodies: lost ? [] : noise([body]), run: true }
  }, { arms, makeMoves })

  const near = (start, end) => shots.filter(({ t }) => t >= start && t < end)
  let counted = 0
  let falseJumps = 0
  for (const shot of shots.filter(({ jump }) => jump)) {
    const mark = MARKS.find(t => shot.t >= t + 0.20 && shot.t < t + 0.85)
    if (!mark || shots.some(other => other.jump && other.t < shot.t && other.t >= mark + 0.20)) falseJumps++
    else counted++
  }
  const ducks = MARKS.filter(t => near(t + 2.05, t + 2.70).some(({ crouch }) => crouch >= 60)).length
  const sides = MARKS.filter((t, i) => near(t + 4.2, t + 4.7).some(({ side, sign }) =>
    sign !== SIGN.nobody && side * (i % 2 === 0 ? 1 : -1) >= 50)).length
  let falseDucks = 0
  let falseBefore = false
  for (const { t, crouch } of shots) {
    const beat = (t - MARKS[0]) % 7.1
    // The dip and landing of a jump belong to the jump, including the recovery on a slow device.
    const plausible = (beat > 1.66 && beat < 3.2) || (beat >= 0.05 && beat < 1.0)
    const falseNow = crouch >= 60 && !plausible
    if (falseNow && !falseBefore) falseDucks++
    falseBefore = falseNow
  }
  const neutralSide = readings => readings.reduce((sum, p) => sum + p.side, 0) / readings.length
  const original = neutralSide(near(1.1, 2.0))
  const moved = MARKS.some(t => Math.abs(neutralSide(near(t + 5.75, t + 6.45)) - original) > 27)
  return {
    made: MARKS.length * 3, seen: counted + ducks + sides, falseJumps, falseDucks,
    sidesMissed: MARKS.length - sides, nobody: shots.filter(({ sign }) => sign === SIGN.nobody).length,
    middleMoved: Number(moved),
  }
}

function longScore(makeMoves, height, arms, fps) {
  const sum = longRun(makeMoves, height, arms, fps, 1)
  for (let seed = 2; seed <= 10; seed++) {
    const run = longRun(makeMoves, height, arms, fps, seed)
    for (const key of Object.keys(sum)) sum[key] += run[key]
  }
  return sum
}

const longBefore = process.env.HAFA_LONG_BEFORE ? (await import(process.env.HAFA_LONG_BEFORE)).createMoves : null
const longReport = longBefore || process.env.HAFA_LONG_REPORT
if (longReport) {
  console.log('| Height | Moves | Looks/s | Version | Made | Seen | False jumps | False ducks | Sides missed | Nobody looks | Runs with a moved middle |')
  console.log('| ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
}
for (const height of [1.05, 1.30, 1.68]) for (const arms of [false, true]) for (const fps of [30, 60]) {
  const mode = arms ? 'arms' : 'jump'
  test(`noisy 75-second runs: ${height.toFixed(2)} m, ${mode}, ${fps} looks/s`, () => {
    const after = longScore(createMoves, height, arms, fps)
    const row = (label, result) => console.log(`| ${height.toFixed(2)} m | ${mode} | ${fps} | ${label} | ${Object.values(result).join(' | ')} |`)
    if (longBefore) row('Before', longScore(longBefore, height, arms, fps))
    if (longReport) row('After', after)
    assert.ok(after.seen / after.made >= 0.97, JSON.stringify(after))
    assert.equal(after.falseJumps, 0, JSON.stringify(after))
    assert.equal(after.falseDucks, 0, JSON.stringify(after))
    assert.equal(after.middleMoved, 0, JSON.stringify(after))
  })
}

test('a child can step during a short occlusion without moving the middle', () => {
  const poses = frames(60, 5, (t, make) => {
    const across = -0.38 * hold(t, 2.1, 3.1, 0.28)
    return { bodies: t > 1.1 && t < 2.05 ? [] : [make({ height: 1.05, distance: 3.85, across })], run: true }
  })
  assert.ok(poses.filter(({ t }) => t > 2.15 && t < 3).every(({ side, sign }) => side >= 55 && sign !== SIGN.nobody))
  assert.ok(poses.filter(({ t }) => t > 3.5).every(({ side }) => Math.abs(side) <= 6))
})

for (const [move, hipsDown, bend] of [['a forward squat', 0.53, 0.71], ['a crawl', 0.73, 0.43], ['a deep bow', 0.31, 0.47]]) {
  test(`${move} held for five seconds stays a duck`, () => {
    const poses = frames(30, 8, (t, make) => {
      const lower = hold(t, 1.4, 6.65, 0.26)
      const body = make({ down: lower * hipsDown })
      const hipY = body[23][1]
      for (const i of [0, 11, 12, 15, 16]) body[i][1] = hipY + (body[i][1] - hipY) * (1 - lower * (1 - bend))
      return { bodies: [body], run: true }
    })
    assert.ok(poses.filter(({ t }) => t > 1.65 && t < 6.55).every(({ crouch, jump }) => crouch >= 60 && !jump))
    assert.ok(poses.filter(({ t }) => t > 7.3).every(({ crouch, jump }) => crouch < 30 && !jump))
  })
}

test('a shorter upright player is learned despite loud individual looks at 60 Hz', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const noise = jointNoise(seed)
    const poses = frames(60, 7, (t, make, i) => {
      const body = make({ height: t < 1.65 ? 1.60 : 1.30, distance: 3.45 })
      if (i % 11 === 0 && t > 1.65) body[11][1] += 0.041
      return { bodies: noise([body]), run: true }
    })
    assert.ok(poses.filter(({ t }) => t > 3.8 && t < 6.5).filter(({ crouch }) => crouch < 60).length > 156, `seed ${seed}`)
    assert.ok(!poses.some(({ jump }) => jump), `seed ${seed} never jumped: ${poses.filter(p => p.jump).map(p => p.t)}`)
  }
})

test('a steadily cropped head still says step back with noisy looks at 60 Hz', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const noise = jointNoise(seed)
    const poses = frames(60, 3.8, (t, make) => {
      const body = make({ height: 1.05, distance: 3.75 })
      if (t > 1.6) body[0][1] = 0.036
      return { bodies: noise([body]) }
    })
    assert.equal(poses.at(-1).sign, SIGN.head, `seed ${seed}`)
  }
})

test('leaning 32 degrees either way in a chair moves sideways without ducking', () => {
  const noise = jointNoise(2)
  const poses = frames(60, 5.5, (t, make) => {
    const body = make({ height: 1.30, distance: 3.75, seated: true })
    const span = body[11][0] - body[12][0]
    const pivot = [(body[11][0] + body[12][0]) / 2, body[11][1] + 1.65 * span]
    const angle = (hold(t, 1.5, 2.5) - hold(t, 3.2, 4.5)) * Math.PI * 32 / 180
    return { bodies: noise([rollAround(body, angle, pivot)]), run: true }
  }, { arms: true })
  assert.ok(poses.some(({ side }) => side >= 55))
  assert.ok(poses.some(({ side }) => side <= -55))
  assert.ok(poses.every(({ crouch }) => crouch < 60))
})

test('a sibling of the same apparent size cannot take over on a known crossing', () => {
  const poses = frames(60, 3, (t, make) => {
    const active = make({ height: 1.3, distance: 2.9, left: 0.83 })
    const sibling = make({ height: 1.3, distance: 2.9, across: (t - 2) * 1.38, right: 0.83 })
    if (t > 1.96 && t < 2.24) return { bodies: [sibling] }
    return { bodies: t > 1.1 ? [sibling, active] : [active] }
  }, { arms: true })
  const hidden = poses.filter(({ t }) => t > 1.96 && t < 2.24)
  assert.ok(hidden.every(({ left, right }) => left >= 75 && right < 25))
  assert.ok(poses.filter(({ t }) => t > 2.24 && t < 2.55).every(({ left, right }) => left >= 75 && right < 25))
})

test('the dip into a jump can still show a duck before the feet lift', () => {
  const poses = frames(60, 3, (t, make) => ({
    bodies: [make({ down: 0.42 * hold(t, 1.18, 1.34, 0.06), feet: hop(t, 1.4, 0.48) })],
  }))
  assert.ok(poses.some(({ t, crouch }) => t < 1.4 && crouch >= 60))
  assert.equal(poses.filter(({ jump }) => jump).length, 1)
})

test('a whole child in the middle is the player, not an adult half in the picture beside the phone', () => {
  const child = person({ x: 0.375, size: 0.1 })
  const adult = person({ x: 0.07, size: 0.34, y: 0.65 })
  for (const rest of [false, true]) {
    const see = createMoves()
    let pose
    for (let at = 0; at < 800; at += 33) pose = see({ at, width: 0.75, bodies: [adult, child], rest })
    assert.equal(pose.sign, SIGN.good)
    assert.equal(pose.side, 0)
  }
  // Alone, the same adult is told what to do.
  assert.notEqual(camera({}, 0.75).watch(adult).at(-1).sign, SIGN.good)
})

test('one person that the model sees twice for a moment is never lost', () => {
  const poses = frames(30, 4, (t, make) => {
    const player = make({ down: t > 1.5 && t < 2.2 ? 0.4 : 0 })
    const twice = player.map(joint => joint && [joint[0] + 0.016, joint[1] + 0.004, joint[2]])
    return { bodies: t > 1.6 && t < 2.1 ? [player, twice] : [player] }
  })
  assert.ok(poses.filter(({ t }) => t > 1).every(({ sign }) => sign === SIGN.good))
})

test('whoever is alone and still in the same place stays the player when the shoulders look wider for a moment', () => {
  const { look, watch } = camera()
  watch(person())
  const wide = by => person().map((joint, i) => [11, 12].includes(i) ? [0.55 + (joint[0] - 0.55) * by, joint[1], 1] : joint)
  for (const by of [0.62, 0.62, 1, 1.5, 1]) assert.equal(look(wide(by)).sign, SIGN.good, String(by))
})

test('nobody far away takes over from a player whose foot is hidden for half a second', () => {
  for (const rest of [false, true]) {
    const see = createMoves()
    const speck = person({ x: 0.5, size: 0.04, y: 0.5 })
    const player = person({ size: 0.16 })
    const oneFoot = player.map((joint, i) => i === 28 ? [...joint.slice(0, 2), 0.1] : joint)
    for (let i = 0; i < 90; i++) {
      const pose = see({ at: i * 33, width: 1.1, bodies: [speck, i > 45 && i < 61 ? oneFoot : player], rest: rest && i > 30 })
      assert.notEqual(pose.sign, SIGN.nearer)
      assert.ok(Math.abs(pose.side) < 5)
    }
  }
})

test('an adult right in front of the camera does not hide a small child who is all in the picture', () => {
  const see = createMoves()
  const adult = person({ x: 0.375, size: 0.54, y: 0.9 })
  const child = person({ x: 0.375, size: 0.07, y: 0.6 })
  let pose
  for (let at = 0; at < 800; at += 33) pose = see({ at, width: 0.75, bodies: [adult, child] })
  assert.equal(pose.sign, SIGN.good)
})

test('somebody who walks slowly behind the player, or waits there, does not become the player', () => {
  for (const pace of [0.1, 0.16, 0.2, 0.3]) {
    const poses = frames(30, 8, (t, make) => {
      const across = (t - 4) * pace
      const player = make({ height: 1.3, distance: 3, left: 0.83 })
      const other = make({ height: 1.3, distance: 3, across, right: 0.83 })
      return { bodies: t > 4 && t < 4.25 ? [other] : t > 1 ? [other, player] : [player] }
    }, { arms: true })
    const wrong = poses.filter(({ t, left, right }) => t > 1 && t < 7.9 && (t < 3.99 || t > 4.26) && !(left >= 75 && right < 25)).map(({ t }) => t.toFixed(2))
    assert.deepEqual(wrong, [], `${pace} m/s`) // Both are in the very same place while one hides the other.
    assert.ok(poses.every(({ side }) => Math.abs(side) < 25), `${pace} m/s`)
  }
})


test('missing feet have their own calm sign and are fine when playing seated', () => {
  const body = person({ seated: true })
  const standing = camera()
  assert.equal(standing.look(body).sign, SIGN.good)
  assert.ok(standing.watch(body, 7).every(pose => pose.sign === SIGN.good))
  assert.equal(standing.watch(body).at(-1).sign, SIGN.feet)
  assert.equal(camera({ arms: true }).watch(body).at(-1).sign, SIGN.good)
})

test('an outline uses picture percentages in joint order and only follows the chosen player', () => {
  const body = person({ x: 0.75, seated: true })
  const second = person({ x: 0.2, seated: true, size: 0.09 })
  body[13] = [1.6, 0.4, 1]
  body[14] = [0.63, 0.44, 1]
  const rejected = []
  const { look } = camera({ arms: true, outline: true, rejected: reason => rejected.push(reason) }, 1.5)
  const found = look(body, second)
  assert.deepEqual(found.outline, outlineOf(body, 1.5))
  assert.deepEqual(found.outline.slice(0, 14), [50, 38, 55, 48, 45, 48, -1, -1, 42, 44, 57, 60, 43, 60])
  assert.deepEqual(found.outline.slice(14), Array(12).fill(-1))
  assert.deepEqual(rejected, ['Other body'])
  assert.equal(look().outline, undefined)
})

test('the same rejected shoulders are counted without changing who is followed', () => {
  const missing = []
  const turned = person()
  const shoulder = turned[11]
  turned[11] = turned[12]
  turned[12] = shoulder
  const reasons = []
  const { look } = camera({ rejected: reason => reasons.push(reason) })
  assert.equal(look(missing, turned).sign, SIGN.nobody)
  assert.deepEqual(reasons, ['No shoulders', 'Facing away'])
  assert.equal(look(person()).sign, SIGN.good)
})

test('a lone turned player gets a hint after 300 ms, with no moves', () => {
  const away = person()
  const shoulder = away[11]
  away[11] = away[12]
  away[12] = shoulder
  const run = camera({ outline: true })
  assert.ok(run.watch(away, 10).every(pose => pose.sign === SIGN.nobody))
  const { outline, ...still } = run.look(away)
  assert.deepEqual(still, { sign: SIGN.turned, side: 0, crouch: 0, lean: 0, left: 0, right: 0, jump: false })
  assert.equal(outline.length, 26)
  assert.equal(run.look(away, person()).sign, SIGN.good)
})

test('a narrow profile can ask for a turn, but a speck or a missing shoulder cannot', () => {
  const profile = person()
  profile[11] = [0.55, 0.48, 1]
  profile[12] = [0.54, 0.48, 1]
  assert.equal(camera().watch(profile).at(-1).sign, SIGN.turned)
  const far = person({ size: 0.02 })
  assert.equal(camera().watch(far).at(-1).sign, SIGN.nobody)
  profile[11][2] = 0.2
  assert.equal(camera().watch(profile).at(-1).sign, SIGN.nobody)
})

test('two players start on their own halves and keep their places while crossing', () => {
  const see = createBodyMoves({ people: 2, arms: false })
  const get = (x, a, size) => person({ x, size, left: a ? 0.7 : -0.7, right: a ? -0.7 : 0.7 })
  let at = 0
  const look = bodies => see({ at: at += 40, width: 1.1, bodies })
  let out = look([get(0.275, false, 0.16), get(0.825, true, 0.2)])
  assert.deepEqual(out.map(pose => pose.side), [0, 0])
  for (let i = 1; i <= 35; i++) {
    const a = get(0.825 - i * 0.014, true, 0.2)
    const b = get(0.275 + i * 0.014, false, 0.16)
    const extra = person({ x: 0.11, size: 0.08, left: 0.8, right: 0.8 })
    out = look(i % 2 ? [b, extra, a] : [a, b, extra])
    if (Math.abs(a[0][0] - b[0][0]) > 0.055) {
      assert.ok(out[0].left >= 75 && out[0].right <= 25, 'A keeps their left arm at look ' + i)
      assert.ok(out[1].right >= 75 && out[1].left <= 25, 'B keeps their right arm at look ' + i)
    }
  }
  assert.ok(out[0].side > 80 && out[1].side < -80)
})

test('an empty tracked half is held for 1.2 seconds before a different player can claim it', () => {
  const see = createBodyMoves({ people: 2, arms: false })
  const a = person({ x: 0.825, size: 0.21 })
  const b = person({ x: 0.275, size: 0.17 })
  const newA = person({ x: 0.96, size: 0.1 })
  const sample = (at, bodies) => see({ at, width: 1.1, bodies })
  assert.deepEqual(sample(0, [b, a]).map(pose => pose.side), [0, 0])
  for (let at = 40; at < 1_200; at += 40) assert.equal(sample(at, [b, newA])[0].sign, SIGN.nobody)
  const seen = sample(1_200, [b, newA])
  assert.notEqual(seen[0].sign, SIGN.nobody)
  assert.equal(seen[1].side, 0)
})


test('seated body games send side from the picture or half so the game can take off the seat', () => {
  const one = createBodyMoves({ arms: true, people: 1 })
  assert.ok(one({ at: 0, width: 1.1, meet: true, bodies: [person({ x: 0.78, seated: true })] })[0].side <= -90)
  for (let i = 1; i <= 20; i++) {
    const pose = one({ at: i * 40, width: 1.1, meet: true, bodies: [person({ x: 0.78 - i * 0.0115, seated: true })] })[0]
    if (i === 20) assert.equal(pose.side, 0)
  }
  const two = createBodyMoves({ arms: true, people: 2 })
  const poses = two({ at: 0, width: 1.1, meet: true, bodies: [person({ x: 0.88, seated: true }), person({ x: 0.20, seated: true })] })
  assert.ok(poses[0].side < -25 && poses[1].side > 35)
})

test('two players entering through the same half swap only after standing apart in the hello', () => {
  for (const meet of [true, false]) {
    const see = createBodyMoves({ arms: false, people: 2 })
    let at = 0
    function look(x, other) {
      return see({ at: at += 40, width: 1.1, meet, bodies: [person({ x }), ...(other ? [person({ x: other })] : [])] })
    }
    look(0.825)
    for (let i = 1; i <= 40; i++) look(0.825 - i * 0.01375)
    for (let i = 0; i < 18; i++) {
      const [a, b] = look(0.275, 0.825)
      assert.ok(a.side >= 90 && b.side <= -90, 'less than 0.7 s keeps the original places')
    }
    const [a, b] = look(0.275, 0.825)
    if (meet) assert.deepEqual([a.side, b.side], [0, 0])
    else assert.ok(a.side >= 90 && b.side <= -90, 'play always keeps the original places')
  }
})

test('one body detected twice does not fill the other place', () => {
  const see = createBodyMoves({ arms: false, people: 2 })
  for (let at = 0; at < 1_200; at += 40) {
    const looks = see({ at, width: 1.1, bodies: [person({ x: 0.57 }), person({ x: 0.53 })] })
    assert.notEqual(looks[0].sign, SIGN.nobody)
    assert.equal(looks[1].sign, SIGN.nobody)
  }
})
