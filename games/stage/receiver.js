/* Receives only the stage offered by this already signed TV attempt. */
(function (root, wire, media) {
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
      var video = document.createElement('video')
      video.className = 'tv-stage-video'
      video.muted = true
      video.autoplay = true
      video.setAttribute('playsinline', '')
      document.body.insertBefore(video, card)
      card.hidden = false

      var pc = new RTCPeerConnection({ iceServers: [] })
      var mse = reply.mode === 'mse'
      var control, pipeline, frameId, decoderTimer, decodeBefore, jitterBefore, context
      var ended = false, picture = 0, stride = 4, lastRead = -4, lastId = 0, lastShown = null, lastTotal = -1
      var pendingVideo = null
      function close() {
        ended = true
        clearInterval(decoderTimer)
        if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameId)
        else cancelAnimationFrame(frameId)
        if (pipeline) pipeline.close()
        video.pause()
        video.srcObject = null
        pc.close()
        video.parentNode.removeChild(video)
      }
      active = close

      function quality() {
        return video.getVideoPlaybackQuality && video.getVideoPlaybackQuality()
      }
      function film(now, meta) {
        if (ended) return
        if (video.readyState >= 2 && video.videoWidth > 0) {
          var total = meta ? meta.presentedFrames : (quality() || {}).totalVideoFrames
          var distinct = !!meta || (typeof total === 'number' && total > lastTotal)
          var id = -1, read = null, stat = null, newTag = false
          var shown = meta && typeof meta.presentationTime === 'number' ? meta.presentationTime : now
          if (mse) {
            if (pipeline && distinct) stat = pipeline.timing(meta ? meta.mediaTime : video.currentTime, shown, lastShown)
            if (stat) id = stat.id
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
            if (typeof total === 'number') lastTotal = total
            sawPicture = true
            progressAt = performance.now()
            lastShown = shown
            card.hidden = true
            wire.send(control, ['frame', id, shown, stat ? stat.received : (meta && meta.receiveTime || 0),
              meta && typeof meta.processingDuration === 'number' ? meta.processingDuration : null,
              video.videoWidth, video.videoHeight, read, stat ? shown - stat.appended : null,
              stat ? stat.head : null, stat ? stat.freeze : null])
          }
        }
        askFrame()
      }
      function askFrame() {
        frameId = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(film) : requestAnimationFrame(film)
      }

      function decoder() {
        var playback = quality()
        var dropped = playback ? playback.droppedVideoFrames : -1
        if (mse) {
          if (pipeline) pipeline.report()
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
          pipeline = media.open(video, control, function () { wire.send(control, ['fault']) })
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
        }
        function ready() {
          wire.send(control, ['tv', navigator.hardwareConcurrency || 0, !!video.requestVideoFrameCallback])
          placeVideo()
          decoder()
          decoderTimer = setInterval(decoder, 350)
        }
        if (control.readyState === 'open') ready()
        else control.onopen = ready
      }
      if (!mse) {
        var canvas = document.createElement('canvas')
        canvas.width = wire.cells
        canvas.height = 1
        context = canvas.getContext('2d', { willReadFrequently: true })
        context.imageSmoothingEnabled = false
        pc.ontrack = function (event) {
          if ('playoutDelayHint' in event.receiver) {
            try { event.receiver.playoutDelayHint = 0 } catch (_) {}
          }
          video.srcObject = new MediaStream([event.track])
          Promise.resolve(video.play()).catch(function () { wire.send(control, ['fault']) })
        }
      }
      askFrame()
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
}(window, window.HafaStageWire, window.HafaStageMedia))
