// The three things in the way and the thing worth taking. Each is known by its outline alone: a low bar with air above it, a high bar with air
// below it, a tall lopsided pile. In the way is always coral over dark wood; to take is always pale light that floats.
import { AdditiveBlending, Color, Group, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from '../../../painting/three.js'
import { Mold, box, clamp, cut, lump, mix, randomFrom, rgb, rod, shade, sheet, turned } from '../../../painting/mold.js'
import { PAINT as C } from '../../../painting/pier.js'
import { light, paint } from '../../../painting/light.js'

const TAU = Math.PI * 2, W = 1.72
// Things in the way carry a little light of their own, so that they stay coral in the shade.
class Hazard extends Mold { add(piece, color, more = {}) { return super.add(piece, color, { glow: 0.34, ...more }) } }
const WARN = rgb('#ee4b3e'), PALE = rgb('#fff1d6'), DARK = rgb('#4a2836')

// A banded log on two trestles, 0.58 m high. Three of them side by side are one long bar.
function rail(seed) {
  const m = new Hazard(), random = randomFrom(seed), half = W / 2 - 0.02
  const bands = (p, n, u, v) => (Math.floor((p[0] + half) / (W / 5)) % 2 ? PALE : WARN).map(one => one * mix(0.80, 1.08, clamp(n[1] * 0.5 + 0.5)))
  m.push(0, 0.455, 0, 0, 0, random.between(-0.012, 0.012))
  for (let i = 0; i < 5; i++) { const a = -half + i * half * 2 / 5, b = a + half * 2 / 5, tone = i % 2 ? PALE : WARN; m.add(rod([[a, 0, 0], [b, 0, 0]], (t, k) => 0.158 + 0.006 * Math.sin(k * 3 + i), 14, 2), (p, n) => tone.map(one => one * mix(0.72, 1.12, clamp(n[1] * 0.5 + 0.5)))) }
  for (const x of [-half, half]) m.add(rod([[x - 0.03 * Math.sign(x), 0, 0], [x, 0, 0]], 0.166, 14, 1), C.honey3)
  for (const x of [-half + 0.30, half - 0.30]) m.add(rod([[x - 0.055, 0, 0], [x + 0.055, 0, 0]], t => 0.180 + 0.010 * Math.sin(t * 19), 12, 6), C.rope)
  m.pop()
  for (const x of [-half + 0.30, half - 0.30]) for (const s of [-1, 1]) m.add(box(0.135, 0.68, 0.10, { bevel: 0.02 }), DARK.map(one => one * 0.9), { at: [x + s * 0.055, 0.285, s * 0.02], turn: [s * 0.66, 0, 0], grain: 2 })
  // A short post at each end: from far off it is a bracket lying on its back, and the way over it is between the posts.
  for (const s of [-1, 1]) { m.add(box(0.13, 0.94, 0.15, { bevel: 0.03 }), DARK.map(one => one * 0.8), { at: [s * (half - 0.03), 0.47, 0], grain: 5, glow: 0 }); m.add(box(0.17, 0.20, 0.19, { bevel: 0.04 }), PALE, { at: [s * (half - 0.03), 0.90, 0] }) }
  // A dark board below it: in bright haze the dark shows, in the dusk the stripes do.
  m.add(box(half * 2 - 0.06, 0.20, 0.07, { bevel: 0.02 }), DARK.map(one => one * 0.75), { at: [0, 0.165, 0], grain: 3, glow: 0 })
  void bands
  return m.pour()
}

// A heavy beam on ropes with a valance of cloth points: 1.36 m of air below it.
function boom(seed) {
  const m = new Hazard(), half = W / 2 - 0.02, random = randomFrom(seed)
  for (let i = 0; i < 5; i++) { const wide = half * 2 / 5, tone = i % 2 ? PALE : WARN; m.add(box(wide, 0.34, 0.30, { bevel: 0.03 }), (p, n) => tone.map(one => one * mix(0.66, 1.10, clamp(n[1] * 0.5 + 0.5 + p[1] * 0.6))), { at: [-half + (i + 0.5) * wide, 1.80, 0] }) }
  for (const [y, h] of [[1.625, 0.085], [2.065, 0.21]]) m.add(box(half * 2 + 0.05, h, 0.38, { bevel: 0.025 }), DARK.map(one => one * 0.8), { at: [0, y, 0], grain: 3, glow: 0 }) // The heavy dark line that says: duck.
  const points = 4, w = half * 2 / points
  for (let i = 0; i < points; i++) for (const flip of [false, true]) m.add(sheet((u, v) => [-half + (i + 0.5) * w + (u - 0.5) * w * (1 - v * 0.96), 1.60 - v * 0.235, 0.06 * (flip ? -1 : 1) * 0.12 + 0.02 * Math.sin(u * 6 + i)], 4, 4, { flip: !flip }), i % 2 ? PALE : WARN, { sway: p => (1.6 - p[1]) * 0.07 })
  for (let i = 0; i <= points; i++) m.add(lump(0.030, 0.038, 0.030, { round: 7, tall: 5 }), C.gold, { at: [-half + i * w, 1.56, 0] })
  for (const x of [-half + 0.26, half - 0.26]) {
    m.add(rod([[x, 1.95, 0], [x * 1.02, 3.35, 0]], 0.030, 7, 4), (p, n, u) => shade(C.ropeDark, C.rope, 0.5 + 0.5 * Math.sin(u * 50)))
    m.add(rod([[x - 0.06, 1.80, 0], [x + 0.06, 1.80, 0]], 0.0, 4, 1), C.rope)
    for (const k of [-0.045, 0, 0.045]) m.add(box(0.040, 0.58, 0.42, { bevel: 0.018 }), C.rope, { at: [x + k, 1.87, 0] })
  }
  void random
  return m.pour()
}
// What the beam hangs from. It stays where it is when the beam is torn off.
function gallows() {
  const m = new Hazard(), half = W / 2 - 0.02
  m.add(rod([[-half - 0.05, 3.36, 0], [half + 0.05, 3.36, 0]], 0.075, 8, 3), DARK.map(one => one * 1.5), { grain: 2 })
  return m.pour()
}

// What things break into. Every piece is a thick, whole part that one can name: a side of a crate with its cross, a corner post, half a beam, staves, a hoop. And what was in them.
function pieces() {
  const make = (build, m = new Hazard()) => { build(m); return m.pour() }, gold = shade(WARN, C.gold, 0.30)
  const board = (m, l, h, tone, at, turn = [0, 0, 0]) => m.add(box(l, h, 0.085, { bevel: 0.022 }), tone, { at, turn, grain: 3 })
  const side = tone => make(m => { // Three boards on two battens, with what is left of the cross.
    for (const [k, l, off] of [[-1, 0.74, 0.04], [0, 0.86, -0.02], [1, 0.58, -0.10]]) board(m, l, 0.17, tone.map(one => one * (k ? 1.05 : 0.88)), [off, k * 0.185, 0])
    for (const x of [-0.27, 0.16]) m.add(box(0.095, 0.56, 0.07, { bevel: 0.02 }), DARK.map(one => one * 1.6), { at: [x, 0, -0.07] })
    board(m, 0.74, 0.085, PALE, [-0.02, 0, 0.062], [0, 0, 0.62]); board(m, 0.40, 0.085, PALE, [-0.16, 0.10, 0.064], [0, 0, -0.62])
  })
  const corner = tone => make(m => { // Two sides that still hold together at their post.
    m.add(box(0.12, 0.66, 0.12, { bevel: 0.025 }), DARK.map(one => one * 1.6), { grain: 6 })
    for (const [k, l] of [[-1, 0.50], [0, 0.34], [1, 0.44]]) { board(m, l, 0.17, tone, [l / 2, k * 0.20, 0]); m.add(box(0.085, 0.17, l * 0.8, { bevel: 0.022 }), tone.map(one => one * 0.86), { at: [0, k * 0.20, l * 0.4] }) }
  })
  const log = (from, to) => make(m => {
    const wide = (W - 0.04) / 5
    for (let i = from; i < to; i++) { const a = (i - (from + to) / 2) * wide, tone = i % 2 ? PALE : WARN; m.add(rod([[a, 0, 0], [a + wide, 0, 0]], 0.140, 14, 2), (p, n) => tone.map(one => one * mix(0.72, 1.12, clamp(n[1] * 0.5 + 0.5)))) }
    for (const s of [-1, 1]) m.add(turned([[0.139, 0], [0.11, 0.06], [0.05, s < 0 ? 0.16 : 0.10], [0, 0.07]], 7), C.honey3, { at: [s * (to - from) / 2 * wide, 0, 0], turn: [0, 0, -s * Math.PI / 2] }) // Splintered ends.
  })
  const beam = (from, to) => make(m => {
    const wide = (W - 0.04) / 5, whole = (to - from) * wide
    for (let i = from; i < to; i++) m.add(box(wide, 0.34, 0.30, { bevel: 0.03 }), i % 2 ? PALE : WARN, { at: [(i + 0.5 - (from + to) / 2) * wide, 0, 0] })
    for (const [y, h] of [[-0.19, 0.085], [0.22, 0.12]]) m.add(box(whole - 0.03, h, 0.37, { bevel: 0.025 }), DARK.map(one => one * 0.8), { at: [0, y, 0], grain: 3, glow: 0 })
    m.add(rod([[0, 0.2, 0], [0.05, 0.5, 0.05], [0.16, 0.66, 0.02]], 0.030, 7, 6), C.rope)
  })
  const legs = make(m => { for (const s of [-1, 1]) m.add(box(0.125, 0.66, 0.10, { bevel: 0.02 }), DARK.map(one => one * 1.3), { turn: [0, 0, s * 0.62], at: [s * 0.03, 0, s * 0.05] }); m.add(lump(0.10, 0.10, 0.12, { round: 9, tall: 6 }), C.rope) })
  const stave = make(m => { for (const [k, t] of [[-1, 0.9], [0, 1.05], [1, 0.82]]) m.add(sheet((u, v) => { const y = (v - 0.5) * 1.16, a = (k + u - 0.5) * 0.42, r = 0.62 - 0.30 * y * y; return [Math.sin(a) * r, y * (1 - 0.06 * k), Math.cos(a) * r - 0.5] }, 3, 8, { flip: false }), (p) => Math.abs(Math.abs(p[1]) - 0.28) < 0.12 ? PALE.map(one => one * t) : shade(WARN, C.honey2, 0.15).map(one => one * t)); for (const k of [-1, 0, 1]) m.add(box(0.23, 1.10, 0.06, { bevel: 0.02 }), DARK.map(one => one * 1.5), { at: [Math.sin(k * 0.42) * 0.53, 0, Math.cos(k * 0.42) * 0.53 - 0.5], turn: [0, k * 0.42, 0] }) })
  const hoop = make(m => m.add(rod(Array.from({ length: 29 }, (_, i) => { const a = i / 28 * TAU; return [Math.cos(a) * 0.52, Math.sin(a) * 0.47, 0] }), 0.045, 7, 56), DARK.map(one => one * 1.6)))
  const float = make(m => { m.add(lump(0.20, 0.20, 0.20, { round: 14, tall: 10 }), p => Math.abs(p[1]) < 0.055 ? PALE : C.gold); m.add(lump(0.05, 0.06, 0.05, { round: 7, tall: 5 }), C.rope, { at: [0, 0.21, 0] }) })
  const fish = make(m => { // Silver, round and astonished.
    m.add(lump(0.115, 0.135, 0.27, { round: 12, tall: 10 }), (p, n) => shade([0.95, 0.90, 0.80], [0.16, 0.46, 0.58], clamp(n[1] * 0.8 + 0.35)))
    for (const s of [-1, 1]) { m.add(box(0.030, 0.19, 0.13, { bevel: 0.012 }), gold, { at: [0, s * 0.085, -0.31], turn: [s * 0.55, 0, 0] }); m.add(lump(0.030, 0.042, 0.042, { round: 8, tall: 6 }), PALE, { at: [s * 0.095, 0.035, 0.16] }); m.add(lump(0.018, 0.024, 0.024, { round: 7, tall: 5 }), [0.02, 0.02, 0.05], { at: [s * 0.117, 0.035, 0.168] }) }
    m.add(box(0.028, 0.10, 0.17, { bevel: 0.012 }), gold, { at: [0, 0.15, -0.02], turn: [-0.3, 0, 0] })
  })
  const flagBit = make(m => { for (const flip of [false, true]) m.add(sheet((u, v) => [(u - 0.5) * 0.42 * (1 - v * 0.96), 0.12 - v * 0.30, 0.01 * (flip ? -1 : 1) + 0.03 * Math.sin(v * 4)], 4, 4, { flip: !flip }), WARN); m.add(lump(0.034, 0.042, 0.034, { round: 7, tall: 5 }), C.gold, { at: [0, -0.20, 0] }) })
  return { sideA: side(WARN), sideB: side(gold), cornerA: corner(WARN), cornerB: corner(gold), log2: log(0, 2), log3: log(2, 5), beam2: beam(0, 2), beam3: beam(2, 5), legs, stave, hoop, float, fish, flag: flagBit }
}
// [piece, x, y, z of the front it starts from; speed out, up, ahead; spin], in metres and seconds, as the runner sees it. The big ones fly out to the sides, over the edge or past the eye;
// nothing goes back through the runner.
const BREAKS = {
  wall: [
    ['sideA', -0.34, 0.46, 0.10, -3.6, 3.2, 3.0, [5, -3, 4]], ['sideA', 0.36, 0.48, 0.10, 3.9, 2.7, 2.4, [4, 4, -5]], ['cornerA', -0.56, 0.42, 0.35, -5.2, 2.2, 0.6, [2, -5, 6]], ['cornerA', 0.58, 0.40, 0.35, 5.0, 3.0, 0.2, [3, 6, -5]],
    ['sideB', -0.20, 1.24, 0.14, -2.4, 4.6, 4.2, [-6, 2, 3]], ['cornerB', 0.30, 1.28, 0.30, 3.0, 4.4, 3.4, [4, 3, -6]], ['sideB', 0.10, 1.05, 0.50, 1.9, 5.6, 6.0, [-7, 2, -2]], ['float', 0.42, 1.60, 0.05, 2.6, 5.4, 1.2, [3, 2, 5]],
    ['fish', -0.16, 1.10, 0.10, -1.7, 6.3, 2.2, [7, 3, 2]], ['fish', 0.12, 0.85, 0.15, 2.1, 5.9, 2.9, [-6, 4, 3]], ['fish', -0.05, 1.35, 0.20, -2.9, 5.2, 1.0, [8, -2, 4]], ['hoop', -0.12, 1.85, 0.10, -2.0, 4.2, 3.6, [4, 7, 1]],
  ],
  barrel: [
    ['stave', -0.46, 0.70, 0.10, -4.4, 3.4, 1.4, [4, -3, 6]], ['stave', 0.46, 0.72, 0.10, 4.6, 3.0, 1.0, [3, 4, -6]], ['stave', -0.20, 1.15, 0.25, -2.5, 5.2, 4.0, [-6, 2, 4]], ['stave', 0.22, 1.10, 0.30, 2.7, 4.9, 4.4, [6, -2, -4]], ['stave', 0.02, 0.40, 0.60, 2.2, 2.6, 5.5, [7, 3, 2]],
    ['hoop', -0.34, 0.75, 0.15, -2.1, 5.9, 2.2, [3, 8, 2]], ['hoop', 0.36, 0.75, 0.15, 3.3, 4.6, 2.6, [5, -7, 2]], ['fish', -0.10, 0.9, 0.05, -1.8, 6.4, 2.0, [7, 3, 2]], ['fish', 0.14, 0.8, 0.10, 1.9, 6.0, 2.9, [-6, 4, 3]], ['fish', 0.02, 1.1, 0.15, 2.9, 5.2, 1.2, [8, -2, 4]],
  ],
  rail: [
    ['log2', -0.50, 0.46, 0.06, -3.4, 3.5, 3.0, [3, -4, 4]], ['log3', 0.34, 0.46, 0.06, 3.3, 3.0, 2.6, [2, 5, -5]], ['legs', -0.56, 0.26, 0.05, -4.4, 2.2, 0.8, [6, 2, 3]], ['legs', 0.56, 0.26, 0.05, 4.4, 2.5, 0.6, [5, -3, -4]],
    ['hoop', 0.0, 0.50, 0.05, 2.2, 4.6, 3.8, [6, 5, 2]],
  ],
  boom: [
    ['beam2', -0.50, 1.78, 0.06, -3.4, 2.6, 2.8, [3, -3, 4]], ['beam3', 0.34, 1.78, 0.06, 3.2, 3.0, 2.4, [2, 4, -4]], ['flag', -0.66, 1.52, 0.02, -2.6, 2.0, 1.6, [4, 3, 6]], ['flag', -0.22, 1.52, 0.02, -2.0, 3.6, 3.0, [5, 2, -6]], ['flag', 0.24, 1.52, 0.02, 2.1, 3.4, 3.2, [4, -3, 5]], ['flag', 0.66, 1.52, 0.02, 2.9, 2.2, 1.4, [3, 4, -6]],
  ],
}

// Fish crates, a barrel and a net piled 2.1 m high, never twice the same way. Nobody would try to jump it.
function pile(seed) {
  const m = new Hazard(), random = randomFrom(seed)
  const crate = (w, h, l, x, y, z, turn, tone) => {
    m.push(x, y, z, turn)
    for (const s of [-1, 1]) {
      const rows = Math.max(2, Math.round(h / 0.19))
      for (let i = 0; i < rows; i++) {
        const t = tone.map(one => one * (i % 2 ? 0.88 : 1.06))
        m.add(box(w, h / rows - 0.020, 0.045, { bevel: 0.014 }), t, { at: [0, (i + 0.5) * h / rows, s * l / 2], grain: i % 8, shift: random() })
        m.add(box(0.045, h / rows - 0.020, l, { bevel: 0.014 }), t, { at: [s * w / 2, (i + 0.5) * h / rows, 0], grain: (i + 3) % 8, shift: random() })
      }
      for (const k of [-1, 1]) m.add(box(0.105, h + 0.02, 0.105, { bevel: 0.022 }), DARK.map(one => one * 1.6), { at: [s * (w / 2 - 0.02), h / 2, k * (l / 2 - 0.02)], grain: 6 })
      // The cross that says: not this way.
      for (const k of [-1, 1]) m.add(box(Math.hypot(w, h) * 0.80, 0.085, 0.03, { bevel: 0.014 }), PALE, { at: [0, h / 2, s * (l / 2 + 0.032)], turn: [0, 0, k * Math.atan2(h, w)] })
    }
    m.add(box(w - 0.04, h - 0.06, l - 0.04, { bevel: 0.01 }), DARK.map(one => one * 0.55), { at: [0, h / 2 - 0.02, 0] })
    m.pop()
  }
  const flip = seed % 2 ? 1 : -1
  crate(1.34, 0.92, 0.92, 0.02 * flip, 0.0, 0, 0.05 * flip, WARN)
  crate(0.94, 0.66, 0.76, -0.17 * flip, 0.94, 0.02, -0.16 * flip, shade(WARN, C.gold, 0.30))
  if (seed % 3 === 0) crate(0.56, 0.44, 0.52, -0.10 * flip, 1.62, 0, 0.40 * flip, WARN)
  else {
    m.push(-0.14 * flip, 1.62, 0, 0.3, 0, 0.06 * flip)
    m.add(turned([[0.20, 0], [0.245, 0.12], [0.255, 0.24], [0.24, 0.38], [0.19, 0.50], [0.15, 0.49], [0, 0.485]], 14), (p, n, u) => shade(C.honey4, WARN, 0.35).map(one => one * (0.82 + 0.2 * Math.abs(Math.sin(u * 30)))))
    for (const y of [0.10, 0.37]) m.add(turned([[0.235, y - 0.03], [0.258, y - 0.02], [0.262, y + 0.02], [0.24, y + 0.03]], 14), DARK.map(one => one * 1.3))
    m.pop()
  }
  // A round float leaning on the shoulder of the pile, and a coil of rope at its foot.
  m.add(lump(0.20, 0.20, 0.20, { round: 14, tall: 10 }), p => Math.abs(p[1]) < 0.055 ? PALE : C.gold, { at: [0.42 * flip, 1.14, 0.05], turn: [0.5, 0, 0.6] })
  m.add(rod(Array.from({ length: 25 }, (_, i) => { const a = i / 24 * TAU * 2.6, r = 0.22 - i * 0.003; return [0.62 * flip + Math.cos(a) * r, 0.03 + i * 0.0045, 0.62 + Math.sin(a) * r * 0.8] }), 0.030, 6, 60), C.rope)
  return m.pour()
}

// The frame a beam hangs from stands only where a row of beams ends.
function mastPost() {
  const m = new Mold()
  m.add(rod([[0, -0.1, 0], [0, 1.8, 0], [0, 3.52, 0]], t => 0.125 - 0.025 * t, 12, 8), DARK.map(one => one * 0.9), { grain: 5 })
  for (const y of [1.72, 1.80, 1.88, 3.28, 3.36]) m.add(turned([[0.08, y - 0.03], [0.118, y - 0.015], [0.118, y + 0.015], [0.08, y + 0.03]], 10), C.rope)
  m.add(box(0.34, 0.10, 0.5, { bevel: 0.03 }), DARK.map(one => one * 1.5), { at: [0, 0.05, 0] })
  m.add(lump(0.10, 0.09, 0.10, { round: 9, tall: 6 }), C.gold, { at: [0, 3.58, 0] })
  return m.pour()
}

function barrel() {
  const m = new Hazard()
  m.push(0, 0, 0, 0, 0, Math.PI / 2); m.push(0, -0.62, 0)
  m.add(turned([[0, 0.02], [0.50, 0], [0.56, 0.02], [0.66, 0.30], [0.70, 0.62], [0.66, 0.94], [0.56, 1.22], [0.50, 1.24], [0, 1.22]], 20), (p, n, u) => shade(WARN, C.honey2, 0.15).map(one => one * (0.80 + 0.22 * Math.abs(Math.sin(u * 38)))))
  const wide = y => 0.705 - 0.36 * (y - 0.62) ** 2 // Two broad pale bands between dark hoops: in grey it must look like nothing else on the way.
  for (const y of [0.34, 0.90]) m.add(turned([[0.60, y - 0.13], [wide(y - 0.13) + 0.012, y - 0.125], [wide(y) + 0.014, y], [wide(y + 0.13) + 0.012, y + 0.125], [0.60, y + 0.13]], 24), (p, n, u) => PALE.map(one => one * (0.90 + 0.14 * Math.abs(Math.sin(u * 38)))))
  for (const y of [0.06, 0.62, 1.18]) m.add(turned([[0.50, y - 0.055], [wide(y) + 0.030, y - 0.045], [wide(y) + 0.030, y + 0.045], [0.50, y + 0.055]], 24), DARK)
  m.pop(); m.pop()
  return m.pour()
}

// A four-pointed star, the one from the titles of the other games, cut thick and round.
function star() {
  const m = new Mold(), line = []
  for (let i = 0; i < 32; i++) { const a = i / 32 * TAU, k = Math.abs(Math.cos(a * 2)), r = mix(0.075, 0.27, k ** 2.6); line.push([Math.sin(a) * r, Math.cos(a) * r]) }
  for (const s of [1, -1]) { // A raised ridge, so that it catches the light while it turns.
    const out = { p: [0, 0, 0.075 * s], n: [0, 0, s], uv: [0, 0], i: [] }
    line.forEach(([x, y], i) => { const a = i / 32 * TAU; out.p.push(x, y, 0); out.n.push(Math.sin(a) * 0.6, Math.cos(a) * 0.6, 0.8 * s); out.uv.push(0, 0); s > 0 ? out.i.push(0, (i + 1) % 32 + 1, i + 1) : out.i.push(0, i + 1, (i + 1) % 32 + 1) })
    m.add(out, p => shade([1.9, 1.55, 0.85], [1.25, 1.15, 0.9], clamp(Math.hypot(p[0], p[1]) * 4)))
  }
  void cut
  return m.pour()
}

// Far off a thing in the way is a few pixels high: there its light stripes get brighter and its dark wood darker than any haze or lamp around it.
const FAR = `float off3 = smoothstep( 9.0, 26.0, distance( cameraPosition, vSpot ) ), pale = smoothstep( 0.35, 0.75, min( flat3.r, flat3.g ) ), deep3 = smoothstep( 0.16, 0.05, max( flat3.r, flat3.g ) );
  glowing += off3 * ( flat3 * 0.20 + vec3( 1.0, 0.90, 0.74 ) * pale * 0.42 ); flat3 *= 1.0 - 0.75 * off3 * deep3;`
const turnAt = new Vector3(), smoothly = t => { const k = clamp(t); return k * k * (3 - 2 * k) }
const GLOW = {
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; vec4 c = modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ); float s = length( modelMatrix[ 0 ].xyz ); c.xy += position.xy * s; c.z += 0.2; gl_Position = projectionMatrix * c; }',
  fragmentShader: 'varying vec2 vUv; uniform vec3 uTint; uniform float uBright; void main(){ float d = length( vUv ); float g = pow( max( 1.0 - d, 0.0 ), 2.4 ) ; gl_FragColor = vec4( uTint * g * uBright, 1.0 ); }',
}

export class Things {
  constructor(material) {
    this.group = new Group()
    this.shapes = { rail: [1, 2, 3].map(rail), boom: [1, 2].map(boom), wall: [3, 4, 5, 2].map(pile), barrel: [barrel()], star: star(), post: mastPost(), gallows: gallows() }; this.parts = pieces()
    this.material = paint({ map: material.map, fx: true, rim: 0.9, clear: 0.90, emit: 0.10, fill: 0.9, body: FAR, key: 'hazard' }) // Stands clear of the haze, so that it is seen from far off.
    this.fading = paint({ map: material.map, fx: true, rim: 0.9, clear: 0.90, emit: 0.10, fill: 0.9, body: FAR, lens: 'ahead', key: 'fading' }) // The same, for the moment when it passes the eye.
    this.starPaint = paint({ fx: true, emit: 0.75, gloss: 0.3, key: 'star' })
    this.halo = new PlaneGeometry(1, 1)
    this.haloPaint = new ShaderMaterial({ ...GLOW, transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTint: { value: new Color('#ffd98a') }, uBright: { value: 0.50 } } })
    this.motePaint = new ShaderMaterial({ ...GLOW, transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { uTint: { value: new Color('#b9ffe2') }, uBright: { value: 0.9 } } })
    this.pool = []; this.posts = []; this.shards = []; this.stars = []; this.motes = []
  }
  // One of everything, so that the painter can try each material before the run.
  all() { this.show([['rail', 0], ['boom', 1], ['wall', 2], ['barrel', 0]].map(([kind, lane], i) => ({ kind, lane, id: i, x: lane, barrelX: 0, y: 0, z: 9, heading: 0, lensFade: i % 2 ? 0.5 : 1, pickup: { kind: i % 2 ? 'light' : 'spark', x: 0, y: 1, z: 9 } })), [], new Vector3(), 0, new Vector3(), 9); this.show([{ kind: 'wall', lane: 1, id: 9, x: 0, y: 0, z: 9, breakAmount: 0.5 }], [], new Vector3(), 0, new Vector3(), 9) }
  take(list, make) { const i = this[`n${list}`]++; if (!this[list][i]) { this[list][i] = make(); this.group.add(this[list][i]) } this[list][i].visible = true; return this[list][i] }
  // obstacles come straight from world.js; `origin` is the place of the runner's course origin.
  show(obstacles, pickups, origin, time, lamp, x) {
    this.lamp = lamp; this.runner = x; this.nshards = 0
    this.npool = this.nposts = this.nstars = this.nmotes = 0
    for (const one of obstacles) {
      const { kind, lane, id, z } = one, fold = one.fold ?? 0, gone = one.lensFade === 0 ? 1 : one.vanishing ?? 0, broken = one.breakAmount ?? 0
      if (kind === 'boom' && gone < 0.98) { // Its frame stays where it stands, also when the beam goes along.
        const at = one.home ?? one, hang = this.take('posts', () => this.solid()); hang.geometry = this.shapes.gallows
        hang.material = one.lensFade < 1 ? this.fading : this.material
        hang.position.set(origin.x + at.x, origin.y + at.y + 1.5 * fold, origin.z - at.z); hang.rotation.set(0, -one.heading, 0)
        for (const s of [-1, 1]) {
          if (obstacles.some(other => other.id === id && other.kind === 'boom' && other.lane === lane + s)) continue
          const post = this.take('posts', () => this.solid()); post.geometry = this.shapes.post; post.rotation.set(0, 0, 0)
          post.material = hang.material
          post.position.set(origin.x + at.x + s * (W / 2 + 0.04), origin.y + at.y, origin.z - at.z)
        }
      }
      if (broken > 0.01) { if (kind !== 'open') this.shatter(one, origin); continue }
      if (kind !== 'open' && gone < 0.98) {
        const mesh = this.take('pool', () => this.solid()), held = one.touch
        const shapes = this.shapes[kind]
        mesh.geometry = shapes[Math.abs(id * 7 + lane * 3) % shapes.length]
        mesh.material = one.lensFade < 1 ? this.fading : this.material
        mesh.position.set(origin.x + (kind === 'barrel' ? one.barrelX : one.x), origin.y + one.y, origin.z - z)
        mesh.rotation.set(0, -one.heading, 0); mesh.scale.setScalar(1)
        if (kind === 'barrel') { mesh.position.y += 0.70; mesh.rotation.x = -time * 5 }
        if (kind === 'boom') mesh.rotation.z = Math.sin(time * 2.1 + id) * 0.018
        // What no longer counts opens like a gate: the rail lies down, the boom is pulled up, the stack sinks.
        if (kind === 'rail') mesh.rotation.x = -1.42 * fold
        if (kind === 'boom') mesh.position.y += 1.5 * fold
        if (kind === 'wall' || kind === 'barrel') mesh.position.y -= 2.3 * gone
        if (kind === 'wall') mesh.rotation.y += (id % 2 ? 0.07 : -0.06)
        if (held) { // Touched, and pushed along before the runner: it tips about its foot, or about its middle once it flies.
          const deep = kind === 'wall' ? 0.46 : kind === 'barrel' ? 0.0 : 0.12, high = kind === 'boom' ? 1.8 : kind === 'barrel' ? 0 : held.answered ? 0.8 : 0
          if (kind === 'barrel') mesh.rotation.x = -(time - held.age / 1000) * 5 - held.pitch; else mesh.rotation.x = -held.pitch
          mesh.rotation.y += held.turn; mesh.rotation.z = held.roll
          // The foot nearer to the way ahead stays on the boards.
          turnAt.set(0, high, kind === 'boom' || kind === 'barrel' ? 0 : -deep); mesh.position.add(turnAt).sub(turnAt.applyEuler(mesh.rotation))
          mesh.scale.set(1 + 0.05 * held.shove, 1, 1 - 0.07 * held.shove)
        }
      }
      if (one.pickup) this.pick(one.pickup, kind, id, origin, time)
    }
    for (const [i, one] of (pickups ?? []).entries()) this.pick(one, 'open', 50 + i, origin, time)
    for (const list of ['pool', 'posts', 'shards', 'stars', 'motes']) for (let i = this[`n${list}`]; i < this[list].length; i++) this[list][i].visible = false
  }
  solid() { const made = new Mesh(this.shapes.rail[0], this.material); made.castShadow = made.receiveShadow = true; return made }
  // What was run into flies apart right there, before the runner: every part has its own way, falls, and hops once on the boards.
  shatter(one, origin) {
    const t = (one.breakAge ?? one.breakAmount * 310) / 1000, flip = one.id % 2 ? -1 : 1, face = one.z - ({ wall: 0.46, barrel: 0.5 }[one.kind] ?? 0.1)
    if (t > 1.15 && !this.stays) return
    for (const [what, x, y, z, out, up, on, spin] of BREAKS[one.kind]) {
      const fall = 13, floor = 0.16, lands = (up + Math.sqrt(up * up + 2 * fall * (y - floor))) / fall, hop = t - lands
      const high = hop < 0 ? y + up * t - fall * t * t / 2 : Math.max(0, up * 0.34 * hop - fall * hop * hop / 2) + floor
      const side = x + out * t, over = Math.abs(side + one.x) > 3.0 && hop > 0 // Past the edge there are no boards to land on.
      const ahead = z + on * t - 9 * Math.max(0, t - 0.30) ** 2 * (Math.abs(side) > 0.9 ? 1.6 : 0.2) // The boards run on under what has landed.
      const part = this.take('shards', () => this.solid()); part.geometry = this.parts[what]; part.material = face + ahead < -1.2 ? this.fading : this.material
      part.position.set(origin.x + one.x + side * flip, origin.y + one.y + (over ? floor - fall * hop * hop : high), origin.z - face - ahead)
      if (this.stays) { // The run is over: nobody runs on, so it slides to a stop and lies there.
        const slid = Math.min(t, lands) + 0.22 * (1 - Math.exp(-Math.max(0, hop) / 0.22)), flat = smoothly(hop / 0.30), turned = Math.min(t, lands + 0.1)
        part.position.set(origin.x + one.x + (x + out * slid * 0.8) * flip, origin.y + one.y + (hop > 0 ? mix(high, 0.09, flat) : high), origin.z - face - z - on * slid * 0.55)
        part.rotation.set(mix(spin[0] * turned, -Math.PI / 2, flat), mix(spin[1] * turned * flip, 0, flat), spin[2] * turned * flip); part.scale.setScalar(1); continue
      }
      const turn = t * (hop > 0 ? 0.8 : 1); part.rotation.set(spin[0] * turn, spin[1] * turn * flip, spin[2] * turn * flip); part.scale.setScalar(clamp((1.15 - t) / 0.22))
    }
  }
  pick({ kind, x, y, z, flight = 0 }, here, id, origin, time) {
    const seed = id * 1.3, fly = flight * flight, lamp = this.lamp
    // What Pip runs through is taken in at once, and only then goes up into the lantern.
    if (!flight && z < 0.25 && Math.abs(x - this.runner) < 0.8) return
    if (flight) { x = this.runner; z = -0.1; y = y * 0.4 + 0.5 }
    if (kind === 'spark') { // Low for a duck, high for a jump: the star shows the move.
      const star = this.take('stars', () => { const g = new Group(), body = new Mesh(this.shapes.star, this.starPaint), halo = new Mesh(this.halo, this.haloPaint); body.castShadow = true; halo.scale.setScalar(1.75); halo.renderOrder = 4; g.add(body, halo); g.userData.body = body; return g })
      star.position.set(origin.x + x, origin.y + y + (here === 'rail' ? 0.34 : here === 'boom' ? 0.10 : 0.45) + 0.06 * Math.sin(time * 3.2 + seed), origin.z - z + 0.5)
      if (fly) star.position.lerp(lamp, fly)
      star.children[1].scale.setScalar(mix(1.75, 0.75, clamp((z - 9) / 12))) // Far off its glow must not hide what it floats over.
      star.scale.setScalar((flight ? 0.72 : 1) * (1 - fly * 0.75))
      star.userData.body.rotation.set(0, (time * 2.6 + seed) * 1, 0.10 * Math.sin(time * 2) + fly * 4); star.userData.body.scale.setScalar(1.12)
    } else for (let i = 0; i < 3; i++) {
      const mote = this.take('motes', () => { const made = new Mesh(this.halo, this.motePaint); made.renderOrder = 4; return made })
      mote.position.set(origin.x + x + 0.05 * Math.sin(time * 2 + i * 2), origin.y + y + 0.06 + 0.10 * Math.sin(time * 3 + i * 1.1 + seed), origin.z - z + 0.5 + i * 0.95)
      if (fly) mote.position.lerp(lamp, Math.min(1, fly * 1.3))
      mote.scale.setScalar((0.50 + 0.05 * Math.sin(time * 5 + i * 2)) * (1 - fly * 0.7))
    }
  }
  close() { for (const list of [...Object.values(this.shapes), ...Object.values(this.parts)]) for (const one of [list].flat()) one.dispose(); this.halo.dispose(); this.material.dispose(); this.fading.dispose(); this.haloPaint.dispose(); this.motePaint.dispose(); this.starPaint.dispose() }
}
void light
