// Mangrove Cut: a narrow way through the trees. They stand in still water on arching roots, lean in from both sides and close overhead;
// green and gold light falls through the holes. Speed comes from what goes by close: roots, ferns, trunks, arches.
import { Mold, box, clamp, lump, mix, randomFrom, rgb, rod, shade, sheet, smooth, turned } from '../../../painting/mold.js'
import { HALF, PAINT as C, Pier, hangLantern, lash } from '../../../painting/pier.js'
import { PLACES, levelAt, real } from '../../../painting/mood.js'
import { hut } from '../../../painting/shore.js'

const TAU = Math.PI * 2
const BARK = rgb('#6b5a4e'), BARK2 = rgb('#3a3540'), WET = rgb('#24383a'), MOSS = rgb('#5f9a4e'), LIT = rgb('#9dbb4c'), LEAF = rgb('#3c9160'), DEEP = rgb('#12504f'), NIGHT = rgb('#0d3340'), JADE = [0.55, 2.1, 1.55], PINK = rgb('#f2b3c6')
const V = (a, b, c) => [a, b, c]

// A cushion of leaves, built like the clouds over the pier: a few round billows, light on top and deep below, and single leaves along the outline.
function leaves(m, at, r, random, { flat = 0.60, count = 40, dark = 0, billows = 6, fine = 0 } = {}) {
  const lit = shade(LIT, LEAF, 0.10 + dark), middle = shade(LEAF, DEEP, 0.12 + dark), low = shade(DEEP, NIGHT, 0.35 + dark * 0.6)
  const tone = up => up > 0.15 ? shade(middle, lit, clamp((up - 0.15) * 1.25) ** 1.4) : shade(low, middle, clamp((up + 0.75) * 1.1))
  const parts = [[0, 0.06, 0, 0.74]]
  for (let i = 0; i < billows; i++) { const a = (i + random.between(-0.25, 0.25)) / billows * TAU; parts.push([Math.cos(a) * 0.56, random.between(-0.14, 0.16), Math.sin(a) * 0.56, random.between(0.36, 0.50)]) }
  for (const [x, y, z, size] of parts) m.add(lump(r * size, r * size * (flat + 0.16), r * size, { round: (size > 0.6 ? 12 : 10) + fine, tall: (size > 0.6 ? 7 : 6) + Math.round(fine / 2) }), (p, n) => tone(n[1] * 0.62 + (y + p[1] / r) * 0.9 - (1 - size) * 0.1), { at: [at[0] + x * r, at[1] + y * r, at[2] + z * r], sway: 0.05, shift: 'leaf' })
  if (!count) return
  const out = { p: [], n: [], uv: [], i: [] }, tones = []
  for (let i = 0; i < count; i++) {
    const [px, py, pz, size] = random.pick(parts), a = random() * TAU, e = Math.asin(random.between(-0.25, 0.95)), c = Math.cos(e), dir = [Math.cos(a) * c, Math.sin(e), Math.sin(a) * c], R = r * size * 0.97, long = random.between(0.22, 0.42), w = long * 0.24
    const base = [px * r + dir[0] * R, py * r + dir[1] * R * (flat + 0.16), pz * r + dir[2] * R], way = [dir[0] * 0.75 - Math.sin(a) * 0.45, dir[1] * 0.5 + 0.15 - random() * 0.6, dir[2] * 0.75 + Math.cos(a) * 0.45], side = [-Math.sin(a) * 0.8, 0.5, Math.cos(a) * 0.8]
    const k = out.p.length / 3, mid = base.map((one, q) => one + way[q] * long * 0.45), tip = base.map((one, q) => one + way[q] * long)
    for (const q of [base, mid.map((one, t) => one + side[t] * w), tip, mid.map((one, t) => one - side[t] * w)]) { out.p.push(...q); out.n.push(dir[0] * 0.6, dir[1] * 0.6 + 0.5, dir[2] * 0.6); out.uv.push(0, 0); tones.push(tone(dir[1] * 0.6 + py + 0.30).map(one => one * 1.06)) }
    out.i.push(k, k + 1, k + 2, k, k + 2, k + 3, k, k + 2, k + 1, k, k + 3, k + 2)
  }
  let j = 0; m.add(out, () => tones[j++], { at, sway: 0.07 })
}
const bark = (p, n) => shade(shade(BARK2, BARK, clamp(0.55 + n[1] * 0.4 + n[0] * 0.25)), MOSS, clamp(n[1] * 1.3 - 0.35) * 0.75)

// A tree on its roots. Its foot is the water; it leans to +x by `lean`.
function mangrove(random, { tall = 9, lean = 1.6, crown = 2.2, roots = 9, plain = false } = {}) {
  const m = new Mold(), knee = random.between(2.1, 3.0), top = [lean, tall, random.between(-0.6, 0.6)]
  const trunk = [V(0, knee - 0.3, 0), V(lean * 0.10, knee + 1.4, 0.15), V(lean * 0.42, tall * 0.68, -0.15), V(...top)]
  m.add(rod(trunk, t => 0.34 * (1 - t * 0.55) + 0.10 * (1 - t) ** 6, 9, 12), bark)
  for (let i = 0; i < roots; i++) { // Each comes out of the trunk, arches over and goes down into the water.
    const a = i / roots * TAU + random.between(-0.25, 0.25), r = random.between(1.15, 2.35), h = knee + random.between(-0.5, 0.9), x = Math.cos(a), z = Math.sin(a)
    m.add(rod([V(x * 0.05, h, z * 0.05), V(x * r * 0.45, h - 0.05 + random.between(0, 0.3), z * r * 0.45), V(x * r * 0.86, h * 0.45, z * r * 0.86), V(x * r, -0.9, z * r)], t => 0.135 - t * 0.055, 6, 9), (p, n) => shade(bark(p, n), WET, clamp(0.8 - p[1] * 0.7)))
  }
  const ends = [top]
  for (let i = 0; i < 4; i++) { const t = random.between(0.55, 0.9), a = random() * TAU, r = random.between(1.3, 2.4), y = mix(knee, tall, t), from = V(lean * t * t, y, 0), to = V(lean * t * t + Math.cos(a) * r, y + random.between(0.6, 1.5), Math.sin(a) * r); ends.push(to); m.add(rod([from, V(mix(from[0], to[0], 0.5), mix(y, to[1], 0.3), mix(0, to[2], 0.5)), to], t2 => 0.13 - t2 * 0.07, 6, 5), bark) }
  ends.forEach((end, i) => { leaves(m, [end[0], end[1] + 0.3, end[2]], crown * (i ? random.between(0.62, 0.85) : 1), random, plain ? { billows: 4, count: 0 } : { billows: i ? 5 : 6, count: 0 }); if (i % 2 && !plain) leaves(m, [end[0] + random.between(-1, 1), end[1] - 0.25, end[2] + random.between(-1, 1)], crown * 0.5, random, { count: 14, billows: 4 }) })
  for (let i = 0; i < 5; i++) { const end = random.pick(ends), x = end[0] + random.between(-1, 1), z = end[2] + random.between(-1, 1), long = random.between(0.5, 1.3); m.add(rod([V(x, end[1] - 0.2, z), V(x + 0.08, end[1] - 0.2 - long * 0.5, z), V(x, end[1] - 0.2 - long, z)], t => 0.022 - t * 0.010, 4, 5), shade(MOSS, DEEP, 0.35), { sway: p => (end[1] - p[1]) * 0.05 }) }
  return m
}
function fern(random, size = 1) {
  const m = new Mold()
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * TAU + random.between(-0.2, 0.2), long = size * random.between(0.7, 1.1), up = random.between(0.5, 0.95)
    for (const flip of [false, true]) m.add(sheet((u, v) => { const t = v, w = (u - 0.5) * 0.24 * size * Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.1)) * (1 - t * 0.25), r = long * t, y = long * up * (t * 1.5 - t * t * 1.25) - Math.abs(u - 0.5) * 0.10 * size; return [Math.cos(a) * r - Math.sin(a) * w, y, Math.sin(a) * r + Math.cos(a) * w] }, 2, 6, { flip }), (p, n, u, v) => shade(shade(DEEP, LEAF, 0.5), LIT, clamp(v * 0.9 + (Math.floor(v * 14) % 2) * 0.16)), { sway: p => Math.hypot(p[0], p[2]) * 0.10 })
  }
  return m
}

export class Cut extends Pier {
  constructor(road, { from = PLACES.grove, to = PLACES.storm - 3, seed = 64 } = {}) { super(road, { from, to, seed }) }
  get woods() { const mossy = (tone, k) => shade(tone, rgb('#5d8a78'), k).map(one => one * 0.80); return [mossy(C.honey, 0.30), mossy(C.honey2, 0.42), mossy(C.honey3, 0.25), mossy(C.honey5, 0.5), mossy(C.honey, 0.55), mossy(C.honey4, 0.35)] }
  plan() { this.stalls = []; this.strings = []; this.tall = [] }
  petals() {}

  sides(random) {
    const { roadAt, grade } = this.road, { from, to } = this
    const kinds = [[9.0, 1.7, 2.3], [10.5, 2.5, 2.6], [8.2, 1.1, 2.0], [11.5, 3.0, 2.8]].map(([tall, lean, crown]) => mangrove(random, { tall, lean, crown }))
    const distant = [[9.5, 1.5, 2.6], [11, 2.2, 2.9]].map(([tall, lean, crown]) => mangrove(random, { tall, lean, crown, roots: 6, plain: true }))
    const ferns = [0.75, 1.0, 1.25].map(size => fern(random, size)), dark = [0, 1, 2].map(i => { const m = new Mold(); leaves(m, [0, 0, 0], 3.2, random, { count: 0, dark: 0.34 + i * 0.16, flat: 0.72, billows: i ? 5 : 7, fine: i ? 2 : 5 }); return m }), cushions = [0, 1, 2].map(() => { const m = new Mold(); leaves(m, [0, 0, 0], 1.5, random, { count: 30, flat: 0.45 }); return m })
    this.shafts = []
    const open = d => smooth(from + 2, from + 14, d) * (1 - smooth(to - 34, to - 6, d)) // How closed the wood is here.
    // A beam along each edge, and round posts that carry the way.
    for (const s of [-1, 1]) for (let d = from; d < to;) { const long = random.between(3.5, 6), a = d + 0.03, b = Math.min(to, d + long) - 0.03; this.edge(a, b, s * (HALF + 0.07), random); d += long }
    for (let d = from + 1.5; d < to; d += 3.1) for (const s of [-1, 1]) { const low = levelAt(d) - 0.9 - grade(d); this.posts.push([roadAt(d) + s * (HALF + 0.12), -d, 0.14]); this.on(d, s * (HALF + 0.12), 0, m => m.add(rod([V(0.05 * s, low, 0), V(0, 0.02, 0)], 0.13, 8, 3), (p, n) => shade(BARK2, WET, clamp(-p[1] * 0.5)))) }
    // Trees on both sides, the near ones leaning over the way.
    for (const side of [-1, 1]) {
      for (let d = from + 1; d < to; d += random.between(4.2, 6.6)) {
        const far = random.between(4.5, 6.0) + (side > 0 && d < real(286) ? 1.3 : 0.8), X = roadAt(d) + side * far, size = random.between(0.85, 1.08)
        if (random() > 0.35 + open(d)) continue
        this.posts.push([X, -d, 1.2]); this.mold(d).mold.stamp(random.pick(kinds), [X, levelAt(d), -d], [0, (side > 0 ? Math.PI : 0) + random.between(-0.55, 0.55), 0], size)
      }
      for (let d = from + 4; d < to; d += random.between(7, 10)) { const X = roadAt(d) + side * random.between(8.5, 12); this.mold(d).back.stamp(random.pick(distant), [X, levelAt(d), -d], [0, random() * TAU, 0], random.between(1.0, 1.3)) }
      // Behind them the wood is a dark wall of leaves, and behind that another one.
      for (let d = from + 2; d < to + 6; d += random.between(3.2, 4.6)) for (const [x, y, s] of [[13.5, 0.6, 1.1], [14.5, 4.2, 1.25], [17, 8.2, 1.35]]) if (random() < 0.5 + open(d)) this.mold(Math.min(d, to - 1)).back.stamp(dark[Math.min(2, Math.floor(y / 3))], [roadAt(d) + side * (x + random.between(-1, 1)), levelAt(d) + y + 1.0, -d], [0, random() * TAU, 0], s * random.between(0.9, 1.15))
      // Close to the boards: ferns, and roots that reach up to the edge.
      for (let d = from + 2; d < to; d += random.between(1.5, 3.4)) if (!this.lampPosts.some(([e, s]) => s === side && Math.abs(e - d) < 0.7)) {
        const low = levelAt(d) - grade(d)
        if (random() < 0.60) this.on(d, side * random.between(2.98, 3.35), 0, m => { m.add(lump(0.42, 0.30, 0.46, { round: 9, tall: 6, bumps: 0.14, seed: d }), (p, n) => shade(BARK2, MOSS, clamp(n[1] * 0.9)), { at: [0, -0.26, 0] }); m.add(rod([V(0, -0.3, 0), V(side * 0.15, low - 0.5, 0)], 0.16, 6, 2), BARK2); m.stamp(random.pick(ferns), [0, -0.12, 0], [0, random() * TAU, 0], random.between(0.55, 0.92)) })
        else this.on(d, side * 3.05, 0, m => m.add(rod([V(side * 1.9, low - 0.4, random.between(-0.5, 0.5)), V(side * 0.9, 0.5 + random() * 0.4, 0), V(0.0, 0.30 + random() * 0.35, random.between(-0.3, 0.3)), V(side * 0.05, low - 0.4, random.between(-0.6, 0.6))], t => 0.10 + 0.05 * Math.sin(t * Math.PI), 7, 10), (p, n) => shade(bark(p, n), WET, clamp(-0.4 - p[1] * 0.5))))
      }
    }
    // The roof: cushions of leaves above the way, with holes, and light that comes down through them.
    for (let d = from + 8; d < to - 8; d += random.between(1.5, 2.9)) if (random() < open(d) * 0.92) { const x = random.between(-5.0, 5.0); this.on(d, x, random.between(6.3, 8.2) - Math.abs(x) * 0.16, m => m.stamp(random.pick(cushions), [0, 0, 0], [0, random() * TAU, 0], random.between(0.42, 0.98))) }
    for (let d = from + 10; d < to - 20; d += random.between(6.5, 11)) this.shafts.push([roadAt(d) + random.between(-5.5, 3.5), grade(d), -d, random.between(0.7, 1.7), random.between(0.55, 1), random()])
    // Arches of root over the way, each with its lantern.
    for (let d = from + 21, i = 0; d < to - 16; d += random.between(19, 27), i++) this.arch(d, random, ferns, cushions, i)
    this.arch(from + 3.2, random, ferns, cushions, 0, 1.18)
    // Crooked lamps.
    for (const [d, side] of this.lampPosts) this.on(d, side * (HALF + 0.30), 0, m => {
      const high = random.between(3.3, 3.7), a = -side
      m.add(rod([V(side * 0.10, -2.2, 0), V(0, 0.5, 0.04), V(side * 0.12, high * 0.7, -0.05), V(a * 0.10, high + 0.15, 0), V(a * 0.55, high + 0.20, 0.03)], t => 0.085 - t * 0.045, 7, 12), bark)
      m.push(0, 0, 0); lash(m, 0.088, 0.42, shade(MOSS, C.rope, 0.5)); m.pop()
      m.push(a * 0.52, high + 0.16, 0.03); hangLantern(m, 'glass', C.lamp, 1.45, 0.03); m.pop()
    })
    // Small lights: mushrooms on the roots, and water lilies.
    for (let d = from + 3; d < to - 3; d += random.between(1.6, 3.2)) { const side = random() < 0.5 ? -1 : 1; this.on(d, side * random.between(2.86, 3.15), -0.04, m => { for (let k = 0; k < 3; k++) { const s = random.between(0.6, 1.15), x = random.between(-0.10, 0.16) * side, z = random.between(-0.22, 0.22); m.add(rod([V(x, -0.10, z), V(x + 0.01, 0.10 * s, z)], 0.018 * s, 5, 1), C.cream); m.add(turned([[0.075 * s, 0.085 * s], [0.070 * s, 0.115 * s], [0.04 * s, 0.145 * s], [0, 0.155 * s]], 9), JADE, { at: [x + 0.01, 0, z], glow: 0.5 }); m.add(turned([[0.0, 0.088 * s], [0.073 * s, 0.084 * s]], 9), C.cream.map(one => one * 0.6), { at: [x + 0.01, 0, z] }) } }) }
    for (let d = from + 2; d < to - 26; d += random.between(0.7, 1.6)) { const side = random() < 0.5 ? -1 : 1, X = roadAt(d) + side * random.between(3.5, 8.5), s = random.between(0.35, 0.75), turn = random() * TAU, m = this.mold(d).mold
      m.add(sheet((u, v) => { const a = 0.25 + u * (TAU - 0.5), r = v * s; return [Math.cos(a) * r, 0.02 + 0.03 * v ** 6, Math.sin(a) * r] }, 14, 2), (p, n, u, v) => shade(shade(LEAF, DEEP, 0.3), LIT, 0.25 + v * 0.3), { at: [X, levelAt(d), -d], turn: [0, turn, 0] })
      if (random() < 0.28) for (let k = 0; k < 11; k++) { const a = k / 11 * TAU, inner = k % 2; m.add(lump(0.05, 0.13, 0.03, { round: 6, tall: 5 }), (p) => shade(PINK, C.cream, clamp(0.5 - p[1] * 4)).map(one => one * 1.15), { at: [X + Math.cos(a) * (inner ? 0.05 : 0.11), levelAt(d) + 0.14, -d + Math.sin(a) * (inner ? 0.05 : 0.11)], turn: [Math.sin(a) * (inner ? 0.3 : 0.8), 0, -Math.cos(a) * (inner ? 0.3 : 0.8)], glow: 0.25 }) } }
    // Three houses between the trees: somebody lives here.
    for (const [spot, side] of [[246, -1], [318, 1], [371, -1]]) { const d = real(spot), X = roadAt(d) + side * 7.6, m = this.mold(d).mold; m.push(X, levelAt(d) + 2.6, -d, side * 0.35); hut(m, random, { wide: 2.7 }); m.push(1.7, 1.4, 1.6); hangLantern(m, 'round', C.lamp, 1.6, 0.04); m.pop(); m.pop() }
  }

  edge(a, b, x, random) {
    const { roadAt, grade } = this.road, m = this.mold(a).mold, tone = shade(C.beam, rgb('#5f7a4a'), random.between(0.25, 0.6)), steps = Math.max(2, Math.round((b - a) / 1.1))
    const line = [[-0.10, -0.16, -1, 0], [-0.10, 0.09, -1, 0], [-0.06, 0.13, 0, 1], [0.06, 0.13, 0, 1], [0.10, 0.09, 1, 0], [0.10, -0.16, 1, 0]], out = { p: [], n: [], uv: [], i: [] }
    for (let j = 0; j <= steps; j++) for (const [px, py, nx, ny] of line) { const d = mix(a, b, j / steps); out.p.push(roadAt(d) + x + px, grade(d) + py + 0.015 * Math.sin(d * 2), -d); out.n.push(nx, ny, 0); out.uv.push((d - a) * 0.5, clamp(px / 0.2 + 0.5)) }
    for (let j = 0; j < steps; j++) for (let i = 0; i < 5; i++) { const k = j * 6 + i, c = k + 6; out.i.push(k, k + 1, c, k + 1, c + 1, c) }
    m.add(out, (p, n) => tone.map(one => one * (n[1] > 0.5 ? 1.1 : 0.65)), { grain: Math.floor(random() * 8), shift: random() })
  }

  arch(d, random, ferns, cushions, i, size = 1) {
    this.on(d, 0, 0, m => {
      const low = levelAt(d) - 0.6 - this.road.grade(d), high = random.between(5.4, 5.9) * size
      for (let k = 0; k < 4; k++) { // Several roots wound around each other.
        const o = k * 1.6, w = (3.9 + 0.35 * Math.sin(o * 2)) * size, z = 0.38 * Math.sin(o), line = []
        for (let j = 0; j <= 12; j++) { const t = j / 12, a = Math.PI * t, twist = 0.26 * Math.sin(t * 9 + o); line.push(V(-Math.cos(a) * w * (1 - 0.06 * Math.sin(a)) + twist * 0.5, mix(low, high, Math.sin(a) ** 0.62) + twist * 0.5, z + 0.30 * Math.cos(t * 8 + o))) }
        m.add(rod(line, t => (0.20 - k * 0.025) * (1.25 - 0.55 * Math.sin(t * Math.PI)) * size, 7, 30), (p, n) => shade(bark(p, n), WET, clamp(-0.5 - p[1] * 0.4)))
      }
      for (const [x, y, s] of [[-2.9, high - 0.9, 0.62], [2.8, high - 0.75, 0.70], [-0.9, high + 0.25, 0.55], [1.3, high + 0.2, 0.48]]) m.stamp(random.pick(cushions), [x, y, 0], [0, random() * TAU, 0], s * size)
      for (const x of [-2.2, -1.1, 0.9, 2.1]) { const long = random.between(0.5, 1.1); m.add(rod([V(x, high - 0.1, 0.1), V(x + 0.05, high - 0.1 - long, 0.1)], t => 0.020 - t * 0.008, 4, 4), shade(MOSS, LIT, 0.3), { sway: p => (high - p[1]) * 0.05 }) }
      m.push(0, high - 0.05, 0.15); hangLantern(m, i % 2 ? 'glass' : 'round', i % 3 === 1 ? C.teal : C.lamp, 2.0 * size, 0.03); m.pop()
    })
  }
}

// The high road: a deck of bright boards over the right lane, with a ramp at each end. It stands in the run from the start, so that it's there to be seen from far away. `boards`: one of the course's `high`.
export class HighRoad extends Pier {
  constructor(road, boards, seed = 5) { super({ ...road, boards }, { from: boards[0] / 100 - 7, to: boards[1] / 100 + 1, seed }) }
  plan() { this.stalls = []; this.strings = []; this.tall = []; this.near = [] }
  petals() {}
  get boards() { return this.road.boards }
  up(d) { return this.road.raised(d, this.boards) }
  deck(random) {
    const middle = (this.boards[2] - 2) * 1.7675, wide = [0.30, 0.36, 0.32, 0.36, 0.30], tones = [rgb('#cf9a62'), rgb('#d6a46c'), rgb('#c48e58'), rgb('#d2a06a')], { roadAt, grade } = this.road
    let x = middle - 0.82
    for (const w of wide) { for (let d = this.from; d < this.to;) { const end = Math.min(this.to, d + random.between(2.4, 4.6)); this.board(this.mold(d).deck, x + w / 2, w, d + 0.01, end - 0.01, random.pick(tones).map(one => one * random.between(0.94, 1.10)), { lift: 0.03, grain: Math.floor(random() * 8), shift: random(), nails: true, raise: e => this.up(e) }); d = end } x += w }
    // Painted arrows lead up the ramp.
    for (let k = 0; k < 4; k++) { const d = this.from + 1.0 + k * 1.5; for (const s of [-1, 1]) this.mold(d).deck.add(sheet((u, v) => { const e = d + u * 0.62 + v * 0.26, q = s * (0.60 - u * 0.60); return [roadAt(e) + middle + q, grade(e) + this.up(e) + 0.045, -e] }, 3, 1, { flip: s < 0 }), C.cream.map(one => one * 1.2), { glow: 0.5 }) }
  }
  sides(random) {
    const { roadAt, grade } = this.road, middle = (this.boards[2] - 2) * 1.7675
    for (let d = this.from + 1; d < this.to - 0.5; d += 1.2) for (const s of [-1, 1]) this.mold(d).mold.add(sheet((u, v) => { const e = d - 0.6 + u * 1.2, h = this.up(e); return [roadAt(e) + middle + s * 0.845, grade(e) + mix(h + 0.035, h - 0.13, v), -e] }, 2, 1, { flip: s > 0 }), shade(C.beam, C.honey2, 0.35), { grain: 3 }) // The beam under the edge.
    for (let d = this.from + 4.5; d < this.to - 3; d += 2.6) {
      const h = this.up(d); if (h < 0.35) continue
      this.on(d, middle, 0, m => { for (const s of [-1, 1]) m.add(box(0.15, h, 0.15, { bevel: 0.025 }), shade(C.dark, C.beam, 0.6), { at: [s * 0.72, h / 2 - 0.05, 0], grain: 2 }); m.add(box(1.62, 0.12, 0.13, { bevel: 0.02 }), C.beam, { at: [0, h - 0.10, 0], grain: 4 }); m.add(rod([V(-0.70, 0.02, 0), V(0.70, h - 0.12, 0)], 0.045, 5, 1), C.beam) })
      if (Math.round(d / 2.6) % 2 === 0) this.on(d, middle + 0.98, h, m => { m.add(rod([V(0, -h - 0.1, 0), V(0.05, 0.86, 0)], t => 0.06 - t * 0.02, 7, 3), C.beam, { grain: 4 }); m.add(lump(0.07, 0.07, 0.07, { round: 8, tall: 5 }), [2.8, 1.5, 0.45], { at: [0.05, 0.92, 0], glow: 0.6 }) })
    }
    const ropes = []; for (let d = this.from + 4.5; d < this.to - 3; d += 2.6) if (this.up(d) >= 0.35 && Math.round(d / 2.6) % 2 === 0) ropes.push(d)
    ropes.forEach((d, i) => { if (!i) return; const a = ropes[i - 1]; this.mold(a).mold.add(rod([0, 0.25, 0.5, 0.75, 1].map(t => { const e = mix(a, d, t); return V(roadAt(e) + middle + 1.02, grade(e) + this.up(e) + 0.74 - 0.5 * t * (1 - t), -e) }), 0.022, 5, 8), C.rope) })
    for (let d = this.from + 0.8; d < this.to - 1; d += 1.5) this.mold(d).mold.add(lump(0.035, 0.028, 0.06, { round: 6, tall: 4 }), [3.0, 1.55, 0.45], { at: [roadAt(d) + middle - 0.80, grade(d) + this.up(d) + 0.045, -d], glow: 0.5 })
    void random
  }
}
