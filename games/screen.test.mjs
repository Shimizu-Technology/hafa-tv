import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { createConnection, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { loadContent } from './content.mjs'
import { GAME_SECURITY_HEADERS, hashToken } from './http.mjs'
import { encodeQR } from './qr.mjs'
import { createGames } from './registry.mjs'
import { NOBODY_MS, createRoom } from './room.mjs'
import {
  ATTEMPT_MATCH_TIMEOUT_MS,
  COMPARISON_WINDOW_MS,
  END_GAME_SIGNAL,
  MAX_SCREEN_BODY_BYTES,
  SIGN_IN_WINDOW_MS,
  SILENCE_LIMIT_MS,
  STAGE_MARKS,
  TAKE_OVER_SIGNAL,
  buildScreenSignals,
  createScreenServer,
  createTvScreenController,
} from './screen.mjs'
import { validateTLS } from '../lan-tls.mjs'
import { DEFAULT_PUBLIC_DIR, DEFAULT_SCREEN_DIR, startGames } from './server.mjs'
import { createRoomHub } from './stream.mjs'
import { openBrowser } from './test-browser.mjs'
import { mulberry32 } from './test-helpers.mjs'

const content = loadContent()
const LOOPBACK_IFACE = process.platform === 'darwin' ? 'lo0' : 'lo'
const ORIGIN = new URL('https://games.example.test:8757')
const TV_IP = '192.0.2.10'
const OTHER_IP = '192.0.2.20'
const ATTEMPT_1 = '11111111111111111111111111111111'
const ATTEMPT_2 = '22222222222222222222222222222222'
const ATTEMPT_UNKNOWN = '99999999999999999999999999999999'

function makeAssets() {
  const assets = new Map([
    ['/', { type: 'text/html; charset=utf-8', bytes: Buffer.from('<!doctype html><title>TV</title>') }],
    ['/screen/screen.js', { type: 'text/javascript; charset=utf-8', bytes: Buffer.from('window.__s=1') }],
    ['/screen/tv.js', { type: 'text/javascript; charset=utf-8', bytes: Buffer.from('window.__t=1') }],
    ['/screen/screen.css', { type: 'text/css; charset=utf-8', bytes: Buffer.from('body{}') }],
  ])
  for (const [key, svg] of content.art) {
    assets.set(`/art/${key}.svg`, { type: 'image/svg+xml; charset=utf-8', bytes: Buffer.from(svg, 'utf8') })
  }
  return assets
}

function makeSigner(originStr = ORIGIN.origin) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  return {
    pub,
    signPacket(id, challenge, event) {
      const msg = Buffer.from(JSON.stringify([originStr, id, challenge, event]))
      const sig = sign('sha256', msg, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')
      return [event, event === 'focus' ? pub : null, sig]
    },
    comparisonFor(id) {
      return createHash('sha256').update(JSON.stringify([originStr, id, pub])).digest('hex').slice(0, 12)
    },
  }
}

function makeHarness({ allowedPeer = peer => peer.startsWith('192.0.2.') && peer !== '192.0.2.1', packs = content.packs, howToMs, readPhoto, screenPhoto, played, report, show } = {}) {
  let time = 10_000
  const random = mulberry32(42)
  const sentToDaemon = []
  let keySeq = 0
  let controller

  const hub = createRoomHub({
    room: null,
    roomMeta: null,
    now: () => time,
    random,
    autoTimer: false,
    sseHeaders: GAME_SECURITY_HEADERS,
    onRoomClosed: reason => controller.handleRoomClosed(reason),
  })

  controller = createTvScreenController({
    hub: { ...hub, ...(screenPhoto && { screenPhoto }), ...(played && { getRoom: () => { const room = hub.getRoom(); return room && { ...room, getState: () => ({ ...room.getState(), ...played() }) } } }) },
    ...(report && { report }),
    readPhoto,
    show,
    getOrigin: () => ORIGIN,
    allowedPeer,
    assets: makeAssets(),
    games: createGames({ packs: new Map(packs.map(pack => [pack.id, pack])) }),
    createRoomForAttempt: () => {
      const room = createRoom({ now: time, random, packs, avatars: content.avatars, howToMs })
      const code = room.getState().code
      return {
        room,
        meta: {
          address: 'https://games.example.test:8756/',
          code,
          qr: encodeQR(`https://games.example.test:8756/#${code}`),
        },
      }
    },
    sendDaemon: (type, attempt) => {
      sentToDaemon.push({ type, attempt, at: time })
      return true
    },
    now: () => time,
    nextStreamKey: () => String(++keySeq).padStart(32, 'a'),
    autoTimer: false,
  })

  async function call(path, opts = {}) {
    const {
      method = 'GET',
      peer = TV_IP,
      encrypted = true,
      host = ORIGIN.host,
      body,
      rawBody,
      onRead, // Before its body is all here.
      headers = {},
    } = opts
    const origin = Object.hasOwn(opts, 'origin') ? opts.origin : (method === 'POST' ? ORIGIN.origin : undefined)
    const bodyBuf = rawBody !== undefined
      ? Buffer.from(rawBody)
      : body !== undefined
        ? Buffer.from(JSON.stringify(body), 'utf8')
        : null
    const req = Readable.from(bodyBuf ? (async function* () { onRead?.(); yield bodyBuf })() : [])
    req.method = method
    req.url = path
    req.complete = true
    req.headers = {}
    if (host !== undefined) req.headers.host = host
    if (origin !== undefined) req.headers.origin = origin
    if (bodyBuf !== null && !('content-type' in headers)) req.headers['content-type'] = 'application/json'
    if (bodyBuf !== null && !('content-length' in headers)) req.headers['content-length'] = String(bodyBuf.length)
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) delete req.headers[k.toLowerCase()]
      else req.headers[k.toLowerCase()] = v
    }
    req.socket = {
      remoteAddress: peer,
      encrypted,
      destroyed: false,
      destroy() { this.destroyed = true },
      setTimeout() {},
      setNoDelay() {},
    }
    req.setTimeout = () => {}

    const res = new EventEmitter()
    res.socket = req.socket
    res.destroyed = false
    res.writableEnded = false
    res.statusCode = 200
    const resHeaders = {}
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v }
    res.getHeader = k => resHeaders[k.toLowerCase()]
    res.writeHead = (status, extra = {}) => {
      res.statusCode = status
      for (const [k, v] of Object.entries(extra)) resHeaders[k.toLowerCase()] = v
    }
    res.flushHeaders = () => {}
    const chunks = []
    res.write = chunk => { chunks.push(Buffer.from(chunk)); return true }
    res.end = (chunk, cb) => {
      if (chunk) chunks.push(Buffer.from(chunk))
      res.writableEnded = true
      res.emit('close')
      cb?.()
    }
    res.destroy = () => { res.destroyed = true; res.emit('close') }

    const outcome = await controller(req, res, { peer })
    const getText = () => Buffer.concat(chunks).toString('utf8')
    const text = getText()
    const ct = resHeaders['content-type'] ?? ''
    return {
      status: res.statusCode,
      headers: resHeaders,
      text,
      getText,
      data: ct.startsWith('application/json') && text ? JSON.parse(text) : null,
      outcome,
      res,
      req,
    }
  }

  async function openAndActivate(attemptId = ATTEMPT_1, tv = TV_IP) {
    controller.handleDaemonMessage({ type: 'open', attempt: attemptId, tv })
    const begin = await call('/begin', { method: 'POST', peer: tv, body: null })
    assert.equal(begin.status, 200)
    const signer = makeSigner()
    const focus = await call('/event', {
      method: 'POST',
      peer: tv,
      body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus'),
    })
    assert.equal(focus.status, 200)
    assert.equal(focus.data.state, 'comparing')
    assert.equal(hub.getRoom(), null, 'room must not be created before matched')

    controller.handleDaemonMessage({ type: 'matched', attempt: attemptId })
    assert.ok(hub.getRoom() !== null, 'room must be created at matched')

    const active = await call('/event', {
      method: 'POST',
      peer: tv,
      body: signer.signPacket(begin.data.id, focus.data.challenge, 'pulse'),
    })
    assert.equal(active.status, 200)
    assert.equal(active.data.state, 'active')
    assert.match(active.data.stream, /^[0-9a-f]{32}$/)
    return {
      id: begin.data.id,
      challenge: active.data.challenge,
      streamKey: active.data.stream,
      signer,
    }
  }

  return {
    hub,
    controller,
    sentToDaemon,
    call,
    openAndActivate,
    now: () => time,
    advance(ms) {
      time += ms
      controller.tick()
    },
    advanceClockOnly(ms) {
      time += ms
    },
  }
}

test('5.01 screen walls: no attempt, another address, wrong host, TLS, origin, body limit, second /begin, bad/replayed sig, Vizio Home, old attempt, expired stream key', async () => {
  const h = makeHarness()

  // 1. Nothing answers without an open attempt.
  assert.equal((await h.call('/')).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', body: null })).status, 404)
  assert.equal((await h.call('/stream/' + 'a'.repeat(32))).status, 404)

  // Open attempt for TV_IP -> sends `armed`.
  h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
  assert.deepEqual(h.sentToDaemon.map(m => [m.type, m.attempt]), [['armed', ATTEMPT_1]])

  // 2. Another address on subnet, mini's own address, outside subnet, non-TLS, wrong Host all get 404.
  assert.equal((await h.call('/', { peer: OTHER_IP })).status, 404)
  assert.equal((await h.call('/', { peer: '192.0.2.1' })).status, 404)
  assert.equal((await h.call('/', { peer: '198.51.100.5' })).status, 404)
  assert.equal((await h.call('/', { encrypted: false })).status, 404)
  assert.equal((await h.call('/', { host: 'evil.example:8757' })).status, 404)
  assert.equal((await h.call('/', { host: 'games.example.test' })).status, 404)

  // 3. Matching TV gets assets with exact security headers and no CORS headers.
  const page = await h.call('/')
  assert.equal(page.status, 200)
  for (const [k, v] of Object.entries(GAME_SECURITY_HEADERS)) {
    assert.equal(page.headers[k.toLowerCase()], v, k)
  }
  assert.equal(page.headers['access-control-allow-origin'], undefined)
  assert.equal((await h.call('/screen/screen.js')).status, 200)
  assert.equal((await h.call('/screen/tv.js')).status, 200)
  assert.equal((await h.call('/art/dog.svg')).status, 200)
  assert.equal((await h.call('/key', { method: 'POST', body: { key: 'end' } })).status, 404)

  // 4. Missing, null, or sibling Origin on POST -> 404; cross-site Sec-Fetch-Site -> 404; oversized body (> 512) -> 404.
  assert.equal(MAX_SCREEN_BODY_BYTES, 512)
  assert.equal((await h.call('/begin', { method: 'POST', origin: undefined, body: null })).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', origin: 'null', body: null })).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', origin: 'https://games.example.test:8756', body: null })).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', headers: { 'sec-fetch-site': 'same-site' }, body: null })).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', rawBody: ' '.repeat(513) })).status, 404)
  assert.equal((await h.call('/begin', { method: 'POST', body: {} })).status, 404)

  // 5. Until a page has signed in, a second /begin gets 404.
  const begin1 = await h.call('/begin', { method: 'POST', body: null })
  assert.equal(begin1.status, 200)
  assert.ok(begin1.data.id && begin1.data.challenge)
  const begin2 = await h.call('/begin', { method: 'POST', body: null })
  assert.equal(begin2.status, 404)

  // 6. Altered signature or wrong key fails; valid focus succeeds and emits `shown`.
  const signer = makeSigner()
  const stranger = makeSigner()
  const focusPkt = signer.signPacket(begin1.data.id, begin1.data.challenge, 'focus')
  const alteredSig = stranger.signPacket(begin1.data.id, begin1.data.challenge, 'focus')[2]
  assert.equal((await h.call('/event', { method: 'POST', body: ['focus', focusPkt[1], alteredSig] })).status, 404)
  assert.equal((await h.call('/event', { method: 'POST', rawBody: JSON.stringify(['focus', 'x'.repeat(512), alteredSig]) })).status, 404)

  const focusRes = await h.call('/event', { method: 'POST', body: focusPkt })
  assert.equal(focusRes.status, 200)
  assert.equal(focusRes.data.state, 'comparing')
  assert.equal(focusRes.data.stream, undefined)
  assert.equal(h.hub.getRoom(), null)
  assert.deepEqual(h.sentToDaemon.at(-1), { type: 'shown', attempt: ATTEMPT_1, at: h.now() })

  // 7. Exact-byte repeat of newest focus returns cached reply with no new shown; altered bytes or End game before active get 404.
  const shownBeforeRepeat = h.sentToDaemon.length
  const focusRepeat = await h.call('/event', { method: 'POST', body: focusPkt })
  assert.equal(focusRepeat.status, 200)
  assert.deepEqual(focusRepeat.data, focusRes.data)
  assert.equal(h.sentToDaemon.length, shownBeforeRepeat, 'cached repeat must not emit shown')
  assert.equal((await h.call('/event', { method: 'POST', rawBody: `${JSON.stringify(focusPkt)} ` })).status, 404)
  const earlyEnd = signer.signPacket(begin1.data.id, focusRes.data.challenge, END_GAME_SIGNAL)
  assert.equal((await h.call('/event', { method: 'POST', body: earlyEnd })).status, 404)

  // 8. Matched activates session and creates room; next pulse returns 128-bit stream key.
  h.controller.handleDaemonMessage({ type: 'matched', attempt: ATTEMPT_1 })
  assert.ok(h.hub.getRoom() !== null)
  const pulse1 = signer.signPacket(begin1.data.id, focusRes.data.challenge, 'pulse')
  const activeRes = await h.call('/event', { method: 'POST', body: pulse1 })
  assert.equal(activeRes.status, 200)
  assert.equal(activeRes.data.state, 'active')
  const streamKey = activeRes.data.stream
  assert.match(streamKey, /^[0-9a-f]{32}$/)

  // 9. Older packet (focusPkt) is now a replay (404); exact-byte repeat of newest pulse1 returns cached reply with no shown;
  //    `Vizio Home` is refused BEFORE choice.mjs so session stays alive!
  assert.equal((await h.call('/event', { method: 'POST', body: focusPkt })).status, 404)
  const shownBeforePulseRepeat = h.sentToDaemon.length
  const pulseRepeat = await h.call('/event', { method: 'POST', body: pulse1 })
  assert.equal(pulseRepeat.status, 200)
  assert.deepEqual(pulseRepeat.data, activeRes.data)
  assert.equal(h.sentToDaemon.length, shownBeforePulseRepeat)
  const vizioPkt = signer.signPacket(begin1.data.id, activeRes.data.challenge, 'Vizio Home')
  assert.equal((await h.call('/event', { method: 'POST', body: vizioPkt })).status, 404)
  // Session is STILL alive after refused Vizio Home!
  const movePkt = signer.signPacket(begin1.data.id, activeRes.data.challenge, 'move')
  const moveRes = await h.call('/event', { method: 'POST', body: movePkt })
  assert.equal(moveRes.status, 200)
  assert.equal(moveRes.data.state, 'active')
  assert.equal(moveRes.data.stream, streamKey)
  // Now pulse1 is older than movePkt, so repeating pulse1 is a replay (404)!
  assert.equal((await h.call('/event', { method: 'POST', body: pulse1 })).status, 404)

  // 10. Valid stream key opens SSE stream; wrong key or another peer gets 404.
  assert.equal((await h.call('/stream/' + 'b'.repeat(32))).status, 404)
  assert.equal((await h.call(`/stream/${streamKey}`, { peer: OTHER_IP })).status, 404)
  const streamRes = await h.call(`/stream/${streamKey}`)
  assert.equal(streamRes.status, 200)
  assert.equal(streamRes.outcome.isStream, true)
  assert.match(streamRes.text, /event: room/)
  assert.match(streamRes.text, /event: state/)

  // 11. New `open` replaces old attempt: old session, old stream key, and old attempt messages are dead!
  h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_2, tv: TV_IP })
  assert.equal(h.hub.getRoom(), null)
  assert.equal(streamRes.res.writableEnded, true)
  assert.equal((await h.call(`/stream/${streamKey}`)).status, 404)
  assert.equal(
    (await h.call('/event', { method: 'POST', body: signer.signPacket(begin1.data.id, moveRes.data.challenge, 'pulse') })).status,
    404,
  )
  // No `finish` was sent for replacing an attempt.
  assert.equal(h.sentToDaemon.some(m => m.type === 'finish'), false)
  // `gone` for old attempt ATTEMPT_1 is ignored and leaves ATTEMPT_2 open.
  h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
  assert.equal(h.controller.getAttempt()?.id, ATTEMPT_2)
})

test('a family photo goes only to a TV that is signed in to the running game, and not when that ended while it was read', async () => {
  const path = `/photos/${'7'.repeat(32)}`
  let onRead = () => {}
  let shown = { id: 'a photo', step: 2 }
  const read = []
  const h = makeHarness({
    screenPhoto: () => shown,
    readPhoto: async (id, step) => { read.push([id, step]); onRead(); return Buffer.from('a picture') },
  })
  const status = async opts => (await h.call(path, opts)).status
  assert.equal(await status(), 404) // No game.
  h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
  assert.equal(await status(), 404) // Not signed in.
  const { data } = await h.call('/begin', { method: 'POST', body: null })
  const { signPacket } = makeSigner()
  assert.equal((await h.call('/event', { method: 'POST', body: signPacket(data.id, data.challenge, 'focus') })).data.state, 'comparing')
  assert.equal(await status(), 404) // Signed in, but the TV service hasn't said it's the TV.
  h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
  assert.deepEqual(read, [])

  const tv = await h.openAndActivate(ATTEMPT_2)
  assert.equal(await status(), 200)
  assert.deepEqual(read, [['a photo', 2]])
  assert.equal(await status({ peer: '192.0.2.99' }), 404)
  assert.equal(await status({ method: 'POST', body: null }), 404)
  assert.equal(read.length, 1)

  onRead = () => { shown = null } // The game goes on while the file is read.
  assert.equal(await status(), 404)
  shown = { id: 'a photo', step: 3 }
  onRead = () => h.controller.handleRoomClosed('tv-end-game') // Or it ends.
  assert.equal(await status(), 404)
  onRead = () => {}
  assert.equal(await status(), 404)
  assert.ok(tv.streamKey)
})

test('how a game went: four numbers from the signed-in TV make one line, and nobody else makes any', async () => {
  const lines = []
  let played = { game: { kind: 'bowling' } }
  const h = makeHarness({ report: line => line.startsWith('gamesTvWent') && lines.push(line), played: () => played })
  const numbers = [2964, 17, 18, 0]
  const went = async (key, body = numbers, opts = {}) => (await h.call(`/went/${key}`, { method: 'POST', body, ...opts })).status
  assert.equal(await went('a'.repeat(32)), 404) // No TV.
  const { streamKey } = await h.openAndActivate(ATTEMPT_1)
  assert.equal(await went('b'.repeat(32)), 404)
  assert.equal(await went(streamKey, numbers, { peer: OTHER_IP }), 404)
  assert.equal(await went(streamKey, numbers, { origin: 'https://other.example.test' }), 404)
  assert.equal((await h.call(`/went/${streamKey}`)).status, 404)
  for (const wrong of [null, {}, [1, 2, 3], ['Ana', 1, 2, 3], [1, 2, 3, 9], [1, 2, 3, 4, 'x'.repeat(200)]]) assert.equal(await went(streamKey, wrong), 404)
  assert.deepEqual(lines, [])
  assert.equal(await went(streamKey), 200)
  assert.equal(await went(streamKey), 404) // Once a game.
  assert.deepEqual(lines, ['gamesTvWent:bowling:frames=2964:median=17:p95=18:light=0'])
  played = {}
  // The numbers are of the game that was on when the TV began to say them.
  const next = makeHarness({ report: line => line.startsWith('gamesTvWent') && lines.push(line), played: () => played })
  const nextKey = (await next.openAndActivate(ATTEMPT_1)).streamKey
  played = { game: { kind: 'bowling' } }
  assert.equal((await next.call(`/went/${nextKey}`, { method: 'POST', body: numbers, onRead: () => { played = { game: { kind: 'draw' } } } })).status, 200)
  assert.equal(lines.at(-1), 'gamesTvWent:bowling:frames=2964:median=17:p95=18:light=0')
  played = {}
  // It never ends anything.
  assert.equal((await h.call(`/stream/${streamKey}`)).status, 200)
})

test('the video of a game: only the signed-in TV gets its offer, answers it and says how it goes, and a server that draws none says so', async () => {
  const heard = []
  const show = { offer: () => ({ n: 1, sdp: 'an offer' }), answer: (body, tv) => { heard.push(['answer', body, tv]); return body?.n === 1 }, said: body => { heard.push(['said', body]); return body?.round === 1 } }
  const h = makeHarness({ show })
  const post = async (what, key, body, opts = {}) => (await h.call(`/video/${key}/${what}`, { method: 'POST', body, ...opts })).status
  assert.equal((await h.call(`/video/${'a'.repeat(32)}/offer`)).status, 404) // No TV.
  const { streamKey } = await h.openAndActivate(ATTEMPT_1)
  const offer = await h.call(`/video/${streamKey}/offer`)
  assert.deepEqual([offer.status, offer.data], [200, { n: 1, sdp: 'an offer' }])
  for (const [key, opts] of [['b'.repeat(32), {}], [streamKey, { peer: OTHER_IP }], [streamKey, { headers: { 'sec-fetch-site': 'cross-site' } }]]) assert.equal((await h.call(`/video/${key}/offer`, opts)).status, 404)
  for (const what of ['answer', 'said']) {
    const body = { n: 1, round: 1 }
    assert.equal(await post(what, 'b'.repeat(32), body), 404)
    assert.equal(await post(what, streamKey, body, { peer: OTHER_IP }), 404)
    assert.equal(await post(what, streamKey, body, { origin: 'https://other.example.test' }), 404)
    assert.equal((await h.call(`/video/${streamKey}/${what}`)).status, 404)
  }
  assert.deepEqual(heard, [])
  assert.equal(await post('answer', streamKey, { n: 1, sdp: 'mine' }), 200)
  assert.equal(await post('said', streamKey, { round: 1, delay: 200 }), 200)
  assert.deepEqual(heard, [['answer', { n: 1, sdp: 'mine' }, TV_IP], ['said', { round: 1, delay: 200 }]])
  assert.equal(await post('answer', streamKey, { n: 2 }), 404)
  assert.equal(await post('said', streamKey, { round: 1, word: 'x'.repeat(400) }), 404)
  assert.equal((await h.call('/')).headers['content-security-policy'].includes('media-src blob:'), true)
  assert.equal((await h.call(`/stream/${streamKey}`)).status, 200) // None of it ends anything.

  const without = makeHarness(), { streamKey: key } = await without.openAndActivate(ATTEMPT_1)
  assert.deepEqual((await without.call(`/video/${key}/offer`)).data, { off: true })
  for (const what of ['answer', 'said']) assert.equal((await without.call(`/video/${key}/${what}`, { method: 'POST', body: { n: 1, round: 1 } })).status, 404)
  assert.equal((await without.call('/')).headers['content-security-policy'].includes('media-src'), false)
})

const begins = (h, opts = {}) => h.call('/begin', { method: 'POST', body: null, ...opts })
const says = (h, body, opts = {}) => h.call('/event', { method: 'POST', body, ...opts })

test('the TV that loads its page again goes on with the key it signed in with, as often as it likes', async () => {
  const h = makeHarness()
  const tv = await h.openAndActivate()
  const room = h.hub.getRoom()
  let challenge = tv.challenge
  let streamKey = tv.streamKey
  for (let time = 1; time <= 3; time++) {
    h.advance(3_000)
    const told = h.sentToDaemon.length
    const again = await begins(h)
    assert.deepEqual(again.data, { id: tv.id, challenge, again: true }, 'and no stream key')
    assert.equal(h.sentToDaemon.length, told, 'asking is no proof, so the TV service hears nothing')
    const pulse = await says(h, tv.signer.signPacket(tv.id, challenge, 'pulse'))
    assert.equal(pulse.data.state, 'active')
    assert.equal(h.sentToDaemon.at(-1).type, 'shown')

    // The stream is its own from now on. When the answer gets lost, the same packet gets the same answer.
    const packet = tv.signer.signPacket(tv.id, pulse.data.challenge, TAKE_OVER_SIGNAL)
    const taken = await says(h, packet)
    assert.match(taken.data.stream, /^[0-9a-f]{32}$/)
    assert.notEqual(taken.data.stream, streamKey)
    assert.deepEqual((await says(h, packet)).data, taken.data)
    assert.equal((await h.call(`/stream/${streamKey}`)).status, 404, 'the page before it')
    for (let open = 1; open <= 2; open++) assert.equal((await h.call(`/stream/${taken.data.stream}`)).status, 200)
    const beat = await says(h, tv.signer.signPacket(tv.id, taken.data.challenge, 'pulse'))
    assert.equal(beat.data.stream, taken.data.stream, 'and stays so')
    assert.equal(h.hub.getRoom(), room)
    challenge = beat.data.challenge
    streamKey = taken.data.stream
  }

  // After End game: the way back to the photos goes on too.
  const end = await says(h, tv.signer.signPacket(tv.id, challenge, END_GAME_SIGNAL))
  const closing = await begins(h)
  assert.equal(closing.data.challenge, end.data.challenge)
  assert.equal((await says(h, tv.signer.signPacket(tv.id, closing.data.challenge, 'pulse'))).data.closing, true)

  // And when that's over nothing is there for it, nor in the next game, where its key is nobody's.
  h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
  assert.equal((await begins(h)).status, 404)
  h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_2, tv: TV_IP })
  const next = await begins(h)
  assert.equal(next.data.again, undefined)
  assert.notEqual(next.data.id, tv.id)
  assert.equal((await says(h, tv.signer.signPacket(next.data.id, next.data.challenge, 'pulse'))).status, 404)
})

test('while the TV loads its page again nobody else takes its place, hears its stream or presses its buttons', async () => {
  const h = makeHarness()
  const tv = await h.openAndActivate()
  const room = h.hub.getRoom()
  const oldPulse = tv.signer.signPacket(tv.id, tv.challenge, 'pulse')
  const { challenge } = (await says(h, oldPulse)).data
  const told = h.sentToDaemon.length
  const stranger = makeSigner()

  // From another address, or from another site in the TV's own browser, there's nothing.
  assert.equal((await begins(h, { peer: OTHER_IP })).status, 404)
  assert.equal((await begins(h, { origin: 'https://games.example.test:8756' })).status, 404)
  assert.equal((await begins(h, { headers: { 'sec-fetch-site': 'same-site' } })).status, 404)
  assert.equal((await begins(h, { body: { again: true } })).status, 404)

  // Somebody who has taken over the TV's address, asks first and asks often gets an answer that's no use to them.
  for (let time = 0; time < 5; time++) {
    const { data } = await begins(h)
    assert.deepEqual(data, { id: tv.id, challenge, again: true })
    for (const event of ['focus', 'pulse', 'move', TAKE_OVER_SIGNAL, END_GAME_SIGNAL, 'Start match', 'Vizio Home']) {
      const [name, key, signature] = stranger.signPacket(data.id, data.challenge, event)
      assert.equal((await says(h, [name, key, signature])).status, 404, event)
      assert.equal((await says(h, [name, stranger.pub, signature])).status, 404, `${event} with a key`)
      assert.equal((await says(h, [name, tv.signer.pub, signature])).status, 404, `${event} with the TV's key`)
    }
  }
  assert.equal((await says(h, tv.signer.signPacket(tv.id, tv.challenge, 'pulse'))).status, 404, 'an old challenge')
  assert.equal((await says(h, tv.signer.signPacket('another', challenge, 'pulse'))).status, 404, 'another session')
  assert.equal((await h.call(`/stream/${tv.id.slice(0, 32)}`)).status, 404)
  assert.equal(h.sentToDaemon.length, told)
  assert.equal(h.hub.getRoom(), room)

  // None of it was in the TV's way.
  const { data } = await begins(h)
  assert.equal((await says(h, tv.signer.signPacket(tv.id, data.challenge, 'pulse'))).data.stream, tv.streamKey)

  // Nor does asking keep a game going that the TV has left.
  for (let time = 0; time < 8; time++) {
    h.advance(1_000)
    assert.equal((await begins(h)).status, 200)
  }
  h.advance(1_000)
  assert.equal((await begins(h)).status, 404)
  assert.equal(h.hub.getRoom(), null)
})

test('before the TV service knows the TV, only the page that signed in first can be loaded again', async () => {
  const h = makeHarness()
  h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
  const { data: start } = await begins(h)
  assert.equal((await begins(h)).status, 404, 'nobody has signed in, so there is nobody to be again')
  const tv = makeSigner()
  const focus = await says(h, tv.signPacket(start.id, start.challenge, 'focus'))
  const { data: again } = await begins(h)
  assert.deepEqual(again, { id: start.id, challenge: focus.data.challenge, again: true })
  assert.equal((await says(h, makeSigner().signPacket(again.id, again.challenge, 'focus'))).status, 404)
  assert.equal((await says(h, tv.signPacket(again.id, again.challenge, 'pulse'))).data.state, 'comparing')
})

test('lost-answer retry cache: exact newest bytes return cached reply with no shown, no new challenge, no effect, and no silence refresh', async () => {
  // A. Repeating newest `move` does not emit shown, does not issue a new challenge, and does not extend 9 s silence or 10-min idle.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const movePkt = sess.signer.signPacket(sess.id, sess.challenge, 'move')
    const rawMove = JSON.stringify(movePkt)
    const first = await h.call('/event', { method: 'POST', rawBody: rawMove })
    assert.equal(first.status, 200)
    const shownCountAfterFirst = h.sentToDaemon.filter(m => m.type === 'shown').length

    // Repeat exact bytes 5 s later -> returns identical JSON, NO shown, NO silence refresh.
    h.advance(5_000)
    const repeat1 = await h.call('/event', { method: 'POST', rawBody: rawMove })
    assert.equal(repeat1.status, 200)
    assert.deepEqual(repeat1.data, first.data)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'shown').length, shownCountAfterFirst)

    // Repeat with altered whitespace -> 404 (not exact same bytes).
    assert.equal((await h.call('/event', { method: 'POST', rawBody: ` ${rawMove}` })).status, 404)

    // 4 more seconds (total 9 s since first accepted move, only 4 s since cached repeat) -> session MUST expire!
    h.advance(4_000)
    assert.equal(h.controller.getAttempt(), null)
    assert.equal((await h.call('/event', { method: 'POST', rawBody: rawMove })).status, 404)
  }

  // B. Repeating newest `End game` returns cached closing reply with no duplicate finish or shown.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const endPkt = sess.signer.signPacket(sess.id, sess.challenge, END_GAME_SIGNAL)
    const rawEnd = JSON.stringify(endPkt)
    const r1 = await h.call('/event', { method: 'POST', rawBody: rawEnd })
    assert.equal(r1.status, 200)
    assert.equal(r1.data.closing, true)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
    const shownAfterEnd = h.sentToDaemon.filter(m => m.type === 'shown').length

    h.advance(500)
    const r2 = await h.call('/event', { method: 'POST', rawBody: rawEnd })
    assert.equal(r2.status, 200)
    assert.deepEqual(r2.data, r1.data)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'shown').length, shownAfterEnd)

    // Advancing to a new pulse replaces the cache, so repeating rawEnd now returns 404!
    const nextPulse = sess.signer.signPacket(sess.id, r1.data.challenge, 'pulse')
    const r3 = await h.call('/event', { method: 'POST', body: nextPulse })
    assert.equal(r3.status, 200)
    assert.equal(r3.data.closing, true)
    assert.equal((await h.call('/event', { method: 'POST', rawBody: rawEnd })).status, 404)
  }
})

test('5.01 screen deadlines: 25 s match cap, 10 s sign-in cap, 15 s comparison cap, and shown at 8.9 s vs 9.1 s', async () => {
  // A. `matched` never arriving -> dropped at exact 25 s after `open` even while page keeps beating.
  {
    const h = makeHarness()
    h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
    h.advance(11_000) // page loads late at +11 s
    const begin = await h.call('/begin', { method: 'POST', body: null })
    assert.equal(begin.status, 200)
    const signer = makeSigner()
    h.advance(1_000) // +12 s: focus -> comparison window goes to +27 s, but 25 s open cap wins!
    let res = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus') })
    assert.equal(res.status, 200)

    // Keep beating every 4 s until 24.9 s -> still open.
    for (const step of [4_000, 4_000, 4_000, 900]) {
      h.advance(step)
      res = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, res.data.challenge, 'pulse') })
      assert.equal(res.status, 200)
    }
    assert.equal(h.now(), 10_000 + ATTEMPT_MATCH_TIMEOUT_MS - 100)
    // At 25.0 s -> dropped!
    h.advance(100)
    assert.equal(h.controller.getAttempt(), null)
    assert.equal(
      (await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, res.data.challenge, 'pulse') })).status,
      404,
    )
    // Late `matched` is ignored.
    h.controller.handleDaemonMessage({ type: 'matched', attempt: ATTEMPT_1 })
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.sentToDaemon.some(m => m.type === 'finish'), false)
  }

  // B. 10 s sign-in window from /begin.
  {
    const h = makeHarness()
    h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
    const begin = await h.call('/begin', { method: 'POST', body: null })
    assert.equal(begin.status, 200)
    h.advance(SIGN_IN_WINDOW_MS)
    const signer = makeSigner()
    assert.equal(
      (await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus') })).status,
      404,
    )
    assert.equal(h.controller.getAttempt(), null)
  }

  // C. 15 s comparison window after focus (before 25 s open cap).
  {
    const h = makeHarness()
    h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
    const begin = await h.call('/begin', { method: 'POST', body: null })
    const signer = makeSigner()
    let res = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus') })
    assert.equal(res.status, 200)
    h.advance(5_000)
    res = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, res.data.challenge, 'pulse') })
    assert.equal(res.status, 200)
    h.advance(5_000)
    res = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, res.data.challenge, 'pulse') })
    assert.equal(res.status, 200)
    h.advance(COMPARISON_WINDOW_MS - 10_000)
    assert.equal(h.controller.getAttempt(), null)
  }

  // D. `shown` at 8.9 s stays alive; 9.1 s silence closes the room and sends NO `finish`!
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const streamRes = await h.call(`/stream/${sess.streamKey}`)
    assert.equal(streamRes.status, 200)

    // 8.9 s silent -> still alive, pulse succeeds and sends `shown`!
    h.advance(SILENCE_LIMIT_MS - 100)
    assert.ok(h.hub.getRoom() !== null)
    const at89 = await h.call('/event', {
      method: 'POST',
      body: sess.signer.signPacket(sess.id, sess.challenge, 'pulse'),
    })
    assert.equal(at89.status, 200)
    assert.equal(at89.data.state, 'active')
    assert.equal(h.sentToDaemon.at(-1).type, 'shown')

    // 9.1 s silent -> room closes immediately, stream ends with closed state, stream key dead, NO `finish`!
    h.advance(SILENCE_LIMIT_MS + 100)
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.controller.getAttempt(), null)
    assert.equal(streamRes.res.writableEnded, true)
    assert.match(streamRes.getText(), /"status":"closed"/)
    assert.equal((await h.call(`/stream/${sess.streamKey}`)).status, 404)
    assert.equal(
      (await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, at89.data.challenge, 'pulse') })).status,
      404,
    )
    assert.equal(h.sentToDaemon.some(m => m.type === 'finish'), false)
  }
})

test('5.02 endings: End game sends finish and keeps beating 500 ms until gone; 10-min idle sends finish; move resets idle; gone sends no finish', async () => {
  // A. Back -> End game (signed `End game`): closes room, sends shown + finish, keeps accepting signed pulses with closing:true until gone.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const streamRes = await h.call(`/stream/${sess.streamKey}`)
    assert.equal(streamRes.status, 200)

    const endRes = await h.call('/event', {
      method: 'POST',
      body: sess.signer.signPacket(sess.id, sess.challenge, END_GAME_SIGNAL),
    })
    assert.equal(endRes.status, 200)
    assert.equal(endRes.data.state, 'active')
    assert.equal(endRes.data.closing, true)
    assert.equal(endRes.data.stream, undefined)
    assert.equal(h.hub.getRoom(), null)
    assert.equal(streamRes.res.writableEnded, true)
    assert.match(streamRes.getText(), /"status":"closed"/)
    // Old stream key is dead immediately.
    assert.equal((await h.call(`/stream/${sess.streamKey}`)).status, 404)
    // Daemon got `shown` then `finish`.
    const tail = h.sentToDaemon.slice(-2)
    assert.deepEqual(tail.map(m => m.type), ['shown', 'finish'])

    // Page keeps beating every 500 ms until `gone`, refreshing `shown` without sending a second `finish`.
    let nextChallenge = endRes.data.challenge
    for (let i = 0; i < 4; i++) {
      h.advance(500)
      const beat = await h.call('/event', {
        method: 'POST',
        body: sess.signer.signPacket(sess.id, nextChallenge, 'pulse'),
      })
      assert.equal(beat.status, 200)
      assert.equal(beat.data.closing, true)
      assert.equal(beat.data.stream, undefined)
      nextChallenge = beat.data.challenge
    }
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
    assert.equal(h.sentToDaemon.at(-1).type, 'shown')

    // Daemon sends `gone` -> session ends, next pulse gets 404.
    h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
    assert.equal(h.controller.getAttempt(), null)
    assert.equal(
      (await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, nextChallenge, 'pulse') })).status,
      404,
    )
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
  }

  // B. 10 idle minutes sends `finish`; signed `move` resets the 10-min idle timer; pulses keep going until `gone`.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    let ch = sess.challenge

    // Keep session alive with `pulse` for 8 minutes, then send one `move` at +8 min.
    for (let elapsed = 0; elapsed < 8 * 60_000; elapsed += 5_000) {
      h.advance(5_000)
      const event = elapsed + 5_000 === 8 * 60_000 ? 'move' : 'pulse'
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, event) })
      assert.equal(r.status, 200)
      assert.equal(r.data.closing, undefined)
      ch = r.data.challenge
    }
    // 9 more minutes (total 17 min since start, 9 min since `move`) -> still open!
    for (let elapsed = 0; elapsed < 9 * 60_000; elapsed += 5_000) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      assert.equal(r.status, 200)
      assert.equal(r.data.closing, undefined)
      ch = r.data.challenge
    }
    assert.ok(h.hub.getRoom() !== null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 0)

    // 1 more minute (10 min since `move`) -> room closes with idle-timeout and sends `finish`!
    for (let elapsed = 0; elapsed < 60_000; elapsed += 5_000) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      assert.equal(r.status, 200)
      ch = r.data.challenge
      if (elapsed + 5_000 === 60_000) {
        assert.equal(r.data.closing, true)
      }
    }
    assert.equal(NOBODY_MS, 10 * 60_000)
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)

    // Subsequent 500 ms pulse keeps refreshing `shown` with `closing: true`.
    h.advance(500)
    const afterIdle = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
    assert.equal(afterIdle.status, 200)
    assert.equal(afterIdle.data.closing, true)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
  }

  // C. `gone` during active play closes room, ends streams, sends NO `finish`.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const streamRes = await h.call(`/stream/${sess.streamKey}`)
    assert.equal(streamRes.status, 200)
    h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
    assert.equal(h.hub.getRoom(), null)
    assert.equal(streamRes.res.writableEnded, true)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 0)
  }

  // D. All players away for > 60 s in TV mode does NOT close room (only 10-min idle does).
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    let ch = sess.challenge
    const code = h.hub.getRoom().getState().code
    const tok = hashToken('away-player')
    assert.equal(h.hub.join(tok, code, 'avatar-01').ok, true)
    // Advance 90 s (join timeout 10s + away 10s + 70s all-away) while TV keeps beating.
    for (let i = 0; i < 18; i++) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      assert.equal(r.status, 200)
      ch = r.data.challenge
    }
    assert.ok(h.hub.getRoom() !== null, 'TV room stays open until 10-min idle even if players are away > 60 s')
    assert.equal(h.hub.getRoom().getState().players[0].away, true)
  }

  // E. Direct non-finish room close while attempt is still live never sends `finish`.
  {
    const h = makeHarness()
    await h.openAndActivate()
    h.hub.closeRoom('unexpected-close')
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 0)
  }

  // F. Phone request noticing 10-min idle after >= 9 s of TV silence must NOT send `finish`;
  //    phone request noticing 10-min idle at 8.9 s of TV silence DOES send `finish`.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    let ch = sess.challenge
    for (let elapsed = 0; elapsed < NOBODY_MS - 5_000; elapsed += 5_000) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      assert.equal(r.status, 200)
      ch = r.data.challenge
    }
    // Advance clock 9.5 s without running screen.tick(): both 10-min room idle and 9 s TV silence are due.
    h.advanceClockOnly(SILENCE_LIMIT_MS + 500)
    // A phone request on port 8756 notices the room's idle timeout first.
    const view = h.hub.sessionView(hashToken('phone-noticing-idle'))
    assert.deepEqual(view, { open: false })
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.controller.getAttempt(), null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 0, 'must not send finish after 9 s TV silence')
  }
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    let ch = sess.challenge
    for (let elapsed = 0; elapsed < NOBODY_MS - 5_000; elapsed += 5_000) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      assert.equal(r.status, 200)
      ch = r.data.challenge
    }
    // Advance clock 8.9 s (room idle IS due at +5 s, TV silence is only 8.9 s < 9 s) without running screen.tick().
    h.advanceClockOnly(SILENCE_LIMIT_MS - 100)
    const view = h.hub.sessionView(hashToken('phone-noticing-idle-live'))
    assert.deepEqual(view, { open: false })
    assert.equal(h.hub.getRoom(), null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1, 'should send finish when TV is still live at 8.9 s')
  }
})

test('two causes at once, late messages, and socket cut at every lifecycle step', async () => {
  // 1. Two causes at once: 10-min idle already due + End game in the same instant -> exactly ONE finish.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    let ch = sess.challenge
    for (let elapsed = 0; elapsed < NOBODY_MS - 5_000; elapsed += 5_000) {
      h.advance(5_000)
      const r = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, 'pulse') })
      ch = r.data.challenge
    }
    h.advance(5_000) // idle-timeout fires right here!
    const endRes = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, ch, END_GAME_SIGNAL) })
    assert.equal(endRes.status, 200)
    assert.equal(endRes.data.closing, true)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
  }

  // 2. Two causes at once: `gone` followed immediately by End game -> 404, ZERO finish.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
    const endRes = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, sess.challenge, END_GAME_SIGNAL) })
    assert.equal(endRes.status, 404)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 0)
  }

  // 3. Two causes at once: End game followed immediately by `gone` -> ONE finish, session ends cleanly.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const endRes = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, sess.challenge, END_GAME_SIGNAL) })
    assert.equal(endRes.status, 200)
    h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_1 })
    assert.equal(h.controller.getAttempt(), null)
    assert.equal(h.sentToDaemon.filter(m => m.type === 'finish').length, 1)
  }

  // 4. Late / duplicate / unknown attempt messages are silently ignored.
  {
    const h = makeHarness()
    const sess = await h.openAndActivate()
    const roomBefore = h.hub.getRoom()
    h.controller.handleDaemonMessage({ type: 'matched', attempt: ATTEMPT_UNKNOWN })
    h.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_UNKNOWN })
    h.controller.handleDaemonMessage({ type: 'matched', attempt: ATTEMPT_1 }) // duplicate matched
    assert.equal(h.hub.getRoom(), roomBefore)
    const p = await h.call('/event', { method: 'POST', body: sess.signer.signPacket(sess.id, sess.challenge, 'pulse') })
    assert.equal(p.status, 200)
  }

  // 5. Socket cut at every step ends attempt & closes room, never sends `finish`.
  for (const cutStep of ['after-open', 'after-begin', 'after-focus', 'after-matched', 'after-finish']) {
    const h = makeHarness()
    h.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: TV_IP })
    let begin, focus, active
    if (cutStep !== 'after-open') {
      begin = await h.call('/begin', { method: 'POST', body: null })
    }
    const signer = makeSigner()
    if (cutStep !== 'after-open' && cutStep !== 'after-begin') {
      focus = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus') })
    }
    if (cutStep === 'after-matched' || cutStep === 'after-finish') {
      h.controller.handleDaemonMessage({ type: 'matched', attempt: ATTEMPT_1 })
      active = await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, focus.data.challenge, 'pulse') })
    }
    if (cutStep === 'after-finish') {
      await h.call('/event', { method: 'POST', body: signer.signPacket(begin.data.id, active.data.challenge, END_GAME_SIGNAL) })
    }

    const finishesBeforeCut = h.sentToDaemon.filter(m => m.type === 'finish').length
    h.controller.handleDaemonDisconnect()
    assert.equal(h.controller.getAttempt(), null, `attempt cleared on disconnect at ${cutStep}`)
    assert.equal(h.hub.getRoom(), null, `room closed on disconnect at ${cutStep}`)
    assert.equal(
      h.sentToDaemon.filter(m => m.type === 'finish').length,
      finishesBeforeCut,
      `socket cut never sends finish (${cutStep})`,
    )
    assert.equal((await h.call('/')).status, 404, `8757 stops answering after disconnect at ${cutStep}`)
  }
})

// --- Real HTTPS + Unix socket integration with startGames({ screen: 'tv' }) ---

let tmpRoot, tlsDir, sockDir, publicDir, screenDir

function makeTempTLS(dir, hostName) {
  mkdirSync(dir, { mode: 0o750 })
  chmodSync(dir, 0o750)
  const config = join(dir, 'openssl.cnf')
  writeFileSync(
    config,
    `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${hostName}\n[ext]\nsubjectAltName=DNS:${hostName}\n`,
  )
  execFileSync('openssl', [
    'req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1',
    '-out', join(dir, 'cert.pem'),
    '-keyout', join(dir, 'key.pem'),
  ], { stdio: 'ignore' })
  const identity = join(dir, 'identity.pem')
  writeFileSync(identity, Buffer.concat([readFileSync(join(dir, 'cert.pem')), readFileSync(join(dir, 'key.pem'))]))
  chmodSync(identity, 0o640)
}

before(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'hs-'))
  tlsDir = join(tmpRoot, 'l')
  sockDir = join(tmpRoot, 's')
  makeTempTLS(tlsDir, 'games.example.test')
  mkdirSync(sockDir, { mode: 0o750 })
  chmodSync(sockDir, 0o750)

  publicDir = join(tmpRoot, 'public')
  mkdirSync(publicDir)
  writeFileSync(join(publicDir, 'index.html'), '<!doctype html><title>Guest</title>')
  writeFileSync(join(publicDir, 'app.js'), '')
  writeFileSync(join(publicDir, 'app.css'), '')

  screenDir = join(tmpRoot, 'screen')
  mkdirSync(screenDir)
  writeFileSync(join(screenDir, 'tv.html'), '<!doctype html><title>TV Screen</title>')
  writeFileSync(join(screenDir, 'screen.js'), 'window.__screen=true')
  writeFileSync(join(screenDir, 'tv.js'), 'window.__tv=true')
  writeFileSync(join(screenDir, 'screen.css'), 'body{}')
})

after(() => {
  if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function sendHttps(port, originUrl, path, { method = 'GET', body, headers = {} } = {}) {
  const origin = new URL(originUrl)
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
  const reqHeaders = {
    Host: origin.host,
    ...(method === 'POST' ? { Origin: origin.origin } : {}),
    ...(bytes !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } : {}),
    ...headers,
  }
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      rejectUnauthorized: false,
      headers: reqHeaders,
    }, res => {
      const parts = []
      res.on('data', c => parts.push(c))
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

async function waitUntil(pred, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (!pred()) {
    if (Date.now() >= deadline) throw new Error('waitUntil timeout')
    await delay(15)
  }
}

test('startGames in tv mode wires real HTTPS 8757 + guest 8756 + private Unix socket with fake daemon', async t => {
  const sockPath = join(sockDir, 'games.sock')
  const daemonMsgs = []
  let daemonSocket = null
  const daemonSockets = new Set()
  const daemonServer = createNetServer(sock => {
    daemonSockets.add(sock)
    daemonSocket = sock
    let buf = ''
    sock.on('data', chunk => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        daemonMsgs.push(JSON.parse(buf.slice(0, idx)))
        buf = buf.slice(idx + 1)
      }
    })
    sock.on('close', () => {
      daemonSockets.delete(sock)
      if (daemonSocket === sock) daemonSocket = null
    })
    sock.on('error', () => sock.destroy())
  })
  daemonServer.listen(sockPath)
  await once(daemonServer, 'listening')
  chmodSync(sockPath, 0o660)
  t.after(async () => {
    for (const s of daemonSockets) s.destroy()
    await new Promise(resolve => daemonServer.close(resolve))
  })

  // Missing HAFA_GAMES_SOCKET is refused at startup.
  await assert.rejects(
    startGames({
      screen: 'tv',
      name: 'games.example.test',
      interface: LOOPBACK_IFACE,
      tlsDirectory: tlsDir,
      tlsUid: process.geteuid(),
      tlsGid: process.getegid(),
      guestPort: 0,
      screenPort: 0,
    }, { publicDir, screenDir }),
    { message: 'invalid-games-socket' },
  )

  const config = {
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: sockPath,
    guestPort: 0,
    screenPort: 0,
  }
  const games = await startGames(config, {
    publicDir,
    screenDir,
    allowedPeer: peer => peer === '127.0.0.1',
    socketReconnectMs: 25,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  await waitUntil(() => daemonSocket !== null)

  // Before `open`: guest session sees `{ open: false }`, TV screen port refuses TCP before TLS.
  const preGuest = await sendHttps(games.guestPort, games.origin, '/api/session', { method: 'POST' })
  assert.equal(preGuest.status, 200)
  assert.deepEqual(preGuest.data, { open: false })
  await assert.rejects(sendHttps(games.screenPort, games.screenOrigin, '/'))

  // Daemon sends `open` -> game server replies `armed`, TV page can load and sign in.
  daemonSocket.write(`${JSON.stringify({ type: 'open', attempt: ATTEMPT_1, tv: '127.0.0.1' })}\n`)
  await waitUntil(() => daemonMsgs.some(m => m.type === 'armed' && m.attempt === ATTEMPT_1))

  const html = await sendHttps(games.screenPort, games.screenOrigin, '/')
  assert.equal(html.status, 200)
  assert.match(html.text, /TV Screen/)

  const begin = await sendHttps(games.screenPort, games.screenOrigin, '/begin', { method: 'POST', body: null })
  assert.equal(begin.status, 200)
  const signer = makeSigner(games.screenOrigin)
  const focus = await sendHttps(games.screenPort, games.screenOrigin, '/event', {
    method: 'POST',
    body: signer.signPacket(begin.data.id, begin.data.challenge, 'focus'),
  })
  assert.equal(focus.status, 200)
  assert.equal(focus.data.state, 'comparing')
  await waitUntil(() => daemonMsgs.some(m => m.type === 'shown' && m.attempt === ATTEMPT_1))

  // Room still does not exist until `matched`.
  assert.equal(games.hub.getRoom(), null)
  daemonSocket.write(`${JSON.stringify({ type: 'matched', attempt: ATTEMPT_1 })}\n`)
  await waitUntil(() => games.hub.getRoom() !== null)

  // Active pulse returns stream key; guest port now sees open lobby!
  const active = await sendHttps(games.screenPort, games.screenOrigin, '/event', {
    method: 'POST',
    body: signer.signPacket(begin.data.id, focus.data.challenge, 'pulse'),
  })
  assert.equal(active.status, 200)
  assert.equal(active.data.state, 'active')
  assert.match(active.data.stream, /^[0-9a-f]{32}$/)

  const openGuest = await sendHttps(games.guestPort, games.origin, '/api/session', { method: 'POST' })
  assert.equal(openGuest.status, 200)
  assert.equal(openGuest.data.status, 'unjoined')

  // Signed End game closes room and sends `finish`, keeping heartbeats alive until `gone`.
  const endRes = await sendHttps(games.screenPort, games.screenOrigin, '/event', {
    method: 'POST',
    body: signer.signPacket(begin.data.id, active.data.challenge, END_GAME_SIGNAL),
  })
  assert.equal(endRes.status, 200)
  assert.equal(endRes.data.closing, true)
  await waitUntil(() => daemonMsgs.some(m => m.type === 'finish' && m.attempt === ATTEMPT_1))
  assert.equal(games.hub.getRoom(), null)

  // Daemon sends `gone` -> 8757 refuses TCP before TLS again.
  daemonSocket.write(`${JSON.stringify({ type: 'gone', attempt: ATTEMPT_1 })}\n`)
  await waitUntil(() => games.screenController.getAttempt() === null)
  await assert.rejects(sendHttps(games.screenPort, games.screenOrigin, '/'))
  await games.close()
  await waitUntil(() => daemonSocket === null)

  // This computer's own address is how phones come over Tailscale, so the play page is there for it. It's never the TV,
  // not even when the TV service says so.
  const real = await startGames(config, { publicDir, screenDir, socketReconnectMs: 25, watchIntervalMs: 0 })
  t.after(() => real.close())
  await waitUntil(() => daemonSocket !== null)
  daemonMsgs.length = 0
  daemonSocket.write(`${JSON.stringify({ type: 'open', attempt: ATTEMPT_2, tv: '127.0.0.1' })}\n`)
  await waitUntil(() => daemonMsgs.some(m => m.type === 'armed' && m.attempt === ATTEMPT_2))
  assert.equal((await sendHttps(real.guestPort, real.origin, '/')).status, 200)
  await assert.rejects(sendHttps(real.screenPort, real.screenOrigin, '/'))
})

test('8757 refuses no-attempt and non-TV peers before TLS/slots and drops stale sockets from earlier attempts', async t => {
  const pem = readFileSync(join(tlsDir, 'identity.pem'))
  const tls = validateTLS(pem, 'games.example.test')
  const sockets = new Set()
  let secureConnections = 0
  let boundPort = 0
  const server = createScreenServer({
    tls,
    sockets,
    hub: createRoomHub({ autoTimer: false }),
    getOrigin: () => new URL(`https://games.example.test:${boundPort}`),
    allowedPeer: () => true,
    assets: makeAssets(),
    createRoomForAttempt: () => {
      const room = createRoom({ now: performance.now(), random: mulberry32(7), packs: content.packs, avatars: content.avatars })
      const code = room.getState().code
      return { room, meta: { address: 'https://games.example.test:8756/', code, qr: encodeQR(`https://games.example.test:8756/#${code}`) } }
    },
    autoTimer: false,
  })
  server.on('secureConnection', () => { secureConnections += 1 })
  server.listen({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  boundPort = server.address().port
  t.after(async () => {
    server.controller.destroy()
    for (const s of sockets) s.destroy()
    await new Promise(resolve => server.close(resolve))
  })

  // 1. With no attempt open: 20 connections from subnet peer are destroyed immediately before TLS and take 0 slots.
  const noAttemptClose = []
  for (let i = 0; i < 20; i++) {
    const s = createConnection({ host: '127.0.0.1', port: boundPort })
    t.after(() => s.destroy())
    noAttemptClose.push(Promise.race([
      once(s, 'close'),
      delay(1_000).then(() => { throw new Error('expected no-attempt peer rejected before TLS') }),
    ]))
  }
  await Promise.all(noAttemptClose)
  assert.equal(sockets.size, 0)
  assert.equal(secureConnections, 0)

  // 2. With attempt open for a different TV IP: 20 connections from another LAN device are destroyed before TLS and take 0 slots.
  server.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: '192.0.2.99' })
  const wrongPeerClose = []
  for (let i = 0; i < 20; i++) {
    const s = createConnection({ host: '127.0.0.1', port: boundPort })
    t.after(() => s.destroy())
    wrongPeerClose.push(Promise.race([
      once(s, 'close'),
      delay(1_000).then(() => { throw new Error('expected non-TV peer rejected before TLS') }),
    ]))
  }
  await Promise.all(wrongPeerClose)
  assert.equal(sockets.size, 0)
  assert.equal(secureConnections, 0)
  await assert.rejects(sendHttps(boundPort, `https://games.example.test:${boundPort}`, '/'))
  assert.equal(secureConnections, 0)

  // 3. Open attempt for 127.0.0.1 -> TV connects cleanly, then fills all 16 slots.
  server.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_2, tv: '127.0.0.1' })
  const okPage = await sendHttps(boundPort, `https://games.example.test:${boundPort}`, '/')
  assert.equal(okPage.status, 200)
  assert.ok(secureConnections >= 1)

  const held = []
  for (let i = 0; i < 16; i++) {
    const s = createConnection({ host: '127.0.0.1', port: boundPort })
    t.after(() => s.destroy())
    await once(s, 'connect')
    held.push(s)
  }
  await waitUntil(() => sockets.size === 16)

  // 4. New attempt opens for another TV address -> all 16 stale sockets from earlier attempt's address are dropped immediately!
  const closedPromises = held.map(s => Promise.race([
    once(s, 'close'),
    delay(1_000).then(() => { throw new Error('expected stale socket from earlier attempt closed') }),
  ]))
  server.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_1, tv: '192.0.2.99' })
  assert.equal(sockets.size, 0, 'all slots freed synchronously when attempt changes')
  await Promise.all(closedPromises)

  // 5. Reopen for 127.0.0.1 -> all 16 slots are free again, and `gone` drops any open socket immediately.
  server.controller.handleDaemonMessage({ type: 'open', attempt: ATTEMPT_2, tv: '127.0.0.1' })
  const sOpen = createConnection({ host: '127.0.0.1', port: boundPort })
  t.after(() => sOpen.destroy())
  await once(sOpen, 'connect')
  await waitUntil(() => sockets.size === 1)
  const sOpenClosed = Promise.race([
    once(sOpen, 'close'),
    delay(1_000).then(() => { throw new Error('expected socket dropped on gone') }),
  ])
  server.controller.handleDaemonMessage({ type: 'gone', attempt: ATTEMPT_2 })
  assert.equal(sockets.size, 0)
  await sOpenClosed
})

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))

// The TV and the party's screen have the same pictures and each its own line to the server.
test('everything the server sends to a screen is heard on both of its pages', () => {
  const read = name => readFileSync(join(MODULE_DIR, name), 'utf8')
  const found = (name, how) => new Set([...read(name).matchAll(how)].map(([, event]) => event))
  const hears = name => found(name, /es\.addEventListener\('([\w-]+)'/g)
  const [tv, party] = [hears('screen/tv.js'), hears('screen/screen.js')]
  const sent = new Set([
    ...found('stream.mjs', /writeScreenEvent\(\w+, '([\w-]+)'/g), ...found('stream.mjs', /formatSSE\('([\w-]+)'/g),
    ...found('far/evening.mjs', /\btoTv\('([\w-]+)'/g),
    ...found('live/world.mjs', /\bevent: '([\w-]+)'/g),
    ...found('live/world.mjs', /\btv\.send\('([\w-]+)'/g),
  ])
  // Whatever goes out without its name in that place would be missed above: only the line that sends evening.mjs' own.
  assert.equal([...read('stream.mjs').matchAll(/writeScreenEvent\(\w+, (?!')/g)].length, 1)
  assert.equal([...read('far/evening.mjs').matchAll(/\btoTv\((?!')/g)].length, 0)
  for (const event of ['state', 'camera-code', 'drawing', 'scene', 'frame', 'intent', 'mirror', 'replaced', 'guests', 'wave']) assert.ok(sent.has(event), `${event} is found`)

  // The only ones that one of the pages doesn't hear, and why that's right.
  const ONE_PAGE = {
    // The picture somebody's phone sends of itself. Only a signed TV may have it: with a party's screen on a computer
    // the server never keeps one (keepsMirror in server.mjs).
    mirror: 'tv',
    // Two windows of a party's screen on one computer. A second TV page has a new key, and the old page hears from its
    // next signed request that its own is worth nothing any more.
    replaced: 'party',
  }
  const pages = { tv, party }
  const deaf = [...sent].flatMap(event => Object.keys(pages).filter(page => !pages[page].has(event)).map(page => `${page} doesn't hear ${event}`))
  const right = Object.entries(ONE_PAGE).map(([event, page]) => `${page === 'tv' ? 'party' : 'tv'} doesn't hear ${event}`)
  assert.deepEqual(deaf.sort(), right.sort())
  // It isn't only named there: each one is passed on, and what evening.mjs sends to far.js under its own name.
  for (const [page, name] of [['tv', 'screen/tv.js'], ['party', 'screen/screen.js']]) {
    const handlers = new Map([...read(name).matchAll(/es\.addEventListener\('([\w-]+)', function \(\w*\) \{\n([\s\S]*?)\n {4,6}\}\)/g)].map(([, event, body]) => [event, body]))
    assert.deepEqual([...handlers.keys()].sort(), [...pages[page]].sort(), `every one in ${name} is a function of its own`)
    for (const [event, body] of handlers) assert.match(body, /\w\(/, `${page}: ${event}`)
    for (const event of ['guests', 'wave']) assert.ok(handlers.get(event).includes(`renderer.far('${event}', safeParseJson(ev.data))`), `${page}: ${event}`)
  }
  // And neither waits for something that never comes.
  assert.deepEqual([...tv, ...party].filter(event => !sent.has(event)), [])
  assert.match(read('server.mjs'), /keepsMirror: isTv/)
})

test('tv.js and tv.html follow old TV browser ES5/CSP rules, share screen.js drawing code, and export key helpers', () => {
  const tvJs = readFileSync(join(MODULE_DIR, 'screen/tv.js'), 'utf8')
  const tvHtml = readFileSync(join(MODULE_DIR, 'screen/tv.html'), 'utf8')
  const screenJs = readFileSync(join(MODULE_DIR, 'screen/screen.js'), 'utf8')
  const screenCss = readFileSync(join(MODULE_DIR, 'screen/screen.css'), 'utf8')

  for (const [label, src] of [['tv.js', tvJs], ['screen.js', screenJs], ['far.js', readFileSync(join(MODULE_DIR, 'screen/far.js'), 'utf8')]]) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, `${label} must not inject HTML`)
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    assert.doesNotMatch(stripped, /\b(?:const|let|class|async|await)\b/, `${label} must stay ES5`)
    assert.doesNotMatch(stripped, /=>/, `${label} must not use arrow functions`)
    assert.doesNotMatch(stripped, /`/, `${label} must not use template literals`)
  }

  // tv.html loads shared screen.js then tv.js, no inline scripts/styles.
  assert.match(tvHtml, /<script src="\/screen\/screen\.js" defer><\/script>/)
  assert.match(tvHtml, /<script src="\/screen\/tv\.js" defer><\/script>/)
  assert.doesNotMatch(tvHtml, /<style\b/)
  assert.doesNotMatch(tvHtml, /<script(?![^>]*\bsrc=)/)
  assert.match(tvHtml, /data-mode="tv"/)

  // tv.js never duplicates canvas/drawing code; delegates to HafaGameScreen.createScreenRenderer.
  assert.match(tvJs, /createScreenRenderer/)
  assert.doesNotMatch(tvJs, /getContext\s*\(\s*['"]2d['"]\s*\)/)
  assert.doesNotMatch(tvJs, /Vizio Home/)

  // CSS rules stay TV-safe (no flex gap, inset, position: fixed).
  const cssNoComments = screenCss.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])(?:row-|column-)?gap\s*:/)
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])inset\s*:/)
  assert.doesNotMatch(cssNoComments, /position\s*:\s*fixed/)

  // Evaluate tv.js pure exports.
  const ctx = { module: { exports: {} }, console, Date, Math, Number, Array, Object, JSON, RegExp }
  ctx.exports = ctx.module.exports
  vm.runInNewContext(tvJs, ctx)
  const Tv = ctx.HafaTvScreen
  assert.equal(Tv.COMPARE_BEAT_MS, 500)
  assert.equal(Tv.ACTIVE_BEAT_MS, 2000)
  assert.equal(Tv.CLOSING_BEAT_MS, 500)
  assert.equal(Tv.RETRY_DELAY_MS, 500)
  assert.equal(Tv.SILENCE_TIMEOUT_MS, 9000)
  assert.equal(Tv.CLOSED_FALLBACK_MS, 10000)
  assert.equal(Tv.MODAL_AUTO_CLOSE_MS, 15000)
  assert.equal(Tv.END_GAME_SIGNAL, 'End game')
  assert.equal(Tv.GAME_OVER_HOME_TEXT, 'The games are over. Press Home on the remote.')
  assert.equal(Tv.isBackKey({ key: 'Escape', keyCode: 27 }), true)
  assert.equal(Tv.isBackKey({ key: 'GoBack', keyCode: 461 }), true)
  assert.equal(Tv.isBackKey({ key: 'Backspace', keyCode: 8 }), true)
  assert.equal(Tv.isBackKey({ key: 'Enter', keyCode: 13 }), false)
  assert.equal(Tv.beatIntervalMs(false, false), 500)
  assert.equal(Tv.beatIntervalMs(true, false), 2000)
  assert.equal(Tv.beatIntervalMs(true, true), 500)
})

test('tv.js retries failed signed requests with exact same bytes after 500 ms, ends immediately on 404, and reopens silent stream after 9 s', async () => {
  const tvJs = readFileSync(join(MODULE_DIR, 'screen/tv.js'), 'utf8')

  function bootTvDom({ fetchImpl, sound }) {
    let clock = 0
    let timerId = 0
    const timers = new Map()
    const eventSources = []
    let terminal = null
    let lastView = null

    const els = new Map([
      ['stage', { getAttribute: k => (k === 'data-mode' ? 'tv' : null) }],
      ['screen-root', {}],
      ['header-context', {}],
      ['round-pill', { hidden: true }],
      ['reconnect-banner', { hidden: true }],
      ['end-modal', { hidden: true }],
      ['round-bar', { hidden: true }],
      ...['modal-keep-btn', 'modal-another-btn', 'modal-photos-btn', 'bar-photos-btn', 'bar-another-btn', 'bar-sound-btn', 'bar-skip-btn', 'switch-modal', 'switch-play-btn', 'switch-keep-btn']
        .map(id => [id, { className: '', hidden: false, addEventListener() {} }]),
    ])

    class FakeEventSource {
      constructor(url) {
        this.url = url
        this.closed = false
        this.listeners = new Map()
        this.onerror = null
        eventSources.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }
      emit(type, data) {
        for (const fn of this.listeners.get(type) ?? []) {
          fn({ data: typeof data === 'string' ? data : JSON.stringify(data) })
        }
      }
      close() {
        this.closed = true
      }
    }

    const ctx = {
      console, Date, Math, Number, Array, Object, JSON, RegExp, Error, Uint8Array, TextEncoder,
      btoa: s => Buffer.from(s, 'latin1').toString('base64'),
      location: { origin: 'https://games.example.test:8757' },
      isSecureContext: true,
      crypto: {
        subtle: {
          generateKey: async () => ({
            privateKey: { extractable: false },
            publicKey: {},
          }),
          exportKey: async () => new Uint8Array([1, 2, 3, 4]).buffer,
          sign: async (_alg, _key, data) => new Uint8Array([data.length & 255, 7, 8, 9]).buffer,
        },
      },
      fetch: fetchImpl,
      EventSource: FakeEventSource,
      document: {
        hidden: false,
        getElementById: id => els.get(id) ?? null,
        addEventListener() {},
      },
      addEventListener() {},
      setTimeout: (fn, ms) => {
        const id = ++timerId
        timers.set(id, { at: clock + Math.max(0, ms || 0), fn })
        return id
      },
      clearTimeout: id => {
        timers.delete(id)
      },
      HafaSound: sound,
      HafaGameScreen: {
        reconnectDelay: n => [1000, 2000, 4000][Math.min(n, 2)],
        createScreenRenderer: () => ({
          render() {},
          setRoomInfo() {},
          setView(v) { lastView = v },
          getView() { return lastView },
          setTerminalMessage(title, sub) { terminal = { title, sub } },
          applyDrawingSnapshot() {},
          applyDrawingBatch() {},
          applyDrawingClear() {},
          liveMirror() {},
          far() {},
        }),
      },
    }
    ctx.window = ctx
    vm.runInNewContext(tvJs, ctx)

    async function flushMicrotasks() {
      for (let i = 0; i < 40; i++) await Promise.resolve()
    }

    async function advance(ms) {
      const target = clock + ms
      while (true) {
        let nextId = null
        let nextAt = Infinity
        for (const [id, entry] of timers) {
          if (entry.at <= target && entry.at < nextAt) {
            nextAt = entry.at
            nextId = id
          }
        }
        if (nextId === null) break
        const entry = timers.get(nextId)
        timers.delete(nextId)
        clock = entry.at
        entry.fn()
        await flushMicrotasks()
      }
      clock = target
      await flushMicrotasks()
    }

    return {
      els,
      eventSources,
      advance,
      flushMicrotasks,
      getTerminal: () => terminal,
    }
  }

  // A. Network failures retry exact same signed bytes every 500 ms and recover; silent SSE stream closes at 9 s, shows Reconnecting..., and reopens!
  {
    const streamKey = '0123456789abcdef0123456789abcdef'
    const requests = []
    let failNextEventCount = 0
    let holdNext = 0
    const held = []
    let challengeSeq = 0
    const env = bootTvDom({
      fetchImpl: async (path, init) => {
        requests.push({ path, body: init.body })
        if (path === '/begin') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ id: 's1', challenge: 'c0' }) }
        }
        if (failNextEventCount > 0) {
          failNextEventCount -= 1
          throw new Error('ECONNRESET')
        }
        if (holdNext > 0) {
          holdNext -= 1
          await new Promise(resolve => held.push(resolve))
        }
        challengeSeq += 1
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            state: 'active',
            challenge: `c${challengeSeq}`,
            stream: streamKey,
          }),
        }
      },
    })
    await env.flushMicrotasks()
    assert.equal(env.eventSources.length, 1)
    assert.equal(env.eventSources[0].url, `/stream/${streamKey}`)

    // Make the next 2 /event attempts fail with network errors -> retries exact same raw body after 500 ms and recovers!
    failNextEventCount = 2
    const countBefore = requests.length
    await env.advance(2_000) // triggers pulse -> fails #1
    assert.equal(requests.length, countBefore + 1)
    const failedBody = requests.at(-1).body
    assert.equal(env.getTerminal(), null, 'single network failure must not end game')

    await env.advance(500) // retry #1 -> fails #2 with EXACT same bytes
    assert.equal(requests.length, countBefore + 2)
    assert.equal(requests.at(-1).body, failedBody)
    assert.equal(env.getTerminal(), null)

    await env.advance(500) // retry #2 -> succeeds with EXACT same bytes!
    assert.equal(requests.length, countBefore + 3)
    assert.equal(requests.at(-1).body, failedBody)
    assert.equal(env.getTerminal(), null)

    // No answer at all: the same bytes go out again, and whichever answer comes first counts. One that's only slow is as good.
    for (const first of [true, false]) {
      env.eventSources[0].emit('beat', {})
      holdNext = 2
      const before = requests.length
      await env.advance(2_000)
      await env.advance(2_499)
      assert.equal(requests.length, before + 1)
      await env.advance(1)
      assert.equal(requests.length, before + 2)
      assert.equal(requests.at(-1).body, requests.at(-2).body)
      held.splice(0)[first ? 0 : 1]()
      await env.flushMicrotasks()
      await env.advance(2_000)
      assert.equal(requests.length, before + 3, 'and the next one is on its way')
      assert.equal(env.getTerminal(), null)
    }

    // Meanwhile, keep the SSE stream completely silent while /event beats succeed.
    // At 9 s from opening the stream, stream #0 must be closed, Reconnecting... shown, and stream #1 opened 1 s later!
    env.eventSources[0].emit('beat', {})
    assert.equal(env.els.get('reconnect-banner').hidden, true)
    await env.advance(8_900)
    assert.equal(env.eventSources[0].closed, false)
    assert.equal(env.els.get('reconnect-banner').hidden, true)

    await env.advance(100) // 9.0 s silent on stream -> closed + Reconnecting... visible!
    assert.equal(env.eventSources[0].closed, true)
    assert.equal(env.els.get('reconnect-banner').hidden, false)
    assert.equal(env.eventSources.length, 1)

    await env.advance(1_000) // 1 s backoff -> reopens stream #1!
    assert.equal(env.eventSources.length, 2)
    assert.equal(env.eventSources[1].url, `/stream/${streamKey}`)
    // Receiving state on reopened stream hides Reconnecting...
    env.eventSources[1].emit('state', { viewer: 'tv', status: 'lobby', code: 'BCDF', players: [] })
    assert.equal(env.els.get('reconnect-banner').hidden, true)
    assert.equal(env.getTerminal(), null)
  }

  // A2. A demo may say how early the sound is. The family goes on with the same page, and has the page's own number again.
  {
    const said = [{ demo: true, early: 120 }, { demo: true, early: 120 }, { demo: true }, { demo: true, early: 90 }, {}, {}], heard = [], quiet = []
    const sound = { early: 40, hush: yes => quiet.push(yes) }
    const env = bootTvDom({
      sound,
      fetchImpl: async path => {
        if (path === '/begin') return { ok: true, status: 200, text: async () => JSON.stringify({ id: 's1', challenge: 'c0' }) }
        return { ok: true, status: 200, text: async () => JSON.stringify({ state: 'active', challenge: `c${heard.length}`, stream: '0123456789abcdef0123456789abcdef', ...said[heard.length] }) }
      },
    })
    await env.flushMicrotasks()
    for (let i = 0; i < said.length; i++) { heard.push(sound.early); await env.advance(2_000) }
    assert.deepEqual(heard, [120, 120, 40, 90, 40, 40])
  }

  // B. HTTP 404 on /event ends the game immediately (does not retry for 9 s).
  {
    let eventCalls = 0
    const env = bootTvDom({
      fetchImpl: async path => {
        if (path === '/begin') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ id: 's2', challenge: 'c0' }) }
        }
        eventCalls += 1
        return { ok: false, status: 404, text: async () => '' }
      },
    })
    await env.flushMicrotasks()
    assert.equal(eventCalls, 1)
    assert.equal(env.getTerminal()?.title, 'This page can’t go on. Press Home on the remote.')
    await env.advance(2_000)
    assert.equal(eventCalls, 1, '404 must stop immediately without retrying')
  }

  // C. A page that was playing and is refused stops for good. It says that the games are over only when it was told.
  for (const isTold of [true, false]) {
    let calls = 0
    let isOver = false
    const env = bootTvDom({
      fetchImpl: async path => {
        calls += 1
        if (isOver) return { ok: false, status: 404, text: async () => '' }
        const reply = path === '/begin' ? { id: 's3', challenge: 'c0' } : { state: 'active', challenge: `c${calls}`, stream: 'ab'.repeat(16) }
        return { ok: true, status: 200, text: async () => JSON.stringify(reply) }
      },
    })
    await env.flushMicrotasks()
    isOver = true
    if (isTold) env.eventSources[0].emit('state', { viewer: 'tv', status: 'closed' })
    else env.eventSources[0].onerror() // Its next try is on its way too.
    await env.advance(2_000)
    const before = calls
    assert.equal(env.getTerminal().title, `${isTold ? 'The games are over' : 'This page can’t go on'}. Press Home on the remote.`)
    const streams = env.eventSources.length
    await env.advance(20_000)
    assert.deepEqual([calls, env.eventSources.length], [before, streams])
  }
})

// The TV at 1920 by 1080, still empty. Null when there's no Chrome, and then the test is skipped.
async function openTvPage(t, args = []) {
  const browser = await openBrowser(t, { args: ['--window-size=1920,1080', ...args] })
  if (!browser) {
    t.skip('no Chrome here')
    return null
  }
  const exceptions = []
  browser.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') exceptions.push(params.exceptionDetails?.text || 'exception')
  })
  const page = await browser.page({ width: 1920, height: 1080, url: 'about:blank' })
  await page.send('Runtime.enable')
  return { ...page, exceptions }
}

test('real TV page in headless Chrome at 1920x1080 signs in, shows Starting then lobby, Back goes to the photos -> 500 ms beats -> gone -> says so', { timeout: 120_000 }, async t => {
  // First, because a busy computer can take long over it and an attempt doesn't wait for ever.
  const page = await openTvPage(t, ['--ignore-certificate-errors', '--host-resolver-rules=MAP games.example.test 127.0.0.1'])
  if (!page) return

  const sockPath = join(sockDir, 'e.sock')
  const daemonMsgs = []
  let daemonSocket = null
  const daemonSockets = new Set()
  const daemonServer = createNetServer(sock => {
    daemonSockets.add(sock)
    daemonSocket = sock
    let buf = ''
    sock.on('data', chunk => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        daemonMsgs.push(JSON.parse(buf.slice(0, idx)))
        buf = buf.slice(idx + 1)
      }
    })
    sock.on('close', () => {
      daemonSockets.delete(sock)
      if (daemonSocket === sock) daemonSocket = null
    })
    sock.on('error', () => sock.destroy())
  })
  daemonServer.listen(sockPath)
  await once(daemonServer, 'listening')
  chmodSync(sockPath, 0o660)
  t.after(async () => {
    for (const s of daemonSockets) s.destroy()
    await new Promise(resolve => daemonServer.close(resolve))
  })

  const games = await startGames({
    screen: 'tv',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    socketPath: sockPath,
    guestPort: 0,
    screenPort: 0,
  }, {
    publicDir: DEFAULT_PUBLIC_DIR,
    screenDir: DEFAULT_SCREEN_DIR,
    allowedPeer: peer => peer === '127.0.0.1',
    socketReconnectMs: 25,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())
  await waitUntil(() => daemonSocket !== null)

  // Open attempt before launching TV page.
  daemonSocket.write(`${JSON.stringify({ type: 'open', attempt: ATTEMPT_1, tv: '127.0.0.1' })}\n`)
  await waitUntil(() => daemonMsgs.some(m => m.type === 'armed' && m.attempt === ATTEMPT_1))

  const { run: evalJs, exceptions } = page

  // Navigate to signed TV screen page.
  await page.send('Page.navigate', { url: `${games.screenOrigin}/` })

  // Wait for sign-in (`shown` arrives at daemon) while screen shows "Starting…".
  await waitUntil(() => daemonMsgs.some(m => m.type === 'shown' && m.attempt === ATTEMPT_1))
  const startingText = await evalJs('document.getElementById("screen-root").textContent')
  assert.match(startingText, /Starting…/)

  // Daemon sends `matched` -> room created -> TV page opens /stream/<key> and shows lobby + QR!
  daemonSocket.write(`${JSON.stringify({ type: 'matched', attempt: ATTEMPT_1 })}\n`)
  await waitUntil(() => games.hub.getRoom() !== null)
  const roomCode = games.hub.getRoom().getState().code
  await waitUntil(async () => false, 1).catch(() => {}) // allow tick
  const lobbyDeadline = Date.now() + 30_000
  let screenState = ''
  while (Date.now() < lobbyDeadline) {
    screenState = await evalJs('document.getElementById("stage").getAttribute("data-screen")')
    if (screenState === 'lobby') break
    await delay(50)
  }
  assert.equal(screenState, 'lobby')
  const lobbyText = await evalJs('document.getElementById("screen-root").textContent')
  assert.ok(lobbyText.includes(roomCode), 'lobby shows room code')
  assert.ok(lobbyText.includes('On the home Wi-Fi'))

  // Verify 5% safe zone at 1920x1080 for the header and what's under it!
  const bounds = await evalJs(`(() => {
    const top = document.querySelector('.topbar').getBoundingClientRect();
    const parts = [...document.querySelectorAll('.tv-join-qr, .tv-join-copy, .tv-join-games, .tv-join-foot')].map(node => node.getBoundingClientRect());
    const root = { left: Math.min(...parts.map(box => box.left)), right: Math.max(...parts.map(box => box.right)), bottom: Math.max(...parts.map(box => box.bottom)) };
    return {
      topY: top.top, topLeft: top.left, topRight: 1920 - top.right,
      rootLeft: root.left, rootRight: 1920 - root.right, rootBottom: 1080 - root.bottom,
    };
  })()`)
  assert.ok(bounds.topY >= 53, `topbar within 5% top edge: ${bounds.topY}`)
  assert.ok(bounds.topLeft >= 95, `topbar within 5% left edge: ${bounds.topLeft}`)
  assert.ok(bounds.topRight >= 95, `topbar within 5% right edge: ${bounds.topRight}`)
  assert.ok(bounds.rootLeft >= 95, `root within 5% left edge: ${bounds.rootLeft}`)
  assert.ok(bounds.rootRight >= 95, `root within 5% right edge: ${bounds.rootRight}`)
  assert.ok(bounds.rootBottom >= 53, `root within 5% bottom edge: ${bounds.rootBottom}`)

  // No game is on, so Back goes straight to the photos: signed `End game` -> daemon receives `finish`, page keeps beating every 500 ms!
  await evalJs('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true }))')
  assert.equal(await evalJs('document.getElementById("end-modal").hidden'), true)
  assert.equal(await evalJs('document.getElementById("screen-root").textContent'), 'Back to the photos…')

  await waitUntil(() => daemonMsgs.some(m => m.type === 'finish' && m.attempt === ATTEMPT_1))
  const shownAtFinish = daemonMsgs.filter(m => m.type === 'shown').length
  // Wait ~1.2 s -> page keeps beating every 500 ms so daemon sees fresh `shown` messages!
  await waitUntil(() => daemonMsgs.filter(m => m.type === 'shown').length >= shownAtFinish + 2, 2_500)
  assert.equal(daemonMsgs.filter(m => m.type === 'finish').length, 1)

  // Daemon sends `gone` -> 8757 drops TCP; page retries every 500 ms until its 9 s limit and displays exact "The games are over. Press Home on the remote."!
  daemonSocket.write(`${JSON.stringify({ type: 'gone', attempt: ATTEMPT_1 })}\n`)
  const endedDeadline = Date.now() + 30_000
  let finalText = ''
  while (Date.now() < endedDeadline) {
    finalText = await evalJs('document.getElementById("screen-root").textContent')
    if (finalText.includes('The games are over. Press Home on the remote.')) break
    await delay(100)
  }
  assert.equal(finalText, 'The games are over. Press Home on the remote.')
  assert.deepEqual(exceptions, [], `unexpected page exceptions: ${exceptions.join('; ')}`)
})

test('tv-mode 1920x1080 renders all 18+ states with 8 max-length players >= 24 px text and inside 5% safe zone', { timeout: 120_000 }, async t => {
  const page = await openTvPage(t)
  if (!page) return

  const { createServer: createHttpServer } = await import('node:http')
  const tvHtml = readFileSync(join(DEFAULT_SCREEN_DIR, 'tv.html'), 'utf8')
    .replace('<script src="/screen/tv.js" defer></script>', '')
  const files = new Map([...['screen', 'warm', 'before', 'after'].flatMap(name => [`${name}.js`, `${name}.css`]), 'wall.css', '../storybook/paint.js']
    .map(file => ['/screen/' + file.split('/').at(-1), readFileSync(join(DEFAULT_SCREEN_DIR, file), 'utf8')]))
  const assetServer = createHttpServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(tvHtml)
      return
    }
    if (files.has(req.url)) {
      res.writeHead(200, { 'Content-Type': `text/${req.url.endsWith('.js') ? 'javascript' : 'css'}; charset=utf-8` })
      res.end(files.get(req.url))
      return
    }
    const m = /^\/art\/([a-z0-9-]+)\.svg$/.exec(req.url)
    if (m && content.art.has(m[1])) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' })
      res.end(content.art.get(m[1]))
      return
    }
    res.writeHead(404)
    res.end()
  })
  assetServer.listen(0, '127.0.0.1')
  await once(assetServer, 'listening')
  const port = assetServer.address().port
  t.after(async () => {
    assetServer.closeAllConnections?.()
    await new Promise(resolve => assetServer.close(resolve))
  })

  const { run: evalJs } = page
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  await page.until('window.HafaGameScreen')

  await evalJs(`(() => {
    window.__r = window.HafaGameScreen.createScreenRenderer({
      stageEl: document.getElementById('stage'),
      screenRoot: document.getElementById('screen-root'),
      headerContext: document.getElementById('header-context'),
      roundPill: document.getElementById('round-pill'),
      joinLine: document.getElementById('join-line'),
      joinLetters: document.getElementById('join-letters'),
      backHint: document.getElementById('back-hint'),
    }, { connectingTitle: 'Starting…', connectingSub: '', closedTitle: 'Back to the photos…', closedSub: '', onSignal() {}, onPhotos() {} });
    window.__r.render();
  })()`)

  const longNames = [
    'WWWWWWWWWWWW', 'Maximilian W', 'ChristopherM', 'BartholomewJ',
    'Guadalupe-12', 'Kamehameha-9', 'Constantine8', 'Alexandria-7',
  ]
  const mkPlayers = (n, awayIdx) => Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`,
    avatar: `avatar-${String(i + 1).padStart(2, '0')}`,
    name: longNames[i],
    score: (n - i) * 350,
    isHost: i === 0,
    away: i === awayIdx,
  }))
  const p6 = mkPlayers(6, 5)
  const p7 = mkPlayers(7, 6)
  const p8 = mkPlayers(8, 7)
  const p7Newcomer = [...p6, { id: 'p7', avatar: 'avatar-07', name: longNames[6], score: 0, isHost: false, away: false }]
  const roomInfo = { address: 'https://games.example.test:8756/', code: 'BCDF', qr: encodeQR('https://games.example.test:8756/#BCDF') }
  const prog = list => list.map((p, i) => ({ playerId: p.id, done: i % 2 === 0 }))
  const pts = list => list.map((p, i) => ({ playerId: p.id, points: i < 4 ? 1000 - i * 150 : 0 }))

  const cases = [
    ['starting', `window.__r.setView(null)`],
    ['lobby-empty', `window.__r.setRoomInfo(${JSON.stringify(roomInfo)}); window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: [] })})`],
    ['lobby-away', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: mkPlayers(1, 0) })})`],
    ['lobby-leaving', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: [], leaving: true, leavingInMs: 20_000 })})`],
    ['lobby-5', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: mkPlayers(5, 4) })})`],
    ['lobby-6', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: p6 })})`],
    ['lobby-4', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: mkPlayers(4, 3) })})`],
    ['lobby-7', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: p7 })})`],
    ['lobby-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'lobby', code: 'BCDF', seatsMax: 8, players: p8 })})`],
    ['match-countdown-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'get-ready', code: 'BCDF', seatsMax: 8, questionNumber: 1, totalQuestions: 8, timeLeftMs: 2600, durationMs: 3000, players: p8 })})`],
    ['match-question-7', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'question', code: 'BCDF', seatsMax: 8, questionNumber: 3, totalQuestions: 8, promptKey: 'turtle', timeLeftMs: 18000, durationMs: 30000, players: p7, playerProgress: prog(p7) })})`],
    ['match-question-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'question', code: 'BCDF', seatsMax: 8, questionNumber: 4, totalQuestions: 8, promptKey: 'rainbow', timeLeftMs: 14000, durationMs: 30000, players: p8, playerProgress: prog(p8) })})`],
    ['match-reveal-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'reveal', code: 'BCDF', seatsMax: 8, questionNumber: 4, totalQuestions: 8, promptKey: 'rainbow', timeLeftMs: 3200, durationMs: 4000, players: p8, playerProgress: prog(p8), roundPoints: pts(p8) })})`],
    ['match-reveal-word-7', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'reveal', code: 'BCDF', seatsMax: 8, questionNumber: 5, totalQuestions: 8, promptKey: 'coconut', word: 'Niyok (Coconut)', timeLeftMs: 3200, durationMs: 4000, players: p7, playerProgress: prog(p7), roundPoints: pts(p7) })})`],
    ['draw-ready-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'draw', stage: 'ready', code: 'BCDF', seatsMax: 8, turnNumber: 1, totalTurns: 8, drawerId: 'p1', timeLeftMs: 4200, durationMs: 5000, players: p8 })})`],
    ['draw-watch-7', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'draw', stage: 'draw-watch', code: 'BCDF', seatsMax: 8, turnNumber: 2, totalTurns: 7, drawerId: 'p1', drawTimeLeftMs: 56000, drawDurationMs: 60000, players: p7, playerProgress: [] })})`],
    ['draw-guess-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'draw', stage: 'draw-guess', code: 'BCDF', seatsMax: 8, turnNumber: 3, totalTurns: 8, drawerId: 'p1', drawTimeLeftMs: 36000, drawDurationMs: 60000, players: p8, playerProgress: prog(p8) })})`],
    ['draw-reveal-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'draw', stage: 'reveal', code: 'BCDF', seatsMax: 8, turnNumber: 3, totalTurns: 8, drawerId: 'p1', promptKey: 'house', word: 'House', timeLeftMs: 5000, durationMs: 6000, players: p8, playerProgress: prog(p8), roundPoints: pts(p8) })})`],
    ['draw-reveal-skipped-8', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'draw', stage: 'reveal', code: 'BCDF', seatsMax: 8, turnNumber: 4, totalTurns: 8, drawerId: 'p2', promptKey: 'butterfly', word: 'Butterfly', skipped: true, message: 'Skipped', timeLeftMs: 5000, durationMs: 6000, players: p8, playerProgress: [], roundPoints: [] })})`],
    ['results-newcomers-qr', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'results', game: 'match', code: 'BCDF', seatsMax: 8, players: p7Newcomer, standings: p6.map((p, i) => ({ ...p, place: i + 1 })) })})`],
    ['results-8-full', `window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'results', game: 'draw', code: 'BCDF', seatsMax: 8, endMessage: 'Great drawings everyone!', players: p8, standings: p8.map((p, i) => ({ ...p, place: i + 1 })) })})`],
    ['end-modal', `document.getElementById('end-modal').hidden = false`],
    ['round-bar', `document.getElementById('end-modal').hidden = true; document.getElementById('round-bar').hidden = false`],
    ['reconnecting-banner', `document.getElementById('round-bar').hidden = true; document.getElementById('reconnect-banner').hidden = false; window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'playing', game: 'match', stage: 'question', code: 'BCDF', seatsMax: 8, questionNumber: 4, totalQuestions: 8, promptKey: 'dog', timeLeftMs: 15000, durationMs: 30000, players: p8, playerProgress: prog(p8) })})`],
    ['closed', `document.getElementById('reconnect-banner').hidden = true; window.__r.setView(${JSON.stringify({ viewer: 'tv', status: 'closed' })})`],
    ['ended-home', `window.__r.setTerminalMessage('The games are over. Press Home on the remote.', '')`],
  ]

  for (const [name, script] of cases) {
    await evalJs(script)
    await delay(40)
    if (name === 'match-countdown-8') {
      // Right after the lobby, which has other letters and the whole width: the names are measured for the screen they're on.
      const names = `JSON.stringify([...document.querySelectorAll('.strip-name')].map(el => [el.className, el.style.fontSize]))`
      const first = await evalJs(names)
      assert.equal(first, await evalJs(`window.__r.render(); ${names}`), `${name}: names fit as well the first time`)
    }
    const audit = await evalJs(`(() => {
      const smallFonts = [];
      const outOfBounds = [];
      for (const el of document.querySelectorAll('#stage *')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[hidden]')) continue;
        if (el.classList.contains('modal-backdrop') || el.classList.contains('warm-world') || el.id === 'round-bar') continue;
        // Nothing to see: what's in them is looked at by itself. And what's below the edge of the wall is for when it has moved.
        if (el.matches('.tv-lobby-layout, .tv-join-layout, .tv-wall-filters, .tv-wall-groups')) continue;
        const wall = el.closest('.tv-wall-window');
        if (wall && wall !== el && el.getBoundingClientRect().bottom > wall.getBoundingClientRect().bottom && !el.matches('.tv-wall-more')) continue;
        if (el.id === 'screen-root' && document.getElementById('stage').hasAttribute('data-warm')) continue; // The scene is behind all of it.
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        let hasText = false;
        for (const n of el.childNodes) {
          if (n.nodeType === 3 && n.textContent.trim().length > 0) { hasText = true; break; }
        }
        if (hasText && parseFloat(cs.fontSize) < 24) {
          smallFonts.push({ cls: el.className, fontSize: parseFloat(cs.fontSize) });
        }
        if (el.tagName !== 'svg' && el.tagName !== 'path' && el.tagName !== 'SVG' && el.tagName !== 'PATH') {
          if (rect.left < 95.5 || rect.right > 1824.5 || rect.top < 53.5 || rect.bottom > 1026.5) {
            outOfBounds.push({ cls: el.className, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
          }
        }
      }
      const root = document.getElementById('screen-root');
      const roster = document.querySelector('.tv-lobby-roster');
      if (roster) for (const chip of roster.querySelectorAll('.tv-roster-chip')) {
        if (chip.getBoundingClientRect().bottom > roster.getBoundingClientRect().bottom - 2) outOfBounds.push({ cut: chip.textContent });
      }
      const overflow = root.scrollWidth > root.clientWidth + 1 || root.scrollHeight > root.clientHeight + 1;
      return { smallFonts, outOfBounds, overflow };
    })()`)
    assert.deepEqual(audit.smallFonts, [], `${name}: text below 24 px: ${JSON.stringify(audit.smallFonts)}`)
    assert.deepEqual(audit.outOfBounds, [], `${name}: outside 5% safe zone: ${JSON.stringify(audit.outOfBounds)}`)
    assert.equal(audit.overflow, false, `${name}: screen-root overflow`)
  }

  // Draw and Guess sidebar: 2, 5, and 8 players with 12-char names at BOTH 1920x1080 and 1280x720,
  // during drawing (draw-guess) and reveal ("The answer is…"): no name wider than its box, points & badges on one line, inside 5% safe zone.
  await evalJs(`(() => {
    window.__r = window.HafaGameScreen.createScreenRenderer({
      stageEl: document.getElementById('stage'),
      screenRoot: document.getElementById('screen-root'),
      headerContext: document.getElementById('header-context'),
      roundPill: document.getElementById('round-pill'),
      joinLine: document.getElementById('join-line'),
      joinLetters: document.getElementById('join-letters'),
      backHint: document.getElementById('back-hint'),
    }, { connectingTitle: 'Starting…', connectingSub: '', closedTitle: 'Back to the photos…', closedSub: '', onSignal() {}, onPhotos() {} });
    window.__r.setRoomInfo(${JSON.stringify(roomInfo)});
  })()`)
  const drawPlayers = n => Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`,
    avatar: `avatar-${String(i + 1).padStart(2, '0')}`,
    name: longNames[i],
    score: (n - i) * 10,
    isHost: i === 0,
    away: false,
  }))
  for (const [w, h] of [[1920, 1080], [1280, 720]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
    for (const n of [2, 5, 8]) {
      const plist = drawPlayers(n)
      const roundPts = plist.map((p, i) => ({ playerId: p.id, points: i < 4 ? 10 : 0 }))
      const drawStages = [
        ['draw-guess', { viewer: 'tv', status: 'playing', game: 'draw', stage: 'draw-guess', code: 'BCDF', seatsMax: 8, turnNumber: 1, totalTurns: n, drawerId: 'p1', drawTimeLeftMs: 36000, drawDurationMs: 60000, players: plist, playerProgress: prog(plist) }],
        ['reveal', { viewer: 'tv', status: 'playing', game: 'draw', stage: 'reveal', code: 'BCDF', seatsMax: 8, turnNumber: 1, totalTurns: n, drawerId: 'p1', promptKey: 'house', word: 'House', timeLeftMs: 5000, durationMs: 6000, players: plist, playerProgress: prog(plist), roundPoints: roundPts }],
      ]
      for (const [stageName, view] of drawStages) {
        await evalJs(`window.__r.setView(${JSON.stringify(view)})`)
        await delay(40)
        const check = await evalJs(`(() => {
          const minX = ${w} * 0.05 - 0.5, maxX = ${w} * 0.95 + 0.5
          const minY = ${h} * 0.05 - 0.5, maxY = ${h} * 0.95 + 0.5
          const wideNames = [], wrappedPts = [], outOfBounds = []
          for (const el of document.querySelectorAll('.draw-player-name, .drawer-chip-name')) {
            const box = el.closest('.draw-player-row, .drawer-chip')
            const er = el.getBoundingClientRect()
            const br = box.getBoundingClientRect()
            if (el.scrollWidth > el.clientWidth + 1 || er.right > br.right + 0.5) {
              wideNames.push({ text: el.textContent, scrollW: el.scrollWidth, clientW: el.clientWidth, erR: Math.round(er.right), brR: Math.round(br.right) })
            }
          }
          for (const el of document.querySelectorAll('.draw-player-score, .draw-player-badge')) {
            const range = document.createRange()
            range.selectNodeContents(el)
            const lines = range.getClientRects().length
            if (lines !== 1) wrappedPts.push({ text: el.textContent, lines })
          }
          for (const el of document.querySelectorAll('.draw-player-row, .drawer-chip, .draw-answer-box')) {
            const r = el.getBoundingClientRect()
            if (r.left < minX || r.right > maxX || r.top < minY || r.bottom > maxY) {
              outOfBounds.push({ cls: el.className, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) })
            }
          }
          return { count: document.querySelectorAll('.draw-player-row').length, wideNames, wrappedPts, outOfBounds }
        })()`)
        const label = `${w}x${h} n=${n} ${stageName}`
        assert.equal(check.count, stageName === 'reveal' ? n : n - 1, `${label}: row count`)
        assert.deepEqual(check.wideNames, [], `${label}: name wider than its box: ${JSON.stringify(check.wideNames)}`)
        assert.deepEqual(check.wrappedPts, [], `${label}: points/badge wrapped onto >1 line: ${JSON.stringify(check.wrappedPts)}`)
        assert.deepEqual(check.outOfBounds, [], `${label}: outside 5% safe zone: ${JSON.stringify(check.outOfBounds)}`)
      }
    }
  }
})

test('TV signed Choose, Set and Start: allowed signals update settings/start; unlisted signals 404; exact retry never double-starts', async () => {
  const h = makeHarness()
  const { id, challenge: ch0, signer } = await h.openAndActivate(ATTEMPT_1, TV_IP)
  let challenge = ch0

  // Verify signal list built from the game list.
  const { signals } = buildScreenSignals(createGames({ packs: content.packsById }))
  assert.ok(signals.includes(END_GAME_SIGNAL))
  for (const signal of [
    'Choose match', 'Choose draw', 'Start match', 'Start draw', 'Continue match', 'Continue draw',
    'Set match pack kids', 'Set match length short', 'Set match length normal', 'Set match length long',
    'Set match time normal', 'Set match time relaxed',
    'Set draw pack kids', 'Set draw length once', 'Set draw length twice', 'Set draw time relaxed',
  ]) assert.ok(signals.includes(signal), signal)

  // Unlisted signals are refused with 404 without rotating challenge or changing settings.
  for (const unlisted of [
    'Choose chess',
    'Set match pack unknown',
    'Set match __proto__ bad',
    'Set match length huge',
    'Set match length twice',
    'Start',
    'Start game',
    'Start chess',
    'Continue',
    'Skip turn',
    'Skip',
    'Skip match',
    `Skip match ${STAGE_MARKS}`,
    'Stop match',
    'Remove player',
  ]) {
    const res = await h.call('/event', {
      method: 'POST',
      body: signer.signPacket(id, challenge, unlisted),
    })
    assert.equal(res.status, 404, `Unlisted signal "${unlisted}" should be 404`)
  }

  // Valid signed Set signals update room settings immediately.
  for (const sig of ['Choose draw', 'Set match length short', 'Set match time relaxed', 'Set draw length twice', 'Choose match']) {
    const res = await h.call('/event', {
      method: 'POST',
      body: signer.signPacket(id, challenge, sig),
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.state, 'active')
    challenge = res.data.challenge
  }
  assert.deepEqual(h.hub.getRoom().getState().settings, {
    chosen: 'match',
    options: {
      match: { pack: 'kids', length: 'short', time: 'relaxed' },
      draw: { pack: 'kids', length: 'twice', time: 'normal' },
    },
  })

  // Start with 0 players: session stays active, room refuses silently and stays in lobby.
  const startEmpty = await h.call('/event', {
    method: 'POST',
    body: signer.signPacket(id, challenge, 'Start match'),
  })
  assert.equal(startEmpty.status, 200)
  assert.equal(h.hub.getRoom().getState().status, 'lobby')
  challenge = startEmpty.data.challenge

  // Join a player and send signed Start -> starts 5-question relaxed Match-Up.
  const code = h.hub.getRoom().getState().code
  assert.equal(h.hub.join(hashToken('p1'), code, 'avatar-01').ok, true)
  const startPacket = signer.signPacket(id, challenge, 'Start match')
  const startRaw = JSON.stringify(startPacket)
  const startOk = await h.call('/event', { method: 'POST', rawBody: startRaw })
  assert.equal(startOk.status, 200)
  assert.equal(h.hub.getRoom().getState().status, 'playing')
  assert.equal(h.hub.getRoom().getState().game.totalQuestions, 5)
  const stageAfterStart = h.hub.getRoom().getState().stageNumber

  // Exact-byte retry returns cached answer and does not double-start.
  const startRetry = await h.call('/event', { method: 'POST', rawBody: startRaw })
  assert.equal(startRetry.status, 200)
  assert.deepEqual(startRetry.data, startOk.data)
  assert.equal(h.hub.getRoom().getState().stageNumber, stageAfterStart)

  // A fresh Start while already playing is refused by room without changing stage.
  challenge = startOk.data.challenge
  const startMid = await h.call('/event', {
    method: 'POST',
    body: signer.signPacket(id, challenge, 'Start match'),
  })
  assert.equal(startMid.status, 200)
  assert.equal(h.hub.getRoom().getState().stageNumber, stageAfterStart)
})

test('an OK on the TV starts, or goes on to, only the game it was drawn for', async () => {
  const h = makeHarness({ howToMs: 15_000 })
  let { id, challenge, signer } = await h.openAndActivate(ATTEMPT_1, TV_IP)
  const state = () => h.hub.getRoom().getState()
  async function press(signal) {
    const res = await h.call('/event', { method: 'POST', body: signer.signPacket(id, challenge, signal) })
    assert.deepEqual([res.status, res.data.state], [200, 'active'], signal)
    challenge = res.data.challenge
    return state().status === 'playing' ? `${state().game.kind} ${state().game.stage}` : state().status
  }
  h.hub.join(hashToken('p1'), state().code, 'avatar-01')
  h.hub.join(hashToken('p2'), state().code, 'avatar-02')
  // The crown phone chose Draw just before the OK on "Play Picture Match-Up".
  assert.ok(h.hub.dispatch({ type: 'choose-game', tokenHash: hashToken('p1'), game: 'draw', stage: 1 }).ok)
  assert.equal(await press('Start match'), 'lobby')
  assert.equal(await press('Start draw'), 'draw how-to')
  assert.equal(await press('Continue match'), 'draw how-to')
  assert.equal(await press('Continue draw'), 'draw ready')
  assert.equal(await press('Continue draw'), 'draw ready')
})

test('Back right after Start ends that game, also when somebody sat out or a setting came in between', async () => {
  for (const between of [[], ['Out h7'], ['Set draw time relaxed'], ['Start draw']]) {
    const h = makeHarness()
    let { id, challenge, signer } = await h.openAndActivate(ATTEMPT_1, TV_IP)
    const status = () => h.hub.getRoom().getState().status
    for (const n of [1, 2]) h.hub.join(hashToken('p' + n), h.hub.getRoom().getState().code, 'avatar-0' + n)
    h.hub.dispatch({ type: 'people', people: [{ person: 'h7', name: 'Kai', avatar: 'avatar-09', colorSlot: 7, little: false }] })
    h.hub.dispatch({ type: 'operator-in', person: 'h7' })
    for (const signal of ['Open draw', 'Start draw', ...between, 'Close game', 'Start draw']) {
      const res = await h.call('/event', { method: 'POST', body: signer.signPacket(id, challenge, signal) })
      assert.deepEqual([res.status, res.data.state], [200, 'active'], signal)
      challenge = res.data.challenge
      assert.equal(status(), ['Open draw', 'Close game'].includes(signal) ? 'lobby' : 'playing', `${between}: ${signal}`)
      if (signal === 'Out h7') assert.equal(h.hub.getRoom().getState().noPhone.length, 0, 'they’re out')
    }
  }
})

test('Skip and Stop on the TV count for the round and the game they were pressed in, and for nothing after', async () => {
  const h = makeHarness()
  let { id, challenge, signer } = await h.openAndActivate(ATTEMPT_1, TV_IP)
  const state = () => h.hub.getRoom().getState()
  async function press(name, stage) {
    const signal = `${name} ${stage % STAGE_MARKS}`
    const res = await h.call('/event', { method: 'POST', body: signer.signPacket(id, challenge, signal) })
    assert.deepEqual([res.status, res.data.state], [200, 'active'], signal)
    challenge = res.data.challenge
  }
  const start = () => assert.ok(h.hub.dispatch({ type: 'operator-start', game: 'draw', stage: state().stageNumber }).ok)
  // On to a round that can be skipped.
  const canSkip = () => h.hub.getRoom().canSkip()
  h.hub.join(hashToken('p1'), state().code, 'avatar-01')
  h.hub.join(hashToken('p2'), state().code, 'avatar-02')
  h.hub.dispatch({ type: 'choose', game: 'draw' })
  start()
  const first = state().stageNumber
  h.advance(5_000)
  h.hub.tick()
  assert.ok(canSkip())
  const round = state().stageNumber
  await press('Skip match', round)
  assert.equal(state().stageNumber, round)
  await press('Skip draw', round)
  const next = state().stageNumber
  assert.ok(next > round)
  await press('Skip draw', round)
  assert.equal(state().stageNumber, next)

  await press('Stop draw', first) // The question was on the screen from the start.
  assert.equal(state().status, 'lobby')
  start()
  await press('Stop draw', round)
  assert.equal(state().status, 'playing')
  await press('Stop draw', state().stageNumber)
  assert.equal(state().status, 'lobby')
})
