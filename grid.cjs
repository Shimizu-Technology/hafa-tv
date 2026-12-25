// Load after home.cjs on the isolated signed grid page.
(function () {
  'use strict'
  var names = ['Jellyfin', 'YouTube', 'Disney+', 'Netflix', 'Hulu', 'Spotify', 'Peacock', 'Paramount+', 'Starz']
  var buttons = document.querySelectorAll('nav button')
  var status = document.getElementById('status')
  var focused = document.getElementById('focused')
  var icons = ['jellyfin', 'youtube', 'disney', 'netflix', 'hulu', 'spotify', 'peacock', 'paramount', 'starz']
  var requestedIcons = []
  var iconFailures = []
  var check = document.getElementById('check')
  var origin = location.origin
  var session, pair, api, encoder, watchdog, pulse, photoKey = null
  // home.cjs owns the photo backdrop. It shows photos only with a key from this session.
  var backdrop = window.hafaBackdrop || null
  var ended = false, active = false, sending = false, moved = false, held = false, answering = false
  var unattended = false
  var selected = null, jellyfinDestination, gamesDestination, choiceRequest
  var gamesState = 'down', gamesOpening = false, gamesAskPending = false, gamesOpeningTimer = null
  var gamesBtn = null
  var started = performance.now(), contact = started, input = started
  var PHOTO_LEASE = 8000
  // How long "Reconnecting…" stays before the page asks for Home. The Mac needs about half a
  // minute to open Hafa TV again, and tries more than once in this time.
  var RECONNECT = 180000
  var comesBack = false

  var openingDeadline = started + 10000

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key)
  }
  function hostName(value) {
    if (typeof value !== 'string' || value.length > 253 || !/^[a-z]/.test(value)) return false
    var labels = value.split('.')
    var last = labels[labels.length - 1]
    return labels.length >= 2 && last !== 'localhost' && /^[a-z]+$/.test(last) &&
      labels.every(function (label) {
        return /^[a-z0-9-]{1,63}$/.test(label) && label.charAt(0) !== '-' && label.charAt(label.length - 1) !== '-'
      })
  }
  function ipv4(value) {
    if (typeof value !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false
    return value.split('.').every(function (part) {
      return String(Number(part)) === part && Number(part) <= 255
    })
  }
  function dropPictures() {
    photoKey = null
    if (backdrop) backdrop.end()
    for (var n = 0; n < requestedIcons.length; n++) {
      var icon = requestedIcons[n]
      if (!icon) continue
      icon.onload = icon.onerror = null
      icon.removeAttribute('src')
      if (icon.parentNode) icon.parentNode.removeChild(icon)
    }
  }
  function close() {
    ended = true
    if (focused) focused.textContent = ''
    pair = session = null
    if (choiceRequest) choiceRequest.abort()
    clearTimeout(watchdog)
    clearTimeout(pulse)
    clearTimeout(gamesOpeningTimer)
    gamesOpening = false
    gamesAskPending = false
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute('aria-disabled', 'true')
    if (gamesBtn) gamesBtn.setAttribute('aria-disabled', 'true')
  }
  // This page can't sign in twice, but the Mac opens a new one by itself once it has missed this
  // one for a while. Say so and keep the photos, and ask for Home only when that didn't happen.
  // An unconfirmed Jellyfin may be on its way to the screen, so the Mac leaves that one alone.
  function lost(message) {
    if (ended) return
    if (!comesBack || selected === 'Jellyfin') return end(message, comesBack)
    close()
    if (!backdrop || typeof backdrop.reconnect !== 'function' || !backdrop.reconnect()) dropPictures()
    photoKey = null
    if (document.body) document.body.className += ' reconnecting'
    check.textContent = 'Connection lost'
    if (focused) focused.textContent = 'Reconnecting…'
    status.textContent = selected ? message : 'Hafa TV comes back by itself'
    setTimeout(function () {
      ended = false
      end('Hafa TV couldn’t reconnect.', true)
    }, Math.max(1, contact + RECONNECT - performance.now()))
  }
  function end(message, disconnected) {
    if (ended) return
    close()
    // Take any household photo off the screen with the session. home.cjs stops rotating too.
    if (document.body) document.body.className += ' ended'
    dropPictures()
    check.textContent = disconnected ? 'Connection lost' : launcher ? 'Launcher ended' : 'Test ended'
    status.textContent = message + (unattended || comesBack ? ' Press Home to return.' : launcher ?
      ' Press Home and ask the operator to relaunch Hafa TV.' : ' Press Home and ask the operator for a fresh test.')
  }
  function failed() {
    lost(selected ? selected + ' choice unconfirmed.' : 'Connection unconfirmed.')
  }
  function deadline() {
    if (unattended && active) return contact + 9000
    return Math.min(contact + 9000, input + 300000, active ? started + 900000 : openingDeadline)
  }
  function live() {
    if (ended) return false
    if (document.hidden || performance.now() >= deadline()) {
      lost(selected ? selected + ' choice unconfirmed.' : launcher ? 'Launcher expired or host unreachable.' : 'Test expired or host unreachable.')
      return false
    }
    return true
  }
  function arm() {
    clearTimeout(watchdog)
    watchdog = setTimeout(function () {
      if (live()) arm()
    }, Math.max(1, deadline() - performance.now()))
  }
  function bytes(parts) { return encoder.encode(JSON.stringify(parts)) }
  function base64(buffer) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buffer))) }
  // Keep the original glyph until the browser can actually render the
  // JPEG. The server may only offer names from this fixed list.
  function loadIcons(key, offered) {
    if (!unattended || !offered || typeof Image === 'undefined') return
    var available = offered.split(',')
    icons.forEach(function (name, index) {
      if (requestedIcons[index] || available.indexOf(name) < 0) return
      var icon = requestedIcons[index] = new Image()
      icon.alt = ''
      function forget() {
        requestedIcons[index] = null
        icon.onload = icon.onerror = null
        icon.removeAttribute('src')
      }
      icon.onload = function () {
        if (ended) return
        if (key === photoKey) buttons[index].querySelector('.art').appendChild(icon)
        // The key changed while this loaded. Ask again with the next key.
        else forget()
      }
      icon.onerror = function () {
        iconFailures[index] = (iconFailures[index] || 0) + 1
        // A retired key fails the same way as a bad file, so retry a few times.
        if (!ended && iconFailures[index] < 5) forget()
      }
      icon.src = '/icons/' + key + '/' + name + '.jpg'
    })
  }
  function clearPhotos() {
    photoKey = null
    if (backdrop && typeof backdrop.clear === 'function') backdrop.clear()
  }
  function clearMessage() {
    if (backdrop && typeof backdrop.clearMessage === 'function') backdrop.clearMessage()
  }
  // Asked for every key. True when the tiles had faded off the photo, so this one only brings them back.
  // Decoration only: after a fault in the fade a key does what it always did.
  function wakes(key, repeat) {
    try { return !!backdrop && typeof backdrop.wake === 'function' && backdrop.wake(key, repeat) } catch (_) { return false }
  }
  function released(key) {
    try { if (backdrop && typeof backdrop.release === 'function') backdrop.release(key) } catch (_) {}
  }
  // What a choice or a game says must stay in sight, so the tiles don't fade until it is over.
  function holdTiles(on) {
    try { if (backdrop && typeof backdrop.hold === 'function') backdrop.hold(on) } catch (_) {}
  }
  function applyHome(reply, sentMono, sentWall) {
    var nowMono = performance.now(), nowWall = Date.now()
    if (!isFinite(sentMono) || !isFinite(sentWall) || !isFinite(nowMono) || !isFinite(nowWall) ||
        nowMono < sentMono || nowMono >= sentMono + PHOTO_LEASE ||
        nowWall < sentWall || nowWall >= sentWall + PHOTO_LEASE) {
      clearMessage()
      return
    }
    var home = reply && reply.home
    if (!home || typeof home !== 'object' || Array.isArray(home)) {
      clearMessage()
      return
    }
    if (typeof home.seconds === 'number' && isFinite(home.seconds) &&
        home.seconds >= 5 && home.seconds <= 60 && home.seconds === Math.floor(home.seconds)) {
      if (backdrop && typeof backdrop.speed === 'function') backdrop.speed(home.seconds)
    }
    // Decoration only: a fault in it must never end the photos.
    try { if (backdrop && typeof backdrop.theme === 'function') backdrop.theme(home.theme) } catch (_) {}
    var msg = home.message
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      clearMessage()
      return
    }
    var text = msg.text
    var left = msg.left
    if (typeof text !== 'string' || !text.length ||
        typeof left !== 'number' || !isFinite(left) || left <= 0) {
      clearMessage()
      return
    }
    var duration = Math.min(left, PHOTO_LEASE)
    var lease = {
      monoFrom: sentMono, monoUntil: sentMono + duration,
      wallFrom: sentWall, wallUntil: sentWall + duration
    }
    if (nowMono >= lease.monoUntil || nowWall >= lease.wallUntil) {
      clearMessage()
      return
    }
    if (backdrop && typeof backdrop.message === 'function') backdrop.message(text, lease)
  }
  function applyPhotos(response, sentMono, sentWall) {
    var key = response.headers && response.headers.get && response.headers.get('X-Hafa-Photos')
    if (!publishedPhotos) {
      if (key && /^[0-9a-f]{32}$/.test(key)) {
        photoKey = key
        if (backdrop) backdrop.key(key, Number(response.headers.get('X-Hafa-Photo-Count')))
        loadIcons(key, response.headers.get('X-Hafa-Icons'))
      }
      return
    }
    var nowMono = performance.now(), nowWall = Date.now()
    var lease = {
      monoFrom: sentMono, monoUntil: sentMono + PHOTO_LEASE,
      wallFrom: sentWall, wallUntil: sentWall + PHOTO_LEASE
    }
    if (!isFinite(sentMono) || !isFinite(sentWall) || !isFinite(nowMono) || !isFinite(nowWall) ||
        nowMono < lease.monoFrom || nowMono >= lease.monoUntil ||
        nowWall < lease.wallFrom || nowWall >= lease.wallUntil) {
      clearPhotos()
      return
    }
    if (!key || !/^[0-9a-f]{32}$/.test(key)) {
      clearPhotos()
      return
    }
    photoKey = key
    var rawCount = response.headers.get('X-Hafa-Photo-Count')
    var count = rawCount === null || rawCount === undefined || rawCount === '' ? 0 : Number(rawCount)
    if (count === 0 || count !== Math.floor(count) || count < 0) {
      if (backdrop) {
        if (typeof backdrop.clear === 'function') backdrop.clear()
        else backdrop.key(key, 0, lease)
      }
    } else if (backdrop) {
      backdrop.key(key, count, lease)
    }
    loadIcons(key, response.headers.get('X-Hafa-Icons'))
  }
  // After the key, so a request that comes with a new key loads under it. Decoration for the photos:
  // a fault here never ends them, and an answer without a request ends one on screen.
  function applyShow(reply, sentMono, sentWall) {
    if (!backdrop || typeof backdrop.show !== 'function') return
    var nowMono = performance.now(), nowWall = Date.now()
    var show = reply && reply.home && reply.home.show
    var fresh = isFinite(sentMono) && isFinite(sentWall) && isFinite(nowMono) && isFinite(nowWall) &&
      nowMono >= sentMono && nowMono < sentMono + PHOTO_LEASE && nowWall >= sentWall && nowWall < sentWall + PHOTO_LEASE
    try {
      if (fresh && show && typeof show === 'object' && !Array.isArray(show)) backdrop.show(show.ticket, show.left)
      else backdrop.show(null)
    } catch (_) {}
  }
  // When the photos on this page are from. Every answer has it anew, so none means no dates. Decoration too.
  function applyDates(reply, sentMono) {
    var nowMono = performance.now(), taken = reply && reply.home && reply.home.taken
    if (!backdrop || typeof backdrop.dates !== 'function' ||
        !isFinite(sentMono) || !(nowMono >= sentMono && nowMono < sentMono + PHOTO_LEASE)) return
    try { backdrop.dates(taken && typeof taken === 'object' && !Array.isArray(taken) ? taken : {}, sentMono) } catch (_) {}
  }
  function request(path, body) {
    var options = {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body), credentials: 'omit', redirect: 'error', cache: 'no-store'
    }
    if (photoKey) options.headers['X-Hafa-Photos'] = photoKey
    if (choiceRequest && body && body[0] === selected) options.signal = choiceRequest.signal
    var sentMono = performance.now(), sentWall = Date.now()
    return fetch(path, options).then(function (response) {
      // The Mac is there and refuses this page. That is no lost connection, so nothing says that these
      // photos may still be shown.
      if (!response.ok) dropPictures()
      if (!response.ok || !live()) throw Error()
      return Promise.resolve(response.json()).then(function (data) {
        return { data: data, response: response, sentMono: sentMono, sentWall: sentWall }
      })
    })
  }
  function describe(index) {
    var tile = session.tiles[index]
    if (unattended && focused) {
      focused.textContent = tile.name
      status.textContent = tile.enabled ? 'OK to open' : 'Unavailable · Choose another app'
      return
    }
    status.textContent = tile.enabled ? 'Press OK to ' + (launcher ? 'open ' : 'test ') + tile.name + '.' :
      (unattended ? tile.name + ' is unavailable. Choose another app.' :
        (tile.reason || tile.name + ' is unavailable. Choose another tile or press Home.'))
  }
  function describeGames() {
    if (gamesOpening) return
    if (unattended && focused) {
      focused.textContent = 'Games'
      status.textContent = gamesState === 'ready' ? 'OK to open' : "Games aren't ready. Try again in a minute."
      return
    }
    status.textContent = gamesState === 'ready' ? 'Press OK to open Games.' : "Games aren't ready. Try again in a minute."
  }
  function endGamesOpening() {
    clearTimeout(gamesOpeningTimer)
    gamesOpeningTimer = null
    gamesOpening = false
    gamesAskPending = false
    if (!ended) {
      holdTiles(false)
      if (focused) focused.textContent = ''
      status.textContent = "Games didn't open. Try again in a few seconds."
    }
  }
  function startGamesOpening(fromButton) {
    gamesOpening = true
    if (fromButton) gamesAskPending = true
    holdTiles(true)
    if (focused) focused.textContent = ''
    status.textContent = 'Opening games…'
    clearTimeout(gamesOpeningTimer)
    gamesOpeningTimer = setTimeout(function () {
      if (!ended && gamesOpening) endGamesOpening()
    }, 10000)
  }
  function applyGames(next) {
    if (next !== 'down' && next !== 'ready' && next !== 'opening') return
    var prev = gamesState
    var wasOpening = gamesOpening
    gamesState = next
    if (gamesBtn) {
      gamesBtn.setAttribute('aria-disabled', String(next !== 'ready'))
      gamesBtn.setAttribute('data-unavailable', String(next !== 'ready'))
    }
    if (next === 'opening') {
      if (!gamesOpening) startGamesOpening(false)
    } else if (wasOpening && !gamesAskPending) {
      endGamesOpening()
    } else if (!gamesOpening && prev !== 'opening' && next !== prev && gamesBtn && document.activeElement === gamesBtn) {
      describeGames()
    }
  }
  function send(event, publicKey) {
    if (!live() || sending) return
    sending = true
    var data = bytes([origin, session.id, session.challenge, event])
    return api.sign({name: 'ECDSA', hash: 'SHA-256'}, pair.privateKey, data).then(function (signature) {
      if (!live()) return
      return request('/event', [event, publicKey || null, base64(signature)])
    }).then(function (result) {
      if (!live()) return
      var reply = result.data
      sending = false
      if (gamesDestination && reply && typeof reply === 'object' && !Array.isArray(reply) && reply.state === 'gameHandoff') {
        if (reply.destination !== gamesDestination || Object.keys(reply).length !== 2) return failed()
        clearTimeout(gamesOpeningTimer)
        gamesOpeningTimer = null
        gamesOpening = false
        gamesAskPending = false
        choiceRequest = null
        end('Opening games…')
        try { location.replace(gamesDestination) } catch (_) {
          status.textContent = 'Press Home to try again.'
        }
        return
      }
      if (event === selected) {
        if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return failed()
        if (unattended && selected === 'Vizio Home' && reply.state === 'vizioHome') {
          choiceRequest = null
          return end('Opening Vizio Home…')
        }
        if (mode === 'jellyfin' || (mode === 'combined' && selected === 'Jellyfin')) {
          if (selected !== 'Jellyfin' || reply.state !== 'jellyfinHandoff' ||
              reply.destination !== jellyfinDestination || Object.keys(reply).length !== 2) return failed()
          choiceRequest = null
          end(unattended ? 'Opening Jellyfin…' : 'Jellyfin opening needs confirmation on the Mac.')
          try { location.replace(jellyfinDestination) } catch (_) {
            status.textContent = unattended ? 'Press Home to try again.' : 'Jellyfin opening unconfirmed. Press Home and ask the operator for help.'
          }
          return
        }
        if ((mode === 'native' || mode === 'combined') && selected !== 'Jellyfin') {
          if (Object.keys(reply).length !== 1) return failed()
          choiceRequest = null
          if (reply.state === 'alreadyOpen') return end(selected + ' · Already open.')
          if (reply.state === 'preDispatchFailed') return lost('Could not check the current app. Nothing was sent.')
          if (reply.state === 'nativeChoice') return end(unattended ? 'Opening ' + selected + '…' : selected + ' choice received. Check the result on the Mac.')
          return failed()
        }
        if (launcher) return failed()
        if (reply.state !== 'simulated' || Object.keys(reply).length !== 1) return failed()
        return end(selected + ' choice verified. No app opened.')
      }
      if (!reply || typeof reply !== 'object' || Array.isArray(reply) ||
          typeof reply.challenge !== 'string' || !reply.challenge ||
          (reply.state !== 'active' && (active || reply.state !== 'comparing'))) throw Error()
      // The fixed host alone decides when both screens can compare. Allow
      // for focus before launch acceptance. Pulses never reset this ceiling.
      if (event === 'focus' && session.separateMatch === true && reply.state === 'comparing') {
        openingDeadline = started + 10000 + 30000
      }
      if (!active && reply.state === 'active') {
        if (document.activeElement !== buttons[0]) return failed()
      }
      session.challenge = reply.challenge
      contact = performance.now()
      if (!active && reply.state === 'active') {
        active = true
        if (comesBack && backdrop && typeof backdrop.keep === 'function') backdrop.keep(RECONNECT)
        for (var i = 0; i < names.length; i++) {
          buttons[i].setAttribute('aria-disabled', String(!session.tiles[i].enabled))
          buttons[i].setAttribute('data-unavailable', String(!session.tiles[i].enabled))
        }
        check.textContent = unattended ? 'Shared TV · Sign out after watching' : mode === 'native' ? 'Favorites · Choose an app' :
          launcher ? 'Shared TV · Sign out after watching' : 'Test only · No apps open'
        describe(0)
        // Opt-in: answer this reply's challenge at once. The host reports
        // ready only after that pulse, so a choice always follows it.
        answering = session.activationPulse === true
      }
      if (reply.state === 'active' && (event === 'pulse' || event === 'move' || (gamesDestination && event === 'Games'))) {
        if (publishedPhotos) applyHome(reply, result.sentMono, result.sentWall)
        applyPhotos(result.response, result.sentMono, result.sentWall)
        if (publishedPhotos) applyDates(reply, result.sentMono)
        if (publishedPhotos) applyShow(reply, result.sentMono, result.sentWall)
      }
      if (gamesDestination && reply.state === 'active') {
        applyGames(reply.games)
      }
      arm()
      if (selected) return send(selected)
      if (gamesAskPending) {
        gamesAskPending = false
        return send('Games')
      }
      if (answering) {
        answering = false
        return send('pulse')
      }
      pulse = setTimeout(function () {
        if (!live() || selected) return
        var next = moved ? 'move' : 'pulse'
        moved = false
        send(next)
      }, active ? (gamesOpening ? 500 : 2000) : unattended && performance.now() - started < 2000 ? 100 : 500)
    }).catch(failed)
  }
  function chooseGames() {
    if (!live() || !active || selected || gamesOpening || !gamesDestination) return
    input = performance.now()
    if (gamesState !== 'ready') {
      if (focused) focused.textContent = 'Games'
      status.textContent = "Games aren't ready. Try again in a minute."
      return
    }
    startGamesOpening(true)
    clearTimeout(pulse)
    if (!sending) {
      gamesAskPending = false
      send('Games')
    }
  }
  function choose() {
    if (!live() || !active || selected || gamesOpening) return
    if (gamesBtn && document.activeElement === gamesBtn) return chooseGames()
    var index = Array.prototype.indexOf.call(buttons, document.activeElement)
    if (index < 0) return
    input = performance.now()
    if (!session.tiles[index].enabled) return describe(index)
    selected = names[index]
    holdTiles(true)
    if (focused) focused.textContent = ''
    if (launcher) choiceRequest = new AbortController()
    clearTimeout(pulse)
    status.textContent = 'Checking ' + selected + '…'
    // A pending heartbeat owns the current challenge. Its reply sends the frozen choice.
    send(selected)
  }
  document.addEventListener('keydown', function (e) {
    var woke = wakes(e.keyCode || e.key, e.repeat)
    // Unattended: Back stays on Hafa TV. Home still reaches Vizio Home, the
    // remote's Input and Menu keys still reach inputs and settings.
    if (unattended && active && !selected &&
        (e.key === 'Backspace' || e.key === 'Escape' || e.key === 'BrowserBack' ||
         e.key === 'GoBack' || e.key === 'Back' || e.keyCode === 461 || e.keyCode === 10009 || e.keyCode === 4 || e.keyCode === 8 || e.keyCode === 27) && live()) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    var enter = e.keyCode === 13 || e.key === 'Enter'
    var arrow = (e.keyCode >= 37 && e.keyCode <= 40) || /^Arrow(Left|Up|Right|Down)$/.test(e.key)
    // The browser itself would press the hidden button with Space and move on with Tab.
    if (woke && (e.keyCode === 32 || e.keyCode === 9 || e.key === ' ' || e.key === 'Tab')) e.preventDefault()
    if (!enter && !arrow) return
    if (gamesOpening) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    if (arrow && live() && active && !selected) {
      moved = true
      input = performance.now()
      // A waking arrow is input like any other. It only doesn't move.
      if (!woke) return // home.cjs handles grid movement locally
    }
    e.preventDefault()
    e.stopImmediatePropagation()
    if (enter && !held && !e.repeat && !woke) {
      held = true
      choose()
    }
  }, true)
  document.addEventListener('keyup', function (e) {
    if (e.keyCode === 13 || e.key === 'Enter') held = false
    released(e.keyCode || e.key)
  })
  window.addEventListener('blur', function () { held = false; released() })
  window.addEventListener('pagehide', failed)
  document.addEventListener('visibilitychange', function () { if (document.hidden) failed() })
  document.addEventListener('freeze', function () { if (publishedPhotos) { clearPhotos(); clearMessage() } })
  window.addEventListener('freeze', function () { if (publishedPhotos) { clearPhotos(); clearMessage() } })
  function bind(button, index) {
    button.onclick = function () {
      if (!live() || !active || selected || gamesOpening || held || wakes()) return
      button.focus()
      choose()
    }
    button.addEventListener('focus', function () {
      if (live() && active && !selected && !gamesOpening) describe(index)
    })
  }
  for (var i = 0; i < buttons.length; i++) bind(buttons[i], i)
  status.textContent = 'Checking the TV connection…'
  var root = document.getElementById('proof-trial')
  var local = root && root.getAttribute && root.getAttribute('data-jellyfin-local')
  var combined = root && root.getAttribute && root.getAttribute('data-combined-trial')
  var nativeOnly = root && root.getAttribute && root.getAttribute('data-native-trial')
  var publishedAttr = root && root.getAttribute && root.getAttribute('data-published-photos')
  var gamesHostAttr = root && root.getAttribute && root.getAttribute('data-games-host')
  var publishedPhotos = publishedAttr === 'true'
  comesBack = !!(root && root.getAttribute && root.getAttribute('data-comes-back') === 'true')
  var mode = combined === 'true' ? 'combined' : nativeOnly === 'true' ? 'native' : local ? 'jellyfin' : 'simulation'
  var launcher = mode !== 'simulation'
  if (gamesHostAttr != null) {
    gamesBtn = document.getElementById('games')
    if (gamesBtn) {
      gamesBtn.onclick = function () {
        if (!live() || !active || selected || gamesOpening || held || wakes()) return
        gamesBtn.focus()
        chooseGames()
      }
      gamesBtn.addEventListener('focus', function () {
        if (live() && active && !selected && !gamesOpening) describeGames()
      })
    }
  }
  check.textContent = mode === 'combined' || mode === 'native' ? 'Favorites · Waiting for the Mac' :
    local ? 'Jellyfin only · Waiting for the Mac' : 'No apps will open'
  arm()
  try {
    if (!window.isSecureContext || !root ||
        document.getElementById('jellyfin-trial') || buttons.length !== names.length ||
        (combined != null && (combined !== 'true' || !local)) ||
        (nativeOnly != null && (nativeOnly !== 'true' || local != null || combined != null)) ||
        (publishedAttr != null && publishedAttr !== 'true') ||
        (gamesHostAttr != null && (!hostName(gamesHostAttr) || !gamesBtn || mode !== 'combined')) ||
        document.activeElement !== buttons[0] || (local != null && !ipv4(local)) || !live()) return failed()
    if (gamesHostAttr != null) gamesDestination = 'https://' + gamesHostAttr + ':8757/'
    api = window.crypto.subtle
    encoder = new TextEncoder()
    request('/begin', null).then(function (result) {
      var start = result.data
      if (!live() || !start || typeof start !== 'object' || !start.id || !start.challenge ||
          !Array.isArray(start.tiles) || start.tiles.length !== names.length) throw Error()
      for (var i = 0; i < names.length; i++) {
        var tile = start.tiles[i]
        if (buttons[i].textContent !== names[i] || tile.name !== names[i] ||
            typeof tile.enabled !== 'boolean' || typeof tile.reason !== 'string' ||
            Object.keys(tile).length !== 3) throw Error()
      }
      var nativeMode = hasOwn(start, 'nativeTrial')
      var combinedMode = hasOwn(start, 'combinedTrial')
      if (combinedMode !== (mode === 'combined') || nativeMode !== (mode === 'native')) throw Error()
      if (nativeMode && (start.nativeTrial !== true || combinedMode || local ||
          start.tiles[0].enabled || typeof AbortController !== 'function')) throw Error()
      if (combinedMode && (start.combinedTrial !== true || nativeMode || !local)) throw Error()
      if (local) {
        var fixed = 'http://' + local + ':8753/web/index.html'
        if (typeof AbortController !== 'function' || start.jellyfinDestination !== fixed || !start.tiles[0].enabled ||
            (!combinedMode && start.tiles.slice(1).some(function (tile) { return tile.enabled }))) throw Error()
        jellyfinDestination = fixed
      } else if (hasOwn(start, 'jellyfinDestination')) throw Error()
      unattended = combinedMode && start.unattended === true
      if (gamesDestination) {
        if (!unattended || start.gamesDestination !== gamesDestination) throw Error()
      } else if (hasOwn(start, 'gamesDestination')) throw Error()
      session = start
      return api.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify'])
    }).then(function (keys) {
      if (!live() || keys.privateKey.extractable !== false) throw Error()
      pair = keys
      return api.exportKey('spki', pair.publicKey)
    }).then(function (buffer) {
      var pub = base64(buffer)
      return api.digest('SHA-256', bytes([origin, session.id, pub])).then(function (digest) {
        if (!live() || document.activeElement !== buttons[0]) return failed()
        var comparison = Array.prototype.map.call(new Uint8Array(digest, 0, 6), function (n) {
          return ('0' + n.toString(16)).slice(-2)
        }).join('')
        status.textContent = unattended ? 'Connecting…' : 'Match on Mac: ' + comparison.match(/..../g).join(' ')
        return send('focus', pub)
      })
    }).catch(failed)
  } catch (_) { failed() }
})()
