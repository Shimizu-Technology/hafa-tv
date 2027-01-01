// The music that the game has, as ../music.js says: for the tests and tools here. `path`: where a recording of it is.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

export const GAME = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const path = name => join(GAME, 'sound', `${name}.m4a`)
export function pieceOf() {
  const window = {}
  runInNewContext(readFileSync(join(GAME, 'music.js'), 'utf8'), { window })
  const music = JSON.parse(JSON.stringify(window.HafaLanternMusic))
  return { music, files: [music.title.file, ...music.run.layers.map(one => one.file), music.home.file, music.nearly.file] }
}
// The same with more layers, as another piece may have: a tune of its own, one for the lanterns that are left, and one for the streak.
export function layered() {
  const { music } = pieceOf()
  music.run.layers.push({ file: 'tune' }, { file: 'warm', lanterns: [0, 0, 0.7, 1.3] }, { file: 'glow', streak: [0, 0.95, 1.5] })
  return music
}
