/* Hafa TV signed big screen controller (real TV mode, TV-safe ES5 script style).
 * Shares rendering and drawing code with screen.js (HafaGameScreen).
 * Proves the TV page via /begin and signed /event heartbeats, opens /stream/<key>
 * once active, and handles the ways out: Back goes to the photos, during a game
 * it asks first ("Stop playing?"), and OK in a round opens a small bar. Another
 * game is chosen over the one that's on, which waits, and stops only when somebody
 * says so. When it works out alone that the games are over it says so.
 */
(function (root) {
  'use strict'

  var COMPARE_BEAT_MS = 500
  var ACTIVE_BEAT_MS = 2000
  var CLOSING_BEAT_MS = 500
  var RETRY_DELAY_MS = 500
  var SILENCE_TIMEOUT_MS = 9000
  var ANSWER_LATE_MS = 2500
  var CLOSED_FALLBACK_MS = 10000
  var MODAL_AUTO_CLOSE_MS = 15000
  var END_GAME_SIGNAL = 'End game'
  var BAR_AUTO_CLOSE_MS = 8000
  var ROUND_OK_GUARD_MS = 600
  var GAME_OVER_HOME_TEXT = 'The games are over. Press Home on the remote.'
  var STOPPED_TEXT = 'This page can’t go on. Press Home on the remote.'
  var TAKE_OVER_SIGNAL = 'Take over'
  var KEY_WAIT_MS = 1500
  var AGAIN_TRIES = 3
  var STAGE_MARKS = 20 // As in screen.mjs.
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
    // Back while a start was on its way: the game that came of it is the one it's for.
    var isBackFromStart = next.kind === 'close' && next.game && curView && curView.status === 'playing' && curView.game === next.game
    if (next.screen && curScreen !== next.screen && !isBackFromStart) return false
    if (next.stage !== null && next.stage !== undefined && (!curView || curView.stageNumber !== next.stage)) {
      return false
    }
    if (next.kind === 'stop' && (!curView || curView.status !== 'playing' || curView.game !== next.game)) return false
    if ((next.kind === 'pause' || next.kind === 'go-on' || next.kind === 'play') && (!curView || curView.status !== 'playing' || curView.game !== next.game)) return false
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
    STOPPED_TEXT: STOPPED_TEXT,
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
  var endModal = document.getElementById('end-modal')
  var roundBar = document.getElementById('round-bar')
  var barSoundBtn = document.getElementById('bar-sound-btn')
  var barSkipBtn = document.getElementById('bar-skip-btn')

  var origin = location.origin
  var api = null
  var encoder = null
  var session = null
  var pair = null
  var againTries = null // Only on a page that was loaded again, until its first packet counted.
  var takesOver = false // And until the game is its own.

  var active = false
  var closing = false
  var ended = false
  var sending = false
  var moved = false
  var ownEarly = null // HafaSound.early as this page has it. A demo may say another one.
  var isDemo = false // Somebody made up plays (games/demo.mjs). Whoever presses anything wants the games.
  var held = false
  var pendingEndGame = false
  var signalQueue = []
  var immediatePulse = false
  var streamKey = null
  var stream = null
  var check = null
  var checkDeadline = null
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

  // A few buttons side by side, with one ring. It closes by itself.
  function createBox(boxEl, ids, autoCloseMs) {
    var buttons = []
    var at = 0
    var timer = null
    for (var i = 0; i < ids.length; i++) buttons.push(document.getElementById(ids[i]))

    function ring() {
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].className = buttons[i].className.replace(/ ?is-focused/g, '') + (i === at ? ' is-focused' : '')
      }
    }

    var box = {
      isOpen: function () { return !boxEl.hidden },
      isOn: function (button) { return buttons[at] === button },
      close: function () {
        if (timer) clearTimeout(timer)
        timer = null
        boxEl.hidden = true
      },
      stayOpen: function () {
        if (timer) clearTimeout(timer)
        timer = setTimeout(box.close, autoCloseMs)
      },
      open: function (button) {
        at = buttons.indexOf(button)
        boxEl.hidden = false
        ring()
        box.stayOpen()
      },
      move: function (step) {
        for (var next = at + step; next >= 0 && next < buttons.length; next += step) {
          if (buttons[next].hidden) continue
          at = next
          ring()
          break
        }
        box.stayOpen()
      },
      press: function () { buttons[at].click() }
    }
    return box
  }

  var stopBox = createBox(endModal, ['modal-keep-btn', 'modal-another-btn', 'modal-photos-btn'], MODAL_AUTO_CLOSE_MS)
  var barBox = createBox(roundBar, ['bar-photos-btn', 'bar-another-btn', 'bar-sound-btn', 'bar-skip-btn'], BAR_AUTO_CLOSE_MS)
  var switchBox = createBox(document.getElementById('switch-modal'), ['switch-play-btn', 'switch-keep-btn'], MODAL_AUTO_CLOSE_MS)

  function closeEndModal() { stopBox.close() }
  function closeRoundBar() { barBox.close() }
  function closeBoxes() {
    stopBox.close()
    barBox.close()
    switchBox.close()
  }

  // What lies over what, and the only place that says so. The topmost is what's seen (the same order is in screen.css), and
  // it alone gets the keys.
  var BOXES = { stop: stopBox, switching: switchBox, bar: barBox }
  function topLayer() {
    if (renderer.isLeaving()) return 'leaving'
    if (stopBox.isOpen()) return 'stop'
    if (switchBox.isOpen()) return 'switching'
    if (renderer.pausedNow()) return 'paused'
    return barBox.isOpen() ? 'bar' : 'game'
  }

  function openEndModal() {
    if (ended || closing || !active) return
    closeRoundBar()
    var paused = renderer.pausedNow()
    document.getElementById('modal-keep-btn').textContent = paused && paused.why === 'away' ? 'Keep waiting' : 'Keep playing'
    stopBox.open(document.getElementById('modal-keep-btn'))
  }

  var soundTimer = null
  function writeSound() {
    var state = root.HafaSound ? root.HafaSound.state() : 'none'
    barSoundBtn.hidden = state === 'none'
    barSoundBtn.textContent = state === 'on' ? 'Turn sound off' : 'Turn sound on'
  }
  // The first key wakes the sound, and that takes a moment.
  function writeSoundSoon() {
    writeSound()
    clearTimeout(soundTimer)
    soundTimer = setTimeout(writeSound, 400)
  }

  var barStage = null
  function openRoundBar() {
    var view = renderer.getView()
    if (ended || closing || !active || !view) return
    writeSoundSoon()
    barSkipBtn.hidden = !view.canSkip
    barStage = view.stageNumber
    barBox.open(barSoundBtn.hidden ? document.getElementById('bar-photos-btn') : barSoundBtn)
  }

  // The round goes on under the open bar. With the ring on Skip, the bar goes when that round does: OK may
  // neither skip the next one nor press a button that's gone.
  function followRound() {
    if (!barBox.isOpen()) return
    if (renderer.pausedNow()) return closeRoundBar() // It would be under it.
    var view = renderer.getView()
    if (barBox.isOn(barSkipBtn) && !(view.canSkip && view.stageNumber === barStage)) return closeRoundBar()
    barSkipBtn.hidden = !view.canSkip
    barStage = view.stageNumber
  }

  function skipRound() {
    var view = renderer.getView()
    closeRoundBar()
    if (view && view.canSkip) queueTvSignal('Skip ' + view.game + ' ' + view.stageNumber % STAGE_MARKS, { kind: 'skip', game: view.game, stage: view.stageNumber })
  }

  // To the list. This game waits under it, and goes on with Back.
  function chooseAnotherGame() {
    var view = renderer.getView()
    closeBoxes()
    if (view && view.game) queueTvSignal('Pause ' + view.game, { kind: 'pause', game: view.game })
  }

  function goOnPlaying() {
    var view = renderer.getView()
    switchBox.close()
    if (view && view.game) queueTvSignal('Go on ' + view.game, { kind: 'go-on', game: view.game })
  }

  // One short question before the game that's on stops. "Keep playing" goes on with it, and Back only closes the question.
  var wanted = null
  function askSwitch(to) {
    if (ended || closing || !active) return
    wanted = to
    document.getElementById('switch-modal-title').textContent = 'Stop ' + to.fromTitle + ' and play ' + to.title + '?'
    var playBtn = document.getElementById('switch-play-btn')
    playBtn.textContent = 'Play ' + to.title
    switchBox.open(playBtn)
  }

  function playWanted() {
    switchBox.close()
    queueTvSignal('Play ' + wanted.game + ' ' + wanted.stage % STAGE_MARKS, { kind: 'play', game: wanted.from })
  }

  var startSent = null // The last one that went out: { game, stage }.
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
    } else if (item.kind === 'start' || item.kind === 'continue' || item.kind === 'skip' || item.kind === 'stop' ||
        item.kind === 'pause' || item.kind === 'go-on' || item.kind === 'play') {
      for (var k = signalQueue.length - 1; k >= 0; k--) {
        if (signalQueue[k].kind === item.kind) signalQueue.splice(k, 1)
      }
      signalQueue.push(item)
    } else {
      // Back from the screen before a game: what was still to be opened or started there isn't wanted any more.
      if (item.kind === 'close') {
        var nowOn = renderer.getView()
        if (startSent && nowOn && nowOn.stageNumber === startSent.stage) item.game = startSent.game
        signalQueue = signalQueue.filter(function (one) { return ['close', 'choose', 'start'].indexOf(one.kind) < 0 })
      }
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
      if (next.kind === 'start') startSent = { game: next.game, stage: next.stage }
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
    joinLine: document.getElementById('join-line'),
    joinLetters: document.getElementById('join-letters'),
    backHint: document.getElementById('back-hint')
  }, {
    connectingTitle: 'Starting…',
    connectingSub: '',
    closedTitle: 'Back to the photos…',
    closedSub: '',
    onClosedRender: closeBoxes,
    onSignal: queueTvSignal,
    onPhotos: goToPhotos,
    onSwitch: askSwitch,
    onScreen: function (screen) {
      if (screen !== 'choosing') switchBox.close()
      // The game that somebody wanted to stop is over by itself.
      if (!root.HafaGameScreen.isGameScreen(screen)) closeEndModal()
      if (!root.HafaGameScreen.isRoundScreen(screen)) closeRoundBar()
    },
    // Beside the signed packets, which wait for nothing. An older server doesn't know the address, and nobody has to hear.
    onWent: function (numbers) {
      if (ended || closing || !streamKey) return
      fetch('/went/' + streamKey, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(numbers), credentials: 'omit', cache: 'no-store'
      }).catch(function () {})
    },
    // Only on the page of a server that draws games. Everything goes to the address of this page's own stream.
    onVideo: function (parent, tools) {
      if (!root.HafaShowTv || !root.MediaSource || !root.RTCPeerConnection) return null
      return root.HafaShowTv.open(parent, {
        changed: tools.changed,
        delay: tools.delay,
        ahead: tools.ahead,
        ask: function (path, body) {
          if (ended || closing || !streamKey) return Promise.reject(new Error('no stream'))
          var request = { credentials: 'omit', cache: 'no-store' }
          if (body) {
            request.method = 'POST'
            request.headers = { 'Content-Type': 'application/json' }
            request.body = JSON.stringify(body)
          }
          return fetch('/video/' + streamKey + '/' + path, request).then(function (reply) {
            if (!reply.ok) throw new Error('refused')
            return reply.json()
          })
        }
      })
    },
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
      renderer.liveMirror(null) // A new one says so when there's a picture.
      renderer.far('guests', null) // And when a guest from far away is there.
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

  function stopCheck() {
    if (check) check.stop()
    check = null
    checkDeadline = null
  }

  function enterEnded() {
    if (ended) return
    // Without word that the games are over, the room may have closed or another page may have it.
    var text = closing ? GAME_OVER_HOME_TEXT : STOPPED_TEXT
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
    stopCheck()
    closeBoxes()
    closeStream()
    setReconnecting(false)
    renderer.setTerminalMessage(text, '')
  }

  function enterClosing() {
    if (ended || closing) return
    closing = true
    streamKey = null
    stopCheck()
    closeBoxes()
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

  // The key of this page stays in the TV's browser, so the page can sign for the same game after it was loaded again.
  // Nobody can read the key out, not even this script. Gives null when the browser doesn't keep it.
  function keptKeys(mode, run) {
    return new Promise(function (resolve) {
      var work = null
      var late = false
      function none() { resolve(null) }
      // What comes later than this may not write any more: another game may have kept its key by then.
      setTimeout(function () {
        late = true
        try { work.abort() } catch (_) {}
        none()
      }, KEY_WAIT_MS)
      try {
        var opening = root.indexedDB.open('hafa-tv', 1)
        opening.onupgradeneeded = function () { opening.result.createObjectStore('keys') }
        opening.onerror = opening.onblocked = none
        opening.onsuccess = function () {
          var db = opening.result
          if (late) return db.close()
          try {
            work = db.transaction('keys', mode)
            var asked = run(work.objectStore('keys'))
            work.oncomplete = function () { db.close(); resolve(asked.result) }
            work.onerror = work.onabort = function () { db.close(); none() }
          } catch (_) {
            db.close()
            none()
          }
        }
      } catch (_) { none() }
    })
  }

  function keepKey(id, key) {
    return keptKeys('readwrite', function (store) { return store.put({ id: id, key: key }, 'tv') })
  }

  function findKey(id) {
    return keptKeys('readonly', function (store) { return store.get('tv') }).then(function (kept) {
      return kept && kept.id === id ? kept.key : null
    })
  }

  function makeFatalError() {
    var err = new Error('fatal')
    err.fatal = true
    return err
  }

  // Without an answer the same words go out again, and the first answer counts. Hafa TV takes them twice for one.
  function postEvent(rawBody) {
    return new Promise(function (resolve, reject) {
      var waiting = 0
      var again = null
      function send() {
        if (ended) return reject(makeFatalError())
        waiting += 1
        again = setTimeout(send, ANSWER_LATE_MS)
        postRawJson('/event', rawBody).then(function (reply) {
          clearTimeout(again)
          resolve(reply)
        }, function (err) {
          waiting -= 1
          if (!err.fatal && waiting > 0) return
          clearTimeout(again)
          reject(err)
        })
      }
      send()
    })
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
      followRound()
      if (data.status === 'closed') {
        enterClosing()
        beatNow()
      }
    })

    // The code that adds the house's camera, while a game waits for one.
    es.addEventListener('camera-code', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      var data = safeParseJson(ev.data)
      if (data) renderer.setCameraCode(data.qr)
    })

    // Guests from far away: who's there, and a wave.
    es.addEventListener('guests', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.far('guests', safeParseJson(ev.data))
    })

    es.addEventListener('wave', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.far('wave', safeParseJson(ev.data))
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

    es.addEventListener('intent', function (ev) {
      if (stream !== es || ended || closing) return
      renderer.liveIntent(safeParseJson(ev.data))
    })

    es.addEventListener('frame', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.liveFrame(safeParseJson(ev.data))
    })

    // Where the newest small picture of the camera is, for the game that has one.
    es.addEventListener('mirror', function (ev) {
      if (stream !== es || ended || closing) return
      heard()
      renderer.liveMirror(safeParseJson(ev.data))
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
    sendSigned(nextBeat())
  }

  // 'move' when somebody used the remote since the last one.
  function nextBeat() {
    if (active && !closing && takesOver) return TAKE_OVER_SIGNAL
    if (!active || closing || !moved) return 'pulse'
    moved = false
    return 'move'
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
      sendSigned(nextBeat())
      return
    }
    var wait = beatIntervalMs(active, closing)
    if (checkDeadline !== null) wait = checkDeadline - performance.now() <= 6000 ? CLOSING_BEAT_MS : 1000
    pulseTimer = setTimeout(function () {
      pulseTimer = null
      if (ended) return
      if (pendingEndGame) {
        pendingEndGame = false
        sendSigned(END_GAME_SIGNAL)
        return
      }
      sendSigned(nextBeat())
    }, wait)
  }

  var startSession = null
  function beginSoon() {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(function () {
      retryTimer = null
      startSession()
    }, RETRY_DELAY_MS)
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
        postEvent(rawBody).then(function (reply) {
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
          againTries = null
          session.challenge = reply.challenge
          armWatchdog()
          isDemo = reply.demo === true
          if (root.HafaSound) root.HafaSound.hush(reply.quiet === true)
          if (root.HafaSound) {
            if (ownEarly === null) ownEarly = root.HafaSound.early
            root.HafaSound.early = isDemo && typeof reply.early === 'number' ? reply.early : ownEarly // The family goes on with this page after a demo.
          }

          if (reply.state === 'active') {
            active = true
            if (eventName === TAKE_OVER_SIGNAL) takesOver = false
            if (reply.closing === true) {
              enterClosing()
            } else if (takesOver) {
              immediatePulse = true
            } else if (typeof reply.check === 'string' && STREAM_KEY_RE.test(reply.check)) {
              checkDeadline = performance.now() + reply.checkMs - 3000
              if (!check) {
                // Keep this signed controller running beside the bounded measurement.
                try {
                  var runner = reply.stage === true ? root.HafaTvStage : root.HafaTvCheck
                  check = runner.start(reply.check, reply.checkMs, goToPhotos)
                }
                catch (_) { goToPhotos(); return }
              }
            } else if (typeof reply.stream === 'string' && STREAM_KEY_RE.test(reply.stream)) {
              if (streamKey !== reply.stream) {
                streamKey = reply.stream
                openStream(streamKey)
              }
            }
          }

          scheduleNextBeat()
        }).catch(function (err) {
          // The last packet of the page before this one may have come in between.
          if (!ended && !document.hidden && err && err.fatal && againTries > 0) {
            againTries -= 1
            sending = false
            session = null
            beginSoon()
            return
          }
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

  // OK on what it says over a game that stands still, but not when it was still meant for the game.
  function pressPaused() {
    var paused = renderer.pausedNow()
    if (paused.ms <= ROUND_OK_GUARD_MS) return
    if (paused.why === 'asked') goOnPlaying()
    else openEndModal()
  }

  function goToPhotos() {
    if (ended || closing || !active) return
    closeBoxes()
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
    if (check) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (isBackKey(e) && !e.repeat) check.back()
      return
    }
    if (isDemo && active && !closing) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (isEnterKey(e)) held = true
      moved = true
      beatNow()
      return
    }
    var layer = topLayer()
    if (layer === 'leaving') {
      renderer.stayHere()
      e.preventDefault()
      e.stopImmediatePropagation()
      if (isEnterKey(e)) held = true
      moved = true
      beatNow()
      return
    }
    var box = BOXES[layer]
    if (isBackKey(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!active || closing || e.repeat) return
      moved = true
      if (box) {
        box.close()
        return
      }
      var back = layer !== 'paused' && renderer.handleBack()
      if (back === 'photos') goToPhotos()
      else if (!back) openEndModal()
      return
    }
    if (box) {
      if (isLeftKey(e) || isRightKey(e)) box.move(isRightKey(e) ? 1 : -1)
      if (isEnterKey(e) && !held && !e.repeat) {
        held = true
        box.press()
      }
      if (isEnterKey(e) || isArrowKey(e)) {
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
          if (layer === 'paused') return pressPaused()
          var handled = Boolean(renderer.handleKey && renderer.handleKey(e))
          // In a round OK opens the bar, but not when it was still meant for the screen before.
          if (!handled && renderer.isOnGlass() && renderer.msOnScreen() > ROUND_OK_GUARD_MS && root.HafaGameScreen.isRoundScreen(renderer.getScreen())) {
            var view = renderer.getView()
            if (root.HafaGameScreen.isRest(view)) skipRound()
            else openRoundBar()
          }
        }
        return
      }
      if (isArrowKey(e)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        moved = true
        if (layer !== 'paused' && renderer.handleKey) renderer.handleKey(e)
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
  function onClick(id, run) { document.getElementById(id).addEventListener('click', run) }
  onClick('modal-keep-btn', closeEndModal)
  onClick('modal-another-btn', chooseAnotherGame)
  onClick('modal-photos-btn', goToPhotos)
  onClick('switch-play-btn', playWanted)
  onClick('switch-keep-btn', goOnPlaying)
  onClick('bar-photos-btn', openEndModal)
  onClick('bar-another-btn', chooseAnotherGame)
  onClick('bar-sound-btn', function () {
    if (root.HafaSound) root.HafaSound.press()
    writeSoundSoon()
    barBox.stayOpen()
  })
  onClick('bar-skip-btn', skipRound)

  renderer.render()
  armWatchdog()

  try {
    if (!window.isSecureContext || document.hidden || !window.crypto || !window.crypto.subtle || typeof TextEncoder !== 'function') {
      enterEnded()
      return
    }
    api = window.crypto.subtle
    encoder = new TextEncoder()
    startSession = function () {
      if (ended || document.hidden) return
      postRawJson('/begin', 'null').then(function (start) {
        if (ended || !start || typeof start !== 'object' ||
            typeof start.id !== 'string' || !start.id ||
            typeof start.challenge !== 'string' || !start.challenge) {
          throw makeFatalError()
        }
        session = start
        armWatchdog()
        if (start.again === true) {
          return findKey(start.id).then(function (key) {
            if (ended) return
            if (!key) return enterEnded()
            pair = { privateKey: key }
            takesOver = true
            if (againTries === null) againTries = AGAIN_TRIES
            return sendSigned('pulse')
          })
        }
        return api.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']).then(function (keys) {
          if (ended || !keys || !keys.privateKey || keys.privateKey.extractable !== false) {
            throw makeFatalError()
          }
          pair = keys
          // First, so that a page that's loaded again at once finds it. This never fails, and takes KEY_WAIT_MS at most.
          return keepKey(session.id, keys.privateKey)
        }).then(function () {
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
        beginSoon()
      })
    }
    startSession()
  } catch (_) {
    enterEnded()
  }
}(typeof window !== 'undefined' ? window : this))
