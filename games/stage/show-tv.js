/* On the TV: the video of a game that the Mac draws (show.js, show-video.js). It asks for it as soon as the game is opened,
 * under the title, so that it runs long before anybody does. From a count-in on it's what people see, in place of the game's
 * canvas, and if it stands still the canvas is back. Old-browser-safe style.
 *
 *   var video = HafaShowTv.open(parent, { ask(path, body) -> promise, delay() -> ms, changed(isShown) })
 *   video.take(round)   a round begins: from its first picture on the video is shown, if it has been coming evenly
 *   video.glass()       [round, step] of the picture on the screen, or null while the game's own canvas is there
 *   video.leave()       back to the canvas, because what comes next isn't a run
 */
(function (root, media) {
  'use strict'
  // How close behind the Mac the video is kept, in ms, and what's always kept in hand. Measured on the TV: evidence/p30.2g.
  var BEHIND_MS = 150
  var FLOOR_MS = 60
  var MOST_BEHIND_MS = 300 // After it ran dry, for a while. Further behind is no game any more: then it's the canvas.
  var CALM_MS = 4000
  var SETTINGS = { most: MOST_BEHIND_MS, calm: CALM_MS, fps: 60, behind: BEHIND_MS, floor: FLOOR_MS, pace: 2, start: 30, jump: 'on', steer: 'off', duration: 'live', group: 1, catch: 'rate' }
  var ASK_MS = 300
  var OPEN_MS = 8000
  var STEADY_MS = 1000 // It came evenly for this long before a count-in, which is 3 s long itself.
  var EVEN_MS = 300 // Longer than this without a new picture: nobody is hit from here on.
  var LOST_MS = 1000 // And this long: the canvas.
  var SAY_MS = 1000
  var MOST_DELAY_MS = 400

  function open(parent, options) {
    var video = document.createElement('video')
    var line = null // { n, pc, control, pipeline, began }
    var answered = 0
    var closed = false
    var timer = null
    var at = null // [round, step] of the newest picture that was on the screen.
    var id = 0
    var changedAt = 0
    var evenSince = null
    var taken = null // The round from whose first picture on it's shown.
    var takenAt = 0
    var isShown = false
    var isStill = false
    var saidAt = 0
    var delay = null
    video.muted = true
    video.setAttribute('playsinline', '')
    video.className = 'show-video'
    // It plays long before it's shown, and a hidden video may stop. So something lies over it until then: what's behind it on the page.
    var curtain = document.createElement('div')
    curtain.className = 'show-curtain'
    var place = { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%' }
    Object.keys(place).forEach(function (key) { video.style[key] = curtain.style[key] = place[key] })
    video.style.objectFit = 'contain'
    video.style.background = '#000'
    parent.insertBefore(curtain, parent.firstChild)
    parent.insertBefore(video, curtain)

    function now() { return performance.now() }
    function say(body) { options.ask('said', body).catch(function () {}) }

    function drop() {
      if (!line) return
      var mine = line
      line = null
      if (mine.pipeline) mine.pipeline.close()
      mine.pc.close()
      at = null
      id = 0
      evenSince = null
    }

    function show(yes) {
      if (isShown === yes) return
      isShown = yes
      curtain.style.display = yes ? 'none' : ''
      options.changed(yes)
    }

    // The canvas is back. Once in a run: only the next count-in can take the video again.
    function back(word) {
      var wasShown = isShown, round = taken
      taken = null
      isStill = false
      delay = null
      show(false)
      say({ round: round, word: wasShown ? word : 'none' })
    }

    function look() {
      if (!line || !line.pipeline || !line.isPlaying) return
      var seen = line.pipeline.timing(video.currentTime, now(), null, true)
      if (!seen || seen.id === null || seen.id === id) return
      if (seen.id > id) {
        id = seen.id
        at = seen.moment
      }
      if (evenSince === null || now() - changedAt > EVEN_MS) evenSince = now()
      changedAt = now()
    }

    function isEven() { return evenSince !== null && now() - evenSince >= STEADY_MS && now() - changedAt < EVEN_MS }

    function watch() {
      look()
      var time = now()
      if (line && !line.pipeline && time - line.began > OPEN_MS) drop()
      if (taken === null) return
      if (!line || time - Math.max(changedAt, takenAt) > LOST_MS) { back(line ? 'still' : 'gone'); drop(); return }
      if (!isShown) {
        if (time - takenAt > LOST_MS) back('late')
        return
      }
      var still = time - changedAt > EVEN_MS
      if (still !== isStill) {
        isStill = still
        say({ round: taken, still: still })
      }
      if (still || time - saidAt < SAY_MS) return
      saidAt = time
      var behind = Math.max(0, Math.min(MOST_DELAY_MS, options.delay()))
      delay = delay === null ? behind : delay + (behind - delay) * 0.3
      say({ round: taken, delay: Math.round(delay) })
    }

    function answer(offer) {
      var pc = new RTCPeerConnection({ iceServers: [] })
      var mine = line = { n: offer.n, pc: pc, control: null, data: null, pipeline: null, isPlaying: false, began: now() }
      answered = offer.n
      function gone() { if (line === mine) { if (taken !== null) back('gone'); drop() } }
      function begin() {
        if (line !== mine || mine.pipeline || !mine.data || !mine.control || mine.control.readyState !== 'open') return
        mine.data.binaryType = 'arraybuffer'
        mine.pipeline = media.open(video, mine.control, gone, SETTINGS)
        mine.data.onmessage = function (ev) { if (line === mine) mine.pipeline.part(ev.data) }
      }
      pc.ondatachannel = function (ev) {
        if (ev.channel.label === 'video') mine.data = ev.channel
        else if (ev.channel.label === 'stage') mine.control = ev.channel
        else { ev.channel.close(); return }
        ev.channel.onopen = begin
        ev.channel.onclose = gone
        begin()
      }
      pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp }).then(function () {
        return pc.createAnswer()
      }).then(function (described) {
        return new Promise(function (resolve, reject) {
          pc.onicegatheringstatechange = function () { if (pc.iceGatheringState === 'complete') resolve() }
          pc.setLocalDescription(described).then(function () { if (pc.iceGatheringState === 'complete') resolve() }, reject)
        })
      }).then(function () {
        if (line === mine) return options.ask('answer', { n: offer.n, sdp: pc.localDescription.sdp })
      }).catch(gone)
    }

    video.addEventListener('playing', function () { if (line) line.isPlaying = true })

    function ask() {
      timer = null
      if (closed) return
      if (line) { timer = setTimeout(ask, ASK_MS); return }
      options.ask('offer').then(function (reply) {
        if (closed || reply.off) return // This server draws no games.
        if (!line && typeof reply.sdp === 'string' && reply.n !== answered) {
          try { answer(reply) } catch (_) { drop(); return } // This browser can't.
        }
        timer = setTimeout(ask, ASK_MS)
      }, function () { if (!closed) timer = setTimeout(ask, ASK_MS * 5) })
    }

    var watching = setInterval(watch, 50)
    ask()
    return {
      take: function (round) {
        if (taken !== null) return
        if (!isEven()) { say({ round: round, word: 'none' }); return }
        taken = round
        takenAt = now()
      },
      glass: function () {
        if (taken === null) return null
        look()
        if (!at) return [0, 0]
        if (!isShown && at[0] >= taken) {
          show(true)
          say({ round: taken, word: 'shown' })
        }
        return at
      },
      leave: function () {
        taken = null
        isStill = false
        delay = null
        show(false)
      },
      isShown: function () { return isShown },
      // For a test and the log: how the player does.
      state: function () { return { id: id, at: at, isShown: isShown, isEven: isEven(), head: video.currentTime, line: line && line.pipeline ? line.pipeline.state() : null } },
      close: function () {
        closed = true
        clearTimeout(timer)
        clearInterval(watching)
        drop()
        if (video.parentNode) video.parentNode.removeChild(video)
        if (curtain.parentNode) curtain.parentNode.removeChild(curtain)
      }
    }
  }

  root.HafaShowTv = { open: open, BEHIND_MS: BEHIND_MS }
}(window, window.HafaStageMedia))
