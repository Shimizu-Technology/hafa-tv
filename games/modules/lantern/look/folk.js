// The people of the market: round, simple animals in aprons and straw hats who stand behind their counters and wave. They are passed at a run,
// so each is one clear outline, two bright eyes and a colour. Made from the same lumps as the stalls, and part of the same mesh.
import { box, clamp, lump, mix, rgb, rod, shade, sheet, turned } from './mold.js'

const TAU = Math.PI * 2, INK = rgb('#2a1a2c'), WHITE = rgb('#fff6e4'), STRAW = rgb('#e9bf74'), BLUSH = rgb('#f08a74')
const KINDS = {
  turtle: { skin: rgb('#5fae72'), belly: rgb('#f0dd9a') }, frog: { skin: rgb('#8cc152'), belly: rgb('#f4eeb4') }, pig: { skin: rgb('#e79a92'), belly: rgb('#f7c4b4') },
  gull: { skin: rgb('#fbf0e0'), belly: rgb('#ffffff') }, cat: { skin: rgb('#7d6a9a'), belly: rgb('#f3e2dc') }, crab: { skin: rgb('#e5603f'), belly: rgb('#ffb58a') },
}
export const FOLK = Object.keys(KINDS)

// Stands on (0, 0, 0) and looks towards -x. `wave` lifts an arm.
export function folk(m, kind, { apron, hat = true, size = 1, wave = true, turn = 0, seed = 1 }) {
  const { skin, belly } = KINDS[kind], lively = y => Math.max(0, y - 0.3) * 0.030
  m.push(0, 0, 0, turn, 0, 0, size)
  const o = { sway: p => lively(p[1]) }, at = (x, y, z, more = {}) => ({ at: [x, y, z], sway: lively(y), ...more })
  // A pear in an apron.
  m.add(turned([[0.20, 0.0], [0.27, 0.14], [0.285, 0.34], [0.25, 0.56], [0.19, 0.76], [0.13, 0.88], [0.0, 0.90]], 16), (p, n) => (n[0] < -0.35 && p[1] < 0.66 ? apron : skin).map(one => one * mix(0.80, 1.06, clamp(p[1]))), o)
  m.add(turned([[0.268, 0.50], [0.272, 0.52], [0.262, 0.55]], 16), shade(apron, WHITE, 0.45), o)
  const y = 1.12, big = kind === 'frog' || kind === 'pig' ? 1.08 : 1
  m.add(lump(0.235 * big, 0.215, 0.255 * big, { round: 18, tall: 13 }), (p, n) => shade(skin, belly, clamp((-p[0] - p[1] * 1.2 - 0.06) * 7)).map(one => one * mix(0.86, 1.05, clamp(0.5 + n[1] * 0.5))), at(0, y, 0))
  const eye = (z, up, r = 0.040) => {
    m.add(lump(r * 0.55, r * 1.2, r, { round: 10, tall: 7 }), INK, at(-0.222 * big - (up > 0.15 ? -0.06 : 0), y + up, z))
    m.add(lump(0.012, 0.016, 0.014, { round: 6, tall: 4 }), [1.5, 1.45, 1.35], at(-0.246 * big - (up > 0.15 ? -0.06 : 0), y + up + 0.020, z - 0.012))
  }
  if (kind === 'frog') for (const s of [-1, 1]) { m.add(lump(0.088, 0.088, 0.088), skin, at(-0.10, y + 0.19, s * 0.125)); m.add(lump(0.045, 0.06, 0.058), WHITE, at(-0.155, y + 0.20, s * 0.130)); m.add(lump(0.025, 0.040, 0.034), INK, at(-0.192, y + 0.20, s * 0.126)) } else for (const s of [-1, 1]) eye(s * 0.098, 0.035)
  for (const s of [-1, 1]) m.add(lump(0.012, 0.026, 0.042, { round: 8, tall: 5 }), BLUSH, at(-0.198 * big, y - 0.050, s * 0.155 * big, { turn: [0, -s * 0.55, 0] }))
  // A smile, or a beak, or a snout.
  if (kind === 'gull') m.add(turned([[0.060, 0], [0.050, 0.06], [0.026, 0.13], [0, 0.165]], 9), rgb('#f6a02f'), at(-0.20, y - 0.02, 0, { turn: [0, 0, Math.PI / 2 + 0.12] }))
  else if (kind === 'pig') { m.add(lump(0.055, 0.060, 0.082), shade(skin, BLUSH, 0.5), at(-0.235, y - 0.035, 0)); for (const s of [-1, 1]) m.add(lump(0.008, 0.020, 0.013, { round: 6, tall: 4 }), INK, at(-0.289, y - 0.03, s * 0.030)) }
  else m.add(rod(Array.from({ length: 9 }, (_, i) => { const t = i / 8 * 2 - 1; return [-0.226 * big + 0.045 * t * t, y - 0.075 + 0.040 * t * t, t * 0.085] }), 0.0105, 6, 10), INK, { sway: lively(y) })
  if (kind === 'cat' || kind === 'pig') for (const s of [-1, 1]) m.add(turned([[0.075, 0], [0.060, 0.07], [0.022, 0.15], [0, 0.17]], 9), shade(skin, INK, 0.15), at(0, y + 0.145, s * 0.145, { turn: [s * 0.42, 0, 0] }))
  if (kind === 'turtle') m.add(lump(0.20, 0.34, 0.30, { round: 14, tall: 10 }), (p) => shade(rgb('#7a5a3a'), rgb('#a8824a'), 0.5 + 0.5 * Math.sin(p[1] * 22) * Math.sin(p[2] * 20)), { at: [0.17, 0.52, 0] })
  for (const s of [-1, 1]) { // Arms: one on the counter, one up in the air.
    const up = wave && s > 0, hand = up ? [-0.10, 1.34, s * 0.46] : [-0.36, 0.84, s * 0.19]
    m.add(rod([[0.0, 0.70, s * 0.20], up ? [-0.02, 0.92, s * 0.37] : [-0.16, 0.66, s * 0.30], hand], t => 0.055 - t * 0.010, 9, 8), skin, { sway: p => lively(p[1]) * (up ? 1.0 + Math.max(0, p[1] - 0.8) * 3.4 : 1) })
    m.add(lump(0.068, 0.068, 0.068, { round: 9, tall: 7 }), kind === 'crab' ? skin : shade(skin, belly, 0.3), { at: hand, sway: lively(hand[1]) * (up ? 2.8 : 1) })
  }
  if (hat) {
    const tip = kind === 'frog' ? 0.17 : 0.13
    m.add(turned([[0.36, -0.035], [0.375, -0.02], [0.26, 0.03], [0.155, 0.055], [0.135, 0.15], [0.07, 0.19], [0, 0.195]], 18), (p, n, u) => STRAW.map(one => one * (0.86 + 0.16 * Math.sin(p[1] * 130 + u * 3))), at(0.03, y + tip, 0, { turn: [0, 0, -0.14] }))
    m.add(turned([[0.158, 0.05], [0.162, 0.07], [0.145, 0.10]], 18), apron, at(0.03, y + tip, 0, { turn: [0, 0, -0.14] }))
  }
  void box; void sheet; void TAU; void seed
  m.pop()
}
