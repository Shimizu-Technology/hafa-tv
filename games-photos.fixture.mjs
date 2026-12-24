// Drawn test pictures for the games' photos. Every one is made up: grey squares in a pattern that
// depends on `seed`. They are real JPEGs, so a browser shows them.
import { createHash } from 'node:crypto'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  GAME_LIST_FILENAME, GAME_LIST_LIFE_MS, gamePhotoFile, gamePhotoSides, serializeGameList
} from './games-photos.mjs'

const segment = (marker, bytes) => Buffer.concat([
  Buffer.from([0xff, marker, (bytes.length + 2) >> 8, (bytes.length + 2) & 0xff]), Buffer.from(bytes)
])

export function drawing(width, height, seed = 1) {
  const zeros = Array(12).fill(0)
  const bits = []
  const put = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1) }
  let last = 0
  for (let y = 0; y < height; y += 8) {
    for (let x = 0; x < width; x += 8) {
      // One level for each square of about a sixteenth of the picture.
      const column = Math.floor(16 * x / width), row = Math.floor(16 * y / height)
      const level = ((column * 7 + row * 13 + seed * 31) * (column ^ row ^ seed)) % 64 - 32
      const change = level - last
      last = level
      const size = Math.abs(change).toString(2).length * Number(change !== 0)
      put(size, 4)
      put(change < 0 ? change + (1 << size) - 1 : change, size)
      put(0, 1)
    }
  }
  while (bits.length % 8) bits.push(1)
  const scan = []
  for (let i = 0; i < bits.length; i += 8) {
    const byte = Number.parseInt(bits.slice(i, i + 8).join(''), 2)
    scan.push(byte)
    if (byte === 0xff) scan.push(0)
  }
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, [...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    segment(0xdb, [0, ...Array(64).fill(32)]),
    segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    segment(0xc4, [0x00, 0, 0, 0, 12, ...zeros, ...zeros.map((_, i) => i)]),
    segment(0xc4, [0x10, 1, ...Array(15).fill(0), 0]),
    segment(0xda, [1, 1, 0, 0, 63, 0]),
    Buffer.from(scan), Buffer.from([0xff, 0xd9])
  ])
}

// What the converter gives back for one photo: five drawings, smallest first.
export const drawnSizes = (width, height) => gamePhotoSides(Math.max(width, height))
  .map(side => [width, height].map(length => Math.max(1, Math.round(length * side / Math.max(width, height)))))
export const drawnPictures = (seed = 1, width = 1600, height = 1200) => drawnSizes(width, height)
  .map(size => drawing(...size, seed))

export const withComment = (jpeg, text) =>
  Buffer.concat([jpeg.subarray(0, 2), segment(0xfe, Buffer.from(text)), jpeg.subarray(2)])

// Fills a folder the way the control server does. `photos` has { id, kind, name, year }.
export function writeGamePhotos(dir, photos, { until = Date.now() + GAME_LIST_LIFE_MS } = {}) {
  const write = (name, bytes) => {
    writeFileSync(join(dir, name), bytes)
    chmodSync(join(dir, name), 0o640)
  }
  const entries = photos.map((photo, index) => ({
    ...photo,
    sizes: drawnPictures(index + 1).map((bytes, step) => {
      write(gamePhotoFile(photo.id, step), bytes)
      const [width, height] = drawnSizes(1600, 1200)[step]
      return {
        width, height, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    })
  }))
  write(GAME_LIST_FILENAME, serializeGameList({ until, photos: entries }))
  return entries
}
