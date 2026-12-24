// Shared colour system, pattern metadata, contrast/CVD proofs, and SVG
// recolouring helpers for Hafa TV party games (`games/look/`).
//
// Zero runtime dependencies; works in Node 22 and modern browsers.
// Every player primary colour is tuned to hold >= 3.0:1 WCAG non-text contrast
// against both dark-blue stage backgrounds (#08131C, #0B1D2A) and light cards
// (#FFFFFF, #FFFDF8), >= 4.5:1 text contrast with its paired ink colour, and
// strong pairwise CIELAB DeltaE2000 separation in normal vision as well as
// protanopia, deuteranopia, and tritanopia — reinforced by 8 distinct patterns
// and the player's animal avatar.

export const STAGE_BACKGROUNDS = Object.freeze({
  deepBlue: '#08131C',
  midBlue: '#0B1D2A',
  surfaceBlue: '#122B3E',
  white: '#FFFFFF',
  cream: '#FFFDF8',
})

// Sentinel hexes baked into recolourable sprites (`crab-*.svg`, `canoe.svg`,
// `splat-*.svg`). They match Player 1 (Coral) so every sprite renders cleanly
// as-is and strictly passes `validateSvg()` from `games/content.mjs`.
export const RECOLOR_SENTINELS = Object.freeze({
  primary: '#C72646',
  shade: '#941933',
  light: '#FF8096',
})

export const PLAYER_COLORS = Object.freeze([
  Object.freeze({
    slot: 1,
    id: 'coral',
    name: 'Coral',
    hex: '#C72646',
    shade: '#941933',
    light: '#FF8096',
    dark: '#A81B38',
    ink: '#FFFFFF',
    pattern: 'dots',
    patternLabel: 'Polka dots',
    sampleAvatar: 'avatar-01',
  }),
  Object.freeze({
    slot: 2,
    id: 'sky',
    name: 'Sky',
    hex: '#1294F0',
    shade: '#0B6DB8',
    light: '#7CCBFF',
    dark: '#0C63A8',
    ink: '#1A2332',
    pattern: 'waves',
    patternLabel: 'Ocean waves',
    sampleAvatar: 'avatar-12',
  }),
  Object.freeze({
    slot: 3,
    id: 'marigold',
    name: 'Marigold',
    hex: '#B58E00',
    shade: '#856700',
    light: '#FFD13B',
    dark: '#826400',
    ink: '#1A2332',
    pattern: 'stripes',
    patternLabel: 'Diagonal stripes',
    sampleAvatar: 'avatar-10',
  }),
  Object.freeze({
    slot: 4,
    id: 'orchid',
    name: 'Orchid',
    hex: '#7149F5',
    shade: '#512EC2',
    light: '#BBA3FF',
    dark: '#5732CC',
    ink: '#FFFFFF',
    pattern: 'diamonds',
    patternLabel: 'Diamonds',
    sampleAvatar: 'avatar-07',
  }),
  Object.freeze({
    slot: 5,
    id: 'lagoon',
    name: 'Lagoon',
    hex: '#007C70',
    shade: '#00574E',
    light: '#6BEAD6',
    dark: '#00695F',
    ink: '#FFFFFF',
    pattern: 'chevrons',
    patternLabel: 'Chevrons',
    sampleAvatar: 'avatar-06',
  }),
  Object.freeze({
    slot: 6,
    id: 'hibiscus',
    name: 'Hibiscus',
    hex: '#F0489A',
    shade: '#BA2670',
    light: '#FF99CB',
    dark: '#B02068',
    ink: '#1A2332',
    pattern: 'rings',
    patternLabel: 'Open rings',
    sampleAvatar: 'avatar-05',
  }),
  Object.freeze({
    slot: 7,
    id: 'palm',
    name: 'Palm',
    hex: '#1FA65E',
    shade: '#147A43',
    light: '#72E8A4',
    dark: '#167A44',
    ink: '#1A2332',
    pattern: 'grid',
    patternLabel: 'Woven grid',
    sampleAvatar: 'avatar-09',
  }),
  Object.freeze({
    slot: 8,
    id: 'sunset',
    name: 'Sunset',
    hex: '#AD6306',
    shade: '#7E4504',
    light: '#FFA966',
    dark: '#914F04',
    ink: '#FFFFFF',
    pattern: 'bars',
    patternLabel: 'Horizontal bars',
    sampleAvatar: 'avatar-11',
  }),
])

export function getPlayerColor(indexOrSlot) {
  const idx = ((Number(indexOrSlot) || 0) % PLAYER_COLORS.length + PLAYER_COLORS.length) % PLAYER_COLORS.length
  return PLAYER_COLORS[idx]
}

// Recolour a canonical sprite SVG string for player index 0..7.
// Replaces the documented Player 1 sentinel hexes case-insensitively while
// preserving strict SVG validity under `games/content.mjs`.
export function recolorSprite(svgSource, playerIndex) {
  const target = getPlayerColor(playerIndex)
  if (target.slot === 1) return svgSource
  return svgSource
    .replace(new RegExp(RECOLOR_SENTINELS.primary, 'gi'), target.hex)
    .replace(new RegExp(RECOLOR_SENTINELS.shade, 'gi'), target.shade)
    .replace(new RegExp(RECOLOR_SENTINELS.light, 'gi'), target.light)
}

export function hexToRgb(hex) {
  const clean = String(hex).trim().replace(/^#/, '')
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex([r, g, b]) {
  return '#' + [r, g, b]
    .map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
}

export function srgbChannelToLinear(c) {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
}

export function linearChannelToSrgb(c) {
  const clamped = Math.max(0, Math.min(1, c))
  const v = clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055
  return Math.round(v * 255)
}

export function relativeLuminance(hexOrRgb) {
  const [r, g, b] = typeof hexOrRgb === 'string' ? hexToRgb(hexOrRgb) : hexOrRgb
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  )
}

export function contrastRatio(colorA, colorB) {
  const l1 = relativeLuminance(colorA)
  const l2 = relativeLuminance(colorB)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

// Viénot, Brettel & Mollon (1999) full-dichromacy linear-RGB projection matrices.
export const CVD_MATRICES = Object.freeze({
  protanopia: Object.freeze([
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ]),
  deuteranopia: Object.freeze([
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.011820, 0.042940, 0.968881],
  ]),
  tritanopia: Object.freeze([
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.303900],
  ]),
})

export function simulateCvdRgb(hexOrRgb, mode) {
  const rgb = typeof hexOrRgb === 'string' ? hexToRgb(hexOrRgb) : hexOrRgb
  if (mode === 'normal') return rgb
  if (mode === 'achromatopsia' || mode === 'greyscale') {
    const y = relativeLuminance(rgb)
    const g = linearChannelToSrgb(y)
    return [g, g, g]
  }
  const m = CVD_MATRICES[mode]
  if (!m) throw new Error(`Unknown CVD simulation mode: ${mode}`)
  const [r, g, b] = rgb.map(srgbChannelToLinear)
  return [
    linearChannelToSrgb(m[0][0] * r + m[0][1] * g + m[0][2] * b),
    linearChannelToSrgb(m[1][0] * r + m[1][1] * g + m[1][2] * b),
    linearChannelToSrgb(m[2][0] * r + m[2][1] * g + m[2][2] * b),
  ]
}

export function simulateCvdHex(hex, mode) {
  return rgbToHex(simulateCvdRgb(hex, mode))
}

export function rgbToLab([r, g, b]) {
  const R = srgbChannelToLinear(r)
  const G = srgbChannelToLinear(g)
  const B = srgbChannelToLinear(b)
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047
  const Y = (0.2126729 * R + 0.7151522 * G + 0.0721750 * B) / 1.00000
  const Z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const fx = f(X)
  const fy = f(Y)
  const fz = f(Z)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

export function deltaE2000(lab1, lab2) {
  const [L1, a1, b1] = lab1
  const [L2, a2, b2] = lab2
  const avgL = (L1 + L2) / 2
  const C1 = Math.hypot(a1, b1)
  const C2 = Math.hypot(a2, b2)
  const avgC = (C1 + C2) / 2
  const avgC7 = Math.pow(avgC, 7)
  const G = 0.5 * (1 - Math.sqrt(avgC7 / (avgC7 + Math.pow(25, 7))))
  const a1p = a1 * (1 + G)
  const a2p = a2 * (1 + G)
  const C1p = Math.hypot(a1p, b1)
  const C2p = Math.hypot(a2p, b2)
  const avgCp = (C1p + C2p) / 2
  const h1p = (Math.atan2(b1, a1p) * 180 / Math.PI + 360) % 360
  const h2p = (Math.atan2(b2, a2p) * 180 / Math.PI + 360) % 360
  const dLp = L2 - L1
  const dCp = C2p - C1p
  let dhp = 0
  if (C1p * C2p !== 0) {
    let diff = h2p - h1p
    if (diff > 180) diff -= 360
    else if (diff < -180) diff += 360
    dhp = diff
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * Math.PI / 180)
  let avgHp = (h1p + h2p) / 2
  if (Math.abs(h1p - h2p) > 180) avgHp += h1p + h2p < 360 ? 180 : -180
  if (C1p * C2p === 0) avgHp = h1p + h2p
  const T =
    1 -
    0.17 * Math.cos(((avgHp - 30) * Math.PI) / 180) +
    0.24 * Math.cos((2 * avgHp * Math.PI) / 180) +
    0.32 * Math.cos(((3 * avgHp + 6) * Math.PI) / 180) -
    0.20 * Math.cos(((4 * avgHp - 63) * Math.PI) / 180)
  const dTheta = 30 * Math.exp(-Math.pow((avgHp - 275) / 25, 2))
  const avgCp7 = Math.pow(avgCp, 7)
  const Rc = 2 * Math.sqrt(avgCp7 / (avgCp7 + Math.pow(25, 7)))
  const Sl = 1 + (0.015 * Math.pow(avgL - 50, 2)) / Math.sqrt(20 + Math.pow(avgL - 50, 2))
  const Sc = 1 + 0.045 * avgCp
  const Sh = 1 + 0.015 * avgCp * T
  const Rt = -Math.sin((2 * dTheta * Math.PI) / 180) * Rc
  return Math.sqrt(
    Math.pow(dLp / Sl, 2) +
    Math.pow(dCp / Sc, 2) +
    Math.pow(dHp / Sh, 2) +
    Rt * (dCp / Sc) * (dHp / Sh),
  )
}

export function minimumPairwiseDeltaE(mode = 'normal') {
  let min = Infinity
  let closestPair = null
  const labs = PLAYER_COLORS.map(p => rgbToLab(simulateCvdRgb(p.hex, mode)))
  for (let i = 0; i < labs.length; i++) {
    for (let j = i + 1; j < labs.length; j++) {
      const d = deltaE2000(labs[i], labs[j])
      if (d < min) {
        min = d
        closestPair = [PLAYER_COLORS[i].name, PLAYER_COLORS[j].name]
      }
    }
  }
  return { mode, minDeltaE: min, closestPair }
}
