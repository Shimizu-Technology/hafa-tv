/* Hafa TV phone game client.
 * Kid-friendly, zero-scroll play, 60 Hz sampled & 80 ms batched drawing,
 * textContent-only rendering for every dynamic string.
 */
(function (root) {
  'use strict'

  const DRAW_COLORS = ['#1A2332', '#EF4B4C', '#E8A800', '#24934A', '#2174C9', '#8F4E24']
  const DRAW_COLOR_NAMES = ['Black', 'Red', 'Yellow', 'Green', 'Blue', 'Brown']
  const LINE_WIDTH_UNITS = 14
  const CANVAS_UNITS = 1000
  const MIN_POINT_DISTANCE_SQ = 16
  const MAX_POINTS_PER_BATCH = 128
  const SAMPLE_INTERVAL_MS = 16
  const BATCH_INTERVAL_MS = 80
  const HERE_INTERVAL_MS = 3000
  const SILENCE_TIMEOUT_MS = 9000
  const REQUEST_TIMEOUT_MS = 5000
  const RECONNECT_DELAYS = [1000, 2000, 4000]
  const ACT_TRIES = 3
  const OLDER_GAMES = ['match', 'draw'] // Drawn by this file. Every other game brings its own panel.
  const SAFE_KEY_RE = /^[a-z0-9][a-z0-9-]*$/

  const MESSAGES = Object.freeze({
    full: 'This game is full. 8 can play.',
    wrongCode: "That code isn't right. Check the TV.",
    avatarTaken: 'Someone just took that one. Pick another.',
    rateLimited: 'Wait a moment, then try again.',
    pageFull: 'The page is full. Clear it to keep drawing.',
    removed: "You're out of this game.",
    closed: 'Game over. Scan the TV to play again.',
    replaced: 'Playing in another tab.',
    stillOnTv: 'Your drawing is still on the TV. Keep going, or tap Clear.',
    waitingForHost: 'Waiting for the crown player',
    lateJoiner: "You're in next",
    watchTv: 'Watch the TV',
  })

  const AVATAR_NAMES = Object.freeze({
    'avatar-01': 'Lion',
    'avatar-02': 'Bear',
    'avatar-03': 'Monkey',
    'avatar-04': 'Elephant',
    'avatar-05': 'Rabbit',
    'avatar-06': 'Frog',
    'avatar-07': 'Owl',
    'avatar-08': 'Penguin',
    'avatar-09': 'Panda',
    'avatar-10': 'Giraffe',
    'avatar-11': 'Tiger',
    'avatar-12': 'Whale',
  })

  function avatarLabel(key) {
    if (key && Object.prototype.hasOwnProperty.call(AVATAR_NAMES, key)) {
      return AVATAR_NAMES[key]
    }
    return 'Player'
  }

  function artLabel(key) {
    if (typeof key !== 'string' || !key) return 'Picture'
    if (Object.prototype.hasOwnProperty.call(AVATAR_NAMES, key)) {
      return AVATAR_NAMES[key]
    }
    return key
      .split('-')
      .map(p => (p ? p.charAt(0).toUpperCase() + p.slice(1) : ''))
      .join(' ')
  }

  function safeArtSrc(key) {
    if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return ''
    return '/art/' + key + '.svg'
  }

  function normalizeCodeInput(value) {
    if (typeof value !== 'string') return ''
    return value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4)
  }

  function reconnectDelay(attempt) {
    const idx = attempt < 0 ? 0 : attempt
    return RECONNECT_DELAYS[Math.min(idx, RECONNECT_DELAYS.length - 1)]
  }

  function parseConnectionEvent(raw) {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && typeof parsed.connection === 'string' && parsed.connection.trim()) {
        return parsed.connection.trim()
      }
    } catch {}
    return null
  }

  function phoneScreenForState(ctx) {
    if (!ctx || typeof ctx !== 'object') return 'loading'
    if (ctx.terminal === 'closed') return 'closed'
    if (ctx.terminal === 'removed') return 'removed'
    if (ctx.terminal === 'replaced') return 'replaced'
    if (ctx.terminal === 'full') return 'full'
    const view = ctx.view
    if (!view) {
      if (ctx.roomInfo) {
        return ctx.roomInfo.full ? 'full' : 'avatar-pick'
      }
      return ctx.checkedSession ? 'code-entry' : 'loading'
    }
    if (view.open === false || view.status === 'closed') return 'closed'
    if (view.status === 'removed') return 'removed'
    if (view.status === 'unjoined') {
      if (view.full) return 'full'
      if (ctx.roomInfo) return ctx.roomInfo.full ? 'full' : 'avatar-pick'
      return 'code-entry'
    }
    if (view.status === 'lobby') return 'lobby'
    if (view.status === 'results') return 'results'
    if (view.status === 'playing') {
      if (Object.prototype.hasOwnProperty.call(view, 'panel')) return 'panel'
      if (view.role === 'late-joiner') return 'late-joiner'
      if (view.game === 'match') {
        if (view.stage === 'get-ready') return 'match-get-ready'
        if (view.stage === 'question') return 'match-question'
        if (view.stage === 'reveal') return 'match-reveal'
      }
      if (view.game === 'draw') {
        if (view.role === 'drawer') {
          if (view.stage === 'ready') return 'draw-drawer-ready'
          if (view.stage === 'draw-watch' || view.stage === 'draw-guess') return 'draw-drawer-canvas'
          if (view.stage === 'reveal') return 'draw-drawer-reveal'
        } else {
          if (view.stage === 'ready' || view.stage === 'draw-watch') return 'draw-guesser-watch'
          if (view.stage === 'draw-guess') return 'draw-guesser-guess'
          if (view.stage === 'reveal') return 'draw-guesser-reveal'
        }
      }
    }
    return 'loading'
  }

  function errorCode(res) {
    return res && res.data && typeof res.data.error === 'string' ? res.data.error : null
  }

  function classifyConnectionError(res, sentConnectionId, activeConnectionId) {
    if (!res || res.ok) return 'none'
    const err = errorCode(res)
    if (res.status === 410 || err === 'room-closed') return 'closed'
    if (res.status === 403 && err === 'player-removed') return 'removed'
    if (!sentConnectionId || sentConnectionId !== activeConnectionId) return 'ignore'
    if (res.status === 409 && err === 'replaced') return 'replaced'
    if (res.status === 409 && (err === 'not-connected' || err === 'not-joined')) return 'reconnect'
    return 'none'
  }

  function shouldRestartOnHashChange(ctx, nextHashCode) {
    const code = normalizeCodeInput(nextHashCode)
    if (code.length !== 4) return false
    if (!ctx || typeof ctx !== 'object') return true
    const inActiveGame = Boolean(!ctx.terminal && ctx.view && ctx.view.status === 'playing')
    return !inActiveGame
  }

  function choicesQuestionKey(view) {
    if (!view || !Array.isArray(view.choices)) return ''
    const roundPart = view.game === 'draw' ? 'draw:' + view.turnNumber : 'match:' + view.questionNumber
    const sig = view.choices.map(c => String(c.index) + ':' + String(c.key || c.word || '')).join('|')
    return roundPart + ':' + sig
  }

  function postJsonWithFetch(fetchImpl, path, body, timeoutMs = REQUEST_TIMEOUT_MS, more = {}) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    let timer = null
    if (controller && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { controller.abort() } catch {}
      }, timeoutMs)
    }
    // Asked for right here, not a moment later: the page may be closing.
    return new Promise(done => done(fetchImpl(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
      ...more,
    })))
      .then(res => res.json().catch(() => null).then(data => ({ ok: res.ok, status: res.status, data })))
      .catch(() => ({ ok: false, status: 0, data: null }))
      .finally(() => {
        if (timer !== null) clearTimeout(timer)
      })
  }

  function shouldCloseConfirmForStage(confirmStage, nextView) {
    if (confirmStage === null || confirmStage === undefined) return false
    if (!nextView || typeof nextView !== 'object') return true
    if (nextView.status === 'closed' || nextView.status === 'removed' || nextView.status === 'unjoined') return true
    return nextView.stageNumber !== confirmStage
  }

  // Pure drawing sampler & batcher matching section 7 & games/drawing.mjs rules:
  // - samples <= 60 Hz, drops points closer than 4 units (dx^2 + dy^2 < 16)
  // - flushes at most 128 points and 128 ops per batch, one request at a time
  // - retries exact same batch + seq after a lost reply / 5xx / 429
  // - on 400 drops batch and starts a new line for the next point
  // - Clear waits for any in-flight batch before sending
  function createDrawBatcher(options) {
    const opts = options || {}
    const onSendBatch = opts.onSendBatch || (() => Promise.resolve({ ok: true, status: 200 }))
    const onSendClear = opts.onSendClear || (() => Promise.resolve({ ok: true, status: 200 }))
    const onPageFull = opts.onPageFull || (() => {})
    const onCleared = opts.onCleared || (() => {})
    const nowFn = opts.nowFn || (() => Date.now())

    let nextSeq = 1
    let queue = []
    let inFlight = null // { seq, ops, retryCount }
    let clearing = false
    let clearPending = false
    let pageFull = false

    let strokeOpenLocal = false
    let strokeColor = 0
    let lastPoint = null
    let lastSampleAt = -Infinity
    let serverLineOpen = false

    function clampCoord(v) {
      const n = Math.round(Number(v))
      if (!Number.isFinite(n)) return 0
      return Math.max(0, Math.min(CANVAS_UNITS, n))
    }

    function farEnough(a, b) {
      const dx = a[0] - b[0]
      const dy = a[1] - b[1]
      return dx * dx + dy * dy >= MIN_POINT_DISTANCE_SQ
    }

    function pushPointOp(isStart, color, pt) {
      const last = queue[queue.length - 1]
      if (!isStart && last && (last.op === 'start' || last.op === 'extend')) {
        last.points.push(pt)
      } else if (isStart) {
        queue.push({ op: 'start', color, points: [pt] })
      } else {
        queue.push({ op: 'extend', points: [pt] })
      }
    }

    function startStroke(color, rawX, rawY, now = nowFn()) {
      if (pageFull) return null
      const pt = [clampCoord(rawX), clampCoord(rawY)]
      strokeOpenLocal = true
      strokeColor = Number.isInteger(color) && color >= 0 && color < DRAW_COLORS.length ? color : 0
      lastPoint = pt
      lastSampleAt = now
      pushPointOp(true, strokeColor, pt)
      return pt
    }

    function moveStroke(rawX, rawY, now = nowFn()) {
      if (!strokeOpenLocal || pageFull) return null
      if (now - lastSampleAt < SAMPLE_INTERVAL_MS) return null
      const pt = [clampCoord(rawX), clampCoord(rawY)]
      if (lastPoint && !farEnough(lastPoint, pt)) return null
      const needsStart = !serverLineOpen && queue.length === 0 && !inFlight
      lastPoint = pt
      lastSampleAt = now
      pushPointOp(needsStart, strokeColor, pt)
      return pt
    }

    function endStroke() {
      if (!strokeOpenLocal) return
      strokeOpenLocal = false
      lastPoint = null
      const last = queue[queue.length - 1]
      if (!last || last.op !== 'end') {
        queue.push({ op: 'end' })
      }
    }

    function takeNextOps() {
      const ops = []
      let pts = 0
      let simOpen = serverLineOpen

      while (queue.length > 0 && ops.length < MAX_POINTS_PER_BATCH) {
        const head = queue[0]
        if (head.op === 'end') {
          queue.shift()
          if (simOpen) {
            ops.push({ op: 'end' })
            simOpen = false
          }
          continue
        }

        const remainingPts = MAX_POINTS_PER_BATCH - pts
        if (remainingPts <= 0) break

        let opType = head.op
        if (opType === 'extend' && !simOpen) {
          opType = 'start'
        }

        if (head.points.length <= remainingPts) {
          queue.shift()
          if (opType === 'start') {
            ops.push({ op: 'start', color: head.color !== undefined ? head.color : strokeColor, points: head.points })
          } else {
            ops.push({ op: 'extend', points: head.points })
          }
          pts += head.points.length
          simOpen = true
        } else {
          const slice = head.points.slice(0, remainingPts)
          const rest = head.points.slice(remainingPts)
          queue[0] = { op: 'extend', color: head.color !== undefined ? head.color : strokeColor, points: rest }
          if (opType === 'start') {
            ops.push({ op: 'start', color: head.color !== undefined ? head.color : strokeColor, points: slice })
          } else {
            ops.push({ op: 'extend', points: slice })
          }
          pts += slice.length
          simOpen = true
          break
        }
      }

      return { ops, nextSimOpen: simOpen }
    }

    function runPendingClear() {
      if (!clearPending || inFlight || clearing) return null
      clearPending = false
      clearing = true
      queue = []
      strokeOpenLocal = false
      lastPoint = null
      serverLineOpen = false
      let req
      try {
        req = Promise.resolve(onSendClear())
      } catch (err) {
        req = Promise.reject(err)
      }
      return req
        .then(res => {
          clearing = false
          if (res && res.ok) {
            pageFull = false
            onCleared()
          }
          return res
        })
        .catch(() => {
          clearing = false
        })
    }

    function sendInFlight() {
      if (!inFlight) return null
      const batch = inFlight
      let req
      try {
        req = Promise.resolve(onSendBatch({ seq: batch.seq, ops: batch.ops }))
      } catch (err) {
        req = Promise.reject(err)
      }
      return req
        .then(res => {
          if (inFlight !== batch) return res
          if (res && res.ok) {
            const expected = res.data && Number.isInteger(res.data.expectedSeq) ? res.data.expectedSeq : batch.seq + 1
            nextSeq = Math.max(nextSeq, expected)
            serverLineOpen = batch.nextSimOpen
            inFlight = null
            if (clearPending) return runPendingClear()
            return res
          }
          const status = res ? res.status : 0
          const err = errorCode(res)
          if (status === 409 && err === 'page-full') {
            inFlight = null
            queue = []
            pageFull = true
            onPageFull((res.data && res.data.message) || MESSAGES.pageFull)
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 409 && err === 'batch-gap') {
            const expected = res.data && res.data.expectedSeq
            if (Number.isInteger(expected)) nextSeq = expected
            inFlight = null
            serverLineOpen = false
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 400) {
            // Section 7: "On 400 it drops the batch and begins a new line."
            inFlight = null
            serverLineOpen = false
            if (queue.length > 0 && queue[0].op === 'extend') {
              queue[0] = { op: 'start', color: strokeColor, points: queue[0].points }
            }
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 409 && err === 'not-connected') {
            // Wi-Fi blink / disconnected stream: keep exact same batch + seq to resend on new connection!
            batch.retryCount += 1
            batch.waitingRetry = true
            return res
          }
          if (status === 403 || status === 404 || status === 410 || (status === 409 && (err === 'replaced' || err === 'stale-stage' || err === 'wrong-stage'))) {
            inFlight = null
            queue = []
            return res
          }
          // Lost reply / 5xx / 429: keep exact same batch and seq for next flush retry!
          batch.retryCount += 1
          batch.waitingRetry = true
          return res
        })
        .catch(() => {
          if (inFlight === batch) {
            batch.retryCount += 1
            batch.waitingRetry = true
          }
        })
    }

    function flush() {
      if (clearing) return null
      if (inFlight) {
        if (inFlight.waitingRetry) {
          inFlight.waitingRetry = false
          return sendInFlight()
        }
        return null
      }
      if (clearPending) {
        return runPendingClear()
      }
      if (pageFull || queue.length === 0) return null
      const taken = takeNextOps()
      if (taken.ops.length === 0) return null
      inFlight = {
        seq: nextSeq,
        ops: taken.ops,
        nextSimOpen: taken.nextSimOpen,
        retryCount: 0,
        waitingRetry: false,
      }
      return sendInFlight()
    }

    function requestClear() {
      queue = []
      strokeOpenLocal = false
      lastPoint = null
      clearPending = true
      if (!inFlight && !clearing) {
        return runPendingClear()
      }
      return null
    }

    function syncCanvasStatus(canvasStatus) {
      if (!canvasStatus || typeof canvasStatus !== 'object') return
      if (Number.isInteger(canvasStatus.expectedSeq) && canvasStatus.expectedSeq > nextSeq && !inFlight) {
        nextSeq = canvasStatus.expectedSeq
      }
      if (canvasStatus.full) {
        pageFull = true
      } else if (canvasStatus.pointCount === 0) {
        pageFull = false
      }
    }

    function resetTurn(expectedSeq = 1) {
      nextSeq = Number.isInteger(expectedSeq) && expectedSeq >= 1 ? expectedSeq : 1
      queue = []
      inFlight = null
      clearing = false
      clearPending = false
      pageFull = false
      strokeOpenLocal = false
      lastPoint = null
      lastSampleAt = -Infinity
      serverLineOpen = false
    }

    function getState() {
      return {
        nextSeq,
        queuedOps: queue.length,
        inFlight: inFlight ? { seq: inFlight.seq, ops: inFlight.ops, retryCount: inFlight.retryCount } : null,
        clearPending,
        clearing,
        pageFull,
        serverLineOpen,
      }
    }

    return {
      startStroke,
      moveStroke,
      endStroke,
      flush,
      requestClear,
      syncCanvasStatus,
      resetTurn,
      getState,
    }
  }

  const exported = {
    DRAW_COLORS,
    DRAW_COLOR_NAMES,
    LINE_WIDTH_UNITS,
    CANVAS_UNITS,
    MIN_POINT_DISTANCE_SQ,
    MAX_POINTS_PER_BATCH,
    SAMPLE_INTERVAL_MS,
    BATCH_INTERVAL_MS,
    HERE_INTERVAL_MS,
    SILENCE_TIMEOUT_MS,
    REQUEST_TIMEOUT_MS,
    RECONNECT_DELAYS,
    MESSAGES,
    avatarLabel,
    artLabel,
    safeArtSrc,
    normalizeCodeInput,
    reconnectDelay,
    parseConnectionEvent,
    errorCode,
    classifyConnectionError,
    shouldRestartOnHashChange,
    choicesQuestionKey,
    postJsonWithFetch,
    shouldCloseConfirmForStage,
    phoneScreenForState,
    createDrawBatcher,
  }

  root.HafaGameApp = exported
  if (typeof module === 'object' && module.exports) {
    module.exports = exported
  }

  if (typeof document === 'undefined' || !document.getElementById) return

  // --- Phone DOM controller ---
  const appEl = document.getElementById('app')
  const rootEl = document.getElementById('phone-root')
  const reconnectBar = document.getElementById('reconnect-bar')
  const confirmDialog = document.getElementById('confirm-dialog')
  const confirmTitle = document.getElementById('confirm-title')
  const confirmBody = document.getElementById('confirm-body')
  const confirmCancel = document.getElementById('confirm-cancel')
  const confirmOk = document.getElementById('confirm-ok')

  if (!appEl || !rootEl) return

  const state = {
    checkedSession: false,
    sessionEstablished: false,
    view: null,
    roomInfo: null,
    code: normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : ''),
    banner: null, // { text, isError }
    terminal: null, // 'closed' | 'removed' | 'replaced' | 'full' | null
    connectionId: null,
    moreOpen: false,
    nameOpen: false,
    nameDraft: null,
    nameError: null,
    joining: false,
    selectedColor: 0,
    drawTurnKey: null,
    localStrokeCount: 0,
    pageFullMessage: null,
    reconnecting: false,
    fromClosed: false,
  }

  let stream = null
  let silenceTimer = null
  let reconnectTimer = null
  let reconnectAttempt = 0
  let hereTimer = null
  let drawFlushTimer = null
  let wakeLock = null
  let confirmState = null // { onOk, stage }

  let activeCanvas = null
  let activeCanvasCtx = null
  let activePointerId = null
  let activeTimerFill = null
  let activeCountdownEl = null
  let timerSync = null
  let rafId = null
  let lastRenderedScreen = null
  let mountedShell = null // { screen, dynamicSlot, nameSlot }
  let mountedNameEditor = null // persistent DOM for lobby/results name input
  let mountedChoices = null // { key, shell, scoreEl, tagEl, timerFill, buttons, footer, footerKey }
  let activeDrawerTimerFill = null
  let mountedPanel = null // { shell, scoreEl, pillEl, skipBtn, track, timerFill, slot, waiting }

  function nowMono() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
  }

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function makeSvg(viewBox, pathD, attrs) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', viewBox)
    svg.setAttribute('aria-hidden', 'true')
    const p = document.createElementNS(ns, 'path')
    p.setAttribute('d', pathD)
    for (const k of Object.keys(attrs || {})) p.setAttribute(k, attrs[k])
    svg.appendChild(p)
    return svg
  }

  function makeBrandMark() {
    const row = el('div', 'brand-row')
    row.appendChild(makeSvg(
      '0 0 48 40',
      'M3 23Q13 15 24 23T45 23M3 33Q13 25 24 33T45 33M12 13a12 12 0 0 1 24 0',
      { fill: 'none', stroke: 'currentColor', 'stroke-width': '4', 'stroke-linecap': 'round' },
    ))
    row.appendChild(el('span', '', 'Hafa TV'))
    return row
  }

  function makeCrownSvg() {
    const svg = makeSvg(
      '0 0 48 36',
      'M4 30 L8 10 L18 19 L24 5 L30 19 L40 10 L44 30 Z',
      { fill: '#FFD13B', stroke: '#1A2332', 'stroke-width': '3.5', 'stroke-linejoin': 'round' },
    )
    svg.setAttribute('class', 'crown-inline')
    return svg
  }

  function makePlayTriangleSvg() {
    return makeSvg('0 0 32 32', 'M9 6 L26 16 L9 26 Z', { fill: 'currentColor' })
  }

  function makeReplayArrowSvg() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 36 36')
    svg.setAttribute('aria-hidden', 'true')
    const arc = document.createElementNS(ns, 'path')
    arc.setAttribute('d', 'M28 18 A10 10 0 1 1 24.5 10.4')
    arc.setAttribute('fill', 'none')
    arc.setAttribute('stroke', 'currentColor')
    arc.setAttribute('stroke-width', '3.8')
    arc.setAttribute('stroke-linecap', 'round')
    const head = document.createElementNS(ns, 'path')
    head.setAttribute('d', 'M24.5 5.5 L26 12.5 L19 11.5 Z')
    head.setAttribute('fill', 'currentColor')
    svg.appendChild(arc)
    svg.appendChild(head)
    return svg
  }

  function makeArtImg(key, altText) {
    const img = document.createElement('img')
    img.src = safeArtSrc(key)
    img.alt = altText !== undefined ? altText : artLabel(key)
    img.draggable = false
    return img
  }

  function openConfirm(title, body, okLabel, onOk, onNo) {
    closeConfirm()
    confirmTitle.textContent = title
    confirmBody.textContent = body
    confirmOk.textContent = okLabel
    confirmState = {
      onOk,
      onNo,
      stage: state.view && typeof state.view.stageNumber === 'number' ? state.view.stageNumber : null,
    }
    confirmDialog.hidden = false
    confirmCancel.focus()
  }

  function closeConfirm() {
    const saved = confirmState
    confirmState = null
    confirmDialog.hidden = true
    if (saved && saved.onNo) saved.onNo()
  }

  confirmCancel.addEventListener('click', closeConfirm)
  confirmOk.addEventListener('click', () => {
    const saved = confirmState
    const late = saved && saved.stage !== null && state.view && state.view.stageNumber !== saved.stage
    if (saved && !late) saved.onNo = null
    closeConfirm()
    if (saved && saved.onOk && !late) saved.onOk(saved.stage)
  })

  // Prevent context menu / save-image sheet on game surfaces
  document.addEventListener('contextmenu', ev => {
    if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return
    ev.preventDefault()
  })

  // Screen Wake Lock
  async function requestWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock || document.hidden) return
    try {
      if (!wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen')
        wakeLock.addEventListener('release', () => {
          wakeLock = null
        })
      }
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLock) {
      try { wakeLock.release() } catch {}
      wakeLock = null
    }
  }

  // HTTP helper (aborts after 5 s so one dead socket never stalls retries)
  function postJson(path, body) {
    return postJsonWithFetch(fetch, path, body, REQUEST_TIMEOUT_MS)
  }

  function handleCommandError(res, sentConnectionId) {
    const action = classifyConnectionError(res, sentConnectionId, state.connectionId)
    if (action === 'replaced') {
      enterTerminal('replaced')
      return true
    }
    if (action === 'closed') {
      enterTerminal('closed')
      return true
    }
    if (action === 'removed') {
      enterTerminal('removed')
      return true
    }
    if (action === 'reconnect') {
      handleStreamInterrupted()
      return true
    }
    return false
  }

  async function sendDo(payload) {
    const usedConnId = state.connectionId
    if (!usedConnId) return { ok: false, status: 409, data: { error: 'not-connected' } }
    const res = await postJson('/api/do', { connection: usedConnId, ...payload })
    const action = classifyConnectionError(res, usedConnId, state.connectionId)
    if (action === 'ignore') {
      // Stale response for an older connection ID: never show replaced, allow retryable callers to resend.
      if (res.status === 409 && (errorCode(res) === 'replaced' || errorCode(res) === 'not-connected')) {
        return { ok: false, status: 409, data: { error: 'not-connected' } }
      }
      return res
    }
    handleCommandError(res, usedConnId)
    return res
  }

  // Every picture is on the phone before a question needs it. What failed is asked for again with the next view.
  let artAsked = false
  async function keepArt() {
    if (artAsked) return
    artAsked = true
    try {
      const keys = await fetch('/art/list.json').then(res => res.json())
      for (const key of keys) {
        await new Promise((done, fail) => {
          const img = makeArtImg(key, '')
          img.onload = done
          img.onerror = fail
        })
      }
    } catch { artAsked = false }
  }

  // --- New games: their own panel inside this page (panel-host.js) ---
  // One tap at a time, and the same tap again when the answer got lost: the server counts it once.
  let lastAct = Promise.resolve()
  function sendAct(stage, action, fields) {
    const attempt = tries => sendDo({ type: 'act', stage, action, fields: fields || {} }).then(res => {
      const lost = res.status === 0 || res.status === 429 || res.status >= 500 || errorCode(res) === 'not-connected'
      if (lost && tries < ACT_TRIES) return new Promise(done => setTimeout(done, 500 * tries)).then(() => attempt(tries + 1))
      return res.ok ? { ok: true, reply: res.data && res.data.reply } : { ok: false, code: errorCode(res) || 'no-answer' }
    })
    lastAct = lastAct.then(() => attempt(1))
    return lastAct
  }

  // A thumb on its way to a live round (live/phone.js). Whatever the panel left on is off when it goes.
  const buzz = (ms = 15) => { if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(ms) }
  const input = root.HafaInput.createInput({
    now: nowMono,
    buzz,
    aim: () => (state.connectionId && state.view && state.view.panel && !state.terminal
      ? { connection: state.connectionId, round: state.view.stageNumber }
      : null),
    post: (body, more) => postJsonWithFetch(fetch, '/api/input', body, root.HafaInput.GIVE_UP_MS, more).then(res => {
      handleCommandError(res, body.connection)
      return res
    }),
  })
  function withoutHands(panel) {
    const own = Object.create(panel)
    own.unmount = () => {
      input.stop()
      panel.unmount.call(own)
    }
    return own
  }

  const pause = ms => new Promise(done => setTimeout(done, ms))
  let panelRefusals = 0 // In a row, with the file there.
  // Remembers over the reload that it was tried. False when it was already, or can't be remembered.
  function markReload(id, on) {
    try {
      const key = 'panel-reload-' + id
      const fresh = sessionStorage.getItem(key) === null
      if (on) sessionStorage.setItem(key, '1')
      else sessionStorage.removeItem(key)
      return fresh
    } catch { return false }
  }

  // Wi-Fi went while a panel loaded: wait until its file can be had, then load it again. Safari goes on
  // refusing a file that another one imports until the page is new, so then the page reloads once.
  async function panelAgain(id, wanted) {
    for (let tries = panelRefusals; wanted(); tries++) {
      await pause(reconnectDelay(tries))
      const there = await Promise.race([
        fetch('/games/' + id + '/phone.js').then(res => res.ok, () => false),
        pause(REQUEST_TIMEOUT_MS).then(() => false),
      ])
      if (there) break
    }
    if (!wanted() || ++panelRefusals < 2) return
    if (markReload(id, true)) location.reload()
  }

  const panels = new Map()
  function loadPanel(id) {
    if (!SAFE_KEY_RE.test(id)) return Promise.reject(new Error('bad game id'))
    if (!panels.has(id)) {
      const css = document.createElement('link')
      css.rel = 'stylesheet'
      css.href = '/games/' + id + '/phone.css'
      const styled = new Promise((done, fail) => {
        css.onload = done
        css.onerror = () => fail(new Error('phone.css did not load'))
      })
      document.head.appendChild(css)
      const ready = Promise.all([import('/games/' + id + '/phone.js'), styled]).then(([file]) => {
        if (!file.default) throw new Error('phone.js has no default export')
        panelRefusals = 0
        markReload(id, false)
        return withoutHands(file.default)
      })
      ready.catch(() => {
        panels.delete(id)
        css.remove()
      })
      panels.set(id, ready)
    }
    return panels.get(id)
  }

  function makePanelCtx(id, getView) {
    return {
      // act('vote') when the button is made, and what it returns when it's pressed: send({ entry: 1 }).
      // The stage number is taken now, so a late press can't land on the next question.
      act(action) {
        const stage = getView().stageNumber
        return fields => sendAct(stage, action, fields)
      },
      // Resolves to true for yes. A box still open when the stage changes closes as no.
      ask: (question, yes = 'Yes', more = '') =>
        new Promise(done => openConfirm(question, more, yes, () => done(true), () => done(false))),
      // art('dog') is a shared picture, art('boat.svg') one of the game's own.
      art(key, alt = '') {
        const img = makeArtImg(key, alt)
        if (/^[a-z0-9-]+(\/[a-z0-9-]+)?\.svg$/.test(key)) img.src = '/games/' + id + '/' + key
        return img
      },
      el,
      name: player => player.name || avatarLabel(player.avatar),
      buzz,
      input,
      // Someone who asked their phone for less movement. Leave out shakes, flashes and flying things.
      get reducedMotion() { return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) },
      get little() { return Boolean(state.view && state.view.little) },
    }
  }

  const panelHost = root.HafaPanels.createPanelHost({
    load: loadPanel,
    again: panelAgain,
    makeCtx: makePanelCtx,
    problem() {
      const card = el('section', 'center-card')
      card.appendChild(el('h1', 'screen-title', 'This game had a problem'))
      card.appendChild(el('p', 'screen-copy', 'The others can keep playing.'))
      const again = el('button', 'btn btn-primary', 'Try again')
      again.type = 'button'
      again.addEventListener('click', () => location.reload())
      card.appendChild(again)
      return card
    },
  })

  // Drawing batcher wired to /api/do
  const batcher = createDrawBatcher({
    nowFn: nowMono,
    onSendBatch: batch => {
      const stage = state.view && state.view.stageNumber
      return sendDo({ type: 'draw-batch', stage, seq: batch.seq, ops: batch.ops })
    },
    onSendClear: () => {
      const stage = state.view && state.view.stageNumber
      return sendDo({ type: 'draw-clear', stage })
    },
    onPageFull: msg => {
      state.pageFullMessage = msg || MESSAGES.pageFull
      updateDrawerNotice()
    },
    onCleared: () => {
      state.pageFullMessage = null
      state.localStrokeCount = 0
      clearLocalCanvas()
      updateDrawerNotice()
    },
  })

  function drawLocalSegment(colorIndex, fromPt, toPt) {
    if (!activeCanvas || !activeCanvasCtx) return
    const color = DRAW_COLORS[colorIndex] || DRAW_COLORS[0]
    const scale = activeCanvas.width / CANVAS_UNITS
    const lw = LINE_WIDTH_UNITS * scale
    activeCanvasCtx.strokeStyle = color
    activeCanvasCtx.fillStyle = color
    activeCanvasCtx.lineWidth = lw
    activeCanvasCtx.lineCap = 'round'
    activeCanvasCtx.lineJoin = 'round'
    if (!fromPt) {
      activeCanvasCtx.beginPath()
      activeCanvasCtx.arc(toPt[0] * scale, toPt[1] * scale, lw / 2, 0, Math.PI * 2)
      activeCanvasCtx.fill()
      return
    }
    activeCanvasCtx.beginPath()
    activeCanvasCtx.moveTo(fromPt[0] * scale, fromPt[1] * scale)
    activeCanvasCtx.lineTo(toPt[0] * scale, toPt[1] * scale)
    activeCanvasCtx.stroke()
  }

  function clearLocalCanvas() {
    if (!activeCanvas || !activeCanvasCtx) return
    activeCanvasCtx.fillStyle = '#FFFFFF'
    activeCanvasCtx.fillRect(0, 0, activeCanvas.width, activeCanvas.height)
  }

  function startDrawLoop() {
    if (drawFlushTimer) return
    drawFlushTimer = setInterval(() => {
      batcher.flush()
    }, BATCH_INTERVAL_MS)
  }

  function stopDrawLoop() {
    if (drawFlushTimer) {
      clearInterval(drawFlushTimer)
      drawFlushTimer = null
    }
  }

  function updateDrawerNotice() {
    const noticeEl = document.getElementById('drawer-notice')
    if (!noticeEl) return
    const view = state.view
    const canvas = view && view.canvas
    let msg = ''
    if (state.pageFullMessage || (canvas && canvas.full)) {
      msg = (canvas && canvas.message) || state.pageFullMessage || MESSAGES.pageFull
    } else if (state.localStrokeCount === 0 && canvas && canvas.pointCount > 0) {
      msg = MESSAGES.stillOnTv
    }
    noticeEl.textContent = msg
    noticeEl.hidden = !msg
  }

  // Timer bar animation
  function setTimerSync(timeLeftMs, durationMs) {
    if (typeof timeLeftMs === 'number' && typeof durationMs === 'number' && durationMs > 0) {
      timerSync = { timeLeftMs: Math.max(0, timeLeftMs), durationMs, syncedAt: nowMono() }
    } else {
      timerSync = null
    }
    paintTimerFrame()
    ensureRaf()
  }

  function paintTimerFrame() {
    if (!timerSync) return
    const elapsed = Math.max(0, nowMono() - timerSync.syncedAt)
    const left = Math.max(0, timerSync.timeLeftMs - elapsed)
    const ratio = Math.max(0, Math.min(1, left / timerSync.durationMs))
    if (activeTimerFill) {
      activeTimerFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')'
      activeTimerFill.className = ratio <= 0.2 ? 'timer-fill is-low' : 'timer-fill'
    }
    if (activeCountdownEl) {
      const secs = Math.max(1, Math.ceil(left / 1000))
      const txt = String(secs)
      if (activeCountdownEl.textContent !== txt) activeCountdownEl.textContent = txt
    }
  }

  function ensureRaf() {
    if (rafId !== null || !timerSync || typeof requestAnimationFrame !== 'function') return
    rafId = requestAnimationFrame(function step() {
      rafId = null
      if (!timerSync) return
      paintTimerFrame()
      if (nowMono() - timerSync.syncedAt < timerSync.timeLeftMs + 250) {
        rafId = requestAnimationFrame(step)
      }
    })
  }

  // --- Stream, heartbeat & reconnect ---
  function setReconnecting(on) {
    state.reconnecting = on
    reconnectBar.hidden = !on
  }

  function stopHereTimer() {
    if (hereTimer) {
      clearInterval(hereTimer)
      hereTimer = null
    }
  }

  function startHereTimer() {
    stopHereTimer()
    hereTimer = setInterval(() => {
      const usedConnId = state.connectionId
      if (document.hidden || !usedConnId || state.terminal) return
      postJson('/api/here', { connection: usedConnId }).then(res => handleCommandError(res, usedConnId))
    }, HERE_INTERVAL_MS)
  }

  function closeStream() {
    state.connectionId = null
    if (silenceTimer) {
      clearTimeout(silenceTimer)
      silenceTimer = null
    }
    if (stream) {
      try { stream.close() } catch {}
      stream = null
    }
    stopHereTimer()
  }

  function stopReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function enterTerminal(kind) {
    closeConfirm()
    state.terminal = kind
    state.connectionId = null
    setReconnecting(false)
    stopReconnectTimer()
    closeStream()
    stopDrawLoop()
    releaseWakeLock()
    render()
  }

  function resetSilenceWatchdog() {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = setTimeout(() => {
      silenceTimer = null
      handleStreamInterrupted()
    }, SILENCE_TIMEOUT_MS)
  }

  async function handleStreamInterrupted() {
    if (state.terminal) return
    closeStream()
    setReconnecting(true)

    // Probe session so closed, removed, or seat-gone stops reconnecting immediately.
    const probe = await postJson('/api/session', {})
    if (probe.ok && probe.data) {
      if (probe.data.open === false || probe.data.status === 'closed') {
        enterTerminal('closed')
        return
      }
      if (probe.data.status === 'removed') {
        enterTerminal('removed')
        return
      }
      if (probe.data.status === 'unjoined') {
        state.view = probe.data
        state.connectionId = null
        setReconnecting(false)
        stopReconnectTimer()
        if (probe.data.full) {
          state.terminal = 'full'
        } else {
          state.roomInfo = null
        }
        render()
        return
      }
    }

    if (document.hidden || state.terminal) return
    scheduleReconnect()
  }

  function scheduleReconnect() {
    if (reconnectTimer || state.terminal || document.hidden) return
    const wait = reconnectDelay(reconnectAttempt)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (document.hidden || state.terminal) return
      openStream()
    }, wait)
  }

  function openStream() {
    if (typeof EventSource === 'undefined' || state.terminal) return
    closeStream()
    stopReconnectTimer()
    resetSilenceWatchdog()

    const es = new EventSource('/api/stream')
    stream = es

    function heard() {
      reconnectAttempt = 0
      setReconnecting(false)
      resetSilenceWatchdog()
    }

    es.addEventListener('connection', ev => {
      if (stream !== es) return
      heard()
      const connId = parseConnectionEvent(ev.data)
      if (connId) {
        state.connectionId = connId
        startHereTimer()
        requestWakeLock()
        postJson('/api/here', { connection: connId }).then(res => handleCommandError(res, connId))
        // Immediately resend any waiting drawing batch on the new connection with the same seq.
        batcher.flush()
      }
    })

    es.addEventListener('state', ev => {
      if (stream !== es) return
      heard()
      try {
        const nextView = JSON.parse(ev.data)
        applyView(nextView)
      } catch {}
    })

    es.addEventListener('beat', () => {
      if (stream !== es) return
      heard()
    })

    es.addEventListener('replaced', () => {
      if (stream !== es) return
      enterTerminal('replaced')
    })

    es.onerror = () => {
      if (stream !== es) return
      handleStreamInterrupted()
    }
  }

  function applyView(nextView) {
    if (confirmState && shouldCloseConfirmForStage(confirmState.stage, nextView)) {
      closeConfirm()
    }
    state.view = nextView
    if (!nextView) return render()
    if (nextView.open === false || nextView.status === 'closed') {
      enterTerminal('closed')
      return
    }
    if (nextView.status === 'removed') {
      enterTerminal('removed')
      return
    }
    if (nextView.status === 'unjoined') {
      closeStream()
      if (nextView.full) state.terminal = 'full'
      render()
      return
    }

    state.terminal = null
    if (nextView.status === 'playing' && nextView.game === 'draw' && nextView.role === 'drawer' &&
        (nextView.stage === 'draw-watch' || nextView.stage === 'draw-guess')) {
      const turnKey = String(nextView.turnNumber || 1) + ':' + String((nextView.prompt && nextView.prompt.key) || '')
      if (state.drawTurnKey !== turnKey) {
        state.drawTurnKey = turnKey
        state.localStrokeCount = 0
        state.pageFullMessage = null
        batcher.resetTurn((nextView.canvas && nextView.canvas.expectedSeq) || 1)
      }
      if (nextView.canvas) batcher.syncCanvasStatus(nextView.canvas)
      startDrawLoop()
    } else {
      stopDrawLoop()
      if (nextView.status !== 'playing' || nextView.game !== 'draw') {
        state.drawTurnKey = null
        state.localStrokeCount = 0
        state.pageFullMessage = null
      }
    }

    keepArt()
    // The chosen game's files are ready before it starts.
    const chosen = nextView.setup && nextView.setup.game
    if (nextView.status !== 'playing' && chosen && !OLDER_GAMES.includes(chosen)) loadPanel(chosen).catch(() => {})

    render()
    input.refresh()
  }

  // --- Session & Join flows ---
  async function checkRoom(codeInput) {
    const code = normalizeCodeInput(codeInput)
    state.code = code
    if (code.length !== 4) {
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    if (!state.sessionEstablished) {
      const sess = await postJson('/api/session', {})
      if (!sess.ok || !sess.data) {
        state.banner = { text: 'Could not reach the TV. Try again.', isError: true }
        render()
        return
      }
      state.sessionEstablished = true
      const sData = sess.data
      if (sData.open === false || sData.status === 'closed') {
        if (state.fromClosed) {
          state.roomInfo = null
          state.banner = { text: 'The next game is starting. Check the TV and try again.', isError: false }
          render()
          return
        }
        enterTerminal('closed')
        return
      }
      if (sData.status === 'removed') {
        enterTerminal('removed')
        return
      }
      if (sData.status === 'unjoined' && sData.full) {
        state.terminal = 'full'
        render()
        return
      }
      if (sData.status !== 'unjoined') {
        applyView(sData)
        openStream()
        return
      }
    }
    const res = await postJson('/api/room', { code })
    if (res.status === 401) {
      state.sessionEstablished = false
    }
    if (res.ok && res.data) {
      state.banner = null
      state.fromClosed = false
      state.roomInfo = res.data
      if (res.data.full) {
        state.terminal = 'full'
      }
      render()
      return
    }
    const err = errorCode(res)
    if (res.status === 410 || err === 'room-closed') {
      if (state.fromClosed) {
        state.roomInfo = null
        state.banner = { text: 'The next game is starting. Check the TV and try again.', isError: false }
        render()
        return
      }
      enterTerminal('closed')
      return
    }
    if (res.status === 429 || err === 'slow-down') {
      state.banner = { text: MESSAGES.rateLimited, isError: true }
      render()
      return
    }
    if (res.status === 404 || err === 'wrong-code') {
      state.roomInfo = null
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    state.banner = { text: 'Could not reach the TV. Try again.', isError: true }
    render()
  }

  async function joinWithAvatar(avatar) {
    if (state.joining) return
    state.joining = true
    state.banner = null
    const res = await postJson('/api/join', { code: state.code, avatar })
    state.joining = false
    if (res.ok && res.data) {
      state.roomInfo = null
      state.banner = null
      state.terminal = null
      state.fromClosed = false
      openStream()
      return
    }
    const err = errorCode(res)
    if (res.status === 429 || err === 'slow-down') {
      state.banner = { text: MESSAGES.rateLimited, isError: true }
      render()
      return
    }
    if (res.status === 409 && err === 'avatar-taken') {
      state.banner = { text: MESSAGES.avatarTaken, isError: false }
      if (state.roomInfo && res.data && Array.isArray(res.data.takenAvatars)) {
        state.roomInfo = { ...state.roomInfo, takenAvatars: res.data.takenAvatars }
      }
      render()
      return
    }
    if (res.status === 409 && err === 'room-full') {
      state.terminal = 'full'
      render()
      return
    }
    if (res.status === 404 && err === 'wrong-code') {
      state.roomInfo = null
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    if (res.status === 403 && err === 'player-removed') {
      enterTerminal('removed')
      return
    }
    if (res.status === 410 || err === 'room-closed') {
      enterTerminal('closed')
      return
    }
    state.banner = { text: 'Could not join right now. Try again.', isError: true }
    render()
  }

  async function bootstrap() {
    state.terminal = null
    state.banner = null
    const res = await postJson('/api/session', {})
    state.checkedSession = true
    if (!res.ok || !res.data) {
      state.banner = { text: 'Could not connect to the TV.', isError: true }
      render()
      return
    }
    state.sessionEstablished = true
    const data = res.data
    if (data.open === false || data.status === 'closed') {
      enterTerminal('closed')
      return
    }
    if (data.status === 'removed') {
      enterTerminal('removed')
      return
    }
    if (data.status === 'unjoined') {
      state.view = data
      if (data.full) {
        state.terminal = 'full'
        render()
        return
      }
      if (state.code && state.code.length === 4) {
        await checkRoom(state.code)
      } else {
        render()
      }
      return
    }
    // Already joined in this room!
    applyView(data)
    openStream()
  }

  // --- Shared UI fragments ---
  function buildPlayerBar(view, allowLeave) {
    const bar = el('header', 'player-bar')
    const me = el('div', 'player-bar-me')
    const you = view.you || {}
    const img = makeArtImg(you.avatar, avatarLabel(you.avatar))
    img.className = 'player-bar-avatar'
    me.appendChild(img)

    const txt = el('div', 'player-bar-text')
    const nameRow = el('div', 'player-bar-name')
    if (you.isHost) nameRow.appendChild(makeCrownSvg())
    nameRow.appendChild(el('span', '', you.name || avatarLabel(you.avatar)))
    txt.appendChild(nameRow)
    if (you.score > 0 || (view.status === 'results' && you.score !== null)) {
      txt.appendChild(el('div', 'player-bar-sub', String(you.score || 0) + ' pts'))
    }
    me.appendChild(txt)
    bar.appendChild(me)

    if (allowLeave) {
      const actions = el('div', 'player-bar-actions')
      const leaveBtn = el('button', 'chip-btn', 'Leave')
      leaveBtn.type = 'button'
      leaveBtn.setAttribute('aria-label', 'Leave game')
      leaveBtn.addEventListener('click', () => {
        openConfirm('Leave game?', 'You can join again with the TV code.', 'Leave', async () => {
          await sendDo({ type: 'leave' })
          closeStream()
          state.view = null
          state.roomInfo = null
          state.code = ''
          state.connectionId = null
          state.terminal = null
          render()
          bootstrap()
        })
      })
      actions.appendChild(leaveBtn)
      bar.appendChild(actions)
    }
    return bar
  }

  function buildTimerBar() {
    const track = el('div', 'timer-track')
    track.setAttribute('aria-hidden', 'true')
    const fill = el('div', 'timer-fill')
    track.appendChild(fill)
    activeTimerFill = fill
    return track
  }

  function ensureNameEditor() {
    if (mountedNameEditor) return mountedNameEditor
    const wrap = el('div', '')
    const toggle = el('button', 'disclosure-btn')
    toggle.type = 'button'
    const toggleLabel = el('span', '', 'Add a name')
    const toggleIcon = el('span', '', '+')
    toggle.appendChild(toggleLabel)
    toggle.appendChild(toggleIcon)

    const panel = el('div', 'disclosure-panel')
    panel.hidden = true
    const form = el('form', 'name-form')
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'name-input'
    input.maxLength = 12
    input.placeholder = 'Optional (up to 12)'
    input.setAttribute('aria-label', 'Your name')
    input.addEventListener('input', () => {
      state.nameDraft = input.value
    })
    const saveBtn = el('button', 'btn btn-secondary', 'Save')
    saveBtn.type = 'submit'
    form.appendChild(input)
    form.appendChild(saveBtn)
    panel.appendChild(form)

    const errorEl = el('div', 'alert-pill is-error', '')
    errorEl.hidden = true
    panel.appendChild(errorEl)

    toggle.addEventListener('click', () => {
      state.nameOpen = !state.nameOpen
      state.nameError = null
      if (state.nameOpen) {
        const currentName = (state.view && state.view.you && state.view.you.name) || ''
        state.nameDraft = currentName
        input.value = currentName
      }
      syncNameEditor(state.view)
      if (state.nameOpen) input.focus()
    })

    form.addEventListener('submit', async ev => {
      ev.preventDefault()
      state.nameError = null
      const val = input.value.trim()
      const res = await sendDo({ type: 'set-name', name: val === '' ? '' : val })
      if (res && res.ok) {
        state.nameOpen = false
        state.nameDraft = null
        syncNameEditor(state.view)
      } else if (res && (res.status === 429 || errorCode(res) === 'slow-down')) {
        state.nameError = MESSAGES.rateLimited
        syncNameEditor(state.view)
      } else if (res && res.status === 400) {
        state.nameError = 'Use up to 12 letters or numbers.'
        syncNameEditor(state.view)
      }
    })

    wrap.appendChild(toggle)
    wrap.appendChild(panel)
    mountedNameEditor = { wrap, toggle, toggleLabel, toggleIcon, panel, input, errorEl }
    return mountedNameEditor
  }

  function syncNameEditor(view) {
    const ed = ensureNameEditor()
    const hasName = Boolean(view && view.you && view.you.name)
    ed.toggle.setAttribute('aria-expanded', state.nameOpen ? 'true' : 'false')
    ed.toggleLabel.textContent = hasName ? 'Name: ' + view.you.name : 'Add a name'
    ed.toggleIcon.textContent = state.nameOpen ? '−' : '+'
    ed.panel.hidden = !state.nameOpen
    if (!state.nameOpen) {
      ed.input.value = (view && view.you && view.you.name) || ''
    }
    ed.errorEl.textContent = state.nameError || ''
    ed.errorEl.hidden = !state.nameError
    return ed.wrap
  }

  function ensurePersistentShell(screenName) {
    if (mountedShell && mountedShell.screen === screenName && rootEl.contains(mountedShell.dynamicSlot)) {
      return mountedShell
    }
    clearNode(rootEl)
    const dynamicSlot = el('div', 'screen-dynamic')
    const nameSlot = el('div', 'secondary-stack name-editor-slot')
    rootEl.appendChild(dynamicSlot)
    rootEl.appendChild(nameSlot)
    mountedShell = { screen: screenName, dynamicSlot, nameSlot }
    return mountedShell
  }

  function whyNot(game) {
    if (game.why === 'photos') return 'Needs family photos'
    if (game.why === 'words') return 'Needs words'
    return game.why === 'players' ? 'Needs ' + game.min + ' players' : 'Tap to play'
  }

  function buildHostMoreGames(view) {
    const wrap = el('div', '')
    const toggle = el('button', 'disclosure-btn')
    toggle.type = 'button'
    toggle.setAttribute('aria-expanded', state.moreOpen ? 'true' : 'false')
    toggle.appendChild(el('span', '', 'More games'))
    toggle.appendChild(el('span', '', state.moreOpen ? '−' : '+'))
    toggle.addEventListener('click', () => {
      state.moreOpen = !state.moreOpen
      render()
    })
    wrap.appendChild(toggle)

    if (!state.moreOpen) return wrap

    const panel = el('div', 'disclosure-panel')
    const packs = view.packs || []
    const kidsPack = packs.find(p => p.kind === 'kids') || packs[0]

    panel.appendChild(el('p', 'section-label', 'Draw and Guess'))
    for (const pack of packs) {
      const btn = el('button', 'game-option-btn')
      btn.type = 'button'
      btn.disabled = !view.canStartDraw
      const left = el('span', '')
      left.appendChild(el('span', 'game-option-title', 'Draw and Guess · ' + pack.title))
      left.appendChild(el('span', 'game-option-sub', view.canStartDraw ? 'Everyone takes a turn drawing' : 'Needs 2 players'))
      btn.appendChild(left)
      btn.appendChild(el('span', '', '▶'))
      btn.addEventListener('click', () => {
        sendDo({ type: 'start-game', game: 'draw', packId: pack.id, stage: view.stageNumber })
      })
      panel.appendChild(btn)
    }

    const otherPacks = packs.filter(p => !kidsPack || p.id !== kidsPack.id)
    if (otherPacks.length > 0) {
      panel.appendChild(el('p', 'section-label', 'Picture Match-Up'))
      for (const pack of otherPacks) {
        const btn = el('button', 'game-option-btn')
        btn.type = 'button'
        btn.disabled = !view.canStartMatch
        const left = el('span', '')
        left.appendChild(el('span', 'game-option-title', 'Match-Up · ' + pack.title))
        left.appendChild(el('span', 'game-option-sub', '8 questions'))
        btn.appendChild(left)
        btn.appendChild(el('span', '', '▶'))
        btn.addEventListener('click', () => {
          sendDo({ type: 'start-game', game: 'match', packId: pack.id, stage: view.stageNumber })
        })
        panel.appendChild(btn)
      }
    }

    const newGames = ((view.setup && view.setup.games) || []).filter(game => !OLDER_GAMES.includes(game.id))
    if (newGames.length > 0) panel.appendChild(el('p', 'section-label', 'New games'))
    for (const game of newGames) {
      const btn = el('button', 'game-option-btn')
      btn.type = 'button'
      btn.disabled = !game.ok
      const left = el('span', '')
      left.appendChild(el('span', 'game-option-title', game.title))
      left.appendChild(el('span', 'game-option-sub', whyNot(game)))
      btn.appendChild(left)
      btn.appendChild(el('span', '', '▶'))
      btn.addEventListener('click', () => sendDo({ type: 'start-game', game: game.id, stage: view.stageNumber }))
      panel.appendChild(btn)
    }

    const others = (view.players || []).filter(p => !view.you || p.id !== view.you.id)
    if (others.length > 0) {
      panel.appendChild(el('p', 'section-label', 'Players'))
      for (const p of others) {
        const row = el('div', 'manage-row')
        const left = el('div', 'manage-row-left')
        left.appendChild(makeArtImg(p.avatar, avatarLabel(p.avatar)))
        const label = p.name || avatarLabel(p.avatar)
        left.appendChild(el('span', 'manage-row-name', p.away ? label + ' (Away)' : label))
        row.appendChild(left)

        const rmBtn = el('button', 'chip-btn', 'Remove')
        rmBtn.type = 'button'
        rmBtn.setAttribute('aria-label', 'Remove ' + label)
        rmBtn.addEventListener('click', () => {
          openConfirm('Remove ' + label + '?', 'They will be removed from this game.', 'Remove', stage => {
            const payload = { type: 'remove-player', targetPlayerId: p.id }
            if (typeof stage === 'number') payload.stage = stage
            sendDo(payload)
          })
        })
        row.appendChild(rmBtn)
        panel.appendChild(row)
      }
    }

    wrap.appendChild(panel)
    return wrap
  }

  // --- Screen renderers ---
  function renderLoading() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', 'Connecting…'))
    card.appendChild(el('p', 'screen-copy', 'Finding the game on the TV'))
    rootEl.appendChild(card)
  }

  function renderCodeEntry() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', 'Enter the 4 letters'))
    card.appendChild(el('p', 'screen-copy', 'Check the TV screen for the room code.'))
    if (state.banner) {
      card.appendChild(el('div', state.banner.isError ? 'alert-pill is-error' : 'alert-pill', state.banner.text))
    }
    const form = el('form', 'code-form')
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'code-input'
    input.maxLength = 4
    input.autocomplete = 'off'
    input.autocapitalize = 'characters'
    input.spellcheck = false
    input.placeholder = 'ABCD'
    input.value = state.code
    input.setAttribute('aria-label', '4-letter room code')
    input.addEventListener('input', () => {
      input.value = normalizeCodeInput(input.value)
      state.code = input.value
    })
    const submit = el('button', 'btn btn-primary', 'Join')
    submit.type = 'submit'
    form.appendChild(input)
    form.appendChild(submit)
    form.addEventListener('submit', ev => {
      ev.preventDefault()
      checkRoom(input.value)
    })
    card.appendChild(form)
    rootEl.appendChild(card)
  }

  function renderAvatarPick() {
    clearNode(rootEl)
    rootEl.appendChild(makeBrandMark())
    const head = el('div', 'avatar-header')
    head.appendChild(el('h1', 'screen-title', 'Pick your animal'))
    rootEl.appendChild(head)

    if (state.banner) {
      const alert = el('div', state.banner.isError ? 'alert-pill is-error' : 'alert-pill', state.banner.text)
      alert.setAttribute('role', 'alert')
      rootEl.appendChild(alert)
    }

    const avatars = (state.roomInfo && state.roomInfo.avatars) || Object.keys(AVATAR_NAMES)
    const taken = new Set((state.roomInfo && state.roomInfo.takenAvatars) || [])
    const grid = el('div', 'avatar-grid')
    grid.setAttribute('role', 'group')
    grid.setAttribute('aria-label', 'Choose your animal')

    for (const key of avatars) {
      const isTaken = taken.has(key)
      const btn = el('button', isTaken ? 'avatar-tile is-taken' : 'avatar-tile')
      btn.type = 'button'
      btn.disabled = isTaken
      const name = avatarLabel(key)
      btn.setAttribute('aria-label', isTaken ? name + ', already taken' : 'Join as ' + name)
      btn.appendChild(makeArtImg(key, ''))
      if (isTaken) {
        btn.appendChild(el('span', 'avatar-taken-badge', '✓'))
      } else {
        btn.addEventListener('click', () => joinWithAvatar(key))
      }
      grid.appendChild(btn)
    }
    rootEl.appendChild(grid)
  }

  function renderLobby(view) {
    const shell = ensurePersistentShell('lobby')
    clearNode(shell.dynamicSlot)
    shell.dynamicSlot.appendChild(buildPlayerBar(view, true))

    const you = view.you || {}
    if (you.isHost) {
      // Always the pictures, whatever Picture Match-Up is set to: this button is for small children.
      const packs = view.packs || []
      const kidsPack = packs.find(p => p.kind === 'kids') || packs[0]

      const heroBtn = el('button', 'kids-hero-btn')
      heroBtn.type = 'button'
      heroBtn.disabled = !view.canStartMatch || !kidsPack
      heroBtn.setAttribute('aria-label', 'Play Picture Match-Up')

      const artWrap = el('span', 'kids-hero-art')
      artWrap.appendChild(makeArtImg('dog', ''))
      heroBtn.appendChild(artWrap)

      heroBtn.appendChild(el('span', 'kids-hero-label', 'Play Picture Match-Up'))

      const playIcon = el('span', 'kids-hero-play')
      playIcon.appendChild(makePlayTriangleSvg())
      heroBtn.appendChild(playIcon)

      heroBtn.addEventListener('click', () => {
        const stage = state.view ? state.view.stageNumber : view.stageNumber
        if (!kidsPack) return
        sendDo({ type: 'start-game', game: 'match', packId: kidsPack.id, stage })
      })
      shell.dynamicSlot.appendChild(heroBtn)

      const sec = el('div', 'secondary-stack')
      sec.appendChild(buildHostMoreGames(view))
      shell.dynamicSlot.appendChild(sec)
    } else {
      const card = el('section', 'center-card')
      const wrap = el('div', 'hero-animal-wrap')
      wrap.appendChild(makeArtImg(you.avatar, avatarLabel(you.avatar)))
      card.appendChild(wrap)
      card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.waitingForHost))
      card.appendChild(el('p', 'screen-copy', 'Watch the TV when the game starts.'))
      shell.dynamicSlot.appendChild(card)
    }

    const nameEditor = syncNameEditor(view)
    if (nameEditor.parentNode !== shell.nameSlot) {
      clearNode(shell.nameSlot)
      shell.nameSlot.appendChild(nameEditor)
    }
  }

  function renderLateJoiner(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    const wrap = el('div', 'hero-animal-wrap')
    wrap.appendChild(makeArtImg(view.you && view.you.avatar, avatarLabel(view.you && view.you.avatar)))
    card.appendChild(wrap)
    card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.lateJoiner))
    card.appendChild(el('p', 'screen-copy', 'Watch the TV until the next round starts.'))
    if (view.word) {
      card.appendChild(el('div', 'points-pill', view.word))
    }
    if (view.canSkipDrawing) {
      const skipBtn = el('button', 'btn btn-danger', 'Skip this drawing')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
          sendDo({ type: 'skip-drawing', stage })
        })
      })
      card.appendChild(skipBtn)
    }
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  function renderMatchGetReady(view) {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(el('p', 'play-round-tag', 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions))
    const secs = Math.max(1, Math.ceil((view.timeLeftMs || 3000) / 1000))
    const big = el('div', 'countdown-big', String(secs))
    activeCountdownEl = big
    card.appendChild(big)
    card.appendChild(el('p', 'screen-copy', 'Look at the TV!'))
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 3000)
  }

  function renderChoicesPlay(view, isReveal) {
    const qKey = choicesQuestionKey(view)
    const choices = view.choices || []
    const tagText = view.game === 'draw'
      ? 'Turn ' + view.turnNumber + ' of ' + view.totalTurns
      : 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions

    if (!mountedChoices || mountedChoices.key !== qKey || !rootEl.contains(mountedChoices.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell')

      const head = el('div', 'play-head')
      const me = el('div', 'play-me')
      me.appendChild(makeArtImg(view.you && view.you.avatar, avatarLabel(view.you && view.you.avatar)))
      const scoreEl = el('span', 'play-me-score', '')
      me.appendChild(scoreEl)
      head.appendChild(me)
      const tagEl = el('span', 'play-round-tag', tagText)
      head.appendChild(tagEl)
      shell.appendChild(head)

      const track = buildTimerBar()
      const timerFill = activeTimerFill
      shell.appendChild(track)

      const grid = el('div', 'choice-grid')
      grid.setAttribute('role', 'group')
      grid.setAttribute('aria-label', 'Answer choices')

      const buttons = []
      for (const choice of choices) {
        const idx = choice.index
        const choiceLabel = choice.word || artLabel(choice.key)
        const btn = el('button', 'choice-card')
        btn.type = 'button'
        const item = { btn, idx, choiceLabel, badge: null, blank: Boolean(choice.key) }
        if (choice.key) {
          // Nobody answers with a picture they can't see. One that failed is asked for again.
          const img = makeArtImg(choice.key, '')
          img.addEventListener('load', () => {
            item.blank = false
            btn.removeAttribute('aria-disabled')
          })
          img.addEventListener('error', () => setTimeout(() => {
            if (btn.isConnected) img.src = safeArtSrc(choice.key)
          }, 1000))
          btn.setAttribute('aria-disabled', 'true')
          btn.appendChild(img)
        } else if (choice.word) {
          btn.appendChild(el('span', 'choice-word', choice.word))
        }
        const badge = el('span', 'choice-badge', '✓')
        badge.setAttribute('aria-hidden', 'true')
        badge.hidden = true
        btn.appendChild(badge)

        btn.addEventListener('click', () => {
          if (btn.disabled || item.blank || !state.view) return
          sendDo({ type: 'answer', stage: state.view.stageNumber, choice: idx })
        })
        grid.appendChild(btn)
        item.badge = badge
        buttons.push(item)
      }
      shell.appendChild(grid)

      const footer = el('div', 'play-footer')
      shell.appendChild(footer)
      rootEl.appendChild(shell)
      mountedChoices = { key: qKey, shell, scoreEl, tagEl, timerFill, buttons, footer, footerKey: null }
    }

    // Update buttons, score, timer, and footer in place so taps in flight never drop.
    activeTimerFill = mountedChoices.timerFill
    mountedChoices.scoreEl.textContent = String((view.you && view.you.score) || 0) + ' pts'
    mountedChoices.tagEl.textContent = tagText

    const faded = new Set(view.fadedChoices || [])
    for (const item of mountedChoices.buttons) {
      const idx = item.idx
      const isFaded = !isReveal && faded.has(idx)
      const isSelected = view.selectedChoice === idx
      const isRight = isReveal && view.answerIndex === idx
      const isOtherOnReveal = isReveal && view.answerIndex !== idx

      let cls = 'choice-card'
      if (isRight) cls += ' is-correct'
      else if (isFaded || isOtherOnReveal) cls += ' is-faded'
      else if (isSelected) cls += ' is-selected'

      item.btn.className = cls
      item.btn.disabled = isReveal || Boolean(view.finished) || isFaded
      item.btn.setAttribute('aria-label', isRight ? item.choiceLabel + ', right answer' : item.choiceLabel)

      if (isRight) {
        item.badge.className = 'choice-badge'
        item.badge.hidden = false
      } else if (!isReveal && isSelected && view.finished) {
        item.badge.className = 'choice-badge is-locked'
        item.badge.hidden = false
      } else {
        item.badge.hidden = true
      }
    }

    const footerKey = isReveal
      ? (view.skipped ? 'skip:' + (view.message || 'Skipped') : (view.ownPoints > 0 ? 'pts:' + view.ownPoints : 'none'))
      : (view.canSkipDrawing ? 'can-skip' : 'none')

    if (mountedChoices.footerKey !== footerKey) {
      mountedChoices.footerKey = footerKey
      clearNode(mountedChoices.footer)
      if (isReveal) {
        if (view.skipped) {
          mountedChoices.footer.appendChild(el('span', 'alert-pill', view.message || 'Skipped'))
        } else if (view.ownPoints > 0) {
          mountedChoices.footer.appendChild(el('span', 'points-pill', '+' + view.ownPoints))
        }
      } else if (view.canSkipDrawing) {
        const skipBtn = el('button', 'chip-btn', 'Skip drawing')
        skipBtn.type = 'button'
        skipBtn.addEventListener('click', () => {
          openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
            sendDo({ type: 'skip-drawing', stage })
          })
        })
        mountedChoices.footer.appendChild(skipBtn)
      }
    }

    setTimerSync(view.timeLeftMs, view.durationMs || (isReveal ? 4000 : 30000))
  }

  function renderDrawDrawerReady(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    card.appendChild(el('p', 'play-round-tag', 'Your turn to draw!'))
    if (view.prompt && view.prompt.key) {
      const preview = el('div', 'prompt-preview')
      preview.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      card.appendChild(preview)
    }
    card.appendChild(el('h1', 'screen-title', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    const secs = Math.max(1, Math.ceil((view.timeLeftMs || 5000) / 1000))
    const countEl = el('p', 'screen-copy', 'Starting in ')
    const numSpan = el('strong', '', String(secs))
    activeCountdownEl = numSpan
    countEl.appendChild(numSpan)
    countEl.appendChild(document.createTextNode('…'))
    card.appendChild(countEl)
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  function bindCanvasDrawing(canvas) {
    let prevPt = null

    function toCanvasCoord(ev) {
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return [500, 500]
      const x = ((ev.clientX - rect.left) / rect.width) * CANVAS_UNITS
      const y = ((ev.clientY - rect.top) / rect.height) * CANVAS_UNITS
      return [x, y]
    }

    canvas.addEventListener('pointerdown', ev => {
      if (activePointerId !== null) return
      ev.preventDefault()
      activePointerId = ev.pointerId
      try { canvas.setPointerCapture(ev.pointerId) } catch {}
      const [x, y] = toCanvasCoord(ev)
      const pt = batcher.startStroke(state.selectedColor, x, y, nowMono())
      if (pt) {
        state.localStrokeCount += 1
        updateDrawerNotice()
        drawLocalSegment(state.selectedColor, null, pt)
        prevPt = pt
      }
    })

    canvas.addEventListener('pointermove', ev => {
      if (activePointerId !== ev.pointerId) return
      ev.preventDefault()
      const [x, y] = toCanvasCoord(ev)
      const pt = batcher.moveStroke(x, y, nowMono())
      if (pt) {
        drawLocalSegment(state.selectedColor, prevPt, pt)
        prevPt = pt
      }
    })

    function finishPointer(ev) {
      if (activePointerId !== ev.pointerId) return
      ev.preventDefault()
      activePointerId = null
      prevPt = null
      batcher.endStroke()
    }

    canvas.addEventListener('pointerup', finishPointer)
    canvas.addEventListener('pointercancel', finishPointer)
  }

  function renderDrawDrawerCanvas(view) {
    // Preserve live canvas DOM across draw-watch -> draw-guess state updates!
    if (lastRenderedScreen === 'draw-drawer-canvas' && activeCanvas && document.getElementById('drawer-shell')) {
      activeTimerFill = activeDrawerTimerFill
      updateDrawerNotice()
      setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
      return
    }

    clearNode(rootEl)
    const shell = el('div', 'drawer-shell')
    shell.id = 'drawer-shell'

    const top = el('div', 'drawer-top')
    const promptPill = el('div', 'drawer-prompt-pill')
    if (view.prompt && view.prompt.key) {
      const thumb = el('div', 'drawer-prompt-thumb')
      thumb.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      promptPill.appendChild(thumb)
    }
    promptPill.appendChild(el('span', 'drawer-prompt-label', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    top.appendChild(promptPill)
    top.appendChild(el('span', 'play-round-tag', 'Draw on TV'))
    shell.appendChild(top)

    shell.appendChild(buildTimerBar())
    activeDrawerTimerFill = activeTimerFill

    const notice = el('div', 'drawer-notice')
    notice.id = 'drawer-notice'
    notice.setAttribute('role', 'status')
    notice.hidden = true
    shell.appendChild(notice)

    const stage = el('div', 'drawer-stage')
    const wrap = el('div', 'canvas-wrap')
    const canvas = document.createElement('canvas')
    canvas.className = 'draw-canvas'
    canvas.width = 1000
    canvas.height = 1000
    canvas.setAttribute('aria-label', 'Drawing canvas')
    wrap.appendChild(canvas)
    stage.appendChild(wrap)

    activeCanvas = canvas
    activeCanvasCtx = canvas.getContext && canvas.getContext('2d')
    clearLocalCanvas()
    bindCanvasDrawing(canvas)

    const tools = el('div', 'drawer-tools')
    const colorRow = el('div', 'color-row')
    colorRow.setAttribute('role', 'group')
    colorRow.setAttribute('aria-label', 'Drawing colors')

    const swatchButtons = []
    for (let i = 0; i < DRAW_COLORS.length; i++) {
      const sw = el('button', 'color-swatch swatch-' + i)
      sw.type = 'button'
      sw.setAttribute('aria-label', DRAW_COLOR_NAMES[i])
      sw.setAttribute('aria-pressed', state.selectedColor === i ? 'true' : 'false')
      sw.appendChild(el('span', 'color-swatch-mark'))
      sw.addEventListener('click', () => {
        state.selectedColor = i
        for (let j = 0; j < swatchButtons.length; j++) {
          swatchButtons[j].setAttribute('aria-pressed', j === i ? 'true' : 'false')
        }
      })
      swatchButtons.push(sw)
      colorRow.appendChild(sw)
    }
    tools.appendChild(colorRow)

    const clearBtn = el('button', 'clear-btn', 'Clear')
    clearBtn.type = 'button'
    clearBtn.setAttribute('aria-label', 'Clear drawing')
    clearBtn.addEventListener('click', () => {
      batcher.requestClear()
    })
    tools.appendChild(clearBtn)
    stage.appendChild(tools)
    shell.appendChild(stage)

    rootEl.appendChild(shell)
    updateDrawerNotice()
    setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
  }

  function renderDrawDrawerReveal(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    if (view.skipped) {
      card.appendChild(el('div', 'alert-pill', view.message || 'Skipped'))
    }
    if (view.prompt && view.prompt.key) {
      const preview = el('div', 'prompt-preview')
      preview.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      card.appendChild(preview)
    }
    card.appendChild(el('h1', 'screen-title', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    if (view.ownPoints > 0) {
      card.appendChild(el('div', 'points-pill', '+' + view.ownPoints))
    }
    card.appendChild(el('p', 'hero-score', String(view.score || 0) + ' pts'))
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 6000)
  }

  function renderDrawGuesserWatch(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    if (view.drawer && view.drawer.avatar) {
      const wrap = el('div', 'hero-animal-wrap')
      wrap.appendChild(makeArtImg(view.drawer.avatar, avatarLabel(view.drawer.avatar)))
      card.appendChild(wrap)
    }
    card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.watchTv))
    const dName = view.drawer ? (view.drawer.name || avatarLabel(view.drawer.avatar)) : 'Next player'
    card.appendChild(el('p', 'screen-copy', view.stage === 'ready' ? dName + ' is drawing next' : dName + ' is drawing…'))
    if (view.canSkipDrawing) {
      const skipBtn = el('button', 'btn btn-danger', 'Skip this drawing')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
          sendDo({ type: 'skip-drawing', stage })
        })
      })
      card.appendChild(skipBtn)
    }
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  function renderPanel(view) {
    if (!mountedPanel || !rootEl.contains(mountedPanel.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell')
      const head = el('div', 'play-head')
      const me = el('div', 'play-me')
      me.appendChild(makeArtImg(view.you.avatar, avatarLabel(view.you.avatar)))
      const scoreEl = el('span', 'play-me-score', '')
      me.appendChild(scoreEl)
      head.appendChild(me)
      const pillEl = el('span', 'play-round-tag', '')
      head.appendChild(pillEl)
      const skipBtn = el('button', 'chip-btn', 'Skip')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        const more = state.view && state.view.you.score === null ? 'It won\'t count for anyone.' : 'No points will be given for it.'
        openConfirm('Skip this round?', more, 'Skip', stage => sendDo({ type: 'skip', stage }))
      })
      head.appendChild(skipBtn)
      shell.appendChild(head)
      const track = buildTimerBar()
      shell.appendChild(track)
      const slot = el('div', 'panel-slot')
      shell.appendChild(slot)
      rootEl.appendChild(shell)
      mountedPanel = { shell, scoreEl, pillEl, skipBtn, track, timerFill: activeTimerFill, slot, waiting: null }
    }
    const { scoreEl, pillEl, skipBtn, track, timerFill, slot } = mountedPanel
    const panel = view.panel || {}
    activeTimerFill = timerFill
    scoreEl.textContent = view.you.score === null ? '' : String(view.you.score || 0) + ' pts'
    pillEl.textContent = panel.pill || view.title
    skipBtn.hidden = !view.canSkip
    track.hidden = !panel.durationMs
    setTimerSync(view.timeLeftMs, panel.durationMs)

    if (view.panel) {
      if (mountedPanel.waiting) mountedPanel.waiting.remove()
      mountedPanel.waiting = null
      panelHost.show(slot, view.game, root.HafaPanels.panelView(view))
    } else if (!mountedPanel.waiting) {
      panelHost.hide()
      const card = el('section', 'center-card')
      card.appendChild(el('h1', 'screen-title', MESSAGES.lateJoiner))
      card.appendChild(el('p', 'screen-copy', 'Watch the TV until the next round starts.'))
      slot.appendChild(card)
      mountedPanel.waiting = card
    }
  }

  function renderResults(view) {
    const shell = ensurePersistentShell('results')
    clearNode(shell.dynamicSlot)
    shell.dynamicSlot.appendChild(buildPlayerBar(view, true))

    const you = view.you || {}
    const card = el('section', 'center-card')
    const wrap = el('div', 'hero-animal-wrap')
    wrap.appendChild(makeArtImg(you.avatar, avatarLabel(you.avatar)))
    card.appendChild(wrap)

    if (view.ownPlace) {
      card.appendChild(el('div', 'hero-place', '#' + view.ownPlace))
    }
    // A game without points sends null for every score. Then this player's note stands here.
    const own = (view.standings || []).find(entry => entry.id === you.id)
    const said = view.score === null ? own && own.note : String(view.score || you.score || 0) + ' pts'
    if (said) card.appendChild(el('div', 'hero-score', said))

    if (view.moment) card.appendChild(el('p', 'screen-copy', view.moment.text))
    if (view.endMessage) {
      card.appendChild(el('div', 'alert-pill', view.endMessage))
    }

    const again = ((view.setup && view.setup.games) || []).find(game => game.id === view.game && !OLDER_GAMES.includes(game.id))
    if (you.isHost) {
      let replayGame = view.game || 'match'
      if (replayGame === 'draw' && !view.canStartDraw) replayGame = 'match'

      const replayBtn = el('button', 'kids-hero-btn kids-hero-btn-replay')
      replayBtn.type = 'button'
      replayBtn.disabled = again ? !again.ok : !view.canStartMatch
      replayBtn.setAttribute('aria-label', 'Play again')
      const iconWrap = el('span', 'kids-hero-play')
      iconWrap.appendChild(makeReplayArrowSvg())
      replayBtn.appendChild(iconWrap)
      replayBtn.appendChild(el('span', 'kids-hero-label', 'Play again'))
      replayBtn.addEventListener('click', () => {
        const stage = state.view ? state.view.stageNumber : view.stageNumber
        sendDo({ type: 'start-game', game: again ? again.id : replayGame, stage })
      })
      card.appendChild(replayBtn)
    } else {
      card.appendChild(el('p', 'screen-copy', MESSAGES.waitingForHost))
    }

    if (Array.isArray(view.standings) && view.standings.length > 0) {
      const list = el('div', 'mini-standings')
      for (const entry of view.standings) {
        const row = el('div', entry.id === you.id ? 'mini-standing-row is-me' : 'mini-standing-row')
        if (entry.score !== null) row.appendChild(el('span', '', entry.place ? '#' + entry.place : ''))
        row.appendChild(makeArtImg(entry.avatar, avatarLabel(entry.avatar)))
        const who = el('div', 'mini-standing-who')
        who.appendChild(el('div', 'mini-standing-name', entry.name || avatarLabel(entry.avatar)))
        if (entry.note) who.appendChild(el('div', 'mini-standing-note', entry.note))
        row.appendChild(who)
        if (entry.score !== null) row.appendChild(el('span', 'mini-standing-score', String(entry.score || 0)))
        list.appendChild(row)
      }
      card.appendChild(list)
    }

    shell.dynamicSlot.appendChild(card)

    if (you.isHost) {
      const sec = el('div', 'secondary-stack')
      sec.appendChild(buildHostMoreGames(view))
      shell.dynamicSlot.appendChild(sec)
    }

    const nameEditor = syncNameEditor(view)
    if (nameEditor.parentNode !== shell.nameSlot) {
      clearNode(shell.nameSlot)
      shell.nameSlot.appendChild(nameEditor)
    }
  }

  function renderTerminal(kind) {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    if (kind === 'full') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.full))
      const retry = el('button', 'btn btn-primary', 'Check again')
      retry.type = 'button'
      retry.addEventListener('click', () => {
        state.terminal = null
        state.roomInfo = null
        bootstrap()
      })
      card.appendChild(retry)
    } else if (kind === 'removed') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.removed))
      card.appendChild(el('p', 'screen-copy', 'You can join again when a new room starts on the TV.'))
    } else if (kind === 'replaced') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.replaced))
      const playHere = el('button', 'btn btn-primary', 'Play here')
      playHere.type = 'button'
      playHere.addEventListener('click', () => {
        state.terminal = null
        reconnectAttempt = 0
        openStream()
        render()
      })
      card.appendChild(playHere)
    } else {
      card.appendChild(el('h1', 'screen-title', MESSAGES.closed))
      const nextBtn = el('button', 'btn btn-primary', 'Join the next game')
      nextBtn.type = 'button'
      nextBtn.addEventListener('click', () => {
        state.terminal = null
        state.roomInfo = null
        state.view = null
        state.banner = null
        state.code = ''
        state.checkedSession = true
        state.fromClosed = true
        try {
          if (typeof history !== 'undefined' && history.replaceState && typeof location !== 'undefined') {
            history.replaceState(null, '', location.pathname)
          }
        } catch {}
        postJson('/api/session', {})
        render()
      })
      card.appendChild(nextBtn)
    }
    rootEl.appendChild(card)
  }

  function isLockedPlayScreen(screen) {
    return (
      screen === 'match-get-ready' ||
      screen === 'match-question' ||
      screen === 'match-reveal' ||
      screen === 'draw-drawer-ready' ||
      screen === 'draw-drawer-canvas' ||
      screen === 'draw-drawer-reveal' ||
      screen === 'draw-guesser-watch' ||
      screen === 'draw-guesser-guess' ||
      screen === 'draw-guesser-reveal' ||
      screen === 'late-joiner' ||
      screen === 'panel'
    )
  }

  function render() {
    const screen = phoneScreenForState(state)
    appEl.setAttribute('data-screen', screen)
    document.body.classList.toggle('playing-locked', isLockedPlayScreen(screen))

    if (screen !== 'draw-drawer-canvas') {
      activeCanvas = null
      activeCanvasCtx = null
      activePointerId = null
      activeDrawerTimerFill = null
    }
    if (screen !== 'match-question' && screen !== 'match-reveal' &&
        screen !== 'draw-guesser-guess' && screen !== 'draw-guesser-reveal') {
      mountedChoices = null
    }
    if (screen !== 'lobby' && screen !== 'results') {
      mountedShell = null
    }
    if (screen !== 'panel') {
      mountedPanel = null
      panelHost.hide()
    }
    activeTimerFill = null
    activeCountdownEl = null

    if (screen === 'loading') {
      timerSync = null
      renderLoading()
    } else if (screen === 'code-entry') {
      timerSync = null
      renderCodeEntry()
    } else if (screen === 'avatar-pick') {
      timerSync = null
      renderAvatarPick()
    } else if (screen === 'lobby') {
      timerSync = null
      renderLobby(state.view)
    } else if (screen === 'late-joiner') {
      renderLateJoiner(state.view)
    } else if (screen === 'match-get-ready') {
      renderMatchGetReady(state.view)
    } else if (screen === 'match-question') {
      renderChoicesPlay(state.view, false)
    } else if (screen === 'match-reveal') {
      renderChoicesPlay(state.view, true)
    } else if (screen === 'draw-drawer-ready') {
      renderDrawDrawerReady(state.view)
    } else if (screen === 'draw-drawer-canvas') {
      renderDrawDrawerCanvas(state.view)
    } else if (screen === 'draw-drawer-reveal') {
      renderDrawDrawerReveal(state.view)
    } else if (screen === 'draw-guesser-watch') {
      renderDrawGuesserWatch(state.view)
    } else if (screen === 'draw-guesser-guess') {
      renderChoicesPlay(state.view, false)
    } else if (screen === 'draw-guesser-reveal') {
      renderChoicesPlay(state.view, true)
    } else if (screen === 'panel') {
      renderPanel(state.view)
    } else if (screen === 'results') {
      timerSync = null
      renderResults(state.view)
    } else {
      timerSync = null
      renderTerminal(screen)
    }

    lastRenderedScreen = screen
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopHereTimer()
      stopReconnectTimer()
      releaseWakeLock()
      return
    }
    if (state.terminal) return
    requestWakeLock()
    if (state.view && state.view.status !== 'unjoined') {
      // Section 7: "becomes visible again, opens a new stream"
      reconnectAttempt = 0
      openStream()
    }
  })

  window.addEventListener('online', () => {
    if (document.hidden || state.terminal) return
    if (state.view && state.view.status !== 'unjoined' && !stream) {
      stopReconnectTimer()
      reconnectAttempt = 0
      openStream()
    }
  })

  window.addEventListener('hashchange', () => {
    const hashCode = normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : '')
    if (!shouldRestartOnHashChange(state, hashCode)) return
    closeStream()
    stopReconnectTimer()
    stopDrawLoop()
    setReconnecting(false)
    state.terminal = null
    state.roomInfo = null
    state.view = null
    state.banner = null
    state.code = hashCode
    state.moreOpen = false
    state.nameOpen = false
    state.nameDraft = null
    state.nameError = null
    state.fromClosed = false
    bootstrap()
  })

  render()
  bootstrap()
}(typeof window !== 'undefined' ? window : globalThis))
