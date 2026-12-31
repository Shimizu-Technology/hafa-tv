// The games' pictures: each game's own icon.svg, the one the TV and the play page show. The two older games have
// no folder; theirs are in games/look/icons. These are this release's own. When the games service is from another
// release, a picture that's new or different there comes from it (games.mjs).
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ICONS_DIR = fileURLToPath(new URL('../games/look/icons', import.meta.url))
export const GAMES_DIR = fileURLToPath(new URL('../games/modules', import.meta.url))
const MAX_ICON_BYTES = 64 * 1024
const ID = /^[a-z][a-z0-9-]{1,19}$/
const SHAPES = 'svg|g|path|circle|ellipse|rect|line|polygon|polyline'
const DRAWING = new RegExp(`^<svg [^>]*>(?:\\s|</?(?:${SHAPES})(?:\\s+[a-zA-Z][a-zA-Z0-9-]*="[^"<>&]*")*\\s*/?>)*</svg>\\s*$`)
const SHAPE = /<(?:path|circle|ellipse|rect|line|polygon|polyline)\s+[a-zA-Z]/ // Without one there's nothing to see.
const REACHES_OUT = /[\s:](?:on[a-z]*|style|href)\s*=|url\s*\(|javascript:/i

// The mark the games service gives a picture, to tell whether it's the one there is here (buildShelf in games/control-link.mjs).
export const markOf = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16)

// Shapes only: nothing that runs, loads something else or holds text.
export function isPlainDrawing(bytes) {
  const text = bytes.toString('utf8')
  return bytes.length <= MAX_ICON_BYTES && DRAWING.test(text) && SHAPE.test(text) && !REACHES_OUT.test(text)
}

// A picture that's missing or odd is left out, and its card shows a letter. The page never depends on them.
export function readGameIcons(dir = ICONS_DIR, gamesDir = GAMES_DIR) {
  const icons = new Map()
  const names = folder => { try { return readdirSync(folder).sort() } catch { return [] } }
  const files = [
    ...names(gamesDir).map(name => [name, join(gamesDir, name, 'icon.svg')]),
    ...names(dir).filter(name => name.endsWith('.svg')).map(name => [name.slice(0, -4), join(dir, name)]),
  ]
  for (const [id, file] of files) {
    if (!ID.test(id) || icons.has(id)) continue
    try {
      if (!lstatSync(file).isFile()) continue
      const bytes = readFileSync(file)
      if (isPlainDrawing(bytes)) icons.set(id, bytes)
    } catch { /* The next one may be fine. */ }
  }
  return icons
}
