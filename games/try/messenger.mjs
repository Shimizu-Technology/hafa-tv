// The messenger on this computer alone, on the loopback interface: the same rules as in games/far/messenger/worker.mjs,
// with as little of a web server around them as a test or games/try/far.mjs needs. It's no server for anything else.
//
//   const post = await startMessenger({ houseKey, site })
//   post.origin, post.messenger, post.hangUp(), post.close()

import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createMessenger, whoComes } from '../far/messenger/messenger.mjs'
import { siteHeaders } from '../far/site.mjs'

const MOST = { guest: 5 * 1024, house: 1024 * 1024 }

// As little of a WebSocket as short texts need.
function takeOver(req, socket, { most, onText, onEnd }) {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  socket.setNoDelay(true)
  let rest = Buffer.alloc(0)
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    socket.destroy()
    onEnd()
  }
  socket.on('data', chunk => {
    rest = Buffer.concat([rest, chunk])
    while (!ended && rest.length >= 6) {
      const code = rest[0] & 15
      let [size, at] = [rest[1] & 127, 2]
      if (size === 126) [size, at] = [rest.length < 4 ? Infinity : rest.readUInt16BE(2), 4]
      else if (size === 127) [size, at] = [rest.length < 10 ? Infinity : Number(rest.readBigUInt64BE(2)), 10]
      if (code !== 1 || !(rest[0] & 128) || !(rest[1] & 128) || (size !== Infinity && size > most)) return end()
      if (rest.length < at + 4 + size) return undefined
      const mask = rest.subarray(at, at + 4)
      const text = Buffer.from(rest.subarray(at + 4, at + 4 + size)).map((byte, i) => byte ^ mask[i % 4]).toString()
      rest = rest.subarray(at + 4 + size)
      onText(text)
    }
    return undefined
  })
  for (const event of ['end', 'close', 'error']) socket.on(event, end)
  return {
    end,
    send(text) {
      if (ended) return
      const body = Buffer.from(text)
      const head = body.length < 126 ? Buffer.from([129, body.length])
        : body.length < 65_536 ? Buffer.from([129, 126, body.length >> 8, body.length & 255])
        : Buffer.concat([Buffer.from([129, 127, 0, 0, 0, 0]), Buffer.from(Uint32Array.of(body.length).buffer).reverse()])
      socket.write(Buffer.concat([head, body]))
    },
  }
}

// site        from siteFiles(), or nothing but the two lines
// lane        lane(deliver) gives what's called in the place of deliver: how games/try/far.mjs makes a line slow
// visitorOf   who a page's line counts as
export async function startMessenger({ houseKey, site = new Map(), port = 0, lane = deliver => deliver, visitorOf = req => req.socket.remoteAddress, ...options }) {
  const messenger = createMessenger({
    // It goes on looking for minutes after the last line is gone. That alone never keeps a closed practice running.
    every(run, ms) { const id = setInterval(run, ms).unref(); return () => clearInterval(id) },
    ...options,
  })
  const open = new Set()
  let closed = false
  let origin = null
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://here').pathname
    const file = req.method === 'GET' ? site.get(path) : null
    res.writeHead(file ? 200 : 404, { ...siteHeaders(path), 'Cache-Control': 'no-store', ...(file ? { 'Content-Type': file.type } : {}) })
    res.end(file?.bytes)
  })
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {})
    const { origin: from, authorization } = req.headers
    const who = req.headers['sec-websocket-key'] ? whoComes({ path: req.url, isUpgrade: true, origin: from, own: origin, authorization, houseKey }) : null
    if (closed || who === null) return void socket.destroy()
    const slow = who === 'guest' ? lane : deliver => deliver
    let line = null
    const down = slow(what => (what === null ? ends.end() : ends.send(what)))
    const up = slow(text => (text === null ? line.gone() : line.hear(text)))
    line = messenger[who]({ send: down, close: () => down(null), ...(who === 'guest' ? { visitor: visitorOf(req) } : {}) })
    if (line === null) return void socket.destroy()
    const ends = takeOver(req, socket, {
      most: MOST[who],
      onText: up,
      onEnd() {
        open.delete(ends)
        up(null) // After what was said before it.
      },
    })
    if (who === 'guest') open.add(ends)
    return undefined
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`

  return {
    origin,
    messenger,
    // Every page's line at once, as when the messenger starts anew.
    hangUp() { for (const one of [...open]) one.end() },
    async close() {
      closed = true
      this.hangUp()
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    },
  }
}
