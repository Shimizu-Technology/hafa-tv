// The camera pages: what it may be asked for by exact address. games/server.mjs loads this only with
// HAFA_GAMES_CAMERA set. README.md beside this file says what the page is.

import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompress, constants as zlib } from 'node:zlib'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const own = name => readFileSync(join(MODULE_DIR, name))

// Read here and not when asked, so the installer sees that these files belong to the server.
const PAGE = Object.freeze({
  '/camera': ['text/html', own('page.html')],
  '/camera/test': ['text/html', own('trial.html')],
  '/camera/trial.css': ['text/css', own('trial.css')],
  '/camera/trial.js': ['text/javascript', own('trial.js')],
  '/camera/capture.mjs': ['text/javascript', own('capture.mjs')],
  '/camera/house.mjs': ['text/javascript', own('house.mjs')],
  '/camera/input.mjs': ['text/javascript', own('input.mjs')],
  '/camera/intent.mjs': ['text/javascript', own('intent.mjs')],
  '/camera/mirror.mjs': ['text/javascript', own('mirror.mjs')],
  '/camera/live-picture.mjs': ['text/javascript', own('live-picture.mjs')],
  '/camera/live-picture-worker.js': ['text/javascript', own('live-picture-worker.js')],
  '/camera/moves.mjs': ['text/javascript', own('moves.mjs')],
  '/camera/page.css': ['text/css', own('page.css')],
  '/camera/page.js': ['text/javascript', own('page.js')],
  '/camera/picture.mjs': ['text/javascript', own('picture.mjs')],
  '/camera/picture-worker.js': ['text/javascript', own('picture-worker.js')],
  '/camera/rotation.mjs': ['text/javascript', own('rotation.mjs')],
  '/camera/worker.js': ['text/javascript', own('worker.js')],
  '/camera/jump.mjs': ['text/javascript', own('jump.mjs')],
  '/camera/signs.mjs': ['text/javascript', own('signs.mjs')],
  '/camera/numbers.mjs': ['text/javascript', own('numbers.mjs')],
})

// For the house's camera, whose page may stay open over an install.
export const PAGE_VERSION = Object.values(PAGE).reduce((hash, [, bytes]) => hash.update(bytes), createHash('sha256')).digest('hex').slice(0, 12)

// The body model isn't in Git. These are the only files of it that are ever served, with this checksum and size.
export const MODEL_FILES = Object.freeze(new Map(own('model.sha256').toString('utf8').trim().split('\n').map(line => {
  const [sum, size, name] = line.split(/\s+/)
  return [name, { sum, size: Number(size) }]
})))

const TYPES = { mjs: 'text/javascript; charset=utf-8', js: 'text/javascript; charset=utf-8', wasm: 'application/wasm', task: 'application/octet-stream' }

// WebAssembly is allowed here and on no other page. A worker goes by the rule on its own file, so that has it too.
export const CAMERA_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; connect-src 'self'; img-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), display-capture=()',
})

export function checkModelFile(name, bytes, sums = MODEL_FILES) {
  const { sum, size } = sums.get(name) ?? {}
  if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== sum) throw new Error(`${name} is not the file it should be`)
  return bytes
}

// Looks before it opens, and opens nothing that isn't a file of the right size. So a link, a pipe or a file without an
// end is refused and holds nothing up.
function readModelFile(path, name, sums) {
  const { size } = sums.get(name)
  const isRight = info => info.isFile() && info.size === size
  const wrong = () => new Error(`${name} is not the file it should be`)
  if (!isRight(lstatSync(path))) throw wrong()
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!isRight(fstatSync(file))) throw wrong() // It may have changed since the first look.
    const bytes = Buffer.alloc(size)
    for (let at = 0; at < size;) {
      const read = readSync(file, bytes, at, size - at, at)
      if (read === 0) throw wrong()
      at += read
    }
    return checkModelFile(name, bytes, sums)
  } finally {
    closeSync(file)
  }
}

// Throws when a file is missing or wrong, or when there's anything else in the folder. Only the tests give other `sums`: they have a stand-in for the model.
export function loadCameraAssets(modelDir, sums = MODEL_FILES) {
  if (!lstatSync(modelDir).isDirectory()) throw new Error('not a folder')
  const extra = readdirSync(modelDir).filter(name => !sums.has(name))
  if (extra.length > 0) throw new Error('something else is in the folder')
  const assets = new Map()
  for (const [route, [type, bytes]] of Object.entries(PAGE)) {
    assets.set(route, { type: `${type}; charset=utf-8`, bytes, headers: CAMERA_HEADERS })
  }
  for (const name of MODEL_FILES.keys()) {
    const bytes = readModelFile(join(modelDir, name), name, sums)
    // 17 MB, the same for everybody, so a phone may keep them for an evening like the drawings.
    // `Hafa-Size` lets the page say how much is still to come: it doesn't see the packed size.
    const asset = { type: TYPES[name.split('.').pop()], bytes, headers: { ...CAMERA_HEADERS, 'Hafa-Size': String(bytes.length) }, cache: 'private, max-age=14400' }
    assets.set(`/camera/model/${name}`, asset)
    // Less than half goes over the line that way. It takes a second or so, and until then the plain one is served.
    brotliCompress(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 9, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } }, (error, packed) => {
      if (!error && packed.length < bytes.length) asset.packed = packed
    })
  }
  return assets
}
