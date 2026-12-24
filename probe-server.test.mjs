import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createProbeServer } from './probe-server.mjs'
import { encodeQR, renderTerminalQR, QR_MAX_BYTES } from './probe-qr.mjs'
import { gridHandler } from './proof.mjs'
import { choiceTrial } from './choice.mjs'
import { parseInboundFrame } from './duplex-pipe.mjs'

function makeCert(dir, host) {
  const cfg = join(dir, 'openssl.cnf')
  const cert = join(dir, 'probe.crt')
  const key = join(dir, 'probe.key')
  writeFileSync(cfg, `[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=DNS:${host}\n`)
  execFileSync('openssl', ['req', '-config', cfg, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1', '-subj', `/CN=${host}`, '-out', cert, '-keyout', key], { stdio: 'ignore' })
  chmodSync(cert, 0o600)
  chmodSync(key, 0o600)
  return { cert, key, ca: readFileSync(cert) }
}

function httpsReq({ port, host, ca, method = 'GET', path = '/', body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body))
    const reqHeaders = { Host: `${host}:${port}`, ...headers }
    if (payload != null) {
      reqHeaders['Content-Type'] ??= 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = https.request({ host: '127.0.0.1', port, method, path, ca, servername: host, headers: reqHeaders }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })
    req.on('error', reject)
    if (payload != null) req.write(payload)
    req.end()
  })
}

test('probe-server enforces TLS, Host, Origin, token, input bounds, and measures SSE vs 100 ms fetch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-probe-srv-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const host = 'placeholder.shimizu-technology.com'
  const { cert, key, ca } = makeCert(dir, host)

  // Forbidden ports and bad inputs fail closed
  for (const badPort of [8753, 8754, 8755, 8756, -1, 70000]) {
    assert.throws(() => createProbeServer({
      env: { NAME: host, CERT: cert, KEY: key, LOCAL: '127.0.0.1', TV: '127.0.0.1', PROBE_PORT: String(badPort) }
    }))
  }
  assert.throws(() => createProbeServer({
    env: { NAME: 'localhost', CERT: cert, KEY: key, LOCAL: '127.0.0.1', TV: '127.0.0.1', PROBE_PORT: '0' }
  }))

  let clock = 1000
  const events = []
  const srv = createProbeServer({
    env: { NAME: host, CERT: cert, KEY: key, LOCAL: '127.0.0.1', TV: '127.0.0.1', PROBE_PORT: '0', PROBE_MODE: 'handoff' },
    onEvent: ev => events.push(ev),
    now: () => clock
  })
  const info = await srv.listen()
  t.after(() => srv.close())

  const origin = `https://${host}:${info.port}`
  assert.equal(info.tvUrl, `${origin}/`)
  assert.ok(info.phoneUrl.startsWith(`${origin}/phone/`))
  const phonePath = new URL(info.phoneUrl).pathname

  // Wrong Host denied
  const badHost = await httpsReq({ port: info.port, host, ca, path: '/', headers: { Host: `evil.example:${info.port}` } })
  assert.equal(badHost.status, 404)

  // Wrong phone token denied
  const badToken = await httpsReq({ port: info.port, host, ca, path: '/phone/00000000000000000000000000000000' })
  assert.equal(badToken.status, 404)

  // TV HTML includes Chamorro test string and inline SVG, plus security headers
  const tvHtml = await httpsReq({ port: info.port, host, ca, path: '/' })
  assert.equal(tvHtml.status, 200)
  assert.match(tvHtml.body, /å ñ ǻ '/)
  assert.match(tvHtml.body, /<svg id="sample-svg"/)
  assert.equal(tvHtml.headers['cache-control'], 'no-store')
  assert.equal(tvHtml.headers['x-content-type-options'], 'nosniff')
  assert.ok(tvHtml.headers['content-security-policy'].includes("frame-ancestors 'none'"))

  // Missing Origin on TV POST denied
  const noOrigin = await httpsReq({ port: info.port, host, ca, method: 'POST', path: '/tv/ping', body: {} })
  assert.equal(noOrigin.status, 404)

  // TV reports capabilities and keys
  const capRes = await httpsReq({
    port: info.port, host, ca, method: 'POST', path: '/tv/report',
    headers: { Origin: origin },
    body: {
      type: 'caps',
      userAgent: 'SyntheticTV/66.0',
      capabilities: { eventSource: true, canvas: true, svg: true, fetch: true, requestAnimationFrame: true },
      rttMs: 4.0
    }
  })
  assert.equal(capRes.status, 200)
  await httpsReq({ port: info.port, host, ca, method: 'POST', path: '/tv/report', headers: { Origin: origin }, body: { type: 'sse', connected: true } })
  for (const name of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Back']) {
    const kr = await httpsReq({ port: info.port, host, ca, method: 'POST', path: '/tv/report', headers: { Origin: origin }, body: { type: 'key', name } })
    assert.equal(kr.status, 200)
  }

  // Phone opens its one-time link and retrieves session header
  const phoneHtml = await httpsReq({ port: info.port, host, ca, path: phonePath })
  assert.equal(phoneHtml.status, 200)
  const session = /data-session="([^"]+)"/.exec(phoneHtml.body)?.[1]
  assert.ok(session && session.length === 32)

  // Phone POST without session header or with out-of-range coordinates denied
  const noSess = await httpsReq({
    port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
    headers: { Origin: origin }, body: { points: [[10, 10]] }
  })
  assert.equal(noSess.status, 404)
  const badPts = await httpsReq({
    port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
    headers: { Origin: origin, 'X-Probe-Session': session }, body: { points: [[1001, 5]] }
  })
  assert.equal(badPts.status, 404)

  // Connect TV SSE stream and draw 4 batches (ack 3 so 1 is missing)
  const receivedSse = []
  let modeSwitched = false
  const sseDone = new Promise(resolve => {
    const req = https.request({
      host: '127.0.0.1', port: info.port, method: 'GET', path: '/tv/events',
      ca, servername: host, headers: { Host: `${host}:${info.port}` }
    }, res => {
      assert.equal(res.statusCode, 200)
      let buf = ''
      res.on('data', chunk => {
        buf += chunk.toString('utf8')
        const blocks = buf.split('\n\n')
        buf = blocks.pop()
        for (const blk of blocks) {
          const bm = /event: batch\ndata: (.+)/.exec(blk)
          if (bm) receivedSse.push(JSON.parse(bm[1]))
          const mm = /event: mode\ndata: (.+)/.exec(blk)
          if (mm && JSON.parse(mm[1]).mode === 'poll') modeSwitched = true
        }
      })
      res.on('end', resolve)
    })
    req.end()
  })

  // Wait briefly for SSE connect
  await new Promise(r => setTimeout(r, 40))
  for (let i = 1; i <= 4; i++) {
    clock = 1000 + i * 100
    const dr = await httpsReq({
      port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
      headers: { Origin: origin, 'X-Probe-Session': session },
      body: { points: [[i * 10, i * 10], [i * 10 + 5, i * 10 + 5]], newStroke: i === 1 }
    })
    assert.equal(dr.status, 200)
    if (i <= 3) {
      clock += 22 // 22ms raw ack - 2ms half-RTT = 20ms delay
      const frameMs = i === 2 ? 41.5 : 16.6
      const ack = await httpsReq({
        port: info.port, host, ca, method: 'POST', path: '/tv/ack',
        headers: { Origin: origin },
        body: { mode: 'sse', seq: i, frameMs, missing: 0 }
      })
      assert.equal(ack.status, 200)
    }
  }
  await new Promise(r => setTimeout(r, 30))
  assert.equal(receivedSse.length, 4)

  // Switch to 100 ms fetch mode
  srv.setMode('poll')
  await sseDone
  assert.equal(modeSwitched, true)

  const st = await httpsReq({ port: info.port, host, ca, path: `${phonePath}/status` })
  assert.equal(JSON.parse(st.body).mode, 'poll')

  // Draw 3 batches in poll mode and ack all 3
  for (let i = 1; i <= 3; i++) {
    clock = 2000 + i * 100
    const dr = await httpsReq({
      port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
      headers: { Origin: origin, 'X-Probe-Session': session },
      body: { points: [[50, 50], [60, 60]], newStroke: i === 1 }
    })
    assert.equal(dr.status, 200)
  }
  const polled = await httpsReq({ port: info.port, host, ca, path: '/tv/poll?since=0' })
  assert.equal(polled.status, 200)
  const pollBody = JSON.parse(polled.body)
  assert.equal(pollBody.mode, 'poll')
  assert.equal(pollBody.batches.length, 3)

  for (const b of pollBody.batches) {
    clock = 2000 + b.seq * 100 + 62 // 62ms raw ack - 2ms half-RTT = 60ms delay
    await httpsReq({
      port: info.port, host, ca, method: 'POST', path: '/tv/ack',
      headers: { Origin: origin },
      body: { mode: 'poll', seq: b.seq, frameMs: 16.5, missing: 0 }
    })
  }

  const finalSummary = await srv.close()
  assert.equal(finalSummary.tvLoaded, true)
  assert.equal(finalSummary.userAgent, 'SyntheticTV/66.0')
  assert.equal(finalSummary.capabilities.eventSource, true)
  assert.equal(finalSummary.capabilities.sseConnected, true)
  assert.deepEqual(finalSummary.remoteKeys, ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Back'])
  assert.equal(finalSummary.sse.batchesSent, 4)
  assert.equal(finalSummary.sse.batchesDrawn, 3)
  assert.equal(finalSummary.sse.missingPieces, 1)
  assert.equal(finalSummary.sse.medianDelayMs, 20)
  assert.equal(finalSummary.sse.slowFramesOver34ms, 1)
  assert.equal(finalSummary.fetchLoop.batchesSent, 3)
  assert.equal(finalSummary.fetchLoop.batchesDrawn, 3)
  assert.equal(finalSummary.fetchLoop.missingPieces, 0)
  assert.equal(finalSummary.fetchLoop.medianDelayMs, 60)
  assert.equal(finalSummary.fetchLoop.slowFramesOver34ms, 0)
  // Summary contains no raw coordinates or personal data
  assert.ok(!JSON.stringify(finalSummary).includes('points'))
})

test('probe-server launch mode exposes no phone link and exits cleanly when parent stdin closes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-probe-child-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const host = 'placeholder.shimizu-technology.com'
  const { cert, key, ca } = makeCert(dir, host)

  const child = spawn(process.execPath, [new URL('./probe-server.mjs', import.meta.url).pathname], {
    env: {
      ...process.env,
      NAME: host, CERT: cert, KEY: key,
      LOCAL: '127.0.0.1', TV: '127.0.0.1', PROBE_PORT: '0', PROBE_MODE: 'launch'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })

  const ready = await new Promise((resolve, reject) => {
    let buf = ''
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) resolve(JSON.parse(buf.slice(0, nl)))
    })
    child.once('exit', code => reject(Error('exited early: ' + code)))
  })
  assert.equal(ready.event, 'ready')
  assert.equal(ready.phoneUrl, null)
  assert.ok(ready.port > 0)

  const phoneAttempt = await httpsReq({ port: ready.port, host, ca, path: '/phone/anything' })
  assert.equal(phoneAttempt.status, 404)

  // Closing stdin simulates parent crash/exit: server must stop promptly and exit 0
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)))
  child.stdin.end()
  const code = await exited
  assert.equal(code, 0)
})

test('gridHandler embeds data-probe-url and delivers one-shot probeHandoff on signed heartbeat', async () => {
  const host = 'placeholder.shimizu-technology.com:8754'
  const origin = `https://${host}`
  const probeUrl = 'https://placeholder.shimizu-technology.com:8758/'
  let armed = true
  let sentCount = 0
  let t = 0
  const trial = choiceTrial(origin, () => t)
  const serve = gridHandler(host, '10.0.0.20', trial, () => {}, {
    jellyfinLocal: '10.0.0.10',
    combinedTrial: true,
    probeUrl,
    probeHandoff: {
      consume() {
        if (!armed) return false
        armed = false
        return true
      },
      onSent() { sentCount++ }
    }
  })

  async function invoke(method, url, body) {
    const req = new PassThrough()
    req.method = method
    req.url = url
    req.socket = { encrypted: true, remoteAddress: '10.0.0.20' }
    req.headers = { host }
    if (method === 'POST') {
      req.headers.origin = origin
      req.headers['content-type'] = 'application/json'
      req.end(JSON.stringify(body))
    } else {
      req.end()
    }
    let status = 200
    let out = ''
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v },
      writeHead(code) { status = code; this.statusCode = code },
      end(chunk) { if (chunk) out += chunk.toString('utf8') },
      once() {}, off() {}
    }
    await serve(req, res)
    return { status, body: out }
  }

  const page = await invoke('GET', '/')
  assert.equal(page.status, 200)
  assert.ok(page.body.includes(`data-probe-url="${probeUrl}"`))

  // Sign a real focus + confirm + pulse
  const { generateKeyPairSync, sign } = await import('node:crypto')
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const start = JSON.parse((await invoke('POST', '/begin', null)).body)
  const signEvent = (challenge, ev) => sign('sha256', Buffer.from(JSON.stringify([origin, start.id, challenge, ev])),
    { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64')

  const focused = JSON.parse((await invoke('POST', '/event', ['focus', pub, signEvent(start.challenge, 'focus')])).body)
  assert.equal(focused.state, 'comparing')
  assert.equal(trial.confirm(trial.comparison()), true)

  // First heartbeat gets probeHandoff once
  const handoff = JSON.parse((await invoke('POST', '/event', ['pulse', null, signEvent(focused.challenge, 'pulse')])).body)
  assert.deepEqual(handoff, { state: 'probeHandoff', destination: probeUrl })
  assert.equal(sentCount, 1)
  assert.equal(armed, false)
  serve.close()
})

test('probe-qr encodes Version 4 saved vector and longer HTTPS probe links (Versions 5..9) for terminal', () => {
  // Exact Version 4 vector verified against games/qr.mjs on origin/feature/p5.01-game-server
  const v4 = encodeQR('https://games.example.test:8756/#BCDF')
  assert.equal(v4.length, 33)
  assert.equal(v4[0], '111111100101101000110101101111111')
  assert.equal(v4[32], '111111101001000111000010110100110')

  // Real-length 86-byte HTTPS probe link (Version 6, 41x41) and 115-byte link (Version 7, 45x45)
  const url86 = 'https://placeholder.shimizu-technology.com:8758/phone/0123456789abcdef0123456789abcdef'
  assert.equal(url86.length, 86)
  const g6 = encodeQR(url86)
  assert.equal(g6.length, 41)
  assert.ok(g6.every(r => r.length === 41 && /^[01]+$/.test(r)))

  const url115 = 'https://very-long-subdomain-placeholder-v7.shimizu-technology.com:8758/phone/0123456789abcdef0123456789abcdef'
  assert.ok(url115.length > 106 && url115.length <= 122)
  const g7 = encodeQR(url115)
  assert.equal(g7.length, 45)
  assert.ok(g7.every(r => r.length === 45 && /^[01]+$/.test(r)))

  const rendered = renderTerminalQR(url86, { ansi: false })
  assert.ok(rendered.includes('█') || rendered.includes('▀') || rendered.includes('▄'))
  assert.throws(() => encodeQR('x'.repeat(QR_MAX_BYTES + 1)), RangeError)
})

test('probe-server honors pre-generated PROBE_PHONE_TOKEN and cleans up cleanly on SIGHUP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-probe-sighup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const host = 'placeholder.shimizu-technology.com'
  const { cert, key } = makeCert(dir, host)
  const fixedToken = '0123456789abcdef0123456789abcdef'

  const child = spawn(process.execPath, [new URL('./probe-server.mjs', import.meta.url).pathname], {
    env: {
      ...process.env,
      NAME: host, CERT: cert, KEY: key,
      LOCAL: '127.0.0.1', TV: '127.0.0.1',
      PROBE_PORT: '0', PROBE_MODE: 'handoff',
      PROBE_PHONE_TOKEN: fixedToken
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })

  let out = ''
  const ready = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      out += chunk.toString('utf8')
      const nl = out.indexOf('\n')
      if (nl !== -1) resolve(JSON.parse(out.slice(0, nl)))
    })
    child.once('exit', code => reject(Error('exited early: ' + code)))
  })
  assert.equal(ready.event, 'ready')
  assert.ok(ready.phoneUrl.endsWith('/phone/' + fixedToken))

  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
  child.kill('SIGHUP')
  const { code, signal } = await exited
  assert.equal(code, 0)
  assert.equal(signal, null)
  assert.ok(out.includes('"event":"stopped"'))
})

test('duplex-pipe rejects probe handoff by default and accepts it only when opted in', () => {
  const denied = parseInboundFrame('O{"probe":"handoff"}')
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'malformed')

  const allowed = parseInboundFrame('O{"probe":"handoff"}', { allowProbeHandoff: true })
  assert.equal(allowed.ok, true)
  assert.equal(allowed.channel, 'O')
  assert.deepEqual(allowed.parsed, { probe: 'handoff' })

  const stillDeniedOther = parseInboundFrame('O{"probe":"other"}', { allowProbeHandoff: true })
  assert.equal(stillDeniedOther.ok, false)
})

test('TV_JS measures continuous requestAnimationFrame loop while drawing (0 slow frames despite 80 ms and 1500 ms gaps)', async t => {
  const vm = await import('node:vm')
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-probe-raf-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const host = 'placeholder.shimizu-technology.com'
  const { cert, key, ca } = makeCert(dir, host)

  const srv = createProbeServer({
    env: { NAME: host, CERT: cert, KEY: key, LOCAL: '127.0.0.1', TV: '127.0.0.1', PROBE_PORT: '0', PROBE_MODE: 'handoff' }
  })
  const info = await srv.listen()
  t.after(() => srv.close())
  const origin = `https://${host}:${info.port}`
  const phonePath = new URL(info.phoneUrl).pathname

  const tvJsRes = await httpsReq({ port: info.port, host, ca, path: '/tv.js' })
  assert.equal(tvJsRes.status, 200)
  const phoneHtml = await httpsReq({ port: info.port, host, ca, path: phonePath })
  const session = /data-session="([^"]+)"/.exec(phoneHtml.body)?.[1]
  assert.ok(session)

  // Run the actual served TV_JS inside a simulated 60 Hz browser context with virtual clock!
  let simTime = 1000
  let nextTimerId = 1
  const rafQueue = new Map()
  const timeouts = new Map()
  const sseListeners = {}
  const inflightPosts = []

  const fakeCtx2d = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    getImageData() { return { data: [0, 0, 0, 255] } }
  }
  const fakeEl = () => ({
    textContent: '', width: 500, height: 500,
    getContext() { return fakeCtx2d },
    getBoundingClientRect() { return { width: 100, height: 100 } }
  })
  const sandbox = {
    performance: { now: () => simTime },
    Date: { now: () => simTime },
    navigator: { userAgent: 'SyntheticChrome/130' },
    document: {
      getElementById: () => fakeEl(),
      createElementNS: () => ({}),
      addEventListener() {}
    },
    requestAnimationFrame(cb) {
      const id = nextTimerId++
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame(id) { rafQueue.delete(id) },
    setTimeout(cb, ms) {
      const id = nextTimerId++
      timeouts.set(id, { cb, at: simTime + (ms || 0) })
      return id
    },
    clearTimeout(id) { timeouts.delete(id) },
    EventSource: class FakeES {
      constructor() {
        this.onopen = null
        this.onerror = null
        setTimeout(() => { this.onopen?.() }, 0)
      }
      addEventListener(type, fn) { sseListeners[type] = fn }
      close() {}
    },
    fetch(path, opts) {
      const p = httpsReq({
        port: info.port, host, ca,
        method: opts?.method || 'GET',
        path,
        headers: opts?.method === 'POST' ? { Origin: origin } : {},
        body: opts?.body || null
      }).then(res => ({ ok: res.status === 200, json: async () => JSON.parse(res.body) }))
      inflightPosts.push(p)
      return p
    }
  }
  sandbox.window = sandbox

  vm.runInNewContext(tvJsRes.body, sandbox)

  // Step 1 frame to trigger capability test rAF & EventSource open
  function tickRaf(stepMs = 16.67) {
    simTime += stepMs
    const callbacks = [...rafQueue.entries()]
    rafQueue.clear()
    for (const [, cb] of callbacks) cb(simTime)
  }
  tickRaf(16.67)
  await Promise.all(inflightPosts.splice(0))
  await new Promise(r => setTimeout(r, 20))
  await Promise.all(inflightPosts.splice(0))

  // Stroke 1: 4 batches spaced 80 ms apart (each 80 ms gap has ~5 smooth 16.67 ms frames!)
  for (let i = 1; i <= 4; i++) {
    await httpsReq({
      port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
      headers: { Origin: origin, 'X-Probe-Session': session },
      body: { points: [[i * 20, i * 20], [i * 20 + 10, i * 20 + 10]], newStroke: i === 1 }
    })
    sseListeners.batch({ data: JSON.stringify({ seq: i, mode: 'sse', points: [[i * 20, i * 20]], newStroke: i === 1 }) })
    for (let f = 0; f < 5; f++) tickRaf(16.67)
  }
  // Finish active drawing window (500 ms of 16.67 ms frames -> loop stops cleanly)
  for (let f = 0; f < 30; f++) tickRaf(16.67)
  await Promise.all(inflightPosts.splice(0))

  // 1500 ms idle pause between strokes (must NOT count as slow frame!)
  simTime += 1500

  // Stroke 2: 2 more batches spaced 80 ms apart on smooth 60 Hz frames
  for (let i = 5; i <= 6; i++) {
    await httpsReq({
      port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
      headers: { Origin: origin, 'X-Probe-Session': session },
      body: { points: [[300, 300], [320, 320]], newStroke: i === 5 }
    })
    sseListeners.batch({ data: JSON.stringify({ seq: i, mode: 'sse', points: [[300, 300]], newStroke: i === 5 }) })
    for (let f = 0; f < 5; f++) tickRaf(16.67)
  }
  for (let f = 0; f < 30; f++) tickRaf(16.67)
  await Promise.all(inflightPosts.splice(0))

  const smoothSummary = srv.summary()
  assert.equal(smoothSummary.sse.batchesDrawn, 6)
  assert.ok(smoothSummary.sse.frames >= 20, `Expected continuous rAF frames >= 20, got ${smoothSummary.sse.frames}`)
  assert.equal(smoothSummary.sse.slowFramesOver34ms, 0,
    `Fast 60 Hz frames must score 0 slow frames despite 80 ms/1500 ms gaps, got ${smoothSummary.sse.slowFramesOver34ms}`)

  // Now inject ONE genuine 60 ms jank frame while drawing -> MUST count as 1 slow frame!
  await httpsReq({
    port: info.port, host, ca, method: 'POST', path: `${phonePath}/draw`,
    headers: { Origin: origin, 'X-Probe-Session': session },
    body: { points: [[400, 400]], newStroke: true }
  })
  sseListeners.batch({ data: JSON.stringify({ seq: 7, mode: 'sse', points: [[400, 400]], newStroke: true }) })
  tickRaf(16.67)
  tickRaf(60.0) // Genuine 60 ms dropped frame while drawing!
  for (let f = 0; f < 30; f++) tickRaf(16.67)
  await Promise.all(inflightPosts.splice(0))

  const finalSummary = await srv.close()
  assert.equal(finalSummary.sse.slowFramesOver34ms, 1)
})
