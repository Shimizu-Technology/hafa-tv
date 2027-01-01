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
    var flag = row['powerEfficient' + field[0].toUpperCase() + field.slice(1)]
    if (typeof flag === 'boolean') return flag ? 'yes' : 'no'
    var name = String(row[field.toLowerCase() + 'Implementation'] || '')
    if (/VideoToolbox|MediaCodec|D3D11|VAAPI|V4L2/i.test(name)) return 'yes'
    if (/OpenH264|libvpx|FFmpeg|software/i.test(name)) return 'no'
    return 'unknown'
  }

  root.HafaStageWire = { cells: CELLS, band: band, readBand: readBand, json: json, send: send, hardware: hardware }
}(window))
