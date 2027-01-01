/* Video data messages and the ES5 media-element receiver. */
(function (root, wire) {
  'use strict'
  var HEADER = 16
  var CHUNK = 12000
  var MAX_PIECE = 256000
  var MAX_PENDING = 8

  function send(channel, id, frameId, media, init, codec) {
    var initSize = init ? init.length : 0
    var size = media.length + initSize
    if (size > MAX_PIECE || channel.readyState !== 'open' || channel.bufferedAmount + size > MAX_PIECE) return false
    var count = Math.ceil(size / CHUNK)
    for (var i = 0; i < count; i++) {
      var start = i * CHUNK, end = Math.min(size, start + CHUNK)
      var packet = new Uint8Array(HEADER + end - start)
      var head = new DataView(packet.buffer)
      head.setUint16(0, id)
      head.setUint8(2, i)
      head.setUint8(3, count)
      head.setUint16(4, initSize)
      head.setUint32(6, size)
      head.setUint32(10, codec)
      head.setUint16(14, frameId)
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
    var id = head.getUint16(0), index = head.getUint8(2), count = head.getUint8(3)
    var init = head.getUint16(4), total = head.getUint32(6), codec = head.getUint32(10), frameId = head.getUint16(14)
    if (!id || id > frameId || frameId > 3600 || !total || total > MAX_PIECE || init > 4096 || init >= total ||
        index >= count || count !== Math.ceil(total / CHUNK) ||
        packet.byteLength !== HEADER + Math.min(CHUNK, total - index * CHUNK) ||
        codec < 0x420000 || codec > 0x42ffff) return null
    return { id: id, frameId: frameId, index: index, count: count, init: init, total: total, codec: codec }
  }

  function open(video, control, fail) {
    if (!root.MediaSource) throw new Error('no media source')
    var source = new MediaSource()
    var url = URL.createObjectURL(source)
    var pieces = {}, marks = [], pending = 0, newest = 0, next = 0, buffer, codec, closed = false, initialized = false
    var requestAt = -Infinity, gapAt = null, seekAt = null, reset = 0, jumps = 0, failSent = false
    var lastJumpAt = -Infinity, keyAt = -Infinity, usedKey = -Infinity, seekLimit = 80, rateChanges = 0

    function report() {
      wire.send(control, ['playback', jumps, seekLimit, rateChanges])
    }

    function problem() {
      if (closed || failSent) return
      failSent = true
      fail()
    }

    function askKey(now) {
      if (now - requestAt < 120) return
      requestAt = now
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
      if (!pieces[h.id]) {
        if (pending >= MAX_PENDING) discard(Math.min.apply(null, Object.keys(pieces)))
        pieces[h.id] = { head: h, data: new Uint8Array(h.total), chunks: [], left: h.count }
        pending++
      }
      var p = pieces[h.id], first = p.head
      if (first.total !== h.total || first.init !== h.init || first.codec !== h.codec ||
          first.frameId !== h.frameId || p.chunks[h.index]) return
      p.data.set(new Uint8Array(packet, HEADER), h.index * CHUNK)
      p.chunks[h.index] = true
      if (--p.left === 0) {
        p.received = performance.now()
        newest = Math.max(newest, h.id)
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
        if (n && now - gapAt < 40 && newest < n + 4) return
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
        marks[n % 512] = { id: n, frameId: head.frameId, at: performance.now(), received: piece.received }
        buffer.appendBuffer(initialized ? piece.data.subarray(head.init) : piece.data)
        if (head.init) keyAt = (n - 1) / 60
        discard(n)
        next = n + 1
      } catch (_) { problem() }
    }

    function updated() {
      if (closed || failSent || !buffer || buffer.updating) return
      try {
        if (!initialized) {
          initialized = true
          source.duration = Infinity
        }
        var ranges = buffer.buffered
        if (ranges.length) {
          var last = ranges.length - 1
          var start = ranges.start(last), end = ranges.end(last)
          var head = video.currentTime, behind = end - head
          // Seek straight to a fresh IDR so the decoder cannot restart by replaying the old GOP.
          if (!video.seeking && seekAt === null && (behind * 1000 > seekLimit || head + 0.002 < start) &&
              keyAt > usedKey && keyAt > head + 0.002 && keyAt + 0.002 >= start &&
              keyAt < end && end - keyAt < 0.067) {
            seekAt = performance.now()
            if (seekAt - lastJumpAt < 2500) seekLimit = Math.min(250, seekLimit + 40)
            lastJumpAt = seekAt
            usedKey = keyAt
            jumps++
            video.currentTime = Math.max(start, keyAt)
            report()
          }
          var rate = behind > 0.052 ? 1.06 : behind < 0.026 ? 0.97 : 1
          if (!video.seeking && video.playbackRate !== rate) {
            video.playbackRate = rate
            rateChanges++
          }
          if (head > 1.5 && head >= reset && ranges.start(0) < head - 1.2) {
            reset = head + 0.75
            buffer.remove(0, head - 0.9)
            return
          }
        }
        drain()
      } catch (_) { problem() }
    }

    function timing(mediaTime, shown, previous) {
      if (typeof mediaTime !== 'number') return null
      var id = Math.round(mediaTime * 60) + 1, mark = marks[id % 512]
      if (!mark || mark.id !== id) return null
      var head = Math.max(0, (newest / 60 - video.currentTime) * 1000)
      var freeze = null
      if (seekAt !== null && !video.seeking && shown >= seekAt) {
        freeze = shown - (previous === null ? seekAt : previous)
        seekAt = null
      }
      return { id: mark.frameId, appended: mark.at, received: mark.received, head: head, freeze: freeze }
    }
    video.addEventListener('error', problem)
    video.src = url
    source.addEventListener('sourceopen', drain)
    var timer = setInterval(drain, 35)
    return {
      part: part, timing: timing, report: report,
      close: function () {
        closed = true
        clearInterval(timer)
        video.removeEventListener('error', problem)
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
      }
    }
  }

  root.HafaStageMedia = { send: send, pieceHeader: pieceHeader, open: open }
}(window, window.HafaStageWire))
