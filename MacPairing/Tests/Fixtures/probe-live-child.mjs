// Synthetic test fixture wrapping the REAL favoritesOperator() from favorites-operator.mjs
// over the real stdin/stdout duplex pipe with in-memory launcher/frontend listeners (never
// binding ports 8753..8756) and a loopback control endpoint (127.0.0.1:0) so Swift tests can
// drive signed TV browser events (focus, pulse, choose Jellyfin, probeHandoff) and advance
// the virtual clock to trigger real recovery warnings without sleeping 10+ seconds.
import { createServer as createHttpServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { generateKeyPairSync, sign } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { favoritesOperator } from '../../../favorites-operator.mjs'
import { APPROVED_VERSION } from '../../../jellyfin-operator.mjs'
import { supervisedJournal } from '../../../journal.mjs'

const timeout = setTimeout(() => process.exit(1), 60_000)
timeout.unref()

let timeOffset = 0
const currentTime = () => Date.now() + timeOffset
let launcherHandler = null
let frontendHandler = null
let schedulers = new Set()
let nextTimerId = 1

function makeFakeListener() {
  const server = new EventEmitter()
  server.listening = false
  server.listen = (_port, _address, done) => { server.listening = true; done?.() }
  server.close = done => { server.listening = false; done?.() }
  server.closeAllConnections = () => {}
  return server
}

const frontendServer = makeFakeListener()
const launcherServer = makeFakeListener()

const host = process.env.NAME + ':8754'
const origin = 'https://' + host
const tvAddress = process.env.TV
const localAddress = process.env.LOCAL

async function invokeHandler(handler, { method = 'GET', url = '/', body = null, headers = {}, remote = tvAddress }) {
  const req = new PassThrough()
  req.method = method
  req.url = url
  req.socket = { encrypted: true, remoteAddress: remote }
  req.headers = { host, ...headers }
  if (body != null) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body)
    req.headers.origin = origin
    req.headers['content-type'] = 'application/json'
    req.end(payload)
  } else {
    req.end()
  }
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.writeHead = code => { res.statusCode = code }
  let out = ''
  const finished = new Promise(resolve => res.once('finish', resolve))
  res.end = chunk => {
    if (chunk) out += chunk.toString('utf8')
    res.emit('finish')
  }
  await handler(req, res)
  await finished
  return { status: res.statusCode, body: out }
}

// Active signed TV browser page state
let pageKey = null
let pageId = null
let pageChallenge = null
let pageActive = false

function signEvent(challenge, eventName) {
  return sign(
    'sha256',
    Buffer.from(JSON.stringify([origin, pageId, challenge, eventName])),
    { key: pageKey.privateKey, dsaEncoding: 'ieee-p1363' }
  ).toString('base64')
}

async function tvOpenLauncher() {
  if (!launcherHandler) return { ok: false, reason: 'no-launcher' }
  pageKey = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pub = pageKey.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const beginRes = await invokeHandler(launcherHandler, { method: 'POST', url: '/begin', body: 'null' })
  if (beginRes.status !== 200) return { ok: false, reason: 'begin-' + beginRes.status }
  const start = JSON.parse(beginRes.body)
  pageId = start.id
  pageChallenge = start.challenge
  pageActive = false
  const focusRes = await invokeHandler(launcherHandler, {
    method: 'POST',
    url: '/event',
    body: ['focus', pub, signEvent(pageChallenge, 'focus')]
  })
  if (focusRes.status !== 200) return { ok: false, reason: 'focus-' + focusRes.status }
  const focused = JSON.parse(focusRes.body)
  pageChallenge = focused.challenge
  return { ok: true, state: focused.state }
}

async function tvPulse() {
  if (!launcherHandler || !pageKey || !pageChallenge) return { ok: false, reason: 'no-page' }
  const res = await invokeHandler(launcherHandler, {
    method: 'POST',
    url: '/event',
    body: ['pulse', null, signEvent(pageChallenge, 'pulse')]
  })
  if (res.status !== 200) return { ok: false, reason: 'pulse-' + res.status }
  const reply = JSON.parse(res.body)
  if (reply.challenge) pageChallenge = reply.challenge
  if (reply.state === 'active') pageActive = true
  return { ok: true, reply }
}

async function tvChooseJellyfin(fetchIndex = true) {
  if (!launcherHandler || !pageKey || !pageChallenge) return { ok: false, reason: 'no-page' }
  const res = await invokeHandler(launcherHandler, {
    method: 'POST',
    url: '/event',
    body: ['Jellyfin', null, signEvent(pageChallenge, 'Jellyfin')]
  })
  if (res.status !== 200) return { ok: false, reason: 'choose-' + res.status }
  const reply = JSON.parse(res.body)
  pageActive = false
  pageChallenge = null
  if (fetchIndex && frontendHandler) {
    // Emit the synthetic GET /web/index.html request on frontendServer so favorites-operator's
    // observeIndex(res) hook sees the 200 finish and transitions to confirmingJellyfin.
    const req = new PassThrough()
    req.method = 'GET'
    req.url = '/web/index.html'
    req.socket = { remoteAddress: tvAddress }
    req.headers = { host: localAddress + ':8753' }
    req.end()
    const fRes = new EventEmitter()
    fRes.statusCode = 200
    frontendServer.emit('request', req, fRes)
    fRes.emit('finish')
    tickAll()
  }
  return { ok: true, reply }
}

function tickAll() {
  for (const fn of [...schedulers]) {
    try { fn() } catch {}
  }
}

const ctrlServer = createHttpServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c.toString('utf8') })
  req.on('end', async () => {
    let parsed = {}
    if (body) { try { parsed = JSON.parse(body) } catch {} }
    let result = { ok: false }
    try {
      if (req.url === '/tv-open-launcher') {
        result = await tvOpenLauncher()
      } else if (req.url === '/tv-pulse') {
        result = await tvPulse()
      } else if (req.url === '/tv-choose-jellyfin') {
        result = await tvChooseJellyfin(parsed.fetchIndex !== false)
      } else if (req.url === '/advance-clock') {
        timeOffset += Number(parsed.ms || 0)
        tickAll()
        result = { ok: true, now: currentTime() }
      } else if (req.url === '/tick') {
        tickAll()
        result = { ok: true }
      }
    } catch (err) {
      result = { ok: false, error: String(err?.message || err) }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result))
  })
})

await new Promise(resolve => ctrlServer.listen(0, '127.0.0.1', resolve))
const ctrlPort = ctrlServer.address().port
if (process.env.PROBE_CTRL_FILE) {
  writeFileSync(process.env.PROBE_CTRL_FILE, String(ctrlPort), { mode: 0o600 })
}

const operatorIn = new PassThrough()
const tappedOut = new PassThrough()
tappedOut.pipe(process.stdout)

let outBuf = ''
tappedOut.on('data', chunk => {
  outBuf += chunk.toString('utf8')
  let nl
  while ((nl = outBuf.indexOf('\n')) !== -1) {
    const frame = outBuf.slice(0, nl)
    outBuf = outBuf.slice(nl + 1)
    if (!frame.startsWith('O')) continue
    try {
      const msg = JSON.parse(frame.slice(1))
      if (msg.state === 'waiting') {
        void (async () => {
          await tvOpenLauncher()
          tickAll()
        })()
      } else if (msg.state === 'matchSaved') {
        void (async () => {
          timeOffset += 500
          await tvPulse()
          timeOffset += 500
          await tvPulse()
          tickAll()
        })()
      }
    } catch {}
  }
})

const operator = favoritesOperator({
  env: process.env,
  unattended: true,
  input: operatorIn,
  output: tappedOut,
  openJournal: binding => supervisedJournal(process.env.HOME, binding),
  fetchVersion: () => APPROVED_VERSION,
  quickConnectEnabled: () => true,
  readTLS: () => ({}),
  now: () => currentTime(),
  schedule: (fn, ms) => {
    schedulers.add(fn)
    const id = nextTimerId++
    const real = setInterval(fn, Math.min(25, ms || 25))
    real.unref()
    return { fn, real, id }
  },
  cancel: handle => {
    if (!handle) return
    schedulers.delete(handle.fn)
    clearInterval(handle.real)
  },
  createFrontend: () => {
    frontendHandler = true
    return frontendServer
  },
  createLauncher: (_tls, serve) => {
    launcherHandler = serve
    return launcherServer
  }
})

let inBuf = ''
process.stdin.on('data', chunk => {
  operatorIn.write(chunk)
  inBuf += chunk.toString('utf8')
  let nl
  while ((nl = inBuf.indexOf('\n')) !== -1) {
    const frame = inBuf.slice(0, nl)
    inBuf = inBuf.slice(nl + 1)
    if (!frame.startsWith('O')) continue
    try {
      const msg = JSON.parse(frame.slice(1))
      if (msg.probe === 'handoff') {
        setTimeout(() => {
          void (async () => {
            timeOffset += 500
            await tvPulse()
            tickAll()
          })()
        }, 20)
      }
    } catch {}
  }
})
process.stdin.on('end', () => operatorIn.end())

process.once('SIGINT', operator.stop)
process.once('SIGTERM', operator.stop)
process.once('SIGHUP', operator.stop)

const code = await operator.done
ctrlServer.close()
ctrlServer.closeAllConnections?.()
process.exitCode = code
