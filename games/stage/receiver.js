/* Receives only the stage offered by this already signed TV attempt. */
(function (root, wire) {
  'use strict'

  function start(key, remaining, photos, endpoint) {
    var path = endpoint || '/tv-stage/' + key
    var video = document.createElement('video')
    video.className = 'tv-stage-video'
    video.muted = true
    video.autoplay = true
    video.setAttribute('playsinline', '')
    var card = document.createElement('div')
    card.className = 'tv-stage-card'
    card.setAttribute('role', 'status')
    card.textContent = 'Checking live video…'
    document.body.appendChild(video)
    document.body.appendChild(card)

    var pc, dc, sampleTimer, stopTimer, frameId, offerTimer, decoderTimer
    var closed = false, frameAt = null, lastNumber = -1, phaseStart = performance.now()
    var context, decodeBefore, jitterBefore
    var pictures = 0, stride = 1, expensive = 0, conserve = false, lastRead = 0
    function stop() {
      if (closed) return
      closed = true
      clearTimeout(offerTimer)
      clearTimeout(stopTimer)
      clearInterval(sampleTimer)
      clearInterval(decoderTimer)
      if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameId)
      else cancelAnimationFrame(frameId)
      video.pause()
      video.srcObject = null
      if (pc) pc.close()
      video.parentNode.removeChild(video)
      card.parentNode.removeChild(card)
    }
    function finish(reason) {
      if (closed) return
      stop()
      if (endpoint) return photos()
      // Keep the signed route alive long enough to log why the receiver left.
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
    function film(now, meta) {
      if (closed) return
      if (video.readyState >= 2 && video.videoWidth > 0) {
        pictures++
        var number = -1, read = null, fresh = false
        if (!meta || pictures - lastRead >= stride) {
          var before = performance.now()
          var band = wire.readBand(context, video)
          read = performance.now() - before
          lastRead = pictures
          if (read > 5) expensive++
          else expensive = 0
          if (expensive >= 3) { stride = 4; conserve = true }
          if (band >= 0) {
            var id = band & 32767
            // A jump of ten seconds is a misread number, except for the first: the stage counts before anyone sees it.
            if (id > lastNumber && (lastNumber < 0 || id - lastNumber <= 600)) {
              number = id
              lastNumber = id
              stride = ((band & 32768) || conserve) ? 4 : 1
              fresh = true
            }
          }
        }
        if (meta || fresh) {
          var shown = meta && typeof meta.presentationTime === 'number' ? meta.presentationTime : now
          frameAt = now
          card.hidden = true
          wire.send(dc, ['frame', number, shown, meta && meta.receiveTime || 0, meta && meta.processingDuration || 0,
            video.videoWidth, video.videoHeight, meta && meta.presentedFrames || 0, read])
        }
      }
      askFrame()
    }
    function askFrame() {
      frameId = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(film) : requestAnimationFrame(film)
    }
    function decoder() {
      pc.getStats().then(function (rows) {
        if (closed) return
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
        var quality = video.getVideoPlaybackQuality && video.getVideoPlaybackQuality()
        wire.send(dc, ['decode', ms(jitter, jitterBefore, 'jitterBufferDelay', 'jitterBufferEmittedCount'),
          ms(inbound, decodeBefore, 'totalDecodeTime', 'framesDecoded'), quality ? quality.droppedVideoFrames : -1,
          inbound ? wire.hardware(inbound, 'decoder') : 'unknown'])
        decodeBefore = inbound
        jitterBefore = jitter
      }).catch(function () {})
    }
    function answer(offer) {
      pc = new RTCPeerConnection({ iceServers: [] })
      pc.ontrack = function (event) {
        if ('playoutDelayHint' in event.receiver) {
          try { event.receiver.playoutDelayHint = 0 } catch (_) {}
        }
        video.srcObject = new MediaStream([event.track])
        Promise.resolve(video.play()).catch(function () { finish('no-picture') })
      }
      pc.ondatachannel = function (event) {
        dc = event.channel
        dc.onmessage = function (message) {
          if (closed || typeof message.data !== 'string' || message.data.length > 256) return
          var data
          try { data = JSON.parse(message.data) } catch (_) { return }
          if (!Array.isArray(data)) return
          if (data[0] === 'clock' && typeof data[1] === 'number') wire.send(dc, ['clock', data[1], performance.now()])
          if (data[0] === 'done') {
            if (data[1] === 'ok') finish('done')
            else if (data[1] === 'timeout') finish('late')
            else finish(frameAt === null ? 'no-picture' : 'stall')
          }
        }
        dc.onopen = function () {
          wire.send(dc, ['tv', navigator.hardwareConcurrency || 0, !!video.requestVideoFrameCallback])
          decoderTimer = setInterval(decoder, 500)
        }
      }
      return pc.setRemoteDescription({ type: 'offer', sdp: offer }).then(function () {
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
        if (!closed) return wire.json(path + '/answer', { sdp: pc.localDescription.sdp })
      })
    }
    function poll() {
      wire.json(path + '/offer').then(function (reply) {
        if (closed) return
        if (reply.error) return finish('no-picture')
        if (reply.sdp) return answer(reply.sdp)
        offerTimer = setTimeout(poll, 180)
      }).catch(function () { finish('no-picture') })
    }
    stopTimer = setTimeout(function () { finish('late') }, Math.max(0, Math.min(57000, remaining - 3000)))
    sampleTimer = setInterval(function () {
      if (frameAt === null && performance.now() - phaseStart > 18000) finish('no-picture')
      else if (frameAt !== null && performance.now() - frameAt > 3500) finish('stall')
    }, 250)
    try {
      var canvas = document.createElement('canvas')
      canvas.width = wire.cells
      canvas.height = 1
      context = canvas.getContext('2d', { willReadFrequently: true })
      context.imageSmoothingEnabled = false
      askFrame()
      poll()
    } catch (_) { setTimeout(function () { finish('no-picture') }, 0) }
    return { stop: stop, back: function () { finish('back') } }
  }

  root.HafaTvStage = { start: start }
}(window, window.HafaStageWire))
