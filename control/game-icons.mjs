// The games' pictures. There's one copy of them, in games/look/icons, shared with the TV and the phones.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ICONS_DIR = fileURLToPath(new URL('../games/look/icons', import.meta.url))
const MAX_ICONS = 32
const MAX_ICON_BYTES = 64 * 1024
const NAME = /^([a-z][a-z0-9-]{1,19})\.svg$/
const SHAPES = 'svg|g|path|circle|ellipse|rect|line|polygon|polyline'
const DRAWING = new RegExp(`^<svg [^>]*>(?:\\s|</?(?:${SHAPES})(?:\\s+[a-zA-Z][a-zA-Z0-9-]*="[^"<>&]*")*\\s*/?>)*</svg>\\s*$`)
const REACHES_OUT = /[\s:](?:on[a-z]*|style|href)\s*=|url\s*\(|javascript:/i

// Shapes only: nothing that runs, loads something else or holds text.
export function isPlainDrawing(bytes) {
  const text = bytes.toString('utf8')
  return bytes.length <= MAX_ICON_BYTES && DRAWING.test(text) && !REACHES_OUT.test(text)
}

// A picture that's missing or odd is left out, and its card shows a letter. The page never depends on them.
export function readGameIcons(dir = ICONS_DIR) {
  const icons = new Map()
  let names
  try { names = readdirSync(dir).sort() } catch { return icons }
  for (const name of names) {
    const id = NAME.exec(name)?.[1]
    if (!id || icons.size >= MAX_ICONS) continue
    try {
      const file = join(dir, name)
      if (!lstatSync(file).isFile()) continue
      const bytes = readFileSync(file)
      if (isPlainDrawing(bytes)) icons.set(id, bytes)
    } catch { /* The next one may be fine. */ }
  }
  return icons
}
