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
  assert.equal(camera().watch(person({ size: 0.04, y: 0.58 })).at(-1).sign, SIGN.nearer)
  assert.equal(camera().watch(person({ size: 0.22, y: 0.35 })).at(-1).sign, SIGN.back)
  const clipped = person({ x: 0.13, seated: true })
  clipped[12] = [-0.01, 0.45, 0.2]
  assert.equal(camera({ arms: true }).watch(clipped).at(-1).sign, SIGN.middle)
  assert.equal(camera().watch(person({ x: 0.1 })).at(-1).sign, SIGN.middle)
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
  assert.deepEqual(jumps, [2560, 4659, 6727, 8827, 10928, 13060, 15151, 17248, 19349])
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
  assert.equal(poses.at(-1).sign, SIGN.back)
})

test('a child swaying the whole time learns a centre before the first side step', () => {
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
  assert.ok(down.every(({ crouch }) => crouch >= 60))
  assert.ok(watch(person()).every(({ crouch, jump }) => crouch < 18 && !jump))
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
    const next = make({ height: 1.31, across: 0.06, left: 0.75, right: 0.75 })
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
  const { look, watch } = camera({ arms: true })
  watch(person({ seated: true }))
  const bow = person({ seated: true })
  bow[0][1] += 0.18 * 0.33
  for (const i of [11, 12, 15, 16]) bow[i][1] += 0.07 * 0.33
  assert.ok(look(bow).crouch >= 60)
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
