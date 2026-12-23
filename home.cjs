// The Vizio browser runs this file directly. No storage or TV controls. Only the opt-in trial can navigate.
(function () {
  'use strict'
  // Wrap the row so every favorite is at most three presses from Jellyfin.
  function move(i, key) {
    if (key === 37) return (i + 6) % 7
    if (key === 39) return (i + 1) % 7
    return i
  }
  // Chamorro greeting for the hour in Guam.
  function greet(hour) {
    return hour >= 4 && hour < 12 ? 'Buenas dias' : hour >= 12 && hour < 18 ? 'Buenas tatdes' : 'Buenas noches'
  }
  // Shared with the host through the CommonJS export below.
  var MAX_PHOTOS = 150
  function validCount(n) { return n >= 1 && n <= MAX_PHOTOS && n % 1 === 0 }
  // Shuffle indexes only. The page needs at most two full-size images.
  function shuffled(count) {
    var order = []
    for (var i = 0; i < count; i++) order.push(i)
    for (var j = 0; j < count - 1; j++) {
      var k = j + Math.floor(Math.random() * (count - j))
      var tmp = order[j]
      order[j] = order[k]
      order[k] = tmp
    }
    return order
  }
  function photoCount(root) {
    var n = Number(root && root.getAttribute && root.getAttribute('data-photos'))
    return validCount(n) ? n : 0
  }
  if (typeof module !== 'undefined') {
    module.exports = move
    move.greet = greet
    move.photoCount = photoCount
    move.MAX_PHOTOS = MAX_PHOTOS
    return
  }
  // Keep the decoded image itself. A second CSS URL fetch could repeat a
  // no-store request at the instant the viewer should see the next frame.
  var PHOTO_TIMING = { rotate: 8000, fade: 1200 }
  // Copy the center crop into a small canvas once. A portrait and its
  // soft background then share the same request, decode and fade.
  function layer(image) { return image.portrait || image }
  function frame(image, host) {
    if (!(image.naturalHeight > image.naturalWidth)) return
    var portrait = document.createElement('div')
    portrait.className = 'portrait'
    var canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    var context = canvas.getContext && canvas.getContext('2d')
    if (context) {
      var width = image.naturalWidth, height = width * canvas.height / canvas.width
      context.drawImage(image, 0, (image.naturalHeight - height) / 2, width, height, 0, 0, canvas.width, canvas.height)
      portrait.appendChild(canvas)
    }
    host.replaceChild(portrait, image)
    portrait.appendChild(image)
    image.portrait = portrait
  }
  function backdrop() {
    var root = document.querySelector && document.querySelector('main')
    var host = document.getElementById('backdrop')
    if (!host || typeof Image === 'undefined') return
    var count = photoCount(root), key = null, order, index = 0, stopped = false
    var front = null, next = null, retiring = null, ready = false
    var rotation = null, deadline, retry, cleanup
    function discard(image) {
      if (!image) return
      image.onload = image.onerror = null
      image.removeAttribute('src')
      var node = layer(image)
      if (node.parentNode === host) host.removeChild(node)
      image.portrait = null
    }
    function reset() {
      clearTimeout(rotation)
      clearTimeout(deadline)
      clearTimeout(retry)
      clearTimeout(cleanup)
      discard(front)
      discard(next)
      discard(retiring)
      front = next = retiring = rotation = key = null
      ready = false
    }
    function stop() { stopped = true; reset() }
    function visible() {
      if (/(^| )ended( |$)/.test(document.body && document.body.className || '')) stop()
      return !stopped && key && !document.hidden
    }
    function show() {
      if (!visible() || !ready || rotation !== null) return
      var fade = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0 : PHOTO_TIMING.fade
      retiring = front
      front = next
      next = null
      ready = false
      layer(front).style.transitionDuration = (retiring ? fade : 0) + 'ms'
      layer(front).className = front.portrait ? 'portrait on' : 'on'
      if (count === 1) return
      rotation = setTimeout(function () { rotation = null; show() }, PHOTO_TIMING.rotate)
      if (!retiring) return preload()
      layer(retiring).style.transitionDuration = fade + 'ms'
      layer(retiring).className = retiring.portrait ? 'portrait' : ''
      cleanup = setTimeout(function () {
        discard(retiring)
        retiring = null
        preload()
      }, fade)
    }
    function preload() {
      if (!visible() || next || retiring || !count || (front && count === 1)) return
      var image = next = new Image()
      image.alt = ''
      image.decoding = 'async'
      function failed() {
        if (next !== image) return
        clearTimeout(deadline)
        next = null
        discard(image)
        // Avoid a busy loop if every image fails.
        retry = setTimeout(preload, 1000)
      }
      function decoded() {
        if (next !== image) return
        clearTimeout(deadline)
        image.onload = image.onerror = null
        try { frame(image, host) } catch (_) { return failed() }
        ready = true
        show()
      }
      image.onerror = failed
      image.onload = function () {
        if (next !== image) return
        if (typeof image.decode !== 'function') return decoded()
        image.decode().then(decoded, failed)
      }
      deadline = setTimeout(failed, 15000)
      image.src = '/photos/' + key + '/' + order[index]
      index = (index + 1) % count
      host.appendChild(image)
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { show(); preload() }
    })
    window.hafaBackdrop = {
      key: function (value, available) {
        if (stopped || !/^[0-9a-f]{32}$/.test(value)) return
        // The first HTML response can precede the background folder scan.
        if (!count && validCount(available)) count = available
        if (!count || key === value) return
        reset()
        key = value
        order = shuffled(count)
        index = 0
        preload()
      },
      end: stop
    }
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
      if (code === 37 || code === 39) tiles[move(current, code)].focus()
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
    if (dateLine) dateLine.textContent = days[now.getUTCDay()] + ', ' + months[now.getUTCMonth()] + ' ' + now.getUTCDate()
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
