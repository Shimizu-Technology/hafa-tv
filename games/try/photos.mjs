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
