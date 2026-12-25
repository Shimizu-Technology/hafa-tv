import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { startFixtureServer } from './fixture-server.mjs'
import { loadContent } from './content.mjs'
import { encodeQR } from './qr.mjs'
import { createRoom } from './room.mjs'
import { DEFAULT_PUBLIC_DIR, DEFAULT_SCREEN_DIR, startGames } from './server.mjs'
import { openBrowser } from './test-browser.mjs'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const appJsSource = fs.readFileSync(path.join(MODULE_DIR, 'public/app.js'), 'utf8')
const appCssSource = fs.readFileSync(path.join(MODULE_DIR, 'public/app.css'), 'utf8')
const appHtmlSource = fs.readFileSync(path.join(MODULE_DIR, 'public/index.html'), 'utf8')
const screenJsSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/screen.js'), 'utf8')
const screenCssSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/screen.css'), 'utf8')
const screenHtmlSource = fs.readFileSync(path.join(MODULE_DIR, 'screen/party.html'), 'utf8')
const fixtureSource = fs.readFileSync(path.join(MODULE_DIR, 'fixture-server.mjs'), 'utf8')
const LOOPBACK_IFACE = process.platform === 'darwin' ? 'lo0' : 'lo'

function loadAppExports() {
  const ctx = {
    module: { exports: {} },
    console, Date, Math, Number, Array, Object, Set, Map, Promise, JSON, RegExp,
    AbortController, setTimeout, clearTimeout,
  }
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

function makeTempTlsIdentity(dir, hostName) {
  fs.mkdirSync(dir, { mode: 0o750 })
  const config = path.join(dir, 'openssl.cnf')
  fs.writeFileSync(
    config,
    `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=${hostName}\n[ext]\nsubjectAltName=DNS:${hostName}\n`,
  )
  execFileSync('openssl', [
    'req', '-config', config, '-new', '-newkey', 'rsa:2048', '-nodes',
    '-x509', '-days', '1',
    '-out', path.join(dir, 'cert.pem'),
    '-keyout', path.join(dir, 'key.pem'),
  ], { stdio: 'ignore' })
  const identity = path.join(dir, 'identity.pem')
  fs.writeFileSync(
    identity,
    Buffer.concat([fs.readFileSync(path.join(dir, 'cert.pem')), fs.readFileSync(path.join(dir, 'key.pem'))]),
  )
  fs.chmodSync(identity, 0o640)
  return dir
}

// ---------------------------------------------------------------------------
// 1. Drawing batcher: sampling, distance filter, 128-pt split, 1 in-flight,
//    real server `{ error, expectedSeq }` refusals, not-connected resend, 400, Clear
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

  assert.deepEqual(Array.from(batcher.startStroke(1, 100.4, 99.6, 0)), [100, 100])
  assert.equal(batcher.moveStroke(150, 150, 10), null)
  assert.equal(batcher.moveStroke(103, 102, 20), null)
  assert.deepEqual(Array.from(batcher.moveStroke(104, 100, 20)), [104, 100])

  const p1 = batcher.flush()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].seq, 1)
  assert.deepEqual(sent[0].ops, [{ op: 'start', color: 1, points: [[100, 100], [104, 100]] }])

  for (let i = 1; i <= 140; i++) {
    const x = 104 + (i * 5) % 800
    const y = 100 + Math.floor(i / 20) * 20
    batcher.moveStroke(x, y, 20 + i * 20)
  }
  batcher.endStroke()

  assert.equal(batcher.flush(), null)
  assert.equal(sent.length, 1)

  resolveFirst({ ok: true, status: 200, data: { expectedSeq: 2 } })
  await p1

  await batcher.flush()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].seq, 2)
  assert.equal(sent[1].ops[0].op, 'extend')
  assert.equal(sent[1].ops[0].points.length, 128)

  await batcher.flush()
  assert.equal(sent.length, 3)
  assert.equal(sent[2].seq, 3)
  assert.equal(sent[2].ops[0].op, 'extend')
  assert.equal(sent[2].ops[0].points.length, 12)
  assert.deepEqual(sent[2].ops[1], { op: 'end' })
})

test('drawing batcher handles real server {error,...} refusals, resends same batch+seq on not-connected/lost reply, and Clear waits', async () => {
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
      if (attempt === 2) return Promise.resolve({ ok: false, status: 409, data: { error: 'not-connected' } }) // Wi-Fi blink
      if (attempt === 3) return Promise.resolve({ ok: true, status: 200, data: { expectedSeq: batch.seq + 1 } })
      if (attempt === 4) return Promise.resolve({ ok: false, status: 400, data: { error: 'invalid-op' } })
      if (attempt === 5) return new Promise(resolve => { resolveSlow = resolve })
      if (attempt === 6) return Promise.resolve({ ok: false, status: 409, data: { error: 'batch-gap', expectedSeq: 9 } })
      return Promise.resolve({ ok: false, status: 409, data: { error: 'page-full', message: App.MESSAGES.pageFull } })
    },
    onSendClear: () => {
      calls.push({ kind: 'clear' })
      return Promise.resolve({ ok: true, status: 200 })
    },
    onCleared: () => { cleared += 1 },
    onPageFull: msg => { pageFullMsg = msg },
  })

  // 1. Lost reply -> resend same seq & ops; then 409 not-connected -> resend SAME seq & ops on new connection!
  batcher.startStroke(2, 50, 50, 0)
  batcher.moveStroke(80, 50, 20)
  await batcher.flush()
  assert.equal(calls[0].seq, 1)

  await batcher.flush()
  assert.equal(calls[1].seq, 1)
  assert.deepEqual(calls[1].ops, calls[0].ops)

  await batcher.flush()
  assert.equal(calls[2].seq, 1)
  assert.deepEqual(calls[2].ops, calls[0].ops)

  // 2. 400 -> drops batch and starts a new line on next point
  batcher.moveStroke(120, 50, 40)
  await batcher.flush()
  assert.equal(calls[3].seq, 2)
  assert.equal(calls[3].ops[0].op, 'extend')
  assert.equal(batcher.getState().serverLineOpen, false)

  batcher.moveStroke(160, 50, 60)
  const slowPromise = batcher.flush()
  assert.equal(calls[4].seq, 2)
  assert.equal(calls[4].ops[0].op, 'start')

  // 3. Clear waits for in-flight batch
  batcher.requestClear()
  assert.equal(calls.filter(c => c.kind === 'clear').length, 0)
  resolveSlow({ ok: true, status: 200, data: { expectedSeq: 3 } })
  await slowPromise
  assert.equal(calls.filter(c => c.kind === 'clear').length, 1)
  assert.equal(cleared, 1)

  // 4. 409 batch-gap reads top-level `expectedSeq`
  batcher.startStroke(0, 10, 10, 100)
  await batcher.flush()
  assert.equal(batcher.getState().nextSeq, 9)

  // 5. 409 page-full reads `error: 'page-full'` + `message`
  batcher.startStroke(0, 20, 20, 120)
  await batcher.flush()
  assert.equal(pageFullMsg, App.MESSAGES.pageFull)
  assert.equal(batcher.startStroke(0, 30, 30, 140), null)
})

// ---------------------------------------------------------------------------
// 2. Reconnect timing, refusal classification (not-connected vs replaced),
//    hashchange restart rules, and party invite copy
// ---------------------------------------------------------------------------
test('reconnect timing, not-connected vs replaced classification, hashchange rules, and party copy', () => {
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
  }

  // Item 2 & 3: exact server refusal classification
  assert.equal(App.classifyConnectionError({ ok: false, status: 409, data: { error: 'not-connected' } }, 'c1', 'c1'), 'reconnect')
  assert.equal(App.classifyConnectionError({ ok: false, status: 409, data: { error: 'replaced' } }, 'c1', 'c1'), 'replaced')
  // Stale connection ID answers MUST be ignored (never show "Playing in another tab")
  assert.equal(App.classifyConnectionError({ ok: false, status: 409, data: { error: 'replaced' } }, 'c1', 'c2'), 'ignore')
  assert.equal(App.classifyConnectionError({ ok: false, status: 409, data: { error: 'replaced' } }, 'c1', null), 'ignore')
  assert.equal(App.classifyConnectionError({ ok: false, status: 409, data: { error: 'not-connected' } }, 'c1', 'c2'), 'ignore')
  // Room-level terminal refusals always apply
  assert.equal(App.classifyConnectionError({ ok: false, status: 410, data: { error: 'room-closed' } }, 'c1', 'c2'), 'closed')
  assert.equal(App.classifyConnectionError({ ok: false, status: 403, data: { error: 'player-removed' } }, 'c1', 'c2'), 'removed')

  // Item 5: hashchange restarts on any screen except an active game
  assert.equal(App.shouldRestartOnHashChange({ terminal: 'closed', view: { status: 'closed' } }, 'BCDF'), true)
  assert.equal(App.shouldRestartOnHashChange({ terminal: 'removed', view: null }, 'BCDF'), true)
  assert.equal(App.shouldRestartOnHashChange({ terminal: 'replaced', view: { status: 'playing' } }, 'BCDF'), true)
  assert.equal(App.shouldRestartOnHashChange({ terminal: null, view: { status: 'lobby' } }, 'BCDF'), true)
  assert.equal(App.shouldRestartOnHashChange({ terminal: null, view: { status: 'results' } }, 'BCDF'), true)
  assert.equal(App.shouldRestartOnHashChange({ terminal: null, view: { status: 'playing' } }, 'BCDF'), false)
  assert.equal(App.shouldRestartOnHashChange({ terminal: 'closed', view: null }, 'AB'), false)

  // Item 6 & 13: party feel copy ("Scan to play" on lobby, "Scan to join the next round" after) and results newcomers
  assert.equal(Screen.partyInviteCopy({ status: 'lobby', seatsMax: 8, players: [{ id: 'p1' }] }), 'Scan to play')
  assert.equal(Screen.partyInviteCopy({ status: 'results', seatsMax: 8, players: [{ id: 'p1' }, { id: 'p2' }] }), 'Scan to join the next round')
  assert.equal(
    Screen.partyInviteCopy({ status: 'lobby', seatsMax: 8, players: Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}` })) }),
    '8 of 8 playing. Take turns!',
  )

  // Item 10 & 11: rate limit copy and strict parseConnectionEvent format
  assert.equal(App.MESSAGES.rateLimited, 'Wait a moment, then try again.')
  assert.equal(App.parseConnectionEvent('{"connection":"c123"}'), 'c123')
  assert.equal(App.parseConnectionEvent('c123'), null)
  assert.equal(App.parseConnectionEvent('{"connectionId":"c123"}'), null)
  assert.equal(App.parseConnectionEvent('{"id":"c123"}'), null)
  assert.deepEqual(
    JSON.parse(JSON.stringify(Screen.resultsNewcomers({
      standings: [{ id: 'p1', avatar: 'avatar-01', score: 10 }],
      players: [
        { id: 'p1', avatar: 'avatar-01', name: 'One' },
        { id: 'p2', avatar: 'avatar-02', name: 'Newcomer' },
      ],
    }))),
    [{ id: 'p2', avatar: 'avatar-02', name: 'Newcomer' }],
  )

  // Item 1 & 4: request timeout constant and stage-bound confirm dialog check
  assert.equal(App.REQUEST_TIMEOUT_MS, 5000)
  assert.equal(App.shouldCloseConfirmForStage(4, { status: 'playing', stageNumber: 4 }), false)
  assert.equal(App.shouldCloseConfirmForStage(4, { status: 'playing', stageNumber: 5 }), true)
  assert.equal(App.shouldCloseConfirmForStage(4, { status: 'closed', stageNumber: 4 }), true)
})

test('postJsonWithFetch aborts a hanging request after timeout so reconnect is never stuck', async () => {
  const App = loadAppExports()
  let aborted = false
  const hangingFetch = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => {
      aborted = true
      reject(new Error('aborted'))
    })
  })
  const started = Date.now()
  const res = await App.postJsonWithFetch(hangingFetch, '/api/session', {}, 40)
  const elapsed = Date.now() - started
  assert.equal(aborted, true)
  assert.equal(res.ok, false)
  assert.equal(res.status, 0)
  assert.ok(elapsed < 1000, `expected fast abort, took ${elapsed}ms`)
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
  const howTo = { status: 'playing', stage: 'how-to', game: 'match' }
  assert.deepEqual([Screen.screenForView(howTo), App.phoneScreenForState({ view: { viewer: 'player', ...howTo } })], ['how-to', 'how-to'])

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

  room.dispatch({ type: 'join', code, tokenHash: 'h1', avatar: 'avatar-01' }, t, rand)
  room.dispatch({ type: 'join', code, tokenHash: 'h2', avatar: 'avatar-02' }, t, rand)
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'lobby')

  const stageLobby = room.getState().stageNumber
  room.dispatch({ type: 'start-game', tokenHash: 'h1', game: 'match', packId: 'kids', stage: stageLobby }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-countdown')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-get-ready')

  t += 3000
  room.tick(t, rand)
  room.dispatch({ type: 'join', code, tokenHash: 'h3', avatar: 'avatar-03' }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-question')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-question')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h3' }, t) }), 'late-joiner')

  t += 31_000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'match-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'match-reveal')

  for (let i = 0; i < 12; i++) {
    if (room.getState().status === 'results') break
    t = room.nextDeadline()
    room.tick(t, rand)
  }
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'results')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'results')

  room.dispatch({ type: 'start-game', tokenHash: 'h1', game: 'draw', packId: 'kids', stage: room.getState().stageNumber }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-ready')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-ready')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-watch')

  t += 5000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-watch')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-canvas')

  t += 5000
  room.tick(t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-guess')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-guess')

  room.dispatch({ type: 'remove-player', tokenHash: 'h1', targetPlayerId: 'p3' }, t, rand)
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h3' }, t) }), 'removed')

  t += 100
  room.dispatch({ type: 'skip-drawing', tokenHash: 'h1', stage: room.getState().stageNumber }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'draw-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'draw-drawer-reveal')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h2' }, t) }), 'draw-guesser-reveal')

  room.dispatch({ type: 'close', reason: 'tv-end-game' }, t, rand)
  assert.equal(Screen.screenForView(room.view({ role: 'tv' }, t)), 'closed')
  assert.equal(App.phoneScreenForState({ view: room.view({ role: 'player', tokenHash: 'h1' }, t) }), 'closed')
})

// ---------------------------------------------------------------------------
// 4. Security, markup safety, art keys, a11y, reduced motion, TV-safe constraints
// ---------------------------------------------------------------------------
test('no HTML from names, every art key exists, VoiceOver/a11y/reduced motion/TV rules hold, fixture is thin', () => {
  const fixtureLines = fixtureSource.trim().split('\n').length
  assert.ok(fixtureLines <= 250, `fixture-server.mjs should stay under 250 lines, got ${fixtureLines}`)

  for (const [label, src] of [['app.js', appJsSource], ['screen.js', screenJsSource]]) {
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, `${label} must never inject HTML`)
  }

  const App = loadAppExports()
  const Screen = loadScreenExports()
  const content = loadContent()

  const evilName = '<img src=x onerror=alert(1)>'
  assert.equal(Screen.playerDisplayName({ name: evilName, avatar: 'avatar-01' }), evilName)
  assert.equal(App.safeArtSrc('../etc/passwd'), '')
  assert.equal(Screen.safeArtSrc('../evil'), '')

  for (const avatarKey of content.avatars) {
    assert.ok(content.art.has(avatarKey))
    assert.notEqual(App.avatarLabel(avatarKey), 'Player')
    assert.notEqual(Screen.avatarLabel(avatarKey), 'Player')
  }
  for (const entry of content.kidsPack.entries) {
    assert.ok(content.art.has(entry.key))
  }
  const literalArtCalls = [...appJsSource.matchAll(/makeArtImg\('([a-z0-9-]+)'/g), ...screenJsSource.matchAll(/makeArtImg\('([a-z0-9-]+)'/g)]
  for (const match of literalArtCalls) {
    assert.ok(content.art.has(match[1]), `Missing art key ${match[1]}`)
  }

  assert.match(appCssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(screenCssSource, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(appCssSource, /overscroll-behavior:\s*none/)
  assert.match(appCssSource, /html,\s*body[\s\S]*?touch-action:\s*pan-y/)
  assert.match(appCssSource, /body\.playing-locked[\s\S]*overflow:\s*hidden/)
  assert.match(appCssSource, /body\.playing-locked[\s\S]*touch-action:\s*pan-y/)
  assert.doesNotMatch(appHtmlSource, /maximum-scale|user-scalable\s*=\s*no/i)
  assert.match(appHtmlSource, /viewport-fit=cover/)
  assert.match(appJsSource, /Type the four letters/)
  assert.match(screenHtmlSource, /Scan to join the next round/)
  assert.match(screenJsSource, /This game is open in another window\./)

  // Item 9: every dvh/svh/lvh declaration in app.css must have a vh fallback immediately before it
  const cssLines = appCssSource.split('\n')
  let dvhCount = 0
  for (let i = 0; i < cssLines.length; i++) {
    if (/\b\d+(?:dvh|svh|lvh)\b/.test(cssLines[i])) {
      dvhCount += 1
      const prev = i > 0 ? cssLines[i - 1] : ''
      const prop = cssLines[i].trim().split(':')[0]
      assert.ok(
        prev.trim().startsWith(`${prop}:`) && /\b\d+vh\b/.test(prev),
        `app.css:${i + 1} (${cssLines[i].trim()}) must be preceded by a vh fallback line`,
      )
    }
  }
  assert.ok(dvhCount >= 10, `expected dvh lines to be checked, saw ${dvhCount}`)

  for (const msg of Object.values(App.MESSAGES)) {
    assert.doesNotMatch(msg, /\bwrong\b/i)
  }
  assert.doesNotMatch(appJsSource, /'[^']*\bwrong\b(?![-_])[^']*'/i)

  const cssNoComments = screenCssSource.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])(?:row-|column-)?gap\s*:/)
  assert.doesNotMatch(cssNoComments, /(?:^|[;{\s])inset\s*:/)
  assert.doesNotMatch(cssNoComments, /position\s*:\s*fixed/)

  const jsNoComments = screenJsSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(jsNoComments, /\b(?:const|let|class|async|await)\b/)
  assert.doesNotMatch(jsNoComments, /=>/)
  assert.doesNotMatch(jsNoComments, /`/)
})

// ---------------------------------------------------------------------------
// 5. Thin fixture-server end-to-end: proves it uses exact real server refusals
//    ({ error, ...topLevel }), real encodeQR, not-connected vs replaced, auto-restart
// ---------------------------------------------------------------------------
test('fixture-server wraps real hub/handlers with real {error,...} refusals, real QR, and not-connected vs replaced', async () => {
  const srv = await startFixtureServer({
    random: makeSeededRandom(99),
    restartDelayMs: 120,
    manualClock: true,
  })
  const openStreams = []
  try {
    const screenPage = await fetch(`${srv.screenUrl}/`)
    assert.equal(screenPage.status, 200)
    assert.match(screenPage.headers.get('content-security-policy'), /default-src 'none'/)

    // Bad Origin -> 403 { error: 'origin-denied' }
    const badOrigin = await fetch(`${srv.guestUrl}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    })
    assert.equal(badOrigin.status, 403)
    assert.equal((await badOrigin.json()).error, 'origin-denied')

    // TV SSE gets real encodeQR 33x33 matrix
    const tvSse = await openSseReader(`${srv.screenUrl}/stream`)
    openStreams.push(tvSse)
    const evRoom = await tvSse.nextEvent()
    assert.equal(evRoom.event, 'room')
    const roomPayload = JSON.parse(evRoom.data)
    assert.deepEqual(roomPayload.qr, encodeQR(`${srv.guestUrl}/#${srv.getCode()}`))
    await tvSse.nextEvent() // initial lobby state

    // Phone 1 session + join + stream
    const sess1 = await fetch(`${srv.guestUrl}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl },
      body: '{}',
    })
    const cookie1 = sess1.headers.get('set-cookie').split(';')[0]
    assert.ok(cookie1.startsWith('hafagame='))

    // Wrong code -> 404 { error: 'wrong-code' }
    const wrongCode = await fetch(`${srv.guestUrl}/api/room`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie1 },
      body: JSON.stringify({ code: 'ZZZZ' }),
    })
    assert.equal(wrongCode.status, 404)
    assert.equal((await wrongCode.json()).error, 'wrong-code')

    // Join avatar-01
    const join1 = await fetch(`${srv.guestUrl}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie1 },
      body: JSON.stringify({ code: srv.getCode(), avatar: 'avatar-01' }),
    })
    assert.equal(join1.status, 200)

    // Phone 2 tries same avatar-01 -> 409 { error: 'avatar-taken', takenAvatars: ['avatar-01'] } (top-level!)
    const sess2 = await fetch(`${srv.guestUrl}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl },
      body: '{}',
    })
    const cookie2 = sess2.headers.get('set-cookie').split(';')[0]
    const dupJoin = await fetch(`${srv.guestUrl}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie2 },
      body: JSON.stringify({ code: srv.getCode(), avatar: 'avatar-01' }),
    })
    assert.equal(dupJoin.status, 409)
    const dupBody = await dupJoin.json()
    assert.equal(dupBody.error, 'avatar-taken')
    assert.deepEqual(dupBody.takenAvatars, ['avatar-01'])

    // Open stream A, go silent 6s -> stream ends -> next here gets 409 { error: 'not-connected' }!
    const p1SseA = await openSseReader(`${srv.guestUrl}/api/stream`, { Cookie: cookie1 })
    openStreams.push(p1SseA)
    const connA = loadAppExports().parseConnectionEvent((await p1SseA.nextEvent()).data)
    await p1SseA.nextEvent() // state
    srv.advanceTime(6001)
    const afterBlink = await fetch(`${srv.guestUrl}/api/here`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie1 },
      body: JSON.stringify({ connection: connA }),
    })
    assert.equal(afterBlink.status, 409)
    assert.equal((await afterBlink.json()).error, 'not-connected')

    // Reopen stream B, then open second tab C -> B gets 'replaced' event and 409 { error: 'replaced' }
    const p1SseB = await openSseReader(`${srv.guestUrl}/api/stream`, { Cookie: cookie1 })
    openStreams.push(p1SseB)
    const connB = loadAppExports().parseConnectionEvent((await p1SseB.nextEvent()).data)
    await p1SseB.nextEvent() // state

    const p1SseC = await openSseReader(`${srv.guestUrl}/api/stream`, { Cookie: cookie1 })
    openStreams.push(p1SseC)
    await p1SseC.nextEvent() // connection
    await p1SseC.nextEvent() // state
    assert.equal((await p1SseB.nextEvent()).event, 'replaced')

    const staleTabHere = await fetch(`${srv.guestUrl}/api/here`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: srv.guestUrl, Cookie: cookie1 },
      body: JSON.stringify({ connection: connB }),
    })
    assert.equal(staleTabHere.status, 409)
    assert.equal((await staleTabHere.json()).error, 'replaced')

    // End game via /key -> closed -> auto-restarts new room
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
      if (ev.event === 'room' && sawClosed) { sawRestartRoom = true; break }
    }
    assert.equal(sawClosed, true)
    assert.equal(sawRestartRoom, true)
  } finally {
    for (const s of openStreams) s.close()
    await srv.close()
  }
})

// ---------------------------------------------------------------------------
// 6. Item 7: Real-server HTTPS end-to-end check in headless Chrome
//    Two phones + big screen play BOTH games from scan link to results,
//    including: name focus preserved, in-place choice tap, 8 s cutoff & back,
//    20 s locked & back, reload while drawing, second tab, and Game over rescan.
//
//    The game's clock stands still while the test clicks and looks, so a slow computer never runs out
//    of a stage. It runs for the checks on the game's own times, and those are measured with it.
// ---------------------------------------------------------------------------
test('real HTTPS game server + headless Chrome E2E: both games, 8s cutoff, 20s lock, 60s outage, reload drawing, second tab, rescan', { timeout: 240_000 }, async t => {
  const browser = await openBrowser(t, {
    args: ['--ignore-certificate-errors', '--host-resolver-rules=MAP games.example.test 127.0.0.1'],
  })
  if (!browser) {
    t.skip('Chrome/Chromium binary not available in this environment')
    return
  }
  const { send } = browser

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hafa-e2e-'))
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))
  const tlsDir = makeTempTlsIdentity(path.join(tmpRoot, 'tls'), 'games.example.test')

  let clockAt = 1_000
  let runsSince = null
  const nowFn = () => clockAt + (runsSince === null ? 0 : performance.now() - runsSince)

  const games = await startGames({
    screen: 'party',
    name: 'games.example.test',
    interface: LOOPBACK_IFACE,
    tlsDirectory: tlsDir,
    tlsUid: process.geteuid(),
    tlsGid: process.getegid(),
    guestPort: 0,
    partyPort: 0,
  }, {
    now: nowFn,
    random: makeSeededRandom(20261225),
    allowedPeer: peer => peer === '127.0.0.1',
    publicDir: DEFAULT_PUBLIC_DIR,
    screenDir: DEFAULT_SCREEN_DIR,
    restartDelayMs: 250,
    watchIntervalMs: 0,
  })
  t.after(() => games.close())

  function runClock() {
    runsSince = performance.now()
    games.hub.tick()
  }
  function stopClock() {
    clockAt = nowFn()
    runsSince = null
  }
  async function clockReaches(time) {
    while (nowFn() < time) await delay(20)
  }

  // Helper to fast-forward short stage pauses (get-ready/reveal/ready/draw-watch)
  // while keeping currently connected players' streams alive via hub.here.
  function fastForwardAlive(ms) {
    let left = ms
    while (left > 0) {
      const step = Math.min(2500, left)
      clockAt += step
      left -= step
      const room = games.hub.getRoom()
      if (room && room.getState().status !== 'closed') {
        for (const p of room.getState().players) {
          if (p.connected && p.connectionId) {
            games.hub.here(p.tokenHash, p.connectionId)
          }
        }
      }
      games.hub.tick()
    }
  }

  const pageExceptions = []
  browser.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') pageExceptions.push(params.exceptionDetails?.text || 'exception')
  })

  // Only against hanging: it ends as soon as the condition is true.
  async function waitFor(predicate, label) {
    let problem = ''
    for (const end = performance.now() + 30_000; performance.now() < end; await delay(40)) {
      try {
        if (await predicate()) return
        problem = ''
      } catch (error) { // Between two pages there is nothing to ask.
        problem = ` (${error.message})`
      }
    }
    throw new Error(`Timed out waiting for: ${typeof label === 'function' ? label() : label}${problem}`)
  }

  // Each page keeps the last view it was sent. These screens have none, or one that is over.
  const WITHOUT_VIEW = new Set(['avatar-pick', 'code-entry', 'replaced', 'closed'])
  const KEEP_VIEW = `window.EventSource = class extends EventSource {
    constructor(...args) {
      super(...args)
      this.addEventListener('state', event => { window.__view = JSON.parse(event.data) })
    }
  }`

  async function openPage({ width, height, mobile = false, browserContextId: sharedCtx = null }) {
    const ownsCtx = !sharedCtx
    const browserContextId = sharedCtx || (await send('Target.createBrowserContext')).browserContextId
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    await send('Network.enable', {}, sessionId)
    await send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_VIEW }, sessionId)
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId)

    async function evalJs(expression) {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (res.exceptionDetails) throw new Error(`Page eval error: ${res.exceptionDetails.text}`)
      return res.result?.value
    }
    async function goto(url) {
      await send('Page.navigate', { url }, sessionId)
    }
    // The screen, and drawn from the stage the server is in now: two questions in a row look the same.
    async function waitScreen(expected) {
      let seen = null
      await waitFor(async () => {
        seen = await evalJs(`({
          screen: (document.getElementById('stage') || document.getElementById('app'))?.getAttribute('data-screen'),
          stage: window.__view?.stageNumber,
        })`)
        return seen.screen === expected &&
          (WITHOUT_VIEW.has(expected) || seen.stage === games.hub.getRoom()?.getState().stageNumber)
      }, () => `screen "${expected}", currently ${JSON.stringify(seen)}`)
    }
    // A card takes no tap until its picture is there.
    async function tapChoice(index) {
      const card = `document.querySelectorAll('.choice-card')[${index}]`
      await waitFor(() => evalJs(`Boolean(${card}) && !${card}.disabled && !${card}.hasAttribute('aria-disabled')`), `choice ${index} to take a tap`)
      await evalJs(`${card}.click()`)
    }
    async function setOffline(offline) {
      await send('Network.emulateNetworkConditions', {
        offline,
        latency: 0,
        downloadThroughput: offline ? 0 : -1,
        uploadThroughput: offline ? 0 : -1,
      }, sessionId)
    }
    async function close() {
      try { await send('Target.closeTarget', { targetId }) } catch {}
      if (ownsCtx) try { await send('Target.disposeBrowserContext', { browserContextId }) } catch {}
    }
    return { evalJs, goto, waitScreen, tapChoice, setOffline, close, sessionId, browserContextId }
  }

  const tv = await openPage({ width: 1280, height: 720, mobile: false })
  const p1 = await openPage({ width: 390, height: 844, mobile: true })
  const p2 = await openPage({ width: 390, height: 844, mobile: true })

  const player = n => games.hub.getRoom().getState().players[n]
  async function goOnFromHowTo() {
    for (const page of [tv, p1, p2]) await page.waitScreen('how-to')
    // A tap right after the one on Start is taken for a double tap.
    await waitFor(async () => {
      await p1.evalJs(`document.querySelector('.howto-ok-btn')?.click()`)
      return games.hub.getRoom().getState().game.stage !== 'how-to'
    }, 'the game after its how-to')
  }

  // 1. Open big screen and join two phones via real HTTPS scan link
  await tv.goto(`${games.partyOrigin}/`)
  await tv.waitScreen('lobby')
  const code1 = games.hub.getRoom().getState().code
  // Item 13: TV lobby says "Scan to play" once (not in both places, not "Scan to join the next round")
  const lobbyText = await tv.evalJs(`document.getElementById('screen-root').textContent`)
  assert.equal((lobbyText.match(/Scan to play/g) || []).length, 1, 'Scan to play appears exactly once on TV lobby')
  assert.doesNotMatch(lobbyText, /Scan to join the next round/)

  await p1.goto(`${games.origin}/#${code1}`)
  await p1.waitScreen('avatar-pick')
  await p1.evalJs(`document.querySelector('.avatar-tile').click()`)
  await waitFor(() => p1.evalJs(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`), 'the lobby')
  await p1.waitScreen('lobby')

  // Item 12: Lobby hero button shows "Play Picture Match-Up", and the name sits right above it
  assert.match(await p1.evalJs(`document.querySelector('.kids-hero-btn').textContent`), /Play Picture Match-Up/)
  const lobbyButtonGap = await p1.evalJs(`(() => {
    document.querySelector('.name-editor-slot').scrollIntoView({ block: 'end' })
    const start = document.querySelector('.start-dock').getBoundingClientRect()
    const name = document.querySelector('.name-editor-slot').getBoundingClientRect()
    return start.top - name.bottom
  })()`)
  assert.ok(lobbyButtonGap >= 0 && lobbyButtonGap <= 40, `Expected the name right above Start, got gap ${lobbyButtonGap}px`)

  // Item 4a: Phone 1 opens Name input, focuses, types, puts caret at index 2 while Phone 2 joins!
  await p1.evalJs(`(() => {
    document.querySelector('.name-editor-slot .disclosure-btn').click()
    const inp = document.querySelector('.name-input')
    window.__savedNameInput = inp
    inp.focus()
    inp.value = 'Lina'
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    inp.setSelectionRange(2, 2)
  })()`)

  // Phone 2 scans link and joins as Bear (triggers lobby state update on Phone 1!)
  await p2.goto(`${games.origin}/#${code1}`)
  await p2.waitScreen('avatar-pick')
  await p2.evalJs(`document.querySelectorAll('.avatar-tile:not(:disabled)')[0].click()`)
  await waitFor(() => p2.evalJs(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`), 'the lobby')
  await p2.waitScreen('lobby')
  await waitFor(() => p1.evalJs(`window.__view.players.length === 2`), 'Phone 1 has heard of Phone 2')

  const namePreserved = await p1.evalJs(`(() => {
    const inp = document.querySelector('.name-input')
    return {
      sameNode: inp === window.__savedNameInput,
      focused: document.activeElement === inp,
      value: inp.value,
      caret: inp.selectionStart,
    }
  })()`)
  assert.deepEqual(namePreserved, { sameNode: true, focused: true, value: 'Lina', caret: 2 })
  // Save the name
  await p1.evalJs(`document.querySelector('.name-form button[type="submit"]').click()`)
  await waitFor(() => player(0).name === 'Lina', 'the name on the server')

  // 2. Game 1: Picture Match-Up from lobby to results
  await p1.evalJs(`document.querySelector('.kids-hero-btn').click()`)
  await goOnFromHowTo()
  await tv.waitScreen('match-countdown')
  fastForwardAlive(3050)
  await tv.waitScreen('match-question')
  await p1.waitScreen('match-question')
  await p2.waitScreen('match-question')

  // Item 4b: Choice buttons stay same DOM nodes across a state update during the same question!
  const q1Answer = games.hub.getRoom().getState().game.question.answerIndex
  const q1Wrong = (q1Answer + 1) % 4
  await p1.evalJs(`window.__choiceBtns = Array.from(document.querySelectorAll('.choice-card'))`)
  await p1.tapChoice(q1Wrong)
  await waitFor(() => p1.evalJs(`window.__view.fadedChoices?.length === 1`), 'the wrong choice to be faded')
  const sameButtons = await p1.evalJs(`(() => {
    const now = Array.from(document.querySelectorAll('.choice-card'))
    return now.length === 4 && now.every((b, i) => b === window.__choiceBtns[i])
  })()`)
  assert.equal(sameButtons, true, 'choice buttons must update in place while on the same question')

  // Phone 1 answers Q1 right
  await p1.tapChoice(q1Answer)
  await waitFor(() => games.hub.getRoom().getState().game.question.responses[player(0).id].finished, 'Phone 1 to have answered')

  // Item 7a: Phone 2 cut off for 8 s (past server's 6 s silence cutoff!) and back!
  await p2.setOffline(true)
  runClock()
  const cutOffAt = nowFn()
  await clockReaches(cutOffAt + 8000)
  assert.equal(player(1).connected, false, 'server must disconnect silent phone after 6 s')
  assert.ok(player(1).disconnectedAt - cutOffAt <= 8000)
  await p2.setOffline(false)
  // Phone 2 must reconnect cleanly, NEVER showing "Playing in another tab"
  const backAt = nowFn()
  await waitFor(() => player(1).connected === true, 'Phone 2 reconnected after 8 s cutoff')
  stopClock()
  assert.ok(nowFn() - backAt < 8000, 'Phone 2 back within 8 s after the cutoff')
  await p2.waitScreen('match-question')
  assert.notEqual(await p2.evalJs(`document.getElementById('app').getAttribute('data-screen')`), 'replaced')
  await waitFor(() => p2.evalJs(`document.getElementById('reconnect-bar').hidden`), 'Phone 2 without "Reconnecting"')

  // Phone 2 answers Q1 right -> moves to reveal!
  await p2.tapChoice(q1Answer)
  await p1.waitScreen('match-reveal')
  await p2.waitScreen('match-reveal')
  await tv.waitScreen('match-reveal')

  // Finish Q2..Q8 quickly (both phones tap right answer each question)
  for (let q = 2; q <= 8; q++) {
    fastForwardAlive(4050) // reveal -> get-ready
    await p1.waitScreen('match-get-ready')
    await p2.waitScreen('match-get-ready')
    fastForwardAlive(3050) // get-ready -> question
    await p1.waitScreen('match-question')
    await p2.waitScreen('match-question')
    const ans = games.hub.getRoom().getState().game.question.answerIndex
    await p1.tapChoice(ans)
    await p2.tapChoice(ans)
    await p1.waitScreen('match-reveal')
    await p2.waitScreen('match-reveal')
  }
  fastForwardAlive(4050) // Q8 reveal -> results!
  await tv.waitScreen('results')
  await p1.waitScreen('results')
  await p2.waitScreen('results')

  // Verify Phone 2 locked for 20 s (hidden + offline) -> becomes away on TV -> unlocks and comes back with seat & score!
  const p2ScoreBeforeLock = games.hub.getRoom().getState().players[1].score
  assert.ok(p2ScoreBeforeLock > 0)
  await p2.evalJs(`(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })()`)
  await p2.setOffline(true)
  runClock()
  const lockedAt = nowFn()
  await clockReaches(lockedAt + 17_500)
  assert.equal(player(1).away, true, 'Phone 2 should be marked away after 6s + 10s')
  assert.ok(player(1).awayAt - lockedAt <= 17_500)
  await clockReaches(lockedAt + 20_000) // full 20 s locked!
  await p2.setOffline(false)
  await p2.evalJs(`(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })()`)
  const unlockedAt = nowFn()
  await waitFor(() => player(1).away === false && player(1).connected === true, 'Phone 2 back from 20 s lock')
  stopClock()
  assert.ok(nowFn() - unlockedAt < 8000, 'Phone 2 back within 8 s after the lock')
  await p2.waitScreen('results')
  assert.equal(games.hub.getRoom().getState().players[1].score, p2ScoreBeforeLock, 'Phone 2 kept its score')

  // Item 12: Results replay button says "Play again"
  assert.match(await p1.evalJs(`document.querySelector('.kids-hero-btn').textContent`), /Play again/)

  // Item 3 + Item 6: a guest whose first /api/session failed still gets a cookie on code submit,
  // and joining during results lists them under standings as "Joined for the next round".
  const p3 = await openPage({ width: 390, height: 844, mobile: true })
  await send('Network.setBlockedURLs', { urls: ['*/api/session'] }, p3.sessionId)
  await p3.goto(`${games.origin}/`)
  await p3.waitScreen('code-entry')
  await waitFor(
    async () => /Could not connect to the TV\./.test(await p3.evalJs(`document.body.textContent`)),
    'Phone 3 initial /api/session failure banner',
  )
  await send('Network.setBlockedURLs', { urls: [] }, p3.sessionId)
  await p3.evalJs(`(() => {
    const input = document.querySelector('.code-input')
    input.value = ${JSON.stringify(code1)}
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.form.requestSubmit()
  })()`)
  await p3.waitScreen('avatar-pick')
  await p3.evalJs(`document.querySelector('.avatar-tile:not(:disabled)').click()`)
  await waitFor(() => p3.evalJs(`document.querySelector('.btn-who')?.click() || document.querySelector('.player-bar, .play-shell') !== null`), 'the lobby')
  await p3.waitScreen('results')
  await waitFor(
    async () => /Joined for the next round/.test(await tv.evalJs(`document.body.textContent`)),
    'TV results lists newcomer under standings',
  )
  assert.ok((await tv.evalJs(`document.querySelectorAll('.newcomer-chip').length`)) === 1, 'one newcomer chip shown')
  // Phone 3 leaves so Game 2 stays 2-player
  await p3.evalJs(`document.getElementById('more-btn').click()`)
  await p3.evalJs(`[...document.querySelectorAll('.menu-item')].find(item => item.textContent.startsWith('Leave')).click()`)
  await delay(500) // Past the time of a double tap.
  await p3.evalJs(`document.getElementById('confirm-ok').click()`)
  await p3.waitScreen('code-entry')
  await waitFor(() => games.hub.getRoom().getState().players.length === 2, 'Phone 3 to have left')

  // 3. Game 2: Draw and Guess from results to results, including RELOAD WHILE DRAWING!
  await p1.evalJs(`document.querySelector('.results-another-btn').click()`)
  await waitFor(() => p1.evalJs(`Boolean(document.querySelector('.results-wall-slot [data-game-id="draw"]'))`), 'the choosing wall')
  await p1.evalJs(`document.querySelector('.results-wall-slot [data-game-id="draw"]').click()`)
  await waitFor(() => p1.evalJs(`document.querySelector('.dock-slot .kids-hero-btn:not(.kids-hero-btn-replay) .kids-hero-label')?.textContent === 'Play Draw and Guess'`), 'Draw and Guess chosen')
  await p1.evalJs(`document.querySelector('.dock-slot .kids-hero-btn:not(.kids-hero-btn-replay)').click()`)
  await goOnFromHowTo()
  await tv.waitScreen('draw-ready')
  await p1.waitScreen('draw-drawer-ready')
  await p2.waitScreen('draw-guesser-watch')

  fastForwardAlive(5050) // ready -> draw-watch
  await tv.waitScreen('draw-watch')
  await p1.waitScreen('draw-drawer-canvas')

  // Item 10: corner QR (including caption) must never overlap any player row on Draw screen at 1280x720
  const drawQrOverlap = await tv.evalJs(`(() => {
    const qr = document.getElementById('corner-qr').getBoundingClientRect()
    const rows = Array.from(document.querySelectorAll('.draw-players-grid, .draw-player-row, .draw-sidebar-top'))
    for (const el of rows) {
      const r = el.getBoundingClientRect()
      const hit = !(r.right <= qr.left || r.left >= qr.right || r.bottom <= qr.top || r.top >= qr.bottom)
      if (hit) return { hit: true, qr, r, text: el.textContent }
    }
    return { hit: false }
  })()`)
  assert.equal(drawQrOverlap.hit, false, `Corner QR overlapped draw sidebar: ${JSON.stringify(drawQrOverlap)}`)

  // Phone 1 draws a stroke on canvas -> arrives on TV!
  await p1.evalJs(`(async () => {
    const c = document.querySelector('.draw-canvas')
    const r = c.getBoundingClientRect()
    const pts = [[0.2,0.2],[0.5,0.5],[0.8,0.2]]
    for (let i = 0; i < pts.length; i++) {
      const [nx, ny] = pts[i]
      c.dispatchEvent(new PointerEvent(i === 0 ? 'pointerdown' : 'pointermove', {
        pointerId: 1, clientX: r.left + nx * r.width, clientY: r.top + ny * r.height, bubbles: true,
      }))
      await new Promise(res => setTimeout(res, 25))
    }
    c.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: 1, clientX: r.left + 0.8 * r.width, clientY: r.top + 0.2 * r.height, bubbles: true,
    }))
  })()`)
  await waitFor(() => games.hub.getRoom().getState().game.turn.drawing.pointCount >= 3, 'TV received live drawing batch')

  // Reload Phone 1 WHILE DRAWING!
  await p1.evalJs('window.__oldPage = true')
  await send('Page.reload', {}, p1.sessionId)
  await waitFor(() => p1.evalJs('!window.__oldPage'), 'the page to be new')
  await p1.waitScreen('draw-drawer-canvas')
  let reloadNotice = null
  await waitFor(async () => {
    reloadNotice = await p1.evalJs(`document.getElementById('drawer-notice')?.textContent`)
    return reloadNotice === 'Your drawing is still on the TV. Keep going, or tap Clear.'
  }, () => `the notice after a reload, not ${JSON.stringify(reloadNotice)}`)

  // Drawer keeps drawing after reload (syncing expectedSeq!) -> more points arrive on TV!
  const ptsBefore = games.hub.getRoom().getState().game.turn.drawing.pointCount
  await p1.evalJs(`(async () => {
    const c = document.querySelector('.draw-canvas')
    const r = c.getBoundingClientRect()
    c.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: r.left + 0.3 * r.width, clientY: r.top + 0.7 * r.height, bubbles: true }))
    await new Promise(res => setTimeout(res, 25))
    c.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: r.left + 0.7 * r.width, clientY: r.top + 0.7 * r.height, bubbles: true }))
    await new Promise(res => setTimeout(res, 25))
    c.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: r.left + 0.7 * r.width, clientY: r.top + 0.7 * r.height, bubbles: true }))
  })()`)
  await waitFor(() => games.hub.getRoom().getState().game.turn.drawing.pointCount > ptsBefore, 'drawing continues cleanly after reload')

  // Advance to draw-guess -> Phone 2 guesses right!
  fastForwardAlive(5050)
  await p2.waitScreen('draw-guesser-guess')
  const d1Ans = games.hub.getRoom().getState().game.turn.answerIndex
  await p2.tapChoice(d1Ans)
  await tv.waitScreen('draw-reveal')

  // Turn 2: Phone 2 draws, Phone 1 guesses -> also test Item 4 (Skip confirm closes when stage changes)!
  fastForwardAlive(6050)
  await tv.waitScreen('draw-ready')
  await p2.waitScreen('draw-drawer-ready')
  fastForwardAlive(5050)
  await p2.waitScreen('draw-drawer-canvas')
  await p1.waitScreen('draw-guesser-watch')
  await p1.evalJs(`document.querySelector('.btn-danger').click()`)
  assert.equal(await p1.evalJs(`document.getElementById('confirm-dialog').hidden`), false, 'Skip confirm opens in draw-watch')
  fastForwardAlive(5050)
  await p1.waitScreen('draw-guesser-guess')
  assert.equal(await p1.evalJs(`document.getElementById('confirm-dialog').hidden`), true, 'Skip confirm closes when stage changes')
  const d2Ans = games.hub.getRoom().getState().game.turn.answerIndex
  await p1.tapChoice(d2Ans)
  // Everyone has guessed but nothing is drawn yet: the turn waits for Phone 2's first line.
  await waitFor(() => games.hub.getRoom().getState().game.turn.responses.p1.finished, 'the guess at a blank canvas')
  assert.equal(games.hub.getRoom().getState().game.stage, 'draw-guess')
  await p2.evalJs(`(() => {
    const c = document.querySelector('.draw-canvas')
    const r = c.getBoundingClientRect()
    for (const [type, x] of [['pointerdown', 0.3], ['pointermove', 0.7], ['pointerup', 0.7]]) {
      c.dispatchEvent(new PointerEvent(type, { pointerId: 3, clientX: r.left + x * r.width, clientY: r.top + 0.5 * r.height, bubbles: true }))
    }
  })()`)
  await tv.waitScreen('draw-reveal')
  fastForwardAlive(6050)
  await tv.waitScreen('results')
  await p1.waitScreen('results')
  await p2.waitScreen('results')

  // Verify Phone 2 survives a full 60 s network outage (postJson 5 s AbortController prevents hanging forever)
  // while Phone 1 stays online, then recovers within a few seconds when Wi-Fi returns!
  const p2ScoreBeforeOutage = games.hub.getRoom().getState().players[1].score
  await p2.setOffline(true)
  runClock()
  const outageAt = nowFn()
  await clockReaches(outageAt + 60_500)
  assert.equal(player(1).away, true, 'Phone 2 marked away during 60 s outage')
  assert.equal(await p2.evalJs(`document.getElementById('reconnect-bar').hidden`), false, 'Phone 2 shows Reconnecting during outage')
  await p2.setOffline(false)
  const wifiBackAt = nowFn()
  await waitFor(() => player(1).away === false && player(1).connected === true, 'Phone 2 recovers promptly after 60 s outage')
  stopClock()
  assert.ok(nowFn() - wifiBackAt < 6000, 'Phone 2 back within a few seconds after 60 s outage')
  await p2.waitScreen('results')
  await waitFor(() => p2.evalJs(`document.getElementById('reconnect-bar').hidden`), 'Phone 2 without "Reconnecting"')
  assert.equal(games.hub.getRoom().getState().players[1].score, p2ScoreBeforeOutage, 'Phone 2 kept its score after 60 s outage')

  // 4. Second tab takeover in Phone 2's same browser context -> "Playing in another tab." + "Play here"
  const p2Tab2 = await openPage({ width: 390, height: 844, mobile: true, browserContextId: p2.browserContextId })
  await p2Tab2.goto(`${games.origin}/`)
  await p2Tab2.waitScreen('results')
  await p2.waitScreen('replaced')
  assert.match(await p2.evalJs(`document.body.textContent`), /Playing in another tab\./)
  await p2.evalJs(`document.querySelector('.btn-primary').click()`)
  await p2.waitScreen('results')
  await p2Tab2.waitScreen('replaced')

  // Item 8: Second big screen sends `replaced` to the first, which stops retrying and shows the message.
  const tv2 = await openPage({ width: 1280, height: 720 })
  await tv2.goto(`${games.partyOrigin}/`)
  await tv2.waitScreen('results')
  await tv.waitScreen('replaced')
  assert.match(await tv.evalJs(`document.body.textContent`), /This game is open in another window\./)
  assert.equal(await tv.evalJs(`document.getElementById('end-game-btn').hidden`), true)
  await delay(1500)
  assert.equal(await tv.evalJs(`document.getElementById('stage').getAttribute('data-screen')`), 'replaced')

  // 5. End game via TV (the active second screen) -> the end offers the four letters, and hashchange with new code starts over!
  await tv2.evalJs(`(() => {
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 200, clientY: 200 }))
    document.getElementById('end-game-btn').click()
    document.getElementById('modal-end-btn').click()
  })()`)
  await p1.waitScreen('closed')
  assert.match(await p1.evalJs(`document.body.textContent`), /Type the four letters/)

  // Wait for party server to open the next room (restartDelayMs: 250)
  await tv2.waitScreen('lobby')
  const code2 = games.hub.getRoom().getState().code
  assert.ok(code2 && code2.length === 4)

  // Simulate iPhone QR scan reopening the same tab with only `#CODE2` changed!
  await p1.evalJs(`location.hash = '#' + ${JSON.stringify(code2)}`)
  await p1.waitScreen('avatar-pick')

  // Phone 2 types them.
  await p2.waitScreen('closed')
  await p2.evalJs(`document.querySelector('.btn-primary').click()`)
  await p2.waitScreen('code-entry')

  // Item 10: hitting rate limit (10/min on /api/room) shows "Wait a moment, then try again."
  await p2.evalJs(`(() => {
    const realFetch = fetch
    window.__answers = 0
    window.fetch = async (url, more) => {
      const res = await realFetch(url, more)
      if (url === '/api/room') window.__answers++
      return res
    }
  })()`)
  for (let i = 0; i < 11; i++) {
    await p2.evalJs(`(() => {
      const input = document.querySelector('.code-input')
      if (!input) return
      input.value = 'ZZZZ'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form.requestSubmit()
    })()`)
    await waitFor(() => p2.evalJs(`window.__answers > ${i}`), `the answer to code ${i + 1}`)
  }
  await waitFor(
    async () => /Wait a moment, then try again\./.test(await p2.evalJs(`document.body.textContent`)),
    'rate limit shows Wait a moment, then try again.',
  )

  assert.deepEqual(pageExceptions, [], `Unexpected page exceptions: ${pageExceptions.join('; ')}`)
})
