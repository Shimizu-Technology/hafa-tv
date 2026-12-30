import assert from 'node:assert/strict'
import test from 'node:test'
import { follow, newCrowd, placeOf } from '../../body/people.mjs'
import { createBodyMoves } from '../../camera/moves.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { tremble } from '../crab/bench.test.mjs'
import { newSwing, pose } from './swing.mjs'

const WIDTH = 1.33
const FPS = [6, 10, 15, 30]
// Last cohort held back until the detector passed the first two.
const SEEDS = [173, 118_903, 514_369]
const TRIALS = 16
const clamp = n => Math.max(0, Math.min(1, n))
const ease = n => (1 - Math.cos(Math.PI * clamp(n))) / 2
const radians = degrees => degrees * Math.PI / 180

// Arms have separate shoulder and elbow angles. Yaw makes them travel diagonally or across the body.
// Lengths are fractions of shoulder-to-hip distance. Each attempt also varies speed, proportion and viewpoint.
const swings = {
  lunge: { dip: 0.10, step: 0.15 },
  overhead: { end: 133, pace: 0.78 },
  pendulum: { start: -34, end: 83, flex: 12 },
  child: { height: 1.08, start: -15, end: 124, flex: 53, yaw: -32, pace: 0.78, dip: 0.04 },
  across: { yaw: -52, end: 88, flex: 26 },
  chair: { seated: true, start: -12, end: 80 },
  thigh: { seated: true, start: 26, startFlex: 38, end: 87, flex: 20 },
  armrest: { seated: true, start: 15, startFlex: 66, end: 95, flex: 35 },
  bent: { start: -3, startFlex: 62, end: 72, flex: 52 },
  short: { arm: 1.02, end: 79, flex: 34 },
}

function bowler(seed, handed, seated, pattern) {
  const random = mulberry32(seed)
  const vary = (base, range) => base + (random() - 0.5) * 2 * range
  const height = vary(pattern.height ?? 1.62, 0.15)
  const torso = height * 0.32
  const shoulder = height * (seated ? 0.58 : 0.82)
  const lens = vary(0.74, 0.11)
  const depth = vary(seated ? 2.22 : 2.48, 0.38)
  const cameraHeight = vary(seated ? 0.88 : 1.05, 0.15)
  const angle = radians(vary(0, 15))
  const start = radians(vary(pattern.start ?? -22, 7))
  const finish = radians(vary(pattern.end ?? 91, 12))
  const flex = radians(vary(pattern.flex ?? 30, 11))
  const startFlex = radians(vary(pattern.startFlex ?? 11, 8))
  const across = radians(vary(pattern.yaw ?? 7, 15))
  const length = torso * vary(pattern.arm ?? 1.25, 0.10)
  const swingAt = vary(1400, 120)
  const duration = vary(595 * (pattern.pace ?? 1), 145)
  const holdAt = 2400
  return (time, motion) => {
    const progress = motion === 'throw' ? ease((time - swingAt) / duration) : 0
    const hungUp = motion === 'up'
    const walking = motion === 'out' || motion === 'in'
    const depart = walking ? clamp((time - 1000) / 1450) : 0
    const stride = depart > 0 && depart < 1 ? Math.sin(depart * Math.PI * 7) : 0
    const travel = motion === 'passer' ? (time - 1500) * 0.001 : motion === 'in' ? -1.6 : 0
    const dip = (pattern.dip ?? 0) * Math.sin(progress * Math.PI * 0.86)
    const lean = motion === 'aim' ? ease((time - holdAt) / 800) : 0
    const joints = []
    const put = (id, x, y, z = 0) => {
      const inPicture = x * Math.cos(angle) - z * Math.sin(angle)
      const away = depth + (pattern.step ?? 0) * -progress - z * Math.cos(angle) - x * Math.sin(angle)
      joints[id] = [
        WIDTH / 2 + (inPicture + lean * (id <= 16 ? 0.16 : 0.045) + travel + depart * 1.6) * lens / away,
        0.49 + (cameraHeight - y) * lens / away,
        1,
      ]
    }
    put(0, 0, shoulder + torso * 0.48 - dip)
    for (const [side, joint] of [[1, 11], [-1, 12]]) {
      const moving = side === handed
      const sx = side * torso * 0.35
      const sy = shoulder - dip
      const upper = hungUp && moving ? 1.65 : moving ? start + (finish - start) * progress + stride * 0.40 : -0.09 - stride * 0.40
      const bend = moving ? startFlex + (flex - startFlex) * progress : 0.13
      const yaw = moving ? across * Math.min(1, 0.2 + 1.35 * progress) : 0.09
      const arm = (theta, size) => [side * Math.sin(theta) * Math.sin(yaw) * size, -Math.cos(theta) * size, Math.sin(theta) * Math.cos(yaw) * size]
      const [ex, ey, ez] = arm(upper, length * 0.53)
      const [wx, wy, wz] = arm(upper + bend, length * 0.47)
      put(joint, sx, sy)
      put(joint + 2, sx + ex, sy + ey, ez)
      put(joint + 4, sx + ex + wx, sy + ey + wy, ez + wz)
      put(joint + 12, side * torso * 0.24, sy - torso)
      put(joint + 14, side * torso * 0.25, sy - torso * (seated ? 1.03 : 1.84), seated ? torso * 0.84 : side * stride * torso * 0.3)
      put(joint + 16, side * torso * 0.27, sy - torso * (seated ? 1.66 : 2.52) + dip, seated ? torso * 0.82 : side * stride * torso * 0.75)
    }
    return joints
  }
}

function trial({ seed, fps, handed, seated, pattern, motion = 'throw', noise = 1 }) {
  const draw = bowler(seed, handed, pattern.seated ?? seated, pattern)
  const passer = motion === 'passer' && bowler(seed + 18, -handed, false, { height: 1.24 })
  const see = createBodyMoves({ arms: true, people: 1 })
  const crowd = newCrowd({ by: 'camera', sit: true, count: 1 })
  const gesture = newSwing()
  const delay = seed % 2 ? 250 : 500
  let phase = 'settle'
  let phaseAt = 0
  let n = 0
  let latest
  let arrivedAt
  let next = seed % 37
  let shot = false
  let aim = 0
  for (let tick = 0; tick < 150; tick++) {
    const time = tick * 1000 / 30
    if (next + delay <= time) {
      const frameAt = next
      next += 1000 / fps
      const picture = n++
      if ((picture + seed) % 10 !== 2) {
        const body = draw(frameAt, motion === 'throw' && frameAt >= 2500 ? 'aim' : motion)
        const people = passer && frameAt > 800 && frameAt < 2420 ? [passer(frameAt, 'passer'), body] : [body]
        const [{ sign, side, crouch, lean, left, right, jump, outline = [] }] = see({ at: frameAt, width: WIDTH, bodies: people })
        const empty = Array(26).fill(-1)
        latest = [2, delay, WIDTH * 100, sign, side, crouch, lean, left, right, Number(jump),
          ...(outline.length ? outline : empty), 4, 0, 0, 0, 0, 0, 0, ...empty]
        tremble(latest, { picture: picture * 3 + seed % 1000, times: noise, torso: 16 })
        arrivedAt = frameAt + delay
      }
    }
    follow(crowd, latest && { more: latest, moreMs: time - arrivedAt }, time, phase === 'settle')
    const place = placeOf(crowd, crowd.people[0], time)
    const result = pose(gesture, place, time, phaseAt, phase)
    if (result?.settle || result?.ready || result?.power !== undefined) {
      shot ||= result.power !== undefined
      phase = result.ready ? 'aim' : 'settle'
      phaseAt = time - delay
      if (!result.ready) Object.assign(gesture, newSwing())
    }
    if (phase === 'aim' && time > 3450) aim = Math.max(aim, Math.abs(gesture.aim))
  }
  return { shot, aim }
}

test('room camera recognizes projected swings on either side at all four frame rates', t => {
  const rows = []
  const failures = []
  for (const [name, pattern] of Object.entries(swings)) {
    const rates = []
    for (const fps of FPS) {
      const proportions = []
      for (const seedSet of SEEDS) for (const handed of [-1, 1]) for (const seated of [false, true]) {
        if (pattern.seated && !seated) continue
        const results = Array.from({ length: TRIALS }, (_, i) =>
          trial({ seed: seedSet + i * 1117, fps, handed, seated, pattern }))
        const hits = results.filter(r => r.shot).length
        proportions.push(hits / TRIALS)
        if (hits / TRIALS < (fps === 6 ? 0.80 : 0.90)) failures.push(`${name} ${fps}fps ${seedSet} ${handed} ${seated}: ${hits}/${TRIALS}`)
        const aiming = results.filter(r => r.aim > 0.12).length
        if (aiming < TRIALS * 0.75) failures.push(`${name} ${fps}fps ${seedSet} ${handed} ${seated}: ${aiming}/${TRIALS} able to aim`)
      }
      rates.push(Math.round(100 * Math.min(...proportions)))
    }
    rows.push([name, ...rates].join(' | '))
  }
  t.diagnostic(['Lowest percentage across all seed sets, hands and postures', 'motion | 6 fps | 10 fps | 15 fps | 30 fps', ...rows].join('\n'))
  assert.equal(failures.length, 0, failures.slice(0, 70).join('\n'))
})

test('a still, raised or walking arm and someone passing do not roll', () => {
  for (const motion of ['still', 'up', 'out', 'in', 'passer']) for (const fps of FPS) for (const handed of [-1, 1]) {
    for (let i = 0; i < TRIALS; i++) {
      const found = trial({ seed: 8716 + i * 1877, fps, handed, seated: i % 2 === 0, pattern: {}, motion, noise: 1.5 })
      assert.equal(found.shot, false, `${motion}, ${fps} fps, ${i}, side ${handed}`)
    }
  }
})
