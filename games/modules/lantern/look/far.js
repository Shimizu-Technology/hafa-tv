// What lies around the pier: islets with palms, boats at their moorings, a village on stilts with its lamps lit, and the tower at the end of it all.
import { Group, Mesh } from './three.js'
import { Mold, box, clamp, lump, mix, randomFrom, rgb, rod, shade, sheet, smooth, turned } from './mold.js'
import { PAINT as C, bush } from './pier.js'
import { LEVEL, levelAt } from './mood.js'
import { light } from './light.js'
import { swell } from './sea.js'

const TAU = Math.PI * 2
const ROCK = rgb('#8a5f6c'), ROCK2 = rgb('#5d4268'), SAND = rgb('#f4cf98'), WET = rgb('#a8795f'), GREEN = rgb('#4d9a63'), GREEN2 = rgb('#2b7564'), THATCH = rgb('#d09a58')

// A palm with a bent trunk and a crown of folded fronds. (0, 0, 0) is its foot.
export function palm(m, tall, lean, turn, random, fronds = 10) {
  m.push(0, 0, 0, turn)
  const at = t => [lean * tall * (t ** 1.7), tall * t * (1 - 0.06 * t), 0.10 * tall * Math.sin(t * 2.4)], rings = Math.round(tall * 3.2)
  m.add(rod(Array.from({ length: 9 }, (_, i) => at(i / 8)), (t, a) => (mix(0.17, 0.085, t) + 0.10 * Math.exp(-t * 16)) * (1 + 0.10 * (1 - (t * rings) % 1)) * (tall / 5.5) ** 0.4, 8, rings * 2), (p, n, u) => shade(C.brown, shade(C.shell, C.honey2, 0.5), 0.35 + 0.45 * ((u / 2 * rings) % 1)))
  const [x, y, z] = at(1)
  m.push(x, y, z)
  for (let i = 0; i < 4; i++) m.add(lump(0.13, 0.15, 0.13, { round: 8, tall: 6 }), i % 2 ? C.brown : shade(C.leaf2, C.brown, 0.4), { at: [Math.cos(i * 1.7) * 0.15, -0.14 - 0.05 * (i % 2), Math.sin(i * 1.7) * 0.15] })
  for (let i = 0; i < fronds; i++) {
    const a = i / fronds * TAU + random.between(-0.2, 0.2), up = i % 3 === 0 ? 0.95 : random.between(0.25, 0.62), long = tall * random.between(0.40, 0.52), drop = random.between(1.5, 2.15), tone = random.pick([C.leaf, C.leaf3, C.leaf, GREEN2])
    const spine = t => { const bend = up - drop * t * t * 0.62; return [long * (t * (1 - 0.16 * t)) * Math.cos(bend * 0.55), long * (up * t - drop * 0.42 * t * t)] }
    // Each side of the frond is one blade with deep notches: big shapes, no thin lines.
    for (const s of [-1, 1]) {
      const blades = 9
      const blade = (u, v) => {
        const t = 0.03 + 0.97 * v, [r, h] = spine(t), saw = (t * blades) % 1, full = Math.sin(Math.PI * clamp(0.05 + t * 0.93)) ** 0.55
        const w = long * 0.26 * full * (0.58 + 0.42 * (1 - saw)) * u, [r2, h2] = spine(Math.min(1, t + 0.10 * u))
        return [Math.cos(a) * (r2) - Math.sin(a) * w * s, h2 - w * 0.62 + 0.02 - (h - h), Math.sin(a) * (r2) + Math.cos(a) * w * s]
      }
      const color = (p, n, u, v) => shade(tone.map(one => one * (s > 0 ? 0.80 : 0.96)), shade(C.leaf2, C.gold, 0.25), smooth(0.25, 1, u) * 0.38 + (1 - v) * 0.05).map(one => one * (u < 0.15 ? 1.25 : 1))
      for (const flip of [false, true]) m.add(sheet(blade, 3, blades * 3, { flip }), color, { sway: p => Math.hypot(p[0], p[2]) * 0.018 })
    }
  }
  m.pop(); m.pop()
}

export function hut(m, random, { wide = 2.6, lit = true } = {}) {
  const tone = shade(C.beam, C.honey2, random()), h = 1.7, deep = wide * 0.8
  for (const x of [-1, 1]) for (const z of [-1, 1]) m.add(rod([[x * wide * 0.52, -3.4, z * deep * 0.55], [x * wide * 0.46, 0.1, z * deep * 0.45]], 0.10, 6, 1), C.dark)
  m.add(box(wide * 1.35, 0.14, deep * 1.45, { bevel: 0.03 }), C.honey2, { grain: 2 })
  m.add(box(wide, h, deep, { bevel: 0.05, taper: 1.06 }), (p) => tone.map(one => one * mix(0.7, 1.1, clamp(p[1] / h + 0.5))), { at: [0, h / 2 + 0.05, 0], grain: 4 })
  for (const s of [-1, 1]) for (const k of [-0.25, 0.27]) {
    m.add(box(0.56, 0.62, 0.05, { bevel: 0.02 }), C.dark, { at: [k * wide, 0.95, s * deep * 0.52] })
    m.add(box(0.44, 0.50, 0.05, { bevel: 0.02 }), lit ? [2.6, 1.25, 0.34] : C.deep, { at: [k * wide, 0.95, s * deep * 0.535], glow: 1 })
  }
  for (const s of [-1, 1]) m.add(box(0.05, 0.62, 0.6, { bevel: 0.02 }), lit ? [2.4, 1.15, 0.32] : C.deep, { at: [s * wide * 0.52, 0.95, 0], glow: 1 })
  for (let k = 0; k < 3; k++) { // Thatch in three thick layers.
    const a = 1 - k * 0.30, y = h + 0.02 + k * 0.42
    m.add(sheet((u, v) => { const t = u * TAU, sq = 1 / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t))) ** 0.72, r = mix(a * 1.02, a * 0.50, v); return [Math.cos(t) * sq * wide * 0.74 * r, y - 0.14 + v * 0.62 + 0.03 * Math.sin(u * 50 + k) * (1 - v), Math.sin(t) * sq * deep * 0.82 * r] }, 24, 3, { flip: true }), (p, n, u, v) => shade(THATCH, C.beam, 0.42 - v * 0.42 + 0.14 * Math.sin(u * 60)))
  }
  m.add(lump(0.3, 0.16, 0.3, { round: 8, tall: 5 }), THATCH, { at: [0, h + 1.38, 0] })
}

// An islet out of steps of rock with a skirt of sand. Returns the distance function that the foam follows.
export function islet(m, x, z, size, tall, random, palms) {
  const k = random() * 9, edge = a => size * (1 + 0.20 * Math.sin(a * 2 + k) + 0.12 * Math.sin(a * 3 + k * 2.1) + 0.05 * Math.sin(a * 7 + k))
  const height = (r, a) => { // r is 0 in the middle and 1 at the water.
    const hill = clamp(1 - r / 0.80), cliff = smooth(0, 0.20 + 0.06 * Math.sin(a * 5 + k), hill), ledge = smooth(0.34, 0.46, hill + 0.07 * Math.sin(a * 4 + k * 3))
    return -0.8 + 1.05 * smooth(1.08, 0.80, r) + tall * (0.48 * cliff + 0.40 * ledge + 0.12 * hill) * (0.84 + 0.16 * Math.sin(a * 2 + k * 1.3))
  }
  m.push(x, LEVEL, z)
  m.add(sheet((u, v) => { const a = u * TAU, r = (1 - v) * 1.12, R = edge(a) * r; return [Math.cos(a) * R, height(r, a), Math.sin(a) * R] }, 46, 26, { flip: true }), (p, n) => {
    const steep = 1 - n[1], low = p[1]
    const band = 0.5 + 0.5 * Math.sin(p[1] * 4.2 / Math.max(1, tall * 0.3) + Math.sin(p[0] * 0.8) * 0.9)
    const rock = shade(ROCK2, ROCK, band), sand = shade(WET, SAND, smooth(0.02, 0.26, low)), grass = shade(GREEN2, GREEN, clamp(0.5 + 0.5 * Math.sin(p[0] * 0.9) * Math.cos(p[2] * 0.8)))
    const top = low > 0.45 ? grass : sand
    return shade(top, rock, smooth(0.20, 0.42, steep) * smooth(0.18, 0.45, low))
  })
  for (let i = 0; i < palms; i++) {
    const a = i / palms * TAU + random() * 1.2, r = random.between(0.12, 0.62), R = edge(a) * r
    m.push(Math.cos(a) * R, height(r, a) - 0.1, Math.sin(a) * R)
    palm(m, random.between(4.2, 7.2), random.between(0.12, 0.34) * (random() < 0.5 ? 1 : -1), random() * TAU, random, 8 + Math.floor(random() * 3)); m.pop()
  }
  for (let i = 0; i < palms * 2 + 2; i++) {
    const a = random() * TAU, r = random.between(0.1, 0.66), R = edge(a) * r, s = random.between(0.5, 1.15)
    m.add(lump(s * 1.25, s * 0.85, s * 1.15, { round: 11, tall: 7, bumps: 0.16, seed: i * 2.2 }), p => shade(GREEN2.map(one => one * 0.75), shade(GREEN, C.lime, 0.25), clamp(p[1] / s * 0.6 + 0.42)), { at: [Math.cos(a) * R, height(r, a) + s * 0.28, Math.sin(a) * R] })
  }
  for (let i = 0; i < 6; i++) { // Boulders in the surf.
    const a = random() * TAU, R = edge(a) * random.between(0.92, 1.12), s = random.between(0.35, 1.0)
    m.add(lump(s, s * 0.8, s * 0.9, { round: 9, tall: 6, bumps: 0.12, seed: i * 5 }), p => shade(ROCK2, ROCK, clamp(p[1] / s * 0.6 + 0.5)), { at: [Math.cos(a) * R, 0.05, Math.sin(a) * R] })
  }
  m.pop()
  return { x, z, reach: size * 1.4, distance: (X, Z) => Math.hypot(X - x, Z - z) - edge(Math.atan2(Z - z, X - x)) * 0.955 }
}

export function boat(kind, tones, random) {
  const m = new Mold(), [one, two, sail] = tones
  const long = kind === 'canoe' ? 3.0 : 2.9, wide = kind === 'canoe' ? 0.36 : 0.86, high = kind === 'canoe' ? 0.50 : 0.78
  const hull = (out, lift) => (u, v) => { // u round the ribs, v from stern to bow.
    const t = v * 2 - 1, full = Math.max(0.001, 1 - Math.abs(t) ** (kind === 'canoe' ? 2.4 : 3.0 - t * 0.9)) ** 0.62, a = (u - 0.5) * Math.PI, sheer = 0.34 * t * t * (t > 0 ? 1.35 : 0.8)
    const w = (wide - out) * full * Math.sin(a) * (0.9 + 0.1 * Math.cos(a)), low = -(high - out) * Math.cos(a) ** 0.72 * (0.55 + 0.45 * full)
    return [w, low + sheer + lift, t * long * (1 - out * 0.06) * -1]
  }
  m.add(sheet(hull(0, 0.40), 16, 26, { flip: true }), (p, n, u) => { const k = Math.abs(u - 0.5) * 2; return k > 0.90 ? C.cream : k > 0.74 ? two : one.map(c => c * mix(0.68, 1.02, k)) })
  m.add(sheet(hull(0.05, 0.415), 12, 26), (p) => C.beam.map(c => c * mix(0.5, 1, clamp(p[1] + 0.5))), {})
  for (const s of [-1, 1]) m.add(rod(Array.from({ length: 13 }, (_, i) => { const p = hull(0, 0.41)(s > 0 ? 1 : 0, 0.02 + i / 12 * 0.96); return p }), 0.032, 6, 24), C.honey2)
  for (const t of [-0.45, 0.05, 0.5]) m.add(box(wide * 1.6 * (1 - t * t * 0.5), 0.05, 0.24, { bevel: 0.015 }), C.honey, { at: [0, 0.30 + 0.34 * t * t * 0.6, t * long], grain: 3 })
  if (kind === 'canoe') {
    for (const t of [-0.34, 0.34]) m.add(rod([[0, 0.5, t * long], [-0.9, 0.62, t * long], [-1.65, 0.22, t * long * 0.9]], 0.035, 6, 8), C.honey2)
    m.add(rod([[-1.68, 0.06, -1.5], [-1.68, 0.0, -0.6], [-1.68, 0.0, 0.6], [-1.68, 0.12, 1.5]], t => 0.10 * Math.sin(Math.PI * (0.12 + t * 0.76)), 8, 12), two)
  }
  const mast = kind === 'canoe' ? 3.3 : 4.3
  m.add(rod([[0, 0, 0.3], [0, mast, 0.42]], t => 0.055 - 0.02 * t, 7, 4), C.beam)
  const stripes = 6
  for (let k = 0; k < stripes; k++) {
    const face = lift => (u, v) => {
      const t = (k + v) / stripes, foot = [0.0, 0.85, 0.34], peak = [0.05, mast - 0.05, 0.40], clew = [0.0, 0.95, 2.5]
      const left = [0, 1, 2].map(i => mix(foot[i], peak[i], t)), right = [0, 1, 2].map(i => mix(clew[i], peak[i], t)), belly = 0.42 * Math.sin(Math.PI * u) * (1 - t * 0.75) * (0.5 + 0.5 * Math.sin(Math.PI * clamp(t + 0.25)))
      return [mix(left[0], right[0], u) + belly + lift, mix(left[1], right[1], u), mix(left[2], right[2], u)]
    }
    const color = k % 2 ? sail : C.cream
    m.add(sheet(face(0.006), 8, 2, { flip: true }), color, { glow: 0.10 }); m.add(sheet(face(-0.006), 8, 2), color.map(c => c * 0.94), { glow: 0.10 })
  }
  m.add(rod([[0, 0.84, 0.34], [0, 0.94, 2.55]], 0.032, 6, 2), C.beam)
  m.add(sheet((u, v) => [u * 0.5, mast + 0.02 - v * 0.24 * (1 - u) - u * 0.1, 0.42], 4, 2, {}), C.gold, { sway: p => p[0] * 0.14 })
  m.add(sheet((u, v) => [u * 0.5, mast + 0.02 - v * 0.24 * (1 - u) - u * 0.1, 0.415], 4, 2, { flip: true }), C.gold, { sway: p => p[0] * 0.14 })
  m.push(0, 0.95, kind === 'canoe' ? -2.2 : -2.0)
  m.add(turned([[0.06, -0.10], [0.07, -0.02], [0.065, 0.05]], 8), [3.2, 1.6, 0.5], { glow: 1 }); m.add(turned([[0.09, 0.05], [0.03, 0.13], [0, 0.13]], 8), C.dark)
  m.add(rod([[0, -0.7, 0], [0, -0.1, 0]], 0.02, 5, 1), C.dark)
  m.pop()
  void random
  return m.pour()
}

// Real size at the end of the run, and drawn larger the further away it is, so the goal can always be seen.
export function tower() {
  const m = new Mold(), cream = rgb('#fff0d8'), red = C.indigo
  m.add(sheet((u, v) => { const a = u * TAU, r = (1 - v), k = 1 + 0.18 * Math.sin(a * 3 + 1) + 0.10 * Math.sin(a * 5); return [Math.cos(a) * r * 15 * k, -2 + 6.6 * smooth(1.05, 0.25, r) + 0.7 * Math.sin(a * 4 + r * 6) * r, Math.sin(a) * r * 11 * k] }, 40, 12, { flip: true }), (p, n) => shade(ROCK2, n[1] > 0.72 ? GREEN2 : ROCK, clamp(0.3 + p[1] * 0.15)))
  const wall = [[3.0, 3.4], [2.75, 5.0], [2.5, 8], [2.25, 11], [2.02, 14], [1.85, 17], [1.78, 19]]
  m.add(turned(Array.from({ length: 33 }, (_, i) => { const t = i / 32 * 6, k = Math.min(5, Math.floor(t)), f = t - k; return [mix(wall[k][0], wall[k + 1][0], f), mix(wall[k][1], wall[k + 1][1], f)] }), 24), p => (p[1] > 7.4 && p[1] < 10.3) || (p[1] > 14 && p[1] < 16.6) ? red : cream)
  m.add(turned([[1.8, 18.8], [2.5, 19.2], [2.6, 19.5], [1.6, 19.6]], 24), C.dark)
  for (let i = 0; i < 10; i++) { const a = i / 10 * TAU; m.add(rod([[Math.cos(a) * 2.45, 19.5, Math.sin(a) * 2.45], [Math.cos(a) * 2.45, 20.4, Math.sin(a) * 2.45]], 0.06, 5, 1), C.dark) }
  m.add(rod(Array.from({ length: 21 }, (_, i) => [Math.cos(i / 20 * TAU) * 2.45, 20.4, Math.sin(i / 20 * TAU) * 2.45]), 0.07, 5, 20), C.dark)
  m.add(turned([[1.25, 19.6], [1.3, 20.8], [1.25, 22.0]], 16), [3.2, 1.9, 0.8])
  m.add(turned([[1.75, 22.0], [1.5, 22.6], [0.85, 23.5], [0.22, 24.0], [0.2, 24.4], [0, 24.6]], 20), red)
  for (const [x, z, s] of [[-6.5, 3, 1.2], [6.8, 2, 1.0], [-3.5, 6, 0.9], [9.5, -1, 0.8]]) { m.push(x, 3.4 - Math.abs(x) * 0.17, z, x, 0, 0, s); hut(m, randomFrom(7), {}); m.pop() }
  for (const [x, z] of [[-9, 1], [4.5, 5], [-5, -3], [8, 4]]) { m.push(x, 2.3, z); palm(m, 6, 0.2, x, randomFrom(3 + x), 8); m.pop() }
  return m.pour()
}

const roadAhead = (road, d) => road.roadAt(d)

export class Far {
  constructor(road, material, { seed = 23, more = [] } = {}) {
    const random = randomFrom(seed), { roadAt } = road
    this.road = road; this.group = new Group(); this.boats = []; this.shores = []; this.molds = [...more]
    const spots = [] // [distance, x, size, height, palms]: chosen one by one, as in a picture.
    spots.push([38, -25, 8.5, 2.6, 4], [66, 27, 10, 4.4, 5], [104, -38, 15, 7.5, 6], [133, 21, 6.5, 2.0, 3], [158, -22, 7.0, 2.4, 3], [178, 40, 15, 6.0, 6], [214, -33, 12, 5.5, 5], [236, 24, 8, 2.8, 4], [268, -46, 16, 8.0, 5], [300, 34, 13, 5.5, 5], [326, -24, 9, 3, 3])
    for (const [d, x, size, tall, palms] of spots) {
      const m = new Mold()
      this.shores.push(islet(m, roadAt(d) + x, -d, size, tall, random, palms))
      this.molds.push(m)
    }
    // The village on stilts stands left of the pier, where the sky is already dark and its windows count.
    for (const [d, x, count] of [[84, -19, 4], [122, 30, 3], [196, -17.5, 4], [252, -25, 3]]) {
      const m = new Mold()
      for (let i = 0; i < count; i++) {
        m.push(roadAt(d) + x + random.between(-1, 1) * 2 + (i % 2) * 4 * Math.sign(x), 0.05 + random.between(-0.3, 0.3), -d - i * 5.6, random.between(-0.4, 0.4), 0, 0, random.between(0.95, 1.35)); hut(m, random, { wide: random.between(2.3, 3.1) }); m.pop()
        if (i) m.add(box(0.9, 0.08, 5.6, { bevel: 0.02 }), C.honey2, { at: [roadAt(d) + x + 1.2 * Math.sign(x), -0.02, -d - i * 5.6 + 2.8], grain: 1 })
      }
      this.molds.push(m)
    }
    for (const m of this.molds) {
      const mesh = new Mesh(m.pour(), material)
      mesh.receiveShadow = true; mesh.layers.enable(1); this.group.add(mesh)
    }
    const kinds = [boat('sloop', [C.plum, C.gold, C.gold], random), boat('canoe', [C.teal, C.cream, C.gold], random), boat('sloop', [C.indigo, C.cream, C.teal], random), boat('canoe', [C.gold, C.leaf, C.indigo], random), boat('sloop', [C.cream, C.teal, C.plum], random)]
    this.kinds = kinds
    const berths = [[14, -7.6, 1, 0.3], [27, 9.5, 0, -0.5], [44, -10.5, 2, 0.9], [57, 8.3, 3, 0.2], [73, -8.4, 4, -0.3], [92, 11, 0, 2.6], [110, -9.2, 1, 0.5], [121, 8.8, 2, -0.2], [141, -12, 3, 1.2], [152, 10, 4, 0.1], [170, -8, 0, 0.2], [187, 12, 1, -0.7], [206, -9, 2, 0.3], [224, 9, 3, 0.1], [243, -11, 4, 0.8], [262, 9, 0, -0.2], [285, -9, 1, 0.2], [310, 10, 2, 0.3], [60, -52, 0, 1.1], [95, 62, 4, -0.9], [140, 58, 2, 0.4], [170, -66, 0, 0.9], [230, 70, 4, 0.5],
      [474, -11, 0, 0.3], [505, -14, 2, 2.6], [541, -10.5, 1, 0.5], [574, -13, 4, 0.1], [608, -11, 0, 2.9], [643, -12.5, 2, 0.4], [681, -11, 3, 0.2], [722, -13, 4, 2.7]]
    for (const [d, x, kind, turn] of berths) {
      const mesh = new Mesh(kinds[kind], material)
      mesh.position.set(roadAt(d) + x, LEVEL + 0.28, -d); mesh.rotation.y = turn; mesh.receiveShadow = true; mesh.castShadow = Math.abs(x) < 14; mesh.layers.enable(1)
      mesh.userData = { turn, seed: d * 1.7 }
      if (Math.abs(x) < 30) this.shores.push({ x: mesh.position.x, z: mesh.position.z, reach: 3.2, distance: (X, Z) => { const dx = X - mesh.position.x, dz = Z - mesh.position.z, c = Math.cos(turn), s = Math.sin(turn); return (Math.hypot((dx * c - dz * s) / 0.9, (dx * s + dz * c) / 3.0) - 1) * 0.9 + 0.62 } })
      this.boats.push(mesh); this.group.add(mesh)
    }
    // Seven gulls on their way home.
    const wings = new Mold()
    for (const flip of [false, true]) for (const s of [-1, 1]) wings.add(sheet((u, v) => { const a = v * 1.15; return [s * a, 0.34 * Math.sin(a * 2.3) - 0.10 * a * a, (u - 0.5) * 0.34 * (1 - v * 0.82) + v * v * 0.30] }, 3, 8, { flip: s < 0 === flip }), (p) => shade(C.cream, C.plum, smooth(0.75, 1.1, Math.abs(p[0]))))
    wings.add(lump(0.085, 0.075, 0.34, { round: 8, tall: 6 }), C.cream)
    const gull = wings.pour()
    this.gulls = [[-6, 9.5, 60], [-8.2, 10.4, 63], [-4.4, 10.6, 65], [-10.5, 11.6, 68], [13, 7.6, 46], [15, 8.3, 49], [-22, 13, 80]].map(([x, y, z], i) => { const mesh = new Mesh(gull, material); mesh.userData = { x, y, z, i }; mesh.layers.enable(1); mesh.frustumCulled = false; this.group.add(mesh); return mesh })
    this.tower = new Mesh(tower(), material)
    this.tower.layers.enable(1); this.tower.frustumCulled = false
    this.group.add(this.tower)
    this.goal = { x: roadAt(922), d: 922 }
  }
  // `here` is how far along the run the eye is.
  move(time, here) {
    for (const one of this.boats) {
      const { seed, turn } = one.userData
      const { x, z } = one.position, lift = swell(x, z, time), wild = light.uWater.value.x
      one.position.y = levelAt(here + 12) + 0.28 + 0.07 * Math.sin(time * 1.1 + seed) + lift; one.rotation.set(0.035 * Math.sin(time * 0.9 + seed * 2) + wild * 0.9 * (swell(x, z - 1, time) - swell(x, z + 1, time)), turn + 0.05 * Math.sin(time * 0.4 + seed), 0.07 * Math.sin(time * 1.25 + seed) + wild * 0.9 * (swell(x + 1, z, time) - swell(x - 1, z, time)) / 2)
      one.visible = one.position.z < -here + 12 && one.position.z > -here - 230
    }
    for (const one of this.gulls) { // They keep to the sky ahead and drift from left to right.
      const { x, y, z, i } = one.userData, beat = Math.sin(time * (5.2 + i * 0.23) + i * 1.9) * (0.45 + 0.55 * Math.sin(time * 0.6 + i))
      one.position.set(roadAhead(this.road, here + z) + x + ((time * 0.8 + i) % 30) * 0.5, y + 0.5 * Math.sin(time * 0.7 + i), -(here + z)); one.scale.set(1.05 - 0.10 * Math.abs(beat), 0.35 + beat, 1); one.rotation.set(0.1, -0.9 + 0.15 * Math.sin(time * 0.4 + i), 0.16 * Math.sin(time * 0.5 + i * 2))
    }
    const left = Math.max(30, this.goal.d - here), shown = Math.min(left, 235 + left * 0.10), size = mix(1, 2.05, smooth(60, 420, left))
    this.tower.position.set(mix(this.goal.x, this.goal.x - 9, smooth(60, 300, left)), LEVEL + 0.4, -(here + shown)); this.tower.scale.setScalar(size)
  }
  close() { for (const mesh of this.group.children) mesh.geometry.dispose() }
}
