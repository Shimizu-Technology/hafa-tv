// The Vizio browser runs this file directly. No storage or TV controls. Only the opt-in trial can navigate.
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
  var shortcut = !!document.getElementById('jellyfin-trial')
  var opening = false
  function select() {
    if (opening) return
    if (shortcut && current === 0) {
      opening = true
      status.textContent = 'Opening Jellyfin…'
      window.setTimeout(function () {
        status.textContent = 'Opening unconfirmed. Press Home and ask for a fresh trial.'
      }, 10000)
      window.location.replace('http://' + window.location.hostname + ':8753/web/index.html')
      return
    }
    if (shortcut) {
      status.textContent = tiles[current].textContent + ' is unavailable. Choose Jellyfin to start watching.'
      return
    }
    status.textContent = tiles[current].textContent + ' is unavailable during this navigation test. Try another tile.'
  }
  function bind(tile, index) {
    tile.setAttribute('aria-disabled', shortcut && index === 0 ? 'false' : 'true')
    tile.onfocus = function () {
      if (opening) return
      current = index
      if (document.getElementById('proof-trial')) return
      if (shortcut) {
        status.textContent = index === 0 ? 'Press OK to open Jellyfin.' : 'Only Jellyfin is available in this trial.'
        return
      }
      status.textContent = 'Navigation test only. Use the arrows to move and OK to check a tile.'
    }
    tile.onclick = function () { if (!opening) { tile.focus(); select() } }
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
      if (opening) return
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
  if (shortcut) {
    document.getElementById('check').textContent = 'Shared TV · Sign out after watching'
    return
  }
  var api = window.crypto && window.crypto.subtle
  document.getElementById('check').textContent =
    (window.isSecureContext ? 'Secure context' : 'No secure context') +
    (api && typeof api.generateKey === 'function' ? ' · Key API visible' : ' · Key API unavailable')
})()
