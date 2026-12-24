// Minimal ISO/IEC 18004 QR encoder: byte mode, error correction M, versions 1-10.

const QR_SVG_NS = 'http://www.w3.org/2000/svg'

// [version, dataCodewords, ecPerBlock, [[blockCount, dataPerBlock], ...], alignmentCenters]
const QR_VERSIONS = [
  [1, 16, 10, [[1, 16]], []],
  [2, 28, 16, [[1, 28]], [6, 18]],
  [3, 44, 26, [[1, 44]], [6, 22]],
  [4, 64, 18, [[2, 32]], [6, 26]],
  [5, 86, 24, [[2, 43]], [6, 30]],
  [6, 108, 16, [[4, 27]], [6, 34]],
  [7, 124, 18, [[4, 31]], [6, 22, 38]],
  [8, 154, 22, [[2, 38], [2, 39]], [6, 24, 42]],
  [9, 182, 22, [[3, 36], [2, 37]], [6, 26, 46]],
  [10, 216, 26, [[4, 43], [1, 44]], [6, 28, 50]]
]

const QR_GF_EXP = new Uint8Array(512)
const QR_GF_LOG = new Uint8Array(256)
{
  let value = 1
  for (let i = 0; i < 255; i++) {
    QR_GF_EXP[i] = value
    QR_GF_LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255]
}

const QR_MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
]

export const QR_MAX_BYTES = 213

function qrGfMul(a, b) {
  return a === 0 || b === 0 ? 0 : QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]]
}

function qrRsGenerator(degree) {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = QR_GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= qrGfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function qrRsRemainder(data, gen) {
  const degree = gen.length - 1
  const rem = new Uint8Array(degree)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    for (let j = 0; j < degree - 1; j++) rem[j] = rem[j + 1] ^ qrGfMul(gen[j + 1], factor)
    rem[degree - 1] = qrGfMul(gen[degree], factor)
  }
  return rem
}

function qrBch(data, shift, generator) {
  let rem = data << shift
  const top = 31 - Math.clz32(generator)
  while (rem !== 0 && 31 - Math.clz32(rem) >= top) {
    rem ^= generator << (31 - Math.clz32(rem) - top)
  }
  return (data << shift) | rem
}

function qrCapacityBytes(version, dataCodewords) {
  const countBits = version >= 10 ? 16 : 8
  return Math.floor((dataCodewords * 8 - 4 - countBits) / 8)
}

function qrDataCodewords(bytes, version, totalDataCodewords) {
  const bits = []
  const push = (value, width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  push(0b0100, 4) // Byte mode
  push(bytes.length, version >= 10 ? 16 : 8)
  for (let i = 0; i < bytes.length; i++) push(bytes[i], 8)
  const maxBits = totalDataCodewords * 8
  const term = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const out = new Uint8Array(totalDataCodewords)
  let index = 0
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b]
    out[index++] = byte
  }
  let pad = 0xec
  while (index < totalDataCodewords) {
    out[index++] = pad
    pad = pad === 0xec ? 0x11 : 0xec
  }
  return out
}

function qrInterleave(data, ecPerBlock, groups) {
  const gen = qrRsGenerator(ecPerBlock)
  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  let maxDataLen = 0
  for (const [count, size] of groups) {
    if (size > maxDataLen) maxDataLen = size
    for (let i = 0; i < count; i++) {
      const block = data.subarray(offset, offset + size)
      offset += size
      dataBlocks.push(block)
      ecBlocks.push(qrRsRemainder(block, gen))
    }
  }
  const codewords = []
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) codewords.push(block[col])
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const block of ecBlocks) codewords.push(block[col])
  }
  return Uint8Array.from(codewords)
}

function qrDrawFunctionPatterns(size, version, alignment) {
  const modules = Array.from({ length: size }, () => new Uint8Array(size))
  const fn = Array.from({ length: size }, () => new Uint8Array(size))
  const setFn = (r, c, dark) => {
    modules[r][c] = dark ? 1 : 0
    fn[r][c] = 1
  }

  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = fr + dr
        const c = fc + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3))
        setFn(r, c, dist !== 2 && dist !== 4)
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  for (const ar of alignment) {
    for (const ac of alignment) {
      if ((ar < 9 && ac < 9) || (ar < 9 && ac >= size - 8) || (ar >= size - 8 && ac < 9)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFn(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
        }
      }
    }
  }

  // Reserve format info slots and set the fixed dark module.
  for (let i = 0; i <= 8; i++) {
    fn[8][i] = 1
    fn[i][8] = 1
  }
  for (let i = 0; i < 8; i++) {
    fn[8][size - 8 + i] = 1
    fn[size - 8 + i][8] = 1
  }
  modules[size - 8][8] = 1

  if (version >= 7) {
    const bits = qrBch(version, 12, 0x1f25)
    for (let i = 0; i < 18; i++) {
      const dark = (bits >>> i) & 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFn(b, a, dark)
      setFn(a, b, dark)
    }
  }

  return { modules, fn }
}

function qrPlaceData(modules, fn, codewords) {
  const size = modules.length
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (fn[r][c]) continue
        let bit = 0
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1
          bitIndex++
        }
        modules[r][c] = bit
      }
    }
    upward = !upward
  }
}

function qrWriteFormat(modules, mask) {
  const size = modules.length
  const bits = qrBch((0b00 << 3) | mask, 10, 0x537) ^ 0x5412 // EC level M = 00
  const bit = k => (bits >>> k) & 1

  for (let c = 0; c <= 5; c++) modules[8][c] = bit(14 - c)
  modules[8][7] = bit(8)
  modules[8][8] = bit(7)
  modules[7][8] = bit(6)
  for (let r = 5; r >= 0; r--) modules[r][8] = bit(r)

  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = bit(14 - i)
  modules[size - 8][8] = 1
  for (let i = 0; i < 8; i++) modules[8][size - 8 + i] = bit(7 - i)
}

function qrApplyMask(base, fn, maskIndex) {
  const size = base.length
  const maskFn = QR_MASKS[maskIndex]
  const masked = Array.from({ length: size }, (_, r) => {
    const row = new Uint8Array(size)
    for (let c = 0; c < size; c++) {
      row[c] = !fn[r][c] && maskFn(r, c) ? base[r][c] ^ 1 : base[r][c]
    }
    return row
  })
  qrWriteFormat(masked, maskIndex)
  return masked
}

export function qrPenalty(modules) {
  const size = modules.length
  let penalty = 0

  // Rule 1: adjacent modules in row/column of the same color (runs of 5+)
  // Rule 3: 1:1:3:1:1 finder-like patterns with 4 light modules on either side
  const isPattern = (get, i) => {
    const a = get(i), b = get(i + 1), c = get(i + 2), d = get(i + 3), e = get(i + 4), f = get(i + 5),
      g = get(i + 6), h = get(i + 7), k = get(i + 8), l = get(i + 9), m = get(i + 10)
    return (a === 1 && b === 0 && c === 1 && d === 1 && e === 1 && f === 0 && g === 1 && h === 0 && k === 0 && l === 0 && m === 0) ||
      (a === 0 && b === 0 && c === 0 && d === 0 && e === 1 && f === 0 && g === 1 && h === 1 && k === 1 && l === 0 && m === 1)
  }

  for (let r = 0; r < size; r++) {
    const row = modules[r]
    let run = 1
    for (let c = 1; c < size; c++) {
      if (row[c] === row[c - 1]) run++
      else {
        if (run >= 5) penalty += run - 2
        run = 1
      }
    }
    if (run >= 5) penalty += run - 2
    for (let c = 0; c <= size - 11; c++) {
      if (isPattern(i => row[i], c)) penalty += 40
    }
  }

  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === modules[r - 1][c]) run++
      else {
        if (run >= 5) penalty += run - 2
        run = 1
      }
    }
    if (run >= 5) penalty += run - 2
    for (let r = 0; r <= size - 11; r++) {
      if (isPattern(i => modules[i][c], r)) penalty += 40
    }
  }

  // Rule 2: 2x2 blocks of the same color
  for (let r = 0; r < size - 1; r++) {
    const row = modules[r]
    const next = modules[r + 1]
    for (let c = 0; c < size - 1; c++) {
      const v = row[c]
      if (v === row[c + 1] && v === next[c] && v === next[c + 1]) penalty += 3
    }
  }

  // Rule 4: balance of dark and light modules
  let dark = 0
  for (let r = 0; r < size; r++) {
    const row = modules[r]
    for (let c = 0; c < size; c++) dark += row[c]
  }
  const percent = (dark * 100) / (size * size)
  const lower = Math.floor(percent / 5) * 5
  const upper = Math.ceil(percent / 5) * 5
  penalty += Math.min(Math.abs(lower - 50), Math.abs(upper - 50)) * 2

  return penalty
}

export function encodeQR(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : typeof input === 'string'
      ? new TextEncoder().encode(input)
      : null
  if (!bytes) throw new TypeError('QR input must be a string or Uint8Array')

  const spec = QR_VERSIONS.find(([version, dataCodewords]) => bytes.length <= qrCapacityBytes(version, dataCodewords))
  if (!spec) throw new RangeError('QR input exceeds version 10 capacity (' + QR_MAX_BYTES + ' bytes)')

  const [version, dataCodewords, ecPerBlock, groups, alignment] = spec
  const size = 17 + version * 4
  const data = qrDataCodewords(bytes, version, dataCodewords)
  const codewords = qrInterleave(data, ecPerBlock, groups)
  const { modules: base, fn } = qrDrawFunctionPatterns(size, version, alignment)
  qrPlaceData(base, fn, codewords)

  let bestMask = 0
  let bestPenalty = Infinity
  let bestModules = null
  for (let mask = 0; mask < 8; mask++) {
    const candidate = qrApplyMask(base, fn, mask)
    const score = qrPenalty(candidate)
    if (score < bestPenalty) {
      bestPenalty = score
      bestMask = mask
      bestModules = candidate
    }
  }

  return { version, size, mask: bestMask, modules: bestModules }
}

export function qrPath(modules, quietZone = 4) {
  const size = modules.length
  const parts = []
  for (let r = 0; r < size; r++) {
    const row = modules[r]
    let c = 0
    while (c < size) {
      if (!row[c]) { c++; continue }
      const start = c
      while (c < size && row[c]) c++
      const width = c - start
      parts.push('M' + (start + quietZone) + ' ' + (r + quietZone) + 'h' + width + 'v1h-' + width + 'z')
    }
  }
  return { viewBoxSize: size + quietZone * 2, d: parts.join('') }
}

export function qrSvg(input, { label = 'QR code for the invite link', quietZone = 4, doc = document } = {}) {
  const { modules } = encodeQR(input)
  const { viewBoxSize, d } = qrPath(modules, quietZone)
  const svg = doc.createElementNS(QR_SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 ' + viewBoxSize + ' ' + viewBoxSize)
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', label)
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('class', 'invite-qr-svg')

  const bg = doc.createElementNS(QR_SVG_NS, 'rect')
  bg.setAttribute('width', String(viewBoxSize))
  bg.setAttribute('height', String(viewBoxSize))
  bg.setAttribute('fill', '#ffffff')

  const path = doc.createElementNS(QR_SVG_NS, 'path')
  path.setAttribute('fill', '#000000')
  path.setAttribute('d', d)

  svg.append(bg, path)
  return svg
}
