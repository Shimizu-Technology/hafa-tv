/* Receives only the stage offered by this already signed TV attempt. */
(function (root, wire, media, tiles) {
  'use strict'

  function start(key, remaining, photos, endpoint) {
    var path = endpoint || '/tv-stage/' + key
    var card = document.createElement('div')
    card.className = 'tv-stage-card'
    card.setAttribute('role', 'status')
    card.textContent = 'Checking live video…'
    document.body.appendChild(card)

    var active, offerTimer, stopTimer
    var closed = false, sawPicture = false, progressAt = performance.now(), epoch = -1
    function stop() {
      if (closed) return
      closed = true
      clearTimeout(offerTimer)
      clearTimeout(stopTimer)
      if (active) active()
      card.parentNode.removeChild(card)
    }
    function finish(reason) {
      if (closed) return
      stop()
      if (endpoint) return photos()
      var sent = false
      function leave() {
        if (sent) return
        sent = true
        clearTimeout(timer)
        photos()
      }
      var timer = setTimeout(leave, 250)
      wire.json(path + '/leave', { reason: reason }).then(leave, leave)
    }

    function answer(reply) {
      if (active) active()
      var settings = reply.settings || { fps: 60, tiles: 1 }
      var mse = reply.mode === 'mse'
      var tiled = !mse && settings.tiles > 1
      var video = document.createElement(tiled ? 'canvas' : 'video')
      video.className = 'tv-stage-video'
      if (!tiled) {
        video.muted = true
        video.autoplay = !mse
        video.setAttribute('playsinline', '')
      }
      document.body.insertBefore(video, card)
      card.hidden = false

      var pc = new RTCPeerConnection({ iceServers: [] })
      var control, pipeline, frameId, decoderTimer, decodeBefore, jitterBefore, context
      var ended = false, picture = 0, stride = 4, lastRead = -4, lastId = 0, lastShown = null, lastTotal = -1
      var pendingVideo = null, mosaic, tracked = [], observed = tiled ? null : video
      var origin = performance.now(), events = [], snapshots = [], timers = []
      var play = 'idle', playing = false, firstAppend = null, serial = 0, posting = false
      var clock = 'sampled', callbackSeen = false, clockTimer, polledFrames = null, shownFrames = 0, waits = 0
      var motion = 0
      var pixelStep = -1, pixels = 'unknown', pixelId = null, pixelAt = null
      var pixelPendingStep = -1, pixelPendingAt
      var eventNames = ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'seeking', 'seeked', 'error']
      function ms(value) { return Math.max(0, Math.min(60000, Math.round(value))) }
      function watch(element) {
        eventNames.forEach(function (name) {
          element.addEventListener(name, function () {
            if (name === 'playing' && !playing) {
              playing = true
              if (mse) {
                polledFrames = displayed(quality())
                if (video.requestVideoFrameCallback) clockTimer = setTimeout(fallbackClock, 300)
              }
            }
            if (name === 'waiting') {
              if (!mse || playing) waits++
              var q = quality()
              wire.send(control, ['quality', waits, q ? q.droppedVideoFrames : null])
            }
            if (!ended && events.length < 10) {
              events.push([name, ms(performance.now() - origin), name === 'error' && element.error ? element.error.code : 0])
              diagnose()
            }
          })
        })
      }
      if (observed) watch(observed)
      function diagnose() {
        if (ended || posting) return
        posting = true
        var report = { phase: reply.phase, serial: ++serial, events: events, snapshots: snapshots,
          play: pipeline ? pipeline.state().play : play, firstAppend: firstAppend, mismatch: mosaic ? mosaic.mismatches() : 0 }
        function settled() { posting = false }
        wire.json(path + '/player', report).then(settled, settled)
      }
      function snapshot(delay) {
        var q = quality(), lag = null
        if (observed && observed.buffered.length) {
          lag = ms((observed.buffered.end(observed.buffered.length - 1) - observed.currentTime) * 1000)
        }
        snapshots.push([delay, observed ? observed.readyState : 0, observed ? ms(observed.currentTime * 1000) : 0,
          lag, q ? ms(q.totalVideoFrames) : null, q ? ms(q.droppedVideoFrames) : null])
        diagnose()
      }
      function close() {
        ended = true
        clearTimeout(clockTimer)
        clearInterval(decoderTimer)
        timers.forEach(clearTimeout)
        if (mosaic) mosaic.close()
        if (!tiled) {
          if (clock !== 'polled' && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameId)
          else cancelAnimationFrame(frameId)
          if (pipeline) pipeline.close()
          video.pause()
          video.srcObject = null
        }
        pc.close()
        video.parentNode.removeChild(video)
      }
      active = close

      function quality() {
        return observed && observed.getVideoPlaybackQuality && observed.getVideoPlaybackQuality()
      }
      function displayed(q) {
        return q && typeof q.totalVideoFrames === 'number' && typeof q.droppedVideoFrames === 'number'
          ? Math.max(0, q.totalVideoFrames - q.droppedVideoFrames) : null
      }
      function fallbackClock() {
        if (ended || callbackSeen) return
        if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameId)
        clock = 'polled'
        askFrame()
      }
      function crossCheck(step, video, shown) {
        if (pixelStep === step) return
        pixelStep = step
        pixelAt = shown
        try {
          pixelId = wire.readBand(context, video)
          pixels = pixelId < 0 ? 'black' : 'yes'
        } catch (_) {
          pixelId = null
          pixels = 'error'
        }
      }
      function film(now, meta) {
        if (ended) return
        if (video.readyState >= 2 && video.videoWidth > 0) {
          var q = quality()
          var total = meta ? meta.presentedFrames : (q || {}).totalVideoFrames
          var distinct = !!meta || (typeof total === 'number' && total > lastTotal)
          var id = -1, read = null, stat = null, newTag = false
          var count = 1
          var shown = meta && typeof meta.presentationTime === 'number' ? meta.presentationTime : now
          if (mse) {
            if (playing && clock === 'polled') {
              var current = displayed(q)
              count = current === null || polledFrames === null ? 0 : Math.max(0, current - polledFrames)
              polledFrames = current
              distinct = count > 0
            }
            if (pipeline && distinct && firstAppend === null) {
              var appendAt = pipeline.state().appendAt
              if (appendAt !== null) firstAppend = ms(shown - appendAt)
            }
            if (!playing) { askFrame(); return }
            if (meta && clock !== 'polled') {
              callbackSeen = true
              clearTimeout(clockTimer)
              clock = 'presented'
            }
            if (pipeline && distinct) {
              stat = pipeline.timing(meta ? meta.mediaTime : video.currentTime, shown, lastShown, clock === 'polled')
              if (stat) {
                id = stat.id
                if (stat.step !== pixelPendingStep) {
                  pixelPendingStep = stat.step
                  pixelPendingAt = shown
                  pixels = 'unknown'
                  pixelId = pixelAt = null
                }
                if (settings.walk !== 'on' || Math.abs(stat.head - stat.target) <= wire.targetSlop(stat.target, settings.fps) ||
                    shown - pixelPendingAt >= 2000) crossCheck(stat.step, video, shown)
              }
            }
          } else if (!meta || picture - lastRead >= stride) {
            var before = performance.now()
            var tag = wire.readBand(context, video)
            read = performance.now() - before
            lastRead = picture
            if (read > 5 && meta) stride = 8
            if (tag > lastId && (lastId === 0 || tag - lastId <= 600)) {
              id = lastId = tag
              newTag = true
            }
          }
          if (distinct || newTag) {
            picture++
            shownFrames += count
            if (typeof total === 'number') lastTotal = total
            sawPicture = true
            if (!mse || !pipeline) progressAt = performance.now()
            lastShown = shown
            card.hidden = true
            wire.send(control, ['frame', id, shown, stat ? stat.received : (meta && meta.receiveTime || 0),
              meta && typeof meta.processingDuration === 'number' ? meta.processingDuration : null,
              video.videoWidth, video.videoHeight, read, stat && stat.appended !== null ? shown - stat.appended : null,
              stat ? stat.head : null, stat ? stat.freeze : null, stat ? stat.step : null,
              !mse && meta ? 'presented' : clock, shownFrames, waits, q ? q.droppedVideoFrames : null,
              pixels, pixelId, pixelAt, stat ? stat.reached : null])
          }
        }
        askFrame()
      }
      function askFrame() {
        frameId = clock !== 'polled' && video.requestVideoFrameCallback
          ? video.requestVideoFrameCallback(film) : requestAnimationFrame(film)
      }

      function decoder() {
        diagnose()
        var playback = quality()
        var dropped = !tiled && playback ? playback.droppedVideoFrames : -1
        if (mse) {
          if (pipeline) {
            var progress = pipeline.report(waits)
            if (progress > motion) progressAt = performance.now()
            motion = progress
          }
          wire.send(control, ['quality', waits, playback ? playback.droppedVideoFrames : null])
          return wire.send(control, ['decode', -1, -1, dropped, 'unknown'])
        }
        pc.getStats().then(function (rows) {
          if (ended) return
          var inbound, track
          rows.forEach(function (row) {
            if ((row.kind || row.mediaType) !== 'video') return
            if (row.type === 'inbound-rtp') inbound = row
            if (row.type === 'track' && row.remoteSource !== false) track = row
          })
          var jitter = wire.jitterSource(inbound, track)
          function ms(row, before, total, count) {
            if (!row || !before || row.id !== before.id) return -1
            var n = row[count] - before[count], d = row[total] - before[total]
            return n > 0 && d >= 0 ? 1000 * d / n : -1
          }
          wire.send(control, ['decode', ms(jitter, jitterBefore, 'jitterBufferDelay', 'jitterBufferEmittedCount'),
            ms(inbound, decodeBefore, 'totalDecodeTime', 'framesDecoded'), dropped,
            inbound ? wire.hardware(inbound, 'decoder') : 'unknown'])
          decodeBefore = inbound
          jitterBefore = jitter
        }).catch(function () {})
      }

      function placeVideo() {
        if (!pendingVideo || !control || control.readyState !== 'open' || pipeline || ended) return
        pendingVideo.binaryType = 'arraybuffer'
        try {
          pipeline = media.open(video, control, function () { diagnose(); wire.send(control, ['fault']) }, settings)
          pendingVideo.onmessage = function (event) { pipeline.part(event.data) }
        } catch (_) { wire.send(control, ['fault']) }
      }
      pc.ondatachannel = function (event) {
        var channel = event.channel
        if (mse && channel.label === 'video') {
          pendingVideo = channel
          placeVideo()
          return
        }
        if (channel.label !== 'stage') { channel.close(); return }
        control = channel
        control.onmessage = function (message) {
          if (ended || typeof message.data !== 'string' || message.data.length > 256) return
          var data
          try { data = JSON.parse(message.data) } catch (_) { return }
          if (Array.isArray(data) && data[0] === 'clock' && typeof data[1] === 'number') {
            wire.send(control, ['clock', data[1], performance.now()])
          }
          if (Array.isArray(data) && data[0] === 'target' && pipeline) pipeline.target(data[1], data[2], data[3] === true)
        }
        function ready() {
          wire.send(control, ['tv', navigator.hardwareConcurrency || 0, !tiled && !!video.requestVideoFrameCallback])
          placeVideo()
          decoder()
          decoderTimer = setInterval(decoder, 350)
          ;[1000, 2000, 4000].forEach(function (delay) {
            timers.push(setTimeout(function () { if (!ended) snapshot(delay) }, delay))
          })
        }
        if (control.readyState === 'open') ready()
        else control.onopen = ready
      }
      if (tiled) {
        mosaic = tiles.open(video, settings, function (id, shown, read, decode) {
          sawPicture = true
          progressAt = performance.now()
          card.hidden = true
          wire.send(control, ['frame', id, shown, 0, decode, settings.width, settings.height, read, null, null, null, null])
        }, function (status) {
          if (play !== 'refused') play = status
          if (status === 'refused') { diagnose(); wire.send(control, ['fault']) }
        })
        pc.ontrack = function (event) {
          var index = pc.getTransceivers().indexOf(event.transceiver)
          if (tracked[index]) return
          tracked[index] = true
          mosaic.track(index, event.track, function (element, slot) {
            if (slot === 0) { observed = element; watch(element) }
          })
        }
      } else {
        var canvas = document.createElement('canvas')
        canvas.width = wire.cells
        canvas.height = 1
        context = canvas.getContext('2d', { willReadFrequently: true })
        context.imageSmoothingEnabled = false
      }
      if (mse && !video.requestVideoFrameCallback) clock = 'polled'
      if (!tiled && !mse) {
        pc.ontrack = function (event) {
          if ('playoutDelayHint' in event.receiver) {
            try { event.receiver.playoutDelayHint = 0 } catch (_) {}
          }
          video.srcObject = new MediaStream([event.track])
          play = 'pending'
          Promise.resolve(video.play()).then(function () { play = 'accepted' }, function () {
            play = 'refused'
            diagnose()
            wire.send(control, ['fault'])
          })
        }
      }
      if (!tiled) askFrame()
      return pc.setRemoteDescription({ type: 'offer', sdp: reply.sdp }).then(function () {
        return pc.createAnswer()
      }).then(function (description) {
        return new Promise(function (resolve, reject) {
          pc.onicegatheringstatechange = function () {
            if (pc.iceGatheringState === 'complete') resolve()
          }
          pc.setLocalDescription(description).then(function () {
            if (pc.iceGatheringState === 'complete') resolve()
          }, reject)
        })
      }).then(function () {
        if (!ended) return wire.json(path + '/answer', { sdp: pc.localDescription.sdp, phase: reply.phase })
      })
    }

    function poll() {
      wire.json(path + '/offer').then(function (reply) {
        if (closed) return
        if (reply.error) return finish(sawPicture ? 'stall' : 'no-picture')
        if (reply.done) return finish('done')
        if (reply.phase > epoch) {
          if (reply.sdp) {
            epoch = reply.phase
            progressAt = performance.now()
            answer(reply).catch(function () {})
          }
        }
        if (performance.now() - progressAt > 18000) return finish(sawPicture ? 'stall' : 'no-picture')
        offerTimer = setTimeout(poll, 160)
      }).catch(function () { finish(sawPicture ? 'stall' : 'no-picture') })
    }
    stopTimer = setTimeout(function () { finish('late') }, Math.max(0, Math.min(57000, remaining - 3000)))
    poll()
    return { stop: stop, back: function () { finish('back') } }
  }

  root.HafaTvStage = { start: start }
}(window, window.HafaStageWire, window.HafaStageMedia, window.HafaStageTiles))
