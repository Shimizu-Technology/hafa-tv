// Port 80 of the page's addresses. Somebody who types the name without https comes here and is sent on. Nothing else
// is ever said here: no page, no cookie, and nothing for another name.
import { createServer } from 'node:http'

export function plainDoor({ name, allowedPeer, getOrigin }) {
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5_000, requestTimeout: 5_000, keepAlive: false }, (req, res) => {
    const host = req.headers.host?.replace(/:80$/, '')
    const known = host === name && req.url.startsWith('/')
    // Not "moved for good": a browser would remember that after the page has gone back to its old address.
    res.writeHead(known ? 307 : 421, {
      ...(known && { Location: getOrigin().origin + req.url }), 'Cache-Control': 'no-store', 'Content-Length': 0, Connection: 'close'
    })
    res.end()
  })
  server.maxConnections = 32
  server.prependListener('connection', socket => { if (!allowedPeer(socket.remoteAddress)) socket.destroy() })
  return server
}
