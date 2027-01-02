// Pip moves. Poses are written as plain numbers and blended by weight; springs and hanging chains add what follows after:
// ears, tuft, scarf, tail, coat hem, bag and the lantern. Legs are solved backwards from the feet, so a foot on the boards stays there.
import { AdditiveBlending, Color, Euler, Group, Mesh, PlaneGeometry, Quaternion, ShaderMaterial, SkinnedMesh, Vector3, Vector4 } from './three.js'
import { makeSkeleton, placeOf } from './pip-body.js'
import { FACES, pipPaint } from './pip-paint.js'
import { light, paint } from './light.js'
import { Mold, clamp, mix, rgb, rod, smooth, turned, box } from './mold.js'

const TAU = Math.PI * 2
const LEG = [0.23, 0.23]

// A pose: feet [x out, y, z, toe down] in the space of the runner, arms as directions of upper and lower arm.
const P = values => ({ hip: [0, 0, 0], hipTurn: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], head: [0, 0, 0],
  footL: [0.108, 0.10, 0, 0], footR: [0.108, 0.10, 0, 0], armL: [0.55, -0.8, 0.05], foreL: [0.35, -0.75, 0.45], armR: [0.55, -0.8, 0.05], foreR: [0.35, -0.75, 0.45],
  ears: [0, 0, 0, 0], tail: [0, 0], ...values })
const KEYS = Object.keys(P({}))
function blend(into, pose, w) {
  if (w <= 0.0005) return
  for (const key of KEYS) for (let i = 0; i < into[key].length; i++) into[key][i] += (pose[key][i] - into[key][i]) * w
}
// Somebody has stepped into the ring: a hop and a big wave.
const HELLO = P({ hip: [0, 0.02, 0], hipTurn: [-0.04, 0.10, 0.06], spine: [-0.06, 0, 0.10], chest: [-0.08, 0, 0.08], head: [-0.08, 0, 0.16], footL: [0.15, 0.10, 0.03, 0], footR: [0.15, 0.10, -0.02, 0],
  armL: [0.93, 0.34, -0.12], foreL: [0.52, 0.85, -0.06], armR: [0.66, -0.50, 0.42], foreR: [0.42, 0.30, 0.82], ears: [0.35, 0.25, 0.35, 0.25], tail: [0.9, 0.4] })
const keyed = (keys, t) => { // Catmull-Rom through [time, ...values].
  let i = 0
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++
  const a = keys[Math.max(0, i - 1)], b = keys[i], c = keys[i + 1], d = keys[Math.min(keys.length - 1, i + 2)]
  const f = clamp((t - b[0]) / (c[0] - b[0]))
  return b.slice(1).map((v, k) => {
    const m0 = (c[k + 1] - a[k + 1]) / (c[0] - a[0] || 1) * (c[0] - b[0]), m1 = (d[k + 1] - v) / (d[0] - b[0] || 1) * (c[0] - b[0])
    const f2 = f * f, f3 = f2 * f
    return (2 * f3 - 3 * f2 + 1) * v + (f3 - 2 * f2 + f) * m0 + (3 * f2 - 2 * f3) * c[k + 1] + (f3 - f2) * m1
  })
}

const SWING = [ // share of the swing, z, height, toe down: off the board, kick up behind, knee through, reach, touch.
  [0, -0.25, 0.135, 0.55], [0.14, -0.43, 0.27, 1.25], [0.33, -0.36, 0.47, 1.75], [0.50, -0.06, 0.48, 1.25],
  [0.66, 0.22, 0.42, 0.50], [0.82, 0.40, 0.30, -0.05], [0.93, 0.36, 0.17, -0.26], [1, 0.25, 0.10, -0.06],
]
const STANCE = 0.50
export const stepsPerSecond = speed => 4.3 + 0.16 * clamp(speed - 11, -6, 9)
function foot(phase, duty) {
  const p = ((phase % 1) + 1) % 1
  if (p < duty) return [0.108, 0.10, STANCE * (0.5 - p / duty), 0]
  const [z, y, toe] = keyed(SWING, (p - duty) / (1 - duty))
  return [0.108, y, z, toe]
}

function running(phase, speed) {
  const duty = clamp(STANCE / (speed / (stepsPerSecond(speed) / 2)), 0.06, 0.32), fast = clamp((speed - 11) / 8)
  const s = Math.cos(TAU * (phase - duty * 0.4)), late = Math.cos(TAU * (phase - duty * 0.4 - 0.06)), bob = Math.cos(TAU * 2 * (phase - duty * 0.5))
  return P({
    hip: [0.018 * Math.sin(TAU * phase), -0.050 - 0.048 * bob, 0.02],
    hipTurn: [0.17 + 0.06 * fast, -0.24 * s, 0.07 * Math.sin(TAU * phase)],
    spine: [0.15 + 0.07 * fast + 0.03 * bob, 0.14 * s, -0.05 * Math.sin(TAU * phase)], chest: [0.12 + 0.05 * fast, 0.36 * late, -0.05 * Math.sin(TAU * phase)],
    head: [-0.36 - 0.14 * fast - 0.05 * Math.cos(TAU * 2 * (phase - duty * 0.5) - 0.9), -0.20 * late, 0.05 * Math.sin(TAU * phase)],
    footL: foot(phase, duty), footR: foot(phase + 0.5, duty),
    armL: [0.50, -0.72, -0.12 - 0.72 * late], foreL: [late < 0 ? 0.02 : 0.30, 0.20 - 0.50 * late, 0.72 - 0.25 * late],
    armR: [0.78, -0.55, 0.02 + 0.30 * late], foreR: [0.58, 0.10 + 0.14 * late, 0.72],
    ears: [-0.62 - 0.22 * fast, 0.10, -0.62 - 0.22 * fast, 0.10], tail: [0.42 + 0.14 * bob, 1.9 + 0.40 * late],
  })
}

const LEAP = P({ hip: [0, 0.02, 0.02], hipTurn: [0.10, -0.25, 0], spine: [0.12, 0.10, 0], chest: [0.02, 0.25, 0], head: [-0.30, -0.1, 0],
  footL: [0.10, 0.50, 0.33, 0.25], footR: [0.12, 0.38, -0.42, 1.55], armL: [0.62, 0.55, 0.42], foreL: [0.35, 0.85, 0.35], armR: [0.85, 0.28, 0.22], foreR: [0.42, 0.85, 0.20],
  ears: [-0.95, 0.10, -0.95, 0.10], tail: [-0.55, 0] })
const FLOAT = P({ hip: [0, 0.03, 0], hipTurn: [0.05, 0, 0], spine: [0.10, 0, 0], chest: [0.05, 0, 0], head: [-0.15, 0, 0],
  footL: [0.14, 0.44, 0.20, 0.35], footR: [0.14, 0.44, -0.08, 0.95], armL: [0.95, 0.35, 0.05], foreL: [0.8, 0.55, 0.15], armR: [0.95, 0.30, 0.10], foreR: [0.62, 0.72, 0.18],
  ears: [-0.25, 0.25, -0.25, 0.25], tail: [0.2, 0] })
const REACH = P({ hip: [0, -0.01, -0.03], hipTurn: [-0.04, 0, 0], spine: [0.04, 0, 0], chest: [0.05, 0, 0], head: [0.02, 0, 0],
  footL: [0.14, 0.17, 0.24, -0.25], footR: [0.14, 0.15, 0.06, -0.05], armL: [0.98, 0.20, -0.10], foreL: [0.85, 0.45, 0.10], armR: [0.95, 0.18, 0.0], foreR: [0.70, 0.55, 0.15],
  ears: [0.30, 0.30, 0.30, 0.30], tail: [0.75, 0] })
const LANDED = P({ hip: [0, -0.20, 0.0], hipTurn: [0.24, 0, 0], spine: [0.22, 0, 0], chest: [0.14, 0, 0], head: [-0.36, 0, 0],
  footL: [0.17, 0.10, 0.14, 0], footR: [0.17, 0.10, -0.10, 0.1], armL: [0.80, -0.45, -0.25], foreL: [0.75, -0.3, 0.35], armR: [0.85, -0.38, -0.15], foreR: [0.72, -0.2, 0.4],
  ears: [-0.15, 0.2, -0.15, 0.2], tail: [0.4, 0] })
const SLIDE = P({ hip: [-0.03, -0.345, -0.05], hipTurn: [0.34, 0.30, 0.06], spine: [0.34, 0.05, 0], chest: [0.36, -0.10, 0.02], head: [-0.62, -0.20, -0.05],
  footL: [0.15, 0.10, 0.37, -0.10], footR: [0.20, 0.13, -0.30, 1.0], armL: [0.72, -0.60, -0.38], foreL: [0.66, -0.72, -0.18], armR: [0.70, -0.20, 0.62], foreR: [0.45, 0.05, 0.9],
  ears: [-1.35, -0.05, -1.35, -0.05], tail: [0.15, 2.1] })
const FLARE = P({ hip: [0, 0.0, 0.02], hipTurn: [0.0, 0, 0], spine: [-0.10, 0, 0], chest: [-0.16, 0, 0], head: [-0.30, 0, 0],
  armL: [0.42, 0.90, 0.08], foreL: [0.16, 0.98, 0.10], armR: [0.40, 0.90, 0.10], foreR: [0.10, 0.99, 0.12], ears: [0.05, -0.05, 0.05, -0.05], tail: [0.7, 0] })
const KNOCKED = P({ hip: [0, -0.05, -0.16], hipTurn: [-0.28, 0.25, 0.10], spine: [-0.24, 0, 0.08], chest: [-0.20, 0.15, 0.10], head: [0.42, 0.10, 0.12],
  footL: [0.16, 0.34, 0.40, -0.45], footR: [0.16, 0.10, -0.02, 0], armL: [0.80, 0.35, 0.55], foreL: [0.45, 0.50, 0.75], armR: [0.90, 0.30, 0.40], foreR: [0.70, 0.60, 0.40],
  ears: [0.75, 0.35, 0.75, 0.35], tail: [0.8, 0.5] })
// Something is in the way and it isn't settled yet: shoulder and both paws against it, and on.
const BRACE = P({ hip: [0, -0.07, -0.07], hipTurn: [0.34, 0.16, 0], spine: [0.26, 0.10, 0], chest: [0.16, 0.10, 0], head: [-0.34, 0.34, 0.16],
  footL: [0, 0, 0, 0], footR: [0, 0, 0, 0], armL: [0.42, 0.10, 0.90], foreL: [0.10, 0.42, 0.90], armR: [0.46, 0.02, 0.88], foreR: [0.10, 0.34, 0.94],
  ears: [-0.95, 0.35, -0.95, 0.35], tail: [0.95, 0.3] })
const TRIP = P({ hip: [0, -0.15, 0.12], hipTurn: [0.48, -0.20, -0.10], spine: [0.32, 0, -0.06], chest: [0.20, 0, -0.05], head: [-0.62, 0, -0.05],
  footL: [0.15, 0.10, 0.36, 0], footR: [0.17, 0.26, -0.36, 1.1], armL: [0.92, 0.30, -0.30], foreL: [0.9, 0.35, 0.1], armR: [0.88, 0.10, 0.45], foreR: [0.65, -0.1, 0.75],
  ears: [-0.4, 0.4, -0.4, 0.4], tail: [-0.3, -0.5] })
const LOST = P({ hip: [0, -0.475, -0.05], hipTurn: [-0.02, 0, 0], spine: [0.24, 0, 0], chest: [0.28, 0, 0], head: [0.34, 0.12, 0.06],
  footL: [0.19, 0.115, 0.36, -0.55], footR: [0.20, 0.115, 0.33, -0.65], armL: [0.42, -0.86, 0.30], foreL: [0.10, -0.62, 0.75], armR: [0.72, -0.70, 0.12], foreR: [0.62, -0.60, 0.42],
  ears: [-0.10, 1.10, -0.22, 1.0], tail: [-0.5, 0.9] })

// Waiting: breathes, shifts from one leg to the other, and every now and then something else is worth a look: the lights to the left, the lantern, the sea, and always you again.
function idling(time) {
  const breath = Math.sin(time * 2.1), sway = Math.sin(time * 1.05), t = time % 12.4, during = (from, to) => smooth(from, from + 0.38, t) * (1 - smooth(to - 0.42, to, t))
  const left = during(3.0, 4.9), lampward = during(6.2, 8.3), right = during(9.7, 11.3), bounce = during(8.5, 9.5) * Math.abs(Math.sin(t * Math.PI * 2.2))
  return P({ hip: [0.030 * sway, -0.012 + 0.010 * breath - 0.035 * bounce, 0], hipTurn: [0, 0.08 * sway + 0.10 * left - 0.10 * right, 0.05 * sway], spine: [-0.02 + 0.015 * breath, 0, -0.05 * sway], chest: [-0.02 + 0.02 * breath, 0.05 * sway + 0.16 * left - 0.14 * right - 0.12 * lampward, -0.02 * sway],
    head: [0.02 - 0.03 * breath - 0.16 * left + 0.12 * lampward - 0.10 * right, 0.06 * Math.sin(time * 0.7) + 0.66 * left - 0.60 * right - 0.34 * lampward, 0.06 * Math.sin(time * 0.9 + 1) + 0.14 * lampward], footL: [0.125, 0.10, 0.03, 0], footR: [0.125, 0.10, -0.02, 0],
    armL: [0.52, -0.84, 0.10 + 0.03 * breath], foreL: [0.25, -0.70, 0.62], armR: [0.66, -0.58 + 0.34 * lampward, 0.42], foreR: [0.42, 0.20 + 0.40 * lampward, 0.82],
    ears: [0.04 - 0.20 * left, 0.05 + 0.02 * breath, 0.04 - 0.24 * right, 0.05 + 0.02 * breath], tail: [0.55, 0.55 * Math.sin(time * 2.4)] })
}

// The dance at the finish, 120 beats a minute. Arms go out wide and a little back, never in front of the face.
const WIDE = { armL: [0.86, 0.50, -0.10], foreL: [0.50, 0.86, -0.02], armR: [0.86, 0.50, -0.10], foreR: [0.50, 0.86, -0.02] }
const JUMP = P({ ...WIDE, hip: [0, 0.03, 0], hipTurn: [-0.10, 0, 0], spine: [-0.10, 0, 0], chest: [-0.12, 0, 0], head: [-0.06, 0, 0], footL: [0.24, 0.36, -0.20, 1.0], footR: [0.24, 0.36, -0.20, 1.0], ears: [0.3, 0.4, 0.3, 0.4], tail: [0.9, 0.3] })
const CROUCH = P({ hip: [0, -0.17, 0], hipTurn: [0.20, 0, 0], spine: [0.10, 0, 0], chest: [0.08, 0, 0], head: [-0.26, 0, 0], footL: [0.17, 0.10, 0.04, 0], footR: [0.17, 0.10, -0.02, 0], armL: [0.80, -0.60, -0.30], foreL: [0.62, -0.45, 0.2], armR: [0.80, -0.60, -0.30], foreR: [0.62, -0.45, 0.2], ears: [-0.3, 0.3, -0.3, 0.3], tail: [0.5, 0] })
const lifted = (k, x) => [x, 0.10 + 0.24 * Math.max(0, k) ** 1.4, 0.03 + 0.13 * Math.max(0, k), -0.25 * Math.max(0, k)]
const MOVES = [
  // Two jumps for joy, both arms high.
  [2, t => { const b = t % 1, air = Math.sin(Math.PI * clamp((b - 0.20) / 0.62)), pose = P({}); blend(pose, CROUCH, 1); blend(pose, JUMP, smooth(0.14, 0.30, b) * (1 - smooth(0.78, 0.92, b))); return { hop: 0.46 * air, pose, turn: 0 } }],
  // From foot to foot, both arms wave the same way.
  [2, t => { const side = Math.sin(t * TAU), hop = Math.abs(Math.cos(t * TAU)); return { hop: 0.11 * hop, turn: 0.22 * side, pose: P({ hip: [0.09 * side, -0.05 + 0.04 * hop, 0], hipTurn: [0, 0, 0.20 * side], spine: [-0.04, 0, -0.18 * side], chest: [-0.06, 0, -0.15 * side], head: [-0.03, 0, 0.24 * side],
    footL: lifted(-side, 0.15), footR: lifted(side, 0.15), armL: [0.80, 0.25 + 0.45 * side, -0.05], foreL: [0.45 + 0.45 * side, 0.85, 0], armR: [0.80, 0.25 - 0.45 * side, -0.05], foreR: [0.45 - 0.45 * side, 0.85, 0], ears: [0.1, 0.3 + 0.3 * side, 0.1, 0.3 - 0.3 * side], tail: [0.9, 1.2 * side] }) } }],
  // Once round on tiptoe, arms out like wings.
  [1, t => { const k = smooth(0, 1, t), lift = Math.sin(Math.PI * t); return { hop: 0.20 * lift, turn: TAU * k, pose: P({ hip: [0, 0.02, 0], spine: [-0.06, 0, 0], chest: [-0.06, 0, 0], head: [-0.04, 0.2 * lift, 0], footL: [0.09, 0.14, 0.02, 0.5], footR: [0.12, 0.14 + 0.28 * lift, -0.16, 1.2], armL: [0.98, 0.15, -0.05], foreL: [0.90, 0.42, 0], armR: [0.98, 0.15, -0.05], foreR: [0.90, 0.42, 0], ears: [0, 0.5 + 0.5 * lift, 0, 0.5 + 0.5 * lift], tail: [0.9, -1.2 * lift] }) } }],
  // One paw on the hip, the other points at the tower and down again, twice on each side.
  [3, t => { const beat = t * 2, turned = smooth(1.35, 1.65, t), down = 0.5 - 0.5 * Math.cos(beat * TAU), pop = Math.abs(Math.sin(beat * Math.PI)), high = { arm: [0.86, 0.72 - 1.05 * down, -0.08], fore: [0.62 - 0.55 * down, 0.80 - 1.0 * down, 0.02 + 0.35 * down] }, hip = { arm: [0.92, -0.42, -0.22], fore: [-0.42, -0.72, 0.42] }
    const way = 1 - 2 * turned, both = (a, b, k) => a.map((v, i) => mix(v, b[i], k)); return { hop: 0.035 * pop, turn: -0.20 * way, pose: P({ hip: [-0.07 * way, -0.07 + 0.05 * pop, 0], hipTurn: [0, 0, -0.16 * way], spine: [-0.03, 0, 0.12 * way], chest: [-0.06, 0, 0.14 * way], head: [-0.04 + 0.10 * down, 0.10 * way, -0.16 * way], footL: [0.19, 0.10, 0.06, 0], footR: [0.19, 0.10, 0.02, 0],
      armL: both(high.arm, hip.arm, turned), foreL: both(high.fore, hip.fore, turned), armR: both(hip.arm, high.arm, turned), foreR: both(hip.fore, high.fore, turned), ears: [0.1 - 0.3 * pop, 0.25, 0.1 - 0.3 * pop, 0.25], tail: [0.9, 1.0 * Math.sin(beat * Math.PI)] }) } }],
]
const ROUND = MOVES.reduce((sum, one) => sum + one[0], 0)
function dancing(time) {
  let t = time % ROUND, i = 0
  while (t >= MOVES[i][0]) { t -= MOVES[i][0]; i++ }
  const now = MOVES[i][1](t), left = MOVES[i][0] - t
  if (left < 0.16) { const next = MOVES[(i + 1) % MOVES.length][1](0), k = smooth(0.16, 0, left); blend(now.pose, next.pose, k); now.hop = mix(now.hop, next.hop, k); now.turn = now.turn > 3 ? now.turn : mix(now.turn, next.turn, k) }
  return now
}

class Spring {
  constructor(value = 0) { this.v = value; this.d = 0 }
  to(goal, hertz, damp, dt) {
    const w = TAU * hertz
    this.d += (w * w * (goal - this.v) - 2 * damp * w * this.d) * dt
    this.v += this.d * dt
    return this.v
  }
}

const v1 = new Vector3(), v2 = new Vector3(), v3 = new Vector3(), q1 = new Quaternion(), q2 = new Quaternion(), q3 = new Quaternion(), e1 = new Euler()
const DOWN_ARM = { L: [new Vector3(0.14, -0.125, 0).normalize(), new Vector3(0.125, -0.115, 0).normalize()] }
DOWN_ARM.R = DOWN_ARM.L.map(one => new Vector3(-one.x, one.y, one.z))

export function makeLantern() {
  const mold = new Mold(), dark = rgb('#3a2530'), brass = rgb('#d08a3a')
  mold.add(turned([[0.02, -0.300], [0.066, -0.298], [0.074, -0.285], [0.070, -0.268], [0.056, -0.262]], 14), dark)
  mold.add(turned([[0.056, -0.120], [0.084, -0.122], [0.088, -0.112], [0.060, -0.080], [0.030, -0.058], [0.020, -0.040], [0.0, -0.036]], 14), dark)
  for (let i = 0; i < 4; i++) { const a = (i + 0.5) * Math.PI / 2; mold.add(rod([[Math.cos(a) * 0.060, -0.268, Math.sin(a) * 0.060], [Math.cos(a) * 0.066, -0.19, Math.sin(a) * 0.066], [Math.cos(a) * 0.060, -0.118, Math.sin(a) * 0.060]], 0.0075, 6, 6), brass) }
  const ring = []
  for (let i = 0; i <= 12; i++) { const a = i / 12 * TAU; ring.push([Math.sin(a) * 0.024, -0.020 + Math.cos(a) * 0.024, 0]) }
  mold.add(rod(ring, 0.0065, 6, 16), brass)
  void box
  const group = new Group(), frame = new Mesh(mold.pour(), paint({ gloss: 0.35, key: 'lantern' }))
  frame.castShadow = true
  const glassMold = new Mold()
  glassMold.add(turned([[0.0, -0.264], [0.048, -0.262], [0.058, -0.235], [0.060, -0.19], [0.056, -0.140], [0.046, -0.120]], 14), (p) => { const k = 1 - Math.abs(p[1] + 0.20) * 9; return [1, mix(0.50, 0.80, clamp(k)), mix(0.12, 0.42, clamp(k))] })
  const glass = new Mesh(glassMold.pour(), paint({ emit: 2.4, rim: 0, key: 'glass' }))
  const halo = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uBright: { value: 1 }, uTint: { value: new Color('#ff9a3c') } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; vec4 c = modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ); float s = length( modelMatrix[ 0 ].xyz ); c.xy += position.xy * s; c.z += 0.10; gl_Position = projectionMatrix * c; }',
    fragmentShader: 'varying vec2 vUv; uniform float uBright; uniform vec3 uTint; void main(){ float d = length( vUv ); float g = pow( max( 1.0 - d, 0.0 ), 2.6 ); gl_FragColor = vec4( uTint * g * uBright, 1.0 ); }' }))
  halo.position.y = -0.195
  halo.scale.setScalar(1.15)
  halo.renderOrder = 5
  group.add(frame, glass, halo)
  return { group, glass, halo }
}

// A chain of points that hang, blow and drag behind. Places are in metres beside the runner, not in the world that flies past.
class Chain {
  constructor(count, step) { this.step = step; this.p = Array.from({ length: count }, () => new Vector3()); this.o = this.p.map(one => one.clone()); this.fresh = true }
  move(anchor, way, dt, { pull, wind, drag, balls, stiff = 0, goals = null }) {
    if (this.fresh) { this.p.forEach((p, i) => { p.copy(anchor).addScaledVector(way, this.step * i); this.o[i].copy(p) }); this.fresh = false }
    this.p[0].copy(anchor)
    for (let i = 1; i < this.p.length; i++) {
      const p = this.p[i], o = this.o[i]
      v1.subVectors(p, o).divideScalar(dt)
      o.copy(p)
      const k = 1 - Math.exp(-drag * dt)
      v1.x += (wind(i, 0) - v1.x) * k; v1.y += (wind(i, 1) - v1.y) * k - pull * dt; v1.z += (wind(i, 2) - v1.z) * k
      p.addScaledVector(v1, dt)
      if (goals) p.lerp(goals[i], 1 - Math.exp(-stiff * dt))
    }
    for (let pass = 0; pass < 5; pass++) for (let i = 1; i < this.p.length; i++) {
      const a = this.p[i - 1], b = this.p[i]
      v1.subVectors(b, a)
      const l = v1.length() || 1e-6, off = (l - this.step) / l
      if (i === 1) b.addScaledVector(v1, -off)
      else { a.addScaledVector(v1, off * 0.4); b.addScaledVector(v1, -off * 0.6) }
      if (balls) for (const [c, r] of balls) { v2.subVectors(b, c); const d = v2.length(); if (d < r) b.copy(c).addScaledVector(v2, r / (d || 1)) }
    }
    this.p[0].copy(anchor)
  }
}

export class Pip {
  constructor(which, body) {
    const { bones, root, skeleton } = makeSkeleton()
    this.bones = bones
    this.which = which
    this.group = new Group() // Place on the boards and the lean into a turn.
    this.turner = new Group() // Which way Pip looks.
    this.squash = new Group()
    this.mesh = new SkinnedMesh(body, pipPaint(which))
    this.mesh.castShadow = this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    this.mesh.add(root)
    this.mesh.bind(skeleton)
    this.squash.add(this.mesh); this.turner.add(this.squash); this.group.add(this.turner)
    this.lantern = makeLantern()
    this.group.add(this.lantern.group)
    this.face = this.mesh.material.userData.uniforms; this.lampLight = new Vector4(0, -99, 0, 0)
    this.reset()
  }

  reset() {
    this.phase = 0.1; this.time = 0; this.left = 0
    this.look = Math.PI; this.looking = new Spring(Math.PI)
    this.s = Object.fromEntries(['force', 'brace', 'lean', 'slide', 'arms', 'squash', 'speed', 'earLx', 'earRx', 'earLz', 'earRz', 'tipL', 'tipR', 'tuftX', 'tuftZ', 'bag', 'bagZ', 'bow', 'air'].map(name => [name, new Spring()]))
    this.hem = Array.from({ length: 8 }, () => new Spring(0.05))
    this.long = new Chain(7, 0.15); this.short = new Chain(6, 0.14); this.tail = new Chain(6, 0.135)
    this.swing = { p: new Vector3(), v: new Vector3(), fresh: true }
    this.last = { x: 0, hop: 0, vx: 0, vy: 0 }
    this.air = false; this.blink = 1.3; this.expression = 'calm'; this.mood = null; this.moodAt = 0
    this.feet = [new Vector3(), new Vector3()]; this.footDown = [false, false]; this.events = []
    this.hit = 9
  }

  // now: { x, deck, hop, speed, tuck, knock (ms since a hit), arms, mood: run | ready | lost | delivered, pose, face, bright }
  update(now, dt) {
    this.events.length = 0
    if (dt <= 0) dt = 1e-4
    const pieces = Math.min(8, Math.max(1, Math.ceil(dt / 0.0085)))
    const before = { ...this.last }
    for (let i = 1; i <= pieces; i++) {
      const t = i / pieces
      this.step({ ...now, x: mix(before.x, now.x, t), hop: mix(before.hop, now.hop, t) }, dt / pieces, i === pieces)
    }
  }

  step(now, dt, show) {
    const s = this.s, last = this.last
    if (this.mood !== now.mood) { this.from = this.mood; this.mood = now.mood; this.moodAt = 0 }
    this.time += dt; this.moodAt += dt
    const vx = clamp((now.x - last.x) / dt, -14, 14), vy = clamp((now.hop - last.hop) / dt, -14, 14)
    last.ax = (vx - last.vx) / dt; last.vx = mix(last.vx, vx, 1 - Math.exp(-dt * 60)); last.vy = mix(last.vy, vy, 1 - Math.exp(-dt * 70))
    last.x = now.x; last.hop = now.hop
    const speed = now.speed, active = now.mood === 'run'
    this.phase += speed * dt / (speed / (stepsPerSecond(speed) / 2) || 1) * (active ? 1 : 0)

    // --- The pose.
    const knock = now.knock / 1000, force = s.force.to((now.hurt ?? now.knock) < 850 ? 1 : 0.55, 9, 1, dt) // A scrape makes Pip stumble, a hit throws Pip.
    const pose = P({})
    const go = running(this.phase, Math.max(speed, 6))
    const still = now.mood === 'ready' ? idling(this.time + this.which * 5.1) : null
    const dance = now.mood === 'delivered' ? dancing(this.moodAt) : null
    blend(pose, active || !still ? go : still, 1)
    if (now.pose) blend(pose, P(now.pose), 1) // A game that says itself how Pip stands.
    if (still && now.crouch > 0) blend(pose, CROUCH, now.crouch) // On your marks.
    if (active && this.from === 'ready' && this.moodAt < 0.2) blend(pose, CROUCH, 1 - smooth(0, 0.2, this.moodAt))
    if (still && now.hello < 2.2) { // Greeted for two seconds, then it waits on.
      const on = smooth(0, 0.16, now.hello) * (1 - smooth(1.65, 2.2, now.hello)), beat = Math.sin(now.hello * 15)
      blend(pose, HELLO, on); pose.foreL[0] += 0.50 * beat * on; pose.head[2] += 0.05 * beat * on; pose.tail[1] += 0.7 * beat * on
    }
    if (dance) blend(pose, dance.pose, smooth(0, 0.22, this.moodAt))
    if (now.mood === 'lost') blend(pose, LOST, smooth(0.0, 0.55, this.moodAt))

    const air = now.hop > 0.03, up = clamp(last.vy / 4.5, -1, 1)
    if (air && !this.air) s.squash.d -= 2.6 // Stretch off the boards.
    if (!air && this.air) { s.squash.d += 7.5; this.landed = this.time; this.events.push('land') }
    this.air = air
    const flying = smooth(0.02, 0.30, now.hop)
    if (flying > 0 && active) {
      const rise = smooth(0.05, 0.75, up), fall = smooth(0.05, 0.75, -up)
      const leap = P({})
      blend(leap, FLOAT, 1); blend(leap, LEAP, rise); blend(leap, REACH, fall)
      blend(pose, leap, flying)
    }
    const since = this.time - (this.landed ?? -9)
    if (active && !air && since < 0.26) blend(pose, LANDED, 0.85 * Math.sin(Math.PI * smooth(0, 0.26, since + 0.05)))
    const low = clamp(s.slide.to(active ? now.tuck : 0, 4.6, 0.82, dt), 0, 1.06)
    if (low > 0.001) {
      const shake = Math.sin(this.time * 41) * 0.006 * low, slide = { ...SLIDE, hip: [SLIDE.hip[0], SLIDE.hip[1] + shake, SLIDE.hip[2]] }
      blend(pose, slide, smooth(0, 0.96, low))
    }
    const arms = clamp(s.arms.to(now.arms ? 1 : 0, 3.6, 0.62, dt), 0, 1.12)
    if (arms > 0.01) for (const key of ['armL', 'foreL', 'armR', 'foreR', 'chest', 'spine', 'head', 'ears', 'tail']) for (let i = 0; i < pose[key].length; i++) pose[key][i] = mix(pose[key][i], FLARE[key][i], arms)
    const brace = clamp(s.brace.to(now.brace && active ? 1 : 0, now.brace ? 9 : 5, 0.7, dt), 0, 1.08)
    if (brace > 0.01) for (const key in BRACE) if (!key.startsWith('foot')) for (let i = 0; i < pose[key].length; i++) pose[key][i] = mix(pose[key][i], BRACE[key][i], brace * (air ? 0.5 : 0.9))
    if (knock < 0.85 && active) {
      const back = knock < 0.30 ? smooth(-0.03, 0.10, knock) * (1 - smooth(0.20, 0.30, knock) * 0.0) : 0
      const first = smooth(-0.02, 0.09, knock) * (1 - smooth(0.24, 0.40, knock)), then = smooth(0.24, 0.40, knock) * (1 - smooth(0.56, 0.85, knock))
      void back
      blend(pose, KNOCKED, first * force); blend(pose, TRIP, then * force)
      const flail = Math.sin(knock * 30) * (first + then) * force
      pose.armL[1] += 0.55 * flail; pose.armR[1] -= 0.45 * flail; pose.armL[2] += 0.4 * Math.cos(knock * 30) * (first + then)
    }

    // --- Sideways: the body goes first, the feet catch up.
    const lean = s.lean.to(active ? clamp(last.vx / 9.5, -1, 1) : 0, 4.2, 0.55, dt)
    pose.head[1] += -lean * 0.42; pose.head[2] += lean * -0.30
    pose.hipTurn[1] += -lean * 0.32; pose.chest[2] += lean * 0.24
    const wide = Math.abs(lean)
    pose.footL[0] += wide * 0.07 + lean * 0.13; pose.footR[0] += wide * 0.07 - lean * 0.13
    if (wide > 0.05) for (const [key, k] of [['armL', lean], ['armR', -lean]]) { pose[key][0] += 0.5 * wide; pose[key][1] += 0.65 * Math.max(0, k) }

    const squash = clamp(s.squash.to(0, 3.4, 0.42, dt), -0.16, 0.24)
    pose.hip[1] -= Math.max(0, squash) * 0.35

    const b = this.bones
    const euler = (bone, [x, y, z]) => bone.quaternion.setFromEuler(e1.set(x, y, z, 'YXZ'))
    b.hips.position.set(pose.hip[0], 0.60 + pose.hip[1], pose.hip[2])
    euler(b.hips, pose.hipTurn); euler(b.spine, pose.spine); euler(b.chest, pose.chest)
    euler(b.neck, [pose.head[0] * 0.35, pose.head[1] * 0.35, pose.head[2] * 0.35]); euler(b.head, [pose.head[0] * 0.65, pose.head[1] * 0.65, pose.head[2] * 0.65])
    for (const [side, k] of [['L', 1], ['R', -1]]) {
      v1.fromArray(pose[`arm${side}`]); v1.x *= k; v1.normalize()
      b[`arm${side}`].quaternion.setFromUnitVectors(DOWN_ARM[side][0], v1)
      v2.fromArray(pose[`fore${side}`]); v2.x *= k; v2.normalize()
      v2.applyQuaternion(q1.copy(b[`arm${side}`].quaternion).invert())
      b[`fore${side}`].quaternion.setFromUnitVectors(DOWN_ARM[side][1], v2)
      this.leg(side, k, pose[`foot${side}`])
    }

    // --- What follows after. Everything here answers to how the body moves, a little late.
    const jolt = clamp(-last.vy * 0.085, -0.5, 0.75), side = clamp(last.vx * 0.05, -0.5, 0.5)
    const buzz = active && !air ? Math.cos(TAU * 2 * this.phase - 1.1) * 0.10 * clamp(speed / 12) * (1 - low) : 0
    const twitch = now.mood === 'ready' && this.time % 3.1 < 0.14 ? 0.35 : 0
    const earL = s.earLx.to(pose.ears[0] + jolt + buzz, 4.2, 0.28, dt), earR = s.earRx.to(pose.ears[2] + jolt + buzz * 0.8 + twitch, 3.8, 0.28, dt)
    const outL = s.earLz.to(pose.ears[1] + side, 3.6, 0.3, dt), outR = s.earRz.to(pose.ears[3] - side, 3.4, 0.3, dt)
    euler(b.earL, [earL, 0, -outL]); euler(b.earR, [earR, 0, outR])
    euler(b.tipL, [s.tipL.to(earL * 0.55 - s.earLx.d * 0.018, 4.6, 0.25, dt), 0, -outL * 0.5]); euler(b.tipR, [s.tipR.to(earR * 0.55 - s.earRx.d * 0.018, 4.3, 0.25, dt), 0, outR * 0.5])
    euler(b.tuft, [s.tuftX.to(-0.5 * clamp(speed / 14) * (active ? 1 : 0) + jolt * 1.3 + buzz * 2, 4, 0.22, dt), 0, s.tuftZ.to(side * 1.3, 4, 0.22, dt)])
    euler(b.bag, [s.bag.to(0.06 + Math.max(0, jolt) * 0.55 + (active ? buzz * 0.9 : 0) + low * 0.12, 4.4, 0.25, dt), 0, s.bagZ.to(side * 0.6, 3.5, 0.3, dt)])
    const wind = active ? speed : 0
    this.hem.forEach((spring, i) => {
      const a = i * Math.PI / 4, behind = Math.max(0, -Math.cos(a)), ahead = Math.max(0, Math.cos(a)), lr = Math.sin(a)
      const knee = Math.max(pose.footL[2] * Math.max(0, lr + 0.5), pose.footR[2] * Math.max(0, -lr + 0.5)), heel = Math.max(-pose.footL[2] * Math.max(0, lr + 0.5), -pose.footR[2] * Math.max(0, -lr + 0.5))
      const flap = wind * 0.006 * Math.sin(this.time * 19 - i * 1.9)
      const goal = 0.05 + ahead * clamp(knee * 1.0, 0, 0.42) + behind * (0.022 * wind * 0.85 + clamp(heel * 0.55, 0, 0.24)) + Math.max(0, jolt) * 0.85 - Math.max(0, -jolt) * 0.25 + Math.max(0, squash) * 1.8 + flap + low * (0.18 + 0.15 * behind) - side * lr * -0.6
      const out = spring.to(clamp(goal, -0.05, 0.95), 5.2, 0.34, dt)
      b[`hem${i}`].quaternion.setFromAxisAngle(v1.set(-Math.cos(a), 0, Math.sin(a)), out)
    })

    // --- Place, turn, squash.
    const turned2 = now.mood === 'run' ? Math.PI : now.mood === 'delivered' ? Math.PI * 2 + 0.30 : now.mood === 'lost' ? 0.55 : now.facing ?? 0.35
    const wantLook = now.look ?? turned2
    this.looking.to(wantLook, now.mood === 'run' ? 6 : 1.9, 0.72, dt)
    if (this.snapLook) { this.looking.v = wantLook; this.looking.d = 0; this.snapLook = false }
    this.turner.rotation.y = this.looking.v + (dance?.turn ?? 0)
    this.group.position.set(now.x, now.deck + now.hop + (dance ? dance.hop * (now.spring ?? 1) * smooth(0, 0.3, this.moodAt) : 0), 0)
    this.group.rotation.z = -lean * 0.30
    this.squash.scale.set(1 + squash * 0.42, 1 - squash * 0.72, 1 + squash * 0.42)
    this.group.updateMatrixWorld(true)
    this.hanging(now, pose, dt, wind, low)
    if (show) this.expressions(now, dt)
  }

  leg(side, k, [x, y, z, toe]) {
    const b = this.bones, hips = b.hips
    const thigh = b[`thigh${side}`], shin = b[`shin${side}`], foot = b[`foot${side}`]
    const from = v1.copy(thigh.position).applyQuaternion(hips.quaternion).add(hips.position)
    const to = v2.set(x * k, y, z).sub(from)
    const [a, c] = LEG, l = clamp(to.length(), 0.10, a + c - 0.002)
    to.normalize()
    const bend = Math.acos(clamp((a * a + l * l - c * c) / (2 * a * l), -1, 1))
    // The knee points ahead and a little out.
    const pole = v3.set(0.16 * k, 0.25, 1).addScaledVector(to, -v3.dot(to)).normalize()
    const knee = pole.clone().multiplyScalar(Math.sin(bend)).addScaledVector(to, Math.cos(bend))
    const ankle = to.clone().multiplyScalar(l).addScaledVector(knee, -a).normalize()
    const rest = new Vector3(0.005 * k, -0.23, 0).normalize(), rest2 = new Vector3(0.003 * k, -0.23, -0.005).normalize()
    const inverse = q1.copy(hips.quaternion).invert()
    thigh.quaternion.setFromUnitVectors(rest, knee.applyQuaternion(inverse))
    const inner = q2.copy(hips.quaternion).multiply(thigh.quaternion)
    shin.quaternion.setFromUnitVectors(rest2, ankle.applyQuaternion(q3.copy(inner).invert()))
    inner.multiply(shin.quaternion)
    foot.quaternion.copy(inner.invert()).multiply(q3.setFromEuler(e1.set(toe, 0.10 * k, 0, 'YXZ')))
  }

  hanging(now, pose, dt, wind, low) {
    const b = this.bones, world = name => b[name].getWorldPosition(new Vector3()), t = this.time
    const still = wind < 1, hips = world('hips'), chest = world('chest')
    const back = new Vector3(0, 0, -1).applyQuaternion(b.chest.getWorldQuaternion(new Quaternion()))
    const body = [[chest.clone().add(new Vector3(0, -0.05, 0)).addScaledVector(back, 0.10), 0.245], [hips.clone().addScaledVector(back, 0.04), 0.31]]
    const air = wind * 0.50, blow = (this.blow ?? 0) * (1 + 0.35 * Math.sin(t * 2.3) + 0.2 * Math.sin(t * 5.1)) // The storm pulls everything loose to the left and back.
    for (const [name, chain, seed] of [['long', this.long, 0], ['short', this.short, 2.1]]) {
      const anchor = world(`${name}0`)
      chain.move(anchor, back, dt, { pull: still ? 8 : 6.5, drag: still ? 2.5 : 8.5, balls: body, wind: (i, axis) => axis === 2
        ? air + blow * 3 : axis === 1 ? blow * (1.6 + 2.2 * Math.sin(t * 21 - i * 1.3 + seed)) + (still ? 0 : 1.7 + 1.9 * Math.sin(t * 13 - i * 1.0 + seed) * (0.35 + i * 0.13)) : -blow * 7.5 + (still ? 0.25 * Math.sin(t * 1.9 + seed) : (seed ? 1.1 : -0.9) + 1.0 * Math.sin(t * 9 - i * 0.9 + seed * 2) * (0.35 + i * 0.16)) })
      this.pointBones(name, chain)
    }
    // The tail keeps its own curve, and drags behind it.
    const q = b.hips.getWorldQuaternion(new Quaternion()), lift = pose.tail[0], wag = pose.tail[1]
    const goals = [world('tail0')]
    let heading = still ? 0.10 : 0.12, turnBy = 0
    for (let i = 1; i < 6; i++) {
      heading += (still ? 0.28 : 0.10) + lift * 0.30; turnBy += wag * (0.10 + 0.07 * i) * (Math.abs(turnBy) < 1.35 ? 1 : 0.15) + (still ? 0 : 0.10 * Math.sin(t * 9 - i * 0.9))
      v1.set(Math.sin(turnBy), Math.sin(heading) * Math.cos(turnBy), -Math.cos(heading) * Math.cos(turnBy)).applyQuaternion(q)
      if (low > 0.3) v1.y = Math.max(v1.y, 0.02)
      goals.push(goals[i - 1].clone().addScaledVector(v1.normalize(), 0.135))
    }
    this.tail.move(goals[0], v1, dt, { pull: 2.5, drag: 5, wind: (i, axis) => axis === 2 ? wind * 0.20 : 0, stiff: 17, goals })
    this.pointBones('tail', this.tail)
    b.tail0.scale.setScalar(1.0)

    // The lantern hangs from the closed paw.
    const hand = b.handR.localToWorld(new Vector3(-0.052, -0.062, 0.020)), s = this.swing
    if (s.fresh) { s.p.copy(hand).y -= 0.2; s.v.set(0, 0, 0); s.fresh = false }
    s.v.y -= 21 * dt
    s.v.z += wind * 0.50 * dt; s.v.x -= blow * 7 * dt
    s.v.multiplyScalar(Math.exp(-dt * 2.6))
    const old = s.p.clone()
    s.p.addScaledVector(s.v, dt)
    v1.subVectors(s.p, hand).normalize().multiplyScalar(0.20)
    if (v1.y > 0.02) v1.y = 0.02
    s.p.copy(hand).add(v1)
    s.v.subVectors(s.p, old).divideScalar(dt).clampLength(0, 7)
    const lamp = this.lantern.group
    lamp.parent.worldToLocal(lamp.position.copy(hand))
    v1.normalize()
    lamp.quaternion.setFromUnitVectors(v2.set(0, -1, 0), v1).premultiply(q1.copy(lamp.parent.getWorldQuaternion(q2)).invert())
    lamp.updateMatrixWorld(true)
    this.lampAt = lamp.localToWorld(new Vector3(0, -0.19, 0))
    for (const [i, side] of ['L', 'R'].entries()) {
      const foot = b[`foot${side}`].localToWorld(new Vector3(0, -0.09, 0.05))
      const down = foot.y < now.deck + 0.045
      if (down && !this.footDown[i] && now.mood === 'run' && now.hop < 0.03 && low < 0.3) this.events.push(i ? 'stepR' : 'stepL')
      this.footDown[i] = down
      this.feet[i].copy(foot)
    }
    this.waist = hips
  }

  pointBones(name, chain) {
    for (let i = 0; i < chain.p.length - 1; i++) {
      const bone = this.bones[`${name}${i}`]
      if (!bone) break
      const rest = name === 'tail' ? v3.fromArray(placeOf(`tail${Math.min(4, i + 1)}`)).sub(v2.fromArray(placeOf(`tail${Math.min(3, i)}`))).normalize() : v3.set(0, 0, -1)
      v1.subVectors(chain.p[i + 1], chain.p[i]).normalize().applyQuaternion(bone.parent.getWorldQuaternion(q1).invert())
      bone.quaternion.setFromUnitVectors(rest, v1)
      bone.updateMatrixWorld(true)
    }
  }

  expressions(now, dt) {
    const name = now.face ?? (now.mood === 'delivered' ? 'joy' : now.mood === 'lost' ? 'sad' : now.mood === 'ready' ? now.hello < 1.9 ? 'joy' : 'grin' : (now.hurt ?? now.knock) < 620 ? 'ouch' : now.brace || now.knock < 420 ? 'effort' : now.hop > 0.05 ? 'effort' : now.tuck > 0.4 ? 'effort' : now.arms ? 'wonder' : 'keen')
    const want = FACES[name], k = 1 - Math.exp(-dt * 16), f = this.face
    const bind = (uniform, list) => { uniform.value.x = mix(uniform.value.x, list[0], k); uniform.value.y = mix(uniform.value.y, list[1], k); uniform.value.z = mix(uniform.value.z, list[2], k); uniform.value.w = mix(uniform.value.w, list[3], k) }
    this.blink -= dt
    if (this.blink < 0) this.blink = 1.6 + 2.3 * Math.abs(Math.sin(this.time * 7.7))
    bind(f.uSee, want.see); bind(f.uMouth, want.mouth); bind(f.uMore, want.more)
    f.uMore.value.z = want.more[2]
    // The lids go down and up in a sixth of a second, never on a picture that stands still.
    const lid = this.blink < 0.17 && want.eyes[0] > 0.4 && !now.still ? Math.sin(Math.PI * this.blink / 0.17) ** 2 : 0
    this.eyes = this.eyes ? this.eyes.map((one, i) => mix(one, want.eyes[i], k)) : [...want.eyes]
    const [l, r, low, more] = this.eyes; f.uEyes.value.set(l * (1 - lid), r * (1 - lid), mix(low, -0.6, lid), more)
    const ago = now.hurt ?? now.knock; f.uHurt.value = ago < 260 ? (1 - ago / 260) * 0.8 : 0
    const bright = now.bright ?? 1
    this.lantern.glass.material.userData.uniforms.uEmit.value = 0.25 + 2.3 * bright
    this.lantern.halo.material.uniforms.uBright.value = 0.55 * bright * (1 + 0.05 * Math.sin(this.time * 11))
    this.lampLight.set(this.lampAt.x, this.lampAt.y, this.lampAt.z, 0.40 * bright) // The painter puts it into the picture of this runner.
  }
}
