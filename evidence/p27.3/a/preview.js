(function (root) {
  'use strict'
  var demo = root.BowlingTrial
  var stage = document.getElementById('stage'), controls = document.getElementById('controls')
  var play = document.getElementById('play'), poses = document.getElementById('poses')
  var music = document.getElementById('music'), sound = document.getElementById('sound')
  var audible = false
  var scenes = [demo.stills.title, demo.stills.throw, demo.stills.strike, demo.stills.results]
  var reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches
  var playing = false, sheet = false, at = 0, scene = 0, start = null, frame = 0, previousFrame = -1
  var fixed = /^\?still=(title|throw|strike|results|poses)$/.exec(root.location.search)

  function stop() {
    playing = false
    root.cancelAnimationFrame(frame)
    music.pause()
    play.textContent = 'Play'
  }

  function draw() {
    poses.setAttribute('aria-pressed', String(sheet))
    stage.setAttribute('aria-label', sheet
      ? 'Pip with arms raised, throwing, leaning, sitting on a stool and ducking.'
      : 'Coconut Bowling. Pip bowls a strike at sunset and wins with 124 points. Wren scores 86.')
    if (sheet) demo.poses()
    else demo.render(at, reduced)
  }

  function tick(now) {
    if (!playing) return
    if (start === null) start = now - at * 1000
    at = Math.min(demo.duration, (now - start) / 1000)
    scene = at < 2.85 ? 0 : at < 5.52 ? 1 : at < 7.06 ? 2 : 3
    var picture = Math.floor(at * 30)
    if (picture !== previousFrame) {
      demo.render(picture / 30, reduced)
      previousFrame = picture
    }
    if (at >= demo.duration) stop()
    else frame = root.requestAnimationFrame(tick)
  }

  function startSound() {
    if (!audible || !playing) return
    music.currentTime = at
    var started = music.play()
    if (started && started.catch) started.catch(function () {
      audible = false
      sound.setAttribute('aria-pressed', 'false')
    })
  }

  function run(reset) {
    stop()
    if (reset || at >= demo.duration) { at = 0; scene = 0 }
    sheet = false
    start = null
    previousFrame = -1
    playing = true
    play.textContent = 'Pause'
    startSound()
    draw()
    frame = root.requestAnimationFrame(tick)
  }

  function jump(n) {
    stop()
    sheet = false
    scene = (scene + n + scenes.length) % scenes.length
    at = scenes[scene]
    draw()
  }

  play.onclick = function () { if (playing) stop(); else run(false) }
  document.getElementById('replay').onclick = function () { run(true) }
  document.getElementById('previous').onclick = function () { jump(-1) }
  document.getElementById('next').onclick = function () { jump(1) }
  sound.onclick = function () {
    audible = !audible
    sound.setAttribute('aria-pressed', String(audible))
    if (audible && !playing) run(at >= demo.duration)
    else if (audible) startSound()
    else music.pause()
  }
  poses.onclick = function () { stop(); sheet = !sheet; draw() }

  function ready() {
    if (fixed) {
      controls.hidden = true
      sheet = fixed[1] === 'poses'
      at = demo.stills[fixed[1]] || 0
      draw()
    } else {
      draw()
      if (!reduced) run(true)
    }
    root.trialReady = true
  }
  if (document.fonts && document.fonts.load) {
    var fonts = [document.fonts.load('900 100px Fraunces'), document.fonts.load('italic 800 100px Fraunces'),
      document.fonts.load('700 24px "DM Sans"')]
    var left = fonts.length
    var done = function () { if (--left === 0) ready() }
    fonts.forEach(function (font) { font.then(done, done) })
  } else ready()
}(window))
