import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { mulberry32 } from '../../test-helpers.mjs'
import * as rules from './rules.mjs'

const recorded = JSON.parse(readFileSync(new URL('../../camera/recorded.json', import.meta.url)))
// Shoulder noise during a quiet part of an existing outline fixture. No image or identifying data enters this test.
const noise = recorded.lunges.slice(0, 14).map(([, points]) => [points[0] - 644, points[1] - 512])

const people = [
  { name: 'short child', upper: 0.25, wide: 0.104, reach: 0.72, react: 820, depth: 1.6, slow: 1 },
  { name: 'seated senior', upper: 0.34, wide: 0.18, reach: 0.63, react: 1160, depth: 2.05, slow: 1.32, seat: true },
  { name: 'one arm in a sling', upper: 0.31, wide: 0.16, reach: 0.64, react: 1080, depth: 1.85, slow: 1.15, seat: true, one: true },
  { name: 'one wrist out of view', upper: 0.35, wide: 0.19, reach: 0.68, react: 720, depth: 2.28, slow: 0.91, one: true },
  { name: 'adult reaching forward', upper: 0.37, wide: 0.18, reach: 1, react: 620, depth: 1.97, slow: 0.86 },
]
const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const ease = x => { const p = clamp(x, 0, 1); return p * p * (3 - 2 * p) }

function pose(person, trick, ms, rng, i, still = false, times = 1, motion = null) {
  const { upper, wide, reach, depth, slow, one, seat } = person
  const t = (ms - person.react - 300) / slow // They see the TV 300 ms late.
  const pulse = still ? 0 : ease(t / 540) * (1 - ease((t - 1600) / 480))
  const swing = Math.sin(Math.max(0, t) / 420) * pulse
  const sway = motion?.sway
    ? motion.sway * reach * Math.sin(Math.max(0, t) / 510) * (1 - ease((t - 1800) / 600))
    : trick === 2 ? 0.135 * reach * swing : 0
  const p = (x, y, z = 0) => [x + sway, y, z]
  const joints = [p(0, -upper * 0.5, -0.031), p(-wide, 0), p(wide, 0), null, null, null, null,
    p(-wide * 0.66, upper), p(wide * 0.66, upper), seat ? null : p(-wide * 0.78, upper + 0.20), seat ? null : p(wide * 0.78, upper + 0.20),
    seat ? null : p(-wide * 0.8, upper + 0.42), seat ? null : p(wide * 0.8, upper + 0.42)]
  for (let j = 0; j < 2; j++) {
    if (j && one) continue
    const side = j ? 1 : -1
    let x = wide + (seat ? 0.059 : 0.088)
    let y = seat ? upper * 0.78 : upper * 0.91
    let z = seat ? -0.19 : -0.08
    if (!motion && trick === 0 && !one) {
      x += (0.023 - x) * pulse
      y -= (y + upper * (i % 2 ? 0.74 : -0.35)) * pulse
      z -= 0.13 * pulse
    } else if (!motion && (trick === 0 || trick === 1 || trick === 5)) {
      y -= 0.14 * reach * pulse
      x += 0.045 * reach * pulse
      z -= 0.08 * pulse
    } else if (!motion && trick === 7) {
      x += 0.16 * reach * pulse
      y -= 0.04 * reach * pulse
      z -= 0.22 * pulse
    } else if (!motion && trick !== 2) {
      x += 0.16 * reach * swing
      y -= 0.095 * reach * pulse
      z -= 0.16 * pulse
    }
    if (motion?.arm) [x, y, z] = motion.arm({ x, y, z, t, j, wide, upper, reach })
    joints[3 + j] = p(side * (wide + 0.042 + (x - wide) * 0.24), upper * 0.47, z * 0.39)
    joints[5 + j] = p(side * x, y, z)
  }
  const project = (point, j) => {
    if (!point) return [-1, -1]
    const [x, y, z] = point
    const [nx, ny] = noise[(i + j * 5) % noise.length]
    const tremble = Math.sin(ms / 83 + j * 0.9)
    return [
      clamp(Math.round(50 - 77 * x / (depth + z) + times * (nx / 10 + tremble * 0.8 + (rng() - 0.5) * 0.7)), 0, 100),
      clamp(Math.round(34 + 116 * y / (depth + z) + times * (ny / 10 + tremble * 0.8 + (rng() - 0.5) * 0.7)), 0, 100),
    ]
  }
  const raised = [0, 1].map(i => {
    const wrist = joints[5 + i], shoulder = joints[1 + i]
    return wrist ? Math.round(50 + 100 * Math.atan2(shoulder[1] - wrist[1], Math.abs(shoulder[0] - wrist[0])) / Math.PI) : 0
  })
  return [2, 260 + i % 5 * 13, 133, 0, Math.round(sway * 215), 0, 0, ...raised, 0, ...joints.flatMap(project), 4, 0, 0, 0, 0, 0, 0, ...Array(26).fill(-1)]
}

function tryOne(person, fx, rate, seed, still = false, times = 1, motion = null) {
  const player = { id: 'p1', connected: true, away: false, colorSlot: 0, little: false }
  const args = { seats: [player], random: mulberry32(seed), options: { people: 'one' }, now: 0 }
  const { state } = rules.start(args)
  const world = rules.world({ ...state, step: 'play', camera: 'p1', on: true }, args)
  const index = world.round.order.indexOf(fx)
  ;[world.round.order[0], world.round.order[index]] = [world.round.order[index], world.round.order[0]]
  const span = 1000 / rate
  let next = 0, n = 0, more, moreMs, reacted = null
  for (let ticks = 0; ticks < (still ? 380 : 240); ticks++) {
    const time = ticks * 1000 / 30
    if (time >= next) {
      more = pose(person, fx, world.clock * 1000 / 30, args.random, n++, still, times, motion)
      next = n * span
      moreMs = 0
    } else moreMs += 1000 / 30
    rules.step(world, { p1: { more, moreMs, pressed: false } }, args.random)
    const [{ costume, charge }] = world.round.track
    if (reacted === null && (fx === 0 ? costume > 0 : charge >= 10)) reacted = world.clock * 1000 / 30 - person.react - 300
  }
  return motion ? reacted : world.round.each[0]
}

test('brief, natural movements register with a slow display at 6, 12 and 30 looks/s', t => {
  for (const fps of [6, 12, 30]) {
    const failed = []
    let tries = 0
    for (const who of people) {
      for (const seed of [3109, 9817, 27329]) {
        for (const [fx, trick] of rules.TRICKS.entries()) {
          tries += 1
          if (!tryOne(who, fx, fps, seed)) failed.push(`${who.name} / ${trick} / ${seed}`)
        }
      }
    }
    t.diagnostic(`${fps} looks/s: ${tries - failed.length}/${tries} moves earned a giggle`)
    if (failed.length) t.diagnostic(failed.join(', '))
    assert.ok(failed.length <= tries * (fps === 6 ? 0.2 : 0.1), failed.join('\n'))
  }
})


test('standing or sitting in the 3D fixtures scores nothing at 1.5× tracking jitter', () => {
  for (const who of people) for (const fps of [6, 12, 30]) {
    for (const [fx, trick] of rules.TRICKS.entries()) {
      assert.equal(tryOne(who, fx, fps, 773, true, 1.5), 0, `${who.name}, ${fps} looks/s, ${trick}`)
    }
  }
})

// Hands can carry over from the last booth. Each profile changes depth, reach, body size and tempo.
const cast = [...people, { name: 'fast tall adult', upper: 0.42, wide: 0.21, reach: 1.1, react: 560, depth: 2.3, slow: 0.73 },
  { name: 'far seated adult', upper: 0.38, wide: 0.19, reach: 0.8, react: 1020, depth: 2.82, slow: 1.19, seat: true }]
const beats = ['overhead clap', 'chest clap', 'belly clap', 'wave beside head', 'high wave', 'small wave', 'lift', 'sway', 'small sway', 'sweep']

function choreography(beat, up, seed) {
  if (beat === 'sway' || beat === 'small sway') return {
    sway: beat === 'sway' ? 0.16 : 0.095,
    arm: ({ x, y, z, j, upper }) => [x, up && j === 0 ? -upper * 0.10 : y, z],
  }
  const random = mulberry32(seed)
  const tempo = 0.9 + random() * 0.2
  const arcSize = 0.94 + random() * 0.12
  const initialSide = random() < 0.5 ? 1 : -1
  const clap = beat.endsWith('clap')
  return { arm({ x, y, z, t: elapsed, j, wide, upper, reach }) {
    const t = elapsed / tempo
    if (up && (j === 0 || clap)) {
      const lower = beat === 'lift' && seed % 2 === 0 ? ease(t / 340) : 0
      x += 0.04 * (1 - lower)
      y += (-upper * 0.10 - y) * (1 - lower)
    }
    const pulse = ease(t / 510) * (1 - ease((t - 1240) / 400))
    if (clap) {
      const level = { 'overhead clap': -0.84, 'chest clap': 0.24, 'belly clap': 0.75 }[beat]
      return [x + (0.016 - x) * pulse, y + (upper * level - y) * pulse, z - 0.14 * pulse]
    }
    if (j) return [x, y, z]
    if (beat === 'lift') {
      const lift = ease((t - (up && seed % 2 === 0 ? 340 : 0)) / 510) * (1 - ease((t - 1480) / 400))
      return [x + 0.055 * lift, y - 0.29 * reach * lift, z - 0.075 * lift]
    }
    const level = { 'wave beside head': -0.23, 'high wave': -0.75, 'small wave': 0.45, sweep: 0.35 }[beat]
    const wave = Math.sin(Math.max(0, t) / 127) * initialSide
    const arc = (beat === 'small wave' ? 0.083 : beat === 'sweep' ? 0.21 : 0.145) * reach * arcSize
    const hold = ease(t / 430) * (1 - ease((t - 1880) / 430))
    return [x + (wide + 0.082 - x + arc * wave) * hold,
      y + (upper * (beat === 'small wave' && up ? 0.10 : level) - y + arc * 0.25 * wave) * hold, z - 0.084 * hold]
  } }
}

test('claps, waves and quick visible reactions with hands down or already raised', t => {
  const misses = []
  for (const [i, beat] of beats.entries()) {
    const fx = i < 6 ? 0 : i === 6 ? 1 : i < 9 ? 2 : 3
    for (const up of [false, true]) {
      const times = []
      let tries = 0
      for (const who of cast) {
        if (who.one && beat.endsWith('clap')) continue
        for (const rate of [8, 24]) for (const seed of [7133, 21928, 46811, 91054, 198367, 375614]) {
          tries++
          const ms = tryOne(who, fx, rate, seed, false, 1, choreography(beat, up, seed))
          if (ms !== null) times.push(Math.max(0, ms))
        }
      }
      times.sort((a, b) => a - b)
      const median = Math.round(times[Math.floor(times.length / 2)])
      t.diagnostic(`${beat}, ${up ? 'raised' : 'down'}: ${times.length}/${tries}, median ${median} ms`)
      if (times.length < tries * (beat === 'small sway' ? 0.7 : 0.9) || i >= 6 && median > 1100) {
        misses.push(`${beat}, raised=${up}: ${times.length}/${tries}, ${median} ms`)
      }
    }
  }
  assert.deepEqual(misses, [])
})
