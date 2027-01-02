// A small server of its own on this computer only, for the made people: the files of this folder, of three.js and of the figures, which aren't in Git.
//   P31_ASSETS=folder   with figures/, hdri/ and npm/three/ in it: README.md says what goes there
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ASSETS = process.env.P31_ASSETS ?? '/private/tmp/p31'
const HERE = fileURLToPath(new URL('.', import.meta.url))
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.jpg': 'image/jpeg', '.png': 'image/png', '.hdr': 'application/octet-stream', '.fbx': 'application/octet-stream', '.json': 'application/json' }
export const IMPORTS = '<script type="importmap">{"imports":{"three":"/assets/npm/three/build/three.module.js","three/addons/":"/assets/npm/three/examples/jsm/"}}</script>'

export function peopleFile(path, pages = {}) {
  const clean = normalize(path)
  if (pages[clean] !== undefined) return ['text/html', pages[clean]]
  const type = TYPES[extname(clean)]
  if (!type) return null
  try { return [type, readFileSync(clean.startsWith('/assets/') ? join(ASSETS, clean.slice(8)) : join(HERE, clean))] } catch { return null }
}

export async function servePeople(t, pages) {
  const server = createServer((req, res) => {
    const found = peopleFile(new URL(req.url, 'http://here').pathname, pages)
    if (!found) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': found[0], 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }).end(found[1])
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${server.address().port}`
}
