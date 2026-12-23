import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { startFixtureServer, makeFixtureQr } from './fixture-server.mjs'
import { loadContent } from './content.mjs'
import { createRoom } from './room.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const appJsSource = fs.readFileSync(path.join(MODULE_DIR, 'public/app.js'), 'utf8')
const appCssSource = fs.readFileSync(path.join(MODULE_DIR, 'public/app.css'), 'utf8')
const appHtmlSource = fs.readFileSync(path.join(MODULE_DIR, 'public/index.html'), 'utf8')
const screenJsSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/screen.js'), 'utf8')
const screenCssSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/screen.css'), 'utf8')
const screenHtmlSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/party.html'), 'utf8')

function loadAppExports() {
  const ctx = { module: { exports: {} }, console, Date, Math, Number, Array, Object, Set, Map, Promise, JSON, RegExp }
  ctx.exports = ctx.module.exports
  ctx.globalThis = ctx
  vm.runInNewContext(appJsSource, ctx)
  return ctx.HafaGameApp
}

function loadScreenExports() {
  const ctx = { module: { exports: {} }, console, Date, Math, Number, Array, Object, JSON, RegExp }
  ctx.exports = ctx.module.exports
  vm.runInNewContext(screenJsSource, ctx)
  return ctx.HafaGameScreen
}

function makeSeededRandom(seed = 123456) {
  let x = seed >>> 0
  return () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0
    return x / 0x1_0000_0000
  }
}

async function openSseReader(url, headers = {}) {
  const controller = new AbortController()
  const res = await fetch(url, { headers, signal: controller.signal })
  assert.equal(res.status, 200, `SSE ${url} expected 200, got ${res.status}`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const events = []

  async function nextEvent(timeoutMs = 3000) {
    if (events.length > 0) return events.shift()
    const deadline = Date.now() + timeoutMs
    while (events.length === 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error(`Timed out waiting for SSE event from ${url}`)
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`SSE read timeout on ${url}`)), remaining)),
      ])
      if (chunk.done) return null
      buf += decoder.decode(chunk.value, { stream: true })
      let idx
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        let event = 'message'
        const dataLines = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        events.push({ event, data: dataLines.join('\n') })
      }
    }
    return events.shift()
  }

  function close() {
    try { reader.cancel().catch(() => {}) } catch {}
    controller.abort()
  }

  return { res, nextEvent, close }
}

// ---------------------------------------------------------------------------
// 1. Drawing batcher: sampling, distance filter, 128-pt split, 1 in-flight,
//    resend same batch+seq on lost reply, 400 drop+new line, Clear waits
// ---------------------------------------------------------------------------
test('drawing batcher enforces 60 Hz sampling, 4-unit distance, 128-point max, and 1 request in flight', async () => {
  const App = loadAppExports()
  const sent = []
  let resolveFirst = null
  const batcher = App.createDrawBatcher({
    onSendBatch: batch => {
      sent.push(JSON.parse(JSON.stringify(batch)))
      if (sent.length === 1) {
        return new Promise(resolve => { resolveFirst = resolve })
      }
      return Promise.resolve({ ok: true, status: 200, data: { expectedSeq: batch.seq + 1 } })
    },
  })

  // Start at (100, 100) at t=0
  assert.deepEqual(Array.from(batcher.startStroke(1, 100.4, 99.6, 0)), [100, 100])
  // Too soon (< 16 ms): dropped
  assert.equal(batcher.moveStroke(150, 150, 10), null)
  // Too close (distance^2 = 3^2 + 2^2 = 13 < 16): dropped
  assert.equal(batcher.moveStroke(103, 102, 20), null)
  // Exact 4 units (distance^2 = 16): accepted
  assert.deepEqual(Array.from(batcher.moveStroke(104, 100, 20)), [104, 100])

  // Flush starts batch 1 and holds it in flight
  const p1 = batcher.flush()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].seq, 1)
  assert.deepEqual(sent[0].ops, [{ op: 'start', color: 1, points: [[100, 100], [104, 100]] }])

  // Queue 140 more points while batch 1 is in flight
  for (let i = 1; i <= 140; i++) {
    const x = 104 + (i * 5) % 800
    const y = 100 + Math.floor(i / 20) * 20
    batcher.moveStroke(x, y, 20 + i * 20)
  }
  batcher.endStroke()

  // Flushing while inFlight must NOT start a second request
  assert.equal(batcher.flush(), null)
  assert.equal(sent.length, 1)

  // Complete batch 1
  resolveFirst({ ok: true, status: 200, data: { expectedSeq: 2 } })
  await p1

  // Batch 2 must cap at 128 points and use 'extend'
  await batcher.flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].seq, 2)
  assert.equal(sent[1].ops[0].op, 'extend')
  assert.equal(sent[1].ops[0].points.length, 128)

  // Batch 3 sends remaining 12 points + 'end'
  await batcher.flush()
  assert.equal(sent.length, 3)
  assert.equal(sent[2].seq, 3)
  assert.equal(sent[2].ops[0].op, 'extend')
  assert.equal(sent[2].ops[0].points.length, 12)
  assert.deepEqual(sent[2].ops[1], { op: 'end' })
})

test('drawing batcher resends exact same batch+seq on lost reply, drops+restarts line on 400, and Clear waits for in-flight', async () => {
  const App = loadAppExports()
  const calls = []
  let attempt = 0
  let resolveSlow = null
  let cleared = 0
  let pageFullMsg = null

  const batcher = App.createDrawBatcher({
    onSendBatch: batch => {
      attempt += 1
      calls.push({ kind: 'batch', seq: batch.seq, ops: JSON.parse(JSON.stringify(batch.ops)) })
      if (attempt === 1) return Promise.resolve({ ok: false, status: 0, data: null }) // lost reply
      if (attempt === 2) return Promise.resolve({ ok: true, status: 200, data: { expectedSeq: batch.seq + 1 } })
      if (attempt === 3) return Promise.resolve({ ok: false, status: 400, data: { code: 'invalid-op' } })
      if (attempt === 4) return new Promise(resolve => { resolveSlow = resolve })
      return Promise.resolve({ ok: false, status: 409, data: { code: 'page-full', message: App.MESSAGES.pageFull } })
    },
    onSendClear: () => {
      calls.push({ kind: 'clear' })
      return Promise.resolve({ ok: true, status: 200 })
    },
    onCleared: () => { cleared += 1 },
    onPageFull: msg => { pageFullMsg = msg },
  })

  // 1. Lost reply -> resend same seq & ops
  batcher.startStroke(2, 50, 50, 0)
  batcher.moveStroke(80, 50, 20)
  await batcher.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].seq, 1)

  await batcher.flush()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].seq, 1)
  assert.deepEqual(calls[1].ops, calls[0].ops)

  // 2. 400 -> drops batch and starts a new line on next point
  batcher.moveStroke(120, 50, 40)
  await batcher.flush()
  assert.equal(calls[2].seq, 2)
  assert.equal(calls[2].ops[0].op, 'extend')
  assert.equal(batcher.getState().serverLineOpen, false)

  // Next move must start a brand new 'start' op instead of 'extend'
  batcher.moveStroke(160, 50, 60)
  const slowPromise = batcher.flush()
  assert.equal(calls[3].seq, 2)
  assert.equal(calls[3].ops[0].op, 'start')

  // 3. Clear while batch is in flight -> waits until batch settles!
  batcher.requestClear()
  assert.equal(calls.filter(c => c.kind === 'clear').length, 0)
  resolveSlow({ ok: true, status: 200, data: { expectedSeq: 3 } })
  await slowPromise
  assert.equal(calls.filter(c => c.kind === 'clear').length, 1)
  assert.equal(cleared, 1)

  // 4. Page full -> notifies callback and halts further strokes until clear
  batcher.startStroke(0, 10, 10, 100)
  await batcher.flush()
  assert.equal(pageFullMsg, App.MESSAGES.pageFull)
  assert.equal(batcher.startStroke(0, 20, 20, 120), null)
})

// ---------------------------------------------------------------------------
// 2. Reconnect timing (1 s, 2 s, 4 s, 4 s...) and 9 s silence constant
// ---------------------------------------------------------------------------
test('both phone and TV use exact 1s, 2s, 4s reconnect backoff and 9s silence watchdog', () => {
  const App = loadAppExports()
  const Screen = loadScreenExports()

  assert.equal(App.SILENCE_TIMEOUT_MS, 9000)
  assert.equal(Screen.SILENCE_TIMEOUT_MS, 9000)
  assert.equal(App.HERE_INTERVAL_MS, 3000)

  for (const mod of [App, Screen]) {
    assert.equal(mod.reconnectDelay(0), 1000)
    assert.equal(mod.reconnectDelay(1), 2000)
    assert.equal(mod.reconnectDelay(2), 4000)
    assert.equal(mod.reconnectDelay(3), 4000)
    assert.equal(mod.reconnectDelay(25), 4000)
  }
})

// ---------------------------------------------------------------------------
// 3. Screen routing: every real room view maps to the right TV & phone screen
// ---------------------------------------------------------------------------
test('screenForView and phoneScreenForState map every real room stage accurately', () => {
  const App = loadAppExports()
  const Screen = loadScreenExports()
  const content = loadContent()
  const rand = makeSeededRandom(42)
  let t = 1000
  const room = createRoom({ now: t, random: rand, packs: content.packs, avatars: content.avatars })
  const code = room.getState().code

  // Empty lobby
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'lobby')
  assert.equal(
    App.phoneScreenForState({ checkedSession: true, view: room.view({ role: 'player', tokenHash: 'unjoined' }, t) }),
    'code-entry',
  )
  assert.equal(
    App.phoneScreenForState({
      checkedSession: true,
      view: room.view({ role: 'player', tokenHash: 'unjoined' }, t),
      roomInfo: { code, full: false, avatars: content.avatars, takenAvatars: [] },
    }),
    'avatar-pick',
  )

  // Join two players
  room.dispatch({ type: 'join', code, tokenHash: 'h1', avatar: 'avatar-01' }, t, rand)
  room.dispatch({ type: 'join', code, tokenHash: 'h2', avatar: 'avatar-02' }, t, rand)
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'lobby')

  // Start Match-Up -> get-ready -> question -> reveal
  const stageLobby = room.getState().stageNumber
  room.dispatch({ type: 'start-game', tokenHash: 'h1', game: 'match', packId: 'kids', stage: stageLobby }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-countdown')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-get-ready')

  // Latecomer joins mid-question
  t += 3000
  room.tick(t, rand)
  room.dispatch({ type: 'join', code, tokenHash: 'h3', avatar: 'avatar-03' }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-question')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-question')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h3' }, t) }), 'late-joiner')

  // Advance to reveal
  t += 31_000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h3' }, t) }), 'late-joiner')

  // Advance 3 idle rounds to reach results
  for (let i = 0; i < 12; i++) {
    if (room.getState().status === 'results') break
    t = room.nextDeadline()
    room.tick(t, rand)
  }
  assert.equal(room.getState().status, 'results')
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'results')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'results')

  // Start Draw and Guess -> ready -> draw-watch -> draw-guess -> reveal
  room.dispatch({ type: 'start-game', tokenHash: 'h1', game: 'draw', packId: 'kids', stage: room.getState().stageNumber }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-ready')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-ready')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-watch')

  t += 5000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-watch')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-canvas')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-watch')

  t += 5000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-guess')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-canvas')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-guess')

  // Remove h3 -> removed screen
  room.dispatch({ type: 'remove-player', tokenHash: 'h1', targetPlayerId: 'p3' }, t, rand)
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h3' }, t) }), 'removed')

  // Host skips -> reveal
  t += 100
  room.dispatch({ type: 'skip-drawing', tokenHash: 'h1', stage: room.getState().stageNumber }, t, rand)
  // h1 is the drawer, only host can skip (h1 IS host, allowed!)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-reveal')

  // Terminal states
  assert.equal(App.phoneScreenForState({ terminal: 'replaced' }), 'replaced')
  assert.equal(App.phoneScreenForState({ terminal: 'full' }), 'full')
  assert.equal(App.phoneScreenForState({ view: { open: false } }), 'closed')

  // Close room
  room.dispatch({ type: 'close', reason: 'tv-end-game' }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'closed')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'closed')
})

// ---------------------------------------------------------------------------
// 4. Security & markup safety: no innerHTML, player names only via textContent
// ---------------------------------------------------------------------------
test('no innerHTML/document.write anywhere and malicious markup in names renders only as plain text', () => {
  for (const [label, src] of [['app.js', appJsSource], ['screen.js', screenJsSource]]) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, `${label} must never inject HTML`)
  }

  const App = loadAppExports()
  const Screen = loadScreenExports()
  const evilName = '<img src=x onerror=alert(1)>'
  assert.equal(Screen.playerDisplayName({ name: evilName, avatar: 'avatar-01' }), evilName)
  // safeArtSrc rejects path traversal and markup keys
  assert.equal(App.safeArtSrc('../etc/passwd'), '')
  assert.equal(App.safeArtSrc('<script>'), '')
  assert.equal(App.safeArtSrc('dog'), '/art/dog.svg')
  assert.equal(Screen.safeArtSrc('../evil'), '')
  assert.equal(Screen.safeArtSrc('avatar-01'), '/art/avatar-01.svg')
})

// ---------------------------------------------------------------------------
// 5. Every art key referenced in pages exists in games/art/
// ---------------------------------------------------------------------------
test('every art key referenced by phone and screen pages exists in games/art/', () => {
  const content = loadContent()
  const App = loadAppExports()
  const Screen = loadScreenExports()

  // All 12 avatars have labels and existing SVGs
  for (const avatarKey of content.avatars) {
    assert.ok(content.art.has(avatarKey), `Missing SVG for ${avatarKey}`)
    assert.notEqual(App.avatarLabel(avatarKey), 'Player', `Missing phone label for ${avatarKey}`)
    assert.notEqual(Screen.avatarLabel(avatarKey), 'Player', `Missing screen label for ${avatarKey}`)
  }

  // All kids pack keys have existing SVGs and non-empty labels
  for (const entry of content.kidsPack.entries) {
    assert.ok(content.art.has(entry.key), `Missing SVG for ${entry.key}`)
    assert.ok(App.artLabel(entry.key).length > 0)
    assert.ok(Screen.artLabel(entry.key).length > 0)
  }

  // Any literal art key referenced in app.js / screen.js / HTML exists
  const literalArtCalls = [...appJsSource.matchAll(/makeArtImg\('([a-z0-9-]+)'/g), ...screenJsSource.matchAll(/makeArtImg\('([a-z0-9-]+)'/g)]
  assert.ok(literalArtCalls.length > 0)
  for (const match of literalArtCalls) {
    assert.ok(content.art.has(match[1]), `Referenced art key "${match[1]}" does not exist in games/art/`)
  }
})

// ---------------------------------------------------------------------------
// 6. Accessibility, reduced motion, zero scroll/zoom while playing, TV-safe CSS/JS
// ---------------------------------------------------------------------------
test('VoiceOver labels, reduced motion, no scroll/zoom while playing, and TV CSS/JS constraints hold', () => {
  // Reduced motion media query in both stylesheets
  assert.match(appCssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(screenCssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)

  // Phone no scroll / zoom / pull-to-refresh while playing
  assert.match(appCssSource, /overscroll-behavior:\s*none/)
  assert.match(appCssSource, /touch-action:\s*manipulation/)
  assert.match(appCssSource, /body\.playing-locked[\s\S]*overflow:\s*hidden/)
  assert.match(appCssSource, /body\.playing-locked[\s\S]*touch-action:\s*none/)
  assert.match(appCssSource, /-webkit-touch-callout:\s*none/)
  assert.match(appHtmlSource, /viewport-fit=cover/)

  // VoiceOver / ARIA labels on interactive controls
  assert.match(appJsSource, /aria-label',\s*'Play Picture Match-Up'/)
  assert.match(appJsSource, /aria-label',\s*'Play again'/)
  assert.match(appJsSource, /aria-label',\s*'Clear drawing'/)
  assert.match(appJsSource, /aria-label',\s*'Drawing canvas'/)
  assert.match(appJsSource, /aria-label',\s*'4-letter room code'/)
  assert.match(appJsSource, /aria-label',\s*'Your name'/)
  assert.match(appJsSource, /aria-label',\s*'Leave game'/)
  assert.match(appJsSource, /aria-pressed/)
  assert.match(appJsSource, /aria-expanded/)
  assert.match(screenHtmlSource, /aria-label="End game"/)
  assert.match(screenHtmlSource, /role="dialog"/)
  assert.match(screenJsSource, /aria-label',\s*'Live drawing canvas'/)

  // Phone UI copy never says "wrong" to players (error codes like wrong-code/wrong-stage are internal)
  const App = loadAppExports()
  for (const msg of Object.values(App.MESSAGES)) {
    assert.doesNotMatch(msg, /\bwrong\b/i, `User-facing message must not say "wrong": ${msg}`)
  }
  assert.doesNotMatch(appJsSource, /'[^']*\bwrong\b(?![-_])[^']*'/i, 'Phone UI must not say "wrong"')

  // TV CSS must have NO gap, NO inset, NO position: fixed
  const cssNoComments = screenCssSource.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])(?:row-|column-)?gap\s*:/, 'screen.css must not use gap')
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])inset\s*:/, 'screen.css must not use inset')
  assert.doesNotMatch(cssNoComments, /position\s*:\s*fixed/, 'screen.css must not use position: fixed')

  // TV JS must stay ES5-compatible (no const/let, no arrow functions, no template literals)
  const jsNoComments = screenJsSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(jsNoComments, /\b(?:const|let|class|async|await)\b/, 'screen.js must keep ES5 script style')
  assert.doesNotMatch(jsNoComments, /=>/, 'screen.js must not use arrow functions')
  assert.doesNotMatch(jsNoComments, /`/, 'screen.js must not use template literals')
})

// ---------------------------------------------------------------------------
// 7. Fixture server end-to-end: real room, SSE streams, tab takeover,
//    drawing live events, negative security/error checks, end-game + auto-restart
// ---------------------------------------------------------------------------
test('fixture-server serves pages, streams real room & drawing events, enforces Host/Origin/errors, and auto-restarts after End game', async () => {
  const srv = await startFixtureServer({
    random: makeSeededRandom(99),
    restartDelayMs: 120,
    manualClock: true,
  })
  const openStreams = []
  try {
    // 1. Static pages and security headers
    const screenPage = await fetch(`${srv.screenUrl}/`)
    assert.equal(screenPage.status, 200)
    assert.match(screenPage.headers.get('content-security-policy'), /default-src 'none'/)
    assert.equal(screenPage.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(screenPage.headers.get('cache-control'), 'no-store')

    const phonePage = await fetch(`${srv.guestUrl}/`)
    assert.equal(phonePage.status, 200)
    assert.match(phonePage.headers.get('content-security-policy'), /script-src 'self'/)

    const artRes = await fetch(`${srv.guestUrl}/art/dog.svg`)
    assert.equal(artRes.status, 200)
    assert.match(artRes.headers.get('content-type'), /image\/svg\+xml/)

    // Missing art -> 404
    const missingArt = await fetch(`${srv.guestUrl}/art/nope.svg`)
    assert.equal(missingArt.status, 404)

    // Bad Origin on write -> 403
    const badOrigin = await fetch(`${srv.guestUrl}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    })
    assert.equal(badOrigin.status, 403)

    // 2. Screen SSE stream gets room (33x33 QR) and initial lobby state
    const tvSse = await openSseReader(`${srv.screenUrl}/stream`)
    openStreams.push(tvSse)
    const evRoom = await tvSse.nextEvent()
    assert.equal(evRoom.event, 'room')
    const roomPayload = JSON.parse(evRoom.data)
    assert.equal(roomPayload.code, srv.getCode())
    assert.equal(roomPayload.address, `${srv.guestUrl}/`)
    assert.equal(roomPayload.qr.length, 33)
    assert.ok(roomPayload.qr.every(r => r.length === 33 && /^[01]+$/.test(r)))

    const evState = await tvSse.nextEvent()
    assert.equal(evState.event, 'state')
    assert.equal(JSON.parse(evState.data).status, 'lobby')

    // 3. Phone session -> wrong code 404 -> room info -> join -> stream -> tab replaced
    const sessRes = await fetch(`${srv.guestUrl}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl },
      body: '{}',
    })
    assert.equal(sessRes.status, 200)
    const cookie = sessRes.headers.get('set-cookie').split(';')[0]
    assert.ok(cookie.startsWith('hafagame='))
    assert.equal((await sessRes.json()).status, 'unjoined')

    // Wrong code -> 404
    const wrongCode = await fetch(`${srv.guestUrl}/api/room`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({ code: 'ZZZZ' }),
    })
    assert.equal(wrongCode.status, 404)

    // Stream before join -> 409
    const earlyStream = await fetch(`${srv.guestUrl}/api/stream`, { headers: { Cookie: cookie } })
    assert.equal(earlyStream.status, 409)

    // Join as avatar-01
    const joinRes = await fetch(`${srv.guestUrl}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({ code: srv.getCode(), avatar: 'avatar-01' }),
    })
    assert.equal(joinRes.status, 200)

    const p1SseA = await openSseReader(`${srv.guestUrl}/api/stream`, { Cookie: cookie })
    openStreams.push(p1SseA)
    const connAEv = await p1SseA.nextEvent()
    assert.equal(connAEv.event, 'connection')
    const connA = loadAppExports().parseConnectionEvent(connAEv.data)
    assert.ok(connA)
    const p1State = await p1SseA.nextEvent()
    assert.equal(p1State.event, 'state')
    assert.equal(JSON.parse(p1State.data).you.isHost, true)

    // Second tab replaces first tab -> old tab gets 'replaced', old connectionId gets 409
    const p1SseB = await openSseReader(`${srv.guestUrl}/api/stream`, { Cookie: cookie })
    openStreams.push(p1SseB)
    const connB = loadAppExports().parseConnectionEvent((await p1SseB.nextEvent()).data)
    await p1SseB.nextEvent() // state
    const replacedEv = await p1SseA.nextEvent()
    assert.equal(replacedEv.event, 'replaced')

    const staleHere = await fetch(`${srv.guestUrl}/api/here`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({ connection: connA }),
    })
    assert.equal(staleHere.status, 409)

    // Unknown /api/do type -> 400
    const badDo = await fetch(`${srv.guestUrl}/api/do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({ connection: connB, type: 'close' }),
    })
    assert.equal(badDo.status, 400)

    // 4. Add bot player, start Draw and Guess, draw a batch and confirm TV gets 'draw' and 'clear' without 'drawing' in 'state'
    srv.addBotPlayer({ avatar: 'avatar-02', name: 'Bot Two' })
    const startDraw = await fetch(`${srv.guestUrl}/api/do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({
        connection: connB,
        type: 'start-game',
        game: 'draw',
        packId: 'kids',
        stage: srv.getRoom().getState().stageNumber,
      }),
    })
    assert.equal(startDraw.status, 200)
    srv.advanceTime(5000) // ready -> draw-watch

    const drawBatchRes = await fetch(`${srv.guestUrl}/api/do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({
        connection: connB,
        type: 'draw-batch',
        stage: srv.getRoom().getState().stageNumber,
        seq: 1,
        ops: [{ op: 'start', color: 1, points: [[100, 100], [200, 200]] }],
      }),
    })
    assert.equal(drawBatchRes.status, 200)

    const drawClearRes = await fetch(`${srv.guestUrl}/api/do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie },
      body: JSON.stringify({
        connection: connB,
        type: 'draw-clear',
        stage: srv.getRoom().getState().stageNumber,
      }),
    })
    assert.equal(drawClearRes.status, 200)

    // Drain TV stream events and verify we saw draw + clear, and no 'drawing' field inside 'state'
    let sawDraw = false
    let sawClear = false
    for (let i = 0; i < 20; i++) {
      const ev = await tvSse.nextEvent(1000)
      if (!ev) break
      if (ev.event === 'state') {
        const parsed = JSON.parse(ev.data)
        assert.equal(Object.hasOwn(parsed, 'drawing'), false, 'TV state SSE must strip drawing field')
      } else if (ev.event === 'draw') {
        sawDraw = true
      } else if (ev.event === 'clear') {
        sawClear = true
        break
      }
    }
    assert.equal(sawDraw, true)
    assert.equal(sawClear, true)

    // 5. POST /key {"key":"end"} closes room, sends closed state, then auto-starts new room
    const oldCode = srv.getCode()
    const keyRes = await fetch(`${srv.screenUrl}/key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.screenUrl },
      body: JSON.stringify({ key: 'end' }),
    })
    assert.equal(keyRes.status, 200)

    let sawClosed = false
    let sawRestartRoom = false
    for (let i = 0; i < 15; i++) {
      const ev = await tvSse.nextEvent(2000)
      if (!ev) break
      if (ev.event === 'state' && JSON.parse(ev.data).status === 'closed') sawClosed = true
      if (ev.event === 'room' && sawClosed) {
        const nextRoom = JSON.parse(ev.data)
        assert.equal(nextRoom.qr.length, 33)
        sawRestartRoom = true
        break
      }
    }
    assert.equal(sawClosed, true)
    assert.equal(sawRestartRoom, true)
    assert.ok(srv.getCode().length === 4)
    assert.ok(typeof oldCode === 'string')
  } finally {
    for (const s of openStreams) s.close()
    await srv.close()
  }
})

test('makeFixtureQr always outputs a valid 33x33 binary matrix', () => {
  const qr = makeFixtureQr('https://games.example:8756/#BCDF')
  assert.equal(qr.length, 33)
  for (const row of qr) {
    assert.equal(row.length, 33)
    assert.match(row, /^[01]{33}$/)
  }
})
