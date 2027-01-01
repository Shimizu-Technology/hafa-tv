/* One signed TV check. The controller in tv.js owns the heartbeat and the way back. */
(function (root) {
  'use strict'

  var MAX_MS = 60000
  var DOWNLOAD_BYTES = 8 * 1024 * 1024
  var check = root.HafaTvCheck = {}

  function clock() { return performance.now() }
  function whole(n, max) { return Math.max(0, Math.min(max, Math.round(Number(n) || 0))) }
  function bit(value) { return value ? 1 : 0 }
  function safe(run, fallback) {
    try { return run() } catch (_) { return fallback }
  }

  function stats(gaps) {
    if (!gaps.length) throw new Error('no samples')
    gaps.sort(function (a, b) { return a - b })
    function at(p) { return gaps[Math.max(0, Math.ceil(gaps.length * p) - 1)] }
    return [whole((at(0.5) + gaps[Math.floor(gaps.length * 0.5)]) / 2, MAX_MS), whole(at(0.95), MAX_MS)]
  }

  // Measure presentation-clock gaps and, for GL, CPU time through the synchronous readback.
  function frames(task, draw, sync) {
    return new Promise(function (resolve, reject) {
      var previous, first, id
      var warm = sync ? 3 : 0
      var slowInARow = 0
      var gaps = []
      var drawing = []
      task.clean(function () { cancelAnimationFrame(id) })
      function frame(time) {
        if (task.stopped()) return
        if (first !== undefined && time - first >= 3000 && gaps.length) {
          resolve([gaps.length].concat(stats(gaps), sync ? stats(drawing) : []))
          return
        }
        var start = clock()
        try { draw(first === undefined ? 0 : (time - first) / 1000) } catch (error) { reject(error); return }
        var ms = clock() - start
        // A driver may compile on the first pictures, and one hiccup says nothing about the rest.
        slowInARow = !warm && ms > 400 ? slowInARow + 1 : 0
        if (sync && (ms > 2000 || slowInARow === 3)) return reject(slow('draw', ms))
        if (warm) warm--
        else {
          if (first === undefined) first = time
          if (previous !== undefined && time > previous) gaps.push(time - previous)
          if (sync) drawing.push(ms)
          previous = time
        }
        id = requestAnimationFrame(frame)
      }
      id = requestAnimationFrame(frame)
    })
  }

  function slow(phase, ms) {
    var error = new Error('slow graphics')
    error.slow = [phase, whole(ms, MAX_MS)]
    return error
  }

  function request(task, url, method, body, binary, ms) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest()
      xhr.open(method, url)
      if (binary) xhr.responseType = 'arraybuffer'
      if (body) xhr.setRequestHeader('Content-Type', 'application/json')
      xhr.timeout = ms
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response)
        else reject(new Error('request'))
      }
      xhr.onabort = xhr.onerror = xhr.ontimeout = function () { reject(new Error('request')) }
      if (task) task.clean(function () {
        if (xhr.readyState !== 4) xhr.abort()
      })
      xhr.send(body || null)
    })
  }

  function syntax(task, name) {
    return new Promise(function (resolve) {
      var script = document.createElement('script')
      if (name === 'module') script.type = 'module'
      script.src = '/screen/check/' + name + '.js'
      script.onload = function () { resolve(bit(root.HafaTvSyntax[name])) }
      script.onerror = function () { resolve(0) }
      // A missing parser feature is normal. A stuck fetch must leave the other engine facts intact.
      var timer = setTimeout(function () { resolve(0) }, 850)
      task.clean(function () {
        clearTimeout(timer)
        if (script.parentNode) script.parentNode.removeChild(script)
      })
      document.head.appendChild(script)
    })
  }

  function browser() {
    var ua = navigator.userAgent || ''
    var match = /(Edg|Edge|Chrome|Chromium|CriOS|Firefox|FxiOS|Version|AppleWebKit)\/(\d+)/g
    var found, name, major = 0, family = 'other'
    while ((found = match.exec(ua))) {
      name = found[1]
      if (/^(Edg|Edge)$/.test(name)) family = 'edge'
      else if (/^(Chrome|Chromium|CriOS)$/.test(name)) family = 'chromium'
      else if (/^(Firefox|FxiOS)$/.test(name)) family = 'firefox'
      else if (family !== 'other' && name !== 'Version') continue
      else if (family !== 'other' && family !== 'webkit') continue
      else family = 'webkit'
      major = whole(found[2], 10000)
    }
    return [family, major]
  }

  function engine(task) {
    var ua = browser()
    var wasm = safe(function () {
      return bit(root.WebAssembly && root.WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0])))
    }, 0)
    // A function containing v128.const and returning that vector. Validate native bytecode.
    var simd = wasm && safe(function () {
      return bit(root.WebAssembly.validate(new Uint8Array([
        0,97,115,109,1,0,0,0, 1,5,1,96,0,1,123, 3,2,1,0,
        10,22,1,20,0,253,12,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,11
      ])))
    }, 0)
    var isolated = bit(root.crossOriginIsolated)
    var sab = bit(typeof root.SharedArrayBuffer === 'function')
    var threads = wasm && sab && safe(function () {
      return bit(new root.WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer instanceof root.SharedArrayBuffer)
    }, 0)
    var Audio = root.AudioContext || root.webkitAudioContext
    var audio = safe(function () { return Audio ? new Audio() : null }, null)
    if (audio) task.clean(function () { Promise.resolve(audio.close()).catch(function () {}) })
    var output = safe(function () {
      return audio && audio.state === 'running' && typeof audio.outputLatency === 'number'
        ? whole(audio.outputLatency * 1000, MAX_MS) : 'unknown'
    }, 'unknown')
    root.HafaTvSyntax = {}
    return Promise.all([syntax(task, 'module'), syntax(task, 'async'), syntax(task, 'fields')]).then(function (js) {
      return ua.concat([
        whole(innerWidth, 32768), whole(innerHeight, 32768), whole(devicePixelRatio * 100, 6400),
        whole(navigator.hardwareConcurrency, 4096), whole(navigator.deviceMemory * 1024, 1048576),
        wasm, simd, isolated, sab, threads
      ], js, [
        bit(typeof root.OffscreenCanvas === 'function'), safe(function () { return bit(navigator.gpu) }, 0),
        bit(Audio), output, bit(navigator.getGamepads || navigator.webkitGetGamepads)
      ])
    })
  }

  function ping(task, url) {
    var gaps = []
    function lap() {
      if (task.stopped()) return
      var start = clock()
      return request(task, url, 'GET', null, false, 1400).then(function () {
        gaps.push(clock() - start)
        return gaps.length === 20 ? [20].concat(stats(gaps)) : lap()
      })
    }
    return lap()
  }

  function bulk(task, url) {
    var start = clock()
    return request(task, url, 'GET', null, true, 4700).then(function (bytes) {
      if (!bytes || bytes.byteLength !== DOWNLOAD_BYTES) throw new Error('short download')
      return [bytes.byteLength, whole(clock() - start, MAX_MS)]
    })
  }

  function panel() {
    var cover = document.createElement('aside')
    cover.className = 'tv-check'
    cover.setAttribute('aria-label', 'TV picture check')
    // All content here is fixed. No network reply enters the card.
    cover.innerHTML = '<div class="tv-check-card"><h1>Checking the picture…</h1>' +
      '<p class="tv-check-time"></p><div class="tv-check-picture"></div>' +
      '<p class="tv-check-step" role="status"></p><p class="tv-check-back">Back returns to photos</p></div>'
    document.body.appendChild(cover)
    return {
      step: cover.querySelector('.tv-check-step'),
      time: cover.querySelector('.tv-check-time'),
      picture: cover.querySelector('.tv-check-picture'),
      remove: function () { if (cover.parentNode) cover.parentNode.removeChild(cover) }
    }
  }

  function start(key, remaining, photos) {
    var begin = clock()
    // Give the signed End game and last log line a head start on the independent server deadline.
    var allowed = Math.max(1, Math.min(57000, remaining - 3000))
    var card = panel()
    var path = '/tv-check/' + key + '/'
    var stopped = false
    var finishing = false
    var endTimer, ticker, current
    var lines = []

    function say(fields) {
      var sent = request(null, path + 'line', 'POST', JSON.stringify(fields), false, 650).catch(function () {})
      lines.push(sent)
      return sent
    }

    function stop() {
      if (stopped) return
      stopped = true
      if (current) current()
      clearTimeout(endTimer)
      clearInterval(ticker)
      card.remove()
    }

    function finish(status) {
      if (stopped || finishing) return
      finishing = true
      stop()
      say(['end', status, whole(clock() - begin, MAX_MS)])
      // A slow or failed line write can't keep the TV here.
      var lastCall = setTimeout(photos, 220)
      Promise.all(lines).then(function () { clearTimeout(lastCall); photos() })
    }

    function showTime() {
      var seconds = Math.max(0, Math.ceil((allowed - (clock() - begin)) / 1000))
      card.time.textContent = seconds + (seconds === 1 ? ' second remaining' : ' seconds remaining')
    }
    showTime()
    ticker = setInterval(showTime, 250)
    endTimer = setTimeout(function () { finish('timeout') }, allowed)

    var jobs = []
    function add(name, label, limit, work, scene) { jobs.push([name, label, limit, work, scene]) }
    add('engine', 'Browser', 1400, engine)
    add('gl1', 'WebGL 1', 1100, function (task) { return check.graphics.probe(task, 1) })
    add('gl2', 'WebGL 2', 1100, function (task) { return check.graphics.probe(task, 2) })
    add('video', 'Video features', 450, function () { return check.video.features() })
    ;['baseline', 'main', 'high', 'hevc', 'vp9', 'av1'].forEach(function (codec) {
      add(codec, 'Video formats', 900, function () { return check.video.codec(codec) })
    })
    add('rtc', 'Video call features', 900, function (task) { return check.video.rtc(task) })
    add('ping', 'Connection delay', 3800, function (task) { return ping(task, path + 'ping') })
    add('bulk', 'Download speed', 5000, function (task) { return bulk(task, path + 'bulk') })
    add('clip', 'Video playback', 5000, function (task) { return check.video.clip(task, path + 'clip') })
    add('loopback', 'Video call picture', 4100, function (task) { return check.video.loopback(task) })
    add('canvas', 'Canvas picture', 4000, function (task) { return check.graphics.canvas(task) })
    var skipScenes = false
    ;[720, 1080].forEach(function (height) {
      ;['light', 'game', 'bloom'].forEach(function (scene) {
        add(scene + height, '3D · ' + height + 'p · ' + { light: 'Light', game: 'Game', bloom: 'Effects' }[scene],
          7000, function (task) { return check.graphics.scene(task, height, scene) }, true)
      })
    })

    function next(index) {
      if (stopped) return
      if (index === jobs.length) return finish('ok')
      var job = jobs[index]
      if (job[4] && skipScenes) {
        say([job[0], 'skipped']).then(function () { next(index + 1) })
        return
      }
      var cleaners = []
      var settled = false
      var timer
      card.step.textContent = job[1]
      function clear() {
        settled = true
        clearTimeout(timer)
        cleaners.forEach(function (clean) { safe(clean) })
        card.picture.textContent = ''
      }
      function settle(status, fields) {
        if (settled || stopped) return
        clear()
        if (job[4] && (status === 'slow' || status === 'timeout')) skipScenes = true
        var sent = say([job[0], status].concat(fields || []))
        if (skipScenes) sent.then(function () { next(index + 1) })
        else setTimeout(function () { next(index + 1) }, 0)
      }
      current = clear
      timer = setTimeout(function () { settle('timeout') }, job[2])
      var task = {
        stopped: function () { return settled || stopped },
        clean: function (fn) { if (settled) safe(fn); else cleaners.push(fn) },
        show: function (el) { card.picture.appendChild(el); return el }
      }
      Promise.resolve().then(function () { return job[3](task) }).then(function (fields) {
        if (fields === null) settle('missing')
        else settle('ok', fields)
      }, function (error) {
        if (job[4] && error && error.slow) settle('slow', error.slow)
        else settle('error')
      })
    }
    setTimeout(function () { next(0) }, 0)
    return { stop: stop, back: function () { finish('back') } }
  }

  check.start = start
  check.frames = frames
  check.slow = slow
  check.request = request
  check.whole = whole
  check.bit = bit
  check.safe = safe
}(window))
