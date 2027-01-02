/* On the TV: the video of a game that the Mac draws (show.js, show-video.js). It asks for it as soon as the game is opened,
 * so that it runs long before anybody does. Until it does, a still of the same title lies over it. If it stands still in a
 * run the game's own canvas is back, until the video has been coming evenly for a while. Old-browser-safe style.
 *
 *   var video = HafaShowTv.open(parent, { ask(path, body) -> promise, delay() -> ms, ahead([round, step]) -> ms, changed(isShown) })
 *   video.cover(src)          the still that lies over it until it's shown, or null for the page behind it
 *   video.wait(round)         the title, and looking for a place: shown as soon as it has been coming evenly, however long that takes
 *   video.take(round)         a run begins: from its first picture on the video is shown, if it has been coming evenly, or else the canvas
 *   video.follow(round)       the result: whichever it is, it stays
 *   video.glass()             [round, step] of the picture on the screen, or null while there's something else
 *   video.isOff()             nobody draws for this TV: said once by changed(false), and then it never comes
 *   video.leave()             away, because what comes next isn't in it
 *
 * There are two lines, and whichever brings pictures has the video (show-video.js). Nothing new for a while is mostly a hole in the Wi-Fi. Nobody
 * is hit meanwhile, and the video stays as long as it pays to wait for it: the canvas doesn't hear of the game either until the hole is over.
 *
 * `ahead` is how much of the game this TV has heard of that isn't in that picture yet. So a video that goes on and shows the same
 * moment for too long stands still like any other, but not while the game itself does.
 */
(function (root, media) {
  'use strict'
  // How close behind the Mac the video is kept, in ms, and what's always kept in hand. Measured on the TV: evidence/p30.2g.
  var BEHIND_MS = 150
  var FLOOR_MS = 60
  var MOST_BEHIND_MS = 200 // After it ran dry, for a while. Further behind is no game any more: then it's the canvas.
  var CALM_MS = 4000
  var SETTINGS = { most: MOST_BEHIND_MS, calm: CALM_MS, fps: 60, behind: BEHIND_MS, floor: FLOOR_MS, pace: 2, start: 30, jump: 'on', steer: 'off', duration: 'live', group: 1, catch: 'rate', patience: 1000, resume: 80, brake: 50, way: 'brake' }
  var ASK_MS = 300
  var ASK_SOON_MS = 100 // While the title waits for it.
  var OPEN_MS = 8000
  var STEADY_MS = 1000 // It came evenly for this long before a count-in, which is 3 s long itself.
  var BACK_MS = 600 // And for this long after it was lost in a run.
  var TITLE_STEADY_MS = 400 // Over the title, where a still of the same is behind it and nobody runs for seconds.
  var EVEN_MS = 300 // Longer than this without a new picture: nobody is hit from here on.
  // And this long: the canvas. A hole of 1.5 s is over by then, and so is the second that a TV's player takes when it ran dry after all.
  var LOST_MS = 1800
  var LATE_MS = 1000 // A run begins, and there's no picture of it.
  var AGAIN_MS = 10000 // Lost again so soon after it was back: then it has to come evenly for twice as long as the last time,
  var MOST_STEADY_MS = 8000 // up to this.
  var DEAD_MS = 6000 // Nothing new for this long: other lines.
  var STOP_MS = 100 // The video's own clock lost more than this between two pictures: it really stood.
  var AHEAD_MS = 100 // The game went on by more than this, and the picture didn't.
  var SAY_MS = 1000
  var MOST_DELAY_MS = 400

  // What a demo says of the player (games/stage-plan.mjs): to find out on the real TV what its own can do.
  function settingsFor(way) {
    var mine = {}
    Object.keys(SETTINGS).forEach(function (key) { mine[key] = SETTINGS[key] })
    if (way) mine.way = way
    return mine
  }

  function open(parent, options) {
    var video = document.createElement('video')
    var line = null // { n, ways: [{ pc, control, data }], on: the one whose pictures came last, pipeline, began }
    var answered = 0
    var closed = false
    var isOff = false // This server draws no games.
    var timer = null
    var at = null // [round, step] of the newest picture that was on the screen.
    var id = 0
    var changedAt = 0
    var movedAt = 0 // When the game last went on in the picture, or had nowhere to go.
    var evenSince = null
    var taken = null // The round from whose first picture on it's shown.
    var takenAt = 0
    var waits = false // Something else is there that looks the same, so it may take its time.
    var isAway = false // The canvas plays this run, until the video has been coming evenly again.
    var losses = 0 // One soon after the other.
    var returnedAt = -Infinity
    var run = null // What's counted of the run that's on.
    var startMs = null // [offer, line, picture] of the newest line, in ms since this began: said once it's shown.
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
    var openedAt = now()
    function mark(i) { if (startMs && startMs[i] === undefined) startMs[i] = Math.round(now() - openedAt) }
    function say(body) { options.ask('said', body).catch(function () {}) }

    function drop() {
      if (!line) return
      var mine = line
      line = null
      if (mine.pipeline) mine.pipeline.close()
      mine.ways.forEach(function (way) { way.pc.close() })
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

    // The canvas is back, or what's behind the title.
    function back(word) {
      var wasShown = isShown, round = taken
      tell()
      if (wasShown) say({ round: round, lost: why() })
      if (!waits) { isAway = true; losses = now() - returnedAt < AGAIN_MS ? losses + 1 : 1 }
      isStill = false
      delay = null
      show(false)
      say({ round: round, word: wasShown ? word : 'none' })
    }

    // TV_LOST in games/show.mjs: how long there had been no new picture, and no new moment in it, and what the player had and waited for.
    function why() {
      var time = now(), has = line && line.pipeline ? line.pipeline.reserve() : { ms: 0, packet: 0, whole: 0, missing: 0, isPaused: false }, all = count()
      return [time - changedAt, time - movedAt, has.ms, has.packet, has.whole, has.missing, has.isPaused ? 1 : 0, all.asked, all.givenUp].map(Math.round)
    }

    // --- How a run went on this TV, in whole numbers for the log: TV_NUMBERS in games/show.mjs has their names ---

    function played() {
      var seen = video.getVideoPlaybackQuality && video.getVideoPlaybackQuality()
      return seen ? seen.totalVideoFrames - seen.droppedVideoFrames : 0
    }

    function count() { return line && line.pipeline ? line.pipeline.state() : { waits: 0, drops: 0, jumps: 0, faster: 0, asked: 0, givenUp: 0, longestGap: 0, brakes: 0, squeezed: 0 } }

    function share(list, part) {
      var sorted = list.slice().sort(function (a, b) { return a - b })
      return Math.max(0, Math.round(sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)] || 0))
    }

    // The page may miss a picture, because it looks at most once a turn, and the clock of a TV's player may go in steps. What the
    // player has counted and how far its clock went are what people saw.
    function begin() { run = { from: null, head: 0, stops: 0, stopMost: 0, counted: null, since: 0, pictures: 0, gaps: [], delays: [], turns: [], turnAt: null, before: count() } }

    function tell() {
      var mine = run
      run = null
      if (!mine || mine.from === null || mine.pictures < 30) return
      var after = count(), most = Math.max.apply(null, mine.gaps)
      function since(key) { return Math.max(0, after[key] - mine.before[key]) }
      say({ round: taken, run: [mine.from, mine.pictures, Math.round(10000 * mine.gaps.length / (changedAt - mine.since)),
        share(mine.gaps, 0.5), share(mine.gaps, 0.95), Math.round(most), share(mine.delays, 0.5), share(mine.delays, 0.95), share(mine.delays, 1),
        since('waits'), since('drops'), since('jumps'), since('faster'), share(mine.turns, 0.5), share(mine.turns, 0.95), share(mine.turns, 1),
        Math.round(10000 * Math.max(0, played() - mine.counted) / Math.max(1, now() - mine.since)), mine.stops, Math.round(mine.stopMost), since('asked'), since('givenUp'), Math.round(after.longestGap), since('brakes'), since('squeezed')] })
    }

    // TV_STOOD in games/show.mjs: nothing new for so long, how long of that nothing came, and how long after that there was a new picture again.
    function tellStood(ms) {
      var has = line.pipeline.reserve(), came = has.back < ms, here = ms + EVEN_MS // It ran dry or was told to wait at most so long ago, or that was another time.
      if (taken !== null && !waits) say({ round: taken, stood: [ms, came ? has.silent : 0, came ? has.back : ms, has.dry < here ? 1 : 0, has.braked < here ? 1 : 0, isShown ? 1 : 0].map(Math.round) })
    }

    function look() {
      if (!line || !line.pipeline || !line.isPlaying) return
      var seen = line.pipeline.timing(video.currentTime, now(), null, true)
      if (!seen || seen.id === null || seen.id === id) return
      if (seen.id > id) {
        id = seen.id
        if (!at || at[0] !== seen.moment[0] || at[1] !== seen.moment[1]) movedAt = now()
        at = seen.moment
        mark(2)
        if (run && isShown && at[0] === taken) {
          if (run.from === null) { run.from = Math.round(at[1]); run.since = now(); run.counted = played() }
          else {
            var gap = now() - changedAt, stood = gap - (video.currentTime - run.head) * 1000
            run.gaps.push(gap)
            if (stood > STOP_MS) run.stops++
            run.stopMost = Math.max(run.stopMost, stood)
          }
          run.head = video.currentTime
          run.pictures++
        }
      }
      if (now() - changedAt > EVEN_MS) { if (evenSince !== null || at) tellStood(now() - changedAt); evenSince = now() }
      if (evenSince === null) evenSince = now()
      changedAt = now()
    }

    function goneBy() { return now() - Math.min(changedAt, movedAt) }
    function isEven(ms) { return evenSince !== null && now() - evenSince >= ms && goneBy() < EVEN_MS }

    function appear() {
      if (isShown || !at || at[0] < taken || (waits && !isEven(TITLE_STEADY_MS))) return
      shown()
    }

    function shown() {
      show(true)
      if (startMs && startMs.length === 3) say({ round: taken, start: startMs.concat(Math.round(now() - openedAt)) })
      startMs = null
      say({ round: taken, word: 'shown' })
    }

    // In the middle of a run: the line was only slow, or there's a new one.
    function again(time) {
      if (!at || at[0] !== taken || !isEven(Math.min(MOST_STEADY_MS, BACK_MS * Math.pow(2, losses - 1)))) return
      isAway = false
      returnedAt = time
      takenAt = time
      saidAt = 0
      begin()
      shown()
      say({ round: taken, still: false }) // They have to find their way in it first.
    }

    function watch() {
      look()
      var time = now()
      if (!at || options.ahead(at) <= AHEAD_MS) movedAt = time
      if (goneBy() > EVEN_MS) evenSince = null
      if (line && !line.pipeline && time - line.began > OPEN_MS) drop()
      if (taken === null) return
      if (!isShown && at && time - changedAt > DEAD_MS) { drop(); return }
      if (waits && !isShown) { appear(); return }
      if (isAway) { again(time); return }
      var stands = Math.min(goneBy(), time - takenAt)
      if (!line || stands > LOST_MS) { back(line ? 'still' : 'gone'); return }
      if (!isShown) {
        if (time - takenAt > LATE_MS) back('late')
        return
      }
      if (waits) return // Nobody runs yet, so it's nothing to the game.
      var still = stands > EVEN_MS
      if (still !== isStill) {
        isStill = still
        say({ round: taken, still: still })
      }
      var behind = Math.max(0, options.delay())
      if (run && run.from !== null && !still) run.delays.push(behind)
      if (still || time - saidAt < SAY_MS) return
      saidAt = time
      behind = Math.min(MOST_DELAY_MS, behind)
      delay = delay === null ? behind : delay + (behind - delay) * 0.3
      say({ round: taken, delay: Math.round(delay) })
    }

    function answer(offer) {
      var mine = line = { n: offer.n, ways: [], on: null, pipeline: null, isPlaying: false, began: now() }
      answered = offer.n
      startMs = [Math.round(now() - openedAt)]
      function gone() { if (line === mine) { if (taken !== null && !isAway) back('gone'); drop() } }
      // What the player wants goes to whom it has the pictures from.
      var control = {
        get readyState() { return mine.on.control.readyState },
        get bufferedAmount() { return mine.on.control.bufferedAmount },
        send: function (words) { mine.on.control.send(words) }
      }

      function begin(way) {
        if (line !== mine || way.isOpen || !way.data || !way.control || way.control.readyState !== 'open' || way.data.readyState !== 'open') return
        way.isOpen = true
        way.control.onmessage = function (ev) { if (ev.data === '["there"]' && way.control.readyState === 'open') way.control.send('["here"]') }
        if (!mine.pipeline) {
          mark(1)
          mine.on = way
          mine.pipeline = media.open(video, control, gone, settingsFor(offer.player))
        }
        way.data.binaryType = 'arraybuffer'
        way.data.onmessage = function (ev) {
          if (line !== mine) return
          mine.on = way
          mine.pipeline.part(ev.data)
        }
      }

      // One of the two has ended. The video may go on over the other.
      function ended(way) {
        way.isOver = true
        way.isOpen = false
        if (mine.pipeline ? !mine.ways.some(function (one) { return one.isOpen }) : mine.ways.every(function (one) { return one.isOver })) gone()
      }

      // Gives a promise of the words for the other side, or of nothing.
      function connect(sdp) {
        var pc = new RTCPeerConnection({ iceServers: [] })
        var way = { pc: pc, control: null, data: null, isOpen: false, isOver: false }
        mine.ways.push(way)
        pc.ondatachannel = function (ev) {
          if (ev.channel.label === 'video') way.data = ev.channel
          else if (ev.channel.label === 'stage') way.control = ev.channel
          else { ev.channel.close(); return }
          ev.channel.onopen = function () { begin(way) }
          ev.channel.onclose = function () { ended(way) }
          begin(way)
        }
        return pc.setRemoteDescription({ type: 'offer', sdp: sdp }).then(function () {
          return pc.createAnswer()
        }).then(function (described) {
          return new Promise(function (resolve, reject) {
            pc.onicegatheringstatechange = function () { if (pc.iceGatheringState === 'complete') resolve() }
            pc.setLocalDescription(described).then(function () { if (pc.iceGatheringState === 'complete') resolve() }, reject)
          })
        }).then(function () { return pc.localDescription.sdp })
      }

      Promise.all([offer.sdp, offer.spare].filter(Boolean).map(connect)).then(function (sdps) {
        if (line !== mine) return
        var body = { n: offer.n, sdp: sdps[0] }
        if (sdps[1]) body.spare = sdps[1]
        return options.ask('answer', body)
      }).catch(gone)
    }

    video.addEventListener('playing', function () { if (line) line.isPlaying = true })

    function ask() {
      timer = null
      if (closed) return
      var soon = waits && !isShown ? ASK_SOON_MS : ASK_MS
      if (line) { timer = setTimeout(ask, ASK_MS); return }
      options.ask('offer').then(function (reply) {
        if (closed) return
        if (reply.off) { isOff = true; options.changed(false); return }
        if (!line && typeof reply.sdp === 'string' && reply.n !== answered) {
          try { answer(reply) } catch (_) { drop(); return } // This browser can't.
        }
        timer = setTimeout(ask, soon)
      }, function () { if (!closed) timer = setTimeout(ask, ASK_MS * 5) })
    }

    var watching = setInterval(watch, 50)
    ask()
    return {
      cover: function (src) { curtain.style.background = src ? '#25163a url("' + src + '") center / contain no-repeat' : '' },
      wait: function (round) {
        tell()
        if (taken !== round) takenAt = now()
        taken = round
        waits = true
        isStill = isAway = false
      },
      take: function (round) {
        tell()
        waits = isAway = false
        losses = 0
        returnedAt = -Infinity
        taken = round
        if (!isShown && !isEven(STEADY_MS)) { back('none'); return }
        takenAt = now()
        begin()
      },
      follow: function (round) {
        tell()
        if (isAway) taken = null
        isAway = false
        if (taken === null) return
        taken = round
        takenAt = now()
      },
      glass: function () {
        if (taken === null || isAway || (waits && !isShown)) return null
        look()
        var time = now()
        if (run && isShown) {
          if (run.turnAt !== null) run.turns.push(time - run.turnAt)
          run.turnAt = time
        }
        if (!at) return [0, 0]
        appear()
        return at
      },
      leave: function () {
        tell()
        taken = null
        waits = isStill = isAway = false
        delay = null
        show(false)
      },
      isShown: function () { return isShown },
      isOff: function () { return isOff },
      // For a test and the log: how the player does.
      state: function () { return { id: id, at: at, isShown: isShown, isEven: isEven(STEADY_MS), head: video.currentTime, line: line && line.pipeline ? line.pipeline.state() : null } },
      close: function () {
        tell()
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
