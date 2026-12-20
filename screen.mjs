import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isIPv4 } from 'node:net'
import { photoSource, settled, withPhotos } from './photos.mjs'

const files = new Map([
  ['/', ['text/html', readFileSync(new URL('./home.html', import.meta.url))]],
  ['/home.cjs', ['text/javascript', readFileSync(new URL('./home.cjs', import.meta.url))]]
])

export function screen(local, tv, { shortcut = false, photos } = {}) {
  // These checks only limit exposure of public static files. They grant no authority.
  if (![local,tv].every(ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))) {
    throw Error('Use private LAN addresses')
  }
  const assets = new Map(files)
  if (shortcut === true) {
    const [type, html] = files.get('/')
    assets.set('/', [type, html.toString().replace('<main>', '<main id="jellyfin-trial">')])
  }
  // Never serve household photos when the Mac and TV share an address.
  const share = local !== tv && photos?.assets
  const pictures = share ? photos.assets : new Map()
  return async (req, res) => {
    // Household photos go only to the TV. The Mac may still preview the page itself.
    const photo = pictures.get(req.url)
    const file = photo ? [photo[0], photo[1], true] : assets.get(req.url)
    if (req.method !== 'GET' || !file || req.headers.host !== local + ':8754' ||
        ![tv, local].includes(req.socket.remoteAddress) || (photo && req.socket.remoteAddress !== tv)) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, {
      'Content-Type': file[2] ? file[0] : file[0] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff'
    })
    const toTv = req.socket.remoteAddress === tv
    if (req.url === '/' && toTv && share) await settled(photos)
    res.end(req.url === '/' && toTv ? withPhotos(file[1].toString(), pictures.size) : file[1])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { LOCAL, TV } = process.env
  const server = createServer(screen(LOCAL, TV, { photos: photoSource(process.env.HOME) }))
  server.on('error', () => { console.error('Screen unavailable'); process.exitCode = 1 })
  server.listen(8754, LOCAL, () => console.log('Navigation test ready for 15 minutes'))
  function stop() { server.close(); server.closeAllConnections() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  setTimeout(stop, 900000).unref()
}
