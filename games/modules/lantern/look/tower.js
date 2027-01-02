// Lantern Tower: the last climb, its plaza, the tower in the bay and everything around that waits for the light.
// All lamps here are dark at first. They catch one after the other just ahead of the runner; the bay waits until the lantern hangs (light.js, uKindle).
import { Mold, box, clamp, lump, mix, randomFrom, rgb, rod, shade, sheet, smooth, turned } from '../../../painting/mold.js'
import { HALF, PAINT as C, hangLantern } from '../../../painting/pier.js'
import { LEVEL, PLACES, real } from '../../../painting/mood.js'
import { FOLK, folk } from '../../../painting/folk.js'
import { palm } from '../../../painting/shore.js'
import { Wall, house } from './storm.js'

const TAU = Math.PI * 2, PATH = 2, BAY = 6
const PALE = ['#b9a9c9', '#a898be', '#c6b4c8', '#9d90b8', '#cbbccb', '#b0a0c2'].map(one => rgb(one)), ROCK = rgb('#4d4470'), ROCK2 = rgb('#7f6f97'), GRASS = rgb('#3f6f6c'), GRASS2 = rgb('#2d5560'), GOLD = rgb('#e0a548'), SLATE = rgb('#2e2850')
const CLOTHS = [C.teal, C.gold, C.indigo, C.plum, C.leaf]

// Where the tower stands, and its lamp: out in the bay on the left, so that it is free to see all the way up and at the end.
export const TOWER = { get d() { return PLACES.goal + 43 }, x: -35, size: 1.15 }
export const topOf = road => [road.roadAt(PLACES.goal) + TOWER.x, LEVEL + 0.4 + 27.6 * TOWER.size, -TOWER.d]

const lampOn = (m, x, y, z, size = 1) => { // A paper lantern that stands on a post.
  m.add(box(0.30 * size, 0.06 * size, 0.30 * size, { bevel: 0.015 }), C.dark, { at: [x, y + 0.03 * size, z] })
  m.add(box(0.24 * size, 0.40 * size, 0.24 * size, { bevel: 0.03 * size }), p => [3.0, mix(1.15, 1.85, clamp(1 - Math.abs(p[1]) * 4 / size)), mix(0.30, 0.78, clamp(1 - Math.abs(p[1]) * 4 / size))], { at: [x, y + 0.25 * size, z], glow: 1 })
  for (const a of [-1, 1]) for (const b of [-1, 1]) m.add(box(0.035 * size, 0.42 * size, 0.035 * size, { bevel: 0.008 }), C.dark, { at: [x + a * 0.125 * size, y + 0.25 * size, z + b * 0.125 * size] })
  m.add(turned([[0.25 * size, 0.44 * size], [0.23 * size, 0.48 * size], [0.07 * size, 0.60 * size], [0, 0.66 * size]], 4), SLATE, { at: [x, y, z], turn: [0, Math.PI / 4, 0] })
}

export class Climb extends Wall {
  constructor(road, { from = PLACES.tower, to = PLACES.goal + 19, seed = 52 } = {}) { super(road, { from, to, seed }) }
  get stone() { return PALE }
  mold(d) { const one = super.mold(d); one.mold.waits = one.deck.waits = d > this.from + 6 ? PATH : 0; return one }
  get garland() { return [[C.lamp], [C.lamp, C.teal], [C.lamp, C.gold, C.rose], [C.gold, C.lamp]] }
  lampSpots() { return this.pillars.flatMap((d, i) => [-1, 1].filter(side => (i + (side > 0 ? 1 : 0)) % 2 === 0).map(side => [d, side])) }
  plan(random) {
    this.bastions = []; this.pillars = []; this.strings = []
    for (let d = this.from + 2; d < this.to - 1; d += 2.35) this.pillars.push(d)
    for (let d = this.from + 15; d < PLACES.goal - 10; d += random.between(13, 18)) this.strings.push(d)
  }
  // How high the terraces stand, and where the bay opens on the left.
  climb(d, side) { return smooth(this.from + 4, real(868), d) * (side < 0 ? 1 - smooth(real(866), real(882), d) : 1) }

  sides(random) {
    const { roadAt, grade } = this.road
    this.models(random)
    // A low balustrade with a paper lantern on every fourth pillar, left and right in turn: enough to give the climb its beat, few enough to leave what stands on the way the brightest thing there.
    this.pillars.forEach((d, i) => {
      for (const side of [-1, 1]) this.on(d, side * (HALF + 0.34), 0, m => {
        const tone = PALE[(i * 2 + (side > 0 ? 1 : 0)) % 6].map(one => one * 0.86), lit = (i + (side > 0 ? 2 : 0)) % 4 === 0
        m.add(box(0.36, 0.80, 0.36, { bevel: 0.05 }), p => tone.map(one => one * mix(0.68, 1.05, clamp(p[1] / 0.8 + 0.5))), { at: [0, 0.34, 0] })
        m.add(box(0.48, 0.10, 0.48, { bevel: 0.03 }), tone.map(one => one * 1.12), { at: [0, 0.78, 0] })
        if (lit) lampOn(m, 0, 0.83, 0, 1.25); else m.add(lump(0.15, 0.15, 0.15, { round: 12, tall: 8 }), GOLD, { at: [0, 0.96, 0] })
      })
      if (i) for (const side of [-1, 1]) for (const [y, h, w] of [[0.60, 0.13, 0.26], [0.13, 0.16, 0.24]]) {
        const a = this.pillars[i - 1] + 0.18, b = d - 0.18
        this.rail(this.mold(d).mold, a, b, side * (HALF + 0.34), y, w, h, PALE[i % 6].map(one => one * 0.88))
      }
    })
    // Terraces on both sides, step by step higher, with the people who came to see it.
    for (const side of [-1, 1]) this.terraces(side, random)
    // The wall down to the sea, where there are no terraces.
    for (const side of [-1, 1]) for (let d = this.from; d < this.to; d += 2.6) this.mold(d).mold.add(sheet((u, v) => { const e = d + u * 2.6, x = HALF + 0.56 + 0.9 * v * v; return [roadAt(e) + side * x, grade(e) + mix(0.02, LEVEL - 1.2 - grade(e), v), -e] }, 2, 4, { flip: side > 0 }), (p, n, u, v) => shade(PALE[3], ROCK, 0.35 + v * 0.6).map(one => one * 0.72))
    // Gold laid into the stone under every garland: a band across, and a star in each lane.
    for (const d of [...this.strings, PLACES.goal - 2]) { const m = this.mold(d).deck
      for (const k of [-0.55, 0.55]) m.add(sheet((u, v) => { const x = (u - 0.5) * 5.1, e = d + k + (v - 0.5) * 0.09; return [roadAt(e) + x, grade(e) + 0.008, -e] }, 6, 1), GOLD, { glow: 0.25 })
      for (const x of [-1.7675, 0, 1.7675]) { const p = [], n = [], uv = [], i = [0]; i.pop(); p.push(roadAt(d) + x, grade(d) + 0.009, -d); n.push(0, 1, 0); uv.push(0, 0); for (let k = 0; k < 16; k++) { const a = k / 16 * TAU, r = k % 2 ? 0.14 : k % 4 ? 0.30 : 0.42, e = d + Math.sin(a) * r; p.push(roadAt(e) + x + Math.cos(a) * r, grade(e) + 0.009, -e); n.push(0, 1, 0); uv.push(0, 0); i.push(0, 1 + k, 1 + (k + 1) % 16) } m.add({ p, n, uv, i }, GOLD, { glow: 0.25 }) }
    }
    this.gate(PLACES.goal - 7.5, random)
    this.plaza(random)
  }
  rail(m, a, b, x, y, w, h, tone) {
    const { roadAt, grade } = this.road
    for (const [dx, dy, , ny, half, flip] of [[0, h / 2, 0, 1, w / 2, false], [-w / 2, 0, -1, 0, h / 2, true], [w / 2, 0, 1, 0, h / 2, false]]) m.add(sheet((u, v) => { const e = mix(a, b, v), s = (u - 0.5) * 2 * half; return [roadAt(e) + x + (ny ? s : dx), grade(e) + y + (ny ? dy : s * (flip ? 1 : -1)), -e] }, 1, 3), tone.map(one => one * (ny ? 1.12 : 0.80)))
  }

  models(random) {
    const roofs = [C.plum, C.teal, C.indigo, rgb('#7a4f74')]
    this.houses = Array.from({ length: 5 }, (_, i) => house(random, random.between(1.9, 2.6), [2.2, 3.3, 2.6, 4.2, 3.0][i], random.between(2.0, 2.8), roofs[i % 4], { waits: PATH, pale: 0.18 }))
    this.palms = [0, 1].map(i => { const m = new Mold(); palm(m, 4.6 + i, 0.26, 0.5, randomFrom(90 + i), 9); return m })
    this.people = Array.from({ length: 6 }, (_, i) => { const m = new Mold({ waits: PATH }); folk(m, FOLK[i % FOLK.length], { apron: CLOTHS[i % 5], hat: i % 2 === 0, size: 1.15, wave: true }); m.push(-0.16, 1.78, 0.66); hangLantern(m, 'glass', C.lamp, 1.15, 0.05); m.pop(); return m })
  }

  terraces(side, random) {
    const { roadAt, grade } = this.road, steps = [[3.35, 5.3, 0.34, 0.5], [5.3, 7.5, 0.9, 1.7], [7.5, 11.2, 1.5, 3.3]], top = (d, k) => { const t = this.climb(d, side); return mix(-3.6, steps[k][2] * Math.min(1, t * 5) + (steps[k][3] - steps[k][2]) * t, smooth(0, 0.06, t)) }
    for (let d = this.from + 4; d < this.to; d += 3) {
      if (Math.max(this.climb(d, side), this.climb(d + 3, side)) < 0.02) continue
      const m = this.mold(d).mold
      steps.forEach(([a, b], k) => {
        const edge = e => 0.25 * Math.sin(e * 0.43 + k * 2) * k, Y = e => grade(e) + top(e, k), below = e => grade(e) + (k ? top(e, k - 1) : -0.1)
        m.add(sheet((u, v) => { const e = d + v * 3; return [roadAt(e) + side * (mix(a, b + 0.3, u) + edge(e)), Y(e) + 0.02 * Math.sin(e * 3 + u * 5), -e] }, 2, 3, { flip: side < 0 }), (p, n, u, v) => shade(k ? GRASS : PALE[2].map(one => one * 0.72), k ? GRASS2 : PALE[1].map(one => one * 0.62), clamp(0.5 + 0.5 * Math.sin(v * 7 + u * 4 + d))), { glow: k ? 0.05 : 0.30 })
        m.add(sheet((u, v) => { const e = d + u * 3; return [roadAt(e) + side * (a + edge(e) + 0.03), mix(below(e) - 0.1, Y(e) + 0.10, v), -e] }, 2, 1, { flip: side > 0 }), SLATE)
        const rows = k === 2 ? 3 : 2
        for (let row = 0; row < rows; row++) for (let i = 0; i < 3; i++) { const tone = random.pick(PALE).map(one => one * random.between(0.80, 1.0)), off = (row % 2) * 0.5; m.add(sheet((u, v) => { const e = d + i + off + 0.02 + u * 0.96, t = (row + 0.03 + v * 0.94) / rows; return [roadAt(e) + side * (a + edge(e) - 0.03 - 0.03 * Math.sin(Math.PI * v)), mix(below(e) - 0.1, Y(e) + 0.10, t), -e] }, 1, 2, { flip: side > 0 }), (p, n, u, v) => tone.map(one => one * mix(0.46, 0.84, (row + v) / rows)), { glow: 0.14 }) }
        if (Math.min(this.climb(d, side), this.climb(d + 3, side)) > 0.05) m.add(sheet((u, v) => { const e = d + v * 3; return [roadAt(e) + side * (a + edge(e) + mix(-0.10, 0.22, u)), Y(e) + 0.11, -e] }, 1, 3, { flip: side < 0 }), PALE[4])
      })
      m.add(sheet((u, v) => { const e = d + u * 3; return [roadAt(e) + side * (11.4 + 2.2 * v + 0.5 * Math.sin(e * 0.7)), mix(grade(e) + top(e, 2), LEVEL - 1, v), -e] }, 3, 3, { flip: side > 0 }), (p, n, u, v) => shade(ROCK2, ROCK, v)) // The rock behind.
    }
    const ground = (d, k) => grade(d) + top(d, k) - grade(d)
    for (let d = this.from + 15, i = 0; d < this.to - 3; d += random.between(1.9, 5.2), i++) if (this.climb(d, side) > 0.08) this.on(d, side * random.between(3.95, 4.9), ground(d, 0), m => m.stamp(random.pick(this.people), [0, 0, 0], [0, (side < 0 ? Math.PI : 0) + random.between(-0.5, 0.5) * side - side * 0.25, 0], random.between(0.85, 1.12)))
    for (let d = this.from + 20; d < this.to - 2; d += random.between(4.0, 7.5)) if (this.climb(d, side) > 0.25) this.on(d, side * random.between(6.2, 6.9), ground(d, 1) - 0.1, m => random() < 0.3 ? m.stamp(random.pick(this.palms), [0, 0, 0], [0, random() * TAU, 0], random.between(0.75, 1)) : m.stamp(random.pick(this.houses), [0, 0, 0], [0, random.pick([0, 0.2, -0.2, Math.PI / 2]), 0], random.between(0.62, 0.78)))
    for (let d = this.from + 26; d < this.to - 2; d += random.between(3.6, 5.5)) if (this.climb(d, side) > 0.3) this.on(d, side * random.between(9.0, 10.2), ground(d, 2) - 0.2, m => random() < 0.2 ? m.stamp(random.pick(this.palms), [0, 0, 0], [0, random() * TAU, 0], random.between(0.9, 1.15)) : m.stamp(random.pick(this.houses), [0, 0, 0], [0, random.pick([0, 0.25, -0.2, Math.PI / 2]), 0], random.between(0.85, 1.1)))
    for (let d = this.from + 17; d < this.to - 2; d += random.between(5, 8)) if (this.climb(d, side) > 0.15) this.on(d, side * 5.12, ground(d, 0), m => lampOn(m, 0, 0, 0, 1.6)) // Lanterns along the first step.
  }

  // The gate to the plaza: a round arch with a gold edge, and lanterns in it.
  gate(d, random) {
    this.on(d, 0, 0, m => {
      for (const s of [-1, 1]) {
        for (let y = -0.4, row = 0; y < 4.4; row++) { const h = random.between(0.5, 0.66); m.add(box(1.12 - row * 0.03, h - 0.03, 1.2 - row * 0.03, { bevel: 0.07, skew: 0.015, random }), random.pick(PALE).map(one => one * random.between(0.84, 1)), { at: [s * (HALF + 1.02), y + h / 2, 0] }); y += h }
        m.add(box(1.34, 0.18, 1.42, { bevel: 0.05 }), GOLD, { at: [s * (HALF + 1.02), 4.52, 0] })
        m.push(s * (HALF + 1.02), 4.6, 0); lampOn(m, 0, 0, 0, 2.6); m.pop()
      }
      const R = 3.35, n = 15
      for (let i = 0; i < n; i++) { const a = mix(0.02, Math.PI - 0.02, i / (n - 1)), h = R * 0.72; m.add(box(0.74, 0.62, 1.0, { bevel: 0.06, skew: 0.015, random }), random.pick(PALE), { at: [Math.cos(a) * R, 4.15 + Math.sin(a) * h, 0], turn: [0, 0, Math.atan2(Math.sin(a) * R, Math.cos(a) * h) - Math.PI / 2] }) }
      for (const z of [-0.52, 0.52]) m.add(rod(Array.from({ length: 21 }, (_, i) => { const a = i / 20 * Math.PI; return [Math.cos(a) * (R - 0.30), 4.15 + Math.sin(a) * (R * 0.72 - 0.30), z] }), 0.055, 6, 30), GOLD)
      for (const x of [-1.9, -0.95, 0, 0.95, 1.9]) { m.push(x, 4.15 + Math.sqrt(1 - (x / R) ** 2) * R * 0.72 - 0.35, 0); hangLantern(m, 'round', C.lamp, x ? 1.5 : 2.3, 0.02); m.pop() }
    })
  }

  // The end of the way: a round place over the water with a sun laid into it.
  plaza(random) {
    const { roadAt, grade } = this.road, d0 = PLACES.goal + 6, x0 = roadAt(d0), y0 = grade(d0), m = this.mold(d0).deck, t = this.mold(d0).mold, R = 8.4
    this.center = [x0, y0, -d0]
    const floor = (x, z) => grade(-z) // It follows the road, so that nobody trips.
    for (let ring = 0; ring < 6; ring++) { // Only outside the road, which is laid already.
      const a0 = ring * 1.4 + 0.02, a1 = (ring + 1) * 1.4 - 0.02, n = 8 + ring * 6
      for (let i = 0; i < n; i++) {
        const mid = (i + 0.5) / n * TAU, x = Math.cos(mid) * (a0 + a1) / 2
        if (Math.abs(x) < HALF - 0.3 && Math.sin(mid) > -1) { const z = -d0 + Math.sin(mid) * (a0 + a1) / 2; if (Math.abs(x0 + x - roadAt(-z)) < HALF - 0.1 && -z < this.to) continue }
        const tone = random.pick(PALE).map(one => one * (ring % 2 ? 0.92 : 0.80))
        m.add(sheet((u, v) => { const a = (i + 0.01 + u * 0.98) / n * TAU, r = mix(a0, a1, v), X = x0 + Math.cos(a) * r, Z = -d0 + Math.sin(a) * r; return [X, floor(X, Z) - 0.035, Z] }, 3, 1, { flip: true }), tone, { glow: 0.35 })
      }
    }
    m.add(sheet((u, v) => { const a = u * TAU, r = (1 - v) * R, X = x0 + Math.cos(a) * r, Z = -d0 + Math.sin(a) * r; return [X, floor(X, Z) - 0.075, Z] }, 36, 4, { flip: true }), SLATE)
    t.add(sheet((u, v) => { const a = u * TAU, r = R + v * v * 1.2, X = x0 + Math.cos(a) * r, Z = -d0 + Math.sin(a) * r; return [X, mix(floor(X, Z), LEVEL - 1.2, v), Z] }, 40, 5), (p, n, u, v) => shade(PALE[3], ROCK, 0.2 + v * 0.7).map(one => one * 0.75))
    for (let i = 0; i < 30; i++) { // Lanterns around the edge, open where the road comes in.
      const a = i / 30 * TAU, X = x0 + Math.cos(a) * (R - 0.25), Z = -d0 + Math.sin(a) * (R - 0.25)
      if (Math.abs(X - roadAt(-Z)) < HALF + 0.7 && -Z < d0) continue
      t.push(X, floor(X, Z), Z, -a)
      t.add(box(0.34, 0.66, 0.34, { bevel: 0.05 }), PALE[i % 6].map(one => one * 0.85), { at: [0, 0.30, 0] })
      i % 2 ? t.add(lump(0.14, 0.14, 0.14, { round: 10, tall: 7 }), GOLD, { at: [0, 0.74, 0] }) : lampOn(t, 0, 0.63, 0, 1.25)
      t.add(box(0.16, 0.12, 1.50, { bevel: 0.03 }), PALE[4], { at: [0, 0.50, -0.85] })
      t.pop()
    }
  }
}

// The tower itself: cream and indigo, with a stair of lamps winding up it and a lantern as big as a house on top.
export function lanternTower() {
  const m = new Mold({ waits: BAY }), cream = rgb('#f3e2d6'), high = 24
  const shape = [[0, 4.1], [2, 3.35], [5, 2.85], [10, 2.45], [16, 2.10], [21, 1.95], [high, 1.95]]
  const wide = y => { for (let i = 1; i < shape.length; i++) if (y <= shape[i][0]) return mix(shape[i - 1][1], shape[i][1], (y - shape[i - 1][0]) / (shape[i][0] - shape[i - 1][0])); return 1.95 }
  const base = 3.0
  m.add(sheet((u, v) => { const a = u * TAU, r = 1 - v, k = 1 + 0.16 * Math.sin(a * 3 + 1) + 0.08 * Math.sin(a * 5), step = Math.floor((1 - r) * 4 + 0.35 * Math.sin(a * 2)) / 4; return [Math.cos(a) * r * 14 * k, -2 + 5.4 * mix(smooth(1.05, 0.2, r), step, 0.35), Math.sin(a) * r * 12 * k] }, 48, 18, { flip: true }), (p, n) => shade(n[1] > 0.75 && p[1] > 0.2 ? GRASS : ROCK2, ROCK, clamp(0.55 - p[1] * 0.14 - n[1] * 0.3)))
  m.push(0, base, 0)
  m.add(turned(Array.from({ length: 41 }, (_, i) => { const y = i / 40 * high; return [wide(y), y] }), 28), p => { const band = Math.floor((p[1] - 1.5) / 4.5) % 2 === 1 && p[1] > 1.5; return (band ? C.indigo.map(one => one * 1.15) : cream).map(one => one * mix(0.78, 1.02, clamp(p[1] / 8))) }, { glow: 0.10 })
  const turns = 3.6, stair = 46 // The stair goes round on the outside.
  for (let i = 0; i < stair * 2; i++) { const t = i / (stair * 2), a = t * turns * TAU, y = 0.6 + t * (high - 3.4), r = wide(y) + 0.30; m.add(box(0.72, 0.20, 0.52, { bevel: 0.03 }), PALE[i % 6], { at: [Math.cos(a) * r, y, Math.sin(a) * r], turn: [0, -a, 0] }) }
  for (let i = 0; i < stair; i++) { const t = (i + 0.5) / stair, a = t * turns * TAU, y = 0.7 + t * (high - 3.4), r = wide(y) + 0.58; lampOn(m, Math.cos(a) * r, y + 0.05, Math.sin(a) * r, 1.15) }
  for (let i = 0; i < 9; i++) { const y = 2.6 + i * 2.3, a = 1.1 + i * 1.9, r = wide(y) + 0.02; m.add(box(0.16, 1.15, 0.74, { bevel: 0.05 }), SLATE, { at: [Math.cos(a) * r, y, Math.sin(a) * r], turn: [0, -a, 0] }); m.add(box(0.20, 0.90, 0.50, { bevel: 0.05 }), [3.0, 1.5, 0.46], { at: [Math.cos(a) * r, y, Math.sin(a) * r], turn: [0, -a, 0], glow: 1 }) }
  m.add(turned([[1.95, high - 0.9], [2.5, high - 0.2], [3.1, high], [3.2, high + 0.28], [2.0, high + 0.30]], 30), PALE[4])
  m.add(turned([[3.14, high + 0.02], [3.26, high + 0.10], [3.22, high + 0.20]], 30), GOLD)
  for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; m.add(rod([[Math.cos(a) * 2.95, high + 0.25, Math.sin(a) * 2.95], [Math.cos(a) * 2.95, high + 1.05, Math.sin(a) * 2.95]], 0.05, 5, 1), SLATE) }
  m.add(rod(Array.from({ length: 31 }, (_, i) => [Math.cos(i / 30 * TAU) * 2.95, high + 1.05, Math.sin(i / 30 * TAU) * 2.95]), 0.07, 6, 30), GOLD)
  // The great lantern: paper between ribs, round like the ones on the pier.
  const body = t => 1.55 + 0.62 * Math.sin(t * Math.PI) ** 0.8
  m.add(turned(Array.from({ length: 17 }, (_, i) => [body(i / 16), high + 0.5 + i / 16 * 3.8]), 30), p => { const t = clamp((p[1] - high - 0.5) / 3.8), core = 0.78 + 0.45 * Math.sin(t * Math.PI), rib = 0.86 + 0.14 * Math.abs(Math.sin(t * 24)); return [3.4 * core * rib, 2.0 * core * rib, 0.82 * core * rib] }, { glow: 1 })
  for (let i = 0; i < 10; i++) { const a = i / 10 * TAU; m.add(rod(Array.from({ length: 9 }, (_, k) => [Math.cos(a) * (body(k / 8) + 0.05), high + 0.5 + k / 8 * 3.8, Math.sin(a) * (body(k / 8) + 0.05)]), 0.055, 5, 10), SLATE) }
  m.add(turned([[2.9, high + 4.15], [2.75, high + 4.42], [1.7, high + 5.1], [0.9, high + 6.1], [0.30, high + 6.9], [0, high + 7.0]], 10), (p, n, u) => C.indigo.map(one => one * (0.95 + 0.25 * (Math.floor(u * 10) % 2))))
  m.add(turned([[2.92, high + 4.10], [3.0, high + 4.2], [2.86, high + 4.34]], 10), GOLD)
  m.add(lump(0.30, 0.34, 0.30, { round: 12, tall: 9 }), GOLD, { at: [0, high + 7.2, 0] }); m.add(rod([[0, high + 7.2, 0], [0, high + 8.7, 0]], t => 0.09 * (1 - t) + 0.015, 6, 2), GOLD)
  m.pop()
  const random = randomFrom(7), roofs = [C.plum, C.teal, C.indigo]
  for (let i = 0; i < 9; i++) { const a = 0.3 + i * 0.62, r = 7.2 + (i % 3) * 1.4; m.stamp(house(random, 1.9, 2.1 + (i % 3) * 0.6, 2.1, roofs[i % 3], { waits: BAY, pale: 0.45 }), [Math.cos(a) * r, 1.9 - (r - 7) * 0.45, Math.sin(a) * r * 0.86], [0, a, 0], 0.95) }
  for (let i = 0; i < 6; i++) { const a = 0.9 + i * 1.07, one = new Mold(); palm(one, 5.5, 0.22, a, randomFrom(3 + i), 8); m.stamp(one, [Math.cos(a) * 8.6, 1.0, Math.sin(a) * 7.4]) }
  return m.pour()
}

// Around the bay: hills with a town on each, a village on stilts, boats and lanterns on the water. All of it dark until the tower shines.
export function bay(road) {
  const random = randomFrom(61), molds = [], shores = [], roofs = [C.plum, C.teal, C.indigo, rgb('#7a4f74')], x0 = road.roadAt(PLACES.goal), z0 = -PLACES.goal
  const houses = Array.from({ length: 6 }, (_, i) => house(random, random.between(1.9, 2.8), [2.2, 3.4, 2.6, 4.6, 3.2, 2.0][i], random.between(2.0, 3.0), roofs[i % 4], { waits: BAY, pale: 0.62 }))
  const palms = [0, 1].map(i => { const m = new Mold(); palm(m, 5.4 + i, 0.3, 0.4, randomFrom(40 + i), 8); return m })
  const hill = (side, far, wide, deep, tall, count) => {
    const m = new Mold({ waits: BAY }), a = side * Math.PI / 180, X = x0 + Math.sin(a) * far, Z = z0 - Math.cos(a) * far
    const height = (x, z) => { const r = Math.hypot(x / wide, z / deep); return -1.4 + 2.0 * clamp((1.08 - r) * 5) + tall * clamp(1 - r * 1.05) ** 0.85 * (0.9 + 0.1 * Math.sin(x * 0.4 + side)) }
    m.push(X, LEVEL, Z, -a)
    m.add(sheet((u, v) => { const b = u * TAU, r = (1 - v) * 1.15, k = 1 + 0.08 * Math.sin(b * 5 + side), x = Math.cos(b) * r * wide * k, z = Math.sin(b) * r * deep * k; return [x, height(x, z), z] }, 40, 16, { flip: true }), (p, n) => shade(n[1] > 0.7 && p[1] > 0.6 ? GRASS2 : ROCK2, ROCK, clamp(0.5 - n[1] * 0.35)))
    for (let i = 0; i < count; i++) { const b = random.between(0.05, 0.95) * Math.PI, r = random.between(0.12, 0.84), x = Math.cos(b) * r * wide, z = Math.sin(b) * r * deep, s = random.between(0.95, 1.45) * (1 + far / 260); m.stamp(random.pick(houses), [x, height(x, z) - 0.5, z], [0, random.pick([0, 0.3, -0.25, Math.PI / 2]), 0], s) }
    for (let i = 0; i < count / 4; i++) { const b = random.between(0.1, 0.9) * Math.PI, x = Math.cos(b) * wide * 0.9, z = Math.sin(b) * deep * 0.9; m.stamp(random.pick(palms), [x, height(x, z) - 0.2, z], [0, random() * TAU, 0], random.between(0.9, 1.4)) }
    m.pop(); molds.push(m)
  }
  for (const one of [[-88, 62, 20, 15, 7, 18], [-66, 104, 34, 20, 13, 30], [-45, 168, 54, 24, 19, 36], [-24, 128, 30, 20, 12, 26], [-8, 176, 46, 24, 20, 32], [14, 120, 36, 20, 12, 24], [38, 92, 26, 18, 9, 14]]) hill(...one)
  const m = new Mold({ waits: BAY }) // Lanterns on the water, thick near the plaza and thinner further out, and never in the tower's rock.
  for (let i = 0; i < 230; i++) {
    const a = random.between(-100, 42) * Math.PI / 180, far = 13 + 105 * random() ** 1.5, X = x0 + Math.sin(a) * far, Z = z0 - 4 - Math.cos(a) * far, s = random.between(0.60, 0.95) * (1 + far / 70)
    if (Math.hypot(X - x0 - TOWER.x, Z + TOWER.d) < 19 || Math.abs(X - road.roadAt(-Z)) < 12 && -Z < PLACES.goal + 19) continue
    m.add(box(0.34, 0.34, 0.34, { bevel: 0.05 }), p => [3.2, mix(1.35, 2.3, clamp(0.6 - p[1] * 2)), mix(0.42, 1.25, clamp(0.6 - p[1] * 2))], { at: [X, LEVEL + 0.24 * s, Z], turn: [0, random() * 3, 0], size: s, glow: 1 })
    m.add(box(0.5, 0.06, 0.5, { bevel: 0.02 }), C.dark, { at: [X, LEVEL + 0.04 * s, Z], size: s })
  }
  molds.push(m)
  const [tx, , tz] = topOf(road)
  shores.push({ x: tx, z: tz, reach: 18, distance: (X, Z) => (Math.hypot((X - tx) / 14.5, (Z - tz) / 12.5) - 0.97) * 13 })
  return { molds, shores }
}
