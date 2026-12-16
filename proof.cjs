// Loaded only by the isolated HTTPS trial, after the navigation script.
(function () {
  'use strict'
  var buttons = document.querySelectorAll('nav button')
  var status = document.getElementById('status')
  var check = document.getElementById('check')
  var first = buttons[0]
  var origin = location.origin
  var session, pair, comparison, timer
  var ended = false, active = false, sending = false, moved = false, selected = false
  var encoder, api

  function end(success) {
    if (ended) return
    ended = true
    pair = null
    clearTimeout(timer)
    first.setAttribute('aria-disabled', 'true')
    check.textContent = 'Test ended'
    status.textContent = success === true ? 'Jellyfin choice verified. No app opened. Press Home.' :
      'Test ended without confirmation. Press Home and ask for a fresh test.'
  }
  function bytes(parts) { return encoder.encode(JSON.stringify(parts)) }
  function base64(buffer) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buffer))) }
  function request(path, body) {
    return fetch(path, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body), credentials: 'omit', redirect: 'error', cache: 'no-store'
    }).then(function (response) {
      if (!response.ok || ended) throw Error()
      return response.json()
    })
  }
  function watchdog() {
    clearTimeout(timer)
    timer = setTimeout(end, 9000)
  }
  function send(event, publicKey) {
    if (ended || sending) return
    sending = true
    var data = bytes([origin, session.id, session.challenge, event])
    return api.sign({name: 'ECDSA', hash: 'SHA-256'}, pair.privateKey, data).then(function (signature) {
      if (ended || document.hidden) throw Error()
      return request('/event', [event, publicKey || null, base64(signature)])
    }).then(function (reply) {
      if (ended) return
      sending = false
      if (event === 'Jellyfin') return end(reply.state === 'simulated')
      if (!reply.challenge) throw Error()
      session.challenge = reply.challenge
      watchdog()
      if (!active && reply.state === 'active') {
        active = true
        first.setAttribute('aria-disabled', 'false')
        check.textContent = 'Test only · No apps open'
        status.textContent = 'Press OK on Jellyfin to verify one choice.'
      }
      if (selected) return send('Jellyfin')
      setTimeout(function () {
        if (ended || selected) return
        var next = moved ? 'move' : 'pulse'
        moved = false
        send(next)
      }, active ? 2000 : 500)
    }).catch(end)
  }

  function choose() {
    if (ended || !active || selected) return
    if (document.activeElement !== first) {
      status.textContent = 'Only Jellyfin is available for this test.'
      return
    }
    selected = true
    status.textContent = 'Checking your choice…'
    send('Jellyfin')
  }
  document.addEventListener('keydown', function (e) {
    if (e.keyCode === 13 || e.key === 'Enter') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!e.repeat) choose()
    } else if (active && ((e.keyCode >= 37 && e.keyCode <= 40) ||
        /^Arrow(Left|Up|Right|Down)$/.test(e.key))) moved = true
  }, true)
  for (var i = 0; i < buttons.length; i++) {
    buttons[i].onclick = function () { this.focus(); choose() }
    buttons[i].addEventListener("focus", function () {
      if (!ended && active && !selected) status.textContent = this === first ?
        'Press OK to verify Jellyfin.' : 'Only Jellyfin is available for this test.'
    })
  }
  window.addEventListener('pagehide', end)
  document.addEventListener('visibilitychange', function () { if (document.hidden) end() })
  status.textContent = 'Checking the TV connection…'
  check.textContent = 'No apps will open'
  watchdog()
  try {
    if (!window.isSecureContext || document.hidden || document.activeElement !== first) return end()
    api = window.crypto.subtle
    encoder = new TextEncoder()
    request('/begin', null).then(function (start) {
      session = start
      return api.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify'])
    }).then(function (keys) {
      if (ended || keys.privateKey.extractable !== false) throw Error()
      pair = keys
      return api.exportKey('spki', pair.publicKey)
    }).then(function (buffer) {
      var pub = base64(buffer)
      return api.digest('SHA-256', bytes([origin, session.id, pub])).then(function (digest) {
        if (ended || document.hidden || document.activeElement !== first) throw Error()
        comparison = Array.prototype.map.call(new Uint8Array(digest, 0, 6), function (n) {
          return ('0' + n.toString(16)).slice(-2)
        }).join('')
        status.textContent = 'Match on Mac: ' + comparison.match(/..../g).join(' ')
        return send('focus', pub)
      })
    }).catch(end)
  } catch (_) { end() }
})()
