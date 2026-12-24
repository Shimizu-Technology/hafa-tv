import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { MAX_SVG_BYTES, loadContent, validateSvg } from '../content.mjs'
import { DEFAULT_AVATARS } from '../packs.mjs'
import { loadGuestAssets } from '../http.mjs'
import { loadTvScreenAssets } from '../screen.mjs'
import {
  PLAYER_COLORS,
  RECOLOR_SENTINELS,
  STAGE_BACKGROUNDS,
  contrastRatio,
  minimumPairwiseDeltaE,
  recolorSprite,
} from './palette.mjs'

const LOOK_DIR = path.dirname(fileURLToPath(import.meta.url))
const GAMES_DIR = path.dirname(LOOK_DIR)
const SPRITES_DIR = path.join(LOOK_DIR, 'sprites')
const ICONS_DIR = path.join(LOOK_DIR, 'icons')
const GALLERY_DIR = path.join(LOOK_DIR, 'gallery')

const EXPECTED_SPRITES = [
  'crab-idle', 'crab-dash', 'crab-dizzy',
  'canoe',
  'basket', 'coconut', 'coconut-golden',
  'grumpy-crab', 'seagull',
  'reef-mid', 'reef-end', 'reef-patch',
  'wave', 'buoy', 'finish-line',
  'island-large', 'island-medium', 'island-small',
  'splat-a', 'splat-b', 'splat-c',
  'token-brush', 'token-speed', 'palm-shadow',
]

const RECOLORABLE_SPRITES = [
  'crab-idle', 'crab-dash', 'crab-dizzy',
  'canoe',
  'splat-a', 'splat-b', 'splat-c',
]

const EXPECTED_ICONS = [
  'match', 'draw', 'splash', 'canoe', 'coconut', 'sumo',
  'photo', 'year', 'fake', 'imposter', 'charades', 'likely',
]

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractCssClassNames(css) {
  const clean = stripCssComments(css)
  const classes = new Set()
  // Walk top-level and @media selector headers (anything outside `{ ... }` declaration bodies)
  let depth = 0
  let buf = ''
  const selectors = []
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '{') {
      const header = buf.trim()
      buf = ''
      if (header && !header.startsWith('@keyframes')) {
        if (!header.startsWith('@')) {
          selectors.push(header)
        }
      }
      depth++
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
      buf = ''
    } else if (ch === ';' && depth > 0) {
      buf = ''
    } else {
      buf += ch
    }
  }
  for (const sel of selectors) {
    for (const m of sel.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
      classes.add(m[1])
    }
  }
  return classes
}

test('8 player colours meet WCAG contrast on dark blue, white, cream, and ink pairs', () => {
  assert.equal(PLAYER_COLORS.length, 8)

  const seenHex = new Set()
  const seenPatterns = new Set()
  const seenAvatars = new Set()
  const validAvatars = new Set(DEFAULT_AVATARS)

  for (const p of PLAYER_COLORS) {
    assert.equal(seenHex.has(p.hex), false, `Duplicate player hex ${p.hex}`)
    seenHex.add(p.hex)
    assert.equal(seenPatterns.has(p.pattern), false, `Duplicate pattern ${p.pattern}`)
    seenPatterns.add(p.pattern)
    assert.ok(validAvatars.has(p.sampleAvatar), `Unknown sample avatar ${p.sampleAvatar}`)
    assert.equal(seenAvatars.has(p.sampleAvatar), false, `Duplicate sample avatar ${p.sampleAvatar}`)
    seenAvatars.add(p.sampleAvatar)

    // Non-text graphical / UI contrast >= 3.0:1 on BOTH dark blue and light card backgrounds
    for (const [bgName, bgHex] of [
      ['deepBlue', STAGE_BACKGROUNDS.deepBlue],
      ['midBlue', STAGE_BACKGROUNDS.midBlue],
      ['white', STAGE_BACKGROUNDS.white],
      ['cream', STAGE_BACKGROUNDS.cream],
    ]) {
      const ratio = contrastRatio(p.hex, bgHex)
      assert.ok(
        ratio >= 3.0,
        `Player ${p.slot} (${p.name} ${p.hex}) contrast vs ${bgName} (${bgHex}) is ${ratio.toFixed(2)}:1, expected >= 3.0:1`,
      )
    }

    // Text contrast >= 4.5:1 for ink on primary swatch, light on dark surface, dark on white/cream
    const inkRatio = contrastRatio(p.ink, p.hex)
    assert.ok(inkRatio >= 4.5, `Player ${p.slot} ink contrast is ${inkRatio.toFixed(2)}:1, expected >= 4.5:1`)

    const lightOnDark = contrastRatio(p.light, STAGE_BACKGROUNDS.surfaceBlue)
    assert.ok(lightOnDark >= 4.5, `Player ${p.slot} light tint on surfaceBlue is ${lightOnDark.toFixed(2)}:1, expected >= 4.5:1`)

    const darkOnWhite = contrastRatio(p.dark, STAGE_BACKGROUNDS.white)
    assert.ok(darkOnWhite >= 4.5, `Player ${p.slot} dark tint on white is ${darkOnWhite.toFixed(2)}:1, expected >= 4.5:1`)

    const darkOnCream = contrastRatio(p.dark, STAGE_BACKGROUNDS.cream)
    assert.ok(darkOnCream >= 4.5, `Player ${p.slot} dark tint on cream is ${darkOnCream.toFixed(2)}:1, expected >= 4.5:1`)
  }
})

test('8 player colours maintain strong pairwise CIELAB separation in normal vision and CVD', () => {
  const normal = minimumPairwiseDeltaE('normal')
  const protan = minimumPairwiseDeltaE('protanopia')
  const deutan = minimumPairwiseDeltaE('deuteranopia')
  const tritan = minimumPairwiseDeltaE('tritanopia')

  assert.ok(normal.minDeltaE >= 18.0, `Normal min DeltaE2000=${normal.minDeltaE.toFixed(2)} (${normal.closestPair})`)
  assert.ok(protan.minDeltaE >= 8.5, `Protanopia min DeltaE2000=${protan.minDeltaE.toFixed(2)} (${protan.closestPair})`)
  assert.ok(deutan.minDeltaE >= 8.5, `Deuteranopia min DeltaE2000=${deutan.minDeltaE.toFixed(2)} (${deutan.closestPair})`)
  assert.ok(tritan.minDeltaE >= 8.5, `Tritanopia min DeltaE2000=${tritan.minDeltaE.toFixed(2)} (${tritan.closestPair})`)
})

test('tokens.css matches palette.mjs values and defines 8 distinct CSP-safe CSS patterns', () => {
  const tokensCss = fs.readFileSync(path.join(LOOK_DIR, 'tokens.css'), 'utf8')
  const clean = stripCssComments(tokensCss)

  for (const p of PLAYER_COLORS) {
    assert.match(clean, new RegExp(`--k-p${p.slot}:\\s*${p.hex}`, 'i'), `Missing --k-p${p.slot}`)
    assert.match(clean, new RegExp(`--k-p${p.slot}-shade:\\s*${p.shade}`, 'i'), `Missing --k-p${p.slot}-shade`)
    assert.match(clean, new RegExp(`--k-p${p.slot}-light:\\s*${p.light}`, 'i'), `Missing --k-p${p.slot}-light`)
    assert.match(clean, new RegExp(`--k-p${p.slot}-dark:\\s*${p.dark}`, 'i'), `Missing --k-p${p.slot}-dark`)
    assert.match(clean, new RegExp(`--k-p${p.slot}-ink:\\s*${p.ink}`, 'i'), `Missing --k-p${p.slot}-ink`)
    assert.match(clean, new RegExp(`\\.k-pattern-${p.slot}\\b`), `Missing .k-pattern-${p.slot}`)
    assert.match(clean, new RegExp(`\\.k-pattern-${p.pattern}\\b`), `Missing .k-pattern-${p.pattern}`)
  }

  // No data: URIs, external urls, or conic-gradient (older TV browser safety)
  assert.equal(/url\s*\(/i.test(clean), false, 'tokens.css must not use url() or data: URIs')
  assert.equal(/conic-gradient/i.test(clean), false, 'tokens.css must avoid conic-gradient for older TV browsers')
})

test('all 24 shared sprites pass content.mjs validateSvg, recolouring, tiling, and sizing checks', () => {
  const diskSprites = fs.readdirSync(SPRITES_DIR)
    .filter(f => f.endsWith('.svg'))
    .map(f => f.slice(0, -4))
    .sort()

  assert.deepEqual(diskSprites, [...EXPECTED_SPRITES].sort())

  for (const name of EXPECTED_SPRITES) {
    const src = fs.readFileSync(path.join(SPRITES_DIR, `${name}.svg`), 'utf8')
    const res = validateSvg(src, { maxBytes: MAX_SVG_BYTES })
    assert.equal(res.ok, true, `Sprite ${name}.svg failed validateSvg: ${res.reason}`)
  }

  // Recolourable sprites must swap sentinel hexes cleanly for all 8 players
  for (const name of RECOLORABLE_SPRITES) {
    const src = fs.readFileSync(path.join(SPRITES_DIR, `${name}.svg`), 'utf8')
    assert.ok(
      src.toUpperCase().includes(RECOLOR_SENTINELS.primary),
      `Recolourable sprite ${name}.svg must contain sentinel ${RECOLOR_SENTINELS.primary}`,
    )
    for (let i = 0; i < PLAYER_COLORS.length; i++) {
      const recolored = recolorSprite(src, i)
      const res = validateSvg(recolored, { maxBytes: MAX_SVG_BYTES })
      assert.equal(res.ok, true, `Recoloured ${name}.svg for slot ${i + 1} failed validateSvg: ${res.reason}`)
      assert.ok(
        recolored.toUpperCase().includes(PLAYER_COLORS[i].hex),
        `Recoloured ${name}.svg for slot ${i + 1} missing target hex ${PLAYER_COLORS[i].hex}`,
      )
    }
  }

  // Reef tiling edges align at x=0 and x=256 on reef-mid and x=0 on reef-end
  const reefMid = fs.readFileSync(path.join(SPRITES_DIR, 'reef-mid.svg'), 'utf8')
  const reefEnd = fs.readFileSync(path.join(SPRITES_DIR, 'reef-end.svg'), 'utf8')
  for (const y of ['52', '62', '76', '94', '158', '180', '194', '204']) {
    assert.ok(reefMid.includes(`0 ${y}`), `reef-mid.svg missing left seam y=${y}`)
    assert.ok(reefMid.includes(`256 ${y}`), `reef-mid.svg missing right seam y=${y}`)
    assert.ok(reefEnd.includes(`0 ${y}`), `reef-end.svg missing left seam y=${y}`)
  }

  // Three islands strictly shrink in radius
  const islandRadii = ['island-large', 'island-medium', 'island-small'].map(name => {
    const svg = fs.readFileSync(path.join(SPRITES_DIR, `${name}.svg`), 'utf8')
    const m = /<circle cx="128" cy="128" r="(\d+)" fill="#C87D44"/.exec(svg)
    assert.ok(m, `${name}.svg missing sand circle`)
    return Number(m[1])
  })
  assert.ok(islandRadii[0] > islandRadii[1] && islandRadii[1] > islandRadii[2], `Islands must shrink: ${islandRadii}`)
})

test('all 12 game choosing-wall icons exist, pass validateSvg, and have zero lettering', () => {
  const diskIcons = fs.readdirSync(ICONS_DIR)
    .filter(f => f.endsWith('.svg'))
    .map(f => f.slice(0, -4))
    .sort()

  assert.deepEqual(diskIcons, [...EXPECTED_ICONS].sort())

  for (const id of EXPECTED_ICONS) {
    const src = fs.readFileSync(path.join(ICONS_DIR, `${id}.svg`), 'utf8')
    const res = validateSvg(src, { maxBytes: MAX_SVG_BYTES })
    assert.equal(res.ok, true, `Icon ${id}.svg failed validateSvg: ${res.reason}`)
    assert.equal(/<text\b/i.test(src), false, `Icon ${id}.svg must contain no lettering`)
  }
})

// Pure-Node 2D affine SVG bounds estimator (supports translate/rotate/scale,
// circle/ellipse/rect/line/polygon/path + inherited stroke-width) so CI on
// Ubuntu and macOS catches any icon outline that clips or enters the 2% margin.
function mulMat(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

function parseTransform(str) {
  let m = [1, 0, 0, 1, 0, 0]
  if (!str) return m
  for (const match of str.matchAll(/(translate|rotate|scale)\(([^)]+)\)/g)) {
    const fn = match[1]
    const nums = match[2].trim().split(/[\s,]+/).map(Number)
    if (fn === 'translate') {
      m = mulMat(m, [1, 0, 0, 1, nums[0] || 0, nums[1] || 0])
    } else if (fn === 'scale') {
      const sx = nums[0] ?? 1
      const sy = nums[1] ?? sx
      m = mulMat(m, [sx, 0, 0, sy, 0, 0])
    } else if (fn === 'rotate') {
      const rad = (nums[0] || 0) * Math.PI / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const cx = nums[1] || 0
      const cy = nums[2] || 0
      let r = [cos, sin, -sin, cos, 0, 0]
      if (cx || cy) {
        r = mulMat([1, 0, 0, 1, cx, cy], mulMat(r, [1, 0, 0, 1, -cx, -cy]))
      }
      m = mulMat(m, r)
    }
  }
  return m
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function matMaxScale(m) {
  return Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]))
}

function sampleSvgPath(d) {
  const pts = []
  const tokens = d.match(/[MmLlHhVvCcQqZz]|-?(?:\d+\.?\d*|\.\d+)/g) || []
  let i = 0
  let cmd = ''
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  const nextNum = () => Number(tokens[i++])
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      cmd = tokens[i++]
      if (cmd === 'Z' || cmd === 'z') {
        cx = sx
        cy = sy
        continue
      }
    }
    if (cmd === 'M' || cmd === 'L') {
      const x = nextNum()
      const y = nextNum()
      cx = x
      cy = y
      if (cmd === 'M') { sx = cx; sy = cy; cmd = 'L' }
      pts.push([cx, cy])
    } else if (cmd === 'm' || cmd === 'l') {
      cx += nextNum()
      cy += nextNum()
      if (cmd === 'm') { sx = cx; sy = cy; cmd = 'l' }
      pts.push([cx, cy])
    } else if (cmd === 'H') {
      cx = nextNum()
      pts.push([cx, cy])
    } else if (cmd === 'h') {
      cx += nextNum()
      pts.push([cx, cy])
    } else if (cmd === 'V') {
      cy = nextNum()
      pts.push([cx, cy])
    } else if (cmd === 'v') {
      cy += nextNum()
      pts.push([cx, cy])
    } else if (cmd === 'C' || cmd === 'c') {
      const rel = cmd === 'c'
      const x0 = cx
      const y0 = cy
      const x1 = (rel ? x0 : 0) + nextNum()
      const y1 = (rel ? y0 : 0) + nextNum()
      const x2 = (rel ? x0 : 0) + nextNum()
      const y2 = (rel ? y0 : 0) + nextNum()
      const x3 = (rel ? x0 : 0) + nextNum()
      const y3 = (rel ? y0 : 0) + nextNum()
      for (let s = 0; s <= 16; s++) {
        const t = s / 16
        const u = 1 - t
        pts.push([
          u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
          u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
        ])
      }
      cx = x3
      cy = y3
    } else if (cmd === 'Q' || cmd === 'q') {
      const rel = cmd === 'q'
      const x0 = cx
      const y0 = cy
      const x1 = (rel ? x0 : 0) + nextNum()
      const y1 = (rel ? y0 : 0) + nextNum()
      const x2 = (rel ? x0 : 0) + nextNum()
      const y2 = (rel ? y0 : 0) + nextNum()
      for (let s = 0; s <= 16; s++) {
        const t = s / 16
        const u = 1 - t
        pts.push([
          u * u * x0 + 2 * u * t * x1 + t * t * x2,
          u * u * y0 + 2 * u * t * y1 + t * t * y2,
        ])
      }
      cx = x2
      cy = y2
    } else {
      i++
    }
  }
  return pts
}

function measureSvgBounds(svgSource) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const stack = [{ mat: [1, 0, 0, 1, 0, 0], stroke: 'none', strokeWidth: 1 }]

  for (const m of svgSource.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) {
    const isClose = m[1] === '/'
    const tag = m[2]
    const attrStr = m[3]
    const selfClosing = m[4] === '/'
    if (isClose) {
      if (stack.length > 1) stack.pop()
      continue
    }
    const attrs = {}
    for (const a of attrStr.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g)) {
      attrs[a[1]] = a[2]
    }
    const parent = stack[stack.length - 1]
    const mat = attrs.transform ? mulMat(parent.mat, parseTransform(attrs.transform)) : parent.mat
    const stroke = attrs.stroke ?? parent.stroke
    const strokeWidth = attrs['stroke-width'] !== undefined ? Number(attrs['stroke-width']) : parent.strokeWidth
    const pad = stroke !== 'none' ? (strokeWidth * matMaxScale(mat)) / 2 : 0

    const localPts = []
    if (tag === 'circle') {
      const cx = Number(attrs.cx || 0)
      const cy = Number(attrs.cy || 0)
      const r = Number(attrs.r || 0)
      for (let k = 0; k < 24; k++) {
        const ang = (k / 24) * Math.PI * 2
        localPts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r])
      }
    } else if (tag === 'ellipse') {
      const cx = Number(attrs.cx || 0)
      const cy = Number(attrs.cy || 0)
      const rx = Number(attrs.rx || 0)
      const ry = Number(attrs.ry || 0)
      for (let k = 0; k < 24; k++) {
        const ang = (k / 24) * Math.PI * 2
        localPts.push([cx + Math.cos(ang) * rx, cy + Math.sin(ang) * ry])
      }
    } else if (tag === 'rect') {
      const x = Number(attrs.x || 0)
      const y = Number(attrs.y || 0)
      const w = Number(attrs.width || 0)
      const h = Number(attrs.height || 0)
      localPts.push([x, y], [x + w, y], [x + w, y + h], [x, y + h])
    } else if (tag === 'line') {
      localPts.push([Number(attrs.x1 || 0), Number(attrs.y1 || 0)], [Number(attrs.x2 || 0), Number(attrs.y2 || 0)])
    } else if (tag === 'polygon' && attrs.points) {
      const nums = attrs.points.trim().split(/[\s,]+/).map(Number)
      for (let k = 0; k + 1 < nums.length; k += 2) localPts.push([nums[k], nums[k + 1]])
    } else if (tag === 'path' && attrs.d) {
      localPts.push(...sampleSvgPath(attrs.d))
    }

    for (const [lx, ly] of localPts) {
      const [gx, gy] = applyMat(mat, lx, ly)
      if (gx - pad < minX) minX = gx - pad
      if (gx + pad > maxX) maxX = gx + pad
      if (gy - pad < minY) minY = gy - pad
      if (gy + pad > maxY) maxY = gy + pad
    }

    if (!selfClosing) {
      stack.push({ mat, stroke, strokeWidth })
    }
  }

  return { minX, minY, maxX, maxY, left: minX, top: minY, right: 256 - maxX, bottom: 256 - maxY }
}

test('all 12 game choosing-wall icons keep at least 2% empty margin on all four sides', () => {
  const minMargin = 256 * 0.02 // 5.12 SVG units (>= 6 px at 300 px)
  for (const id of EXPECTED_ICONS) {
    const src = fs.readFileSync(path.join(ICONS_DIR, `${id}.svg`), 'utf8')
    const b = measureSvgBounds(src)
    assert.ok(
      b.left >= minMargin && b.top >= minMargin && b.right >= minMargin && b.bottom >= minMargin,
      `Icon ${id}.svg encroaches on 2% (${minMargin.toFixed(2)}) safe margin: ` +
      `L=${b.left.toFixed(1)} T=${b.top.toFixed(1)} R=${b.right.toFixed(1)} B=${b.bottom.toFixed(1)}`,
    )
  }
})

test('all CSS class names in tokens.css, phone-kit.css, and screen-kit.css start with k-', () => {
  for (const file of ['tokens.css', 'phone-kit.css', 'screen-kit.css']) {
    const css = fs.readFileSync(path.join(LOOK_DIR, file), 'utf8')
    const classes = extractCssClassNames(css)
    assert.ok(classes.size > 0, `${file} should define k-* classes`)
    for (const cls of classes) {
      assert.ok(cls.startsWith('k-'), `Class ".${cls}" in ${file} must start with "k-"`)
    }
  }
})

test('both kits include every required component, animate only transform/opacity, and support reduced motion', () => {
  const requiredClasses = [
    'k-t-display', 'k-t-title', 'k-t-heading', 'k-t-body', 'k-t-label', 'k-t-caption',
    'k-btn', 'k-btn-primary', 'k-btn-secondary', 'k-btn-danger',
    'k-pad', 'k-pad-nub',
    'k-slider-wrap', 'k-slider-value', 'k-slider-ticks',
    'k-countdown', 'k-countdown-num',
    'k-timer', 'k-timer-track', 'k-timer-fill',
    'k-scores', 'k-score-row', 'k-score-points',
    'k-winner', 'k-winner-name', 'k-winner-reason',
    'k-strip', 'k-strip-good', 'k-strip-warn', 'k-strip-danger',
    'k-game-grid', 'k-game-tile', 'k-game-icon',
  ]

  for (const file of ['phone-kit.css', 'screen-kit.css']) {
    const css = stripCssComments(fs.readFileSync(path.join(LOOK_DIR, file), 'utf8'))
    const classes = extractCssClassNames(css)

    for (const cls of requiredClasses) {
      assert.ok(classes.has(cls), `${file} missing required component class .${cls}`)
    }

    // Reduced motion media query + helper class
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, `${file} missing prefers-reduced-motion`)
    assert.match(css, /\.k-reduced-motion\b/, `${file} missing .k-reduced-motion`)

    // Every transition property must only reference transform or opacity (never `all` or layout properties)
    for (const m of css.matchAll(/transition\s*:\s*([^;]+);/gi)) {
      const val = m[1].trim()
      if (val === 'none' || val === 'none !important') continue
      assert.equal(/\ball\b/i.test(val), false, `${file} uses forbidden "transition: all"`)
      const parts = []
      let depth = 0
      let start = 0
      for (let i = 0; i < val.length; i++) {
        if (val[i] === '(') depth++
        else if (val[i] === ')') depth = Math.max(0, depth - 1)
        else if (val[i] === ',' && depth === 0) {
          parts.push(val.slice(start, i))
          start = i + 1
        }
      }
      parts.push(val.slice(start))
      for (const part of parts) {
        const prop = part.trim().split(/\s+/)[0]
        assert.ok(
          prop === 'transform' || prop === 'opacity',
          `${file} transitions "${prop}" (only transform and opacity allowed): ${val}`,
        )
      }
    }

    // Keyframes must never animate from scale(0) or animate layout properties
    for (const m of css.matchAll(/@keyframes\s+[^{]+\{([\s\S]*?)\n\}/g)) {
      const body = m[1]
      assert.equal(/scale\(\s*0(?:\.0+)?\s*\)/.test(body), false, `${file} keyframe uses scale(0)`)
      for (const decl of body.matchAll(/([a-z-]+)\s*:/gi)) {
        const prop = decl[1].toLowerCase()
        assert.ok(
          prop === 'transform' || prop === 'opacity',
          `${file} keyframe animates "${prop}" (only transform and opacity allowed)`,
        )
      }
    }
  }
})

test('screen-kit.css enforces TV-safe rules: 5% margins, >= 24 px text, no gap/inset/fixed/grid', () => {
  const css = stripCssComments(fs.readFileSync(path.join(LOOK_DIR, 'screen-kit.css'), 'utf8'))

  // 5% overscan-safe margins
  assert.match(css, /\.k-tv-stage[\s\S]*?padding:\s*5vh\s+5vw\s*;/, 'screen-kit.css .k-tv-stage must keep 5% margins')

  // Older TV CSS rules (design-5 section 9)
  assert.equal(/(?:^|[;{\s])(?:row-|column-)?gap\s*:/im.test(css), false, 'screen-kit.css must not use flex/grid gap')
  assert.equal(/(?:^|[;{\s])inset\s*:/im.test(css), false, 'screen-kit.css must not use inset shorthand')
  assert.equal(/position\s*:\s*fixed\b/i.test(css), false, 'screen-kit.css must not use position: fixed')
  assert.equal(/display\s*:\s*grid\b/i.test(css), false, 'screen-kit.css must not use display: grid')
  assert.equal(/\b(?:clamp|min|max)\s*\(/i.test(css), false, 'screen-kit.css must avoid clamp()/min()/max()')
  assert.equal(/\bdvh\b/i.test(css), false, 'screen-kit.css must avoid dvh')
  assert.equal(/aspect-ratio\s*:/i.test(css), false, 'screen-kit.css must avoid aspect-ratio')

  // Every font-size declaration must be >= 24 px
  const sizes = [...css.matchAll(/font-size\s*:\s*([^;]+);/gi)]
  assert.ok(sizes.length > 0, 'screen-kit.css should declare font sizes')
  for (const m of sizes) {
    const raw = m[1].trim()
    const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(raw)
    assert.ok(pxMatch, `TV font-size "${raw}" must be an explicit px value so 720p and 1080p stay >= 24 px`)
    assert.ok(Number(pxMatch[1]) >= 24, `TV font-size ${raw} is below 24 px minimum`)
  }
})

test('phone-kit.css supports 320-430 px phones, tablets, >= 88 px kid target, and hover gating', () => {
  const css = stripCssComments(fs.readFileSync(path.join(LOOK_DIR, 'phone-kit.css'), 'utf8'))
  assert.match(css, /@media\s*\(max-width:\s*360px\)/, 'phone-kit.css should handle narrow 320 px phones')
  assert.match(css, /@media\s*\(min-width:\s*640px\)/, 'phone-kit.css should handle tablet widths')
  assert.match(css, /@media\s*\(hover:\s*hover\)\s+and\s+\(pointer:\s*fine\)/, 'phone-kit.css must gate hover effects')

  const kidHeight = /\.k-btn-kid\s*\{[\s\S]*?min-height:\s*(\d+)px/.exec(css)
  assert.ok(kidHeight && Number(kidHeight[1]) >= 88, 'Kids hero button must be >= 88 px tall')
  const stdHeight = /\.k-btn\s*\{[\s\S]*?min-height:\s*(\d+)px/.exec(css)
  assert.ok(stdHeight && Number(stdHeight[1]) >= 48, 'Standard button must be >= 48 px tall')
})

test('reviewer-only gallery exists, uses ES5 on TV page, and is never served by the game server', () => {
  for (const file of ['phone.html', 'tv.html', 'sheets.html', 'gallery.css']) {
    assert.ok(fs.existsSync(path.join(GALLERY_DIR, file)), `Missing gallery file ${file}`)
  }

  // TV gallery script uses older ES5 syntax (no const/let/arrow functions/modules)
  const tvHtml = fs.readFileSync(path.join(GALLERY_DIR, 'tv.html'), 'utf8')
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(tvHtml)
  assert.ok(scriptMatch, 'tv.html should have an inline script')
  const tvScript = scriptMatch[1]
  assert.equal(/\b(?:const|let)\b/.test(tvScript), false, 'tv.html script must use ES5 var')
  assert.equal(/=>/.test(tvScript), false, 'tv.html script must not use arrow functions')

  // Neither guest nor TV asset loader serves anything from games/look/gallery/
  const content = loadContent()
  const guestAssets = loadGuestAssets({ publicDir: path.join(GAMES_DIR, 'public'), art: content.art })
  const tvAssets = loadTvScreenAssets({ screenDir: path.join(GAMES_DIR, 'screen'), art: content.art })

  for (const route of [...guestAssets.keys(), ...tvAssets.keys()]) {
    assert.equal(route.includes('gallery'), false, `Game server must never serve gallery route "${route}"`)
  }
})
