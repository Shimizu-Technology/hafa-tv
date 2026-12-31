// Synthetic players for the motion bench, room simulation and visual checks.
// Metres in the room, independent upper arm and forearm, then camera projection.
import { createBodyMoves } from '../../camera/moves.mjs'
import { mulberry32 } from '../../test-helpers.mjs'
import { CATCH, CLAP, DODGE, DUCK, FLAP, FREEZE, HOLD, LEAN, POP, SAVE, STAR, SWING, WAVE, WIPE, WAKE_MS } from './moves.mjs'

export const WIDE = 1.33
const EMPTY = [4, 0, 0, 0, 0, 0, 0, ...Array(26).fill(-1)]
const ease = t => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, t)))) / 2

export const PROFILES = {
  adult: { height: 1.68, reacts: 510 },
  child: { height: 1.12, reacts: 790, short: true, wild: true },
  senior: { height: 1.58, reacts: 1_050, slow: true, short: true },
  thigh: { height: 1.66, reacts: 1_050, sits: true, rest: 'thigh', slow: true },
  armrest: { height: 1.56, reacts: 1_050, sits: true, rest: 'armrest', slow: true },
  sling: { height: 1.59, reacts: 1_050, sits: true, rest: 'thigh', slow: true, one: 'sling' },
  hidden: { height: 1.37, reacts: 820, short: true, one: 'hidden', crop: true },
}

const targets = {
  [POP]: [0.38, 0.12, 0.53],
  [CATCH]: [-0.10, 0.38, 0.75],
  [SAVE]: [0.78, 0.16, 0.53],
  [FLAP]: [0.78, -0.29, 0.29],
  [WIPE]: [-0.52, 0.12, 0.58],
  [CLAP]: [-0.43, 0.59, 0.69],
  [STAR]: [0.46, -0.53, 0.25],
  [HOLD]: [0.45, 0.19, 0.63],
  [SWING]: [0.11, 0.16, 0.91],
  [WAVE]: [0.46, -0.31, 0.40],
}

// Changes of reach and follow-through in the live bench. The same player
// can do the small motion from a chair, or take a larger swipe standing.
const alternatives = {
  [POP]: [[0.16, 0.07, 0.91], [0.42, -0.46, 0.40], [0.26, 0.31, 0.79]],
  [CATCH]: [[-0.16, -0.42, 0.55], [0.32, 0.24, 0.54], [-0.13, 0.51, 0.69]],
  [SAVE]: [[0.03, 0.16, 0.98], [0.49, -0.28, 0.48], [0.75, 0.39, 0.61]],
  [FLAP]: [[0.58, 0.14, 0.15], [0.80, 0.20, 0.08], [0.47, -0.18, 0.31]],
  [WIPE]: [[-0.49, -0.3, 0.65], [-0.38, 0.27, 0.64], [-0.61, 0.10, 0.45]],
  [CLAP]: [[-0.34, -0.51, 0.44], [-0.34, 0.32, 0.72], [-0.40, -0.18, 0.6]],
  [STAR]: [[0.94, 0.10, 0.04], [0.75, -0.25, 0.12], [0.52, -0.68, 0.12]],
  [HOLD]: [[0.42, -0.32, 0.73], [0.17, 0.19, 0.92], [0.74, 0.32, 0.47]],
  [SWING]: [[0.06, 0.35, 0.84], [-0.33, 0.24, 0.66], [0.26, 0.65, 0.70]],
  [WAVE]: [[0.47, -0.23, 0.35], [0.62, 0.06, 0.46], [0.27, -0.57, 0.53]],
}

export function player(seed, profile, place = 0, count = 1, latency = 300) {
  const random = mulberry32(seed)
  const vary = (base, radius) => base + (random() * 2 - 1) * radius
  const height = vary(profile.height, 0.09)
  const trunk = height * vary(0.31, 0.017)
  const lens = vary(0.78, 0.045)
  const depth = vary(profile.height < 1.4 ? 2.05 : 2.45, 0.22)
  const cameraY = vary(0.91, 0.10)
  const yaw = vary(0, 0.26)
  const bodyX = count === 1 ? 0 : (place === 0 ? 1 : -1) * WIDE / 4 * depth / lens
  const active = count === 2 ? (place === 0 ? 1 : -1) : profile.one ? -1 : (random() < 0.5 ? -1 : 1)
  const arms = trunk * vary(profile.short ? 1.13 : 1.24, 0.07)
  const upper = arms * vary(0.53, 0.018)
  const fore = arms - upper
  const shoulder = height * (profile.sits ? 0.59 : 0.82)
  const pause = latency + vary(profile.reacts, profile.slow ? 145 : 95)
  const duration = vary(profile.slow ? 690 : profile.wild ? 380 : 505, 85)
  const hop = seed % 2 === 0 ? 0.05 : 0.085
  const dip = profile.wild ? vary(0.12, 0.025) : vary(0.083, 0.012)
  const turn = vary(0.28, 0.045)
  const elbowSide = vary(0.56, 0.14)
  const handShape = Array.from({ length: 3 }, () => vary(1, 0.07))

  return ({ kind = -1, since = 0, way = -1, mode = 'honest', style = 0, raised = false } = {}) => {
    const moving = ease((since - 1000 - pause) / duration)
    const later = (since - 1000 - pause - duration)
    const beat = (since - 300 - pause) / 560
    const freezesAt = WAKE_MS + pause
    const jig = since < freezesAt ? Math.sin(2 * Math.PI * beat) : Math.sin(2 * Math.PI * (freezesAt - 300 - pause) / 560)
    const dance = kind === FREEZE && since > 300 + pause
    const honest = mode === 'honest'
    const dancing = honest && dance ? jig * ease((since - 300 - pause) / 330) : 0
    const bobs = mode === 'jump' ? hop * Math.max(0, Math.cos(since / 155))
      : style === 2 && !profile.sits ? dancing * 0.043 : 0
    const down = honest && kind === DUCK ? dip * moving * [1, 0.65, 1.25, 0.86][style] : 0
    const nod = honest && kind === DUCK && style === 1 ? 0.085 * moving : 0
    const tilt = honest && (kind === DODGE || kind === LEAN) ? -way * turn * moving * [1, 0.77, 1.22, 0.91][style]
      : (style === 1 || style === 2 && profile.sits) ? dancing * 0.19 : 0
    const travel = honest && kind === DODGE && !profile.sits ? -way * moving * 0.085 : 0
    const joints = []
    const put = (i, x, y, z = 0) => {
      const xx = x * Math.cos(yaw) - z * Math.sin(yaw)
      const zz = x * Math.sin(yaw) + z * Math.cos(yaw)
      joints[i] = [WIDE / 2 + (xx + bodyX + travel) * lens / (depth - zz), 0.52 + (cameraY - y) * lens / (depth - zz), 1]
    }
    const up = shoulder - down + bobs
    put(0, Math.sin(tilt) * trunk * 1.43, up + trunk * 0.49 - nod, nod * 0.9)
    for (const [side, joint] of [[1, 11], [-1, 12]]) {
      const sx = side * trunk * 0.34 + Math.sin(tilt) * trunk
      const sy = up + side * trunk * Math.sin(tilt) * 0.34
      const neutral = raised ? [0.22, -0.72, 0.22] : profile.rest === 'armrest' ? [0.33, 0.69, 0.47] : profile.rest === 'thigh'
        ? [0.06, 1.03, 0.48] : [0.13, 1.13, 0.07]
      const reach = style && !(profile.one && kind === CLAP) ? alternatives[kind]?.[style - 1] : targets[kind]
      const both = kind === FLAP || kind === CLAP || kind === STAR && style === 1 || kind === SAVE && style === 1
      let end = honest && (side === active || !profile.one && both) && reach
      let amount = moving
      if (end && kind === FLAP && later > 0) {
        end = style ? [end[0] - 0.15, end[1] + 0.58 * ease(later / duration), end[2]] : end
        if (!style) amount = 1 - 0.64 * ease(later / (duration * 1.15))
      }
      if (end && kind === SWING && style === 3 && later < -duration / 2) end = [0.21, 1.04, -0.2]
      if (end && kind === CLAP && style && !profile.one && later < 0) {
        end = [end[0] + 0.43 * (1 - ease((later + duration * 0.6) / (duration * 0.6))), end[1], end[2]]
      }
      if (end && kind === WAVE) {
        const wave = later < 0 ? 0 : [0.32, 0.095, 0.21, 0.26][style] * Math.sin(later / 162)
        end = [end[0] + wave, end[1], end[2]]
      }
      if (honest && dance && style !== 1 && style !== 2 && (side === active || !profile.one)) {
        end = [0.29 + 0.32 * jig, 0.25 - 0.37 * jig, 0.37]
        amount = ease((since - 300 - pause) / 360)
      }
      if (mode === 'up') { end = [0.28, -1.04, 0.12]; amount = 1 }
      if (mode === 'wave') { end = [0.46 + Math.sin(since / 197) * 0.42, -0.33 + Math.cos(since / 247) * 0.17, 0.33]; amount = 1 }
      if (profile.one === 'sling' && side !== active) { end = [-0.3, 0.48, 0.42]; amount = 1 }
      const [ax, ay, az] = neutral.map((n, i) => (end ? n + (end[i] * handShape[i] - n) * amount : n) * trunk)
      const x = side * ax, y = -ay, z = az
      // Elbow from the triangle of the two bones and the reach vector.
      const d = Math.min(arms * 0.997, Math.hypot(x, y, z))
      const along = (d * d + upper * upper - fore * fore) / (2 * d)
      const bend = Math.sqrt(Math.max(0, upper * upper - along * along))
      const len = Math.hypot(x, y, z)
      const unit = [x / len, y / len, z / len]
      const bias = [side * elbowSide, -0.85, -0.46]
      const projection = unit.reduce((sum, n, i) => sum + n * bias[i], 0)
      const square = bias.map((n, i) => n - unit[i] * projection)
      const norm = Math.hypot(...square)
      const elbow = unit.map((n, i) => along * n + bend * square[i] / norm)
      put(joint, sx, sy)
      put(joint + 2, sx + elbow[0], sy + elbow[1], elbow[2])
      put(joint + 4, sx + unit[0] * d, sy + unit[1] * d, unit[2] * d)
      if (profile.one === 'hidden' && side !== active) joints[joint + 2][2] = joints[joint + 4][2] = 0
      if (profile.crop && side === active && Math.floor(since / 170 + seed % 3) % 8 === 2) joints[joint + 4][2] = 0
      const hy = shoulder - trunk + (profile.sits ? 0 : -down * 0.57 + bobs)
      put(joint + 12, side * trunk * 0.26, hy)
      put(joint + 14, side * trunk * 0.28, hy - trunk * (profile.sits ? 0.12 : 0.79), profile.sits ? trunk * 0.78 : down * 1.7)
      put(joint + 16, side * trunk * 0.30, hy - trunk * (profile.sits ? 0.85 : 1.50), profile.sits ? trunk * 0.71 : down * 0.58)
    }
    return joints
  }
}

export function camera(count) {
  const moves = createBodyMoves({ arms: true, people: count })
  return (bodies, at, age) => {
    const looks = moves({ at, width: WIDE, bodies: bodies.filter(Boolean) })
    return [2, age, WIDE * 100, ...[0, 1].flatMap(i => {
      const { sign, side, crouch, lean, left, right, jump, outline = [] } = looks[i] ?? {}
      return outline.length ? [sign, side, crouch, lean, left, right, Number(jump), ...outline] : EMPTY
    })]
  }
}
