import { trialHead } from './trial-ui.mjs'
import { createServer, get } from 'node:http'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'

function privateAddress(value) {
  if (!isIPv4(value)) return false
  const [a, b] = value.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

export function assetPath(url) {
  let path
  try {
    path = decodeURIComponent(url.split('?')[0])
  } catch {
    return null
  }
  if (path.includes('..') || path.includes('//')) return null
  return /^\/web\/[a-z0-9_@.\/-]+\.(html|js|css|json|webp|wasm|svg|png|ico|woff2?|ttf|jpg|jpeg|webmanifest|gif)$/i.test(path)
    ? encodeURI(path) : null
}

export function prepare(path, source, origin) {
  if (path === '/web/config.json') {
    const config = JSON.parse(source)
    return JSON.stringify({ ...config, servers: [origin], multiserver: false })
  }
  if (path !== '/web/index.html' || !source.includes('<head>')) throw Error('Unexpected web client')
  return source.replace('<head>', '<head>' + trialHead)
}

// Only the selected TV and local host may fetch static UI files.
// This listener exposes no commands, operator controls, sign-in API or media relay.
export function trial({ local, tv, jellyfin, port = 8753 }) {
  if (![local, tv, jellyfin].every(privateAddress)) throw Error('Expected three private IPv4 addresses')
  const server = createServer((req, res) => {
    const fail = code => {
      if (res.headersSent) return res.destroy()
      res.writeHead(code)
      res.end()
    }
    if (![local, tv].includes(req.socket.remoteAddress) || req.headers.host !== local + ':' + port ||
        req.method !== 'GET') return fail(403)
    const path = assetPath(req.url)
    if (!path) return fail(404)
    // Drop request headers and query strings. The browser contacts Jellyfin directly for all user data.
    const request = get({ hostname: jellyfin, port: 8096, path, timeout: 10000 }, response => {
      response.on('error', () => fail(502))
      if (response.statusCode !== 200) {
        response.resume()
        return fail(502)
      }
      const headers = {
        'Content-Type': response.headers['content-type'] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer'
      }
      if (!['/web/index.html', '/web/config.json'].includes(path)) {
        res.writeHead(200, headers)
        return response.pipe(res)
      }
      let source = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        source += chunk
        if (source.length > 1024 * 1024) response.destroy(Error('Oversize asset'))
      })
      response.on('end', () => {
        try {
          const body = prepare(path, source, 'http://' + jellyfin + ':8096')
          res.writeHead(200, headers)
          res.end(body)
        } catch {
          fail(502)
        }
      })
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => fail(502))
    res.on('close', () => request.destroy())
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { LOCAL, TV, JF } = process.env
  const server = trial({ local: LOCAL, tv: TV, jellyfin: JF })
  server.on('error', () => { console.error('Unable to serve the trial'); process.exitCode = 1 })
  server.listen(8753, LOCAL, () => console.log('TV layout trial ready for 15 minutes'))
  const stop = () => { server.close(); server.closeAllConnections() }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  setTimeout(stop, 15 * 60 * 1000).unref()
}
