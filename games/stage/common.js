/* Wire helpers shared by the stage and the ES5 TV receiver. */
(function (root) {
  'use strict'
  var CELLS = 18

  function band(g, width, number) {
    var cell = width / 40
    for (var i = 0; i < CELLS; i++) {
      var white = i === 1 || (i >= 2 && (number & (1 << (17 - i))))
      g.fillStyle = white ? '#fff' : '#000'
      g.fillRect(Math.round(i * cell), 0, Math.ceil(cell), Math.ceil(cell))
    }
  }

  function readBand(g, video) {
    var cell = video.videoWidth / 40
    if (cell < 4) return -1
    g.drawImage(video, 0, Math.floor(cell / 2), Math.round(cell * CELLS), 1, 0, 0, CELLS, 1)
    var data = g.getImageData(0, 0, CELLS, 1).data
    var dark = data[0], light = data[4], threshold = (dark + light) / 2
    if (light - dark < 100) return -1
    var value = 0
    for (var i = 2; i < CELLS; i++) value = (value << 1) | (data[i * 4] > threshold ? 1 : 0)
    return value
  }

  function json(url, body) {
    var options = { credentials: 'omit', cache: 'no-store', redirect: 'error' }
    if (body) {
      options.method = 'POST'
      options.headers = { 'Content-Type': 'application/json' }
      options.body = JSON.stringify(body)
    }
    return fetch(url, options).then(function (response) {
      if (!response.ok) throw new Error('signal')
      return response.json()
    })
  }

  function send(channel, data) {
    if (channel && channel.readyState === 'open' && channel.bufferedAmount < 16384) channel.send(JSON.stringify(data))
  }

  function hardware(row, field) {
    var name = String(row[field.toLowerCase() + 'Implementation'] || '')
    if (/OpenH264|libvpx|FFmpeg|software/i.test(name)) return 'no'
    var flag = row['powerEfficient' + field[0].toUpperCase() + field.slice(1)]
    if (typeof flag === 'boolean') return flag ? 'yes' : 'no'
    if (/ExternalDecoder|VideoToolbox|MediaCodec|D3D11|VAAPI|V4L2/i.test(name)) return 'yes'
    return 'unknown'
  }

  function jitterSource(inbound, track) {
    if (inbound && typeof inbound.jitterBufferDelay === 'number' &&
        typeof inbound.jitterBufferEmittedCount === 'number') return inbound
    return track
  }

  function bounds(values) {
    if (!values.length) return null
    values.sort(function (a, b) { return a - b })
    var mid = Math.floor(values.length / 2)
    var median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
    function rounded(value) { return Math.max(0, Math.min(60000, Math.round(value))) }
    return [rounded(median), rounded(values[Math.ceil(values.length * 0.95) - 1]), rounded(values[values.length - 1])]
  }

  function phaseTiming(phase, fps, mse) {
    var span = phase.lastSent - phase.firstSent + 1000 / (fps || 60)
    var gaps = phase.gaps.slice(), freezes = phase.freezes, worst = phase.worst
    var edges = phase.firstSeen === undefined ? [[span, phase.firstSent]] :
      [[phase.firstSeen - phase.firstSent, phase.firstSent], [phase.lastSent - phase.lastSeen, phase.lastSeen]]
    if (!mse) edges.forEach(function (edge) {
      if (edge[0] <= 100) return
      gaps.push(edge[0])
      freezes++
      if (!worst || edge[0] > worst[0]) worst = edge
    })
    return {
      fps10: Math.round(10000 * phase.shown / span),
      freezes: freezes, gaps: bounds(gaps), worst: worst
    }
  }

  // Chrome begins as if the line were a slow one, with pictures the size of a stamp, and takes half a minute to find out.
  function startFast(sdp, rate) {
    return sdp.replace(/^(a=fmtp:\d+ .*profile-level-id=42[^\r\n]*)/gim,
      '$1;x-google-start-bitrate=' + rate * 1000 + ';x-google-min-bitrate=' + Math.min(3000, rate * 1000))
  }

  function tileBox(settings, index) {
    var columns = settings.tiles === 1 ? 1 : 2
    var width = settings.width / columns
    var height = settings.height / (settings.tiles / columns)
    return { width: width, height: height, x: (index % columns) * width, y: Math.floor(index / columns) * height }
  }

  function targetSlop(target, fps) {
    return Math.max(16, 1000 / fps, target * 0.08)
  }

  root.HafaStageWire = {
    cells: CELLS, band: band, readBand: readBand, json: json, send: send,
    hardware: hardware, jitterSource: jitterSource, phaseTiming: phaseTiming, bounds: bounds,
    startFast: startFast, tileBox: tileBox, targetSlop: targetSlop, walkTargets: [1000, 700, 450, 300, 200, 130, 80, 50, 35]
  }
}(window))
