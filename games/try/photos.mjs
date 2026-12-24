// Made-up photos for the games that need some: a folder like the one the control page's server writes, with the
// list and five JPEG files for each photo, some wide, some tall, square and very wide. The game server reads it
// as it reads the family's. Nothing of a family is ever read.
//
//   const samples = await samplePhotos([MODULES_DIR])      { list, drawings }: what the games bring for their tests
//   const album = await openAlbum(page, samples, folder)   draws the pictures in a page of a browser
//   album.hide(id)                                         as when somebody takes a photo out of the games
//   album.which(bytes)                                     { id, step } of a picture somebody was sent, or null
//   album.close()                                          the list isn't kept fresh any more
//
// Every photo in the list is in it once, whichever game it comes from.

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  GAME_LIST_FILENAME, GAME_LIST_LIFE_MS, GAME_PHOTO_SIDES, gamePhotoFile, serializeGameList,
} from '../../games-photos.mjs'

const SHAPES = [[4, 3], [3, 4], [1, 1], [21, 9]]
export const shapeOf = n => SHAPES[n % SHAPES.length]
const sha256 = text => createHash('sha256').update(text).digest('hex')

// The pictures a game lists for its own tests, in sample-photos.test.mjs or data/sample.json.
async function samplesOf(folder) {
  const [module, data] = [join(folder, 'sample-photos.test.mjs'), join(folder, 'data/sample.json')]
  if (existsSync(module)) return (await import(pathToFileURL(module).href)).SAMPLE_PHOTOS
  return existsSync(data) ? JSON.parse(readFileSync(data, 'utf8')) : []
}

export async function samplePhotos(dirs) {
  const list = []
  const drawings = new Map() // photo id -> the game's own drawing of it
  for (const dir of dirs.filter(existsSync)) {
    for (const { name: game } of readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
      const [folder, file] = [join(dir, game), join(dir, game, 'game.json')]
      if (!existsSync(file) || !JSON.parse(readFileSync(file, 'utf8')).needs?.includes('photos')) continue
      for (const { id: short, kind, name, year } of await samplesOf(folder)) {
        const id = sha256(`${game} ${short}`).slice(0, 32)
        const drawing = ['cards', 'scenes'].map(of => join(folder, of, `${short}.svg`)).find(existsSync)
        list.push(Object.freeze({ id, kind, name, year }))
        if (drawing) drawings.set(id, readFileSync(drawing, 'utf8'))
      }
    }
  }
  return { list: Object.freeze(list), drawings }
}

// Runs in the page: a sky, a sea or a hill with some grain, and the game's own drawing in front.
async function takePhoto([{ n, shape: [w, h], drawing }, sizes]) {
  const paint = (width, height, draw) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const pen = canvas.getContext('2d')
    pen.imageSmoothingQuality = 'high'
    draw(pen)
    return canvas
  }
  const long = sizes.at(-1)
  const [width, height] = w > h ? [long, Math.round(long * h / w)] : [Math.round(long * w / h), long]
  const image = new Image()
  if (drawing) {
    image.src = `data:image/svg+xml,${encodeURIComponent(drawing)}`
    await image.decode()
  }
  const whole = paint(width, height, pen => {
    const sky = pen.createLinearGradient(0, 0, 0, height)
    sky.addColorStop(0, `hsl(${n * 47 % 360} 55% 62%)`)
    sky.addColorStop(1, `hsl(${(n * 47 + 40) % 360} 60% 82%)`)
    pen.fillStyle = sky
    pen.fillRect(0, 0, width, height)
    pen.fillStyle = `hsl(${(n * 83 + 90) % 360} 38% 40%)`
    pen.beginPath()
    pen.ellipse(width * (n % 3) / 2, height * 1.05, width * 0.8, height * 0.4, 0, 0, 7)
    pen.fill()
    for (let i = 0; i < 6_000; i++) {
      pen.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},0.06)`
      pen.fillRect((i * 7919) % width, (i * 104729) % height, 5, 5)
    }
    const side = Math.min(width, height) * 0.8
    if (drawing) pen.drawImage(image, (width - side) / 2, (height - side) / 2, side, side)
  })
  return sizes.map(size => {
    const scale = size / long
    const small = paint(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), pen => {
      pen.drawImage(whole, 0, 0, pen.canvas.width, pen.canvas.height)
    })
    return { width: small.width, height: small.height, base64: small.toDataURL('image/jpeg', 0.85).split(',')[1] }
  })
}

export async function openAlbum(page, { list, drawings }, dir) {
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  const folder = realpathSync(dir) // The reader follows no links, and a Mac's temporary folder is behind one.
  const put = (name, bytes) => {
    const file = join(folder, name)
    writeFileSync(`${file}.new`, bytes, { mode: 0o640 })
    chmodSync(`${file}.new`, 0o640)
    renameSync(`${file}.new`, file)
  }
  const pictures = new Map() // hash -> { id, step }
  let entries = []
  for (const [n, photo] of list.entries()) { // One at a time: the game server is in this process.
    const files = await page.evaluate(takePhoto, [{ n, shape: shapeOf(n), drawing: drawings.get(photo.id) }, GAME_PHOTO_SIDES])
    entries.push({ ...photo, sizes: files.map(({ width, height, base64 }, step) => {
      const bytes = Buffer.from(base64, 'base64')
      put(gamePhotoFile(photo.id, step), bytes)
      pictures.set(sha256(bytes), { id: photo.id, step })
      return { width, height, bytes: bytes.length, sha256: sha256(bytes) }
    }) })
  }
  const write = () => put(GAME_LIST_FILENAME, serializeGameList({ until: Date.now() + GAME_LIST_LIFE_MS - 1_000, photos: entries }))
  write()
  const fresh = setInterval(write, 60_000)
  return {
    folder,
    hide(id) {
      entries = entries.filter(photo => photo.id !== id)
      write()
    },
    which: bytes => pictures.get(sha256(bytes)) ?? null,
    close: () => clearInterval(fresh),
  }
}
