// Fixed-shape QR code encoder for Hafa TV phone games.
// Version 4 (33x33), error correction level M, byte mode (max 62 bytes),
// two RS blocks of 32 data + 18 correction bytes, best of 8 masks.
// Callers render 4 quiet modules around the returned 33x33 grid.

export const QR_VERSION = 4
export const QR_SIZE = 33
export const QR_QUIET_MODULES = 4
export const QR_MAX_BYTES = 62
export const QR_MAX_HOST_LENGTH = 43

const DATA_CODEWORDS = 64
const BLOCK_COUNT = 2
const BLOCK_DATA_BYTES = 32
const BLOCK_EC_BYTES = 18
const FORMAT_EC_M = 0b00
const FORMAT_MASK = 0x5412
const FORMAT_POLY = 0x537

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

// Reed-Solomon generator polynomial of degree BLOCK_EC_BYTES (18).
const RS_GEN = (() => {
  let poly = new Uint8Array([1])
  for (let i = 0; i < BLOCK_EC_BYTES; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
})()

function rsRemainder(data) {
  const rem = new Uint8Array(BLOCK_EC_BYTES)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[BLOCK_EC_BYTES - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < BLOCK_EC_BYTES; j++) {
        rem[j] ^= gfMul(RS_GEN[j + 1], factor)
      }
    }
  }
  return rem
}

function encodeCodewords(bytes) {
  const bits = []
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }

  // Byte mode indicator (0100) + 8-bit byte count (version 4).
  pushBits(0b0100, 4)
  pushBits(bytes.length, 8)
  for (const byte of bytes) pushBits(byte, 8)

  const maxBits = DATA_CODEWORDS * 8
  const terminator = Math.min(4, maxBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(DATA_CODEWORDS)
  const usedBytes = bits.length / 8
  for (let i = 0; i < usedBytes; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]
    data[i] = byte
  }
  for (let i = usedBytes, padIndex = 0; i < DATA_CODEWORDS; i++, padIndex++) {
    data[i] = padIndex % 2 === 0 ? 0xec : 0x11
  }

  const block0 = data.subarray(0, BLOCK_DATA_BYTES)
  const block1 = data.subarray(BLOCK_DATA_BYTES, BLOCK_DATA_BYTES * BLOCK_COUNT)
  const ec0 = rsRemainder(block0)
  const ec1 = rsRemainder(block1)

  const out = new Uint8Array(BLOCK_COUNT * (BLOCK_DATA_BYTES + BLOCK_EC_BYTES))
  let pos = 0
  for (let i = 0; i < BLOCK_DATA_BYTES; i++) {
    out[pos++] = block0[i]
    out[pos++] = block1[i]
  }
  for (let i = 0; i < BLOCK_EC_BYTES; i++) {
    out[pos++] = ec0[i]
    out[pos++] = ec1[i]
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

function buildFunctionTemplate() {
  const isFunc = new Uint8Array(QR_SIZE * QR_SIZE)
  const values = new Uint8Array(QR_SIZE * QR_SIZE)

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= QR_SIZE || c < 0 || c >= QR_SIZE) return
    const idx = r * QR_SIZE + c
    isFunc[idx] = 1
    values[idx] = dark ? 1 : 0
  }

  // Three 7x7 finder patterns with 1-module light separators.
  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= QR_SIZE || c < 0 || c >= QR_SIZE) continue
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
  placeFinder(0, QR_SIZE - 7)
  placeFinder(QR_SIZE - 7, 0)

  // Version 4 single alignment pattern centered at (26, 26).
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc))
      setFunc(26 + dr, 26 + dc, dist !== 1)
    }
  }

  // Timing patterns on row 6 and column 6.
  for (let i = 8; i < QR_SIZE - 8; i++) {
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
  for (let i = QR_SIZE - 8; i < QR_SIZE; i++) {
    setFunc(8, i, false)
    setFunc(i, 8, false)
  }

  // Always-dark module at (4 * version + 9, 8) = (25, 8).
  setFunc(4 * QR_VERSION + 9, 8, true)

  return { isFunc, values }
}

const TEMPLATE = buildFunctionTemplate()

function writeFormat(grid, mask) {
  const bits = formatBits(mask)
  const bit = index => (bits >>> index) & 1

  // Top-left copy.
  const tlCols = [0, 1, 2, 3, 4, 5, 7, 8]
  for (let i = 0; i < tlCols.length; i++) {
    grid[8 * QR_SIZE + tlCols[i]] = bit(14 - i)
  }
  const tlRows = [7, 5, 4, 3, 2, 1, 0]
  for (let i = 0; i < tlRows.length; i++) {
    grid[tlRows[i] * QR_SIZE + 8] = bit(6 - i)
  }

  // Bottom-left and top-right copy.
  for (let i = 0; i < 7; i++) {
    grid[(QR_SIZE - 1 - i) * QR_SIZE + 8] = bit(14 - i)
  }
  for (let i = 0; i < 8; i++) {
    grid[8 * QR_SIZE + (QR_SIZE - 8 + i)] = bit(7 - i)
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
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function penaltyScore(grid) {
  let penalty = 0

  // Rule 1: 5+ consecutive same-color modules in rows and columns.
  for (let r = 0; r < QR_SIZE; r++) {
    let runVal = grid[r * QR_SIZE]
    let runLen = 1
    for (let c = 1; c < QR_SIZE; c++) {
      const v = grid[r * QR_SIZE + c]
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
  for (let c = 0; c < QR_SIZE; c++) {
    let runVal = grid[c]
    let runLen = 1
    for (let r = 1; r < QR_SIZE; r++) {
      const v = grid[r * QR_SIZE + c]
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

  // Rule 2: 2x2 same-color blocks.
  for (let r = 0; r < QR_SIZE - 1; r++) {
    for (let c = 0; c < QR_SIZE - 1; c++) {
      const v = grid[r * QR_SIZE + c]
      if (
        v === grid[r * QR_SIZE + c + 1] &&
        v === grid[(r + 1) * QR_SIZE + c] &&
        v === grid[(r + 1) * QR_SIZE + c + 1]
      ) {
        penalty += 3
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 with 4 light modules on either side.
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
  for (let r = 0; r < QR_SIZE; r++) {
    const rowBase = r * QR_SIZE
    for (let c = 0; c <= QR_SIZE - 11; c++) {
      if (matchPattern(i => grid[rowBase + i], c)) penalty += 40
    }
  }
  for (let c = 0; c < QR_SIZE; c++) {
    for (let r = 0; r <= QR_SIZE - 11; r++) {
      if (matchPattern(i => grid[i * QR_SIZE + c], r)) penalty += 40
    }
  }

  // Rule 4: balance of dark modules.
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
  if (bytes.length > QR_MAX_BYTES) {
    throw new RangeError(`QR payload exceeds ${QR_MAX_BYTES} bytes (${bytes.length})`)
  }

  const codewords = encodeCodewords(bytes)
  const base = Uint8Array.from(TEMPLATE.values)

  // Place data bits (MSB first) + 7 zero remainder bits in upward/downward 2-column zig-zag.
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let col = QR_SIZE - 1; col >= 0; col -= 2) {
    if (col === 6) col = 5
    for (let step = 0; step < QR_SIZE; step++) {
      const row = upward ? QR_SIZE - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx
        const idx = row * QR_SIZE + c
        if (TEMPLATE.isFunc[idx]) continue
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
    for (let r = 0; r < QR_SIZE; r++) {
      for (let c = 0; c < QR_SIZE; c++) {
        const idx = r * QR_SIZE + c
        if (!TEMPLATE.isFunc[idx] && predicate(r, c)) {
          candidate[idx] ^= 1
        }
      }
    }
    writeFormat(candidate, mask)
    const score = penaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestGrid = candidate
    }
  }

  const rows = []
  for (let r = 0; r < QR_SIZE; r++) {
    let line = ''
    for (let c = 0; c < QR_SIZE; c++) {
      line += bestGrid[r * QR_SIZE + c] ? '1' : '0'
    }
    rows.push(line)
  }
  return rows
}

export function roomLink(host, port, code) {
  const link = `https://${host}:${port}/#${code}`
  if (Buffer.byteLength(link, 'utf8') > QR_MAX_BYTES) {
    throw new RangeError('games-name-too-long')
  }
  return link
}
