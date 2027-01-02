// Storm Wall: a sea wall of big wet stones. On the left the harbour and a town with its windows lit, on the right the open sea.
import { Mold, box, clamp, lump, mix, randomFrom, rgb, rod, shade, sheet, turned } from '../../../painting/mold.js'
import { HALF, PAINT as C, Pier, hangLantern } from '../../../painting/pier.js'
import { PLACES, levelAt } from '../../../painting/mood.js'
import { FOLK, folk } from '../../../painting/folk.js'
import { palm } from '../../../painting/shore.js'

const TAU = Math.PI * 2
const SHUT = rgb('#2a2547'), STONE = ['#66748f', '#566683', '#747c96', '#4e607c', '#7f88a0', '#60708a'].map(one => rgb(one)), MORTAR = rgb('#1c2238'), IRON = rgb('#33304a'), ROCK = rgb('#4c5470'), ROCK2 = rgb('#6d7690'), MOSS = rgb('#3f7f70'), BRASS = rgb('#c8893c')
const CLOTH = [[C.teal, C.cream], [C.gold, C.plum], [C.indigo, C.gold], [C.plum, C.cream], [C.leaf, C.gold]].map(([a, b]) => [a.map(one => one * 1.15), b])

export class Wall extends Pier {
  constructor(road, { from = PLACES.storm - 3, to = PLACES.tower, seed = 41 } = {}) { super(road, { from, to, seed }) }

  plan(random) {
    this.bastions = []
    for (let d = this.from + 27; d < this.to - 12; d += random.between(36, 54)) this.bastions.push(d)
  }
  get stone() { return STONE }
  isBastion(d, room = 0) { return this.bastions.some(one => Math.abs(one - d) < 2.5 + room) }

  deck(random) {
    const { roadAt, grade } = this.road
    this.lampPosts = this.lampSpots(random)
    const all = [...this.lampPosts.map(([d, s]) => [roadAt(d) + s * 2.2, grade(d) + 1.4, -d, 0.95]), ...this.bastions.map(d => [roadAt(d) - 2.9, grade(d) + 1.5, -d, 1.1])]
    // Every lane is laid of two rows of slabs; between the lanes runs a dark gutter with a small lamp every few steps, so that the lanes can be read in the spray.
    for (const middle of [-1.7675, 0, 1.7675]) {
      let d = this.from - random()
      while (d < this.to) {
        const long = random.between(1.5, 2.5), split = random.between(-0.22, 0.22), one = random() < 0.22
        this.near = all.filter(([, , z]) => z < -d + 8 && z > -d - long - 8)
        for (const k of one ? [0] : [-1, 1]) {
          const half = 0.845, a = k > 0 ? split : -half, b = k < 0 ? split : half, tone = random.pick(this.stone).map(c => c * random.between(0.88, 1.10))
          this.board(this.mold(Math.max(this.from, d)).deck, middle + (a + b) / 2, b - a - 0.012, d + 0.02, d + long - 0.02, tone, { lift: random.between(-0.008, 0.008), grain: null, shift: 0, nails: false, bevel: 0.04 })
        }
        d += long
      }
    }
    for (let d = this.from; d < this.to; d += 2) {
      const m = this.mold(d).deck
      m.add(sheet((u, v) => { const e = d + v * 2; return [roadAt(e) + (u - 0.5) * 5.9, grade(e) - 0.055, -e] }, 1, 2), MORTAR.map(one => one * 0.6))
      if (d % 4 < 2) for (const s of [-1, 1]) m.add(lump(0.048, 0.030, 0.075, { round: 8, tall: 4 }), [3.0, 1.55, 0.45], { at: [roadAt(d) + s * 0.885, grade(d) + 0.004, -d], glow: 0.6 })
    }
  }
  lampSpots(random) {
    const list = []
    for (let d = this.from + 6, side = -1; d < this.to; d += random.between(5.5, 8), side = -side) if (!(side < 0 && this.isBastion(d))) list.push([d, side])
    return list
  }
  petals() {}

  sides(random) {
    const { roadAt, grade } = this.road
    // Left: a parapet with a coping, in two heights. Right: only a kerb. That side belongs to the sea.
    for (let d = this.from; d < this.to;) {
      const long = random.between(1.15, 1.9), tall = Math.floor(d / 5.5) % 3 ? 0.60 : 0.86, tone = random.pick(this.stone).map(one => one * 0.86)
      if (!this.isBastion(d + long / 2, -0.9)) this.on(d + long / 2, -(HALF + 0.36), 0, m => {
        m.add(box(0.56, tall, long - 0.03, { bevel: 0.05, skew: 0.012, random }), p => tone.map(one => one * mix(0.66, 1.06, clamp(p[1] / tall + 0.5))), { at: [0, tall / 2 - 0.04, 0] })
        m.add(box(0.72, 0.15, long - 0.05, { bevel: 0.045, skew: 0.010, random }), shade(tone, C.cream, 0.22), { at: [0, tall + 0.02, 0] })
      })
      d += long
    }
    for (let d = this.from; d < this.to;) {
      const long = random.between(1.3, 2.3), tone = random.pick(this.stone).map(one => one * 0.80)
      this.on(d + long / 2, HALF + 0.30, 0, m => m.add(box(0.46, 0.44, long - 0.04, { bevel: 0.06, skew: 0.018, random }), p => tone.map(one => one * mix(0.62, 1.10, clamp(p[1] / 0.4 + 0.5))), { at: [0, -0.06, 0] }))
      d += long
    }
    // The wall below, in courses that lean outward, green near the water.
    for (const side of [-1, 1]) for (let d = this.from; d < this.to; d += 2.6) {
      const m = this.mold(d).mold, low = d => levelAt(d) - 1.4 - grade(d)
      for (let row = 0; row < 3; row++) for (let k = 0; k < 2; k++) {
        const a = d + k * 1.3 - (row % 2) * 0.6, tone = random.pick(this.stone).map(one => one * (0.62 - row * 0.10))
        m.add(sheet((u, v) => { const e = a + 0.03 + u * 1.24, t = (row + 0.04 + v * 0.92) / 3, x = HALF + 0.50 + 1.0 * t * t; return [roadAt(e) + side * x, grade(e) + mix(-0.28, low(e), t), -e] }, 2, 2, { flip: side > 0 }), (p, n, u, v) => shade(tone, MOSS, row > 0 ? 0.25 + 0.4 * v : 0).map(one => one * (0.8 + 0.2 * v)))
      }
      m.add(sheet((u, v) => { const e = d + u * 2.6, t = v, x = HALF + 0.46 + 1.0 * t * t; return [roadAt(e) + side * x, grade(e) + mix(-0.25, low(e), t), -e] }, 2, 2, { flip: side > 0 }), MORTAR)
    }
    // Lamps on crooked iron. Those on the sea side stand in front of the wave: a row of warm lights against the green.
    for (const [d, side] of this.lampPosts) this.on(d, side * (HALF + 0.32), 0, m => {
      const high = random.between(3.45, 3.75), a = -side
      m.add(turned([[0.17, 0], [0.16, 0.34], [0.10, 0.44], [0.075, 0.9], [0.06, high - 0.4], [0.055, high]], 9), IRON)
      for (const y of [0.44, 1.5]) m.add(turned([[0.07, y - 0.05], [0.115, y - 0.02], [0.115, y + 0.02], [0.07, y + 0.05]], 9), BRASS)
      m.add(rod([[0, high - 0.06, 0], [a * 0.10, high + 0.20, 0], [a * 0.42, high + 0.26, 0], [a * 0.60, high + 0.04, 0]], t => 0.042 - t * 0.012, 7, 12), IRON)
      m.push(a * 0.60, high + 0.06, 0, 0, 0, a * 0.10); hangLantern(m, 'glass', C.lamp, 1.55, 0.010); m.pop()
    })
    for (let d = this.from + 3; d < this.to; d += random.between(2.4, 3.6)) if (!this.lampPosts.some(([e, s]) => s > 0 && Math.abs(e - d) < 0.9)) this.on(d, HALF + 0.30, 0.14, m => { // Bollards that the sea has polished.
      m.add(turned([[0.15, 0], [0.13, 0.06], [0.105, 0.22], [0.10, 0.30], [0.155, 0.36], [0.16, 0.42], [0.10, 0.47], [0, 0.48]], 11), IRON.map(one => one * 1.25))
    })
    // Rocks at the foot of the wall: round, heavy, with white water between them.
    for (const side of [-1, 1]) for (let d = this.from; d < this.to; d += random.between(side > 0 ? 1.9 : 3.4, side > 0 ? 3.1 : 6.5)) {
      const s = random.between(0.8, 1.55), x = side * (HALF + random.between(1.9, side > 0 ? 3.5 : 2.7)), y = levelAt(d) + random.between(-0.45, 0.10)
      this.posts.push([roadAt(d) + x, -d, s * 0.85])
      this.mold(d).mold.add(lump(s, s * 0.78, s * 0.95, { round: 10, tall: 7, bumps: 0.14, seed: d }), (p, n) => shade(shade(ROCK, MOSS, 0.35), ROCK2, clamp(p[1] / s * 0.9 + 0.25)).map(one => one * mix(0.7, 1.1, clamp(n[1]))), { at: [roadAt(d) + x, y, -d], turn: [random(), random() * TAU, 0] })
    }
    // Long banners, torn straight out by the wind.
    for (let d = this.from + 11, i = 0; d < this.to; d += random.between(9, 15), i++) {
      const side = i % 3 === 1 ? 1 : -1
      if (this.isBastion(d)) continue
      this.on(d, side * (HALF + 0.55), 0, m => this.banner(m, random.between(4.9, 5.9), CLOTH[i % CLOTH.length], random.between(2.0, 2.7), d))
    }
    // Watchmen in oilskins on a ledge behind the parapet: they hold up their lanterns and show the way.
    for (let d = this.from + 16, i = 0; d < this.to - 6; d += random.between(13, 24), i++) if (!this.isBastion(d, 1.5)) this.on(d, -(HALF + 1.05), 0, m => {
      m.add(box(1.0, 0.16, 1.5, { bevel: 0.04 }), C.beam, { at: [-0.15, 0.24, 0], grain: 2 })
      m.push(-0.10, 0.32, 0, Math.PI + random.between(-0.5, 0.2), 0, 0.10)
      folk(m, FOLK[(i * 5 + 1) % FOLK.length], { apron: i % 3 === 1 ? C.teal : C.gold, hat: false, size: 1.30, wave: true })
      m.add(turned([[0.38, 1.50], [0.36, 1.56], [0.27, 1.62], [0.25, 1.74], [0.15, 1.85], [0, 1.88]], 16), (i % 3 === 1 ? C.teal : C.gold).map(one => one * 1.05), { at: [0.03, 0, 0], sway: 0.012 })
      m.push(-0.13, 1.78, 0.60); hangLantern(m, 'glass', C.lamp, 1.25, 0.06); m.pop()
      m.pop()
    })
    for (const d of this.bastions) this.bastion(d, random)
    this.gate(this.from + 3.5, random)
  }

  banner(m, high, [one, two], long, seed) {
    m.add(rod([[0, -0.5, 0], [-0.02, high * 0.5, 0.01], [-0.20, high, 0.14]], t => 0.075 - t * 0.03, 8, 8), C.dark)
    m.add(lump(0.10, 0.10, 0.10, { round: 9, tall: 6 }), BRASS, { at: [-0.20, high + 0.06, 0.14] })
    const way = [-0.74, 0.67], stripes = 3
    for (let k = 0; k < stripes; k++) for (const flip of [false, true]) m.add(sheet((u, v) => {
      const w = (k + v) / stripes, t = u, out = long * t, tail = t > 0.72 ? (t - 0.72) / 0.28 * (0.5 - Math.abs(w - 0.5)) * 0.9 : 0
      const wave = 0.15 * Math.sin(t * 6.5 + seed) * t
      return [-0.18 + way[0] * (out - tail * long * 0.3) + wave * way[1], high - 0.15 - w * 0.80 * (1 - t * 0.25) - t * t * 0.30, 0.14 + way[1] * (out - tail * long * 0.3) - wave * way[0] + (flip ? 0.006 : 0)]
    }, 9, 1, { flip }), (p, n, u) => (k === 1 ? two : one).map(c => c * (0.86 + 0.18 * Math.sin(u * 6.5 + seed))), { sway: p => Math.hypot(p[0] + 0.18, p[2] - 0.14) * 0.055, glow: 0.12 })
  }

  // A round tower that swells out of the wall on the harbour side: lit windows, a pointed roof, and it goes by close.
  bastion(d, random) {
    this.posts.push([this.road.roadAt(d) - 5.1, -d, 2.5])
    this.on(d, -(HALF + 2.45), 0, m => {
      const low = levelAt(d) - 1.4 - this.road.grade(d), high = random.between(3.3, 4.3), roof = random.pick([C.teal, C.indigo, C.plum])
      const r = y => 2.05 + 0.30 * clamp((0.6 - y) / 4)
      for (let y = low, row = 0; y < high; row++) { // Ring by ring out of blocks.
        const h = Math.min(0.62, high - y), n = 11
        for (let i = 0; i < n; i++) {
          const a = (i + (row % 2) * 0.5) / n * TAU, tone = random.pick(this.stone).map(one => one * random.between(0.72, 0.95) * mix(0.55, 1, clamp((y + 1.5) / 3)))
          m.add(sheet((u, v) => { const b = a + (u - 0.5) * TAU / n * 0.975, R = r(y) + 0.035 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v); return [Math.cos(b) * R, y + 0.02 + v * (h - 0.035), Math.sin(b) * R] }, 3, 1, { flip: true }), tone)
        }
        y += h
      }
      m.add(turned([[1.98, low], [1.98, high]], 20), MORTAR)
      m.add(turned([[2.05, high - 0.05], [2.42, high + 0.10], [2.46, high + 0.34], [2.20, high + 0.40]], 22), STONE[2])
      for (let i = 0; i < 9; i++) { const a = i / 9 * TAU; m.add(box(0.44, 0.42, 0.34, { bevel: 0.05 }), STONE[i % 6], { at: [Math.cos(a) * 2.22, high + 0.58, Math.sin(a) * 2.22], turn: [0, -a + Math.PI / 2, 0] }) }
      m.add(turned([[1.62, high + 0.36], [1.60, high + 1.25]], 16), C.cream.map(one => one * 0.72))
      m.add(turned([[2.15, high + 1.10], [2.05, high + 1.22], [1.15, high + 2.25], [0.42, high + 3.35], [0.08, high + 4.1], [0, high + 4.15]], 18), (p, n, u) => roof.map(one => one * (0.80 + 0.24 * (Math.floor(u * 18) % 2)) * mix(0.8, 1.1, clamp((p[1] - high - 1) / 3))))
      m.add(lump(0.13, 0.13, 0.13, { round: 9, tall: 6 }), BRASS, { at: [0, high + 4.25, 0] })
      for (const a of [-0.55, 0.15, 0.85]) { // Windows towards the road and the runner.
        for (const [y, R, s] of [[1.75, r(1.75) + 0.02, 1], [high + 0.80, 1.63, 0.8]]) {
          const at = [Math.cos(a) * R, y, Math.sin(a) * R], turn = [0, -a + Math.PI / 2, 0]
          m.add(box(0.60 * s, 0.86 * s, 0.10, { bevel: 0.03 }), IRON, { at, turn }); m.add(box(0.44 * s, 0.70 * s, 0.14, { bevel: 0.03 }), [2.9, 1.5, 0.46], { at, turn, glow: 1 })
          m.add(box(0.05, 0.70 * s, 0.17, { bevel: 0.01 }), IRON, { at, turn })
        }
      }
      m.push(0, high + 3.2, 0); this.banner(m, 2.2, random.pick(CLOTH), 1.5, d); m.pop()
    })
  }

  // The way in and the way out: two stout towers and an arch with lanterns, high above every jump.
  gate(d, random) {
    this.on(d, 0, 0, m => {
      const low = levelAt(d) - 1.4 - this.road.grade(d)
      for (const s of [-1, 1]) {
        for (let y = low, row = 0; y < 5.2; row++) {
          const h = random.between(0.5, 0.7), tone = random.pick(this.stone)
          for (let i = 0; i < 4; i++) m.add(box(0.86, h - 0.03, 0.98, { bevel: 0.07, skew: 0.02, random }), tone.map(one => one * random.between(0.72, 0.98)), { at: [s * (HALF + 0.72 + (i % 2) * 0.84), y + h / 2, (i < 2 ? -0.5 : 0.5) + (row % 2) * 0.06] })
          y += h
        }
        m.add(box(2.1, 0.30, 2.3, { bevel: 0.08 }), STONE[2], { at: [s * (HALF + 1.14), 5.35, 0] })
        m.add(turned([[1.28, 5.5], [0.92, 6.2], [0.35, 7.2], [0, 7.5]], 4), C.teal.map(one => one * 0.9), { at: [s * (HALF + 1.14), 0, 0], turn: [0, Math.PI / 4, 0] })
        m.push(s * (HALF + 0.30), 3.3, 1.15); hangLantern(m, 'glass', C.lamp, 2.2, 0.01); m.pop()
      }
      for (let i = 0; i < 13; i++) { const a = mix(0.10, Math.PI - 0.10, i / 12), R = 3.25; m.add(box(0.90, 0.78, 1.25, { bevel: 0.07, skew: 0.02, random }), random.pick(this.stone).map(one => one * 0.95), { at: [Math.cos(a) * R, 3.7 + Math.sin(a) * R * 0.62, 0], turn: [0, 0, a - Math.PI / 2 + (a - Math.PI / 2) * -0.3] }) }
      for (const x of [-1.5, 0, 1.5]) { m.push(x, 5.05 - Math.abs(x) * 0.28, 0); hangLantern(m, 'round', C.lamp, 1.7, 0.05); m.pop() }
    })
  }
}

// A house of plaster with a steep roof, and its windows lit.
export function house(random, w, h, l, roof, { waits = 0, pale = 0.45 } = {}) {
  const m = new Mold({ waits }), wall = shade(C.cream, STONE[1], pale)
  m.add(box(w, h, l, { bevel: 0.05 }), p => wall.map(one => one * mix(0.55, 1, clamp(p[1] / h + 0.5))), { at: [0, h / 2, 0], glow: 0.16 })
  m.add(sheet((u, v) => { const t = u * 2 - 1; return [t * w * 0.62, h + (1 - Math.abs(t)) * w * 0.55 - 0.05, (v - 0.5) * l * 1.18] }, 4, 1, { flip: true }), (p, n, u, v) => roof.map(one => one * (0.9 + 0.2 * v)))
  for (const s of [-1, 1]) m.add({ p: [-w / 2, h, s * l / 2, w / 2, h, s * l / 2, 0, h + w * 0.47, s * l / 2], n: [0, 0, s, 0, 0, s, 0, 0, s], uv: [0, 0, 0, 0, 0, 0], i: s > 0 ? [0, 1, 2] : [0, 2, 1] }, wall)
  const beam = shade(C.dark, C.plum, 0.25), frame = shade(C.beam, C.cream, 0.15)
  for (const x of [-1, 1]) for (const z of [-1, 1]) m.add(box(0.13, h, 0.13, { bevel: 0.02 }), beam, { at: [x * w / 2, h / 2, z * l / 2] }) // Beams at the corners and under the roof, and a foot of stone.
  m.add(box(w + 0.16, 0.34, l + 0.16, { bevel: 0.04 }), STONE[2].map(one => one * 0.8), { at: [0, 0.10, 0] })
  for (const s of [-1, 1]) { m.add(box(0.12, 0.12, l * 1.16, { bevel: 0.02 }), beam, { at: [s * w * 0.60, h - 0.02, 0] }); for (const t of [-1, 1]) m.add(rod([[t * w * 0.64, h - 0.08, s * l * 0.59], [0, h + w * 0.55, s * l * 0.59]], 0.055, 5, 1), frame) }
  m.add(box(0.34, 0.8, 0.34, { bevel: 0.03 }), STONE[1], { at: [w * 0.28, h + w * 0.42, -l * 0.2] })
  const lit = (x, y, z, wide, deep) => {
    const on = random() < 0.80, far = wide < deep
    m.add(box(far ? 0.06 : wide + 0.16, 0.70, far ? deep + 0.16 : 0.06, { bevel: 0.015 }), frame, { at: [x, y, z] }); m.add(box(far ? 0.16 : wide + 0.24, 0.07, far ? deep + 0.24 : 0.16, { bevel: 0.015 }), frame, { at: [x, y - 0.36, z] })
    m.add(box(wide, 0.52, deep, { bevel: 0.02 }), on ? [3.1, 1.55, 0.46] : SHUT, { at: [x * 1.01, y, z * 1.004], glow: on ? 1 : 0 })
    if (on) m.add(box(far ? 0.10 : 0.04, 0.52, far ? 0.04 : 0.10, { bevel: 0.008 }), beam, { at: [x * 1.012, y, z * 1.006] })
  }
  for (let y = 0.95; y < h - 0.3; y += 1.15) { for (const s of [-1, 1]) for (const z of [-0.28, 0.24]) lit(s * w / 2, y, z * l, 0.08, 0.38); for (const x of [-0.26, 0.24]) lit(x * w, y, l / 2, 0.38, 0.08) }
  return m
}

// Across the harbour: the town climbs its hill with every window lit. And leaning palms on the stones between.
export function town(road, { from = PLACES.storm, to = PLACES.tower, seed = 77 } = {}) {
  const random = randomFrom(seed), molds = [], shores = [], roofs = [C.plum, C.teal, C.indigo, rgb('#8a5a4a')]
  const houses = Array.from({ length: 6 }, (_, i) => house(random, random.between(1.9, 2.8), [2.2, 3.4, 2.6, 4.4, 3.2, 2.0][i], random.between(2.0, 3.0), roofs[i % 4]))
  const palms = [0, 1, 2].map(i => { const m = new Mold(); palm(m, 5.2 + i * 0.7, -0.42 - i * 0.05, -0.75, randomFrom(seed + i), 9); return m })
  for (let d = from + 16; d < to; d += random.between(34, 48)) {
    const m = new Mold(), x0 = road.roadAt(d) - random.between(24, 31), z0 = -d, long = random.between(12, 17), deep = random.between(9, 12), tall = random.between(5, 9), level = levelAt(d)
    const height = (x, z) => { const r = Math.hypot(x / deep, z / long); return -1.4 + 2.0 * clamp((1.08 - r) * 5) + tall * clamp(1 - r * 1.05) ** 0.9 }
    m.push(x0, level, z0)
    m.add(sheet((u, v) => { const a = u * TAU, r = (1 - v) * 1.15, k = 1 + 0.08 * Math.sin(a * 5 + d), x = Math.cos(a) * r * deep * k, z = Math.sin(a) * r * long * k; return [x, height(x, z), z] }, 34, 16, { flip: true }), (p, n) => shade(ROCK, n[1] > 0.80 && p[1] > 0.7 ? MOSS.map(one => one * 0.7) : ROCK2, clamp(0.2 + n[1] * 0.4 + p[1] * 0.05)))
    for (let i = 0; i < 13; i++) { const a = random.between(-1.7, 1.7), r = random.between(0.18, 0.80), x = Math.cos(a) * r * deep, z = Math.sin(a) * r * long; m.stamp(random.pick(houses), [x, height(x, z) - 0.5, z], [0, random.pick([0, 0.3, -0.25, Math.PI / 2, 0.1]), 0], random.between(0.9, 1.25)) }
    for (let i = 0; i < 4; i++) { const a = random.between(-1.4, 1.4), x = Math.cos(a) * deep * 0.88, z = Math.sin(a) * long * 0.88; m.stamp(random.pick(palms), [x, height(x, z) - 0.2, z], [0, random.between(-0.3, 0.3), 0], random.between(0.85, 1.2)) }
    m.pop()
    shores.push({ x: x0, z: z0, reach: long * 1.2, distance: (X, Z) => (Math.hypot((X - x0) / deep, (Z - z0) / long) - 1.02) * deep })
    molds.push(m)
  }
  return { molds, shores }
}
