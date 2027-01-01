/* Lantern Run's original percussion and feedback, using the game's existing Web Audio bus. */
(function (root) {
  'use strict'
  // Shape, start and end Hz, offset and duration seconds, peak.
  var VOICES = {
    kick: [['sine', 118, 42, 0, 0.19, 0.095]],
    tick: [['triangle', 480, 294, 0, 0.043, 0.025], ['air', 4300, 3100, 0, 0.04, 0.034]],
    wind: [['air', 510, 820, 0, 0.80, 0.044]],
    stormWind: [['air', 350, 160, 0, 1.28, 0.12], ['sine', 68, 47, 0.05, 1.05, 0.042]],
    bass: [['triangle', 98, 98, 0, 0.30, 0.032], ['sine', 49, 49, 0, 0.34, 0.036]],
    bassTurn: [['triangle', 110, 110, 0, 0.29, 0.034], ['sine', 55, 55, 0, 0.3, 0.029]],
    pluck: [['triangle', 523, 523, 0, 0.18, 0.039], ['sine', 784, 784, 0.08, 0.16, 0.018]],
    pluckHigh: [['triangle', 659, 659, 0, 0.15, 0.034], ['sine', 988, 988, 0.04, 0.14, 0.025]],
    tom: [['sine', 166, 77, 0, 0.22, 0.086], ['air', 520, 155, 0, 0.18, 0.031]],
    lift: [['triangle', 147, 147, 0, 0.12, 0.044], ['sine', 294, 294, 0.025, 0.22, 0.042]],
    glow: [['sine', 392, 392, 0, 0.20, 0.040], ['triangle', 587, 587, 0.068, 0.26, 0.032]],
    rim: [['triangle', 220, 115, 0, 0.09, 0.051], ['air', 1600, 800, 0, 0.08, 0.049]],
    step: [['air', 440, 190, 0, 0.12, 0.061], ['sine', 103, 63, 0, 0.088, 0.056]],
    land: [['sine', 148, 57, 0, 0.14, 0.109], ['air', 840, 460, 0.025, 0.12, 0.098]],
    warnRail: [['air', 1500, 1170, 0, 0.061, 0.06], ['triangle', 176, 136, 0.051, 0.089, 0.042]],
    warnBoom: [['air', 800, 410, 0, 0.14, 0.078], ['triangle', 127, 92, 0.03, 0.12, 0.041]],
    warnBlock: [['triangle', 142, 104, 0, 0.071, 0.06], ['air', 700, 410, 0.085, 0.13, 0.065]],
    streak: [['sine', 659, 659, 0.067, 0.10, 0.08], ['triangle', 880, 880, 0.125, 0.18, 0.082]],
    rise: [['triangle', 147, 246, 0, 0.15, 0.075], ['air', 400, 970, 0.035, 0.09, 0.036]],
    duck: [['air', 380, 140, 0, 0.18, 0.084], ['air', 1450, 340, 0, 0.12, 0.032]],
    clear: [['sine', 494, 494, 0, 0.11, 0.075], ['triangle', 659, 659, 0.045, 0.14, 0.066]],
    spark: [['triangle', 587, 587, 0, 0.13, 0.091], ['sine', 880, 880, 0.065, 0.24, 0.105]],
    brush: [['air', 2750, 850, 0, 0.20, 0.119], ['sine', 330, 550, 0.065, 0.19, 0.072]],
    scrape: [['sine', 120, 65, 0, 0.12, 0.09], ['air', 640, 210, 0, 0.10, 0.055]],
    hit: [['sine', 122, 47, 0, 0.26, 0.22], ['air', 1880, 420, 0, 0.18, 0.18], ['triangle', 332, 130, 0.05, 0.23, 0.08]],
    shield: [['sine', 588, 215, 0, 0.27, 0.13], ['air', 1600, 530, 0, 0.21, 0.07]],
    flare: [['sine', 100, 47, 0, 0.44, 0.19], ['triangle', 292, 450, 0.05, 0.30, 0.12], ['triangle', 587, 784, 0.15, 0.48, 0.084]],
    wave: [['air', 130, 640, 0, 0.78, 0.15], ['sine', 72, 38, 0.27, 0.58, 0.18], ['air', 960, 220, 0.52, 0.44, 0.10]],
    ready: [['triangle', 294, 294, 0, 0.09, 0.08]],
    go: [['triangle', 392, 392, 0, 0.13, 0.12], ['sine', 587, 587, 0.08, 0.24, 0.09]],
    out: [['triangle', 196, 76, 0, 0.56, 0.12], ['air', 360, 180, 0.03, 0.30, 0.075]],
    finish: [['triangle', 392, 392, 0, 1.0, 0.088], ['sine', 494, 494, 0.23, 1.1, 0.1],
      ['triangle', 587, 587, 0.51, 1.21, 0.10], ['sine', 784, 784, 0.86, 1.68, 0.091], ['sine', 131, 131, 0.85, 1.78, 0.12]],
    surge: [['air', 290, 1180, 0, 1.33, 0.23], ['air', 2400, 630, 0.23, 1.10, 0.11], ['sine', 77, 39, 0.18, 1.21, 0.16]],
    wash: [['air', 1700, 320, 0, 0.72, 0.15], ['sine', 86, 51, 0.04, 0.51, 0.095]]
  }
  var IN_BEATS = [60 / 110, 60 / 122, 60 / 134, 60 / 142]

  function synth(context, output) {
    var bed = context.createGain()
    var master = context.createGain(), compressor = context.createDynamicsCompressor()
    master.gain.value = 4.2
    compressor.threshold.value = -14
    compressor.knee.value = 13
    compressor.ratio.value = 7
    compressor.attack.value = 0.002
    master.connect(compressor)
    compressor.connect(output)
    bed.connect(master)
    var music = { kick: true, rim: true, tick: true, lift: true, glow: true,
      bass: true, bassTurn: true, pluck: true, pluckHigh: true, tom: true }
    var noise = null
    function air() {
      if (noise) return noise
      noise = context.createBuffer(1, context.sampleRate, context.sampleRate)
      var samples = noise.getChannelData(0), n = 91077
      for (var i = 0; i < samples.length; i++) {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0
        samples[i] = n / 2147483648 - 1
      }
      return noise
    }
    function voiceAt(name, start, level) {
      if (name === 'musicDip' || name === 'flare') {
        bed.gain.cancelScheduledValues(start)
        bed.gain.setValueAtTime(0.045, start)
        bed.gain.setValueAtTime(0.045, start + 0.118)
        bed.gain.linearRampToValueAtTime(1, start + 0.48)
        if (name === 'musicDip') return
      }
      var voice = VOICES[name]
      if (!voice) return
      voice.forEach(function (part, index) {
        var at = start + part[3], end = at + part[4]
        var gain = context.createGain(), source, pitch, filter, pan
        gain.gain.setValueAtTime(0.0001, at)
        gain.gain.linearRampToValueAtTime(part[5] * (level || 1), at + 0.008)
        gain.gain.exponentialRampToValueAtTime(0.0001, end)
        var channel = music[name] ? bed : master
        if (typeof context.createStereoPanner === 'function') {
          pan = context.createStereoPanner()
          pan.pan.value = name === 'wave' || name === 'surge' || name === 'stormWind' ? (index % 2 ? -0.30 : 0.52) : index % 2 ? 0.18 : -0.14
          gain.connect(pan); pan.connect(channel)
        } else gain.connect(channel)
        if (part[0] === 'air') {
          source = context.createBufferSource()
          source.buffer = air()
          filter = context.createBiquadFilter()
          filter.type = 'bandpass'
          pitch = filter.frequency
          source.connect(filter)
          filter.connect(gain)
        } else {
          source = context.createOscillator()
          source.type = part[0]
          pitch = source.frequency
          source.connect(gain)
        }
        pitch.setValueAtTime(part[1], at)
        pitch.exponentialRampToValueAtTime(part[2], end)
        source.onended = function () {
          source.disconnect()
          if (filter) filter.disconnect()
          gain.disconnect()
          if (pan) pan.disconnect()
        }
        source.start(at)
        source.stop(end)
      })
    }
    voiceAt.close = function () { bed.disconnect(); master.disconnect(); compressor.disconnect() }
    return voiceAt
  }

  function player() {
    var last = null, play = null
    function makeSound(name, level) {
      var bus = root.HafaSound && root.HafaSound.bus && root.HafaSound.bus()
      if (!bus) return
      if (last !== bus.audio) {
        if (play) play.close()
        last = bus.audio
        play = synth(bus.audio, bus.out)
      }
      play(name, last.currentTime + 0.018, level)
    }
    makeSound.close = function () {
      if (play) play.close()
      play = last = null
    }
    return makeSound
  }

  function pulse(emit) {
    var next = 0, n = 0
    return {
      reset: function () { next = n = 0 },
      tick: function (ms, stage, streak, breath) {
        if (ms < next) return
        var gap = IN_BEATS[stage] * 500
        // After a long pause, begin on the next live beat rather than playing a backlog.
        if (ms - next > gap * 2) next = ms
        next += gap
        var beat = n++ % 8
        if (breath) {
          if (beat === 0) emit('wind', 0.65)
          if (beat === 4) emit('lift', 0.45)
          return
        }
        var drive = 0.84 + stage * 0.10
        if (beat === 0 || beat === 4) emit('kick', drive)
        else if ((beat === 2 || beat === 6) && stage > 0) emit('rim', drive)
        else emit('tick', drive)
        if (beat === 0 || stage >= 2 && beat === 4) {
          if (ms >= 32000 && ms < 42500) emit('stormWind', 0.38 + Math.min(1, (ms - 32000) / 4300) * 0.62)
          else if (beat === 0 && stage < 2) emit('wind', 0.65)
        }
        if (stage > 0 && (beat === 0 || beat === 4 || stage >= 2 && beat === 6)) emit(beat === 4 ? 'bassTurn' : 'bass', drive)
        if (streak >= 3 && (beat === 1 || beat === 5)) emit('lift', 0.72)
        if (stage >= 2 && (beat === 2 || beat === 7)) emit('tom', stage === 2 ? 0.85 : 1.1)
        if (stage >= 2 && streak >= 3 && (beat === 3 || beat === 5 || beat === 7)) emit(beat === 5 ? 'pluckHigh' : 'pluck')
        if (streak >= 6 && (beat === 3 || beat === 7)) emit('glow', 0.73)
      }
    }
  }

  root.HafaLanternAudio = { synth: synth, player: player, pulse: pulse }
}(typeof window !== 'undefined' ? window : this))
