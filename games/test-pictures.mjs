// Made-up JPEGs for the tests: a wall of flat squares, in Node and without any package. Every browser can draw them.
//
//   makePicture({ width, height, shade })   `shade`, 0 to 255, tells one from another
//   makePicture({ beside: [part, ...] })    with more parts in front, such as part(0xfe, 'words')

export function part(marker, content) {
  const bytes = Buffer.from(content)
  return Buffer.concat([Buffer.from([0xff, marker, (bytes.length + 2) >> 8, (bytes.length + 2) & 255]), bytes])
}

// Brightness and colours in blocks of 8 x 8, each only as its average. Its code is 4 bits for how long the number is,
// the number, and one 0 for "nothing else in this block".
export function makePicture({ width = 240, height = 320, shade = 120, beside = [], kind = 0xc0 } = {}) {
  let bits = ''
  const before = [0, 0, 0]
  for (let block = 0; block < Math.ceil(width / 8) * Math.ceil(height / 8); block++) {
    const square = (block >> 2) % 7 * 8
    for (const [i, value] of [shade - 128 + square, square, -square].entries()) {
      const change = value - before[i]
      before[i] = value
      const size = change === 0 ? 0 : Math.floor(Math.log2(Math.abs(change))) + 1
      const number = change < 0 ? change + 2 ** size - 1 : change
      bits += size.toString(2).padStart(4, '0') + (size ? number.toString(2).padStart(size, '0') : '') + '0'
    }
  }
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
  const scan = (bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)).flatMap(byte => (byte === 255 ? [255, 0] : [byte]))
  const counts = (...at) => Array.from({ length: 16 }, (_, i) => at[i] ?? 0)
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), ...beside,
    part(0xdb, [0, ...Array(64).fill(8)]),
    part(kind, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
    part(0xc4, [0x00, ...counts(0, 0, 0, 12), 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    part(0xc4, [0x10, ...counts(1), 0]),
    part(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]), Buffer.from(scan), Buffer.from([0xff, 0xd9]),
  ])
}
