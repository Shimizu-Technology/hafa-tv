// Made-up photos for the games that need some. The room starts such a game only when an owner has chosen photos,
// so here the game gets a list of its own instead, and the TV gets JPEG files for it, as it will from the game
// server: each photo at 12, 24, 48, 96 and 1280 pixels, some wide, some tall, square and very wide. Nothing of a
// family is ever read.
//
//   const { dirs, photos, close } = await withPhotos([MODULES_DIR, SAMPLES_DIR])    the same folders, with photos
//   const camera = await openCamera(page, photos)            makes the files, in a page of a browser
//   camera.file(id, step)                                    the bytes of one of them
//
// Each game that needs photos is copied to a temporary folder in front of the others: the first one of a name counts.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PHOTO_PATH = '/made-up-photos/'
export const SIZES = [12, 24, 48, 96, 1280] // The longest side at every step.
const SHAPES = [[4, 3], [3, 4], [1, 1], [21, 9]]

export const shapeOf = n => SHAPES[n % SHAPES.length]

// The pictures a game lists for its own tests, in sample-photos.test.mjs or data/sample.json.
async function samplesOf(folder) {
  const [module, data] = [join(folder, 'sample-photos.test.mjs'), join(folder, 'data/sample.json')]
  if (existsSync(module)) return (await import(pathToFileURL(module).href)).SAMPLE_PHOTOS
  return existsSync(data) ? JSON.parse(readFileSync(data, 'utf8')) : null
}

// What the game server will do one day: the list and the year for the rules, and ctx.photo for the TV.
const rulesWith = (real, photos) => `import * as real from ${real}
export * from ${real}
const photos = ${JSON.stringify(photos)}
const more = given => ({ ...given, photos, year: new Date().getFullYear() })
export const start = given => real.start(more(given))
export const advance = (state, given) => real.advance(state, more(given))
`
const SCREEN = `;(function () {
  var add = HafaGames.add
  HafaGames.add = function (id, panel) {
    var mount = panel.mount
    HafaGames.add = add
    panel.mount = function (to, ctx) {
      ctx.photo = function (photo, step) { return '${PHOTO_PATH}' + photo + '/' + step + '.jpg' }
      return mount.apply(this, arguments)
    }
    return add.apply(this, arguments)
  }
}());
`

export async function withPhotos(dirs) {
  let root = null
  const all = new Map() // photo id -> { n, drawing }
  for (const dir of dirs.filter(existsSync)) {
    for (const { name } of readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
      const [from, file] = [join(dir, name), join(dir, name, 'game.json')]
      const game = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
      const photos = game?.needs?.includes('photos') ? await samplesOf(from) : null
      if (!photos) continue
      root ??= mkdtempSync(join(tmpdir(), 'hafa-try-photos-'))
      const to = join(root, name)
      mkdirSync(to)
      cpSync(from, to, { recursive: true, filter: path => !path.endsWith('.test.mjs') })
      writeFileSync(join(to, 'game.json'), JSON.stringify({ ...game, needs: game.needs.filter(need => need !== 'photos') }))
      writeFileSync(join(to, 'rules.mjs'), rulesWith(JSON.stringify(pathToFileURL(join(from, 'rules.mjs')).href), photos))
      writeFileSync(join(to, 'screen.js'), SCREEN + readFileSync(join(from, 'screen.js'), 'utf8'))
      photos.forEach(({ id }, n) => {
        const drawing = ['cards', 'scenes'].map(folder => join(from, folder, `${id}.svg`)).find(existsSync)
        all.set(id, { n, drawing: drawing ? readFileSync(drawing, 'utf8') : null })
      })
    }
  }
  return {
    dirs: root ? [root, ...dirs] : dirs,
    photos: all,
    close: () => { if (root) rmSync(root, { recursive: true, force: true }) },
  }
}

// Runs in the page: a sky, a sea or a hill with some grain, and the game's own drawing in front.
async function takePhotos([photos, sizes]) {
  const paint = (width, height, draw) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const pen = canvas.getContext('2d')
    pen.imageSmoothingQuality = 'high'
    draw(pen)
    return canvas
  }
  const files = []
  for (const { id, n, shape: [w, h], drawing } of photos) {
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
    files.push([id, sizes.map(size => {
      const scale = size / long
      const small = paint(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), pen => {
        pen.drawImage(whole, 0, 0, pen.canvas.width, pen.canvas.height)
      })
      return small.toDataURL('image/jpeg', 0.85).split(',')[1]
    })])
  }
  return files
}

export async function openCamera(page, photos) {
  const files = new Map()
  for (const [id, { n, drawing }] of photos) { // One at a time: the game server is in this process.
    const [[, steps]] = await page.evaluate(takePhotos, [[{ id, n, shape: shapeOf(n), drawing }], SIZES])
    files.set(id, steps.map(step => Buffer.from(step, 'base64')))
  }
  return { file: (id, step) => files.get(id)?.[step] ?? null }
}
