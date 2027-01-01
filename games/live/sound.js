/* Short sounds the TV makes itself (old-browser-safe style). No files and no music.
 *
 *   HafaSound.play('splat')    one of the names in SOUNDS. A panel has it as ctx.sound('splat')
 *   HafaSound.press()          off, and on again: the bar on the TV, or the button on the party page
 *   HafaSound.hush(yes)        not a sound from now on, whatever anybody presses: a demo on the TV at night. hush(false) ends it
 *   HafaSound.state()          'on', 'off', 'asleep' until someone presses a key, or 'none'
 *   HafaSound.early            how many ms before its picture a game's music and effects are played: EARLY_MS, or what a demo says
 *
 * A browser only lets a page make sound after someone presses a key. If this one never does, or can't make
 * sound at all, nothing else changes.
 */
(function (root) {
  'use strict'

  // Each part: [wave, from Hz, to Hz, starts after ms, lasts ms, loudness]. 'air' is soft noise around that pitch.
  var SOUNDS = {
    tick: [['sine', 520, 520, 0, 90, 0.16]],
    go: [['triangle', 523, 523, 0, 110, 0.2], ['triangle', 784, 784, 90, 260, 0.22]],
    pop: [['sine', 300, 760, 0, 90, 0.22]],
    // Bubble Pop: a large one, and a jellyfish.
    blop: [['sine', 170, 470, 0, 130, 0.3], ['air', 900, 2200, 20, 70, 0.08]],
    tingle: [['triangle', 880, 990, 0, 90, 0.1], ['triangle', 990, 880, 100, 90, 0.1], ['triangle', 880, 990, 200, 140, 0.08]],
    good: [['triangle', 660, 660, 0, 90, 0.18], ['triangle', 990, 990, 70, 160, 0.18]],
    gold: [['triangle', 784, 784, 0, 90, 0.18], ['triangle', 988, 988, 70, 90, 0.18], ['triangle', 1319, 1319, 140, 260, 0.2]],
    oops: [['triangle', 330, 196, 0, 260, 0.2]],
    bump: [['sine', 190, 70, 0, 130, 0.4], ['air', 500, 200, 0, 60, 0.12]],
    dash: [['air', 500, 2200, 0, 180, 0.16]],
    splat: [['air', 1400, 260, 0, 200, 0.3], ['sine', 260, 90, 0, 150, 0.24]],
    splash: [['air', 700, 2600, 0, 120, 0.2], ['air', 2400, 500, 100, 380, 0.24]],
    fall: [['sine', 780, 150, 0, 420, 0.2], ['air', 1800, 500, 380, 260, 0.2]],
    // Pier Run: what's coming, each with its own tune (up, down, across), and what happens then.
    log: [['triangle', 392, 392, 0, 90, 0.2], ['triangle', 523, 523, 90, 90, 0.2], ['triangle', 784, 784, 180, 170, 0.22]],
    branch: [['triangle', 587, 587, 0, 90, 0.2], ['triangle', 392, 392, 90, 90, 0.2], ['triangle', 262, 262, 180, 190, 0.24]],
    side: [['air', 700, 2400, 0, 220, 0.18], ['triangle', 494, 494, 30, 100, 0.16], ['triangle', 494, 494, 170, 130, 0.18]],
    hop: [['sine', 220, 620, 0, 170, 0.22]],
    bonk: [['sine', 240, 80, 0, 150, 0.38], ['triangle', 700, 240, 130, 300, 0.16], ['air', 900, 300, 0, 90, 0.14]],
    where: [['triangle', 440, 440, 0, 130, 0.16], ['triangle', 554, 554, 150, 200, 0.16]],
    // Crab Freeze: it snores, an eye twitches, it looks, and it laughs.
    snore: [['air', 170, 420, 0, 560, 0.3], ['sawtooth', 62, 88, 0, 520, 0.07]],
    wake: [['triangle', 311, 330, 0, 120, 0.2], ['triangle', 311, 330, 220, 120, 0.2], ['triangle', 370, 415, 440, 260, 0.24]],
    freeze: [['triangle', 880, 880, 0, 320, 0.24], ['triangle', 1109, 1109, 0, 320, 0.16], ['sine', 165, 110, 0, 380, 0.34]],
    laugh: [['triangle', 330, 250, 0, 110, 0.26], ['triangle', 350, 262, 150, 110, 0.26], ['triangle', 330, 240, 300, 110, 0.26], ['triangle', 290, 170, 450, 260, 0.26]],
    win: [['triangle', 523, 523, 0, 150, 0.2], ['triangle', 659, 659, 130, 150, 0.2], ['triangle', 784, 784, 260, 150, 0.2],
      ['triangle', 1047, 1047, 390, 520, 0.22]],
    // Foggy Photo: a cloth on wet glass, up and down, a finger that draws, and a wiper.
    squeak: [['sine', 1250, 1850, 0, 110, 0.07], ['air', 2600, 3400, 0, 130, 0.07]],
    squeal: [['sine', 1650, 1050, 0, 130, 0.06], ['air', 3200, 2300, 0, 140, 0.07]],
    finger: [['sine', 820, 1040, 0, 150, 0.05], ['sine', 1040, 880, 190, 170, 0.05]],
    wiper: [['air', 900, 3200, 0, 420, 0.2], ['sine', 700, 1500, 60, 380, 0.07]],
    // Goalkeeper: boot on sand, glove on ball, and the beach crowd.
    keeperKick: [['sine', 168, 68, 0, 130, 0.26], ['air', 620, 250, 0, 105, 0.18]],
    keeperSmack: [['air', 1280, 315, 0, 145, 0.32], ['triangle', 203, 82, 0, 125, 0.36]],
    keeperCrowd: [['triangle', 260, 331, 0, 240, 0.14], ['triangle', 311, 391, 35, 260, 0.10],
      ['sine', 394, 493, 100, 340, 0.15], ['air', 615, 890, 62, 360, 0.10]],
    // Plug the Leaks: water through a hole, a hand on it, a crab's hammer, a saw, and an octopus that pulls.
    squirt: [['air', 2600, 1900, 0, 440, 0.07]],
    smack: [['air', 1500, 420, 0, 90, 0.24], ['sine', 260, 130, 0, 90, 0.24]],
    knock: [['triangle', 420, 240, 0, 70, 0.2], ['air', 1700, 900, 0, 35, 0.12]],
    saw: [['sawtooth', 150, 210, 0, 200, 0.06], ['sawtooth', 210, 150, 240, 200, 0.06], ['sawtooth', 150, 210, 480, 200, 0.06], ['air', 2400, 1500, 0, 680, 0.06]],
    tug: [['sine', 240, 420, 0, 260, 0.2], ['sine', 250, 460, 330, 260, 0.2], ['sine', 260, 520, 660, 300, 0.2]],
    drawGo: [['triangle', 920, 1020, 0, 115, 0.30], ['sine', 540, 630, 0, 150, 0.20]],
    drawFake: [['triangle', 370, 190, 0, 180, 0.24]],
    drawWind: [['air', 600, 1100, 0, 590, 0.13]],
    drawGull: [['sine', 1100, 760, 0, 185, 0.12], ['sine', 980, 590, 230, 185, 0.09]],
    drawSoak: [['air', 1900, 550, 0, 330, 0.29], ['sine', 460, 145, 0, 240, 0.17]],
    // Party Mix: the card turns, the coconut cracks, and the cart rolls in.
    mixCue: [['triangle', 410, 590, 0, 105, 0.17], ['sine', 635, 810, 100, 110, 0.14]],
    mixCrack: [['air', 1500, 420, 0, 92, 0.25], ['triangle', 254, 130, 50, 210, 0.19]],
    mixCart: [['sine', 170, 640, 0, 250, 0.19], ['air', 650, 1200, 160, 320, 0.14]],
    mixDrum: [['sine', 106, 61, 0, 145, 0.19], ['air', 440, 185, 0, 70, 0.07]],
    mixStick: [['triangle', 590, 340, 0, 72, 0.10], ['air', 2200, 1050, 24, 60, 0.07]],
    mixRush: [['triangle', 390, 610, 0, 100, 0.2], ['triangle', 610, 810, 120, 95, 0.18], ['air', 900, 2400, 200, 210, 0.15]]
  }
  // What the sound of the TV needs to get from this page to the speaker, in ms, found by ear. Until somebody has heard it: none.
  // To try another one: "early" in the plan of a demo (games/README.md). With a video all of it comes that much earlier. On a game's own canvas only the music and the endings can.
  var EARLY_MS = 0
  var SAME_AGAIN_MS = 60
  var MOST_AT_ONCE = 8
  var WORDS_MS = 6000

  function createSound(Context, now) {
    var audio = null
    var noise = null
    var refused = !Context
    var on = true
    var hushed = false
    var last = {}
    var playing = 0
    var out = null

    function start() {
      if (refused) return
      try {
        if (!audio) audio = new Context()
        if (audio.state === 'suspended') {
          var asked = audio.resume()
          if (asked && asked.catch) asked.catch(function () {})
        }
      } catch (_) {
        refused = true
        audio = null
      }
    }

    function air() {
      if (noise) return noise
      noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate)
      var data = noise.getChannelData(0)
      for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
      return noise
    }

    function part(spec) {
      var at = audio.currentTime + spec[3] / 1000
      var end = at + spec[4] / 1000
      var gain = audio.createGain()
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.linearRampToValueAtTime(spec[5], at + 0.008)
      gain.gain.exponentialRampToValueAtTime(0.0001, end)
      gain.connect(audio.destination)
      var source
      var pitch
      if (spec[0] === 'air') {
        source = audio.createBufferSource()
        source.buffer = air()
        var filter = audio.createBiquadFilter()
        filter.type = 'bandpass'
        pitch = filter.frequency
        source.connect(filter)
        filter.connect(gain)
      } else {
        source = audio.createOscillator()
        source.type = spec[0]
        pitch = source.frequency
        source.connect(gain)
      }
      pitch.setValueAtTime(spec[1], at)
      pitch.exponentialRampToValueAtTime(spec[2], end)
      playing += 1
      source.onended = function () {
        playing -= 1
        gain.disconnect()
      }
      source.start(at)
      source.stop(end)
    }

    return {
      start: start,
      // 'on', 'off', 'asleep' until someone presses a key, or 'none'.
      state: function () {
        if (refused || hushed) return 'none'
        if (!on) return 'off'
        return audio && audio.state === 'running' ? 'on' : 'asleep'
      },
      hush: function (yes) {
        hushed = yes
        if (out) out.gain.value = on && !hushed ? 1 : 0
      },
      press: function () {
        if (hushed) return
        if (!on || (audio && audio.state === 'running')) on = !on
        if (out) out.gain.value = on ? 1 : 0
        if (on) start()
      },
      // For a game with music of its own: { audio, out }, and what goes to `out` is under the same switch. null while
      // there's no sound.
      bus: function () {
        if (refused || hushed || !on || !audio || audio.state !== 'running') return null
        if (!out) {
          out = audio.createGain()
          out.connect(audio.destination)
        }
        return { audio: audio, out: out }
      },
      play: function (name) {
        var parts = Object.prototype.hasOwnProperty.call(SOUNDS, name) ? SOUNDS[name] : null
        if (!parts || !on || refused || hushed || !audio || audio.state !== 'running' || playing >= MOST_AT_ONCE) return
        if (now() - (last[name] === undefined ? -1000 : last[name]) < SAME_AGAIN_MS) return
        last[name] = now()
        try {
          for (var i = 0; i < parts.length; i++) part(parts[i])
        } catch (_) {
          refused = true
        }
      }
    }
  }

  // The small label beside the round. The words go after a few seconds and the sign stays. On the TV it's only there
  // while the sound is off: nobody can press it there.
  function createLabel(sound, doc, isTv) {
    var button = doc.createElement('button')
    button.type = 'button'
    button.id = 'sound-btn'
    button.className = 'sound-btn'
    button.hidden = true
    var sign = doc.createElement('span')
    var words = doc.createElement('span')
    sign.className = 'sound-sign'
    sign.setAttribute('aria-hidden', 'true')
    words.className = 'sound-words'
    button.appendChild(sign)
    button.appendChild(words)
    var timer = null
    var inRound = false

    function place() {
      var state = sound.state()
      button.hidden = !inRound || state === 'none' || (isTv && state !== 'off')
    }

    function write() {
      var state = sound.state()
      var next = state === 'on' ? 'off' : 'on'
      button.className = state === 'on' ? 'sound-btn' : 'sound-btn is-off'
      sign.textContent = '♪'
      words.textContent = isTv ? 'Sound is off' : 'Turn sound ' + next
      button.setAttribute('aria-label', words.textContent)
      words.hidden = false
      place()
      if (timer) clearTimeout(timer)
      timer = setTimeout(function () { words.hidden = true }, WORDS_MS)
    }

    return {
      el: button,
      write: write,
      show: function (yes) {
        var was = button.hidden
        inRound = Boolean(yes)
        place()
        if (was && !button.hidden) write()
      }
    }
  }

  var api = { SOUNDS: SOUNDS, early: EARLY_MS, createSound: createSound, play: function () {}, press: function () {}, hush: function () {}, state: function () { return 'none' }, bus: function () { return null }, show: function () {} }
  root.HafaSound = api
  if (typeof module === 'object' && module.exports) module.exports = api
  if (typeof document === 'undefined' || !document.getElementById) return

  var stageEl = document.getElementById('stage')
  var pill = document.getElementById('round-pill')
  if (!stageEl || !pill) return
  var isTv = stageEl.getAttribute('data-mode') === 'tv'
  var sound = createSound(root.AudioContext || root.webkitAudioContext, function () { return performance.now() })
  var label = createLabel(sound, document, isTv)
  pill.parentNode.insertBefore(label.el, pill)
  sound.start() // Some browsers allow it at once, as after opening the page with a key.

  api.play = sound.play
  api.state = sound.state
  api.bus = sound.bus
  api.show = label.show
  api.hush = sound.hush
  var later = null
  // Starting takes a moment.
  function writeSoon() {
    clearTimeout(later)
    later = setTimeout(label.write, 300)
  }
  function wake() {
    if (sound.state() !== 'asleep') return
    sound.start()
    writeSoon()
  }
  api.press = function () {
    if (label.el.hidden && !isTv) return
    sound.press()
    label.write()
    writeSoon()
  }
  label.el.addEventListener('click', function () {
    api.press()
    label.el.blur()
  })
  // Any key or click is the browser's sign that somebody is there.
  document.addEventListener('keydown', wake, true)
  document.addEventListener('pointerdown', wake, true)
}(typeof window !== 'undefined' ? window : this))
