// The camera page (a test): what it may be asked for by exact address. games/server.mjs loads this only with
// HAFA_GAMES_CAMERA set. README.md beside this file says what the page is.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const own = name => readFileSync(join(MODULE_DIR, name))

// Read here and not when asked, so the installer sees that these files belong to the server.
const PAGE = Object.freeze({
  '/camera': ['text/html', own('page.html')],
  '/camera/page.css': ['text/css', own('page.css')],
  '/camera/page.js': ['text/javascript', own('page.js')],
  '/camera/worker.js': ['text/javascript', own('worker.js')],
  '/camera/jump.mjs': ['text/javascript', own('jump.mjs')],
  '/camera/signs.mjs': ['text/javascript', own('signs.mjs')],
  '/camera/numbers.mjs': ['text/javascript', own('numbers.mjs')],
})

// The body model isn't in Git. These are the only files of it that are ever served, with these bytes.
export const MODEL_FILES = Object.freeze(new Map(own('model.sha256').toString('utf8').trim().split('\n').map(line => {
  const [sum, name] = line.split(/\s+/)
  return [name, sum]
})))

const TYPES = { mjs: 'text/javascript; charset=utf-8', js: 'text/javascript; charset=utf-8', wasm: 'application/wasm', task: 'application/octet-stream' }

// WebAssembly is allowed here and on no other page. A worker goes by the rule on its own file, so that has it too.
export const CAMERA_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), display-capture=()',
})

export function checkModelFile(name, bytes, sums = MODEL_FILES) {
  const sum = createHash('sha256').update(bytes).digest('hex')
  if (!sums.has(name) || sum !== sums.get(name)) throw new Error(`${name} is not the file it should be`)
  return bytes
}

// Throws when a file is missing or has other bytes. Only the tests give other `sums`: they have a stand-in for the model.
export function loadCameraAssets(modelDir, sums = MODEL_FILES) {
  const assets = new Map()
  for (const [route, [type, bytes]] of Object.entries(PAGE)) {
    assets.set(route, { type: `${type}; charset=utf-8`, bytes, headers: CAMERA_HEADERS })
  }
  for (const name of MODEL_FILES.keys()) {
    const bytes = checkModelFile(name, readFileSync(join(modelDir, name)), sums)
    // 17 MB, the same for everybody, so a phone may keep them for an evening like the drawings.
    assets.set(`/camera/model/${name}`, { type: TYPES[name.split('.').pop()], bytes, headers: CAMERA_HEADERS, cache: 'private, max-age=14400' })
  }
  return assets
}
