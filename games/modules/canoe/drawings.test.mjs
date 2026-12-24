// The drawings. The eight canoes are one drawing in eight paints, kept in here: CANOE_DRAW=1 writes the files again.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import test from 'node:test'
import { validateSvg } from '../../content.mjs'

const INK = '#1A2332'
const HULL = 'M128 10 C160 40 174 84 174 128 C174 172 160 216 128 246 C96 216 82 172 82 128 C82 84 96 40 128 10 Z'
const FLOAT = 'M201 54 C211 72 214 98 214 128 C214 158 211 184 201 202 C191 184 188 158 188 128 C188 98 191 72 201 54 Z'

const light = 'fill="#FFFFFF" opacity="0.6" stroke="none"'
const dark = 'fill="#1A2332" opacity="0.3" stroke="none"'
const line = (mark, width) => mark.replace(/fill="(#\w+)"(.*) stroke="none"/, `fill="none"$2 stroke="$1" stroke-width="${width}"`)

// The pattern on a deck, around 0, 0. The bow and the stern have the same.
const PATTERNS = {
  dots: mark => [[-14, 0], [14, 0], [0, -18], [0, 18]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="7.5" ${mark}/>`),
  waves: mark => [-10, 12].map(y => `<path d="M-26 ${y} C-17 ${y - 14} -9 ${y - 14} 0 ${y} C9 ${y + 14} 17 ${y + 14} 26 ${y}" ${line(mark, 8)}/>`),
  checks: mark => [[-22, -14], [0, -14], [-11, 0], [11, 0], [-22, 14], [0, 14]].map(([x, y]) => `<rect x="${x}" y="${y - 7}" width="11" height="14" ${mark}/>`),
  diamonds: mark => [`<polygon points="0,-24 17,0 0,24 -17,0" ${mark}/>`],
  stripes: mark => [[-24, 6, 2, -20], [-18, 24, 24, -18], [2, 26, 26, 4]].map(([a, b, c, d]) => `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" ${line(mark, 8)}/>`),
  zigzags: mark => [-10, 12].map(y => `<path d="M-26 ${y + 6} L-13 ${y - 7} L0 ${y + 6} L13 ${y - 7} L26 ${y + 6}" ${line(mark, 7)}/>`),
  rings: mark => [`<circle cx="0" cy="0" r="17" ${line(mark, 8)}/>`],
  bars: mark => [-17, 0, 17].map(y => `<line x1="-22" y1="${y}" x2="22" y2="${y}" ${line(mark, 8)}/>`),
}

// The same eight as in Color Splash, so somebody is red there and here. The closest two are 9 apart (CIEDE2000) for any
// kind of colour blindness and 24 without, and each has a pattern of its own.
const PAINTS = [
  ['#EE2F48', 'dots', light], ['#14A3F4', 'waves', light], ['#A2EE4A', 'checks', dark], ['#5B2DEE', 'diamonds', light],
  ['#E89C00', 'stripes', light], ['#00857C', 'zigzags', light], ['#FF6FBE', 'rings', dark], ['#7A3014', 'bars', light],
]

const canoe = ([colour, pattern, mark]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <g stroke="${INK}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
    <g fill="none" stroke="#FFFFFF" stroke-width="22">
      <path d="${HULL}"/>
      <path d="${FLOAT}"/>
    </g>
    <path d="M150 94 L201 94 M150 162 L201 162" fill="none" stroke-width="17"/>
    <path d="M150 94 L201 94 M150 162 L201 162" fill="none" stroke="#F2C58D" stroke-width="7"/>
    <path d="${FLOAT}" fill="${colour}"/>
    <path d="${HULL}" fill="${colour}"/>
    <g transform="translate(128 60)">${PATTERNS[pattern](mark).join('')}</g>
    <g transform="translate(128 198)">${PATTERNS[pattern](mark).join('')}</g>
    <path d="${HULL}" fill="none"/>
    <ellipse cx="128" cy="129" rx="35" ry="38" fill="#8F4E24" stroke-width="8"/>
    <path d="M97 122 L159 122" fill="none" stroke="#F2C58D" stroke-width="9"/>
  </g>
</svg>
`

const file = name => new URL(name, import.meta.url)

test('the eight canoes are the same canoe in eight paints', () => {
  PAINTS.forEach((paint, i) => {
    const name = `canoe-${i + 1}.svg`
    if (process.env.CANOE_DRAW) writeFileSync(file(name), canoe(paint))
    assert.equal(readFileSync(file(name), 'utf8'), canoe(paint), name)
  })
})

test('every drawing is plain, small and listed', () => {
  const { icon, tv, phone } = JSON.parse(readFileSync(file('game.json')))
  const drawings = [...new Set([icon, ...tv, ...phone])].filter(name => name.endsWith('.svg'))
  assert.ok(drawings.length >= 8)
  let bytes = 0
  for (const name of drawings) {
    const svg = readFileSync(file(name))
    const { ok, reason } = validateSvg(svg)
    assert.ok(ok, `${name}: ${reason}`)
    bytes += svg.length
  }
  assert.ok(bytes < 40 * 1024, `${bytes} bytes for a TV to load`)
})
