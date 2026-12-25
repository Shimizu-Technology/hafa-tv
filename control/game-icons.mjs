// The games' pictures: those drawn for the shelf in games/look/icons, and for any other game its own icon.svg,
// so a new game brings its picture in its own folder.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ICONS_DIR = fileURLToPath(new URL('../games/look/icons', import.meta.url))
export const GAMES_DIR = fileURLToPath(new URL('../games/modules', import.meta.url))
const MAX_ICONS = 32
const MAX_ICON_BYTES = 64 * 1024
const ID = /^[a-z][a-z0-9-]{1,19}$/
const SHAPES = 'svg|g|path|circle|ellipse|rect|line|polygon|polyline'
const DRAWING = new RegExp(`^<svg [^>]*>(?:\\s|</?(?:${SHAPES})(?:\\s+[a-zA-Z][a-zA-Z0-9-]*="[^"<>&]*")*\\s*/?>)*</svg>\\s*$`)
const REACHES_OUT = /[\s:](?:on[a-z]*|style|href)\s*=|url\s*\(|javascript:/i

// Shapes only: nothing that runs, loads something else or holds text.
export function isPlainDrawing(bytes) {
  const text = bytes.toString('utf8')
  return bytes.length <= MAX_ICON_BYTES && DRAWING.test(text) && !REACHES_OUT.test(text)
}

// A picture that's missing or odd is left out, and its card shows a letter. The page never depends on them.
export function readGameIcons(dir = ICONS_DIR, gamesDir = GAMES_DIR) {
  const icons = new Map()
  const names = folder => { try { return readdirSync(folder).sort() } catch { return [] } }
  const files = [
    ...names(dir).filter(name => name.endsWith('.svg')).map(name => [name.slice(0, -4), join(dir, name)]),
    ...names(gamesDir).map(name => [name, join(gamesDir, name, 'icon.svg')]),
  ]
  for (const [id, file] of files) {
    if (!ID.test(id) || icons.has(id) || icons.size >= MAX_ICONS) continue
    try {
      if (!lstatSync(file).isFile()) continue
      const bytes = readFileSync(file)
      if (isPlainDrawing(bytes)) icons.set(id, bytes)
    } catch { /* The next one may be fine. */ }
  }
  return icons
}
