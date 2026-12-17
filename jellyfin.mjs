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
export function trial({ local, tv, jellyfin, port = 8753, signedOutCheck = false }, readAsset = get) {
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
    const request = readAsset({ hostname: jellyfin, port: 8096, path, timeout: 10000 }, response => {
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
      if (signedOutCheck) {
        headers['Content-Security-Policy'] = checkPolicy(jellyfin)
        headers['X-Content-Type-Options'] = 'nosniff'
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
          let body = prepare(path, source, 'http://' + jellyfin + ':8096')
          if (signedOutCheck && path === '/web/index.html') {
            body = body.replace('<head>', '<head>' + checkHead(jellyfin))
          }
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

// The same static client and TV layout, restricted to public bootstrap reads.
// No login, library, media, external frames, form submissions or Quick Connect initiation.
export function checkPolicy(jellyfin) {
  if (!privateAddress(jellyfin)) throw Error('Invalid server')
  const origin = 'http://' + jellyfin + ':8096'
  return ["default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:", "font-src 'self' data:", "form-action 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "connect-src 'self' " + origin + '/System/Info/Public ' + origin + '/QuickConnect/Enabled'
  ].join('; ')
}

// Capture before client handlers. Visual evidence only, never read session storage,
// request a sign-in or report a result to the launcher.
export function checkHead(jellyfin) {
  if (!privateAddress(jellyfin)) throw Error('Invalid server')
  return `<script>
(function () {
  function block(e) { e.preventDefault(); e.stopImmediatePropagation() }
  ;['submit', 'click', 'keydown', 'keypress', 'keyup', 'pointerdown', 'touchstart'].forEach(function (type) {
    window.addEventListener(type, block, true)
  })
  window.addEventListener('DOMContentLoaded', function () {
    var label = document.createElement('div')
    label.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:2147483647;background:#162637;color:white;padding:1em;font-size:24px;text-align:center'
    label.textContent = 'Signed-out check only · Checking server · Do not sign in'
    document.body.appendChild(label)
    fetch('http://${jellyfin}:8096/System/Info/Public', {
      credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer'
    }).then(function (response) {
      if (!response.ok) throw Error()
      return response.json()
    }).then(function (info) {
      if (info.Version !== '10.11.6') throw Error()
      label.textContent = 'Public server check passed · Verify signed-out TV layout · Do not sign in'
    }).catch(function () { label.textContent = 'Server check failed · Stop on Mac' })
  })
})()
</script>`
}
