import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QR_MAX_BYTES, encodeQR, qrPath, qrPenalty, qrSvg } from './public/qr.js'

// Fixed synthetic invite link (79 bytes -> version 5, 37x37, EC M, mask 4).
// Independently verified with `uv run --with opencv-python-headless` (cv2.QRCodeDetector).
const FIXED_INVITE_LINK = 'https://hafa.example.test:8754/join#ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345'
const GOLDEN_MATRIX = [
  '#######.###.####.#..#..#.#..#.#######',
  '#.....#...##.#.##.###.#..##...#.....#',
  '#.###.#..##..###.###.####.#...#.###.#',
  '#.###.#.###.#..#..#...#######.#.###.#',
  '#.###.#.######..#.#...##.####.#.###.#',
  '#.....#.###..###.###.##.......#.....#',
  '#######.#.#.#.#.#.#.#.#.#.#.#.#######',
  '........##...#...######...###........',
  '#...#.###.##.###.##..##.##.#######..#',
  '.#.#.#....#.#.#.##..##.#....###.#.##.',
  '.#######..##..#.#.#.#.##..##.####.#..',
  '..#.#.....#.#....#...####.##.#.##.##.',
  '..###.#.#.#....#.#####......####...##',
  '####...#.#...#..#.#...##...##...##..#',
  '#.#.#.#..#.##..#.##....##..#.#.####..',
  '..#..#..#...##.#.#.#.#.##..#.#.##.##.',
  '###...#.#....#..###..##.##..#######..',
  '.#####....##..#.....##.#.#..###.#.##.',
  '#..#..####..#..#.....####..###..##...',
  '...##..###.##..####..##....#...##.##.',
  '.##...##.....#.....###..#....###.....',
  '####.#.#...#.#..#.#..###..###..##...#',
  '.##..###.####..####.####...###.####..',
  '.#...#.##...#.##.########.#....##.#.#',
  '..#.#.###.###.....#..##.##.##########',
  '##..#.......#...#.#.#..#....###.#.#..',
  '..###.#..#.####.##..#..#..##...#.....',
  '..#.......##.....###.#......#####.#.#',
  '#####.#.##..#..#....##......#####..#.',
  '........###..##.###.####..#.#...#...#',
  '#######.#..##..#..#..###.#..#.#.#....',
  '#.....#...#.##..#...##..#..##...#####',
  '#.###.#.##...##.#..######...#########',
  '#.###.#...#..#....#....#.###.###.##.#',
  '#.###.#...###.##.....#.##.#####..##..',
  '#.....#..##....###.#.#.#..#.##..#.##.',
  '#######.##..###......#..#.##...#...##'
]

test('QR golden matrix matches independently decoded fixed synthetic invite link', () => {
  const result = encodeQR(FIXED_INVITE_LINK)
  assert.equal(result.version, 5)
  assert.equal(result.size, 37)
  assert.equal(result.mask, 4)
  const rows = result.modules.map(row => Array.from(row, bit => bit ? '#' : '.').join(''))
  assert.deepEqual(rows, GOLDEN_MATRIX)
})

test('QR capacity edges for versions 1, 5, 6, 10 and one byte too many', () => {
  assert.equal(QR_MAX_BYTES, 213)

  // Version 1 max (14 bytes) and overflow into Version 2 (15 bytes)
  assert.equal(encodeQR('a'.repeat(14)).version, 1)
  assert.equal(encodeQR('a'.repeat(14)).size, 21)
  assert.equal(encodeQR('a'.repeat(15)).version, 2)
  assert.equal(encodeQR('a'.repeat(15)).size, 25)

  // Version 5 max (84 bytes) and overflow into Version 6 (85 bytes)
  assert.equal(encodeQR('b'.repeat(84)).version, 5)
  assert.equal(encodeQR('b'.repeat(84)).size, 37)
  assert.equal(encodeQR('b'.repeat(85)).version, 6)
  assert.equal(encodeQR('b'.repeat(85)).size, 41)

  // Version 6 max (106 bytes) and overflow into Version 7 (107 bytes, adds version info)
  assert.equal(encodeQR('c'.repeat(106)).version, 6)
  assert.equal(encodeQR('c'.repeat(106)).size, 41)
  assert.equal(encodeQR('c'.repeat(107)).version, 7)
  assert.equal(encodeQR('c'.repeat(107)).size, 45)

  // Version 10 max (213 bytes, 16-bit byte count) and one byte too many (214 bytes)
  assert.equal(encodeQR('d'.repeat(213)).version, 10)
  assert.equal(encodeQR('d'.repeat(213)).size, 57)
  assert.throws(() => encodeQR('d'.repeat(214)), RangeError)

  // Multi-byte UTF-8 capacity is counted in bytes, not code units
  const utf8Max = 'é'.repeat(106) + 'x' // 106*2 + 1 = 213 UTF-8 bytes
  assert.equal(encodeQR(utf8Max).version, 10)
  assert.throws(() => encodeQR('é'.repeat(107)), RangeError) // 214 UTF-8 bytes
})

test('qrSvg draws one inline SVG path with 4-module quiet zone, black on white, and accessible label', () => {
  const created = []
  class FakeSvgElement {
    constructor(ns, tag) {
      this.ns = ns
      this.tag = tag
      this.attrs = new Map()
      this.children = []
    }
    setAttribute(k, v) { this.attrs.set(k, v) }
    append(...nodes) { this.children.push(...nodes) }
  }
  const fakeDoc = {
    createElementNS(ns, tag) {
      const el = new FakeSvgElement(ns, tag)
      created.push(el)
      return el
    }
  }

  const svg = qrSvg(FIXED_INVITE_LINK, { doc: fakeDoc })
  assert.equal(svg.ns, 'http://www.w3.org/2000/svg')
  assert.equal(svg.tag, 'svg')
  assert.equal(svg.attrs.get('viewBox'), '0 0 45 45') // 37 + 4*2 quiet zone
  assert.equal(svg.attrs.get('role'), 'img')
  assert.equal(svg.attrs.get('aria-label'), 'QR code for the invite link')
  assert.equal(svg.attrs.get('style'), undefined)
  assert.equal(svg.children.length, 2)

  const [bg, path] = svg.children
  assert.equal(bg.tag, 'rect')
  assert.equal(bg.attrs.get('width'), '45')
  assert.equal(bg.attrs.get('height'), '45')
  assert.equal(bg.attrs.get('fill'), '#ffffff')

  assert.equal(path.tag, 'path')
  assert.equal(path.attrs.get('fill'), '#000000')
  const d = path.attrs.get('d')
  assert.ok(d.length > 0)
  assert.ok(!d.includes('data:'))
  // First finder run starts at (4, 4) with width 7 (4-module quiet zone offset)
  assert.ok(d.startsWith('M4 4h7v1h-7z'))

  // Reconstruct the matrix from the SVG path to verify exact equivalence
  const grid = Array.from({ length: 45 }, () => new Uint8Array(45))
  for (const match of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    const x = Number(match[1])
    const y = Number(match[2])
    const w = Number(match[3])
    for (let dx = 0; dx < w; dx++) grid[y][x + dx] = 1
  }
  // Verify 4-module quiet zone is completely white
  for (let r = 0; r < 45; r++) {
    for (let c = 0; c < 45; c++) {
      if (r < 4 || r >= 41 || c < 4 || c >= 41) {
        assert.equal(grid[r][c], 0, `quiet zone module (${r},${c}) must be white`)
      } else {
        const expected = GOLDEN_MATRIX[r - 4][c - 4] === '#' ? 1 : 0
        assert.equal(grid[r][c], expected, `module (${r - 4},${c - 4}) mismatch`)
      }
    }
  }
  assert.equal(qrPath(encodeQR(FIXED_INVITE_LINK).modules).d, d)
})

test('qrPenalty scores runs, 2x2 blocks, finder-like patterns, and dark balance per ISO 18004', () => {
  // All-white 5x5: 5 horizontal runs of 5 (5*3=15), 5 vertical runs of 5 (5*3=15),
  // 16 2x2 blocks (16*3=48), 0 finder patterns (too small), 0% dark (|0-50|*2=100) => 178
  const blank = Array.from({ length: 5 }, () => new Uint8Array(5))
  assert.equal(qrPenalty(blank), 15 + 15 + 48 + 100)

  // Finder-like 1:1:3:1:1 + 4 light modules triggers +40
  const row = Uint8Array.from([1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0])
  const rest = new Uint8Array(11)
  const withFinder = [row, ...Array.from({ length: 10 }, () => rest)]
  const withoutFinder = [Uint8Array.from([1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]), ...Array.from({ length: 10 }, () => rest)]
  assert.ok(qrPenalty(withFinder) > qrPenalty(withoutFinder))
})
