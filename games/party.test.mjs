import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { test } from 'node:test'
import { closeServer } from '../lan-tls.mjs'
import { loadContent } from './content.mjs'
import { GAME_SECURITY_HEADERS } from './http.mjs'
import { createPartyServer } from './party.mjs'
import { encodeQR } from './qr.mjs'
import { createRoom } from './room.mjs'
import { createRoomHub } from './stream.mjs'
import { mulberry32 } from './test-helpers.mjs'

const content = loadContent()

function makePartyAssets() {
  const assets = new Map([
    ['/', { type: 'text/html; charset=utf-8', bytes: Buffer.from('<!doctype html><title>Party</title>') }],
    ['/screen/screen.js', { type: 'text/javascript; charset=utf-8', bytes: Buffer.from('console.log("screen")') }],
    ['/screen/screen.css', { type: 'text/css; charset=utf-8', bytes: Buffer.from('body{}') }],
  ])
  for (const [key, svg] of content.art) {
    assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes: Buffer.from(svg, 'utf8') })
  }
  return assets
}

function sendHttp(port, path, { method = 'GET', host, origin, body, headers = {} } = {}) {
  const hostHeader = host ?? `127.0.0.1:${port}`
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  const reqHeaders = { Host: hostHeader, ...headers }
  if (origin !== undefined) reqHeaders.Origin = origin
  if (bytes !== undefined) {
    reqHeaders['Content-Type'] = 'application/json'
    reqHeaders['Content-Length'] = String(bytes.length)
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: reqHeaders }, res => {
      const parts = []
      res.on('data', chunk => parts.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8')
        const ct = res.headers['content-type'] ?? ''
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text,
          data: ct.startsWith('application/json') && text ? JSON.parse(text) : null,
        })
      })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

function openSSE(port, { host } = {}) {
  const hostHeader = host ?? `127.0.0.1:${port}`
  const events = []
  let buffer = ''
  const waiters = []

  const notify = () => {
    while (waiters.length > 0) {
      const w = waiters[0]
      if (w.predicate(events)) {
        waiters.shift()
        w.resolve(events)
      } else {
        break
      }
    }
  }

  let responseRef = null
  const req = httpRequest({ host: '127.0.0.1', port, path: '/stream', method: 'GET', headers: { Host: hostHeader } })
  const ready = new Promise((resolve, reject) => {
    req.on('error', reject)
    req.on('response', res => {
      responseRef = res
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buffer += chunk
        let idx
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          let event = null
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) dataLines.push(line.slice(6))
          }
          if (event) {
            events.push({ event, data: JSON.parse(dataLines.join('\n')) })
            notify()
          }
        }
      })
      resolve(res)
    })
  })
  req.end()

  return {
    req,
    ready,
    events,
    waitFor(predicate, timeoutMs = 2_000) {
      if (predicate(events)) return Promise.resolve(events)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE waitFor timeout')), timeoutMs)
        waiters.push({
          predicate,
          resolve: val => {
            clearTimeout(timer)
            resolve(val)
          },
        })
      })
    },
    close() {
      req.destroy()
      responseRef?.destroy()
    },
  }
}

test('party screen refuses non-loopback bind synchronously', () => {
  const hub = createRoomHub({ autoTimer: false })
  for (const badHost of ['0.0.0.0', '192.0.2.10', '::', 'localhost', '']) {
    assert.throws(
      () => createPartyServer({ hub, assets: makePartyAssets(), host: badHost }),
      { message: 'party-non-loopback-bind' },
    )
  }
})

test('party screen enforces Host, Origin, security headers, fixed assets, reload safety, and POST /key end', async t => {
  let time = 1_000
  const random = mulberry32(99)
  const room = createRoom({ now: time, random, packs: content.packs })
  const code = room.getState().code
  const meta = {
    address: 'https://games.example.test:8756/',
    code,
    qr: encodeQR(`https://games.example.test:8756/#${code}`),
  }
  let closedCount = 0
  const hub = createRoomHub({
    room,
    roomMeta: meta,
    now: () => time,
    random,
    autoTimer: false,
    sseHeaders: GAME_SECURITY_HEADERS,
    onRoomClosed: () => { closedCount++ },
  })

  const sockets = new Set()
  const reports = []
  let played = {} // What the room says was played last, for /went.
  const server = createPartyServer({
    hub: { ...hub, getRoom: () => { const now = hub.getRoom(); return now && { ...now, getState: () => ({ ...now.getState(), ...played }) } } },
    assets: makePartyAssets(),
    sockets,
    report: line => reports.push(line),
  })
  server.listen({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  t.after(() => closeServer(server, sockets))
  const port = server.address().port

  // Serves /, /screen/*, /art/* with exact security headers for both 127.0.0.1:P and localhost:P.
  const rootRes = await sendHttp(port, '/')
  assert.equal(rootRes.status, 200)
  for (const [k, v] of Object.entries(GAME_SECURITY_HEADERS)) {
    assert.equal(rootRes.headers[k.toLowerCase()], v, k)
  }
  assert.equal(rootRes.headers['access-control-allow-origin'], undefined)
  assert.equal((await sendHttp(port, '/screen/screen.js', { host: `localhost:${port}` })).status, 200)
  assert.equal((await sendHttp(port, '/screen/screen.css')).status, 200)
  assert.equal((await sendHttp(port, '/art/dog.svg')).status, 200)
  assert.equal((await sendHttp(port, '/screen/party.html')).status, 404)
  assert.equal((await sendHttp(port, '/api/session', { method: 'POST', origin: `http://127.0.0.1:${port}`, body: {} })).status, 404)

  // Refuses wrong Host.
  assert.equal((await sendHttp(port, '/', { host: 'evil.example:8757' })).status, 421)
  assert.equal((await sendHttp(port, '/', { host: '127.0.0.1:8757' })).status, 421)
  assert.equal((await sendHttp(port, '/', { host: 'localhost' })).status, 421)

  // Refuses POST /key with missing, null, or mismatched Origin.
  assert.equal((await sendHttp(port, '/key', { method: 'POST', body: { key: 'end' } })).status, 403)
  assert.equal((await sendHttp(port, '/key', { method: 'POST', origin: 'null', body: { key: 'end' } })).status, 403)
  assert.equal((await sendHttp(port, '/key', { method: 'POST', origin: `https://127.0.0.1:${port}`, body: { key: 'end' } })).status, 403)
  assert.equal((await sendHttp(port, '/key', { method: 'POST', host: `localhost:${port}`, origin: `http://127.0.0.1:${port}`, body: { key: 'end' } })).status, 403)
  assert.equal((await sendHttp(port, '/key', { method: 'POST', origin: `http://127.0.0.1:${port}`, body: { key: 'other' } })).status, 400)

  // How a game went: four whole numbers from this page, and only when there was a game.
  const ownOrigin = `http://127.0.0.1:${port}`
  const wentWith = (body, headers = { origin: ownOrigin }) => sendHttp(port, '/went', { method: 'POST', ...headers, body }).then(res => res.status)
  assert.equal(await wentWith([100, 17, 18, 0]), 400)
  played = { lastResult: { game: 'bowling' } }
  assert.equal(await wentWith([100, 17, 18, 0], {}), 403)
  assert.equal(await wentWith([100, 17, 'Ana', 0]), 400)
  assert.equal(await wentWith([100, 17, 18, 0]), 200)
  assert.equal((await sendHttp(port, '/went')).status, 405)
  // Its numbers are of the game that was on when it began to say them, even if the next one starts before they're all here.
  const slow = httpRequest({ host: '127.0.0.1', port, path: '/went', method: 'POST', headers: { Host: `127.0.0.1:${port}`, Origin: ownOrigin, 'Content-Type': 'application/json', 'Content-Length': '14' } })
  await new Promise(resolve => setTimeout(resolve, 3_050)) // Once a game: went.mjs.
  slow.write('[100,')
  await new Promise(resolve => setTimeout(resolve, 100))
  played = { game: { kind: 'draw' } }
  slow.end('17,18,0] ')
  const [slowly] = await once(slow, 'response')
  slowly.resume()
  assert.equal(slowly.statusCode, 200)
  assert.equal(reports.filter(line => line.startsWith('gamesTvWent:draw')).length, 0)
  assert.deepEqual(reports.filter(line => line.startsWith('gamesTvWent')), Array(2).fill('gamesTvWent:bowling:frames=100:median=17:p95=18:light=0'))
  played = {}

  // Open stream, receive room + state.
  const s1 = openSSE(port)
  t.after(() => s1.close())
  const res1 = await s1.ready
  assert.equal(res1.statusCode, 200)
  await s1.waitFor(ev => ev.length >= 2)
  assert.equal(s1.events[0].event, 'room')
  assert.deepEqual(s1.events[0].data, meta)
  assert.equal(s1.events[1].event, 'state')
  assert.equal(s1.events[1].data.status, 'lobby')

  // Reloading the screen (new stream) replaces old stream and NEVER ends the game!
  const s1Ended = once(res1, 'end')
  const s2 = openSSE(port, { host: `localhost:${port}` })
  t.after(() => s2.close())
  await s2.ready
  await s2.waitFor(ev => ev.length >= 2)
  await s1Ended
  assert.equal(closedCount, 0)
  assert.equal(hub.getRoom().getState().status, 'lobby')

  // POST /key {"key":"end"} with exact Origin closes the room and sends closed state to screen.
  const endRes = await sendHttp(port, '/key', {
    method: 'POST',
    host: `localhost:${port}`,
    origin: `http://localhost:${port}`,
    body: { key: 'end' },
  })
  assert.equal(endRes.status, 200)
  assert.equal(endRes.data.closed, true)
  assert.equal(closedCount, 1)
  await s2.waitFor(ev => ev.some(e => e.event === 'state' && e.data.status === 'closed'))
})
