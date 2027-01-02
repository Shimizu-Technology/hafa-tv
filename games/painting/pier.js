// Market Pier: boards that run towards the tower, posts with rope, stalls under striped cloth, lanterns on strings, things to trade.
// Everything that stands still is made here once from one seed and poured into a mesh for every 30 metres.
import { CanvasTexture, LinearMipmapLinearFilter, RepeatWrapping } from './three.js'
import { Mold, box, clamp, cut, lump, mix, randomFrom, rgb, rod, shade, sheet, smooth, turned } from './mold.js'
import { LEVEL, PLACES } from './mood.js'
import { FOLK, folk } from './folk.js'

export const HALF = 2.62, CHUNK = 30
const TAU = Math.PI * 2
const C = Object.fromEntries(Object.entries({
  honey: '#d9b68c', honey2: '#c8a07b', honey3: '#e8cba0', honey4: '#b18a70', honey5: '#cfa88c', beam: '#8d5540', dark: '#6d3f38', deep: '#45283a', rope: '#e6c48f', ropeDark: '#b98a5c',
  cream: '#ffeccb', coral: '#e2564a', teal: '#1e9d97', gold: '#f3a632', indigo: '#4a4c9c', rose: '#dd7790', leaf: '#2f8a68', leaf2: '#53a862', leaf3: '#1f6a62', mango: '#f9a02c', lime: '#a5bd46',
  plum: '#7b3f72', shell: '#f6cfa8', fish: '#6fb3c9', silver: '#cfdde0', brown: '#8b5a3c', clay: '#c56a46', lamp: '#ffb648',
}).map(([name, value]) => [name, rgb(value)]))
export { C as PAINT }

// Eight painted boards, one under the other, and a white strip for everything without grain.
export function woodGrain() {
  const canvas = document.createElement('canvas'), g = canvas.getContext('2d'), random = randomFrom(5)
  canvas.width = 2048; canvas.height = 1152
  const row = 128
  g.fillStyle = '#fff'; g.fillRect(0, 0, 2048, 1152)
  for (let k = 0; k < 8; k++) {
    const top = canvas.height - (k + 1) * row
    g.save(); g.beginPath(); g.rect(0, top, 2048, row); g.clip()
    g.fillStyle = '#f0ebe6'; g.fillRect(0, top, 2048, row)
    const knots = Array.from({ length: 2 + Math.floor(random() * 2) }, () => [random() * 2048, top + random.between(28, 100), random.between(8, 17)])
    for (let i = 0; i < 46; i++) { // Long strokes that flow around the knots.
      const y0 = top + random() * row, wide = random.between(1.5, 7), start = random() * 2048, long = random.between(420, 1700)
      const dark = random() < 0.62
      g.strokeStyle = dark ? `rgba(120,66,48,${random.between(0.06, 0.20)})` : `rgba(255,250,236,${random.between(0.20, 0.50)})`
      g.lineWidth = wide; g.lineCap = 'round'
      for (const shift of [0, -2048]) {
        g.beginPath()
        for (let x = 0; x <= long; x += 24) {
          const X = start + x + shift
          let y = y0 + Math.sin((start + x) * 0.0031 + k) * 4
          for (const [kx, ky, r] of knots) { const dx = (start + x) % 2048 - kx, d = Math.exp(-dx * dx / (r * r * 14)); y += (y0 < ky ? -1 : 1) * d * r * 1.25 * Math.exp(-Math.abs(y0 - ky) / (r * 2.2)) }
          x ? g.lineTo(X, y) : g.moveTo(X, y)
        }
        g.stroke()
      }
    }
    for (const [x, y, r] of knots) {
      const tone = g.createRadialGradient(x, y, 1, x, y, r)
      tone.addColorStop(0, 'rgba(92,44,38,.62)'); tone.addColorStop(0.55, 'rgba(120,62,44,.34)'); tone.addColorStop(1, 'rgba(120,62,44,0)')
      g.fillStyle = tone; g.beginPath(); g.ellipse(x, y, r * 1.5, r * 0.85, 0, 0, TAU); g.fill()
    }
    g.restore()
  }
  const texture = new CanvasTexture(canvas)
  texture.wrapS = RepeatWrapping; texture.minFilter = LinearMipmapLinearFilter; texture.anisotropy = 8
  return texture
}

// One lantern of paper or glass, hanging from (0, 0, 0). Returns where its light is.
export function hangLantern(m, kind, tone, size, sway) {
  const o = { sway }, s = size
  const glowing = tone.map(one => one * 2.5 + 0.22)
  if (kind === 'round') {
    m.add(rod([[0, 0, 0], [0, -0.10 * s, 0]], 0.008 * s, 5, 1), C.dark, o)
    m.add(turned([[0.05 * s, -0.10 * s], [0.06 * s, -0.125 * s]], 10), C.dark, o)
    m.add(turned(Array.from({ length: 13 }, (_, i) => { const a = (i / 12 - 0.5) * 2.62; return [(0.01 + 0.182 * Math.cos(a) ** 0.85) * s, (-0.242 + 0.132 * Math.sin(a) / Math.sin(1.31)) * s] }), 22), (p, n, u) => {
      const rib = 0.82 + 0.18 * Math.abs(Math.sin(p[1] / s * 62)), core = 0.72 + 0.5 * (1 - Math.abs(p[1] / s + 0.24) * 6)
      return glowing.map((one, i) => one * rib * core * [1, 0.95, 0.85][i])
    }, { ...o, glow: 0.8 })
    m.add(turned([[0.0, -0.40 * s], [0.06 * s, -0.39 * s], [0.055 * s, -0.365 * s]], 10), C.dark, o)
    m.add(rod([[0, -0.40 * s, 0], [0, -0.55 * s, 0]], t => (0.018 - t * 0.006) * s, 6, 2), C.gold, { sway: sway * 1.4 })
  } else {
    m.add(rod([[0, 0, 0], [0, -0.07 * s, 0]], 0.010 * s, 5, 1), C.dark, o)
    m.add(turned([[0.155, -0.165], [0.165, -0.150], [0.10, -0.095], [0.035, -0.065], [0.0, -0.06]].map(([r, y]) => [r * s, y * s]), 8), C.dark, o)
    m.add(turned([[0.090, -0.40], [0.108, -0.36], [0.112, -0.27], [0.105, -0.17]].map(([r, y]) => [r * s, y * s]), 8), p => [2.9, mix(1.05, 1.75, clamp(1 - Math.abs(p[1] / s + 0.29) * 8)), mix(0.26, 0.72, clamp(1 - Math.abs(p[1] / s + 0.29) * 8))], { ...o, glow: 1 })
    for (let i = 0; i < 4; i++) { const a = (i + 0.5) * Math.PI / 2; m.add(rod([[Math.cos(a) * 0.116 * s, -0.40 * s, Math.sin(a) * 0.116 * s], [Math.cos(a) * 0.116 * s, -0.16 * s, Math.sin(a) * 0.116 * s]], 0.010 * s, 5, 1), C.dark, o) }
    m.add(turned([[0.0, -0.445], [0.10, -0.44], [0.125, -0.42], [0.118, -0.395], [0.09, -0.39]].map(([r, y]) => [r * s, y * s]), 8), C.dark, o)
  }
}

export const lash = (m, r, y, color = C.rope, n = 3) => { for (let i = 0; i < n; i++) m.add(turned([[r, y + i * 0.045 - 0.022], [r + 0.022, y + i * 0.045 - 0.010], [r + 0.022, y + i * 0.045 + 0.010], [r, y + i * 0.045 + 0.022]], 10), shade(C.ropeDark, color, 0.55 + 0.45 * (i % 2))) }

export class Pier {
  constructor(road, { from = -12, to = PLACES.grove, seed = 7 } = {}) {
    Object.assign(this, { road, from, to, posts: [], lamps: [], stalls: [], strings: [] })
    this.molds = new Map()
    const random = this.random = randomFrom(seed)
    this.plan(random)
    this.deck(random)
    this.sides(random)
    this.petals(randomFrom(seed + 400))
    for (const stall of this.stalls) this.stall(stall, randomFrom(seed * 97 + Math.round(stall.d * 10)))
    for (const d of this.strings) this.string(d, randomFrom(seed * 31 + Math.round(d * 10)))
  }

  mold(d) {
    const k = Math.floor((d - this.from) / CHUNK)
    const waits = this.from < 5 ? 2 : 0 // On the first pier the lamps are lit at the start, one after the other (light.js, uKindle).
    if (!this.molds.has(k)) this.molds.set(k, { mold: new Mold({ waits }), deck: new Mold({ waits }), back: new Mold({ waits }), from: this.from + k * CHUNK })
    return this.molds.get(k)
  }
  // Work in a frame that stands on the boards: x right, y up, -z along the road.
  on(d, x, y, job, turn = 0) {
    const { roadAt, grade } = this.road, way = Math.atan2(roadAt(d + 1) - roadAt(d - 1), 2), m = this.mold(d).mold
    m.push(roadAt(d) + x, grade(d) + y, -d, -way + turn); job(m); m.pop()
  }

  // Where things stand. Gaps and sizes change all the time, so that nothing seems to come round again.
  plan(random) {
    this.stalls = []; this.strings = []; this.tall = []
    const awnings = [[C.teal, C.cream], [C.gold, C.plum], [C.indigo, C.shell], [C.leaf, C.cream], [C.gold, C.cream], [C.plum, C.shell], [C.cream, C.indigo], [C.teal, C.gold]] // Red and white belong to what is in the way.
    const goods = ['fruit', 'lanterns', 'fish', 'cloth', 'pots', 'fruit2', 'shells', 'coconuts']
    let n = Math.floor(random() * 8)
    for (const side of [-1, 1]) {
      let d = Math.max(0, this.from) + (side < 0 ? 6 : 13)
      while (d < this.to - 10) {
        const long = random.between(3.3, 5.0)
        this.stalls.push({ d: d + long / 2, side, long, deep: random.between(1.9, 2.5), high: random.between(2.35, 2.75), cloth: awnings[n % 8], goods: goods[(n * 3 + (side > 0 ? 1 : 0)) % 8], form: n % 3 })
        n += 1 + Math.floor(random() * 2)
        d += long + random.pick([1.2, 1.6, 6.5, 9, 13, 17])
      }
    }
    for (let d = Math.max(0, this.from) + 9; d < this.to - 4; d += random.between(10.5, 19)) this.strings.push(d)
  }
  get woods() { return [C.honey, C.honey2, C.honey3, C.honey5, C.honey, C.honey4, C.honey3, C.honey2] }
  get garland() { return [[C.lamp], [C.lamp, C.rose], [C.lamp, C.rose, C.teal], [C.rose, C.lamp, C.gold], [C.lamp, C.teal]] }
  isStall(d, side, room = 0) { return this.stalls.some(one => one.side === side && Math.abs(one.d - d) < one.long / 2 + room) }

  glowAt(x, y, z) {
    let sum = 0
    for (const [lx, ly, lz, power] of this.near) { const d2 = (x - lx) ** 2 + (z - lz) ** 2 + ((y - ly) * 0.35) ** 2; if (d2 < 30) sum += power * Math.exp(-d2 / 3.4) }
    return Math.min(1.1, sum)
  }

  deck(random) {
    const { roadAt, grade } = this.road
    // The lamps are placed first, since the boards are painted with their light.
    this.lampPosts = []
    for (let d = Math.max(0, this.from) + 3, side = 1; d < this.to; d += random.between(6.0, 9.5), side = -side) {
      const s = this.isStall(d, side, 0.5) ? -side : side
      if (this.isStall(d, s, 0.5)) continue
      this.lampPosts.push([d, s])
    }
    const all = [...this.lampPosts.map(([d, s]) => [roadAt(d) + s * 2.45, grade(d) + 1.6, -d, 0.55]), ...this.stalls.flatMap(({ d, side, long }) => [-1, 1].map(k => [roadAt(d) + side * 2.7, grade(d) + 1.7, -d + k * long * 0.34, 0.42])),
      ...this.strings.map(d => [roadAt(d), grade(d) + 2.6, -d, 0.45])]
    this.lights = all
    // Across: five boards, a dark strip between the lanes, five boards, a dark strip, five boards. Every row has its own widths.
    const lanes = [[-2.62, -0.915], [-0.805, 0.805], [0.915, 2.62]], rows = []
    for (const [a, b] of lanes) {
      const widths = Array.from({ length: 5 }, () => random.between(0.72, 1.3)), sum = widths.reduce((x, y) => x + y)
      let x = a
      for (const w of widths) { const wide = w / sum * (b - a); rows.push([x + wide / 2, wide, false]); x += wide }
    }
    rows.push([-0.86, 0.11, true], [0.86, 0.11, true])
    const tones = this.woods
    rows.forEach(([x, wide, strip], r) => {
      let d = this.from - random() * 3
      while (d < this.to) {
        const long = strip ? random.between(4, 7) : random.between(2.6, 5.4), end = d + long
        this.near = all.filter(([, , z]) => z < -d + 8 && z > -end - 8)
        const tone = strip ? shade(C.beam, C.dark, random() * 0.5) : shade(random.pick(tones), tones[0], 0.25).map(one => one * random.between(0.90, 1.08))
        this.board(this.mold(Math.max(this.from, d)).deck, x, wide, d + 0.012, end - 0.012, tone, { lift: strip ? 0.010 : random.between(-0.005, 0.006), grain: Math.floor(random() * 8), shift: random(), nails: !strip && random() < 0.85 })
        d = end
      }
    })
    for (let d = this.from; d < this.to; d += 2) { // Dark under the boards, and the beams they lie on.
      const m = this.mold(d).deck, x = roadAt(d + 1), y = grade(d + 1)
      m.add(sheet((u, v) => { const e = d + v * 2; return [roadAt(e) + (u - 0.5) * 5.3, grade(e) - 0.065, -e] }, 1, 2), C.deep.map(one => one * 0.35))
      void x; void y
    }
  }

  // Petals and leaves that the wind left, most of them near the edges.
  petals(random) {
    const { roadAt, grade } = this.road
    for (let d = this.from; d < this.to; d += random.between(0.10, 0.62)) {
      const side = random() < 0.5 ? -1 : 1, x = side * HALF * (1 - random() ** 1.7 * 0.95) * 0.97, s = random.between(0.7, 1.35), leaf = random() < 0.22
      this.mold(d).deck.add(lump((leaf ? 0.085 : 0.048) * s, 0.008, (leaf ? 0.030 : 0.034) * s, { round: 7, tall: 4 }), leaf ? random.pick([C.leaf, C.lime, C.leaf2]) : random.pick([C.rose, C.coral, C.cream, C.gold, C.rose]), { at: [roadAt(d) + x, grade(d) + 0.014, -d], turn: [random.between(-0.2, 0.2), random() * TAU, 0], glow: 0.05 })
    }
  }

  board(m, x, wide, from, to, tone, { lift, grain, shift, nails, bevel = 0.018, raise = null }) {
    const { roadAt, grade } = this.road, steps = Math.max(1, Math.round((to - from) / 0.9)), b = bevel, w = wide / 2 - 0.006
    const line = [[-w, -0.07, -1, 0], [-w, -b, -1, 0], [-w + b, 0, 0, 1], [0, 0.003, 0, 1], [w - b, 0, 0, 1], [w, -b, 1, 0], [w, -0.07, 1, 0]]
    const out = { p: [], n: [], uv: [], i: [] }, colors = [], glows = []
    for (let j = 0; j <= steps; j++) {
      const t = j / steps, d = mix(from, to, t), last = (j === 0 || j === steps) ? 1 : 0
      for (const [px, py, nx, ny] of line) {
        const X = roadAt(d) + x + px, Y = grade(d) + lift + py - last * 0.004 + (raise ? raise(d) : 0), Z = -d
        out.p.push(X, Y, Z); out.n.push(nx, ny, 0); out.uv.push((d - from) * 0.55, clamp(px / wide + 0.5))
        const worn = py < -0.03 ? 0.45 : Math.abs(px) > w - b * 1.1 ? 0.84 : 1
        colors.push(tone.map((one, k) => one * worn * (last ? [0.80, 0.74, 0.76][k] : 1)))
        glows.push(this.glowAt(X, Y, Z))
      }
    }
    for (let j = 0; j < steps; j++) for (let i = 0; i < line.length - 1; i++) { const a = j * 7 + i, c = a + 7; out.i.push(a, a + 1, c, a + 1, c + 1, c) }
    for (const [j, sign] of [[0, 1], [steps, -1]]) { // The sawn ends.
      const k = out.p.length / 3
      for (let i = 0; i < 7; i++) { const a = (j * 7 + i) * 3; out.p.push(out.p[a], out.p[a + 1], out.p[a + 2]); out.n.push(0, 0, sign); out.uv.push(0, 0.5); colors.push(tone.map(one => one * 0.5)); glows.push(0) }
      for (let i = 1; i < 6; i++) sign > 0 ? out.i.push(k, k + i + 1, k + i) : out.i.push(k, k + i, k + i + 1)
    }
    let k = -1
    m.add(out, () => colors[++k], { grain, shift, glow: () => glows[k] })
    if (nails) for (const d of [from + 0.13, to - 0.13]) for (const s of wide > 0.3 ? [-1, 1] : [0]) {
      const X = roadAt(d) + x + s * w * 0.58, Y = grade(d) + lift + 0.0075
      m.add({ p: [0, 1, 2, 3, 4, 5].flatMap(a => [X + Math.cos(a * TAU / 6) * 0.017, Y, -d - Math.sin(a * TAU / 6) * 0.017]), n: Array(6).fill([0, 1, 0]).flat(), uv: Array(12).fill(0), i: [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5] }, C.deep)
    }
  }

  // Curbs, posts, ropes and the piles that carry it all.
  sides(random) {
    const { roadAt, grade } = this.road
    for (const side of [-1, 1]) {
      for (let d = this.from; d < this.to;) { // The heavy timber along the edge.
        const long = random.between(3.6, 5.6), tone = shade(C.beam, C.honey4, random() * 0.5), steps = 5, x = side * (HALF + 0.14)
        const line = [[-0.12, -0.12, -1, 0], [-0.12, 0.10, -1, 0], [-0.075, 0.145, 0, 1], [0.075, 0.145, 0, 1], [0.12, 0.10, 1, 0], [0.12, -0.28, 1, 0]], out = { p: [], n: [], uv: [], i: [] }, colors = []
        for (let j = 0; j <= steps; j++) for (const [px, py, nx, ny] of line) {
          const e = d + 0.02 + (long - 0.04) * j / steps, last = j === 0 || j === steps
          out.p.push(roadAt(e) + x + px * (last ? 0.93 : 1), grade(e) + py - (last ? 0.012 : 0), -e); out.n.push(nx, ny, 0); out.uv.push(j / steps * long * 0.5, (px + 0.12) / 0.24)
          colors.push(tone.map(one => one * (ny ? 1.18 : 0.86) * (last ? 0.72 : 1)))
        }
        for (let j = 0; j < steps; j++) for (let i = 0; i < 5; i++) { const a = j * 6 + i, c = a + 6; out.i.push(a, a + 1, c, a + 1, c + 1, c) }
        for (const [j, sign] of [[0, 1], [steps, -1]]) { // Sawn ends, darker.
          const k = out.p.length / 3
          for (let i = 0; i < 6; i++) { const a = (j * 6 + i) * 3; out.p.push(out.p[a], out.p[a + 1], out.p[a + 2]); out.n.push(0, 0, sign); out.uv.push(0, 0.5); colors.push(tone.map(one => one * 0.55)) }
          for (let i = 1; i < 5; i++) sign > 0 ? out.i.push(k, k + i + 1, k + i) : out.i.push(k, k + i, k + i + 1)
        }
        let k = -1
        this.mold(d).mold.add(out, () => colors[++k], { grain: Math.floor(random() * 8), shift: random() })
        d += long
      }
      let last = null
      for (let d = this.from + (side > 0 ? 1.2 : 0); d < this.to; d += random.between(2.7, 4.0)) {
        const inStall = this.isStall(d, side, 0.15), lamp = this.lampPosts.find(([e, s]) => s === side && Math.abs(e - d) < 1.9 && !inStall)
        if (lamp) { d = lamp[0] }
        const high = lamp ? random.between(3.30, 3.60) : random.between(0.86, 1.12), x = side * (HALF + 0.30), r = random.between(0.095, 0.125)
        if (!inStall) this.on(d, x, 0, m => {
          const tone = shade(C.beam, C.dark, random() * 0.6), tilt = random.between(-0.03, 0.03)
          m.push(0, 0, 0, random() * 3, 0, tilt)
          m.add(turned([[r * 1.12, -0.5], [r * 1.08, 0.1], [r, high * 0.5], [r * 0.94, high - 0.05], [r * 0.74, high], [0, high + 0.008]], 15, { wobble: 0.04, seed: d }), p => tone.map(one => one * mix(0.72, 1.15, clamp(p[1] / high))), { grain: Math.floor(random() * 8), shift: random() })
          lash(m, r, high - (lamp ? 1.75 : 0.22))
          m.pop()
          if (lamp) { // A crooked arm with a lantern that leans over the boards.
            const a = -side
            m.add(rod([[0, high - 0.42, 0], [a * 0.16, high - 0.10, 0], [a * 0.42, high + 0.03, 0], [a * 0.62, high - 0.02, 0]], t => 0.042 - t * 0.014, 9, 14), C.dark)
            m.push(a * 0.60, high - 0.04, 0); hangLantern(m, 'glass', C.lamp, random.between(1.15, 1.35), 0.010); m.pop()
          }
        })
        if (last !== null && !inStall && d - last < 5.2 && !this.isStall((d + last) / 2, side, 0.1)) { // Rope between two posts, hanging differently each time.
          const a = last, b = d, sag = random.between(0.16, 0.36), top = 0.70, points = []
          for (let i = 0; i <= 8; i++) { const t = i / 8, e = mix(a, b, t); points.push([roadAt(e) + x, grade(e) + top - sag * 4 * t * (1 - t), -e]) }
          this.mold(a).mold.add(rod(points, 0.030, 7, 14), (p, n, u) => shade(C.ropeDark, C.rope, 0.45 + 0.55 * Math.abs(Math.sin(u * 24))), { sway: 0 })
        }
        last = inStall ? null : d
      }
      for (let d = this.from + 2; d < this.to; d += random.between(4.2, 5.6)) { // Piles in the water, with green feet.
        const x = side * (HALF - 0.05), low = LEVEL - 0.8 - grade(d)
        this.posts.push([roadAt(d) + x, -d, 0.19])
        this.on(d, x, 0, m => {
          m.add(turned([[0.19, low], [0.185, LEVEL - grade(d) + 0.35], [0.165, -1], [0.16, -0.1]], 9, { wobble: 0.05, seed: d * 3 }), p => shade(C.leaf3.map(one => one * 0.6), C.dark, smooth(LEVEL - grade(d) + 0.1, LEVEL - grade(d) + 0.7, p[1])), { grain: 2 })
          if (side > 0) m.add(box(5.3, 0.16, 0.16, { bevel: 0.03 }), C.dark, { at: [-HALF, -0.28, 0], grain: 3 })
          m.add(rod([[0, LEVEL - grade(d) + 0.5, 0], [-side * 2.3, -0.35, 0]], 0.055, 6, 1), C.dark)
        })
      }
    }
  }

  // Lanterns on a rope from side to side, or a row of little flags.
  string(d, random) {
    const high = random.between(4.7, 5.2), flags = random() < 0.34, n = flags ? 11 : random.pick([5, 6, 7]), skew = random.between(-1.4, 1.4)
    const tones = random.pick(this.garland)
    this.on(d, 0, 0, m => {
      const at = t => [mix(-3.15, 3.15, t), high - 0.62 * 4 * t * (1 - t), skew * (t - 0.5) * 2]
      for (const t of [0, 1]) { // Two poles with a lean outward.
        const [x, , z] = at(t), s = Math.sign(x)
        m.add(rod([[x - s * 0.02, -0.5, z], [x + s * 0.03, high * 0.5, z], [x + s * 0.06, high + 0.12, z]], k => 0.085 - k * 0.028, 9, 6), C.beam, { grain: 4 })
        m.push(x, 0, z); lash(m, 0.085, 0.35); m.pop()
        m.add(lump(0.07, 0.06, 0.07, { round: 8, tall: 5 }), C.gold, { at: [x + s * 0.06, high + 0.15, z] })
      }
      m.add(rod(Array.from({ length: 11 }, (_, i) => at(i / 10)), 0.016, 5, 20), C.ropeDark)
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, [x, y, z] = at(t)
        if (flags) { const tone = random.pick([C.leaf, C.gold, C.teal, C.cream, C.plum, C.indigo]); for (const flip of [false, true]) m.add(sheet((u, v) => [(u - 0.5) * 0.46 * (1 - v), -v * 0.50, 0.03 * Math.sin(u * 5 + i) + (flip ? 0.004 : 0)], 3, 3, { flip }), tone, { at: [x, y, z], glow: 0.15, sway: p => -p[1] * 0.16 }) }
        else { m.push(x, y, z); hangLantern(m, random() < 0.72 ? 'round' : 'glass', tones[i % tones.length], random.between(0.95, 1.35), 0.02); m.pop() }
      }
    })
  }

  stall({ d, side, long, deep, high, cloth, goods, form }, random) {
    const { roadAt, grade } = this.road
    for (const e of [-long / 2, 0, long / 2]) this.posts.push([roadAt(d) + side * (HALF + deep), -d + e, 0.15])
    this.on(d, side * (HALF + 0.30), 0, m => {
      // From here on x runs away from the walkway, whichever side it is.
      m.push(0, 0, 0, side > 0 ? 0 : Math.PI)
      const L = long / 2, tone = shade(C.beam, C.honey4, random() * 0.6)
      for (let i = 0, z = -L - 0.15; z < L + 0.15; i++) { // Its own floor, boards the other way.
        const w = random.between(0.26, 0.44)
        m.add(box(deep + 0.25, 0.07, w - 0.015, { bevel: 0.014 }), shade(random.pick([C.honey2, C.honey4, C.honey5]), C.beam, 0.25), { at: [deep / 2 - 0.02, -0.03 + random.between(-0.006, 0.006), z + w / 2], grain: i % 8, shift: random() })
        z += w
      }
      const below = LEVEL - grade(d)
      for (const z of [-L, 0, L]) m.add(turned([[0.15, below - 0.8], [0.14, below + 0.4], [0.125, -0.06]], 8, { wobble: 0.05, seed: z + d }), C.dark, { at: [deep - 0.15, 0, z], grain: 1 })
      const back = high + (form === 1 ? -0.30 : 0.55), front = form === 1 ? high + 0.35 : high - 0.10
      for (const z of [-L + 0.08, L - 0.08]) {
        m.add(rod([[0.10, -0.05, z], [0.10, front + 0.03, z]], 0.058, 8, 4), tone, { grain: 5 })
        m.add(rod([[deep - 0.12, -0.05, z], [deep - 0.12, back + 0.03, z]], 0.058, 8, 4), tone, { grain: 6 })
        m.push(0.10, 0, z); lash(m, 0.058, front - 0.20); m.pop()
      }
      m.add(rod([[0.10, front, -L], [0.10, front, L]], 0.045, 7, 2), tone, { grain: 5 })
      m.add(rod([[deep - 0.12, back, -L], [deep - 0.12, back, L]], 0.045, 7, 2), tone, { grain: 5 })
      this.awning(m, L, deep, front, back, cloth, random)
      // The back wall half way up, and a counter.
      for (let i = 0, z = -L + 0.1; z < L - 0.12; i++) { const w = random.between(0.22, 0.34); m.add(box(0.05, 1.15 + random.between(-0.03, 0.03), w - 0.012, { bevel: 0.012 }), shade(C.beam, C.honey2, random() * 0.5).map(one => one * 0.85), { at: [deep - 0.10, 0.55, z + w / 2], grain: i % 8 }); z += w }
      const face = random.pick([C.teal, C.leaf, C.indigo, C.gold, C.plum, C.honey2]), hi = 0.78
      for (let i = 0; i < 4; i++) m.add(box(0.05, 0.185, long - 0.45, { bevel: 0.016 }), shade(face, i % 2 ? C.cream : face, 0.10).map(one => one * random.between(0.86, 1.02)), { at: [0.44, 0.09 + i * 0.19, 0], grain: i + 2, shift: random() })
      m.add(box(0.72, 0.06, long - 0.30, { bevel: 0.02 }), C.honey3, { at: [0.74, hi + 0.02, 0], grain: 4 })
      m.add(box(0.60, 0.72, long - 0.50, { bevel: 0.02 }), C.deep, { at: [0.78, 0.38, 0] })
      // Who sells here. Some stalls are left alone for a moment.
      if (random() < 0.86) for (let i = 0, n = long > 4.3 && random() < 0.5 ? 2 : 1; i < n; i++) {
        const z = n === 2 ? (i - 0.5) * long * 0.45 : random.between(-0.5, 0.5)
        folk(m, FOLK[this.folks = ((this.folks ?? 0) + 1 + Math.floor(random() * 2)) % FOLK.length], { apron: random.pick([C.coral, C.teal, C.gold, C.indigo, C.rose, C.cream]), hat: random() < 0.5, size: random.between(1.22, 1.38), wave: random() < 0.75, turn: random.between(-0.5, 0.5) }, m.push(1.40, 0, z))
        m.pop()
      }
      this.goods(m, goods, L - 0.30, hi + 0.05, deep, front, random)
      for (const z of [-L + 0.42, L - 0.42]) { m.push(0.02, front - 0.08, z); hangLantern(m, goods === 'lanterns' ? 'round' : 'glass', random.pick([C.lamp, C.coral, C.gold]), random.between(1.0, 1.25), 0.012); m.pop() }
      if (random() < 0.8) this.beside(m, L, random)
      m.pop()
    })
  }

  // A striped roof of cloth with a scalloped edge. Every stripe is its own piece, so the lines stay crisp.
  awning(m, L, deep, front, back, [one, two], random) {
    const stripes = Math.max(5, Math.round(L * 2 / random.between(0.42, 0.62))) | 1, out = -0.34, w = (L * 2 + 0.24) / stripes
    const roof = (z, v) => {
      const x = mix(out, deep + 0.05, v), t = (x - 0.10) / (deep - 0.22), y = mix(front, back, t) + 0.05
      const hang = 0.10 * Math.sin(Math.PI * clamp(t)) + 0.05 * Math.sin(Math.PI * clamp((z + L) / (2 * L)))
      return [x, y - hang * 0.9 - Math.max(0, -t) * 0.05, z]
    }
    for (let k = 0; k < stripes; k++) {
      const a = -L - 0.12 + k * w, color = k % 2 ? two : one
      const top = sheet((u, v) => roof(a + u * w, v), 2, 10, { flip: true }), inside = sheet((u, v) => { const p = roof(a + u * w, v); return [p[0], p[1] - 0.012, p[2]] }, 2, 10)
      const sway = p => 0.022 * smooth(0.35, -0.35, p[0])
      m.add(top, (p, n, u, v) => color.map(c => c * mix(1.0, 0.82, v)), { sway })
      // Light comes through from above, so the underside glows in its own colour.
      m.add(inside, color.map((c, i) => c * [0.92, 0.74, 0.72][i]), { sway, glow: 0.22 })
      const edge = (u, v) => { const p = roof(a + u * w, 0), drop = 0.16 + 0.11 * Math.sin(Math.PI * u); return [p[0] - 0.01 - v * 0.02, p[1] - v * drop, p[2]] }
      m.add(sheet(edge, 6, 2, { flip: true }), (p, n, u, v) => color.map(c => c * (v > 0.9 ? 0.86 : 1)), { sway: 0.024 })
      m.add(sheet((u, v) => { const p = edge(u, v); return [p[0] + 0.012, p[1], p[2]] }, 6, 2), color.map(c => c * 0.72), { sway: 0.024 })
    }
  }

  crate(m, [w, h, l], tone, at, random, turn = 0) {
    m.push(...at, turn)
    for (const z of [-l / 2, l / 2]) m.add(box(w, h, 0.03, { bevel: 0.010 }), tone, { at: [0, h / 2, z], grain: 2 })
    const rows = Math.max(2, Math.round(h / 0.13))
    for (const x of [-w / 2, w / 2]) for (let i = 0; i < rows; i++) m.add(box(0.025, h / rows - 0.018, l, { bevel: 0.008 }), tone.map(c => c * (i % 2 ? 0.9 : 1.05)), { at: [x, (i + 0.5) * h / rows, 0], grain: i % 8 })
    m.add(box(w - 0.02, 0.03, l - 0.02, { bevel: 0.005 }), C.deep, { at: [0, h * 0.55, 0] })
    void random
    m.pop()
  }

  fruit(m, [w, h, l], at, color, size, random, lean = 0) {
    m.push(...at)
    const nx = Math.max(2, Math.floor(w / size / 1.9)), nz = Math.max(2, Math.floor(l / size / 1.9))
    for (let layer = 0; layer < 2; layer++) for (let i = 0; i < nx - layer; i++) for (let j = 0; j < nz - layer; j++) {
      const x = (i - (nx - layer - 1) / 2) * size * 1.9 + random.between(-0.01, 0.01), z = (j - (nz - layer - 1) / 2) * size * 1.9 + random.between(-0.01, 0.01), tone = shade(color, random.pick([C.coral, C.lime, C.gold]), random() * 0.28)
      m.add(lump(size, size * 0.92, size * 1.05, { round: 8, tall: 6 }), p => tone.map(one => one * mix(0.62, 1.12, clamp(p[1] / size * 0.5 + 0.5))), { at: [x, h * 0.55 + size * (0.7 + layer * 1.35) + lean * x, z] })
    }
    m.pop()
  }

  goods(m, kind, L, top, deep, front, random) {
    const spots = (gap, job) => { const n = Math.max(2, Math.floor(L * 2 / gap)); for (let i = 0; i < n; i++) job(-L + (i + 0.5) * L * 2 / n, i, L * 2 / n) }
    if (kind === 'fruit' || kind === 'fruit2' || kind === 'coconuts') {
      const list = kind === 'fruit' ? [C.mango, C.lime, C.rose, C.coral] : kind === 'fruit2' ? [C.rose, C.gold, C.leaf2, C.mango] : [C.brown, C.leaf2, C.brown, C.leaf]
      spots(0.66, (z, i, w) => {
        m.push(0, 0, 0, 0, 0, 0)
        this.crate(m, [0.52, 0.20, w - 0.08], random.pick([C.honey3, C.honey2, C.teal, C.gold]), [0.72, top, z], random)
        this.fruit(m, [0.48, 0.20, w - 0.14], [0.72, top, z], list[(i + Math.floor(random() * 2)) % 4], kind === 'coconuts' ? 0.095 : random.pick([0.062, 0.075, 0.088]), random)
        m.pop()
      })
      for (let i = 0; i < 3; i++) { // Bunches hanging from the beam.
        const z = random.between(-L * 0.6, L * 0.6)
        for (let k = 0; k < 7; k++) { const a = k * 2.4; m.add(rod([[0, 0, 0], [Math.cos(a) * 0.07, -0.05 - k * 0.018, Math.sin(a) * 0.07], [Math.cos(a) * 0.10, -0.17 - k * 0.02, Math.sin(a) * 0.10]], t => 0.022 * Math.sin(Math.PI * (0.15 + t * 0.8)), 6, 4), shade(C.gold, C.lime, random() * 0.6), { at: [deep * 0.45, front - 0.12, z] }) }
      }
    } else if (kind === 'lanterns') {
      spots(0.62, z => { m.push(0.45 + random() * 0.5, front - random.between(0.02, 0.35), z); hangLantern(m, 'round', random.pick([C.lamp, C.coral, C.rose, C.teal, C.gold, C.lime]), random.between(0.9, 1.5), 0.02); m.pop() })
      spots(0.8, z => { m.push(0.75, top + 0.46, z); hangLantern(m, random() < 0.5 ? 'glass' : 'round', random.pick([C.lamp, C.rose, C.teal]), 1.05, 0); m.pop() })
    } else if (kind === 'fish') {
      m.add(box(0.60, 0.10, L * 2 - 0.1, { bevel: 0.03 }), [0.75, 0.90, 0.95], { at: [0.74, top + 0.06, 0] })
      spots(0.30, (z, i) => {
        const tone = random.pick([C.fish, C.silver, C.coral, C.gold]), long = random.between(0.20, 0.27)
        m.add(lump(long, 0.035, 0.065, { round: 10, tall: 6 }), (p) => shade(tone, C.cream, clamp(0.5 - p[0] * 2)), { at: [0.72, top + 0.14, z], turn: [0, random.between(-0.2, 0.2), 0] })
        m.add(sheet((u, v) => [-long * 0.92 - v * 0.10, 0, (u - 0.5) * (0.05 + v * 0.13)], 2, 2, { flip: true }), tone, { at: [0.72, top + 0.155, z] })
        if (i % 2) m.add(lump(0.055, 0.14, 0.02, { round: 8, tall: 7 }), shade(tone, C.silver, 0.5), { at: [0.5, front - 0.34, z], sway: 0.012 })
      })
    } else if (kind === 'cloth') {
      spots(0.52, (z, i, w) => {
        const a = random.pick([C.coral, C.teal, C.gold, C.rose, C.indigo, C.cream, C.plum]), b = random.pick([C.cream, C.gold, C.shell]), long = random.between(0.75, 1.10)
        m.add(sheet((u, v) => [0.42 + 0.03 * Math.sin(u * 8 + i) + 0.02 * v, front - 0.10 - v * long, z + (u - 0.5) * (w - 0.06)], 8, 12, { flip: true }), (p, n, u, v) => (v > 0.80 && v < 0.90) || (v > 0.66 && v < 0.70) ? b : a.map(c => c * (0.86 + 0.14 * Math.sin(u * 8 + i))), { sway: p => 0.03 * (front - p[1]) })
        for (let k = 0; k < 3; k++) m.add(rod([[0.50, 0, 0], [1.0, 0, 0]], 0.062, 9, 1), random.pick([C.coral, C.teal, C.gold, C.rose, C.indigo, C.cream]), { at: [0, top + 0.07 + (k > 1 ? 0.11 : 0), z + (k - 0.5) * 0.14 * (k > 1 ? 0 : 1)] })
      })
    } else if (kind === 'pots') {
      spots(0.44, () => {})
      spots(0.46, (z, i) => {
        const s = random.between(0.8, 1.35), tone = random.pick([C.clay, C.teal, C.shell, C.indigo, C.clay, C.gold]), fat = random.between(0.11, 0.15)
        m.add(turned([[0.06 * s, 0], [fat * s, 0.09 * s], [fat * 1.04 * s, 0.139 * s], [fat * 1.045 * s, 0.141 * s], [fat * 1.02 * s, 0.184 * s], [fat * 1.01 * s, 0.186 * s], [0.06 * s, 0.27 * s], [0.055 * s, 0.30 * s], [0.085 * s, 0.34 * s], [0.06 * s, 0.335 * s]], 14), (p) => Math.abs(p[1] / s - 0.1625) < 0.0225 ? C.cream : tone, { at: [0.66 + random() * 0.18, top, z] })
        if (i % 2) m.add(turned([[0.10, 0], [0.20, 0.16], [0.21, 0.30], [0.12, 0.46], [0.14, 0.50]], 14), shade(tone, C.clay, 0.5), { at: [1.3, 0, z] })
      })
    } else {
      spots(0.5, (z, i) => {
        m.add(turned([[0.10, 0], [0.19, 0.07], [0.20, 0.10], [0.18, 0.10]], 14), C.rope, { at: [0.72, top, z] })
        for (let k = 0; k < 5; k++) { const a = k * 1.9 + i; m.add(lump(0.06, 0.045, 0.05, { round: 8, tall: 5, bumps: 0.08, seed: k }), random.pick([C.shell, C.rose, C.cream, C.fish]), { at: [0.72 + Math.cos(a) * 0.085, top + 0.11 + (k > 3 ? 0.05 : 0), z + Math.sin(a) * 0.085] }) }
        m.add(rod([[0.35, front - 0.1, z], [0.35, front - 0.62, z]], 0.006, 4, 1), C.rope)
        for (let k = 0; k < 4; k++) m.add(lump(0.045, 0.030, 0.045, { round: 7, tall: 4 }), random.pick([C.shell, C.cream, C.rose]), { at: [0.35, front - 0.2 - k * 0.12, z], sway: 0.012 })
      })
    }
  }

  // What stands around at the ends: barrels, sacks, baskets, big leaves in pots, a stack of crates.
  beside(m, L, random) {
    for (const end of [-1, 1]) {
      const z = end * (L + 0.34), what = random.pick(['barrel', 'plant', 'plant', 'crates', 'sacks', 'basket'])
      m.push(0.36, 0, z)
      if (what === 'barrel') {
        m.add(turned([[0.20, 0], [0.255, 0.18], [0.27, 0.34], [0.255, 0.50], [0.20, 0.68], [0.17, 0.665], [0, 0.66]], 14), (p, n, u) => C.honey4.map(c => c * (0.82 + 0.18 * Math.abs(Math.sin(u * 32)))), { grain: 3 })
        for (const y of [0.13, 0.54]) m.add(turned([[0.243, y - 0.03], [0.262, y - 0.02], [0.266, y + 0.02], [0.245, y + 0.03]], 14), C.dark)
      } else if (what === 'plant') {
        m.add(turned([[0.13, 0], [0.17, 0.10], [0.20, 0.27], [0.215, 0.30], [0.18, 0.30], [0, 0.27]], 12), random.pick([C.clay, C.teal, C.indigo]))
        bush(m, 0.27, random.between(0.55, 0.85), random, 11)
      } else if (what === 'crates') {
        this.crate(m, [0.5, 0.34, 0.5], C.honey2, [0, 0, 0], random, 0.15); this.crate(m, [0.42, 0.28, 0.42], random.pick([C.teal, C.gold]), [0.02, 0.35, 0], random, -0.3)
        this.fruit(m, [0.38, 0.28, 0.38], [0.02, 0.35, 0], C.mango, 0.07, random)
      } else if (what === 'sacks') {
        for (let k = 0; k < 3; k++) m.add(lump(0.20, 0.17, 0.25, { round: 10, tall: 7, bumps: 0.06, seed: k * 3, flat: -0.8 }), shade(C.rope, C.shell, random()), { at: [k === 2 ? 0 : (k - 0.5) * 0.1, k === 2 ? 0.37 : 0.13, k === 2 ? 0 : (k - 0.5) * 0.44], turn: [0, random(), 0] })
      } else {
        m.add(turned([[0.17, 0], [0.22, 0.16], [0.24, 0.34], [0.26, 0.37], [0.22, 0.37], [0, 0.30]], 14), (p, n, u, v) => shade(C.ropeDark, C.rope, 0.5 + 0.5 * Math.sin(u * 60) * Math.sin(p[1] * 90)))
        this.fruit(m, [0.34, 0.3, 0.34], [0, 0.12, 0], C.rose, 0.07, random)
      }
      m.pop()
    }
  }
}

// Broad painted leaves that arch out of one spot, with a flower or two.
export function bush(m, y, size, random, count = 12) {
  for (let i = 0; i < count; i++) {
    const a = i * 2.399 + random() * 0.5, lean = mix(0.15, 1.15, i / count), long = size * random.between(0.75, 1.1), wide = size * 0.17, tone = random.pick([C.leaf, C.leaf2, C.leaf3, C.leaf])
    const at = (u, v) => {
      const bend = lean * v + 0.25 * v * v, r = long * (Math.sin(bend) / Math.max(bend, 0.01)) * v, h = long * v * Math.cos(bend * 0.72)
      const w = wide * Math.sin(Math.PI * clamp(0.06 + v * 0.94)) ** 0.8 * (u - 0.5) * 2, fold = Math.abs(u - 0.5) * 0.14 * size * Math.sin(Math.PI * v)
      return [Math.cos(a) * r - Math.sin(a) * w, y + h + fold, Math.sin(a) * r + Math.cos(a) * w]
    }
    const color = (p, n, u, v) => shade(tone.map(c => c * 0.55), shade(tone, C.lime, 0.25), v * 0.8 + 0.1).map(c => c * (Math.abs(u - 0.5) < 0.06 ? 1.35 : 1))
    for (const flip of [false, true]) m.add(sheet(at, 4, 7, { flip }), color, { sway: p => Math.max(0, p[1] - y) * 0.030 })
  }
  for (let i = 0; i < 2; i++) {
    const a = random() * TAU, tone = random.pick([C.coral, C.rose, C.gold])
    m.push(Math.cos(a) * size * 0.34, y + size * random.between(0.62, 0.85), Math.sin(a) * size * 0.34, a, 0.5)
    for (let k = 0; k < 5; k++) m.add(lump(0.055, 0.014, 0.036, { round: 7, tall: 4 }), p => shade(tone, C.cream, clamp(0.4 - p[0] * 7)), { turn: [0, k * TAU / 5, 0.35], at: [Math.cos(-k * TAU / 5) * 0.045, 0, Math.sin(-k * TAU / 5) * 0.045] })
    m.add(lump(0.018, 0.03, 0.018, { round: 6, tall: 4 }), C.gold, { at: [0, 0.02, 0] })
    m.pop()
  }
}
void cut
