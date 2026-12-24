/* Hafa TV signed big screen controller (real TV mode, TV-safe ES5 script style).
 * Shares rendering and drawing code with screen.js (HafaGameScreen).
 * Proves the TV page via /begin and signed /event heartbeats, opens /stream/<key>
 * once active, handles Back -> "End game?" modal, and falls back to
 * "Game over. Press Home on the remote." when it works that out alone.
 */
(function (root) {
  'use strict'

  var COMPARE_BEAT_MS = 500
  var ACTIVE_BEAT_MS = 2000
  var CLOSING_BEAT_MS = 500
  var RETRY_DELAY_MS = 500
  var SILENCE_TIMEOUT_MS = 9000
  var CLOSED_FALLBACK_MS = 10000
  var MODAL_AUTO_CLOSE_MS = 15000
  var END_GAME_SIGNAL = 'End game'
  var GAME_OVER_HOME_TEXT = 'Game over. Press Home on the remote.'
  var STREAM_KEY_RE = /^[0-9a-f]{32}$/

  function isBackKey(e) {
    if (!e) return false
    var k = e.key
    var c = e.keyCode
    return k === 'Backspace' || k === 'Escape' || k === 'BrowserBack' ||
      k === 'GoBack' || k === 'Back' ||
      c === 461 || c === 10009 || c === 4 || c === 8 || c === 27
  }

  function isEnterKey(e) {
    return Boolean(e && (e.keyCode === 13 || e.key === 'Enter'))
  }

  function isLeftKey(e) {
    return Boolean(e && (e.keyCode === 37 || e.key === 'ArrowLeft'))
  }

  function isRightKey(e) {
    return Boolean(e && (e.keyCode === 39 || e.key === 'ArrowRight'))
  }

  function isArrowKey(e) {
    if (!e) return false
    return (e.keyCode >= 37 && e.keyCode <= 40) || /^Arrow(Left|Up|Right|Down)$/.test(e.key || '')
  }

  function beatIntervalMs(active, closing) {
    if (closing) return CLOSING_BEAT_MS
    return active ? ACTIVE_BEAT_MS : COMPARE_BEAT_MS
  }

  function shouldSendQueuedSignal(next, curView, curScreen) {
    if (!next || typeof next.name !== 'string' || !next.name) return false
    if (next.screen && curScreen !== next.screen) return false
    if (next.stage !== null && next.stage !== undefined && (!curView || curView.stageNumber !== next.stage)) {
      return false
    }
    if (next.kind === 'start' && next.game) {
      var curChosen = curView && curView.setup && (
        curView.setup.chosen || curView.setup.game || (curView.setup.settings && curView.setup.settings.game)
      )
      if (curChosen && curChosen !== next.game) return false
    }
    return true
  }

  var exported = {
    COMPARE_BEAT_MS: COMPARE_BEAT_MS,
    ACTIVE_BEAT_MS: ACTIVE_BEAT_MS,
    CLOSING_BEAT_MS: CLOSING_BEAT_MS,
    RETRY_DELAY_MS: RETRY_DELAY_MS,
    SILENCE_TIMEOUT_MS: SILENCE_TIMEOUT_MS,
    CLOSED_FALLBACK_MS: CLOSED_FALLBACK_MS,
    MODAL_AUTO_CLOSE_MS: MODAL_AUTO_CLOSE_MS,
    END_GAME_SIGNAL: END_GAME_SIGNAL,
    GAME_OVER_HOME_TEXT: GAME_OVER_HOME_TEXT,
    isBackKey: isBackKey,
    isEnterKey: isEnterKey,
    isLeftKey: isLeftKey,
    isRightKey: isRightKey,
    isArrowKey: isArrowKey,
    beatIntervalMs: beatIntervalMs,
    shouldSendQueuedSignal: shouldSendQueuedSignal
  }

  root.HafaTvScreen = exported
  if (typeof module === 'object' && module.exports) {
    module.exports = exported
  }

  if (typeof document === 'undefined' || !document.getElementById) return

  var stageEl = document.getElementById('stage')
  var screenRoot = document.getElementById('screen-root')
  if (!stageEl || !screenRoot || stageEl.getAttribute('data-mode') !== 'tv') return
  if (!root.HafaGameScreen || typeof root.HafaGameScreen.createScreenRenderer !== 'function') return

  var headerContext = document.getElementById('header-context')
  var roundPill = document.getElementById('round-pill')
  var reconnectBanner = document.getElementById('reconnect-banner')
  var cornerQrEl = document.getElementById('corner-qr')
  var cornerQrCanvas = document.getElementById('corner-qr-canvas')
  var cornerQrCode = document.getElementById('corner-qr-code')
  var endModal = document.getElementById('end-modal')
  var modalKeepBtn = document.getElementById('modal-keep-btn')
  var modalEndBtn = document.getElementById('modal-end-btn')

  var origin = location.origin
  var api = null
  var encoder = null
  var session = null
  var pair = null

  var active = false
  var closing = false
  var ended = false
  var sending = false
  var moved = false
  var held = false
  var pendingEndGame = false
  var signalQueue = []
  var immediatePulse = false
  var streamKey = null
  var stream = null
  var streamSilenceTimer = null
  var streamReconnectTimer = null
  var streamReconnectAttempt = 0
  var watchdogTimer = null
  var pulseTimer = null
  var retryTimer = null
  var closedFallbackTimer = null
  var modalTimer = null

  function setReconnecting(on) {
    if (!reconnectBanner) return
    reconnectBanner.hidden = !on
  }

  function closeEndModal() {
    if (modalTimer) {
      clearTimeout(modalTimer)
      modalTimer = null
    }
    if (endModal) endModal.hidden = true
  }

  function openEndModal() {
    if (!endModal || ended || closing || !active) return
    endModal.hidden = false
    if (modalKeepBtn && modalKeepBtn.focus) modalKeepBtn.focus()
    if (modalTimer) clearTimeout(modalTimer)
    modalTimer = setTimeout(function () {
      modalTimer = null
      closeEndModal()
    }, MODAL_AUTO_CLOSE_MS)
  }

  function queueTvSignal(signalName, meta) {
    if (ended || closing || !active || typeof signalName !== 'string' || !signalName) return
    var item = {
      name: signalName,
      kind: meta && typeof meta.kind === 'string' ? meta.kind : null,
      game: meta && typeof meta.game === 'string' ? meta.game : null,
      key: meta && typeof meta.key === 'string' ? meta.key : null,
      stage: meta && typeof meta.stage === 'number' ? meta.stage : null,
      screen: meta && typeof meta.screen === 'string' ? meta.screen : null
    }
    if (item.kind === 'set' && item.game && item.key) {
      for (var i = signalQueue.length - 1; i >= 0; i--) {
        if (signalQueue[i].kind === 'set' && signalQueue[i].game === item.game && signalQueue[i].key === item.key) {
          signalQueue.splice(i, 1)
        }
      }
      signalQueue.push(item)
    } else if (item.kind === 'choose') {
      for (var j = signalQueue.length - 1; j >= 0; j--) {
        if (signalQueue[j].kind === 'choose') signalQueue.splice(j, 1)
      }
      signalQueue.push(item)
    } else if (item.kind === 'start' || item.kind === 'continue') {
      for (var k = signalQueue.length - 1; k >= 0; k--) {
        if (signalQueue[k].kind === item.kind) signalQueue.splice(k, 1)
      }
      signalQueue.push(item)
    } else {
      signalQueue.push(item)
    }
    if (!sending) {
      flushPendingSignal()
    }
  }

  function flushPendingSignal() {
    if (signalQueue.length === 0 || ended || closing || !active || sending) return false
    var curView = renderer.getView ? renderer.getView() : null
    var curScreen = renderer.getScreen ? renderer.getScreen() : null
    var dropped = false
    while (signalQueue.length > 0) {
      var next = signalQueue.shift()
      // Never send a queued TV signal after the screen, stage, or chosen game has already changed.
      if (!shouldSendQueuedSignal(next, curView, curScreen)) {
        dropped = true
        continue
      }
      if (pulseTimer) {
        clearTimeout(pulseTimer)
        pulseTimer = null
      }
      sendSigned(next.name)
      return true
    }
    if (dropped && renderer.clearPending) renderer.clearPending()
    return false
  }

  var renderer = root.HafaGameScreen.createScreenRenderer({
    stageEl: stageEl,
    screenRoot: screenRoot,
    headerContext: headerContext,
    roundPill: roundPill,
    cornerQrEl: cornerQrEl,
    cornerQrCanvas: cornerQrCanvas,
    cornerQrCode: cornerQrCode
  }, {
    connectingTitle: 'Starting…',
    connectingSub: '',
    closedTitle: 'Game over',
    closedSub: 'Returning to Hafa TV…',
    onClosedRender: closeEndModal,
    onSignal: queueTvSignal,
    onLiveBehind: handleStreamDrop
  })

  function closeStream() {
    if (streamSilenceTimer) {
      clearTimeout(streamSilenceTimer)
      streamSilenceTimer = null
    }
    if (streamReconnectTimer) {
      clearTimeout(streamReconnectTimer)
      streamReconnectTimer = null
    }
    if (stream) {
      try { stream.close() } catch (_) {}
      stream = null
    }
  }

  function resetStreamSilenceWatchdog() {
    if (streamSilenceTimer) {
      clearTimeout(streamSilenceTimer)
      streamSilenceTimer = null
    }
    if (ended || closing || !active || !streamKey) return
    streamSilenceTimer = setTimeout(function () {
      streamSilenceTimer = null
      handleStreamDrop()
    }, SILENCE_TIMEOUT_MS)
  }

  function enterEnded() {
    if (ended) return
    ended = true
    closing = true
    pendingEndGame = false
    signalQueue.length = 0
    immediatePulse = false
    pair = null
    session = null
    streamKey = null
    if (watchdogTimer) {
      clearTimeout(watchdogTimer)
      watchdogTimer = null
    }
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (closedFallbackTimer) {
      clearTimeout(closedFallbackTimer)
      closedFallbackTimer = null
    }
    closeEndModal()
    closeStream()
    setReconnecting(false)
    renderer.setTerminalMessage(GAME_OVER_HOME_TEXT, '')
  }

  function enterClosing() {
    if (ended || closing) return
    closing = true
    streamKey = null
    closeEndModal()
    closeStream()
    setReconnecting(false)
    var current = renderer.getView()
    if (!current || current.status !== 'closed') {
      renderer.setView({ viewer: 'tv', status: 'closed' })
    }
    if (!closedFallbackTimer) {
      closedFallbackTimer = setTimeout(function () {
        closedFallbackTimer = null
        enterEnded()
      }, CLOSED_FALLBACK_MS)
    }
  }

  function armWatchdog() {
    if (watchdogTimer) clearTimeout(watchdogTimer)
    if (ended) return
    watchdogTimer = setTimeout(function () {
      watchdogTimer = null
      enterEnded()
    }, SILENCE_TIMEOUT_MS)
  }

  function bytes(parts) {
    return encoder.encode(JSON.stringify(parts))
  }

  function base64(buffer) {
    return btoa(String.fromCharCode.apply(null, new Uint8Array(buffer)))
  }

  function makeFatalError() {
    var err = new Error('fatal')
    err.fatal = true
    return err
  }

  function postRawJson(path, rawBody) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store'
    }).then(function (response) {
      if (ended || document.hidden || response.status === 404) {
        throw makeFatalError()
      }
      if (!response.ok) {
        throw new Error('http-' + response.status)
      }
      return response.text().then(function (text) {
        if (ended || document.hidden) throw makeFatalError()
        try {
          return JSON.parse(text)
        } catch (_) {
          throw new Error('bad-json')
        }
      })
    })
  }

  function safeParseJson(raw) {
    if (typeof raw !== 'string' || raw === '') return null
    try { return JSON.parse(raw) } catch (_) { return null }
  }

  function scheduleStreamReconnect() {
    if (ended || closing || !active || !streamKey || streamReconnectTimer) return
    setReconnecting(true)
    var wait = root.HafaGameScreen.reconnectDelay(streamReconnectAttempt)
    streamReconnectAttempt += 1
    streamReconnectTimer = setTimeout(function () {
      streamReconnectTimer = null
      if (!ended && !closing && active && streamKey && !document.hidden) {
        openStream(streamKey)
      }
    }, wait)
  }

  function handleStreamDrop() {
    if (ended || closing || !active || !streamKey) return
    closeStream()
    setReconnecting(true)
    scheduleStreamReconnect()
  }

  function openStream(key) {
    if (ended || closing || !key || typeof EventSource === 'undefined') return
    closeStream()
    resetStreamSilenceWatchdog()
    var es = new EventSource('/stream/' + key)
    stream = es

    function heard() {
      if (stream !== es) return
      streamReconnectAttempt = 0
      setReconnecting(false)
      resetStreamSilenceWatchdog()
    }

    es.addEventListener('room', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      var data = safeParseJson(ev.data)
      if (data) renderer.setRoomInfo(data)
    })

    es.addEventListener('state', function (ev) {
      if (stream !== es || ended) return
      heard()
      var data = safeParseJson(ev.data)
      if (!data) return
      renderer.setView(data)
      if (data.status === 'closed') {
        enterClosing()
        beatNow()
      }
    })

    es.addEventListener('beat', function () {
      if (stream !== es || ended || closing) return
      heard()
    })

    es.addEventListener('scene', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.liveScene(safeParseJson(ev.data))
    })

    es.addEventListener('frame', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.liveFrame(safeParseJson(ev.data))
    })

    es.addEventListener('drawing', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      var snap = safeParseJson(ev.data)
      if (snap) renderer.applyDrawingSnapshot(snap)
    })

    es.addEventListener('draw', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      var batch = safeParseJson(ev.data)
      if (batch) renderer.applyDrawingBatch(batch)
    })

    es.addEventListener('clear', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      var cleared = safeParseJson(ev.data)
      renderer.applyDrawingClear(cleared && cleared.revision)
    })

    es.onerror = function () {
      if (stream !== es || ended || closing) return
      handleStreamDrop()
    }
  }

  function beatNow() {
    if (ended || !session || !pair) return
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (sending) {
      immediatePulse = true
      return
    }
    sendSigned('pulse')
  }

  function scheduleNextBeat() {
    if (ended) return
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (pendingEndGame) {
      pendingEndGame = false
      sendSigned(END_GAME_SIGNAL)
      return
    }
    if (flushPendingSignal()) {
      return
    }
    if (immediatePulse) {
      immediatePulse = false
      sendSigned('pulse')
      return
    }
    var wait = beatIntervalMs(active, closing)
    pulseTimer = setTimeout(function () {
      pulseTimer = null
      if (ended) return
      if (pendingEndGame) {
        pendingEndGame = false
        sendSigned(END_GAME_SIGNAL)
        return
      }
      if (active && !closing && moved) {
        moved = false
        sendSigned('move')
        return
      }
      sendSigned('pulse')
    }, wait)
  }

  function sendSigned(eventName, publicKey) {
    if (ended || document.hidden || sending || !session || !pair) return
    sending = true
    var payload = bytes([origin, session.id, session.challenge, eventName])
    return api.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, payload).then(function (sig) {
      if (ended || document.hidden) throw makeFatalError()
      var rawBody = JSON.stringify([eventName, publicKey || null, base64(sig)])

      function deliver() {
        if (ended || document.hidden) {
          sending = false
          return
        }
        postRawJson('/event', rawBody).then(function (reply) {
          if (ended || document.hidden) {
            sending = false
            return
          }
          if (!reply || typeof reply !== 'object' || Array.isArray(reply) ||
              typeof reply.challenge !== 'string' || !reply.challenge ||
              (reply.state !== 'active' && (active || reply.state !== 'comparing'))) {
            throw makeFatalError()
          }
          sending = false
          session.challenge = reply.challenge
          armWatchdog()

          if (reply.state === 'active') {
            active = true
            if (reply.closing === true) {
              enterClosing()
            } else if (typeof reply.stream === 'string' && STREAM_KEY_RE.test(reply.stream)) {
              if (streamKey !== reply.stream) {
                streamKey = reply.stream
                openStream(streamKey)
              }
            }
          }

          scheduleNextBeat()
        }).catch(function (err) {
          if (ended || document.hidden || (err && err.fatal)) {
            sending = false
            enterEnded()
            return
          }
          if (retryTimer) clearTimeout(retryTimer)
          retryTimer = setTimeout(function () {
            retryTimer = null
            deliver()
          }, RETRY_DELAY_MS)
        })
      }

      deliver()
    }).catch(function () {
      sending = false
      enterEnded()
    })
  }

  function confirmEndGame() {
    if (ended || !active) return
    closeEndModal()
    enterClosing()
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (sending) {
      pendingEndGame = true
      return
    }
    sendSigned(END_GAME_SIGNAL)
  }

  document.addEventListener('keydown', function (e) {
    if (ended) return
    var modalOpen = Boolean(endModal && !endModal.hidden)
    if (isBackKey(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!active || closing) return
      moved = true
      if (modalOpen) {
        closeEndModal()
      } else if (!renderer.handleBack || !renderer.handleBack()) {
        openEndModal()
      }
      return
    }
    if (modalOpen) {
      if (isLeftKey(e) || isRightKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
        if (document.activeElement === modalKeepBtn && modalEndBtn) {
          modalEndBtn.focus()
        } else if (modalKeepBtn) {
          modalKeepBtn.focus()
        }
        return
      }
      if (isEnterKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!held && !e.repeat) {
          held = true
          if (document.activeElement === modalEndBtn) {
            confirmEndGame()
          } else {
            closeEndModal()
          }
        }
        return
      }
      if (isArrowKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
      }
      return
    }
    if (active && !closing) {
      if (isEnterKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
        if (!held && !e.repeat) {
          held = true
          var handled = Boolean(renderer.handleKey && renderer.handleKey(e))
          // During a game (when OK is not choosing/starting/continuing), OK turns the sound off and on.
          if (!handled && root.HafaSound) root.HafaSound.press()
        }
        return
      }
      if (isArrowKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
        if (renderer.handleKey) renderer.handleKey(e)
        return
      }
      if (e.key === 'AudioVolumeMute' || e.keyCode === 173) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
        if (renderer.handleKey) renderer.handleKey(e)
        return
      }
      if (e.key && e.key.length === 1) {
        moved = true
      }
    }
  }, true)

  document.addEventListener('keyup', function (e) {
    if (isEnterKey(e)) held = false
  })
  window.addEventListener('blur', function () { held = false })
  window.addEventListener('pagehide', enterEnded)
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) enterEnded()
  })
  if (modalKeepBtn) modalKeepBtn.addEventListener('click', closeEndModal)
  if (modalEndBtn) modalEndBtn.addEventListener('click', confirmEndGame)

  renderer.render()
  armWatchdog()

  try {
    if (!window.isSecureContext || document.hidden || !window.crypto || !window.crypto.subtle || typeof TextEncoder !== 'function') {
      enterEnded()
      return
    }
    api = window.crypto.subtle
    encoder = new TextEncoder()
    var startSession = function () {
      if (ended || document.hidden) return
      postRawJson('/begin', 'null').then(function (start) {
        if (ended || !start || typeof start !== 'object' ||
            typeof start.id !== 'string' || !start.id ||
            typeof start.challenge !== 'string' || !start.challenge) {
          throw makeFatalError()
        }
        session = start
        armWatchdog()
        return api.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']).then(function (keys) {
          if (ended || !keys || !keys.privateKey || keys.privateKey.extractable !== false) {
            throw makeFatalError()
          }
          pair = keys
          return api.exportKey('spki', pair.publicKey)
        }).then(function (spki) {
          if (ended || document.hidden) throw makeFatalError()
          return sendSigned('focus', base64(spki))
        })
      }).catch(function (err) {
        if (ended || document.hidden || (err && err.fatal) || session) {
          enterEnded()
          return
        }
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = setTimeout(function () {
          retryTimer = null
          startSession()
        }, RETRY_DELAY_MS)
      })
    }
    startSession()
  } catch (_) {
    enterEnded()
  }
}(typeof window !== 'undefined' ? window : this))
