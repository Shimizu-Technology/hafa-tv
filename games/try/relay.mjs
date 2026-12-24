// What's between each phone (or the TV) and the game server: a proxy of its own that can slow it, drop its
// connections, cut it off, or stop reading one stream. The bytes stay encrypted on the way, so what was
// sent is kept at the server's end, by the port each relay came from.
//
//   const relay = await startRelay({ name: 'Lion', address: '127.0.0.11', to: port })
//   relay.url                     give it to that browser context as its proxy
//   relay.set({ delayMs: 80, jitterMs: 40, dropEveryMs: 0 })
//   relay.cut(ms?), relay.mend()  off the Wi-Fi: every connection dies and new ones get nowhere
//   relay.stopReading(), relay.readAgain()   streams stay open but nobody takes anything out of them
//   relay.sent()                  every byte the server sent this way so far
//   await relay.close()

import { subscribe } from 'node:diagnostics_channel'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Socket, connect } from 'node:net'

const byPort = new Map() // the port a relay's connection comes from -> that connection

// At home every phone has its own address and the server counts per address. Here they'd all be
// 127.0.0.1, so the server is told a made-up one for each. (Nothing else in Node lets a test do this.)
const realPeer = Socket.prototype._getpeername
Socket.prototype._getpeername = function () {
  const peer = realPeer.call(this)
  const link = byPort.get(peer?.port)
  return link ? { ...peer, address: link.address } : peer
}

// Every byte as the server writes it, in order and before it's on its way.
subscribe('http.server.request.start', ({ request, socket }) => {
  const link = byPort.get(socket.remotePort)
  if (!link) return
  link.path = request.url
  link.request = {} // What's written from now on answers this one.
  link.onRequest()
  if (link.recorded) return
  link.recorded = true
  const write = socket.write
  socket.write = function (chunk, encoding, done) {
    link.record(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'))
    return write.call(this, chunk, encoding, done)
  }
})

export async function startRelay({ name, address, to, random = Math.random }) {
  const links = new Set()
  const chunks = [] // { at, path, request, bytes }
  let line = { delayMs: 0, jitterMs: 0, dropEveryMs: 0 }
  let cut = false
  let reading = true
  let mendTimer = null
  let dropTimer = null

  // One direction of one connection, late but never out of order.
  function carry(from, into, link) {
    let last = Promise.resolve()
    let waiting = 0
    from.on('data', chunk => {
      const due = Date.now() + line.delayMs + random() * line.jitterMs
      waiting += chunk.length
      if (waiting > 256 * 1024) from.pause()
      last = last.then(async () => {
        const wait = due - Date.now()
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
        waiting -= chunk.length
        if (!into.destroyed) into.write(chunk)
        if (from.isPaused() && !link.stopped) from.resume()
      })
    })
    from.on('end', () => { void last.then(() => into.end()) })
    from.on('close', () => { void last.then(() => into.destroySoon()) }) // What's on its way still gets there.
  }

  function open(req, client, head) {
    if (cut) return client.destroy()
    const up = connect({ host: '127.0.0.1', port: to })
    const link = {
      address, client, up, path: null, recorded: false, stopped: false,
      record: bytes => chunks.push({ at: Date.now(), path: link.path, request: link.request, bytes }),
      onRequest() {
        if (!reading && /stream/.test(link.path)) stop(link)
      },
    }
    // Known before the server hears of it: the port is taken as soon as connect() is called.
    process.nextTick(() => {
      link.port = up.localPort
      byPort.set(link.port, link)
    })
    links.add(link)
    const gone = () => {
      if (!client.destroyed || !up.destroyed) return
      links.delete(link)
      if (byPort.get(link.port) === link) byPort.delete(link.port)
    }
    for (const socket of [client, up]) {
      socket.setNoDelay(true)
      socket.on('error', () => {
        client.destroy()
        up.destroy()
      })
      socket.on('close', gone)
    }
    up.once('connect', () => {
      if (client.destroyed) return up.destroy()
      client.write('HTTP/1.1 200 Connection established\r\n\r\n')
      if (head.length > 0) up.write(head)
      carry(client, up, {})
      carry(up, client, link)
    })
  }

  function stop(link) {
    link.stopped = true
    link.up.pause()
  }

  const server = createServer((_req, res) => res.writeHead(405).end())
  server.on('connect', open)
  server.on('clientError', (_error, socket) => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  function dropAll() {
    for (const link of [...links]) {
      link.client.destroy()
      link.up.destroy()
    }
  }
  function mend() {
    clearTimeout(mendTimer)
    cut = false
  }

  const relay = {
    name,
    address,
    url: `http://127.0.0.1:${server.address().port}`,
    drops: 0,
    set(next) {
      line = { ...line, ...next }
      clearInterval(dropTimer)
      if (line.dropEveryMs > 0) {
        dropTimer = setInterval(() => {
          relay.drops++
          dropAll()
        }, line.dropEveryMs)
      }
    },
    cut(ms) {
      cut = true
      dropAll()
      if (ms) mendTimer = setTimeout(mend, ms)
    },
    mend,
    stopReading() {
      reading = false
      for (const link of links) if (/stream/.test(link.path ?? '')) stop(link)
    },
    readAgain() {
      reading = true
      for (const link of links) {
        if (!link.stopped) continue
        link.stopped = false
        link.up.resume()
      }
    },
    chunks,
    sent: () => Buffer.concat(chunks.map(({ bytes }) => bytes)),
    async close() {
      clearInterval(dropTimer)
      clearTimeout(mendTimer)
      dropAll()
      await new Promise(resolve => {
        server.close(resolve)
        server.closeAllConnections()
      })
    },
  }
  return relay
}
