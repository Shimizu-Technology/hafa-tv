/* Only compose a picture once every tile has provided the same visible frame tag. */
(function (root, wire) {
  'use strict'
  var DEPTH = 4

  function align(count, display) {
    var pending = {}, last = 0, newest = 0, mismatches = 0
    var all = (1 << count) - 1
    return {
      add: function (index, id) {
        if (id <= last || id <= newest - DEPTH) return
        newest = Math.max(newest, id)
        pending[id] = (pending[id] || 0) | (1 << index)
        if (pending[id] === all) {
          last = id
          display(id)
        }
        Object.keys(pending).forEach(function (key) {
          if (Number(key) <= last || Number(key) <= newest - DEPTH) {
            if (pending[key] !== all) mismatches++
            delete pending[key]
          }
        })
      },
      mismatches: function () { return mismatches; }
    }
  }

  function open(canvas, settings, report, playStatus) {
    var tiles = [], tagCanvas = document.createElement('canvas'), closed = false, maxRead = 0, maxDecode = null
    var output = canvas.getContext('2d')
    var join = align(settings.tiles, function (id) {
      tiles.forEach(function (tile) {
        var slot = tile.frames[id % DEPTH], box = tile.box
        output.drawImage(slot, box.x, box.y)
      })
      report(id, performance.now(), maxRead, maxDecode)
      maxRead = 0
      maxDecode = null
    })
    canvas.width = settings.width
    canvas.height = settings.height
    tagCanvas.width = wire.cells
    tagCanvas.height = 1
    var read = tagCanvas.getContext('2d', { willReadFrequently: true })
    read.imageSmoothingEnabled = false

    function track(index, track, onVideo) {
      if (tiles[index] || index < 0 || index >= settings.tiles) return
      var video = document.createElement('video'), box = wire.tileBox(settings, index)
      var tile = { video: video, box: box, frames: [], last: 0, request: null }
      tiles[index] = tile
      video.className = 'tv-stage-tile'
      video.muted = true
      video.setAttribute('playsinline', '')
      video.srcObject = new MediaStream([track])
      canvas.parentNode.insertBefore(video, canvas)
      onVideo(video, index)
      for (var i = 0; i < DEPTH; i++) {
        var frame = document.createElement('canvas')
        frame.width = box.width
        frame.height = box.height
        tile.frames.push(frame)
      }
      function paint(now, meta) {
        if (closed) return
        if (video.readyState >= 2 && video.videoWidth) {
          var start = performance.now()
          var id = wire.readBand(read, video)
          maxRead = Math.max(maxRead, performance.now() - start)
          if (id > tile.last && (!tile.last || id - tile.last <= 600)) {
            tile.last = id
            var storage = tile.frames[id % DEPTH]
            storage.getContext('2d').drawImage(video, 0, 0, box.width, box.height)
            if (meta && typeof meta.processingDuration === 'number') {
              maxDecode = Math.max(maxDecode || 0, meta.processingDuration)
            }
            join.add(index, id)
          }
        }
        schedule()
      }
      function schedule() {
        tile.request = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(paint) : requestAnimationFrame(paint)
      }
      schedule()
      playStatus('pending')
      Promise.resolve(video.play()).then(function () { playStatus('accepted') }, function () { playStatus('refused') })
    }

    return {
      track: track, mismatches: join.mismatches,
      close: function () {
        closed = true
        tiles.forEach(function (tile) {
          var video = tile.video
          if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(tile.request)
          else cancelAnimationFrame(tile.request)
          video.pause()
          video.srcObject = null
          video.parentNode.removeChild(video)
        })
      }
    }
  }

  root.HafaStageTiles = { open: open, align: align }
}(window, window.HafaStageWire))
