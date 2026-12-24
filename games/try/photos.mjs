// Made-up photos for the games that need some. The room starts such a game only when an owner has chosen photos,
// so here the game gets a list of its own drawn sample pictures instead. Nothing of a family is ever read.
//
//   const { dirs, close } = await withPhotos([MODULES_DIR, SAMPLES_DIR])    the same folders, with photos
//
// Each game that needs photos is copied to a temporary folder in front of the others: the first one of a name counts.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// The pictures a game draws for its own tests: a list in sample-photos.test.mjs or data/sample.json.
async function samplesOf(folder) {
  const [module, data] = [join(folder, 'sample-photos.test.mjs'), join(folder, 'data/sample.json')]
  if (existsSync(module)) return (await import(pathToFileURL(module).href)).SAMPLE_PHOTOS
  return existsSync(data) ? JSON.parse(readFileSync(data, 'utf8')) : null
}

// Photos come in all shapes: wide, tall, square and very wide. The drawings are square, so some get a wider or a
// taller sheet around them.
const SHAPES = [[4, 3], [3, 4], [1, 1], [21, 9]]
export function reshape(svg, n) {
  const [w, h] = SHAPES[n % SHAPES.length]
  const box = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)
  if (!box || box[1] !== box[2]) return svg
  const side = Number(box[1])
  const [wide, tall] = w > h ? [Math.round(side * w / h), side] : [side, Math.round(side * h / w)]
  const [x, y] = [-(wide - side) / 2, -(tall - side) / 2]
  return svg.replace(/<svg[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${wide} ${tall}" width="${wide * 4}" height="${tall * 4}"><rect x="${x}" y="${y}" width="${wide}" height="${tall}" fill="#9fc3cf"/>`)
}

export async function withPhotos(dirs) {
  let root = null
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
      photos.forEach(({ id }, n) => {
        const drawing = ['scenes', 'cards'].map(folder => join(to, folder, `${id}.svg`)).find(existsSync)
        if (drawing) writeFileSync(drawing, reshape(readFileSync(drawing, 'utf8'), n))
      })
      writeFileSync(join(to, 'game.json'), JSON.stringify({ ...game, needs: game.needs.filter(need => need !== 'photos') }))
      const real = JSON.stringify(pathToFileURL(join(from, 'rules.mjs')).href)
      writeFileSync(join(to, 'rules.mjs'), `import { start as begin } from ${real}\nexport * from ${real}\n` +
        `const photos = ${JSON.stringify(photos)}\nexport const start = more => begin({ ...more, photos })\n`)
    }
  }
  return {
    dirs: root ? [root, ...dirs] : dirs,
    close: () => { if (root) rmSync(root, { recursive: true, force: true }) },
  }
}
