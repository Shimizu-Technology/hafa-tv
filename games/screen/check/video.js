/* Synthetic video only. No camera, microphone, remote peers or external ICE servers. */
(function (root, check) {
  'use strict'

  var bit = check.bit
  var safe = check.safe
  var whole = check.whole
  var CLIP = 'video/mp4; codecs="avc1.42C02A"'
  var FORMATS = {
    baseline: 'video/mp4; codecs="avc1.42002A"',
    main: 'video/mp4; codecs="avc1.4D402A"',
    high: 'video/mp4; codecs="avc1.64002A"',
    hevc: 'video/mp4; codecs="hvc1.1.6.L123.B0"',
    vp9: 'video/webm; codecs="vp09.00.41.08"',
    av1: 'video/mp4; codecs="av01.0.09M.08"'
  }

  function Media() { return root.MediaSource || root.WebKitMediaSource }
  function Peer() { return root.RTCPeerConnection || root.webkitRTCPeerConnection }

  function features() {
    return [bit(Media()), bit(navigator.mediaCapabilities && navigator.mediaCapabilities.decodingInfo),
      bit(typeof root.VideoDecoder === 'function')]
  }

  function codec(name) {
    var format = FORMATS[name]
    var playback = safe(function () {
      var says = document.createElement('video').canPlayType(format)
      return says === 'probably' ? 2 : says === 'maybe' ? 1 : 0
    }, 3)
    var Source = Media()
    var mse = safe(function () {
      return Source && Source.isTypeSupported ? 1 + bit(Source.isTypeSupported(format)) : 0
    }, 3)
    var caps = navigator.mediaCapabilities
    if (!caps || !caps.decodingInfo) return [playback, mse, 0, 0, 0]
    return Promise.resolve().then(function () {
      return caps.decodingInfo({
        type: 'file',
        video: { contentType: format, width: 1920, height: 1080, bitrate: 8 * 1000 * 1000, framerate: 60 }
      })
    }).then(function (info) {
      return [playback, mse, 1 + bit(info.supported), bit(info.smooth), bit(info.powerEfficient)]
    }, function () { return [playback, mse, 3, 0, 0] })
  }

  function codecList(role) {
    if (!role || !role.getCapabilities) return null
    var video = role.getCapabilities('video')
    return video ? video.codecs : null
  }

  // The six positions are Baseline, Constrained Baseline, Main, High, Constrained High, other H.264.
  function profiles(codecs) {
    var flags = [0, 0, 0, 0, 0, 0]
    codecs.forEach(function (entry) {
      if (String(entry.mimeType).toLowerCase() !== 'video/h264') return
      var value = /(?:^|;)\s*profile-level-id=([a-f0-9]{6})(?:;|$)/i.exec(entry.sdpFmtpLine || '')
      if (!value) { flags[5] = 1; return }
      var profile = value[1].substr(0, 2).toLowerCase()
      var mask = parseInt(value[1].substr(2, 2), 16)
      if ((profile === '42' && (mask & 0x40)) ||
          (profile === '4d' && (mask & 0x80)) ||
          (profile === '58' && (mask & 0xc0) === 0xc0)) flags[1] = 1
      else if (profile === '42' || (profile === '58' && (mask & 0xc0) === 0x80)) flags[0] = 1
      else if (profile === '4d') flags[2] = 1
      else if (profile === '64') flags[(mask & 0x0c) === 0x0c ? 4 : 3] = 1
      else flags[5] = 1
    })
    return [1].concat(flags)
  }

  function rtc(task) {
    var Connection = Peer()
    if (!Connection) return null
    var found = codecList(root.RTCRtpReceiver)
    if (found) return profiles(found)
    var pc = new Connection({ iceServers: [] })
    task.clean(function () { pc.close() })
    return pc.createOffer({ offerToReceiveVideo: true }).then(function (offer) {
      var lines = offer.sdp.split(/\r?\n/)
      var h264 = []
      lines.forEach(function (line) {
        var payload = /^a=rtpmap:(\d+) H264\/90000$/i.exec(line)
        if (!payload) return
        var prefix = 'a=fmtp:' + payload[1] + ' '
        var params = lines.filter(function (fmtp) { return fmtp.indexOf(prefix) === 0 })[0]
        h264.push({ mimeType: 'video/H264', sdpFmtpLine: params ? params.slice(prefix.length) : '' })
      })
      return profiles(h264)
    })
  }

  function video(task) {
    var el = document.createElement('video')
    el.autoplay = true
    el.muted = true
    el.setAttribute('playsinline', '')
    task.clean(function () {
      el.pause()
      if ('srcObject' in el) el.srcObject = null
      el.removeAttribute('src')
      el.load()
    })
    return task.show(el)
  }

  function firstFrame(task, el, begin) {
    return new Promise(function (resolve) {
      var finished = false
      var fallback
      function got(kind, time) {
        if (finished) return
        finished = true
        clearTimeout(fallback)
        resolve([whole(time - begin, 60000), kind])
      }
      var id = safe(function () {
        if (el.requestVideoFrameCallback) {
          return el.requestVideoFrameCallback(function () { got('presented', performance.now()) })
        }
      })
      function decoded() {
        if (finished) return
        var time = performance.now()
        if (id === undefined) got('decoded', time)
        else fallback = setTimeout(function () { got('decoded', time) }, 350)
      }
      // A browser can decode before its compositor schedules a video callback.
      el.addEventListener('loadeddata', decoded)
      task.clean(function () {
        clearTimeout(fallback)
        el.removeEventListener('loadeddata', decoded)
        if (id !== undefined && el.cancelVideoFrameCallback) el.cancelVideoFrameCallback(id)
      })
    })
  }

  function clip(task, url) {
    var Source = Media()
    if (!Source || (Source.isTypeSupported && !Source.isTypeSupported(CLIP))) return null
    var source = new Source()
    var el = video(task)
    var object = root.URL.createObjectURL(source)
    task.clean(function () { root.URL.revokeObjectURL(object) })
    var opened = new Promise(function (resolve) { source.addEventListener('sourceopen', resolve) })
    var bytes = check.request(task, url, 'GET', null, true, 2500).then(function (data) {
      return { data: data, at: performance.now() }
    })
    var ended = new Promise(function (resolve, reject) {
      el.addEventListener('ended', resolve)
      el.addEventListener('error', function () { reject(new Error('video')) })
    })
    el.src = object
    var playing = Promise.all([opened, bytes]).then(function (values) {
      if (task.stopped()) return
      var first = firstFrame(task, el, values[1].at)
      var buffer = source.addSourceBuffer(CLIP)
      return new Promise(function (resolve, reject) {
        buffer.addEventListener('error', function () { reject(new Error('source buffer')) })
        buffer.addEventListener('updateend', function () {
          if (task.stopped()) return
          try {
            source.endOfStream()
            resolve(Promise.resolve(el.play()).then(function () { return first }))
          } catch (error) { reject(error) }
        })
        buffer.appendBuffer(values[1].data)
      })
    })
    return Promise.all([playing, ended]).then(function (values) {
      var quality = el.getVideoPlaybackQuality ? el.getVideoPlaybackQuality() : null
      var dropped = quality ? quality.droppedVideoFrames : el.webkitDroppedFrameCount
      var total = quality ? quality.totalVideoFrames : el.webkitDecodedFrameCount
      var have = typeof dropped === 'number' && typeof total === 'number'
      return values[0].concat(bit(have), whole(dropped, 120), whole(total, 120))
    })
  }

  function link(a, b, task, fail) {
    var waiting = []
    a.onicecandidate = function (event) {
      if (!event.candidate || task.stopped()) return
      if (!b.remoteDescription) waiting.push(event.candidate)
      else Promise.resolve(b.addIceCandidate(event.candidate)).catch(fail)
    }
    return function () {
      return Promise.all(waiting.splice(0).map(function (candidate) { return b.addIceCandidate(candidate) }))
    }
  }

  function chosenCodec(sender) {
    if (!sender || !sender.getStats) return Promise.resolve('unknown')
    return Promise.resolve(sender.getStats()).then(function (rows) {
      var codec = 'unknown'
      rows.forEach(function (row) {
        if (row.type !== 'outbound-rtp' || !row.codecId || !row.framesEncoded) return
        var found = rows.get(row.codecId)
        if (!found) return
        var name = String(found.mimeType).split('/')[1].toLowerCase()
        codec = ['h264', 'h265', 'vp8', 'vp9', 'av1'].indexOf(name) !== -1 ? name : 'other'
      })
      return codec
    }).catch(function () { return 'unknown' })
  }

  function loopback(task) {
    var Connection = Peer()
    var canvas = document.createElement('canvas')
    if (!Connection || !canvas.captureStream) return null
    canvas.width = 640
    canvas.height = 360
    var g = canvas.getContext('2d')
    if (!g) return null
    var frame = 0
    function paint() {
      g.fillStyle = '#153643'
      g.fillRect(0, 0, 640, 360)
      g.fillStyle = '#f7c774'
      g.fillRect(240 + 150 * Math.sin(frame++ / 18), 100, 160, 160)
    }
    paint()
    var draw = setInterval(paint, 1000 / 30)
    task.clean(function () { clearInterval(draw) })
    var stream = canvas.captureStream(30)
    task.clean(function () { stream.getTracks().forEach(function (track) { track.stop() }) })
    var a = new Connection({ iceServers: [] })
    task.clean(function () { a.close() })
    var b = new Connection({ iceServers: [] })
    task.clean(function () { b.close() })
    var el = video(task)
    var sender = a.addTrack ? a.addTrack(stream.getVideoTracks()[0], stream) : a.addStream(stream)
    // Let the peers choose a codec both sides can use. H.264 profiles are probed separately.
    var begin = performance.now()
    var setup = new Promise(function (resolve, reject) {
      var flushA = link(a, b, task, reject)
      var flushB = link(b, a, task, reject)
      var received = false
      function arrive(event) {
        // Several engines emit both track and the legacy addstream for this same picture.
        if (task.stopped() || received) return
        received = true
        var remote = event.stream || (event.streams && event.streams[0])
        try {
          el.srcObject = remote || new MediaStream([event.track])
          var first = firstFrame(task, el, begin)
          var playing = Promise.resolve(el.play()).then(function () { return first })
          resolve(Promise.race([first, playing]))
        } catch (error) { reject(error) }
      }
      if ('ontrack' in b) b.ontrack = arrive
      else b.onaddstream = arrive
      a.createOffer().then(function (offer) {
        return a.setLocalDescription(offer).then(function () { return b.setRemoteDescription(offer) })
      }).then(flushA).then(function () {
        return b.createAnswer()
      }).then(function (answer) {
        return b.setLocalDescription(answer).then(function () { return a.setRemoteDescription(answer) })
      }).then(flushB).catch(reject)
    })
    return setup.then(function (timing) {
      return chosenCodec(sender).then(function (format) { return timing.concat(format) })
    })
  }

  check.video = { features: features, codec: codec, rtc: rtc, loopback: loopback, clip: clip }
}(window, window.HafaTvCheck))
