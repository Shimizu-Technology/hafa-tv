// The Vizio browser runs this file directly. No network, storage or TV controls.
(function () {
  'use strict'
  function move(i, key, columns) {
    var col = i % columns
    if (key === 37 && col > 0) return i - 1
    if (key === 39 && col < columns - 1 && i < 6) return i + 1
    if (key === 38 && i >= columns) return i - columns
    if (key === 40 && i - col + columns < 7) return Math.min(6, i + columns)
    return i
  }
  if (typeof module !== 'undefined') {
    module.exports = move
    return
  }

  var tiles = document.querySelectorAll('nav button')
  var status = document.getElementById('status')
  var current = 0
  var held = false
  var keys = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 }
  function select() {
    status.textContent = tiles[current].textContent + ' is unavailable during this navigation test. Try another tile.'
  }
  function bind(tile, index) {
    tile.setAttribute('aria-disabled', 'true')
    tile.onfocus = function () {
      current = index
      status.textContent = 'Navigation test only. Use the arrows to move and OK to check a tile.'
    }
    tile.onclick = function () { tile.focus(); select() }
  }
  for (var i = 0; i < tiles.length; i++) bind(tiles[i], i)
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || keys[event.key]
    if (code === 13) {
      event.preventDefault()
      if (!held && !event.repeat) select()
      held = true
    } else if (code >= 37 && code <= 40) {
      event.preventDefault()
      var columns = tiles[2].offsetTop === tiles[0].offsetTop ? 4 : 2
      tiles[move(current, code, columns)].focus()
    }
  })
  document.addEventListener('keyup', function (event) {
    if ((event.keyCode || keys[event.key]) === 13) held = false
  })
  window.onblur = function () { held = false }
  tiles[0].focus()
  function tick() {
    var now = new Date(Date.now() + 10 * 3600000)
    var h = now.getUTCHours()
    document.getElementById('clock').textContent = (h % 12 || 12) + ':' +
      ('0' + now.getUTCMinutes()).slice(-2) + (h < 12 ? ' AM' : ' PM') + ' · Guam'
  }
  tick()
  setInterval(tick, 15000)
  var api = window.crypto && window.crypto.subtle
  document.getElementById('check').textContent =
    (window.isSecureContext ? 'Secure context' : 'No secure context') +
    (api && typeof api.generateKey === 'function' ? ' · Key API visible' : ' · Key API unavailable')
})()
