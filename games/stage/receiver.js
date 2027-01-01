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
    var context, statsBefore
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
    function finish() {
      if (closed) return
      stop()
      photos()
    }
    function film(now, meta) {
      if (closed) return
      if (video.readyState >= 2 && video.videoWidth > 0) {
        var number = wire.readBand(context, video)
        if (number > lastNumber) {
          var shown = meta && typeof meta.presentationTime === 'number' ? meta.presentationTime : now
          frameAt = now
          card.hidden = true
          lastNumber = number
          wire.send(dc, ['frame', number, shown, meta && meta.receiveTime || 0, meta && meta.processingDuration || 0,
            video.videoWidth, video.videoHeight])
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
        rows.forEach(function (row) {
          if (row.type !== 'inbound-rtp' || (row.kind || row.mediaType) !== 'video') return
          var before = statsBefore
          statsBefore = row
          if (!before) return
          function ms(total, count) {
            var n = row[count] - before[count], d = row[total] - before[total]
            return n > 0 && d >= 0 ? 1000 * d / n : -1
          }
          var quality = video.getVideoPlaybackQuality && video.getVideoPlaybackQuality()
          wire.send(dc, ['decode', ms('jitterBufferDelay', 'jitterBufferEmittedCount'),
            ms('totalDecodeTime', 'framesDecoded'), quality ? quality.droppedVideoFrames : -1, wire.hardware(row, 'decoder')])
        })
      }).catch(function () {})
    }
    function answer(offer) {
      pc = new RTCPeerConnection({ iceServers: [] })
      pc.ontrack = function (event) {
        if ('playoutDelayHint' in event.receiver) {
          try { event.receiver.playoutDelayHint = 0 } catch (_) {}
        }
        video.srcObject = new MediaStream([event.track])
        Promise.resolve(video.play()).catch(finish)
      }
      pc.ondatachannel = function (event) {
        dc = event.channel
        dc.onmessage = function (message) {
          if (closed || typeof message.data !== 'string' || message.data.length > 256) return
          var data
          try { data = JSON.parse(message.data) } catch (_) { return }
          if (!Array.isArray(data)) return
          if (data[0] === 'clock' && typeof data[1] === 'number') wire.send(dc, ['clock', data[1], performance.now()])
          if (data[0] === 'done') finish()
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
        if (reply.error) return finish()
        if (reply.sdp) return answer(reply.sdp)
        offerTimer = setTimeout(poll, 180)
      }).catch(finish)
    }
    stopTimer = setTimeout(finish, Math.max(0, Math.min(57000, remaining - 3000)))
    sampleTimer = setInterval(function () {
      if ((frameAt === null ? performance.now() - phaseStart > 12000 : performance.now() - frameAt > 3500)) finish()
    }, 250)
    try {
      var canvas = document.createElement('canvas')
      canvas.width = wire.cells
      canvas.height = 1
      context = canvas.getContext('2d', { willReadFrequently: true })
      context.imageSmoothingEnabled = false
      askFrame()
      poll()
    } catch (_) { setTimeout(finish, 0) }
    return { stop: stop, back: finish }
  }

  root.HafaTvStage = { start: start }
}(window, window.HafaStageWire))
