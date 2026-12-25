// A practice stand-in for the messenger, to play with a guest's page on this computer alone. Nothing here can reach a
// network: it's all on the loopback interface, nothing is opened, and the family at home is made up.
//
//   node games/try/far.mjs --game splash         prints the address of the guest's page, and plays until Ctrl-C
//     --game fake,splash    one after the other, again and again
//     --home 3              how many made-up people play at home
//     --delay 220           there and back, in ms, as from another ocean
//     --jitter 60           up to so much more each way, in the order it was sent
//     --knock 3             seconds until a guest is let in
//     --port 0
//
//   const practice = await startPractice({ ... })       the same for a test
//   practice.url, practice.house (test-far.mjs), practice.cut(ms), practice.close()
//
// The four lines between a page and the messenger are at the top of games/far/page/talk.js. The other lines go
// through as they are, both ways. The real messenger isn't written yet.

import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { parseArgs } from 'node:util'
import { loadContent } from '../content.mjs'
import { siteFiles, siteHeaders } from '../far/site.mjs'
import { MODULES, openHouse } from '../test-far.mjs'

const MOST_BYTES = 4 * 1024
const HELLO_MS = 5_000
const secret = () => randomBytes(16).toString('hex')

// As little of a WebSocket as short texts need.
function takeOver(req, socket, { onText, onEnd }) {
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
      if (code !== 1 || !(rest[0] & 128) || !(rest[1] & 128) || (size !== Infinity && size > MOST_BYTES)) return end()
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

export async function startPractice({
  games = ['splash'], home = 3, delay = 0, jitter = 0, knock = 0, port = 0, seed = 1, play = true, names = false, howToMs = 6_000, pauseMs = 8_000,
  report = () => {},
} = {}) {
  const link = secret()
  const site = siteFiles({ art: loadContent().art, modules: MODULES })
  const seats = new Map() // A page's secret -> { key, line, isIn }
  const byKey = new Map()
  let cutUntil = 0
  let closed = false

  // In the order it was sent, each a little late, as a real line does it.
  function lane(deliver) {
    const waiting = []
    let next = 0
    let timer = null
    function run() {
      timer = null
      while (waiting.length > 0 && waiting[0].at <= performance.now()) deliver(waiting.shift().what)
      if (waiting.length > 0 && !closed) timer = setTimeout(run, Math.max(0, waiting[0].at - performance.now()))
    }
    return what => {
      next = Math.max(next, cutUntil, performance.now() + delay / 2 + Math.random() * jitter)
      waiting.push({ at: next, what })
      timer ??= setTimeout(run, next - performance.now())
    }
  }

  let from = null // When the house's clock was at `atHome`.
  let atHome = 0
  const house = await openHouse({
    home, far: 0, seed, names, howToMs,
    async pace(time) {
      from ??= performance.now() - (time - atHome)
      const ahead = time - atHome - (performance.now() - from)
      if (ahead > 0) await new Promise(resolve => setTimeout(resolve, ahead))
      if (closed) throw new Error('closed')
    },
    onLine(text) {
      const { all, to } = JSON.parse(text)
      if (all) {
        const message = JSON.stringify(all)
        for (const seat of byKey.values()) if (seat.isIn) seat.line?.(message)
      } else if (to) {
        const { m } = JSON.parse(text)
        const seat = byKey.get(to)
        if (!seat) return
        if (m.in) seat.isIn = true
        if (m.out) seat.isIn = false
        seat.line?.(JSON.stringify(m))
      }
    },
  })

  function meet(req, socket) {
    let seat = null
    const down = lane(text => socketToPage.send(text))
    const up = lane(text => {
      let message
      try { message = JSON.parse(text) } catch { return socketToPage.end() }
      if (message.ping !== undefined) return down(JSON.stringify({ pong: message.ping }))
      if (seat === null) {
        if (message.hello?.link !== link) return down('{"out":true}')
        const mine = seats.has(message.hello.seat) ? message.hello.seat : secret()
        if (!seats.has(mine)) {
          const key = secret()
          seats.set(mine, { key, line: null, isIn: false })
          byKey.set(key, seats.get(mine))
        }
        seat = seats.get(mine)
        if (seat.line) house.evening.receive({ from: seat.key, line: false }) // A new page in the place of an old one.
        seat.line = down
        down(JSON.stringify({ seat: mine }))
        if (seat.isIn) down('{"in":true}')
        house.evening.receive({ from: seat.key, line: true })
        return undefined
      }
      if (seat.line === down) house.evening.receive({ from: seat.key, m: message })
      return undefined
    })
    const socketToPage = takeOver(req, socket, {
      onText: up,
      onEnd() {
        clearTimeout(late)
        if (seat?.line !== down) return
        seat.line = null
        if (!closed) house.evening.receive({ from: seat.key, line: false })
      },
    })
    const late = setTimeout(() => { if (seat === null) socketToPage.end() }, HELLO_MS)
    open.add(socketToPage)
  }

  const open = new Set()
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://here').pathname
    const file = req.method === 'GET' ? site.get(path) : null
    res.writeHead(file ? 200 : 404, { ...siteHeaders(path), 'Cache-Control': 'no-store', ...(file ? { 'Content-Type': file.type } : {}) })
    res.end(file?.bytes)
  })
  server.on('upgrade', (req, socket) => {
    const mine = `http://127.0.0.1:${server.address().port}`
    if (req.url !== '/line' || req.headers.origin !== mine || !req.headers['sec-websocket-key']) return void socket.destroy()
    meet(req, socket)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')

  // Somebody opens the door a little after each knock.
  const knocks = new Map()
  const doorman = setInterval(() => {
    for (const { id } of house.evening.state().knocks) {
      if (!knocks.has(id)) knocks.set(id, performance.now() + knock * 1_000)
      else if (performance.now() >= knocks.get(id)) house.evening.letIn(id)
    }
  }, 50)

  // Real time, a step at a time. `until` says when it's enough.
  async function idle(until) {
    atHome = house.now()
    from = performance.now()
    while (!closed && !until()) {
      await new Promise(resolve => setTimeout(resolve, 30))
      house.wait(Math.max(1, Math.min(500, performance.now() - from - (house.now() - atHome))))
    }
  }

  async function evening() {
    const someone = () => house.evening.state().guests.some(({ playerId }) => playerId)
    for (let n = 0; !closed; n++) {
      await idle(someone)
      const until = performance.now() + (n === 0 ? pauseMs / 2 : pauseMs)
      await idle(() => performance.now() > until)
      if (closed || !someone()) continue
      const id = games[n % games.length]
      report(`Playing ${id}`)
      atHome = house.now()
      from = performance.now()
      await house.play(id)
    }
  }
  const playing = (play ? evening() : idle(() => false)).catch(error => { if (!closed) throw error })

  return {
    url: `http://127.0.0.1:${server.address().port}/#${link}`,
    house,
    // Nothing gets through for so long. Then all of it comes, or with `hangUp` everybody has to come again.
    cut(ms, { hangUp = false } = {}) {
      cutUntil = performance.now() + ms
      if (hangUp) for (const one of open) one.end()
    },
    async close() {
      closed = true
      clearInterval(doorman)
      for (const one of open) one.end()
      await playing
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    },
  }
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const { values } = parseArgs({
    options: Object.fromEntries(Object.entries({ game: 'splash', home: '3', delay: '220', jitter: '60', knock: '3', port: '0' })
      .map(([name, value]) => [name, { type: 'string', default: value }])),
  })
  const practice = await startPractice({
    games: values.game.split(','), home: Number(values.home), delay: Number(values.delay), jitter: Number(values.jitter), knock: Number(values.knock),
    port: Number(values.port), report: text => console.log(text),
  })
  console.log(`The guest's page, on this computer only:\n${practice.url}`)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => practice.close().then(() => process.exit(0)))
}
