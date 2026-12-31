/* The storybook look: the whole screen of a game with it. Written for an old browser. README.md has the rules.
 *
 *   HafaStory.add(id, game)      in place of HafaBody.add, and the game draws in units of 1280 by 720, the whole screen
 *     mount(kit)                 paint what stands still, once
 *     back(g, at)                the place, for whatever the shared part writes over it
 *     demo(g, ms, view), draw(g, now), rest(g, view, at)     as in any body game
 *     frame, view, begin, unmount                            the same
 *     results(g, view, at, last) the end of the game, under the page's buttons. `last` is the last view of this game, or null
 *     tune                       its music: { file, from, long }, in seconds. It has to go on past both ends of that part
 *     sounds                     its own sounds: { file, clips: { name: [from s, for s, how loud, 'the TV\'s own'] } }. 1 is as loud
 *                                as anything may be here, whatever the file has. "How loud" below is the only place that says it
 *   kit: { still, name, words, light, sound, calm, change, comes, drawn }
 *     words(g, text, x, y, size, how)   how: { style: 'display', 'italic' or 'label', colour, align, room }
 *     light()                    how much lighter the scene has to be on this TV: 0 to 4. The steps are below
 *     sound(name)                one of the game's own clips, or a sound of the TV's
 *     calm(yes)                  the music makes room for words
 *     change()                   what's on the screen now melts into what comes next
 *     comes()                    0 while the moment before is still going, then up to 1: for words that would lie over the old ones
 */
(function (root) {
  'use strict'

  var story = root.HafaStory
  var paint = story.paint
  var COLOURS = story.COLOURS
  var clamp = story.math.clamp
  var WIDE = 1280
  var HIGH = 720
  var UNIT = WIDE / 960 // The shared part of the body games has a stage of 960 by 540.
  var FONTS = '/screen/storybook/'

  function now() { return performance.now() }

  // --- Letters ---

  var FACES = [
    ['Fraunces', 'normal', '900', 'fraunces-900.woff2'],
    ['Fraunces', 'italic', '800', 'fraunces-italic-800.woff2'],
    ['DM Sans', 'normal', '700', 'dm-sans-700.woff2']
  ]
  var STYLES = {
    display: ['900 ', 'px Fraunces, Georgia, "Times New Roman", serif'],
    italic: ['italic 800 ', 'px Fraunces, Georgia, "Times New Roman", serif'],
    label: ['700 ', 'px "DM Sans", "Helvetica Neue", Helvetica, Arial, sans-serif']
  }
  var fontsAsked = false
  var widths = {}
  var widthCount = 0
  var lettersCame = 0

  function getBytes(address, done) {
    if (typeof XMLHttpRequest === 'undefined') return
    var ask = new XMLHttpRequest()
    ask.open('GET', address)
    ask.responseType = 'arraybuffer'
    ask.onload = function () { if (ask.status === 200 && ask.response) done(ask.response) }
    ask.send()
  }

  // By hand and not in a style: the page's policy lets a script ask its own server, and has no word about fonts.
  function askForFonts() {
    if (fontsAsked || typeof FontFace === 'undefined' || !document.fonts || !document.fonts.add) return
    fontsAsked = true
    FACES.forEach(function (face) {
      getBytes(FONTS + face[3], function (bytes) {
        try {
          new FontFace(face[0], bytes, { style: face[1], weight: face[2] }).load().then(function (ready) {
            document.fonts.add(ready)
            widths = {} // What was measured was another letter's width.
            widthCount = 0
            lettersCame += 1
          }, function () {})
        } catch (_) { /* The letters every TV has stay. */ }
      })
    })
  }

  function widthOf(g, font, text) {
    var key = font + text
    if (widths[key] === undefined) {
      if (widthCount++ > 300) { widths = {}; widthCount = 0 }
      widths[key] = g.measureText(text).width
    }
    return widths[key]
  }

  // Where the letter `n` of a word begins, for letters that move by themselves.
  function widthTo(g, text, n, size, style) {
    var font = STYLES[style][0] + size + STYLES[style][1]
    g.font = font
    return n ? widthOf(g, font, text.slice(0, n + 1)) - widthOf(g, font, text.charAt(n)) : 0
  }

  // Never wider than `room`: first a little smaller, then narrower, and at the very end cut short.
  function words(g, text, x, y, size, how) {
    how = how || {}
    text = String(text)
    var style = STYLES[how.style || 'label']
    var font = style[0] + size + style[1]
    g.font = font
    var wide = how.room || how.spaced ? widthOf(g, font, text) : 0
    if (how.room && wide > how.room) {
      var smaller = Math.max(Math.min(size, 28), Math.floor(size * Math.max(0.62, how.room / wide)))
      if (smaller < size) {
        font = style[0] + smaller + style[1]
        g.font = font
        wide = widthOf(g, font, text)
      }
      if (wide * 0.8 > how.room) {
        var most = text.length
        while (most > 1 && widthOf(g, font, text.slice(0, most) + '\u2026') * 0.8 > how.room) most--
        text = text.slice(0, most).replace(/ +$/, '') + '\u2026'
        wide = widthOf(g, font, text)
      }
    }
    g.fillStyle = how.colour || COLOURS.cream
    g.textBaseline = 'alphabetic'
    g.textAlign = how.align || 'left'
    if (how.room && wide > how.room) g.fillText(text, x, y, how.room)
    else g.fillText(text, x, y)
    return Math.min(wide, how.room || wide)
  }

  // --- How light the scene is ---
  //
  // Nobody knows beforehand how fast a TV is. The gaps between its pictures say it. When too many of them are too long for a
  // while, the scene gets one step lighter, and it never goes back up in the same game, so nothing ever comes and goes:
  //   0 all of it   1 no moving specks and glints   2 no second shadows and half the confetti
  //   3 nothing moves in the scenery   4 the picture itself has fewer dots
  // The figures, the lane, the letters and the game are the same in all of them.

  var STEPS = 4
  var TOO_LONG = 27 // ms. A TV of 60 pictures a second that misses one now and then stays under it.
  var LOOK_AT = 60 // So many pictures are looked at together,
  var TOO_MANY = 24 // and so many of them may be late,
  var IN_A_ROW = 2 // so often one after the other.
  var SETTLE_MS = 1500 // After the start, and after a step: painting anew takes a moment.
  var NOT_A_PICTURE = 400 // The page was hidden, or the server gone: that says nothing about the TV.

  function lightness(from) {
    var step = clamp(from || 0, 0, STEPS)
    var last = null
    var quietUntil = null
    var seen = 0
    var late = 0
    var bad = 0
    var frames = 0
    var gaps = [] // How many pictures came after 0, 1, 2, ... ms.
    return {
      step: function () { return step },
      // With every picture that's painted. True when it has just got lighter.
      drew: function (at) {
        var gap = last === null ? null : at - last
        last = at
        if (quietUntil === null) quietUntil = at + SETTLE_MS
        frames += 1
        if (gap === null || !(gap >= 0) || gap > NOT_A_PICTURE) return false
        var ms = Math.min(250, Math.round(gap))
        gaps[ms] = (gaps[ms] || 0) + 1
        if (at < quietUntil) return false
        seen += 1
        if (gap > TOO_LONG) late += 1
        if (seen < LOOK_AT) return false
        bad = late > TOO_MANY ? bad + 1 : 0
        seen = late = 0
        if (bad < IN_A_ROW || step >= STEPS) return false
        step += 1
        bad = 0
        quietUntil = at + SETTLE_MS
        return true
      },
      // Whole numbers only: pictures, the middle gap and the one that 95 of 100 are under, in ms, and the step.
      went: function () {
        var count = 0
        gaps.forEach(function (n) { count += n })
        function at(share) {
          var sum = 0
          for (var ms = 0; ms < gaps.length; ms++) {
            sum += gaps[ms] || 0
            if (sum >= count * share && sum > 0) return ms
          }
          return 0
        }
        return [frames, at(0.5), at(0.95), step]
      }
    }
  }

  // --- How loud ---
  //
  // Here and nowhere else, for every game with the look. A file may be as loud as it likes: what's played of it is measured, and
  // turned down to what's here. The TV's own sounds are the yardstick (games/live/sound.js): a family sets its TV once, for all
  // games. All three are the loudest 0.4 s of a sound, and loudness.test.mjs measures it with real files.

  var EFFECT = 0.05 // -26 dB, like the TV's own fanfare. A clip says how much of it it wants.
  var MUSIC = 0.0155 // 10 dB under that,
  var CALM = 0.0078 // and 16 dB while somebody reads or listens.

  // How strong a part of a sound is where it's strongest.
  function strengthOf(sound, from, long) {
    var rate = sound.sampleRate
    var step = long > 5 ? 7 : 3 // Every third number is enough to know it.
    var part = Math.round(rate / 10)
    var sums = []
    for (var c = 0; c < sound.numberOfChannels; c++) {
      var data = sound.getChannelData(c)
      var end = Math.min(data.length, Math.round((from + long) * rate))
      for (var i = Math.max(0, Math.round(from * rate)), n = 0; i < end; i += step, n += step) {
        var at = Math.floor(n / part)
        sums[at] = (sums[at] || 0) + data[i] * data[i] * step / sound.numberOfChannels
      }
    }
    var most = 0
    for (var k = 0; k < sums.length; k++) most = Math.max(most, sums[k] + (sums[k + 1] || 0) + (sums[k + 2] || 0) + (sums[k + 3] || 0))
    return Math.sqrt(most / (4 * part))
  }
  function turnedTo(level, strength) { return strength > 0 ? Math.min(1, level / strength) : 0 }
  function clipGain(sound, part) { return turnedTo(EFFECT * clamp(part[2], 0, 1), strengthOf(sound, part[0], part[1])) }
  function tuneGain(strength, isCalm) { return turnedTo(isCalm ? CALM : MUSIC, strength) }

  // --- Music ---

  var GOES_MS = 600 // A tune that ends has gone after this, and none begins before.
  var heard = { files: {}, wanted: null, playing: null, calm: false, quietAt: 0 }

  function bus() { return root.HafaSound && root.HafaSound.bus ? root.HafaSound.bus() : null }

  function fetchSound(address) {
    if (!address || heard.files[address] !== undefined) return
    heard.files[address] = null
    getBytes(address, function (bytes) { heard.files[address] = { bytes: bytes, sound: null, asked: false, gains: {} } })
  }
  // Read once there's something to play it with, which is after somebody's first press of a key.
  function ready(address, audio) {
    var file = heard.files[address]
    if (!file) return null
    if (!file.asked) {
      file.asked = true
      audio.decodeAudioData(file.bytes, function (sound) { file.sound = sound; file.bytes = null }, function () {})
    }
    return file.sound
  }

  function followMusic() {
    var to = bus()
    var on = heard.playing
    if (on && (!to || !heard.wanted || on.file !== heard.wanted.file)) {
      heard.playing = null
      try {
        var t = on.audio.currentTime
        // Switched off, nobody hears it any more: it ends at once, or it would still be there under the next one.
        if (to) {
          on.gain.gain.setTargetAtTime(0, t, GOES_MS / 6000)
          heard.quietAt = now() + GOES_MS
        }
        on.source.stop(to ? t + GOES_MS / 1000 : t)
      } catch (_) { /* It's gone already. */ }
    }
    if (!to || !heard.wanted) return
    if (!heard.playing) {
      var sound = now() >= heard.quietAt && ready(heard.wanted.file, to.audio)
      if (!sound) return
      var strength = strengthOf(sound, heard.wanted.from, heard.wanted.long)
      var source = to.audio.createBufferSource()
      var gain = to.audio.createGain()
      source.buffer = sound
      source.loop = true
      // The file goes on past both ends, so its seam can't be heard, however much silence a browser puts before it.
      source.loopStart = heard.wanted.from
      source.loopEnd = heard.wanted.from + heard.wanted.long
      gain.gain.setValueAtTime(0.0001, to.audio.currentTime)
      gain.gain.setTargetAtTime(tuneGain(strength, heard.calm), to.audio.currentTime, 0.5)
      source.connect(gain)
      gain.connect(to.out)
      source.start(to.audio.currentTime, source.loopStart)
      heard.playing = { audio: to.audio, source: source, gain: gain, strength: strength, file: heard.wanted.file, calm: heard.calm }
      return
    }
    if (heard.playing.calm !== heard.calm) {
      heard.playing.calm = heard.calm
      heard.playing.gain.gain.setTargetAtTime(tuneGain(heard.playing.strength, heard.calm), to.audio.currentTime, 0.18)
    }
  }

  // False when it can't be played: then the TV's own sound of that name is.
  function clip(own, name) {
    var part = own && own.clips[name]
    var to = part && bus()
    if (!to) return false
    var sound = ready(own.file, to.audio)
    if (!sound) return false
    try {
      var gains = heard.files[own.file].gains
      if (gains[name] === undefined) gains[name] = clipGain(sound, part)
      var source = to.audio.createBufferSource()
      var gain = to.audio.createGain()
      gain.gain.value = gains[name]
      source.buffer = sound
      source.connect(gain)
      gain.connect(to.out)
      source.start(to.audio.currentTime, part[0], part[1])
    } catch (_) { return false }
    return true
  }

  // --- From one moment to the next ---

  var melting = null // The last picture of the moment before, and when it began to go. It outlives a panel on purpose.
  var MELT_MS = 420
  var changedAt = -Infinity

  function keepPicture(g) {
    var from = g.canvas
    if (!from || !from.width) return
    if (!melting) melting = { canvas: paint.layer(from.width, from.height, function () {}), at: 0 }
    if (melting.canvas.width !== from.width) { melting.canvas.width = from.width; melting.canvas.height = from.height }
    melting.canvas.getContext('2d').drawImage(from, 0, 0)
    melting.at = changedAt = now()
  }
  // Two moments have their words and their mirror in different places, or different words in the same one. So the new ones come
  // when nearly nothing is left of the old.
  function comes() { return story.math.ease(clamp((now() - changedAt - MELT_MS * 0.95) / 220, 0, 1)) }
  function melt(g) {
    if (!melting) return
    var t = (now() - melting.at) / MELT_MS
    if (t >= 1) { melting = null; return }
    g.globalAlpha = 1 - story.math.ease(t)
    g.drawImage(melting.canvas, 0, 0, WIDE, HIGH)
    g.globalAlpha = 1
  }

  // --- The screen ---

  var lightBefore = 0 // The next game begins one step richer than this one ended.

  function sizeOf(light) { return light >= 4 ? 0.75 : 1 }
  // As a picture of 1280 by 720, or with fewer dots. What's painted on it is measured the same.
  function setSize(g, light) {
    var by = sizeOf(light)
    if (g.canvas.width !== WIDE * by) {
      g.canvas.width = WIDE * by
      g.canvas.height = HIGH * by
    }
  }
  function whole(g, light) {
    var by = sizeOf(light)
    if (g.setTransform) g.setTransform(by, 0, 0, by, 0, 0)
    g.globalAlpha = 1
    g.lineJoin = g.lineCap = 'round'
  }

  function clips(id, own) {
    var file = own && '/games/' + id + '/' + own.file
    fetchSound(file)
    return own ? { file: file, clips: own.clips } : null
  }

  function kitFor(id, game, ctx, light) {
    var own = clips(id, game.sounds)
    return {
      still: ctx.reducedMotion, name: ctx.name, words: words, light: light, drawn: paint.layer,
      sound: function (name) { if (!clip(own, name)) ctx.sound(own && own.clips[name] && own.clips[name][3] || name) },
      calm: function (yes) { heard.calm = Boolean(yes) },
      comes: comes, change: null
    }
  }

  // The camera's set-up has the page's own look, but while the house's camera turns on there's only a word or two to say.
  function isWhole(view) { return view.step !== 'camera' || Boolean(root.HafaHouse && root.HafaHouse.waits(view)) }

  function add(id, game) {
    var kit, g, light, ctx
    var lastView = null
    var wasStill = false
    var isOver = false // `lastView` stays, for the results.
    var tune = game.tune ? { file: '/games/' + id + '/' + game.tune.file, from: game.tune.from, long: game.tune.long } : null

    function lighter() { return light.step() }
    function begins() {
      if (light.drew(now()) && light.step() === STEPS) {
        setSize(g, STEPS)
        whole(g, STEPS)
        g.scale(UNIT, UNIT)
      }
      followMusic()
    }
    // The shared part has its own units, and the game has the screen's.
    function onScreen(c, run) {
      story.warmFigures()
      c.save()
      whole(c, light.step())
      run()
      if (c === g) melt(c)
      c.restore()
    }

    function open(to, tools) {
      g = to
      ctx = tools
      light = lightness(Math.max(0, lightBefore - 1))
      setSize(g, light.step())
      whole(g, light.step())
      g.scale(UNIT, UNIT)
      askForFonts()
      fetchSound(tune && tune.file)
      heard.wanted = tune
      kit = kitFor(id, game, ctx, lighter)
      kit.change = function () { keepPicture(g) }
    }

    var theirs = {
      title: game.title,
      hideTime: true,
      mount: function () { game.mount(kit) },
      begin: game.begin,
      frame: game.frame,
      view: function (view) {
        if (lastView && !isOver && lastView.step !== view.step && isWhole(view) && isWhole(lastView)) keepPicture(g)
        lastView = view
        isOver = false
        return game.view ? game.view(view) : false
      },
      // On a small canvas of its own the shared part has made the place smaller already.
      back: function (c, at) {
        if (c !== g) { c.save(); c.scale(1 / UNIT, 1 / UNIT); game.back(c, at); c.restore() } else onScreen(c, function () { game.back(c, at) })
      },
      demo: function (c, ms, view) {
        begins()
        onScreen(c, function () { game.demo(c, ms, view) })
      },
      draw: function (c, now) {
        // Everything stops, or goes on.
        if (wasStill !== now.isStill) { wasStill = now.isStill; keepPicture(g) }
        begins()
        onScreen(c, function () { game.draw(c, now) })
      },
      rest: function (c, view, at) {
        begins()
        onScreen(c, function () { game.rest(c, view, at) })
      },
      unmount: function () {
        keepPicture(g)
        lightBefore = light.step()
        if (ctx.went) ctx.went(light.went())
        heard.wanted = null
        isOver = true
        if (game.unmount) game.unmount()
        // In a moment the results ask for it again. If they don't come, nothing would stop it.
        setTimeout(followMusic, 600)
        g = ctx = null
      },
      isWhole: isWhole,
      look: look(open),
      results: results(id, game, tune, function () { return lastView })
    }
    root.HafaBody.add(id, theirs)
  }

  var LABEL = 32

  // What the shared part of the body games asks for in place of its own.
  function look(open) {
    var FILLS = { '#ffffff': COLOURS.cream, '#ffd23f': COLOURS.gold, '#ffd13b': COLOURS.gold, '#5ff0c5': COLOURS.mint, '#ff9c8f': '#ffb39c' }
    return {
      open: open,
      comes: comes,
      good: COLOURS.mint, almost: COLOURS.gold, wrong: '#f39a80', dark: '#2b2234',
      // Where the mirror goes: inside what every TV shows, and over the page's two lines at the bottom left.
      large: { upright: [59, 34, 300, 400], lying: [59, 66, 440, 330] },
      beside: { upright: [59, 100, 240, 320], lying: [59, 152, 320, 240] },
      corner: { upright: [780, 28, 132, 176], lying: [760, 28, 152, 114] },
      write: function (g, text, x, y, size, fill, align, grow, room) {
        var how = { style: size >= 44 ? 'display' : 'label', colour: FILLS[fill] || fill || COLOURS.cream, align: align || 'center', room: align === 'left' ? Math.min(room || 912, Math.max(200, 912 - x)) : room }
        g.save()
        g.translate(x, y)
        if (grow && grow !== 1) g.scale(grow, grow)
        words(g, text, 0, size * 0.34, size, how)
        g.restore()
      },
      // Right before a game: beside whoever plays, where it's dark, and never over them.
      before: function (g, text, sign, number, t) {
        words(g, text, 52, 190, 58, { colour: sign ? COLOURS.gold : COLOURS.cream, style: 'display', room: 330 })
        if (sign) return sign(150, 290)
        g.save()
        g.translate(150, 330)
        var by = t < 1 ? 0.7 + 0.3 * story.math.pop(t * 5) : 1
        g.scale(by, by)
        words(g, number, 0, 74, 220, { colour: COLOURS.gold, style: 'italic', align: 'center' })
        g.restore()
      },
      veil: function (g) {
        g.fillStyle = 'rgba(47,36,56,0.8)'
        g.fillRect(-2, -2, 964, 544)
      },
      // The paper a picture of the camera lies on. The small one has room under it for what the camera has to say.
      mat: function (g, box, place) {
        var edge = place === 'corner' ? 5 : 11
        var under = place === 'corner' ? LABEL : edge
        g.fillStyle = 'rgba(38,26,45,0.35)'
        g.fillRect(box[0] - edge + 3, box[1] - edge + 5, box[2] + edge * 2, box[3] + edge + under)
        paint.rect(g, box[0] - edge, box[1] - edge, box[2] + edge * 2, box[3] + edge + under, edge, '#fff2d1', COLOURS.ink, 2)
      },
      // Only the camera's light while all is well, and what to do in a word or two, larger, when it isn't.
      label: function (g, box, text, tone) {
        var middle = box[0] + box[2] / 2
        var y = box[1] + box[3]
        if (!tone) {
          g.font = STYLES.label[0] + 21 + STYLES.label[1]
          var half = Math.min(widthOf(g, g.font, text), box[2] - 16) / 2
          paint.oval(g, middle - half - 3, y + 17, 5, 5, '#4f9f7e')
          words(g, text, middle + 7, y + 24, 21, { align: 'center', colour: COLOURS.ink, room: box[2] - 16 })
          return
        }
        g.font = STYLES.label[0] + 25 + STYLES.label[1]
        var wide = Math.max(widthOf(g, g.font, text) + 26, box[2] + 10)
        var right = box[0] + box[2] + 5
        paint.rect(g, right - wide, y + 4, wide, 38, 9, COLOURS.gold, COLOURS.ink, 2)
        words(g, text, right - wide / 2, y + 32, 25, { align: 'center', colour: '#7b3344' })
      }
    }
  }

  // The end of a game. The page's buttons lie over it.
  function results(id, game, tune, lastView) {
    var g, kit, loop, view, began, light, ctx
    function draw() {
      loop = null
      if (!g) return
      if (light.drew(now()) && light.step() === STEPS) setSize(g, STEPS)
      followMusic()
      whole(g, light.step())
      // The line can have been away for the end of this game, or for all of the next one. Then it's an older one's.
      var last = lastView()
      if (last && last.stageNumber !== view.stageNumber - 1) last = null
      game.results(g, view, kit.still ? 60000 : now() - began, last)
      melt(g)
      loop = requestAnimationFrame(again)
    }
    function again() {
      try { draw() } catch (error) {
        if (ctx.broke) ctx.broke(error)
      }
    }
    return {
      mount: function (to, tools) {
        ctx = tools
        g = ctx.canvas(to)
        light = lightness(Math.max(0, lightBefore))
        setSize(g, light.step())
        askForFonts()
        fetchSound(tune && tune.file)
        kit = kitFor(id, game, ctx, function () { return light.step() })
        kit.change = function () { keepPicture(g) }
        heard.wanted = tune
        heard.calm = false
        began = now()
        game.mount(kit)
      },
      update: function (next) {
        view = next
        if (!loop) draw()
      },
      unmount: function () {
        if (loop) cancelAnimationFrame(loop)
        loop = g = view = null
        melting = null
        heard.wanted = null
        followMusic()
        if (game.unmount) game.unmount()
        story.forgetFigures()
      }
    }
  }

  story.add = add
  story.words = words
  story.widthTo = widthTo
  story.lettersReady = function () { return lettersCame } // For whoever keeps a picture with words in it.
  story.lightness = lightness
  story.loudness = { strengthOf: strengthOf, clipGain: clipGain, tuneGain: tuneGain } // For the test that measures them.
  story.WIDE = WIDE
  story.HIGH = HIGH
}(typeof window !== 'undefined' ? window : this))
