/* Hafa TV big screen client (party mode, TV-safe ES5 script style).
 * Connects to /stream for room, state, beat, drawing, draw, clear events.
 * Uses textContent only for every dynamic string.
 */
(function (root) {
  'use strict'

  var DRAW_COLORS = ['#1A2332', '#EF4B4C', '#E8A800', '#24934A', '#2174C9', '#8F4E24']
  var LINE_WIDTH_UNITS = 14
  var CANVAS_UNITS = 1000
  var SILENCE_TIMEOUT_MS = 9000
  var RECONNECT_DELAYS = [1000, 2000, 4000]
  var CONTROLS_HIDE_MS = 4000
  var MODAL_AUTO_CLOSE_MS = 15000
  var SAFE_KEY_RE = /^[a-z0-9][a-z0-9-]*$/

  var AVATAR_NAMES = {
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
    'avatar-12': 'Whale'
  }

  var PANEL_AGAIN_MS = 2000

  // A new game's screen.js calls HafaGames.add(id, { mount, update, unmount }) when it loads, and a live
  // game's has scene, frame and draw as well (live/tv.js).
  var gamePanels = {}
  root.HafaGames = {
    add: function (id, panel) { gamePanels[id] = panel }
  }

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
    var parts = key.split('-')
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].length > 0) {
        parts[i] = parts[i].charAt(0).toUpperCase() + parts[i].slice(1)
      }
    }
    return parts.join(' ')
  }

  function safeArtSrc(key) {
    if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return ''
    return '/art/' + key + '.svg'
  }

  function playerDisplayName(player) {
    if (player && typeof player.name === 'string' && player.name.length > 0) {
      return player.name
    }
    return avatarLabel(player && player.avatar)
  }

  function reconnectDelay(attempt) {
    var idx = attempt < 0 ? 0 : attempt
    if (idx >= RECONNECT_DELAYS.length) return RECONNECT_DELAYS[RECONNECT_DELAYS.length - 1]
    return RECONNECT_DELAYS[idx]
  }

  function screenForView(view) {
    if (!view || typeof view !== 'object') return 'connecting'
    if (view.status === 'closed') return 'closed'
    if (view.status === 'lobby') return 'lobby'
    if (view.status === 'results') return 'results'
    if (view.status === 'playing') {
      if (Object.prototype.hasOwnProperty.call(view, 'panel')) return 'panel'
      if (view.game === 'match') {
        if (view.stage === 'get-ready') return 'match-countdown'
        if (view.stage === 'question') return 'match-question'
        if (view.stage === 'reveal') return 'match-reveal'
      }
      if (view.game === 'draw') {
        if (view.stage === 'ready') return 'draw-ready'
        if (view.stage === 'draw-watch') return 'draw-watch'
        if (view.stage === 'draw-guess') return 'draw-guess'
        if (view.stage === 'reveal') return 'draw-reveal'
      }
    }
    return 'connecting'
  }

  function isRoomFull(view) {
    if (!view || !view.players) return false
    var max = typeof view.seatsMax === 'number' ? view.seatsMax : 8
    return view.players.length >= max
  }

  function partyInviteCopy(view) {
    if (isRoomFull(view)) {
      var max = (view && typeof view.seatsMax === 'number') ? view.seatsMax : 8
      return max + ' of ' + max + ' playing. Take turns!'
    }
    if (view && view.status === 'lobby') {
      return 'Scan to play'
    }
    return 'Scan to join the next round'
  }

  function resultsNewcomers(view) {
    if (!view || !Array.isArray(view.players)) return []
    var inStandings = {}
    if (Array.isArray(view.standings)) {
      for (var i = 0; i < view.standings.length; i++) {
        inStandings[view.standings[i].id] = true
      }
    }
    var list = []
    for (var j = 0; j < view.players.length; j++) {
      if (!inStandings[view.players[j].id]) {
        list.push(view.players[j])
      }
    }
    return list
  }

  function renderQrToCanvas(canvas, qrRows) {
    if (!canvas || !qrRows || !qrRows.length) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    var count = qrRows.length
    var quiet = 4
    var total = count + quiet * 2
    var scale = Math.max(1, Math.floor(canvas.width / total))
    var size = total * scale
    if (canvas.width !== size || canvas.height !== size) {
      canvas.width = size
      canvas.height = size
    }
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, size, size)
    ctx.fillStyle = '#08131C'
    for (var r = 0; r < count; r++) {
      var row = qrRows[r]
      if (typeof row !== 'string') continue
      for (var c = 0; c < row.length; c++) {
        if (row.charAt(c) === '1') {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale)
        }
      }
    }
  }

  function drawLineSegment(ctx, width, colorIndex, points) {
    if (!ctx || !points || !points.length) return
    var color = DRAW_COLORS[colorIndex] || DRAW_COLORS[0]
    var scale = width / CANVAS_UNITS
    var lw = LINE_WIDTH_UNITS * scale
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = lw
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (points.length === 1) {
      ctx.beginPath()
      ctx.arc(points[0][0] * scale, points[0][1] * scale, lw / 2, 0, Math.PI * 2)
      ctx.fill()
      return
    }
    ctx.beginPath()
    ctx.moveTo(points[0][0] * scale, points[0][1] * scale)
    for (var i = 1; i < points.length; i++) {
      ctx.lineTo(points[i][0] * scale, points[i][1] * scale)
    }
    ctx.stroke()
  }

  function createDrawingModel() {
    return {
      revision: 0,
      lines: [],
      activeIndex: -1
    }
  }

  function applySnapshotToModel(model, snapshot) {
    model.revision = snapshot && typeof snapshot.revision === 'number' ? snapshot.revision : 0
    model.lines = []
    model.activeIndex = -1
    if (snapshot && Array.isArray(snapshot.lines)) {
      for (var i = 0; i < snapshot.lines.length; i++) {
        var line = snapshot.lines[i]
        var pts = []
        if (line && Array.isArray(line.points)) {
          for (var j = 0; j < line.points.length; j++) {
            pts.push([line.points[j][0], line.points[j][1]])
          }
        }
        model.lines.push({ color: line.color || 0, points: pts })
      }
    }
  }

  function applyBatchToModel(model, batchEvent) {
    var ops = batchEvent && batchEvent.ops
    var drawn = []
    if (!Array.isArray(ops)) return drawn
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i]
      if (!op) continue
      if (op.op === 'start' && Array.isArray(op.points) && op.points.length > 0) {
        var pts = []
        for (var j = 0; j < op.points.length; j++) {
          pts.push([op.points[j][0], op.points[j][1]])
        }
        model.lines.push({ color: op.color || 0, points: pts })
        model.activeIndex = model.lines.length - 1
        drawn.push({ color: op.color || 0, points: pts })
      } else if (op.op === 'extend' && Array.isArray(op.points) && op.points.length > 0) {
        var target = model.activeIndex >= 0 ? model.lines[model.activeIndex] : model.lines[model.lines.length - 1]
        if (!target) continue
        var prev = target.points.length > 0 ? target.points[target.points.length - 1] : null
        var seg = prev ? [prev] : []
        for (var k = 0; k < op.points.length; k++) {
          var pt = [op.points[k][0], op.points[k][1]]
          target.points.push(pt)
          seg.push(pt)
        }
        drawn.push({ color: target.color, points: seg })
      } else if (op.op === 'end') {
        model.activeIndex = -1
      }
    }
    return drawn
  }

  function clearDrawingModel(model, revision) {
    model.revision = typeof revision === 'number' ? revision : model.revision + 1
    model.lines = []
    model.activeIndex = -1
  }

  function renderFullModel(canvas, model) {
    if (!canvas) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    for (var i = 0; i < model.lines.length; i++) {
      drawLineSegment(ctx, canvas.width, model.lines[i].color, model.lines[i].points)
    }
  }

  function renderSegments(canvas, segments) {
    if (!canvas || !segments || !segments.length) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    for (var i = 0; i < segments.length; i++) {
      drawLineSegment(ctx, canvas.width, segments[i].color, segments[i].points)
    }
  }

  function createScreenRenderer(elements, opts) {
    var stageEl = elements.stageEl
    var screenRoot = elements.screenRoot
    var headerContext = elements.headerContext
    var roundPill = elements.roundPill
    var cornerQrEl = elements.cornerQrEl
    var cornerQrCanvas = elements.cornerQrCanvas
    var cornerQrCode = elements.cornerQrCode
    var endGameBtn = elements.endGameBtn || null
    var options = opts || {}
    var connectingTitle = options.connectingTitle !== undefined ? options.connectingTitle : 'Starting…'
    var connectingSub = options.connectingSub !== undefined ? options.connectingSub : 'Getting the game room ready'
    var closedTitle = options.closedTitle !== undefined ? options.closedTitle : 'Game over'
    var closedSub = options.closedSub !== undefined ? options.closedSub : 'Starting a new room in a moment…'
    var onClosedRender = typeof options.onClosedRender === 'function' ? options.onClosedRender : null
    var onLiveBehind = typeof options.onLiveBehind === 'function' ? options.onLiveBehind : null

    var roomInfo = null
    var currentView = null
    var currentScreen = 'connecting'
    var currentTurnKey = null
    var drawingModel = createDrawingModel()
    var activeCanvas = null
    var activeTimerFill = null
    var activeCountdownEl = null
    var timerSync = null
    var rafId = null
    var preloadedKeys = {}
    var replaced = false
    var terminalMessage = null

    function nowMono() {
      return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
    }

    function el(tag, className, text) {
      var node = document.createElement(tag)
      if (className) node.className = className
      if (text !== undefined && text !== null) node.textContent = String(text)
      return node
    }

    function makeCrownSvg() {
      var ns = 'http://www.w3.org/2000/svg'
      var svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('viewBox', '0 0 48 36')
      svg.setAttribute('aria-hidden', 'true')
      var path = document.createElementNS(ns, 'path')
      path.setAttribute('d', 'M4 30 L8 10 L18 19 L24 5 L30 19 L40 10 L44 30 Z')
      path.setAttribute('fill', '#FFD13B')
      path.setAttribute('stroke', '#1A2332')
      path.setAttribute('stroke-width', '3.5')
      path.setAttribute('stroke-linejoin', 'round')
      svg.appendChild(path)
      return svg
    }

    function makeArtImg(key, className, altText) {
      var img = document.createElement('img')
      if (className) img.className = className
      img.src = safeArtSrc(key)
      img.alt = altText !== undefined ? altText : artLabel(key)
      img.draggable = false
      return img
    }

    function preloadArt(key) {
      if (!key || preloadedKeys[key] || typeof Image === 'undefined') return
      var src = safeArtSrc(key)
      if (!src) return
      preloadedKeys[key] = true
      var img = new Image()
      img.src = src
    }

    function clearNode(node) {
      while (node.firstChild) {
        node.removeChild(node.firstChild)
      }
    }

    // A live round is painted between the views, so what goes wrong there is thrown at the next view.
    var liveError = null
    var live = root.HafaLive ? root.HafaLive.createPlayer({
      raf: function (run) { return root.requestAnimationFrame(run) },
      cancel: function (id) { root.cancelAnimationFrame(id) },
      now: nowMono,
      broke: function (error) {
        liveError = error
        render()
      },
      behind: function () { if (onLiveBehind) onLiveBehind() }
    }) : null

    function livePanel(panel) {
      return {
        mount: function (to, ctx) {
          liveError = null
          panel.mount(to, ctx)
          live.attach(panel)
        },
        update: function (view) {
          if (liveError) throw liveError
          panel.update(view)
        },
        unmount: function () {
          live.detach()
          panel.unmount()
        }
      }
    }

    var loadingPanels = {}
    function loadPanel(id) {
      if (!SAFE_KEY_RE.test(id)) return Promise.reject(new Error('bad game id'))
      if (!loadingPanels[id]) {
        loadingPanels[id] = new Promise(function (resolve, reject) {
          var css = document.createElement('link')
          var script = document.createElement('script')
          var waiting = 2
          var failed = false
          // Once, whichever file it was: both go, and the next try asks for both again.
          function fail(why) {
            if (failed) return
            failed = true
            loadingPanels[id] = null
            document.head.removeChild(css)
            document.head.removeChild(script)
            reject(new Error(why))
          }
          function loaded() {
            if (--waiting > 0 || failed) return
            if (gamePanels[id]) resolve(gamePanels[id].draw ? livePanel(gamePanels[id]) : gamePanels[id])
            else fail('screen.js did not add ' + id)
          }
          css.rel = 'stylesheet'
          css.href = '/games/' + id + '/screen.css'
          css.onload = loaded
          css.onerror = function () { fail('screen.css did not load') }
          script.src = '/games/' + id + '/screen.js'
          script.onload = loaded
          script.onerror = function () { fail('screen.js did not load') }
          document.head.appendChild(css)
          document.head.appendChild(script)
        })
      }
      return loadingPanels[id]
    }

    var panelHost = root.HafaPanels ? root.HafaPanels.createPanelHost({
      load: loadPanel,
      // Without a reload: a new page couldn't sign in again.
      again: function () {
        return new Promise(function (resolve) { setTimeout(resolve, PANEL_AGAIN_MS) })
      },
      makeCtx: function (id) {
        return {
          el: el,
          // art('dog') is a shared picture, art('boat.svg') one of the game's own.
          art: function (key, alt) {
            var img = makeArtImg(key, '', alt || '')
            if (/^[a-z0-9-]+(\/[a-z0-9-]+)?\.svg$/.test(key)) img.src = '/games/' + id + '/' + key
            return img
          },
          name: playerDisplayName,
          canvas: root.HafaLive && root.HafaLive.addCanvas,
          sound: function (name) { if (root.HafaSound) root.HafaSound.play(name) },
          stats: live && live.stats,
          reducedMotion: Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches),
          // Everyone with their scores along the bottom: a tick for ids in `done`, "+2" for `points`.
          strip: function (marks) {
            var done = (marks && marks.done) || []
            var points = (marks && marks.points) || {}
            var players = (currentView && currentView.players) || []
            return buildPlayerStrip({
              players: players,
              playerProgress: players.map(function (p) { return { playerId: p.id, done: done.indexOf(p.id) !== -1 } }),
              roundPoints: players.map(function (p) { return { playerId: p.id, points: points[p.id] || 0 } })
            }, true)
          }
        }
      },
      problem: function () {
        var box = el('div', 'center-state')
        box.appendChild(el('h1', 'center-title', 'This game had a problem'))
        box.appendChild(el('p', 'center-sub', 'End game brings back Hafa TV.'))
        return box
      }
    }) : null

    function renderPanel(view) {
      var layout = screenRoot.querySelector('.panel-layout')
      if (!layout) {
        clearNode(screenRoot)
        layout = el('div', 'panel-layout')
        layout.appendChild(buildTimerBar())
        layout.appendChild(el('div', 'panel-slot'))
        screenRoot.appendChild(layout)
      }
      layout.className = isRoomFull(view) ? 'panel-layout is-full' : 'panel-layout'
      layout.firstChild.hidden = !view.panel.durationMs
      activeTimerFill = layout.firstChild.firstChild
      setTimerSync(view.timeLeftMs, view.panel.durationMs)
      panelHost.show(layout.lastChild, view.game, root.HafaPanels.panelView(view))
    }

    function buildQrPanel(inviteText) {
      var panel = el('section', 'qr-panel')
      panel.setAttribute('aria-label', 'Join this game')

      if (inviteText) {
        panel.appendChild(el('p', 'qr-invite', inviteText))
      }

      var frame = el('div', 'qr-frame-lg')
      var canvas = document.createElement('canvas')
      canvas.className = 'qr-canvas-lg'
      canvas.width = 410
      canvas.height = 410
      canvas.setAttribute('aria-label', 'QR code to join on your phone')
      frame.appendChild(canvas)
      panel.appendChild(frame)

      if (roomInfo && roomInfo.qr) {
        renderQrToCanvas(canvas, roomInfo.qr)
      }

      var codeText = (currentView && currentView.code) || (roomInfo && roomInfo.code) || ''
      var codeEl = el('div', 'room-code-lg', codeText)
      codeEl.setAttribute('aria-label', 'Room code ' + codeText.split('').join(' '))
      panel.appendChild(codeEl)

      var addrText = (roomInfo && roomInfo.address) ? roomInfo.address : ''
      panel.appendChild(el('div', 'room-address', addrText))
      panel.appendChild(el('div', 'wifi-note', 'Phones need to be on the home Wi-Fi'))
      return panel
    }

    function updateCornerQr(screen, view) {
      if (!cornerQrEl) return
      var show = (
        screen === 'match-countdown' ||
        screen === 'match-question' ||
        screen === 'match-reveal' ||
        screen === 'draw-ready' ||
        screen === 'draw-watch' ||
        screen === 'draw-guess' ||
        screen === 'draw-reveal' ||
        screen === 'panel'
      ) && !isRoomFull(view) && Boolean(roomInfo && roomInfo.qr)

      cornerQrEl.hidden = !show
      if (show) {
        renderQrToCanvas(cornerQrCanvas, roomInfo.qr)
        cornerQrCode.textContent = (view && view.code) || roomInfo.code || ''
      }
    }

    function updateHeader(screen, view) {
      if (screen === 'lobby') {
        headerContext.textContent = 'Lobby'
        roundPill.hidden = true
      } else if (screen === 'match-countdown' || screen === 'match-question' || screen === 'match-reveal') {
        headerContext.textContent = 'Picture Match-Up'
        if (view && view.questionNumber && view.totalQuestions) {
          roundPill.textContent = 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions
          roundPill.hidden = false
        } else {
          roundPill.hidden = true
        }
      } else if (screen === 'draw-ready' || screen === 'draw-watch' || screen === 'draw-guess' || screen === 'draw-reveal') {
        headerContext.textContent = 'Draw and Guess'
        if (view && view.turnNumber && view.totalTurns) {
          roundPill.textContent = 'Turn ' + view.turnNumber + ' of ' + view.totalTurns
          roundPill.hidden = false
        } else {
          roundPill.hidden = true
        }
      } else if (screen === 'panel') {
        headerContext.textContent = view.title
        roundPill.textContent = view.panel.pill || ''
        roundPill.hidden = !view.panel.pill
      } else if (screen === 'results' && view.title) {
        headerContext.textContent = view.title + ' · Results'
        roundPill.hidden = true
      } else if (screen === 'results') {
        headerContext.textContent = view && view.game === 'draw' ? 'Draw and Guess · Results' : 'Picture Match-Up · Results'
        roundPill.hidden = true
      } else if (screen === 'closed' || screen === 'ended') {
        headerContext.textContent = 'Game over'
        roundPill.hidden = true
      } else {
        headerContext.textContent = 'Games'
        roundPill.hidden = true
      }
    }

    function findProgressMap(view) {
      var map = {}
      if (view && Array.isArray(view.playerProgress)) {
        for (var i = 0; i < view.playerProgress.length; i++) {
          var entry = view.playerProgress[i]
          map[entry.playerId] = entry
        }
      }
      return map
    }

    function findRoundPointsMap(view) {
      var map = {}
      if (view && Array.isArray(view.roundPoints)) {
        for (var i = 0; i < view.roundPoints.length; i++) {
          var entry = view.roundPoints[i]
          map[entry.playerId] = entry.points
        }
      }
      return map
    }

    function buildPlayerStrip(view, showRevealPoints) {
      var strip = el('div', 'player-strip')
      strip.setAttribute('aria-label', 'Players')
      var players = (view && view.players) || []
      var progressMap = findProgressMap(view)
      var pointsMap = showRevealPoints ? findRoundPointsMap(view) : {}

      for (var i = 0; i < players.length; i++) {
        var p = players[i]
        var prog = progressMap[p.id]
        var cls = 'strip-player'
        if (prog && prog.done) cls += ' is-done'
        if (p.away) cls += ' is-away'
        var card = el('div', cls)

        if (p.isHost) {
          var crown = el('span', 'strip-crown')
          crown.appendChild(makeCrownSvg())
          card.appendChild(crown)
        }

        if (showRevealPoints && pointsMap[p.id] > 0) {
          card.appendChild(el('span', 'strip-points', '+' + pointsMap[p.id]))
        } else if (prog && prog.done) {
          var tick = el('span', 'strip-tick', '✓')
          tick.setAttribute('aria-label', 'Answered')
          card.appendChild(tick)
        }

        card.appendChild(makeArtImg(p.avatar, 'strip-avatar', avatarLabel(p.avatar)))
        card.appendChild(el('div', 'strip-name', playerDisplayName(p)))
        if (p.score !== null) card.appendChild(el('div', 'strip-score', String(p.score || 0)))
        if (p.away) {
          card.appendChild(el('div', 'strip-away', 'Away'))
        }
        strip.appendChild(card)
      }
      return strip
    }

    function buildTimerBar() {
      var track = el('div', 'timer-track')
      track.setAttribute('aria-hidden', 'true')
      var fill = el('div', 'timer-fill')
      track.appendChild(fill)
      activeTimerFill = fill
      return track
    }

    function setTimerSync(timeLeftMs, durationMs) {
      if (typeof timeLeftMs === 'number' && typeof durationMs === 'number' && durationMs > 0) {
        timerSync = {
          timeLeftMs: Math.max(0, timeLeftMs),
          durationMs: durationMs,
          syncedAt: nowMono()
        }
      } else {
        timerSync = null
      }
      paintTimerFrame()
      ensureRaf()
    }

    function paintTimerFrame() {
      if (!timerSync) return
      var elapsed = Math.max(0, nowMono() - timerSync.syncedAt)
      var left = Math.max(0, timerSync.timeLeftMs - elapsed)
      var ratio = Math.max(0, Math.min(1, left / timerSync.durationMs))

      if (activeTimerFill) {
        activeTimerFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')'
        if (ratio <= 0.2) {
          activeTimerFill.className = 'timer-fill is-low'
        } else {
          activeTimerFill.className = 'timer-fill'
        }
      }
      if (activeCountdownEl) {
        var secs = Math.max(1, Math.ceil(left / 1000))
        var txt = String(secs)
        if (activeCountdownEl.textContent !== txt) {
          activeCountdownEl.textContent = txt
        }
      }
    }

    function ensureRaf() {
      if (rafId !== null || typeof requestAnimationFrame !== 'function') return
      if (!timerSync) return
      rafId = requestAnimationFrame(function step() {
        rafId = null
        if (!timerSync) return
        paintTimerFrame()
        var elapsed = nowMono() - timerSync.syncedAt
        if (elapsed < timerSync.timeLeftMs + 250) {
          rafId = requestAnimationFrame(step)
        }
      })
    }

    function findPlayerById(view, playerId) {
      var list = (view && view.players) || []
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === playerId) return list[i]
      }
      return null
    }

    function renderCenterState(title, sub) {
      clearNode(screenRoot)
      var box = el('div', 'center-state')
      box.appendChild(el('h1', 'center-title', title))
      if (sub) {
        box.appendChild(el('p', 'center-sub', sub))
      }
      screenRoot.appendChild(box)
    }

    function renderConnecting() {
      renderCenterState(connectingTitle, connectingSub)
    }

    function renderClosed() {
      renderCenterState(closedTitle, closedSub)
    }

    function renderReplaced() {
      renderCenterState('This game is open in another window.', 'Close this window or reload to take over.')
    }

    function renderLobby(view) {
      clearNode(screenRoot)
      var full = isRoomFull(view)
      var layout = el('div', full ? 'lobby-layout is-full' : 'lobby-layout')

      if (!full) {
        layout.appendChild(buildQrPanel('Scan to play'))
      }

      var roster = el('section', 'lobby-roster')
      roster.setAttribute('aria-label', 'Joined players')
      var players = view.players || []
      var count = players.length
      var max = view.seatsMax || 8

      roster.appendChild(el('h1', 'lobby-heading', full ? partyInviteCopy(view) : "Who's playing"))
      var subText = full
        ? 'Crown player starts the game'
        : count === 0
          ? 'Up to ' + max + ' players can join'
          : count === 1
            ? '1 of ' + max + ' players in · Crown player starts the game'
            : count + ' of ' + max + ' players in · Crown player starts the game'
      roster.appendChild(el('p', 'lobby-sub', subText))

      if (count === 0) {
        var empty = el('div', 'lobby-empty')
        empty.appendChild(el('p', 'lobby-empty-title', 'Waiting for the first player'))
        empty.appendChild(el('p', 'lobby-empty-sub', 'Point a phone camera at the QR code or type the address and code'))
        roster.appendChild(empty)
      } else {
        var grid = el('div', 'lobby-grid')
        for (var i = 0; i < players.length; i++) {
          var p = players[i]
          var cls = 'lobby-player'
          if (p.isHost) cls += ' is-host'
          if (p.away) cls += ' is-away'
          var card = el('div', cls)

          if (p.isHost) {
            var crown = el('span', 'crown-badge')
            crown.setAttribute('aria-label', 'Crown player')
            crown.appendChild(makeCrownSvg())
            card.appendChild(crown)
          }

          card.appendChild(makeArtImg(p.avatar, 'lobby-avatar', avatarLabel(p.avatar)))
          card.appendChild(el('div', 'lobby-player-name', playerDisplayName(p)))
          if (p.away) {
            card.appendChild(el('div', 'away-tag', 'Away'))
          }
          grid.appendChild(card)
        }
        roster.appendChild(grid)
      }

      layout.appendChild(roster)
      screenRoot.appendChild(layout)
    }

    function renderMatchCountdown(view) {
      clearNode(screenRoot)
      if (view.preloadKey) preloadArt(view.preloadKey)
      var layout = el('div', 'countdown-layout')
      var center = el('div', 'countdown-center')
      center.appendChild(el('div', 'countdown-label', 'Get ready'))
      var secs = Math.max(1, Math.ceil((view.timeLeftMs || 3000) / 1000))
      var numEl = el('div', 'countdown-num', String(secs))
      activeCountdownEl = numEl
      center.appendChild(numEl)
      layout.appendChild(center)
      layout.appendChild(buildPlayerStrip(view, false))
      screenRoot.appendChild(layout)
      setTimerSync(view.timeLeftMs, view.durationMs || 3000)
    }

    function renderMatchQuestionOrReveal(view, isReveal) {
      clearNode(screenRoot)
      var full = isRoomFull(view)
      var layout = el('div', full ? 'match-layout is-full' : 'match-layout')

      var top = el('div', 'match-top')
      top.appendChild(buildTimerBar())
      layout.appendChild(top)

      var center = el('div', 'match-center')
      var card = el('div', isReveal ? 'prompt-card is-reveal' : 'prompt-card')
      if (view.promptKey) {
        card.appendChild(makeArtImg(view.promptKey, '', artLabel(view.promptKey)))
      }
      if (isReveal) {
        var chk = el('span', 'reveal-check', '✓')
        chk.setAttribute('aria-label', 'Right answer')
        card.appendChild(chk)
      }
      center.appendChild(card)

      if (isReveal && view.word) {
        var banner = el('div', 'reveal-word-banner')
        banner.appendChild(el('div', 'reveal-word-label', 'Answer'))
        banner.appendChild(el('div', 'reveal-word-text', view.word))
        center.appendChild(banner)
      }

      layout.appendChild(center)
      layout.appendChild(buildPlayerStrip(view, isReveal))
      screenRoot.appendChild(layout)
      setTimerSync(view.timeLeftMs, view.durationMs || (isReveal ? 4000 : 30000))
    }

    function renderDrawReady(view) {
      clearNode(screenRoot)
      var full = isRoomFull(view)
      var layout = el('div', full ? 'draw-ready-layout is-full' : 'draw-ready-layout')
      layout.appendChild(buildTimerBar())

      var center = el('div', 'draw-ready-center')
      center.appendChild(el('h1', 'draw-ready-heading', 'Drawing next'))

      var drawer = findPlayerById(view, view.drawerId)
      if (drawer) {
        var wrap = el('div', 'draw-ready-avatar-wrap')
        wrap.appendChild(makeArtImg(drawer.avatar, 'draw-ready-avatar', avatarLabel(drawer.avatar)))
        center.appendChild(wrap)
        center.appendChild(el('div', 'draw-ready-name', playerDisplayName(drawer)))
      }
      layout.appendChild(center)
      layout.appendChild(buildPlayerStrip(view, false))
      screenRoot.appendChild(layout)
      setTimerSync(view.timeLeftMs, view.durationMs || 5000)
    }

    function ensureDrawPlayShell(view) {
      var turnKey = String(view.turnNumber || 1) + ':' + String(view.drawerId || '')
      var existing = screenRoot.querySelector('.draw-play-layout')
      if (existing && activeCanvas && currentTurnKey === turnKey) {
        // Reuse existing canvas so live strokes are never wiped between draw-watch -> draw-guess -> reveal
        var full = isRoomFull(view)
        existing.className = full ? 'draw-play-layout is-full' : 'draw-play-layout'
        updateDrawSidebar(existing.querySelector('.draw-sidebar'), view)
        return
      }

      currentTurnKey = turnKey
      clearNode(screenRoot)
      var fullNow = isRoomFull(view)
      var layout = el('div', fullNow ? 'draw-play-layout is-full' : 'draw-play-layout')

      var col = el('div', 'canvas-column')
      var frame = el('div', 'tv-canvas-frame')
      var canvas = document.createElement('canvas')
      canvas.className = 'tv-draw-canvas'
      canvas.width = 1000
      canvas.height = 1000
      canvas.setAttribute('aria-label', 'Live drawing canvas')
      frame.appendChild(canvas)
      col.appendChild(frame)
      layout.appendChild(col)
      activeCanvas = canvas
      renderFullModel(activeCanvas, drawingModel)

      var sidebar = el('div', 'draw-sidebar')
      layout.appendChild(sidebar)
      screenRoot.appendChild(layout)
      updateDrawSidebar(sidebar, view)
    }

    function updateDrawSidebar(sidebar, view) {
      if (!sidebar) return
      clearNode(sidebar)

      var top = el('div', 'draw-sidebar-top')
      top.appendChild(buildTimerBar())

      var phaseText = view.stage === 'draw-watch'
        ? 'Watch the drawing!'
        : view.stage === 'draw-guess'
          ? 'Guess on your phone!'
          : (view.skipped ? 'Turn skipped' : 'The answer is…')
      top.appendChild(el('h2', 'draw-phase-title', phaseText))

      var drawer = findPlayerById(view, view.drawerId)
      if (drawer) {
        var chip = el('div', 'drawer-chip')
        chip.appendChild(makeArtImg(drawer.avatar, 'drawer-chip-avatar', avatarLabel(drawer.avatar)))
        var meta = el('div', 'drawer-chip-meta')
        meta.appendChild(el('div', 'drawer-chip-role', 'Drawing'))
        meta.appendChild(el('div', 'drawer-chip-name', playerDisplayName(drawer)))
        chip.appendChild(meta)
        top.appendChild(chip)
      }
      sidebar.appendChild(top)

      if (view.stage === 'reveal' && view.promptKey) {
        var ansBox = el('div', 'draw-answer-box')
        var pic = el('div', 'draw-answer-pic')
        pic.appendChild(makeArtImg(view.promptKey, '', artLabel(view.promptKey)))
        ansBox.appendChild(pic)
        var info = el('div', 'draw-answer-info')
        var tag = el('span', view.skipped ? 'draw-answer-tag is-skipped' : 'draw-answer-tag', view.skipped ? (view.message || 'Skipped') : '✓ Answer')
        info.appendChild(tag)
        info.appendChild(el('div', 'draw-answer-word', view.word || artLabel(view.promptKey)))
        ansBox.appendChild(info)
        sidebar.appendChild(ansBox)
      }

      var players = view.players || []
      var progressMap = findProgressMap(view)
      var pointsMap = view.stage === 'reveal' ? findRoundPointsMap(view) : {}
      var grid = el('div', 'draw-players-grid')
      for (var i = 0; i < players.length; i++) {
        var p = players[i]
        if (p.id === view.drawerId && view.stage !== 'reveal') continue
        var prog = progressMap[p.id]
        var cls = 'draw-player-row'
        if (prog && prog.done) cls += ' is-done'
        if (p.away) cls += ' is-away'
        var row = el('div', cls)
        row.appendChild(makeArtImg(p.avatar, 'draw-player-avatar', avatarLabel(p.avatar)))

        var txt = el('div', 'draw-player-text')
        txt.appendChild(el('div', 'draw-player-name', playerDisplayName(p)))
        txt.appendChild(el('div', 'draw-player-score', String(p.score || 0) + ' pts'))
        row.appendChild(txt)

        if (view.stage === 'reveal' && pointsMap[p.id] > 0) {
          row.appendChild(el('span', 'draw-player-badge is-pts', '+' + pointsMap[p.id]))
        } else if (prog && prog.done) {
          var tBadge = el('span', 'draw-player-badge is-tick', '✓')
          tBadge.setAttribute('aria-label', 'Answered')
          row.appendChild(tBadge)
        }
        grid.appendChild(row)
      }
      sidebar.appendChild(grid)

      if (view.stage === 'draw-watch' || view.stage === 'draw-guess') {
        setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
      } else {
        setTimerSync(view.timeLeftMs, view.durationMs || 6000)
      }
    }

    function renderResults(view) {
      clearNode(screenRoot)
      var full = isRoomFull(view)
      var layout = el('div', full ? 'results-layout is-full' : 'results-layout')

      // A game without points sends null for every score, and nobody has a place.
      var hasPoints = !(view.standings || []).some(function (entry) { return entry.score === null })
      var main = el('section', 'results-main')
      main.setAttribute('aria-label', hasPoints ? 'Final scores' : 'Results')
      main.appendChild(el('h1', 'results-heading', 'Results'))
      if (full) {
        main.appendChild(el('p', 'results-party-sub', partyInviteCopy(view)))
      }
      if (view.moment) {
        var moment = el('div', 'results-moment')
        for (var m = 0; m < view.moment.ids.length; m++) {
          for (var s = 0; s < (view.standings || []).length; s++) {
            if (view.standings[s].id === view.moment.ids[m]) {
              moment.appendChild(makeArtImg(view.standings[s].avatar, 'results-moment-avatar', playerDisplayName(view.standings[s])))
            }
          }
        }
        moment.appendChild(el('p', 'results-moment-text', view.moment.text))
        main.appendChild(moment)
      }
      if (view.endMessage) {
        main.appendChild(el('p', 'results-note', view.endMessage))
      }

      var standings = view.standings || []
      var compact = standings.length > 5
      var list = el('div', 'standings-list')
      if (standings.length === 0) {
        var empty = el('div', 'lobby-empty')
        empty.appendChild(el('p', 'lobby-empty-title', 'Game finished'))
        empty.appendChild(el('p', 'lobby-empty-sub', 'Scan the QR code to play another round'))
        list.appendChild(empty)
      } else {
        for (var i = 0; i < standings.length; i++) {
          var entry = standings[i]
          var cls = 'standing-row'
          if (entry.place === 1) cls += ' is-first'
          if (compact) cls += ' is-compact'
          var row = el('div', cls)

          if (hasPoints) row.appendChild(el('div', 'standing-place', entry.place ? '#' + entry.place : ''))
          row.appendChild(makeArtImg(entry.avatar, 'standing-avatar', avatarLabel(entry.avatar)))
          if (entry.isHost) {
            var cr = el('span', 'standing-crown')
            cr.appendChild(makeCrownSvg())
            row.appendChild(cr)
          }
          row.appendChild(el('div', 'standing-name', playerDisplayName(entry)))
          if (entry.note) row.appendChild(el('div', 'standing-note', entry.note))
          if (hasPoints) row.appendChild(el('div', 'standing-score', String(entry.score || 0)))
          list.appendChild(row)
        }
      }
      main.appendChild(list)

      var newcomers = resultsNewcomers(view)
      if (newcomers.length > 0) {
        var nextBox = el('div', 'results-newcomers')
        nextBox.appendChild(el('div', 'results-newcomers-title', 'Joined for the next round'))
        var nextRow = el('div', 'results-newcomers-row')
        for (var n = 0; n < newcomers.length; n++) {
          var np = newcomers[n]
          var chip = el('div', np.away ? 'newcomer-chip is-away' : 'newcomer-chip')
          chip.appendChild(makeArtImg(np.avatar, 'newcomer-avatar', avatarLabel(np.avatar)))
          chip.appendChild(el('span', 'newcomer-name', playerDisplayName(np)))
          nextRow.appendChild(chip)
        }
        nextBox.appendChild(nextRow)
        main.appendChild(nextBox)
      }

      layout.appendChild(main)

      if (!full) {
        layout.appendChild(buildQrPanel('Scan to join the next round'))
      }
      screenRoot.appendChild(layout)
    }

    function render() {
      var screen = terminalMessage ? 'ended' : (replaced ? 'replaced' : screenForView(currentView))
      var prevScreen = currentScreen
      currentScreen = screen
      stageEl.setAttribute('data-screen', screen)

      activeTimerFill = null
      activeCountdownEl = null
      if (screen !== 'draw-watch' && screen !== 'draw-guess' && screen !== 'draw-reveal') {
        activeCanvas = null
        currentTurnKey = null
        if (prevScreen === 'draw-watch' || prevScreen === 'draw-guess' || prevScreen === 'draw-reveal') {
          clearDrawingModel(drawingModel, 0)
        }
      }
      if (screen === 'draw-ready') {
        clearDrawingModel(drawingModel, 0)
      }

      if (live) live.round(screen === 'panel' ? currentView.stageNumber : null)
      if (root.HafaSound) root.HafaSound.show(screen === 'panel')
      if (panelHost) {
        if (screen !== 'panel') panelHost.hide()
        // The chosen game's files are ready before it starts.
        var chosen = screen === 'lobby' || screen === 'results' ? currentView.setup && currentView.setup.chosen : null
        if (chosen && chosen !== 'match' && chosen !== 'draw') loadPanel(chosen).catch(function () {})
      }

      updateHeader(screen, currentView)
      updateCornerQr(screen, currentView)
      if (endGameBtn) {
        endGameBtn.hidden = (screen === 'replaced' || screen === 'ended')
      }

      if (screen === 'ended') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderCenterState(terminalMessage.title, terminalMessage.sub)
      } else if (screen === 'replaced') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderReplaced()
      } else if (screen === 'connecting') {
        timerSync = null
        renderConnecting()
      } else if (screen === 'closed') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderClosed()
      } else if (screen === 'lobby') {
        timerSync = null
        renderLobby(currentView)
      } else if (screen === 'match-countdown') {
        renderMatchCountdown(currentView)
      } else if (screen === 'match-question') {
        renderMatchQuestionOrReveal(currentView, false)
      } else if (screen === 'match-reveal') {
        renderMatchQuestionOrReveal(currentView, true)
      } else if (screen === 'draw-ready') {
        renderDrawReady(currentView)
      } else if (screen === 'draw-watch' || screen === 'draw-guess' || screen === 'draw-reveal') {
        ensureDrawPlayShell(currentView)
      } else if (screen === 'panel') {
        renderPanel(currentView)
      } else if (screen === 'results') {
        timerSync = null
        renderResults(currentView)
      }
    }

    return {
      setRoomInfo: function (data) {
        roomInfo = data
        render()
      },
      setView: function (data) {
        currentView = data
        render()
      },
      liveScene: function (data) { if (live) live.scene(data) },
      liveFrame: function (data) { if (live) live.frame(data) },
      setReplaced: function (flag) {
        replaced = Boolean(flag)
        render()
      },
      setTerminalMessage: function (title, sub) {
        terminalMessage = { title: title, sub: sub || '' }
        render()
      },
      applyDrawingSnapshot: function (snap) {
        applySnapshotToModel(drawingModel, snap)
        if (activeCanvas) renderFullModel(activeCanvas, drawingModel)
      },
      applyDrawingBatch: function (batch) {
        var segs = applyBatchToModel(drawingModel, batch)
        if (activeCanvas) renderSegments(activeCanvas, segs)
      },
      applyDrawingClear: function (revision) {
        clearDrawingModel(drawingModel, revision)
        if (activeCanvas) renderFullModel(activeCanvas, drawingModel)
      },
      render: render,
      getScreen: function () { return currentScreen },
      getView: function () { return currentView }
    }
  }

  var exported = {
    DRAW_COLORS: DRAW_COLORS,
    LINE_WIDTH_UNITS: LINE_WIDTH_UNITS,
    SILENCE_TIMEOUT_MS: SILENCE_TIMEOUT_MS,
    RECONNECT_DELAYS: RECONNECT_DELAYS,
    avatarLabel: avatarLabel,
    artLabel: artLabel,
    safeArtSrc: safeArtSrc,
    playerDisplayName: playerDisplayName,
    reconnectDelay: reconnectDelay,
    screenForView: screenForView,
    isRoomFull: isRoomFull,
    partyInviteCopy: partyInviteCopy,
    resultsNewcomers: resultsNewcomers,
    renderQrToCanvas: renderQrToCanvas,
    createDrawingModel: createDrawingModel,
    applySnapshotToModel: applySnapshotToModel,
    applyBatchToModel: applyBatchToModel,
    clearDrawingModel: clearDrawingModel,
    renderFullModel: renderFullModel,
    renderSegments: renderSegments,
    createScreenRenderer: createScreenRenderer
  }

  root.HafaGameScreen = exported
  if (typeof module === 'object' && module.exports) {
    module.exports = exported
  }

  if (typeof document === 'undefined' || !document.getElementById) return

  // --- Party DOM controller (skipped on TV page where data-mode="tv") ---
  var stageEl = document.getElementById('stage')
  var screenRoot = document.getElementById('screen-root')
  var headerContext = document.getElementById('header-context')
  var roundPill = document.getElementById('round-pill')
  var reconnectBanner = document.getElementById('reconnect-banner')
  var cornerQrEl = document.getElementById('corner-qr')
  var cornerQrCanvas = document.getElementById('corner-qr-canvas')
  var cornerQrCode = document.getElementById('corner-qr-code')
  var endGameBtn = document.getElementById('end-game-btn')
  var endModal = document.getElementById('end-modal')
  var modalKeepBtn = document.getElementById('modal-keep-btn')
  var modalEndBtn = document.getElementById('modal-end-btn')

  if (!stageEl || !screenRoot) return
  if (stageEl.getAttribute('data-mode') === 'tv') return

  var stream = null
  var silenceTimer = null
  var reconnectTimer = null
  var reconnectAttempt = 0
  var replaced = false
  var controlsTimer = null
  var modalTimer = null

  // --- Party "End game" control & confirmation ---
  function showControlsTemporarily() {
    stageEl.className = 'stage controls-visible'
    if (controlsTimer) clearTimeout(controlsTimer)
    controlsTimer = setTimeout(function () {
      controlsTimer = null
      if (!endModal.hidden) return
      if (document.activeElement === endGameBtn) return
      stageEl.className = 'stage'
    }, CONTROLS_HIDE_MS)
  }

  function openEndModal() {
    endModal.hidden = false
    if (modalKeepBtn && modalKeepBtn.focus) modalKeepBtn.focus()
    if (modalTimer) clearTimeout(modalTimer)
    modalTimer = setTimeout(function () {
      modalTimer = null
      closeEndModal()
    }, MODAL_AUTO_CLOSE_MS)
  }

  function closeEndModal() {
    if (modalTimer) {
      clearTimeout(modalTimer)
      modalTimer = null
    }
    endModal.hidden = true
  }

  function sendEndGame() {
    closeEndModal()
    if (typeof fetch !== 'function') return
    fetch('/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'end' }),
      credentials: 'same-origin',
      cache: 'no-store'
    }).catch(function () {})
  }

  var renderer = createScreenRenderer({
    stageEl: stageEl,
    screenRoot: screenRoot,
    headerContext: headerContext,
    roundPill: roundPill,
    cornerQrEl: cornerQrEl,
    cornerQrCanvas: cornerQrCanvas,
    cornerQrCode: cornerQrCode,
    endGameBtn: endGameBtn
  }, {
    onClosedRender: closeEndModal,
    onLiveBehind: handleStreamDrop // Also when nobody looks at this page: it opens the stream again when it's seen.
  })

  document.addEventListener('mousemove', showControlsTemporarily)
  if (endGameBtn) {
    endGameBtn.addEventListener('click', openEndModal)
    endGameBtn.addEventListener('focus', showControlsTemporarily)
  }
  if (modalKeepBtn) modalKeepBtn.addEventListener('click', closeEndModal)
  if (modalEndBtn) modalEndBtn.addEventListener('click', sendEndGame)
  document.addEventListener('keydown', function (ev) {
    if (!endModal.hidden && ev.key === 'Escape') {
      closeEndModal()
    }
    if (ev.key === 'm' && !ev.repeat && root.HafaSound) root.HafaSound.press()
  })

  // --- SSE stream + 9s silence watchdog + 1, 2, 4s reconnect ---
  function setReconnecting(on) {
    if (!reconnectBanner) return
    reconnectBanner.hidden = !on
  }

  function resetSilenceWatchdog() {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = setTimeout(function () {
      silenceTimer = null
      handleStreamDrop()
    }, SILENCE_TIMEOUT_MS)
  }

  function closeStream() {
    if (silenceTimer) {
      clearTimeout(silenceTimer)
      silenceTimer = null
    }
    if (stream) {
      try { stream.close() } catch (_) {}
      stream = null
    }
  }

  function enterReplaced() {
    replaced = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    closeStream()
    setReconnecting(false)
    renderer.setReplaced(true)
  }

  function handleStreamDrop() {
    if (replaced) return
    closeStream()
    setReconnecting(true)
    if (reconnectTimer) return
    var wait = reconnectDelay(reconnectAttempt)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null
      if (document.hidden || replaced) return
      openStream()
    }, wait)
  }

  function safeParseJson(raw) {
    if (typeof raw !== 'string' || raw === '') return null
    try { return JSON.parse(raw) } catch (_) { return null }
  }

  function openStream() {
    if (typeof EventSource === 'undefined') return
    closeStream()
    resetSilenceWatchdog()

    var es = new EventSource('/stream')
    stream = es

    function heard() {
      reconnectAttempt = 0
      setReconnecting(false)
      resetSilenceWatchdog()
    }

    es.addEventListener('room', function (ev) {
      heard()
      var data = safeParseJson(ev.data)
      if (data) {
        renderer.setRoomInfo(data)
      }
    })

    es.addEventListener('state', function (ev) {
      heard()
      var data = safeParseJson(ev.data)
      if (data) {
        renderer.setView(data)
      }
    })

    es.addEventListener('beat', function () {
      heard()
    })

    es.addEventListener('scene', function (ev) {
      if (stream !== es) return
      heard()
      renderer.liveScene(safeParseJson(ev.data))
    })

    es.addEventListener('frame', function (ev) {
      if (stream !== es) return
      heard()
      renderer.liveFrame(safeParseJson(ev.data))
    })

    es.addEventListener('drawing', function (ev) {
      heard()
      var snap = safeParseJson(ev.data)
      if (snap) {
        renderer.applyDrawingSnapshot(snap)
      }
    })

    es.addEventListener('draw', function (ev) {
      heard()
      var batch = safeParseJson(ev.data)
      if (batch) {
        renderer.applyDrawingBatch(batch)
      }
    })

    es.addEventListener('clear', function (ev) {
      if (stream !== es) return
      heard()
      var cleared = safeParseJson(ev.data)
      renderer.applyDrawingClear(cleared && cleared.revision)
    })

    es.addEventListener('replaced', function () {
      if (stream !== es) return
      enterReplaced()
    })

    es.onerror = function () {
      if (stream !== es || replaced) return
      handleStreamDrop()
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !stream && !replaced) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      reconnectAttempt = 0
      openStream()
    }
  })

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('online', function () {
      if (!document.hidden && !stream && !replaced) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        reconnectAttempt = 0
        openStream()
      }
    })
  }

  renderer.render()
  openStream()
}(typeof window !== 'undefined' ? window : this))
