// QR code encoder for the Hafa TV probe tool (copied from games/qr.mjs on
// feature/p5.01-game-server and extended to Versions 4..9 EC-M so full HTTPS
// probe phone links up to 180 bytes encode cleanly in the terminal).
import { pathToFileURL } from 'node:url'

export const QR_VERSION = 4
export const QR_SIZE = 33
export const QR_QUIET_MODULES = 4
export const QR_MAX_BYTES = 180

const FORMAT_EC_M = 0b00
const FORMAT_MASK = 0x5412
const FORMAT_POLY = 0x537
const VERSION_POLY = 0x1f25

// ISO/IEC 18004 EC-M version table (Versions 4..9; all use 8-bit byte-mode length).
const VERSIONS = [
  { version: 4, size: 33, maxBytes: 62, dataCodewords: 64, ecBytes: 18, align: [6, 26], blocks: [[2, 32]] },
  { version: 5, size: 37, maxBytes: 84, dataCodewords: 86, ecBytes: 24, align: [6, 30], blocks: [[2, 43]] },
  { version: 6, size: 41, maxBytes: 106, dataCodewords: 108, ecBytes: 16, align: [6, 34], blocks: [[4, 27]] },
  { version: 7, size: 45, maxBytes: 122, dataCodewords: 124, ecBytes: 18, align: [6, 22, 38], blocks: [[4, 31]] },
  { version: 8, size: 49, maxBytes: 152, dataCodewords: 154, ecBytes: 22, align: [6, 24, 42], blocks: [[2, 38], [2, 39]] },
  { version: 9, size: 53, maxBytes: 180, dataCodewords: 182, ecBytes: 22, align: [6, 26, 46], blocks: [[3, 36], [2, 37]] }
]

// GF(256) tables with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1).
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

const rsGenCache = new Map()
function rsGenerator(degree) {
  if (rsGenCache.has(degree)) return rsGenCache.get(degree)
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  rsGenCache.set(degree, poly)
  return poly
}

function rsRemainder(data, ecBytes) {
  const gen = rsGenerator(ecBytes)
  const rem = new Uint8Array(ecBytes)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecBytes - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecBytes; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function encodeCodewords(bytes, spec) {
  const bits = []
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }

  // Byte mode indicator (0100) + 8-bit byte count (versions 1..9).
  pushBits(0b0100, 4)
  pushBits(bytes.length, 8)
  for (const byte of bytes) pushBits(byte, 8)

  const maxBits = spec.dataCodewords * 8
  const terminator = Math.min(4, maxBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.dataCodewords)
  const usedBytes = bits.length / 8
  for (let i = 0; i < usedBytes; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]
    data[i] = byte
  }
  for (let i = usedBytes, padIndex = 0; i < spec.dataCodewords; i++, padIndex++) {
    data[i] = padIndex % 2 === 0 ? 0xec : 0x11
  }

  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  let maxBlockLen = 0
  for (const [count, len] of spec.blocks) {
    if (len > maxBlockLen) maxBlockLen = len
    for (let i = 0; i < count; i++) {
      const block = data.subarray(offset, offset + len)
      offset += len
      dataBlocks.push(block)
      ecBlocks.push(rsRemainder(block, spec.ecBytes))
    }
  }

  const totalOut = spec.dataCodewords + dataBlocks.length * spec.ecBytes
  const out = new Uint8Array(totalOut)
  let pos = 0
  for (let i = 0; i < maxBlockLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[pos++] = block[i]
    }
  }
  for (let i = 0; i < spec.ecBytes; i++) {
    for (const ec of ecBlocks) {
      out[pos++] = ec[i]
    }
  }
  return out
}

function formatBits(mask) {
  const data = (FORMAT_EC_M << 3) | mask
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= FORMAT_POLY << (i - 10)
  }
  return ((data << 10) | rem) ^ FORMAT_MASK
}

function versionBits(version) {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= VERSION_POLY << (i - 12)
  }
  return (version << 12) | rem
}

const templateCache = new Map()
function buildFunctionTemplate(spec) {
  if (templateCache.has(spec.version)) return templateCache.get(spec.version)
  const size = spec.size
  const isFunc = new Uint8Array(size * size)
  const values = new Uint8Array(size * size)

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    const idx = r * size + c
    isFunc[idx] = 1
    values[idx] = dark ? 1 : 0
  }

  // Three 7x7 finder patterns with 1-module light separators.
  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark = inFinder && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        )
        setFunc(r, c, dark)
      }
    }
  }
  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  // Alignment patterns (skip corners overlapping the three finder patterns).
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(ar + dr, ac + dc, dist !== 1)
        }
      }
    }
  }

  // Timing patterns on row 6 and column 6.
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Reserve format info slots (written per mask).
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false)
    setFunc(i, 8, false)
  }

  // Version information blocks for Version 7+.
  if (spec.version >= 7) {
    const vBits = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(b, a, dark)
      setFunc(a, b, dark)
    }
  }

  // Always-dark module at (4 * version + 9, 8).
  setFunc(4 * spec.version + 9, 8, true)

  const tpl = { isFunc, values }
  templateCache.set(spec.version, tpl)
  return tpl
}

function writeFormat(grid, size, mask) {
  const bits = formatBits(mask)
  const bit = index => (bits >>> index) & 1

  const tlCols = [0, 1, 2, 3, 4, 5, 7, 8]
  for (let i = 0; i < tlCols.length; i++) {
    grid[8 * size + tlCols[i]] = bit(14 - i)
  }
  const tlRows = [7, 5, 4, 3, 2, 1, 0]
  for (let i = 0; i < tlRows.length; i++) {
    grid[tlRows[i] * size + 8] = bit(6 - i)
  }

  for (let i = 0; i < 7; i++) {
    grid[(size - 1 - i) * size + 8] = bit(14 - i)
  }
  for (let i = 0; i < 8; i++) {
    grid[8 * size + (size - 8 + i)] = bit(7 - i)
  }
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
]

function penaltyScore(grid, size) {
  let penalty = 0

  for (let r = 0; r < size; r++) {
    let runVal = grid[r * size]
    let runLen = 1
    for (let c = 1; c < size; c++) {
      const v = grid[r * size + c]
      if (v === runVal) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runVal = v
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runVal = grid[c]
    let runLen = 1
    for (let r = 1; r < size; r++) {
      const v = grid[r * size + c]
      if (v === runVal) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runVal = v
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r * size + c]
      if (
        v === grid[r * size + c + 1] &&
        v === grid[(r + 1) * size + c] &&
        v === grid[(r + 1) * size + c + 1]
      ) {
        penalty += 3
      }
    }
  }

  const matchPattern = (get, start) => {
    const a =
      get(start) === 1 && get(start + 1) === 0 && get(start + 2) === 1 &&
      get(start + 3) === 1 && get(start + 4) === 1 && get(start + 5) === 0 &&
      get(start + 6) === 1 && get(start + 7) === 0 && get(start + 8) === 0 &&
      get(start + 9) === 0 && get(start + 10) === 0
    const b =
      get(start) === 0 && get(start + 1) === 0 && get(start + 2) === 0 &&
      get(start + 3) === 0 && get(start + 4) === 1 && get(start + 5) === 0 &&
      get(start + 6) === 1 && get(start + 7) === 1 && get(start + 8) === 1 &&
      get(start + 9) === 0 && get(start + 10) === 1
    return a || b
  }
  for (let r = 0; r < size; r++) {
    const rowBase = r * size
    for (let c = 0; c <= size - 11; c++) {
      if (matchPattern(i => grid[rowBase + i], c)) penalty += 40
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      if (matchPattern(i => grid[i * size + c], r)) penalty += 40
    }
  }

  let dark = 0
  for (let i = 0; i < grid.length; i++) dark += grid[i]
  const total = grid.length
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total)
  penalty += k * 10

  return penalty
}

export function encodeQR(text) {
  if (typeof text !== 'string') {
    throw new TypeError('QR payload must be a string')
  }
  const bytes = Buffer.from(text, 'utf8')
  const spec = VERSIONS.find(v => bytes.length <= v.maxBytes)
  if (!spec) {
    throw new RangeError(`QR payload exceeds ${QR_MAX_BYTES} bytes (${bytes.length})`)
  }

  const size = spec.size
  const tpl = buildFunctionTemplate(spec)
  const codewords = encodeCodewords(bytes, spec)
  const base = Uint8Array.from(tpl.values)

  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let col = size - 1; col >= 0; col -= 2) {
    if (col === 6) col = 5
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx
        const idx = row * size + c
        if (tpl.isFunc[idx]) continue
        let bit = 0
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1
        }
        base[idx] = bit
        bitIndex++
      }
    }
    upward = !upward
  }

  let bestGrid = null
  let bestScore = Infinity
  for (let mask = 0; mask < MASKS.length; mask++) {
    const candidate = Uint8Array.from(base)
    const predicate = MASKS[mask]
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c
        if (!tpl.isFunc[idx] && predicate(r, c)) {
          candidate[idx] ^= 1
        }
      }
    }
    writeFormat(candidate, size, mask)
    const score = penaltyScore(candidate, size)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }

  const rows = []
  for (let r = 0; r < size; r++) {
    let line = ''
    for (let c = 0; c < size; c++) {
      line += bestGrid[r * size + c] ? '1' : '0'
    }
    rows.push(line)
  }
  return rows
}

// Render a QR grid as compact Unicode half-block lines with a 4-module light quiet zone
// and explicit dark-on-light ANSI styling so it scans reliably on both dark and light terminals.
export function renderTerminalQR(text, { quiet = QR_QUIET_MODULES, ansi = true } = {}) {
  const rows = encodeQR(text)
  const size = rows.length
  const total = size + quiet * 2
  const darkAt = (r, c) => {
    const rr = r - quiet
    const cc = c - quiet
    if (rr < 0 || rr >= size || cc < 0 || cc >= size) return false
    return rows[rr][cc] === '1'
  }
  const lines = []
  const prefix = ansi ? '\x1b[30;47m' : ''
  const suffix = ansi ? '\x1b[0m' : ''
  for (let r = 0; r < total; r += 2) {
    let line = ''
    for (let c = 0; c < total; c++) {
      const top = darkAt(r, c)
      const bot = r + 1 < total ? darkAt(r + 1, c) : false
      line += top && bot ? '█' : top ? '▀' : bot ? '▄' : ' '
    }
    lines.push('  ' + prefix + line + suffix)
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const payload = process.argv[2] ?? ''
  if (!payload) process.exit(1)
  process.stdout.write(renderTerminalQR(payload) + '\n')
}
