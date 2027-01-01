// Which music the game has: music.js, its recordings, and their names in game.json. Nothing else knows.
//
//   node games/modules/lantern/sound/piece.mjs <folder>      puts in another one: a folder with its own music.js and recordings
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

export const GAME = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The piece of a folder, and where its recordings are: the game keeps them in sound/.
export function pieceOf(folder = GAME) {
  const window = {}
  runInNewContext(readFileSync(join(folder, 'music.js'), 'utf8'), { window })
  const music = JSON.parse(JSON.stringify(window.HafaLanternMusic)), files = [music.title.file, ...music.run.layers.map(one => one.file), music.home.file, music.nearly.file]
  return { music, files, path: name => join(folder, resolve(folder) === GAME || folder.endsWith('/lantern') ? 'sound' : '', `${name}.m4a`) }
}
export function putIn(folder, game = GAME) {
  const before = pieceOf(game), next = pieceOf(folder), list = files => files.map(name => `"sound/${name}.m4a"`).join(', '), path = join(game, 'game.json'), text = readFileSync(path, 'utf8')
  if (!text.includes(list(before.files))) throw new Error('game.json has other recordings than music.js')
  for (const name of next.files) readFileSync(next.path(name)) // All of them, or nothing is changed.
  for (const name of next.files) copyFileSync(next.path(name), join(game, 'sound', `${name}.m4a`))
  copyFileSync(join(folder, 'music.js'), join(game, 'music.js'))
  writeFileSync(path, text.replace(list(before.files), list(next.files)))
  for (const name of before.files) if (!next.files.includes(name)) rmSync(before.path(name), { force: true }) // Last, so that it can be tried again when something goes wrong.
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('piece.mjs <folder with music.js and its recordings>'); process.exit(2) }
  putIn(resolve(process.argv[2]))
}
