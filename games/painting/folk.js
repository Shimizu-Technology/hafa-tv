// The people on the way: cousins of Pip. The same big head over a small bell of a coat, two stout boots, and ears that tell who it is. They stand at their counters
// and on the wall and wave. They are passed at a run, so each is one clear outline, a light muzzle, two eyes and a colour; part of the same mesh as the place.
import { clamp, lump, mix, rgb, rod, shade, turned } from './mold.js'

const INK = rgb('#2a1a2c'), WHITE = rgb('#fff3df'), STRAW = rgb('#e9bf74'), BLUSH = rgb('#ee8a70'), BOOT = rgb('#4a3350')
const KINDS = {
  bear: { skin: rgb('#a5673d'), belly: rgb('#f0cd9d') }, rabbit: { skin: rgb('#dcbf9f'), belly: rgb('#fdeedb') }, cat: { skin: rgb('#665a80'), belly: rgb('#ecd9cf') },
  otter: { skin: rgb('#855a45'), belly: rgb('#ecd2ab') }, tanuki: { skin: rgb('#97806b'), belly: rgb('#f2e4cd') },
}
export const FOLK = Object.keys(KINDS)

// Stands on (0, 0, 0) and looks towards -x. `wave` lifts an arm, `apron` is the colour of the coat.
export function folk(m, kind, { apron, hat = true, size = 1, wave = true, turn = 0 }) {
  const { skin, belly } = KINDS[kind], lively = y => Math.max(0, y - 0.3) * 0.030, dark = shade(skin, INK, 0.45), trim = shade(apron, WHITE, 0.72)
  m.push(0, 0, 0, turn, 0, 0, size)
  const at = (x, y, z, more = {}) => ({ at: [x, y, z], sway: lively(y), ...more })
  for (const s of [-1, 1]) { m.add(lump(0.125, 0.085, 0.085, { round: 10, tall: 6 }), BOOT, { at: [-0.035, 0.07, s * 0.105] }); m.add(rod([[0, 0.09, s * 0.10], [0, 0.30, s * 0.095]], 0.070, 7, 1), BOOT.map(one => one * 1.25)) }
  // The coat: a bell with a light hem, closed by two big buttons, and a scarf where the head sits on it.
  m.add(turned([[0.20, 0.25], [0.285, 0.225], [0.292, 0.25], [0.262, 0.42], [0.215, 0.60], [0.165, 0.76], [0.0, 0.80]], 14), (p, n) => apron.map(one => one * mix(0.72, 1.10, clamp(p[1] * 1.1 + n[1] * 0.2))), { sway: p => lively(p[1]) })
  m.add(turned([[0.272, 0.215], [0.312, 0.235], [0.306, 0.285], [0.266, 0.30]], 14), trim)
  for (const y of [0.42, 0.57]) m.add(lump(0.018, 0.028, 0.028, { round: 7, tall: 4 }), trim, at(-0.262 + (y - 0.42) * 0.30, y, 0))
  m.add(turned([[0.13, 0.735], [0.200, 0.755], [0.205, 0.80], [0.13, 0.835]], 12), shade(apron, INK, 0.38), { sway: p => lively(p[1]) })
  // The head: broad, low and heavy, with a light muzzle in front.
  const y = 1.055, mask = kind === 'tanuki'
  m.add(lump(0.285, 0.265, 0.335, { round: 18, tall: 12 }), (p, n) => {
    const low = clamp((-p[0] - p[1] * 1.5 - 0.17) * 9), eyeBand = mask && p[0] < -0.14 && Math.abs(p[1] - 0.02) < 0.085 && Math.abs(p[2]) > 0.055
    return (eyeBand ? dark : shade(skin, belly, low)).map(one => one * mix(0.80, 1.07, clamp(0.5 + n[1] * 0.55)))
  }, at(0, y, 0))
  m.add(lump(0.105, 0.082, 0.120, { round: 12, tall: 7 }), belly, at(-0.235, y - 0.085, 0))
  m.add(lump(0.034, 0.030, 0.044, { round: 8, tall: 5 }), INK, at(-0.335, y - 0.050, 0))
  for (const s of [-1, 1]) {
    m.add(lump(0.024, 0.060, 0.046, { round: 9, tall: 6 }), INK, at(-0.258, y + 0.030, s * 0.135, { turn: [0, -s * 0.42, 0] }))
    m.add(lump(0.012, 0.019, 0.016, { round: 6, tall: 4 }), [1.6, 1.55, 1.45], at(-0.281, y + 0.055, s * 0.126))
    m.add(lump(0.012, 0.028, 0.044, { round: 7, tall: 4 }), BLUSH, at(-0.222, y - 0.070, s * 0.205, { turn: [0, -s * 0.72, 0] }))
    if (kind === 'rabbit') m.add(rod([[0, 0.21, s * 0.115], [0.02, 0.37, s * 0.150], [0.05, 0.53, s * 0.165], [0.10, 0.62, s * 0.185]], t => 0.064 * Math.sin(Math.PI * (0.16 + 0.72 * t)) + 0.010, 8, 6), (p, n) => n[0] < -0.45 ? BLUSH : skin, at(0, y, 0))
    else if (kind === 'cat') m.add(turned([[0.120, 0], [0.088, 0.09], [0.035, 0.20], [0, 0.225]], 8), (p, n) => n[0] < -0.5 && p[1] < 0.15 ? BLUSH : skin, at(0, y + 0.17, s * 0.205, { turn: [s * 0.36, 0, 0] }))
    else { const r = kind === 'otter' ? 0.070 : 0.105; m.add(lump(r * 0.55, r, r, { round: 10, tall: 7 }), (p, n) => n[0] < -0.55 ? belly : mask ? dark : skin, at(0, y + 0.205, s * 0.225)) }
    // Arms in sleeves: one busy in front, one up in the air.
    const up = wave && s > 0, hand = up ? [-0.10, 1.28, s * 0.55] : [-0.36, 0.60, s * 0.20], lift = p => lively(p[1]) * (up ? 1.0 + Math.max(0, p[1] - 0.7) * 3.4 : 1)
    m.add(rod([[0.0, 0.68, s * 0.13], up ? [-0.02, 0.84, s * 0.38] : [-0.17, 0.55, s * 0.30], hand], t => 0.066 + t * 0.014, 8, 5), (p, n, u, v) => apron.map(one => one * mix(0.86, 1.06, clamp(0.5 + n[1] * 0.5))), { sway: lift })
    m.add(lump(0.082, 0.082, 0.078, { round: 9, tall: 6 }), shade(skin, belly, 0.25), { at: hand, sway: lively(hand[1]) * (up ? 2.8 : 1) })
  }
  if (hat) { // Pushed back, so that the face stays free; the ears stick out at its sides.
    m.add(turned([[0.325, -0.030], [0.342, -0.014], [0.245, 0.030], [0.165, 0.052], [0.142, 0.135], [0.080, 0.175], [0, 0.18]], 16), (p, n, u) => STRAW.map(one => one * (0.84 + 0.18 * Math.sin(p[1] * 130 + u * 3))), at(0.065, y + 0.215, 0, { turn: [0, 0, -0.30] }))
    m.add(turned([[0.166, 0.045], [0.172, 0.066], [0.152, 0.098]], 16), apron, at(0.065, y + 0.215, 0, { turn: [0, 0, -0.30] }))
  }
  m.pop()
}
