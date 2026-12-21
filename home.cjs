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
  // Chamorro greeting for the hour in Guam.
  function greet(hour) {
    return hour >= 4 && hour < 12 ? 'Buenas dias' : hour >= 12 && hour < 18 ? 'Buenas tatdes' : 'Buenas noches'
  }
  // Household photos served by the host as /photos/0 … /photos/n-1. The count is fixed when the host starts.
  function photoCount(root) {
    var n = Number(root && root.getAttribute && root.getAttribute('data-photos'))
    return n >= 1 && n <= 48 && n % 1 === 0 ? n : 0
  }
  if (typeof module !== 'undefined') {
    module.exports = move
    move.greet = greet
    move.photoCount = photoCount
    return
  }
  // Crossfade between two layers every 30 seconds. Starts after the launcher settles, keeps one
  // request in flight, skips a failed or slow photo and pauses while the page is hidden.
  function backdrop() {
    var root = document.querySelector && document.querySelector('main')
    var host = document.getElementById('backdrop')
    var count = photoCount(root)
    if (!host || !count || typeof Image === 'undefined') return
    var layers = [document.createElement('i'), document.createElement('i')]
    host.appendChild(layers[0])
    host.appendChild(layers[1])
    var index = Math.floor(Math.random() * count), front = 0, loading = null, shown = -1, rotation = null, stopped = false
    var key = null, started = false
    // grid.cjs hands over a key once the matched session answers a heartbeat, and ends the
    // backdrop with the page. Without a key there is nothing to show.
    window.hafaBackdrop = {
      key: function (value) {
        if (stopped) return
        var first = !key
        key = value
        if (first && started) show()
      },
      end: function () { stop() }
    }
    function ended() {
      return /(^| )ended( |$)/.test(document.body && document.body.className || '')
    }
    // Once the signed session ends, drop every photo, cancel any request and stop for good.
    function stop() {
      stopped = true
      key = null
      if (rotation) clearInterval(rotation)
      if (loading) { loading.src = ''; loading = null }
      for (var k = 0; k < layers.length; k++) { layers[k].style.backgroundImage = ''; layers[k].className = '' }
    }
    function show() {
      if (stopped) return
      if (ended()) return stop()
      if (!key || loading || document.hidden || (count === 1 && shown === 0)) return
      var image = new Image(), i = index, url = '/photos/' + key + '/' + i
      var give = setTimeout(function () {
        if (loading !== image) return
        loading = null
        image.src = ''
      }, 15000)
      loading = image
      image.onload = function () {
        clearTimeout(give)
        if (loading !== image) return
        loading = null
        if (ended()) return stop()
        shown = i
        front = 1 - front
        layers[front].style.backgroundImage = 'url("' + url + '")'
        layers[front].className = 'on'
        layers[1 - front].className = ''
      }
      image.onerror = function () { clearTimeout(give); if (loading === image) loading = null }
      image.src = url
      index = (index + 1) % count
    }
    setTimeout(function () {
      started = true
      show()
      if (!stopped) rotation = setInterval(show, 30000)
    }, 2500)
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
  var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December']
  var dateLine = document.getElementById('date')
  var greeting = document.getElementById('greeting')
  function tick() {
    var now = new Date(Date.now() + 10 * 3600000)
    var h = now.getUTCHours()
    document.getElementById('clock').textContent = (h % 12 || 12) + ':' +
      ('0' + now.getUTCMinutes()).slice(-2) + (h < 12 ? ' AM' : ' PM')
    if (dateLine) dateLine.textContent = days[now.getUTCDay()] + ', ' + months[now.getUTCMonth()] + ' ' + now.getUTCDate() + ' · Guam'
    if (greeting) greeting.textContent = greet(h)
  }
  tick()
  setInterval(tick, 15000)
  backdrop()
  if (shortcut) {
    document.getElementById('check').textContent = 'Shared TV · Sign out after watching'
    return
  }
  var api = window.crypto && window.crypto.subtle
  document.getElementById('check').textContent =
    (window.isSecureContext ? 'Secure context' : 'No secure context') +
    (api && typeof api.generateKey === 'function' ? ' · Key API visible' : ' · Key API unavailable')
})()
