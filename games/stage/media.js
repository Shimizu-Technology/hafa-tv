/* Video data messages and the ES5 media-element receiver. */
(function (root, wire, catchUp) {
  'use strict'
  // id, frame id (4 bytes each), index, count, size of the init part (2), size (4), codec (4), and the moment of the game
  // in the picture: its round (4) and its step (4, in hundredths). The measuring has none, and sends zeros. Last, how many pictures'
  // time it stands (1): a picture that came late fills the hole before it, so the next one's id is that much higher. And the turn (1): with
  // a new one, nothing that was sent before matters any more, and it begins with a whole picture.
  var HEADER = 30
  var MOST_LONG = 30
  var CHUNK = 12000
  var MAX_PIECE = 256000
  var MAX_WAITING = 512000 // Of what was sent before and hasn't left yet.
  var MAX_PENDING = 16
  var KEPT_PENDING = 120 // Where nothing is given up, all that comes meanwhile waits for it: two seconds.
  var TICKS = 90000 // mp4.js counts a second like this.
  var BEGIN_AT = 60, STANDS_AT = 84 // And has written here when a picture begins and how long it stands.
  // A TV's player that ran dry waits for a whole second of video before it goes on (evidence/p30.10), and while it still has some, it goes on at once.
  var SECOND_MS = 1100
  var SLOW_START_MS = 800 // It began with more than this, and was told to with less: it's one of those.
  var CROWD_MS = 120 // So much more than it should have: what comes now is shortened.
  var STEP_MS = 200 // The clock of a TV's player goes in steps up to this long.

  function send(channel, id, frameId, media, init, codec, moment, long, turn) {
    var initSize = init ? init.length : 0
    var size = media.length + initSize
    if (size > MAX_PIECE || channel.readyState !== 'open' || channel.bufferedAmount + size > MAX_WAITING) return false
    var count = Math.ceil(size / CHUNK)
    for (var i = 0; i < count; i++) {
      var start = i * CHUNK, end = Math.min(size, start + CHUNK)
      var packet = new Uint8Array(HEADER + end - start)
      var head = new DataView(packet.buffer)
      head.setUint32(0, id)
      head.setUint32(4, frameId)
      head.setUint8(8, i)
      head.setUint8(9, count)
      head.setUint16(10, initSize)
      head.setUint32(12, size)
      head.setUint32(16, codec)
      if (moment) {
        head.setUint32(20, moment[0])
        head.setUint32(24, Math.round(moment[1] * 100))
      }
      head.setUint8(28, long || 1)
      head.setUint8(29, turn || 0)
      if (start < initSize) packet.set(init.subarray(start, end), HEADER)
      if (end > initSize) {
        packet.set(media.subarray(Math.max(0, start - initSize), end - initSize), HEADER + Math.max(0, initSize - start))
      }
      channel.send(packet.buffer)
    }
    return true
  }

  function pieceHeader(packet) {
    if (!(packet instanceof ArrayBuffer) || packet.byteLength <= HEADER || packet.byteLength > HEADER + CHUNK) return null
    var head = new DataView(packet)
    var id = head.getUint32(0), frameId = head.getUint32(4), index = head.getUint8(8), count = head.getUint8(9)
    var init = head.getUint16(10), total = head.getUint32(12), codec = head.getUint32(16), long = head.getUint8(28)
    if (!id || id > frameId || !total || total > MAX_PIECE || init > 4096 || init >= total ||
        !long || long > MOST_LONG || index >= count || count !== Math.ceil(total / CHUNK) ||
        packet.byteLength !== HEADER + Math.min(CHUNK, total - index * CHUNK) ||
        (codec >>> 16) !== 0x42 && (codec >>> 16) !== 0x64) return null
    return { id: id, frameId: frameId, index: index, count: count, init: init, total: total, codec: codec, long: long, turn: head.getUint8(29),
      moment: [head.getUint32(20), head.getUint32(24) / 100] }
  }

  function open(video, control, fail, settings) {
    settings = settings || { fps: 60, behind: 40, start: 1, jump: 'on', steer: 'on', duration: 'live', group: 1 }
    if (!root.MediaSource) throw new Error('no media source')
    var source = new MediaSource()
    var url = URL.createObjectURL(source)
    var pieces = {}, marks = [], pending = 0, newest = 0, next = 0, buffer, codec, closed = false, initialized = false
    var requestAt = -Infinity, gapAt = null, seekAt = null, reset = 0, jumps = 0, failSent = false
    var fps = settings.fps, walking = settings.walk === 'on'
    var target = walking ? wire.walkTargets[0] : settings.behind
    var method = settings.catch === 'prefill' ? 'rate' : settings.catch
    // For a game: the line brings everything in the end, so a piece that's missing is waited for this long, and not given up for a big one.
    var patience = settings.patience || 0
    // And its video has a clock of its own. What comes is put right behind what's there, and stands as long as is good for the delay. So nothing has
    // to be jumped over, which costs a TV's player the same second. `spans`: which picture is at what time of it.
    var isGame = patience > 0, way = settings.way || 'brake', brakeAt = way === 'brake' ? settings.brake || 0 : 0
    var spans = [], end = 0, turn = 0, isSlow = false, isThirsty = false, brakes = 0, squeezed = 0, silentAt = null, backAt = null, dryAt = -Infinity, brakedAt = -Infinity
    var seenHead = null, seenHeadAt = null, guarding = null // `seenHeadAt`: when its clock last moved. null: it hasn't since it was told to play.
    var pendingLimit = patience ? KEPT_PENDING : settings.catch === 'prefill' ? fps + MAX_PENDING : MAX_PENDING
    var cameAt = null, wholeAt = null, asked = 0, givenUp = 0, longestGap = 0 // For the log.
    var lastJumpAt = -Infinity, keyAt = -Infinity, usedKey = -Infinity, keys = []
    var seekLimit = Math.min(1500, Math.max(80, target + 40)), rateChanges = 0
    var appended = 0, appendAt = null, presented = false, play = 'idle', walkStep = 0
    var stepSeek = method === 'jump' && settings.jump === 'on'
    var reacquire = false, refilling = false, recoveryTarget = null, fastDrops = null, fastBase = null
    var startPictures = walking ? Math.max(settings.start, Math.ceil(target * fps / 1000)) : settings.start

    var motion = catchUp.meter()
    var pacing = method === 'rate' || settings.steer === 'on'
    var controller = pacing && catchUp.create(video, {
      target: target, floor: settings.floor || Math.min(35, target), pace: settings.pace || 2,
      slack: Math.max(20, 2000 / fps), onRate: onRate,
      calm: settings.calm, most: settings.most // For a game: no further behind than `most`, and nearer again after `calm` ms without a stop.
    }, {
      now: function () { return performance.now() },
      setTimeout: function (fn, delay) { return setTimeout(fn, delay) },
      clearTimeout: function (timer) { clearTimeout(timer) }
    })

    function quality() {
      return video.getVideoPlaybackQuality && video.getVideoPlaybackQuality()
    }

    function dropped() {
      var q = quality()
      return q && typeof q.droppedVideoFrames === 'number' ? q.droppedVideoFrames : null
    }

    function onRate(rate) {
      var drops = dropped()
      if (fastBase !== null && drops !== null) fastDrops = (fastDrops || 0) + Math.max(0, drops - fastBase)
      fastBase = rate > 1 ? drops : null
      rateChanges++
      if (rate > 1) faster++
      guard()
    }

    // --- The clock of a game's video ---

    function goOn() {
      seenHeadAt = null
      Promise.resolve(video.play()).catch(function () { play = 'refused' })
    }

    // Where it is now. Between two steps of its clock it goes on all the same.
    function headNow() {
      var at = performance.now(), head = video.currentTime
      if (head !== seenHead) {
        if (seenHead !== null && seenHeadAt === null && head > seenHead && !isSlow && brakes === 0 && waits === 0 && settings.start * 1000 / fps < SLOW_START_MS) isSlow = (end / TICKS - head) * 1000 > SLOW_START_MS
        seenHeadAt = seenHead === null || head < seenHead ? null : at
        seenHead = head
      }
      if (seenHeadAt === null || refilling || video.paused) return head
      return head + Math.min(STEP_MS, at - seenHeadAt) * (video.playbackRate || 1) / 1000
    }
    function leftMs() { return (end / TICKS - headNow()) * 1000 }

    // How long the next picture stands, in TICKS.
    function stands(head, n) {
      var frame = TICKS / fps, own = head.long * frame, left = leftMs()
      if (!presented || way === 'wait') return own
      if (isThirsty) { // One picture, and it's the newest there is, in place of a second of old ones.
        isThirsty = false
        return Math.max(own, Math.round((SECOND_MS - left) * TICKS / 1000))
      }
      // It stands for others too, for which there was no time. But only as far as there's nothing else to show.
      if (head.long > 1) return Math.min(own, Math.max(frame, Math.round((target + 1000 / fps - left) * TICKS / 1000)))
      if (left + (newest - n) * 1000 / fps <= target + CROWD_MS || video.playbackRate > 1) return own // Twice as fast is what a TV was seen to do.
      squeezed++
      return frame / 2
    }

    // Before it runs dry it's told to wait, and then it goes on with the next picture that comes.
    function guard() {
      clearTimeout(guarding)
      if (!isGame || !brakeAt || closed || !presented || refilling || video.paused || video.seeking || play === 'idle') return
      var rate = video.playbackRate || 1, left = leftMs() - (rate > 1 ? settings.floor + 2000 / fps : brakeAt)
      if (left > 0) { guarding = setTimeout(guard, Math.max(4, left / rate)); return }
      if (rate > 1 && controller && controller.slower()) return // onRate looks again.
      if (seenHeadAt === null) { guarding = setTimeout(guard, 35); return } // It hasn't begun again yet.
      if (!controller || !controller.rest()) return
      brakes++
      brakedAt = performance.now()
      hold(settings.resume)
    }

    function hold(until) {
      recoveryTarget = until
      refilling = true
      video.pause()
    }

    function pair(samples) {
      var values = wire.bounds(samples)
      return values && [values[0], values[2]]
    }

    function heldRows() {
      if (!controller) return []
      return controller.status().map(function (row) {
        return row.map(function (value) { return value === null ? null : Math.round(value) })
      })
    }

    function report(waits) {
      var current = dropped()
      wire.send(control, ['playback', jumps, seekLimit, rateChanges,
        fastBase !== null && current !== null ? (fastDrops || 0) + Math.max(0, current - fastBase) : fastDrops])
      var stat = motion.status()
      wire.send(control, ['meter', stat.motion, stat.total, stat.drops, waits, stat.freezes, stat.worst, stat.worstAt,
        pair(stat.counterSteps), pair(stat.timeSteps), wire.bounds(stat.gaps.slice()),
        heldRows(), performance.now()])
      return stat.motion
    }

    function sample() {
      if (!presented || video.seeking || (refilling && recoveryTarget === null)) return
      var at = performance.now()
      motion.sample(at, video.currentTime, newest, quality())
      if (!controller || refilling || video.paused || !buffer || !buffer.buffered.length) return
      var ranges = buffer.buffered
      var head = video.currentTime
      var buffered = 0
      for (var i = ranges.length - 1; i >= 0; i--) {
        if (ranges.start(i) <= head + 0.002 && ranges.end(i) >= head) {
          buffered = (ranges.end(i) - head) * 1000
          break
        }
      }
      if (isGame) { buffered = leftMs(); head = (newest + 1 - next) / fps + buffered / 1000 }
      try { controller.observe(isGame ? head * 1000 : (newest / fps - head) * 1000, buffered) }
      catch (_) { problem() }
    }

    var waits = 0, faster = 0
    function waiting() {
      if (!presented || refilling || video.seeking) return
      waits++
      dryAt = performance.now()
      isThirsty = isGame && isSlow && way !== 'wait'
      motion.waiting(performance.now())
      var higher = controller ? controller.waiting() : undefined
      if (higher !== undefined) hold(Math.min(higher, settings.resume || Infinity))
    }

    function playing() {
      motion.playing()
      if (controller) controller.playing()
    }

    function problem() {
      if (closed || failSent) return
      failSent = true
      fail()
    }

    function askKey(now) {
      if (now - requestAt < 120) return
      requestAt = now
      asked++
      wire.send(control, ['key'])
    }

    function discard(id) {
      delete pieces[id]
      pending--
    }

    function part(packet) {
      if (closed || failSent) return
      var h = pieceHeader(packet)
      if (!h || h.id < next) return
      var came = performance.now()
      if (cameAt !== null && came - cameAt > STEP_MS) { silentAt = cameAt; backAt = came }
      cameAt = came
      if (!pieces[h.id]) {
        if (pending >= pendingLimit) discard(Math.min.apply(null, Object.keys(pieces)))
        pieces[h.id] = { head: h, data: new Uint8Array(h.total), chunks: [], left: h.count }
        pending++
      }
      var p = pieces[h.id], first = p.head
      if (first.total !== h.total || first.init !== h.init || first.codec !== h.codec ||
          first.frameId !== h.frameId || first.long !== h.long || first.turn !== h.turn || p.chunks[h.index]) return
      p.data.set(new Uint8Array(packet, HEADER), h.index * CHUNK)
      p.chunks[h.index] = true
      if (--p.left === 0) {
        p.received = wholeAt = cameAt
        newest = Math.max(newest, h.id + h.long - 1)
        if (isGame && h.turn !== turn && h.init) {
          turn = h.turn
          next = h.id
          gapAt = null
          Object.keys(pieces).forEach(function (id) { if (Number(id) < next) discard(id) })
        }
      }
      drain()
    }

    function drain() {
      if (closed || failSent || source.readyState !== 'open' || (buffer && buffer.updating)) return
      var now = performance.now()
      var n = next
      if (!n || !pieces[n] || pieces[n].left) {
        if (n && newest < n + 2 && gapAt === null) return
        if (n && gapAt === null) gapAt = now
        // Give UDP chunks a short window to arrive out of order before abandoning the GOP.
        if (n) longestGap = Math.max(longestGap, now - gapAt)
        if (n && (patience ? now - gapAt < patience : now - gapAt < 40 && newest < n + 4)) return
        if (n) givenUp++
        n = 0
        Object.keys(pieces).forEach(function (id) {
          var item = pieces[id]
          if (item.head.init && !item.left) n = Math.max(n, Number(id))
        })
        if (!n) { askKey(now); return }
        Object.keys(pieces).forEach(function (id) { if (Number(id) < n) discard(id) })
      }
      gapAt = null
      var piece = pieces[n], head = piece.head
      var batch = [], size = 0, pictures = settings.group === 1 ? head.long : 1 // Only the measuring groups, and there each is one.
      for (var id = n; id < n + settings.group; id++) {
        var item = pieces[id]
        if (!item || item.left) break
        var bytes = id === n && !initialized ? item.data : item.data.subarray(item.head.init)
        size += bytes.length
        batch.push(bytes)
      }
      if (batch.length < settings.group && newest < n + settings.group + 2) return
      try {
        if (!buffer) {
          codec = head.codec
          var format = 'video/mp4; codecs="avc1.' + ('000000' + codec.toString(16)).slice(-6) + '"'
          if (!head.init || !MediaSource.isTypeSupported(format)) return problem()
          buffer = source.addSourceBuffer(format)
          buffer.addEventListener('updateend', updated)
          buffer.addEventListener('error', problem)
        }
        if (head.codec !== codec) return problem()
        var payload = batch[0], from = end
        if (isGame) {
          var long = stands(head, n), box = new DataView(payload.buffer, payload.byteOffset + (initialized ? 0 : head.init))
          box.setUint32(BEGIN_AT, end)
          box.setUint32(STANDS_AT, long)
          end += long
        }
        if (batch.length > 1) {
          payload = new Uint8Array(size)
          var offset = 0
          batch.forEach(function (bytes) { payload.set(bytes, offset); offset += bytes.length })
        }
        var at = performance.now()
        if (appendAt === null) appendAt = at
        for (var k = n; k < n + batch.length; k++) {
          var queued = pieces[k]
          if (isGame) {
            spans.push({ from: from / TICKS, mark: { id: k, frameId: queued.head.frameId, at: at, received: queued.received, moment: queued.head.moment } })
            if (spans.length > 600) spans.shift()
          } else for (var m = k; m < k + pictures; m++) marks[m % 512] = { id: m, frameId: queued.head.frameId, at: at, received: queued.received, moment: queued.head.moment }
          if (queued.head.init) {
            keyAt = isGame ? from / TICKS : (k - 1) / fps
            keys.push(keyAt)
            if (keys.length > 20) keys.shift()
          }
        }
        buffer.appendBuffer(payload)
        for (var drop = n; drop < n + batch.length; drop++) discard(drop)
        appended += batch.length * pictures
        next = n + batch.length * pictures
      } catch (_) { problem() }
    }

    // Whatever is thrown away takes along all that's made from it, up to the next whole picture. So only up to just before one.
    function keyBefore(time) {
      for (var i = keys.length - 1; i >= 0; i--) if (keys[i] <= time) return keys[i] - 0.004
      return 0
    }

    // In ms: what's there to play, how long ago anything came and a whole piece of it, and how long it has been waiting for one that's missing.
    function reserve() {
      var ranges = buffer && buffer.buffered, last = ranges ? ranges.length - 1 : -1, at = performance.now()
      function since(time) { return time === null ? 0 : Math.max(0, at - time) }
      return { ms: last < 0 ? 0 : Math.max(0, (ranges.end(last) - video.currentTime) * 1000), packet: since(cameAt), whole: since(wholeAt), missing: since(gapAt), isPaused: refilling,
        silent: silentAt === null ? 0 : backAt - silentAt, back: backAt === null ? Infinity : at - backAt, dry: at - dryAt, braked: at - brakedAt }
    }

    function updated() {
      if (closed || failSent || !buffer || buffer.updating) return
      try {
        if (!initialized) {
          initialized = true
          source.duration = settings.duration === 'live' ? Infinity : 120
        }
        var ranges = buffer.buffered
        if (ranges.length) {
          var last = ranges.length - 1
          var start = ranges.start(last), end = ranges.end(last)
          var head = video.currentTime, behind = (end - head) * 1000
          if (play === 'idle' && appended >= startPictures && end - start >= (startPictures - 0.5) / fps) {
            if (settings.jump === 'on' && head + 0.002 < start) video.currentTime = start
            play = 'pending'
            Promise.resolve(video.play()).then(function () { play = 'accepted' }, function () { play = 'refused' })
          }
          // Pieces were lost, and it goes on from a fresh picture after the hole. Nothing plays over a hole by itself.
          if (presented && method === 'rate' && head + 0.002 < start && !video.seeking && (end - start) * 1000 >= target) {
            jumps++
            recoveryTarget = null
            refilling = false
            video.currentTime = start
            Promise.resolve(video.play()).catch(function () { play = 'refused' })
          }
          var tolerance = wire.targetSlop ? wire.targetSlop(target, fps) : 1000 / fps
          if (recoveryTarget !== null && start <= head + 0.002 && behind >= recoveryTarget) {
            recoveryTarget = null
            refilling = false
            goOn()
          }
          if (recoveryTarget === null && presented && reacquire && behind < target - tolerance && !refilling) {
            refilling = true
            video.pause()
          } else if (recoveryTarget === null && reacquire && behind >= target - tolerance) {
            reacquire = false
            if (refilling) {
              refilling = false
              Promise.resolve(video.play()).catch(function () { play = 'refused' })
            }
          }
          if (presented && !method && stepSeek && !video.seeking && seekAt === null) {
            stepSeek = false
            var stepAt = Math.max(start, end - target / 1000)
            if (stepAt > head + 0.002) {
              seekAt = performance.now()
              jumps++
              video.currentTime = stepAt
            }
          }
          if (presented && method === 'jump' && stepSeek && !video.seeking && seekAt === null) {
            if (behind <= target + tolerance) stepSeek = false
            else {
              var wanted = end - target / 1000
              var near = keys.find(function (key) {
                return key > head + 0.002 && key + 0.002 >= start && key < end &&
                  Math.abs(key - wanted) * 1000 <= tolerance
              })
              if (near !== undefined) {
                stepSeek = false
                seekAt = performance.now()
                jumps++
                video.currentTime = Math.max(start, near)
              } else askKey(performance.now())
            }
          }
          // Seek straight to a fresh IDR so the decoder cannot restart by replaying the old GOP.
          if (presented && !method && settings.jump === 'on' && !video.seeking && seekAt === null &&
              ((!walking && behind > seekLimit) || head + 0.002 < start) &&
              keyAt > usedKey && keyAt > head + 0.002 && keyAt + 0.002 >= start &&
              keyAt < end && end - keyAt < 0.067) {
            seekAt = performance.now()
            if (seekAt - lastJumpAt < 2500 && seekLimit < 250) seekLimit = Math.min(250, seekLimit + 40)
            lastJumpAt = seekAt
            usedKey = keyAt
            jumps++
            video.currentTime = Math.max(start, keyAt)
          }
          if (head > 1.5 && head >= reset && ranges.start(0) < head - 1.2) {
            reset = head + 0.75
            var old = patience ? keyBefore(head - 0.9) : head - 0.9
            if (old > ranges.start(0)) {
              buffer.remove(0, old)
              return
            }
          }
        }
        guard()
        drain()
      } catch (_) { problem() }
    }

    // The picture at a time of the game's video: the last one that began by then.
    function spanAt(time) {
      for (var i = spans.length - 1; i >= 0; i--) if (spans[i].from <= time + 0.002) return spans[i].mark
      return null
    }

    function timing(mediaTime, shown, previous, polled) {
      if (typeof mediaTime !== 'number') return null
      presented = true
      var frame = mediaTime * fps
      var id = (polled ? Math.floor(frame) : Math.round(frame)) + 1
      if (polled) id = Math.min(id, next - 1)
      var mark = marks[id % 512]
      if (!mark || mark.id !== id) mark = null
      if (isGame) { headNow(); mark = spanAt(mediaTime) }
      var head = isGame ? leftMs() : Math.max(0, (newest / fps - video.currentTime) * 1000)
      var freeze = null
      if (seekAt !== null && !video.seeking && shown >= seekAt) {
        freeze = shown - (previous === null ? seekAt : previous)
        seekAt = null
      }
      return { id: mark ? mark.frameId : null, moment: mark ? mark.moment : null, appended: mark ? mark.at : null, received: mark ? mark.received : 0,
        head: head, freeze: freeze, step: walkStep, target: target,
        reached: controller ? !!controller.reached() : null }
    }
    video.addEventListener('waiting', waiting)
    video.addEventListener('playing', playing)
    video.addEventListener('error', problem)
    video.src = url
    source.addEventListener('sourceopen', drain)
    var timer = setInterval(function () { drain(); sample() }, 35)
    return {
      part: part, timing: timing, report: report,
      state: function () { return { appendAt: appendAt, play: play, jumps: jumps, steps: heldRows(), waits: waits, faster: faster, drops: dropped() || 0, asked: asked, givenUp: givenUp, longestGap: longestGap, brakes: brakes, squeezed: squeezed, isSlow: isSlow } },
      reserve: reserve,
      target: function (step, nextTarget, hold) {
        if (!walking || !Number.isInteger(step) || step <= walkStep || step > wire.walkTargets.length ||
            !Number.isInteger(nextTarget) || wire.walkTargets.indexOf(nextTarget) < 0) return
        walkStep = step
        target = nextTarget
        if (controller) controller.target(nextTarget)
        reacquire = hold
        stepSeek = settings.jump === 'on' && (!method || method === 'jump')
      },
      close: function () {
        closed = true
        clearInterval(timer)
        clearTimeout(guarding)
        if (controller) controller.close()
        video.removeEventListener('waiting', waiting)
        video.removeEventListener('playing', playing)
        video.removeEventListener('error', problem)
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
      }
    }
  }

  root.HafaStageMedia = { send: send, pieceHeader: pieceHeader, open: open }
}(window, window.HafaStageWire, window.HafaStageCatchUp))
