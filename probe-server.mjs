// Throwaway HTTPS test server for the one-time TV probe (branch probe/tv-session only).
// Reuses home-tls.mjs and operator.mjs connection tracking. Answers only the configured TV
// and (in handoff mode) one phone link with a random 128-bit token, and only while running.
// Stores no personal data and keeps only aggregate numeric metrics.
import { createServer } from 'node:https'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { pathToFileURL } from 'node:url'
import { homeTLS } from './home-tls.mjs'
import { trackConnections } from './operator.mjs'
import { launcherName } from './proof.mjs'

const MAX_BODY = 4096
const MAX_POINTS_PER_BATCH = 128
const MAX_BATCHES_PER_MODE = 4000
const MAX_FRAMES_PER_MODE = 20000
const MAX_FRAME_SAMPLES_PER_MSG = 64
const MAX_KEYS = 64

function isPrivateIPv4(value) {
  if (!isIPv4(value)) return false
  const parts = value.split('.').map(Number)
  return parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

function percentile(sorted, p) {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[idx] * 100) / 100
}

function median(sorted) {
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return Math.round(val * 100) / 100
}

function summarizeMode(state) {
  const delays = [...state.delaysMs].sort((a, b) => a - b)
  const rawAcks = [...state.rawAckMs].sort((a, b) => a - b)
  const frames = [...state.frameTimesMs].sort((a, b) => a - b)
  let missing = 0
  for (const seq of state.sentAt.keys()) {
    if (!state.acked.has(seq)) missing++
  }
  return {
    batchesSent: state.sentAt.size,
    batchesDrawn: state.acked.size,
    missingPieces: missing,
    sequenceGapsReported: state.gapsReported,
    medianDelayMs: median(delays),
    p95DelayMs: percentile(delays, 95),
    maxDelayMs: delays.length ? Math.round(delays[delays.length - 1] * 100) / 100 : null,
    medianRawAckMs: median(rawAcks),
    frames: frames.length,
    slowFramesOver34ms: state.slowFramesOver34ms,
    medianFrameMs: median(frames),
    p95FrameMs: percentile(frames, 95),
    maxFrameMs: frames.length ? Math.round(frames[frames.length - 1] * 100) / 100 : null
  }
}

function newModeState() {
  return {
    seq: 0,
    sentAt: new Map(),
    batches: [],
    acked: new Set(),
    delaysMs: [],
    rawAckMs: [],
    frameTimesMs: [],
    slowFramesOver34ms: 0,
    gapsReported: 0
  }
}

const TV_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hafa TV Probe</title>
<style>
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden;background:#091722;color:#f3f7fa;
font:1.5vw/1.35 "Helvetica Neue",Helvetica,Arial,sans-serif}
.wrap{padding:3vh 4vw;height:100%;display:flex;justify-content:space-between;align-items:flex-start}
.left{width:46vw}
.right{width:44vw;text-align:center}
h1{margin:0 0 1.2vh 0;font-size:2.4vw;color:#9ff3dc}
.box{background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.18);border-radius:1vw;padding:1.4vh 1.6vw;margin-bottom:1.6vh}
.glyphs{font-size:3.4vw;font-weight:600;letter-spacing:.08em;color:#fff}
.sub{font-size:1.2vw;color:#c7d8e3;margin-top:.6vh}
.row{display:flex;align-items:center}
.svgwrap{width:11vw;height:11vw;margin-right:1.6vw;flex-shrink:0;background:#fff;border-radius:1vw;padding:.6vw}
#sample-svg{width:100%;height:100%;display:block}
#board{width:56vh;height:56vh;background:#ffffff;border:.4vw solid #9ff3dc;border-radius:1vw;display:inline-block}
.badge{display:inline-block;padding:.3vh .9vw;border-radius:.6vw;background:#163c54;color:#9ff3dc;font-weight:bold;margin-bottom:1vh}
#keys{font-size:1.3vw;color:#ffe69b;min-height:2.2vh}
#caps,#stats{font-size:1.15vw;color:#d8e6ef;word-break:break-word}
</style>
</head>
<body>
<div class="wrap">
  <div class="left">
    <h1>Hafa TV Probe Page</h1>
    <div class="box">
      <div class="glyphs" id="glyphs">å ñ ǻ ' &nbsp;·&nbsp; Å Ñ Ǻ '</div>
      <div class="sub">Håfa adai · Guåhan · Check that every mark above renders clearly</div>
    </div>
    <div class="box row">
      <div class="svgwrap">
        <svg id="sample-svg" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
          <circle cx="128" cy="128" r="76" fill="#ffd166" stroke="#1b2a38" stroke-width="14"/>
          <path d="M128 18 L128 40 M128 216 L128 238 M18 128 L40 128 M216 128 L238 128 M50 50 L66 66 M190 190 L206 206 M206 50 L190 66 M66 190 L50 206" stroke="#1b2a38" stroke-width="14" stroke-linecap="round"/>
          <circle cx="102" cy="116" r="10" fill="#1b2a38"/>
          <circle cx="154" cy="116" r="10" fill="#1b2a38"/>
          <path d="M96 150 Q128 176 160 150" fill="none" stroke="#1b2a38" stroke-width="12" stroke-linecap="round"/>
        </svg>
      </div>
      <div>
        <div id="caps">Checking browser features…</div>
        <div id="keys">Keys received: (press Left, Right, Up, Down, OK — save Back for last)</div>
        <div id="stats">Waiting for strokes…</div>
      </div>
    </div>
  </div>
  <div class="right">
    <div class="badge" id="mode-label">Mode: SSE</div><br>
    <canvas id="board" width="500" height="500"></canvas>
  </div>
</div>
<script src="/tv.js" defer></script>
</body>
</html>
`

const TV_JS = `(function () {
  'use strict'
  var board = document.getElementById('board')
  var ctx = board && board.getContext ? board.getContext('2d') : null
  var capsEl = document.getElementById('caps')
  var keysEl = document.getElementById('keys')
  var statsEl = document.getElementById('stats')
  var modeEl = document.getElementById('mode-label')
  var mode = 'sse'
  var es = null
  var pollTimer = null
  var pollInFlight = false
  var lastPollSeq = 0
  var expectedSeq = { sse: 1, poll: 1 }
  var queue = []
  var rafRunning = false
  var rafId = null
  var prevRafTime = 0
  var drawingActiveUntil = 0
  var pendingFrames = []
  var activeFrameMode = 'sse'
  var lastPoint = null
  var drawnCount = 0
  var seenKeys = []

  function post(path, obj) {
    if (typeof fetch !== 'function') return Promise.resolve(null)
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obj),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store'
    }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null })
  }

  function clearBoard() {
    lastPoint = null
    if (!ctx) return
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, board.width, board.height)
  }

  function drawBatch(batch) {
    if (!ctx || !batch || !batch.points) return
    ctx.strokeStyle = '#0d2233'
    ctx.lineWidth = 6
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (batch.newStroke) lastPoint = null
    ctx.beginPath()
    for (var i = 0; i < batch.points.length; i++) {
      var pt = batch.points[i]
      var x = pt[0] * 0.5
      var y = pt[1] * 0.5
      if (!lastPoint) {
        ctx.moveTo(x, y)
        ctx.lineTo(x + 0.1, y + 0.1)
      } else {
        ctx.moveTo(lastPoint[0], lastPoint[1])
        ctx.lineTo(x, y)
      }
      lastPoint = [x, y]
    }
    ctx.stroke()
  }

  function scheduleNextRaf() {
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(rafTick)
    } else {
      rafId = setTimeout(function () { rafTick(performance.now()) }, 16)
    }
  }

  function stopRafLoop(flushMode) {
    rafRunning = false
    prevRafTime = 0
    drawingActiveUntil = 0
    if (rafId != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      else clearTimeout(rafId)
      rafId = null
    }
    if (flushMode && pendingFrames.length > 0) {
      post('/tv/report', { type: 'frames', mode: flushMode, samples: pendingFrames.splice(0, 64) })
    } else {
      pendingFrames = []
    }
  }

  function rafTick(now) {
    rafId = null
    if (!rafRunning) return
    if (prevRafTime > 0) {
      var dt = now - prevRafTime
      if (dt > 0 && dt < 10000) {
        pendingFrames.push(Math.round(dt * 100) / 100)
        if (pendingFrames.length >= 64) {
          post('/tv/report', { type: 'frames', mode: activeFrameMode, samples: pendingFrames.splice(0, 64) })
        }
      }
    }
    prevRafTime = now

    if (queue.length > 0) {
      var items = queue.slice()
      queue = []
      for (var i = 0; i < items.length; i++) {
        var b = items[i]
        var bMode = b.mode === 'poll' ? 'poll' : 'sse'
        activeFrameMode = bMode
        var missing = 0
        if (b.seq > expectedSeq[bMode]) missing = b.seq - expectedSeq[bMode]
        if (b.seq >= expectedSeq[bMode]) expectedSeq[bMode] = b.seq + 1
        drawBatch(b)
        drawnCount++
        var samples = i === items.length - 1 ? pendingFrames.splice(0, 64) : []
        post('/tv/ack', {
          mode: bMode,
          seq: b.seq,
          frameSamples: samples,
          missing: missing
        })
      }
      statsEl.textContent = 'Mode: ' + mode.toUpperCase() + ' · Drawn batches: ' + drawnCount
    }

    if (queue.length > 0 || now < drawingActiveUntil) {
      scheduleNextRaf()
    } else {
      stopRafLoop(activeFrameMode)
    }
  }

  function startRafLoop() {
    if (rafRunning) return
    rafRunning = true
    prevRafTime = 0
    scheduleNextRaf()
  }

  function enqueue(batch) {
    queue.push(batch)
    var nowTs = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
    drawingActiveUntil = nowTs + 400
    activeFrameMode = batch && batch.mode === 'poll' ? 'poll' : mode
    startRafLoop()
  }

  function stopSSE() {
    if (es) { try { es.close() } catch (_) {} es = null }
  }

  function stopPoll() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
  }

  function startPoll() {
    stopSSE()
    stopPoll()
    stopRafLoop(null)
    mode = 'poll'
    modeEl.textContent = 'Mode: 100 ms Fetch'
    clearBoard()
    function tick() {
      if (mode !== 'poll') return
      if (pollInFlight) { pollTimer = setTimeout(tick, 100); return }
      pollInFlight = true
      fetch('/tv/poll?since=' + lastPollSeq, { credentials: 'omit', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null })
        .then(function (data) {
          pollInFlight = false
          if (data && Array.isArray(data.batches)) {
            for (var i = 0; i < data.batches.length; i++) {
              var b = data.batches[i]
              if (b.seq > lastPollSeq) lastPollSeq = b.seq
              enqueue(b)
            }
          }
          if (data && data.clear === true) clearBoard()
          if (mode === 'poll') pollTimer = setTimeout(tick, 100)
        })
        .catch(function () {
          pollInFlight = false
          if (mode === 'poll') pollTimer = setTimeout(tick, 100)
        })
    }
    tick()
  }

  function waitForPollMode() {
    if (mode === 'poll') return
    setTimeout(function () {
      if (mode === 'poll') return
      fetch('/tv/poll?since=0', { credentials: 'omit', cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null })
        .then(function (data) {
          if (data && data.mode === 'poll') startPoll()
          else waitForPollMode()
        })
        .catch(function () { waitForPollMode() })
    }, 1000)
  }

  function startSSE() {
    stopPoll()
    stopSSE()
    stopRafLoop(null)
    mode = 'sse'
    modeEl.textContent = 'Mode: SSE'
    clearBoard()
    if (typeof EventSource !== 'function') {
      post('/tv/report', { type: 'sse', connected: false })
      waitForPollMode()
      return
    }
    var everOpened = false
    try {
      es = new EventSource('/tv/events')
      es.onopen = function () {
        everOpened = true
        post('/tv/report', { type: 'sse', connected: true })
      }
      es.onerror = function () {
        if (!everOpened) {
          post('/tv/report', { type: 'sse', connected: false })
          stopSSE()
          waitForPollMode()
        }
      }
      es.addEventListener('batch', function (ev) {
        try { enqueue(JSON.parse(ev.data)) } catch (_) {}
      })
      es.addEventListener('mode', function (ev) {
        try {
          var msg = JSON.parse(ev.data)
          if (msg.mode === 'poll') startPoll()
          else if (msg.mode === 'clear') clearBoard()
        } catch (_) {}
      })
    } catch (_) {
      post('/tv/report', { type: 'sse', connected: false })
      waitForPollMode()
    }
  }

  function normalizeKey(e) {
    if (e.key === 'ArrowLeft' || e.keyCode === 37) return 'ArrowLeft'
    if (e.key === 'ArrowUp' || e.keyCode === 38) return 'ArrowUp'
    if (e.key === 'ArrowRight' || e.keyCode === 39) return 'ArrowRight'
    if (e.key === 'ArrowDown' || e.keyCode === 40) return 'ArrowDown'
    if (e.key === 'Enter' || e.keyCode === 13) return 'Enter'
    if (e.key === 'Backspace' || e.key === 'Escape' || e.key === 'BrowserBack' ||
        e.key === 'GoBack' || e.key === 'Back' || e.keyCode === 461 ||
        e.keyCode === 10009 || e.keyCode === 4 || e.keyCode === 8 || e.keyCode === 27) return 'Back'
    return 'Key(' + (e.key || e.keyCode) + ')'
  }

  document.addEventListener('keydown', function (e) {
    var name = normalizeKey(e)
    if (name === 'ArrowLeft' || name === 'ArrowUp' || name === 'ArrowRight' ||
        name === 'ArrowDown' || name === 'Enter' || name === 'Back') {
      e.preventDefault()
    }
    if (seenKeys.indexOf(name) < 0) seenKeys.push(name)
    keysEl.textContent = 'Keys received: ' + seenKeys.join(', ')
    post('/tv/report', { type: 'key', name: name })
  }, true)

  function measureRtt(remaining, samples, done) {
    if (remaining <= 0) {
      samples.sort(function (a, b) { return a - b })
      return done(samples.length ? samples[Math.floor(samples.length / 2)] : null)
    }
    var t0 = performance.now()
    post('/tv/ping', {}).then(function () {
      samples.push(Math.round((performance.now() - t0) * 100) / 100)
      measureRtt(remaining - 1, samples, done)
    })
  }

  function testCapabilities() {
    var canvasOk = false
    try {
      if (ctx) {
        clearBoard()
        ctx.fillStyle = '#000000'
        ctx.fillRect(0, 0, 2, 2)
        var px = ctx.getImageData(0, 0, 1, 1).data
        canvasOk = px[3] === 255
        clearBoard()
      }
    } catch (_) { canvasOk = false }

    var svgOk = false
    try {
      var svg = document.getElementById('sample-svg')
      var box = svg && svg.getBoundingClientRect ? svg.getBoundingClientRect() : null
      svgOk = !!(typeof document.createElementNS === 'function' && box && box.width > 0 && box.height > 0)
    } catch (_) { svgOk = false }

    var hasES = typeof window.EventSource === 'function'
    var hasFetch = typeof window.fetch === 'function'
    var hasRaf = typeof window.requestAnimationFrame === 'function'

    function finish(rafWorks) {
      measureRtt(3, [], function (rttMs) {
        var caps = {
          eventSource: hasES,
          canvas: canvasOk,
          svg: svgOk,
          fetch: hasFetch,
          requestAnimationFrame: hasRaf && rafWorks
        }
        capsEl.textContent = 'ES:' + caps.eventSource + ' Canvas:' + caps.canvas +
          ' SVG:' + caps.svg + ' fetch:' + caps.fetch + ' rAF:' + caps.requestAnimationFrame
        post('/tv/report', {
          type: 'caps',
          userAgent: String(navigator.userAgent || '').slice(0, 512),
          capabilities: caps,
          rttMs: rttMs
        })
        startSSE()
      })
    }

    if (hasRaf) {
      var fired = false
      requestAnimationFrame(function () {
        if (fired) return
        fired = true
        finish(true)
      })
      setTimeout(function () {
        if (!fired) { fired = true; finish(false) }
      }, 1500)
    } else {
      finish(false)
    }
  }

  clearBoard()
  testCapabilities()
})()
`

function phoneHTML(basePath, sessionToken) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>Hafa TV Draw Test</title>
<style>
*{box-sizing:border-box;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
html,body{margin:0;padding:0;height:100%;background:#091722;color:#f3f7fa;font:-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;overflow:hidden}
.page{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;padding:16px}
#banner{font-size:18px;font-weight:600;color:#9ff3dc;margin-bottom:10px;text-align:center}
#pad{width:min(88vw,72vh);height:min(88vw,72vh);background:#ffffff;border:3px solid #9ff3dc;border-radius:12px;touch-action:none;display:block}
.controls{margin-top:12px;display:flex;align-items:center}
button{font-size:16px;padding:10px 22px;border-radius:10px;border:0;background:#1d5c78;color:#fff;font-weight:600}
#info{margin-left:14px;font-size:14px;color:#c7d8e3}
</style>
</head>
<body>
<div class="page" id="app" data-base="${basePath}" data-session="${sessionToken}">
  <div id="banner">Phase 1: SSE — Scribble in the square</div>
  <canvas id="pad" width="500" height="500"></canvas>
  <div class="controls">
    <button id="clear" type="button">Clear</button>
    <span id="info">Sent: 0</span>
  </div>
</div>
<script src="${basePath}/phone.js" defer></script>
</body>
</html>
`
}

const PHONE_JS = `(function () {
  'use strict'
  var app = document.getElementById('app')
  var base = app.getAttribute('data-base')
  var session = app.getAttribute('data-session')
  var pad = document.getElementById('pad')
  var ctx = pad.getContext('2d')
  var banner = document.getElementById('banner')
  var info = document.getElementById('info')
  var clearBtn = document.getElementById('clear')
  var mode = 'sse'
  var drawing = false
  var pending = []
  var nextNewStroke = true
  var lastRaw = null
  var inFlight = false
  var sent = 0

  function resetCanvas() {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, pad.width, pad.height)
    pending = []
    nextNewStroke = true
    lastRaw = null
  }

  function coords(e) {
    var r = pad.getBoundingClientRect()
    var cx = e.touches ? e.touches[0].clientX : e.clientX
    var cy = e.touches ? e.touches[0].clientY : e.clientY
    var x = Math.max(0, Math.min(1000, Math.round(((cx - r.left) / r.width) * 1000)))
    var y = Math.max(0, Math.min(1000, Math.round(((cy - r.top) / r.height) * 1000)))
    return [x, y]
  }

  function addPoint(pt, isStart) {
    if (!isStart && lastRaw) {
      var dx = pt[0] - lastRaw[0], dy = pt[1] - lastRaw[1]
      if (dx * dx + dy * dy < 16) return
    }
    ctx.strokeStyle = '#0d2233'
    ctx.lineWidth = 5
    ctx.lineCap = 'round'
    ctx.beginPath()
    if (isStart || !lastRaw) {
      ctx.moveTo(pt[0] * 0.5, pt[1] * 0.5)
      ctx.lineTo(pt[0] * 0.5 + 0.1, pt[1] * 0.5 + 0.1)
    } else {
      ctx.moveTo(lastRaw[0] * 0.5, lastRaw[1] * 0.5)
      ctx.lineTo(pt[0] * 0.5, pt[1] * 0.5)
    }
    ctx.stroke()
    lastRaw = pt
    if (pending.length < 120) pending.push(pt)
  }

  function flush() {
    if (inFlight || pending.length === 0) return
    inFlight = true
    var batch = pending.splice(0, 120)
    var ns = nextNewStroke
    nextNewStroke = false
    fetch(base + '/draw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Probe-Session': session },
      body: JSON.stringify({ points: batch, newStroke: ns }),
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (r) {
      inFlight = false
      if (r.ok) {
        sent++
        info.textContent = 'Sent: ' + sent
      }
    }).catch(function () { inFlight = false })
  }

  pad.addEventListener('pointerdown', function (e) {
    e.preventDefault()
    drawing = true
    nextNewStroke = true
    lastRaw = null
    addPoint(coords(e), true)
  })
  pad.addEventListener('pointermove', function (e) {
    if (!drawing) return
    e.preventDefault()
    addPoint(coords(e), false)
  })
  function endStroke() { drawing = false; lastRaw = null }
  pad.addEventListener('pointerup', endStroke)
  pad.addEventListener('pointercancel', endStroke)

  clearBtn.addEventListener('click', function () {
    resetCanvas()
    fetch(base + '/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Probe-Session': session },
      body: '{}',
      credentials: 'omit',
      cache: 'no-store'
    }).catch(function () {})
  })

  setInterval(flush, 80)
  setInterval(function () {
    fetch(base + '/status', { credentials: 'omit', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null })
      .then(function (st) {
        if (!st || !st.mode || st.mode === mode) return
        mode = st.mode
        resetCanvas()
        banner.textContent = mode === 'poll'
          ? 'Phase 2: 100 ms Fetch — Scribble in the square'
          : 'Phase 1: SSE — Scribble in the square'
      }).catch(function () {})
  }, 1000)

  resetCanvas()
})()
`

export function createProbeServer({
  env,
  local = env?.LOCAL,
  tv = env?.TV,
  name = env?.NAME,
  port = Number(env?.PROBE_PORT ?? 0),
  mode = env?.PROBE_MODE ?? 'handoff',
  readTLS,
  onEvent = () => {},
  now = () => performance.now()
}) {
  if (!launcherName(name)) throw Error('Invalid probe hostname')
  const loopback = local === '127.0.0.1' && tv === '127.0.0.1'
  if (!loopback && (!isPrivateIPv4(local) || !isPrivateIPv4(tv) || local === tv)) {
    throw Error('Invalid probe LAN addresses')
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (port >= 8753 && port <= 8756)) {
    throw Error('Invalid probe port')
  }
  if (port === 0 && !loopback) throw Error('Configured probe port required outside loopback')
  if (mode !== 'handoff' && mode !== 'launch') throw Error('Invalid probe mode')

  const tls = (readTLS ?? homeTLS)(env)
  const suppliedToken = env?.PROBE_PHONE_TOKEN
  const validSuppliedToken = typeof suppliedToken === 'string' && /^[0-9a-f]{32}$/.test(suppliedToken)
    ? suppliedToken : null
  const phoneToken = mode === 'handoff' ? (validSuppliedToken ?? randomBytes(16).toString('hex')) : null
  const phoneSession = mode === 'handoff' ? randomBytes(16).toString('hex') : null
  let boundPhonePeer = null
  let transportMode = 'sse'
  let tvStream = null
  let beatTimer = null
  let clearPendingForPoll = false
  let actualPort = port
  let hostHeader = ''
  let originHeader = ''
  let closing = false

  let userAgent = null
  let rttMs = null
  let tvLoaded = false
  const capabilities = {
    eventSource: false,
    sseConnected: false,
    canvas: false,
    svg: false,
    fetch: false,
    requestAnimationFrame: false
  }
  const remoteKeys = []
  const modes = {
    sse: newModeState(),
    poll: newModeState()
  }

  function summary() {
    return {
      tvLoaded,
      userAgent,
      rttMs,
      capabilities: { ...capabilities },
      remoteKeys: [...remoteKeys],
      sse: summarizeMode(modes.sse),
      fetchLoop: summarizeMode(modes.poll)
    }
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let data = ''
      req.on('data', chunk => {
        if (data.length + chunk.length > MAX_BODY) {
          req.destroy()
          reject(Error('oversized'))
          return
        }
        data += chunk.toString('utf8')
      })
      req.on('end', () => {
        try { resolve(JSON.parse(data)) } catch { reject(Error('bad-json')) }
      })
      req.on('error', reject)
    })
  }

  function sendSSE(eventName, payload) {
    if (!tvStream || tvStream.destroyed || tvStream.writableEnded) return
    try {
      tvStream.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`)
    } catch {}
  }

  function securityHeaders(res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  }

  function deny(res) {
    if (!res.headersSent) res.writeHead(404, { Connection: 'close' })
    res.end()
  }

  function validPoints(points) {
    if (!Array.isArray(points) || points.length === 0 || points.length > MAX_POINTS_PER_BATCH) return null
    const clean = []
    for (const pt of points) {
      if (!Array.isArray(pt) || pt.length !== 2) return null
      const x = pt[0], y = pt[1]
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 1000 || y < 0 || y > 1000) return null
      clean.push([x, y])
    }
    return clean
  }

  function recordFrameSamples(bucket, samples) {
    if (!Array.isArray(samples)) return
    const limit = Math.min(samples.length, MAX_FRAME_SAMPLES_PER_MSG)
    for (let i = 0; i < limit; i++) {
      if (bucket.frameTimesMs.length >= MAX_FRAMES_PER_MODE) break
      const f = samples[i]
      if (typeof f === 'number' && Number.isFinite(f) && f > 0 && f < 10000) {
        bucket.frameTimesMs.push(f)
        if (f > 34) bucket.slowFramesOver34ms++
      }
    }
  }

  function allowedPhonePeer(remote) {
    if (loopback) return remote === '127.0.0.1'
    return isPrivateIPv4(remote)
  }

  const server = createServer(tls, async (req, res) => {
    securityHeaders(res)
    if (closing || !req.socket.encrypted || req.headers.host !== hostHeader) return deny(res)

    const remote = req.socket.remoteAddress
    const url = new URL(req.url, originHeader)
    const path = url.pathname

    // Phone routes (only in handoff mode, exact 128-bit token, single bound LAN phone)
    if (phoneToken && path.startsWith('/phone/')) {
      const parts = path.split('/')
      const suppliedToken = parts[2] || ''
      const sub = parts.length === 3 ? '' : '/' + parts.slice(3).join('/')
      if (!safeEqual(suppliedToken, phoneToken) || !allowedPhonePeer(remote)) return deny(res)
      if (boundPhonePeer !== null && boundPhonePeer !== remote) return deny(res)
      if (req.method === 'GET' && sub === '') {
        boundPhonePeer = remote
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.end(phoneHTML('/phone/' + phoneToken, phoneSession))
      }
      if (boundPhonePeer !== remote) return deny(res)
      if (req.method === 'GET' && sub === '/phone.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
        return res.end(PHONE_JS)
      }
      if (req.method === 'GET' && sub === '/status') {
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify({ mode: transportMode }))
      }
      if (req.method === 'POST' && (sub === '/draw' || sub === '/clear')) {
        if (req.headers.origin !== originHeader || req.headers['content-type'] !== 'application/json' ||
            !safeEqual(req.headers['x-probe-session'], phoneSession)) {
          return deny(res)
        }
        try {
          const body = await readJson(req)
          if (sub === '/clear') {
            if (transportMode === 'sse') sendSSE('mode', { mode: 'clear' })
            else clearPendingForPoll = true
            res.setHeader('Content-Type', 'application/json')
            return res.end(JSON.stringify({ ok: true }))
          }
          const points = validPoints(body?.points)
          if (!points) return deny(res)
          const bucket = modes[transportMode]
          if (bucket.seq >= MAX_BATCHES_PER_MODE) {
            res.setHeader('Content-Type', 'application/json')
            return res.end(JSON.stringify({ ok: false, full: true }))
          }
          const seq = ++bucket.seq
          const receivedAt = now()
          bucket.sentAt.set(seq, receivedAt)
          const batch = { seq, mode: transportMode, points, newStroke: body.newStroke === true }
          if (transportMode === 'sse') {
            sendSSE('batch', batch)
          } else {
            bucket.batches.push(batch)
          }
          onEvent({ event: 'progress', mode: transportMode, sent: bucket.sentAt.size, drawn: bucket.acked.size })
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ ok: true, seq }))
        } catch {
          return deny(res)
        }
      }
      return deny(res)
    }

    // TV routes (exact TV address only)
    if (remote !== tv) return deny(res)

    if (req.method === 'GET' && path === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.end(TV_HTML)
    }
    if (req.method === 'GET' && path === '/tv.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      return res.end(TV_JS)
    }
    if (req.method === 'GET' && path === '/tv/events') {
      if (tvStream && !tvStream.destroyed) {
        try { tvStream.end() } catch {}
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive'
      })
      res.flushHeaders?.()
      res.write(': connected\n\n')
      tvStream = res
      sendSSE('mode', { mode: transportMode })
      req.on('close', () => {
        if (tvStream === res) tvStream = null
      })
      return
    }
    if (req.method === 'GET' && path === '/tv/poll') {
      const since = Number(url.searchParams.get('since') || '0')
      if (!Number.isInteger(since) || since < 0) return deny(res)
      const pending = transportMode === 'poll' ? modes.poll.batches.filter(b => b.seq > since) : []
      const clear = transportMode === 'poll' && clearPendingForPoll
      if (clear) clearPendingForPoll = false
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ mode: transportMode, batches: pending, clear }))
    }
    if (req.method === 'POST' && (path === '/tv/report' || path === '/tv/ack' || path === '/tv/ping')) {
      if (req.headers.origin !== originHeader || req.headers['content-type'] !== 'application/json') {
        return deny(res)
      }
      try {
        const body = await readJson(req)
        if (path === '/tv/ping') {
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ ok: true }))
        }
        if (path === '/tv/report') {
          if (body?.type === 'caps' && body.capabilities && typeof body.capabilities === 'object') {
            tvLoaded = true
            userAgent = typeof body.userAgent === 'string'
              ? body.userAgent.replace(/[^\x20-\x7e]/g, '').slice(0, 512)
              : null
            for (const key of ['eventSource', 'canvas', 'svg', 'fetch', 'requestAnimationFrame']) {
              capabilities[key] = body.capabilities[key] === true
            }
            if (typeof body.rttMs === 'number' && Number.isFinite(body.rttMs) && body.rttMs >= 0 && body.rttMs < 10000) {
              rttMs = Math.round(body.rttMs * 100) / 100
            }
            onEvent({ event: 'tvLoaded', userAgent, capabilities: { ...capabilities }, rttMs })
          } else if (body?.type === 'sse') {
            capabilities.sseConnected = body.connected === true
            onEvent({ event: 'sse', connected: capabilities.sseConnected })
          } else if (body?.type === 'key' && typeof body.name === 'string') {
            const clean = body.name.replace(/[^\x20-\x7e]/g, '').slice(0, 32)
            if (clean && remoteKeys.length < MAX_KEYS && !remoteKeys.includes(clean)) {
              remoteKeys.push(clean)
            }
            if (clean) onEvent({ event: 'key', name: clean })
          } else if (body?.type === 'frames') {
            const fMode = body?.mode === 'poll' ? 'poll' : body?.mode === 'sse' ? 'sse' : null
            if (fMode && Array.isArray(body.samples)) {
              recordFrameSamples(modes[fMode], body.samples)
            }
          }
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ ok: true }))
        }
        if (path === '/tv/ack') {
          const ackMode = body?.mode === 'poll' ? 'poll' : body?.mode === 'sse' ? 'sse' : null
          const seq = body?.seq
          if (!ackMode || !Number.isInteger(seq) || seq < 1) return deny(res)
          const bucket = modes[ackMode]
          const receivedAt = bucket.sentAt.get(seq)
          if (receivedAt !== undefined && !bucket.acked.has(seq)) {
            bucket.acked.add(seq)
            const rawAck = Math.max(0, now() - receivedAt)
            const halfRtt = (rttMs ?? 0) / 2
            const estDelay = Math.max(0, rawAck - halfRtt)
            bucket.rawAckMs.push(rawAck)
            bucket.delaysMs.push(estDelay)
            if (Array.isArray(body.frameSamples)) {
              recordFrameSamples(bucket, body.frameSamples)
            } else if (typeof body.frameMs === 'number' && Number.isFinite(body.frameMs) && body.frameMs > 0 && body.frameMs < 10000) {
              recordFrameSamples(bucket, [body.frameMs])
            }
            if (Number.isInteger(body.missing) && body.missing > 0) {
              bucket.gapsReported += body.missing
            }
            // Discard raw stroke points once acknowledged in poll mode so nothing is kept
            if (ackMode === 'poll') {
              bucket.batches = bucket.batches.filter(b => b.seq > seq)
            }
            onEvent({ event: 'progress', mode: ackMode, sent: bucket.sentAt.size, drawn: bucket.acked.size })
          }
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ ok: true }))
        }
      } catch {
        return deny(res)
      }
    }

    return deny(res)
  })

  const closeConnections = trackConnections(server)

  function setMode(nextMode) {
    if (nextMode !== 'sse' && nextMode !== 'poll') return
    transportMode = nextMode
    if (nextMode === 'poll') {
      sendSSE('mode', { mode: 'poll' })
      if (tvStream && !tvStream.destroyed) {
        try { tvStream.end() } catch {}
        tvStream = null
      }
    }
  }

  let closedPromise = null
  function close() {
    if (closedPromise) return closedPromise
    closing = true
    clearInterval(beatTimer)
    modes.sse.batches = []
    modes.poll.batches = []
    closedPromise = new Promise(resolve => {
      if (tvStream && !tvStream.destroyed) {
        try { tvStream.end() } catch {}
        tvStream = null
      }
      if (!server.listening) return resolve(summary())
      server.once('close', () => resolve(summary()))
      closeConnections()
    })
    return closedPromise
  }

  async function listen() {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, local, () => {
        server.off('error', reject)
        resolve()
      })
    })
    actualPort = server.address().port
    hostHeader = `${name}:${actualPort}`
    originHeader = `https://${hostHeader}`
    beatTimer = setInterval(() => {
      if (tvStream && !tvStream.destroyed && !tvStream.writableEnded) {
        try { tvStream.write(': beat\n\n') } catch {}
      }
    }, 3000)
    beatTimer.unref?.()
    return {
      port: actualPort,
      tvUrl: `${originHeader}/`,
      phoneUrl: phoneToken ? `${originHeader}/phone/${phoneToken}` : null,
      phoneToken
    }
  }

  return Object.freeze({ listen, setMode, summary, close })
}

async function main() {
  if (process.stdin.isTTY || process.stdout.isTTY) {
    throw Error('Probe server runs under hafa-tv-home probe.')
  }
  process.stdout.on('error', () => {})
  const emit = obj => {
    if (process.stdout.writable && !process.stdout.destroyed) {
      try { process.stdout.write(JSON.stringify(obj) + '\n') } catch {}
    }
  }
  const probe = createProbeServer({ env: process.env, onEvent: emit })
  let stopping = false
  async function shutdown() {
    if (stopping) return
    stopping = true
    const finalSummary = await probe.close()
    emit({ event: 'stopped', summary: finalSummary })
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGHUP', shutdown)
  process.stdin.once('end', shutdown)
  process.stdin.once('close', shutdown)

  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        const msg = JSON.parse(line)
        if (msg.action === 'mode' && (msg.mode === 'sse' || msg.mode === 'poll')) {
          probe.setMode(msg.mode)
        } else if (msg.action === 'stats') {
          emit({ event: 'summary', summary: probe.summary() })
        } else if (msg.action === 'stop') {
          void shutdown()
        }
      } catch {}
    }
  })

  const info = await probe.listen()
  emit({ event: 'ready', port: info.port, tvUrl: info.tvUrl, phoneUrl: info.phoneUrl })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { process.exit(1) })
}
