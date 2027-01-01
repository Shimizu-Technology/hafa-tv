/* The TV's part of Dance Along: the band, the dancer, whoever dances along, and the beach that wakes up. The rules are in
 * rules.mjs, the moves in moves.mjs, and the rest of the picture in games/body/screen.js. Written for an old browser.
 *
 * The band plays from notes, with instruments this page works out itself: no files. The dancer goes by the clock of the
 * sound, so a move is on its beat also when the picture stutters. Without sound the dancer goes by the round's own clock.
 */
(function (root) {
  'use strict'

  // --- The instruments: each a few short sounds, worked out once, and played quicker or slower for the notes between ---

  var A4 = 440
  var MOST_LOUD = 0.65
  var LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }
  // 'c#5' as a number, where a4 is 69.
  function noteOf(name) {
    var sharp = name.charAt(1) === '#'
    return 12 * (Number(name.charAt(sharp ? 2 : 1)) + 1) + LETTERS[name.charAt(0)] + (sharp ? 1 : 0)
  }
  function hertz(note) { return A4 * Math.pow(2, (note - 69) / 12) }

  // The same noise every time, so a song sounds the same every time.
  function newNoise(seed) {
    var n = seed
    return function () {
      n = (n * 16807) % 2147483647
      return n / 1073741823.5 - 1
    }
  }

  // A string: a burst of noise that goes round and gets softer. Returns its real pitch too.
  function pluck(rate, note, seconds, dull) {
    var long = Math.round(rate / hertz(note) - 0.5)
    var out = new Float32Array(Math.round(rate * seconds))
    var noise = newNoise(note * 97 + 5)
    var last = 0
    var i
    for (i = 0; i < long; i++) {
      last += (noise() - last) * dull
      out[i] = last
    }
    var sum = 0
    for (i = 0; i < long; i++) sum += out[i] / long
    for (i = 0; i < long; i++) out[i] -= sum
    for (i = long; i < out.length; i++) out[i] = 0.4985 * (out[i - long] + out[i - long === 0 ? 0 : i - long - 1])
    return { data: out, hz: rate / (long + 0.5) }
  }

  // Tones over each other: [times the pitch, how loud, how long until it's a third as loud].
  function tones(rate, note, seconds, parts, attack) {
    var hz = hertz(note)
    var out = new Float32Array(Math.round(rate * seconds))
    for (var p = 0; p < parts.length; p++) {
      var turn = 2 * Math.PI * hz * parts[p][0] / rate
      if (turn > 2.6) continue // Too high for this sound card.
      for (var i = 0; i < out.length; i++) out[i] += Math.sin(turn * i) * parts[p][1] * Math.exp(-i / rate / parts[p][2])
    }
    for (var a = 0; a < attack * rate; a++) out[a] *= a / (attack * rate)
    return { data: out, hz: hz }
  }

  // A bright held tone. Two softer ones beside it, a little too low and too high, make it wide.
  function reeds(count, fall, apart, lasts) {
    var parts = []
    for (var n = 1; n <= count; n++) {
      for (var side = apart ? -1 : 0; side <= (apart ? 1 : 0); side++) parts.push([n * (1 + side * apart), Math.pow(n, -fall) * (side ? 0.25 : 0.7), lasts / (1 + n * 0.12)])
    }
    return parts
  }

  function drum(rate, seconds, sound) {
    var out = new Float32Array(Math.round(rate * seconds))
    var noise = newNoise(4711)
    var low = 0
    var turn = 0
    for (var i = 0; i < out.length; i++) {
      var t = i / rate
      var air = noise()
      low += (air - low) * (sound.dull || 0.5)
      var hz = sound.hz ? sound.hz[1] + (sound.hz[0] - sound.hz[1]) * Math.exp(-t / sound.hz[2]) : 0
      turn += 2 * Math.PI * hz / rate
      var skin = hz ? Math.sin(turn) * (sound.skin || 1) * Math.exp(-t / sound.long) : 0
      var puff = (sound.high ? air - low : low) * (sound.air || 0) * Math.exp(-t / (sound.airLong || sound.long))
      if (sound.claps) puff *= t < 0.022 ? 1 - (t % 0.011) / 0.011 : 1
      if (sound.soft) puff *= Math.min(1, t / sound.soft)
      out[i] = (skin + puff) * Math.min(1, i / 24) * Math.min(1, (out.length - i) / (rate * 0.01))
    }
    return { data: out, hz: 1 }
  }

  // [how to make one, the notes it's made for, how loud, does a note last as long as it's written]
  var BAND = {
    uke: [function (r, n) { return pluck(r, n, 1.1, 0.5) }, [60, 67, 74], 0.1, false],
    chank: [function (r, n) { return pluck(r, n, 0.16, 0.8) }, [62, 69], 0.055, false],
    marimba: [function (r, n) { return tones(r, n, 0.8, [[1, 1, 0.26], [4, 0.28, 0.07], [9.8, 0.08, 0.03], [2, 0.12, 0.16]], 0.002) }, [62, 69, 76, 83], 0.26, false],
    pan: [function (r, n) { return tones(r, n, 1.1, [[1, 0.8, 0.4], [2.003, 0.5, 0.3], [3.01, 0.22, 0.17], [4.02, 0.12, 0.1], [5.4, 0.05, 0.05]], 0.004) }, [62, 69, 76, 83], 0.26, false],
    bass: [function (r, n) { return tones(r, n, 1.1, [[1, 0.8, 0.6], [2, 0.5, 0.42], [3, 0.3, 0.26], [4, 0.14, 0.18], [5, 0.07, 0.1]], 0.004) }, [36, 43], 0.2, true],
    strings: [function (r, n) { return tones(r, n, 2.6, reeds(7, 1.25, 0.003, 9), 0.07) }, [57, 64, 71, 78], 0.045, true],
    brass: [function (r, n) { return tones(r, n, 1.4, reeds(9, 1.0, 0.0022, 1.2), 0.014) }, [64, 71, 78, 84], 0.25, true],
    pluck: [function (r, n) { return tones(r, n, 0.5, reeds(8, 0.9, 0, 0.16), 0.002) }, [62, 69, 76], 0.075, false],
    kick: [function (r) { return drum(r, 0.3, { hz: [170, 52, 0.028], long: 0.11, air: 0.25, airLong: 0.004 }) }, null, 0.27],
    snare: [function (r) { return drum(r, 0.22, { hz: [240, 185, 0.02], skin: 0.5, long: 0.06, air: 0.8, airLong: 0.075, dull: 0.3, high: true }) }, null, 0.14],
    clap: [function (r) { return drum(r, 0.24, { long: 0.07, air: 1.5, dull: 0.22, claps: true }) }, null, 0.15],
    hat: [function (r) { return drum(r, 0.07, { long: 0.016, air: 0.8, dull: 0.7, high: true }) }, null, 0.08],
    open: [function (r) { return drum(r, 0.26, { long: 0.075, air: 0.8, dull: 0.7, high: true }) }, null, 0.08],
    shaker: [function (r) { return drum(r, 0.12, { long: 0.035, air: 1, dull: 0.6, high: true, soft: 0.025 }) }, null, 0.08],
    conga: [function (r) { return drum(r, 0.3, { hz: [250, 208, 0.02], long: 0.085, air: 0.1, airLong: 0.006 }) }, null, 0.12],
    low: [function (r) { return drum(r, 0.34, { hz: [185, 146, 0.025], long: 0.11, air: 0.1, airLong: 0.006 }) }, null, 0.14],
    wood: [function (r) { return drum(r, 0.09, { hz: [980, 880, 0.01], long: 0.018, air: 0.2, airLong: 0.003 }) }, null, 0.07],
    crash: [function (r) { return drum(r, 1.4, { long: 0.42, air: 0.7, dull: 0.55, high: true }) }, null, 0.1]
  }

  // --- The three songs, as notes ---
  // A melody is one string for each bar: notes with their length in eighths, `-` for a rest. 'e5.1 g5.2' and so on.

  var CHORDS = {
    C: 'c3 e4 g4 c5', F: 'f2 f4 a4 c5', G: 'g2 d4 g4 b4', Am: 'a2 e4 a4 c5', Dm: 'd3 d4 f4 a4', E: 'e2 e4 g#4 b4',
    D: 'd3 d4 f#4 a4', A: 'a2 e4 a4 c#5', Bm: 'b2 d4 f#4 b4'
  }

  var SONGS = [
    {
      // Sand Between the Strings: C major, a swinging ukulele, a marimba that asks and a steel pan that answers.
      name: 'island', bpm: 90, swing: 0.16, key: 'c d e f g a b',
      form: 'iivvvvvvvvccccvvvvccccccccee',
      chords: 'C G C F C G C F G C F C G C C F G C F C G C F C G C C C',
      lead: ['-.8', '-.5 g4.1 b4.1 d5.1',
        'e5.1 g5.2 e5.1 c5.2 d5.1 e5.1', 'f5.1 a5.2 f5.1 c5.4', 'e5.1 g5.2 e5.1 c5.2 d5.1 e5.1', 'd5.3 b4.1 g4.3 -.1',
        'e5.1 g5.2 e5.1 c5.2 d5.1 e5.1', 'f5.1 a5.2 g5.1 f5.2 e5.1 d5.1', 'g5.2 f5.1 d5.2 b4.1 d5.2', 'c5.5 -.1 e5.1 g5.1',
        'a5.2 a5.1 g5.2 f5.1 a5.2', 'g5.3 e5.1 c5.2 -.1 e5.1', 'f5.2 f5.1 e5.2 d5.1 b4.2', 'c5.4 -.4',
        'e5.1 g5.2 e5.1 c5.2 d5.1 e5.1', 'f5.1 a5.2 f5.1 c5.4', 'g5.2 f5.1 d5.2 b4.1 d5.2', 'c5.5 -.1 e5.1 g5.1',
        'a5.2 a5.1 g5.2 f5.1 a5.2', 'g5.3 e5.1 c5.2 -.1 e5.1', 'f5.2 f5.1 e5.2 d5.1 f5.2', 'e5.3 d5.1 c5.2 e5.1 g5.1',
        'a5.2 a5.1 g5.2 a5.1 c6.2', 'g5.3 e5.1 c5.2 -.1 e5.1', 'f5.2 f5.1 e5.2 d5.1 b4.2', 'c5.4 -.1 g4.1 c5.1 e5.1',
        'g5.1 e5.1 g5.1 a5.1 g5.2 b5.2', 'c6.6 -.2'],
      second: { 10: 'f5.2 f5.1 e5.2 c5.1 f5.2', 11: 'e5.3 c5.1 g4.2 -.1 c5.1', 12: 'd5.2 d5.1 c5.2 b4.1 g4.2', 13: 'e4.4 -.4',
        18: 'f5.2 f5.1 e5.2 c5.1 f5.2', 19: 'e5.3 c5.1 g4.2 -.1 c5.1', 20: 'd5.2 d5.1 c5.2 b4.1 d5.2', 21: 'c5.3 b4.1 g4.2 c5.1 e5.1',
        22: 'f5.2 f5.1 e5.2 f5.1 a5.2', 23: 'e5.3 c5.1 g4.2 -.1 c5.1', 24: 'd5.2 d5.1 c5.2 b4.1 g4.2', 25: 'e4.4 -.4', 27: 'e5.6 -.2' }
    },
    {
      // Mirror Coconut: A minor, a bass that jumps octaves, strings that answer, and a chorus that goes up to the light.
      name: 'disco', bpm: 110, swing: 0, key: 'a b c d e f g',
      form: 'iivvvvvvvvccccccccbbbbccccccccee',
      chords: 'Am G Am Am Dm Dm F G Am E F G C Am F G Am Am Dm F G E F G C Am F G Am Am G Am',
      lead: ['-.8', '-.4 e5.1 d5.1 b4.1 g4.1',
        '-.1 a4.1 c5.1 d5.1 e5.2 d5.1 c5.1', 'a4.3 g4.1 a4.2 -.2', '-.1 d5.1 f5.1 g5.1 a5.2 g5.1 f5.1', 'e5.1 f5.2 e5.1 d5.2 -.2',
        'c5.1 c5.1 -.1 a4.2 c5.1 f5.2', 'd5.1 d5.1 -.1 b4.2 d5.1 g5.2', 'e5.2 c5.1 a4.2 b4.1 c5.1 d5.1', 'e5.4 g#4.2 b4.2',
        'a5.3 g5.1 f5.2 c5.2', 'b5.3 a5.1 g5.2 d5.2', 'c6.2 b5.1 g5.2 e5.1 g5.2', 'a5.5 -.2 g5.1',
        'a5.3 g5.1 f5.2 a5.2', 'b5.3 a5.1 g5.2 b5.2', 'c6.2 b5.1 a5.2 g5.1 e5.2', 'a5.4 -.4',
        'd5.2 f5.2 a5.3 -.1', 'c6.2 a5.2 f5.3 -.1', 'b5.2 g5.2 d5.3 -.1', 'e5.2 g#5.2 b5.4',
        'a5.3 g5.1 f5.2 c5.2', 'b5.3 a5.1 g5.2 d5.2', 'c6.2 b5.1 g5.2 e5.1 g5.2', 'a5.5 -.2 g5.1',
        'a5.3 g5.1 f5.2 a5.2', 'b5.3 a5.1 g5.2 b5.2', 'c6.2 b5.1 a5.2 g5.1 e5.2', 'a5.4 -.4',
        'g5.1 g5.1 -.1 g5.1 a5.1 b5.1 d6.2', 'a5.6 -.2'],
      second: { 13: '-.4 e5.1 g5.1 a5.1 c6.1', 17: '-.4 c6.1 a5.1 g5.1 e5.1', 25: '-.4 e5.1 g5.1 a5.1 c6.1', 29: '-.4 c6.1 a5.1 g5.1 e5.1', 31: 'c6.6 -.2' }
    },
    {
      // Everybody on the Pier: D major, three-three-two all the way, horns over a drum that never sits down.
      name: 'party', bpm: 125, swing: 0, key: 'd e f# g a b c#',
      form: 'iivvvvvvvvccccccccbbbbvvvvccccccccee',
      chords: 'D A Bm G D A Bm G D A D A Bm G D A G A G A Bm A Bm G D A D A Bm G D A G A A D',
      lead: ['-.8', '-.4 a4.1 b4.1 c#5.1 e5.1',
        'b4.1 d5.1 f#5.1 d5.1 e5.2 d5.2', 'b4.3 d5.1 g4.2 -.2', 'a4.1 d5.1 f#5.1 d5.1 e5.2 f#5.2', 'e5.3 c#5.1 a4.2 -.2',
        'b4.1 d5.1 f#5.1 d5.1 e5.2 d5.2', 'b4.2 d5.1 g5.2 f#5.1 d5.2', 'f#5.2 e5.1 d5.2 a4.1 d5.2', 'e5.4 a4.1 b4.1 c#5.1 e5.1',
        'f#5.1 f#5.1 -.1 a5.2 f#5.1 d5.2', 'e5.1 e5.1 -.1 a5.2 e5.1 c#5.2', 'd5.1 d5.1 -.1 f#5.2 d5.1 b4.2', 'g5.2 f#5.1 e5.2 d5.1 b4.2',
        'f#5.1 f#5.1 -.1 a5.2 f#5.1 d5.2', 'e5.1 e5.1 -.1 a5.2 b5.1 c#6.2', 'd6.2 b5.1 g5.2 a5.1 b5.2', 'a5.3 e5.1 a5.2 -.2',
        'd5.4 b4.3 -.1', 'c#5.4 e5.3 -.1', 'f#5.4 d5.3 -.1', 'e5.6 -.2',
        'b4.1 d5.1 f#5.1 d5.1 e5.2 d5.2', 'b4.2 d5.1 g5.2 f#5.1 d5.2', 'f#5.2 e5.1 d5.2 a4.1 d5.2', 'e5.4 a4.1 b4.1 c#5.1 e5.1',
        'f#5.1 f#5.1 -.1 a5.2 f#5.1 d5.2', 'e5.1 e5.1 -.1 a5.2 e5.1 c#5.2', 'd5.1 d5.1 -.1 f#5.2 d5.1 b4.2', 'g5.2 f#5.1 e5.2 d5.1 b4.2',
        'f#5.1 f#5.1 -.1 a5.2 f#5.1 d5.2', 'e5.1 e5.1 -.1 a5.2 b5.1 c#6.2', 'd6.2 b5.1 g5.2 a5.1 b5.2', 'a5.3 e5.1 a5.2 -.2',
        'e5.1 e5.1 -.1 e5.1 g5.1 a5.1 c#6.2', 'd6.6 -.2'],
      second: { 10: 'd5.1 d5.1 -.1 f#5.2 d5.1 a4.2', 11: 'c#5.1 c#5.1 -.1 e5.2 c#5.1 a4.2', 12: 'b4.1 b4.1 -.1 d5.2 b4.1 f#4.2', 13: 'd5.2 d5.1 b4.2 b4.1 g4.2',
        14: 'd5.1 d5.1 -.1 f#5.2 d5.1 a4.2', 15: 'c#5.1 c#5.1 -.1 e5.2 e5.1 a5.2', 16: 'b5.2 g5.1 d5.2 d5.1 g5.2', 17: 'c#5.3 c#5.1 e5.2 -.2',
        26: 'd5.1 d5.1 -.1 f#5.2 d5.1 a4.2', 27: 'c#5.1 c#5.1 -.1 e5.2 c#5.1 a4.2', 28: 'b4.1 b4.1 -.1 d5.2 b4.1 f#4.2', 29: 'd5.2 d5.1 b4.2 b4.1 g4.2',
        30: 'd5.1 d5.1 -.1 f#5.2 d5.1 a4.2', 31: 'c#5.1 c#5.1 -.1 e5.2 e5.1 a5.2', 32: 'b5.2 g5.1 d5.2 d5.1 g5.2', 33: 'c#5.3 c#5.1 e5.2 -.2', 35: 'f#5.6 -.2' }
    }
  ]

  // What the band plays under the melody, bar by bar. add(beat of the bar, instrument, note or null, how long in beats, how loud)
  var STYLES = [
    function (part, notes, add, isLast) {
      var i
      if (isLast) {
        for (i = 1; i < 4; i++) add(i * 0.04, 'uke', notes[i], 4, 1)
        add(0, 'bass', notes[0], 3, 1)
        return ['low', 'crash'].forEach(function (name) { add(0, name, null, 1, 1) })
      }
      // Down, down up, up down up.
      ;[[0, 1, 1], [1, 1, 0.8], [1.5, -1, 0.6], [2.5, -1, 0.75], [3, 1, 0.8], [3.5, -1, 0.6]].forEach(function (one) {
        for (var k = 0; k < 3; k++) add(one[0] + k * 0.022, 'uke', notes[one[1] > 0 ? k + 1 : 3 - k], 1, one[2])
      })
      for (i = 0; i < 8; i++) add(i / 2, 'shaker', null, 0.3, i % 2 ? 0.6 : 1)
      add(0, 'bass', notes[0], 1.4, 1)
      add(1.5, 'bass', notes[0], 0.5, 0.7)
      add(2, 'bass', notes[0] + 7, 1.2, 0.9)
      add(3.5, 'bass', notes[0] + 7, 0.5, 0.6)
      add(0, 'kick', null, 1, 0.7)
      add(2, 'kick', null, 1, 0.7)
      add(1, 'wood', null, 1, 1)
      add(3, 'wood', null, 1, 1)
      if (part === 'i') return
      ;[[1.5, 'conga', 0.7], [2.5, 'low', 0.8], [3, 'conga', 0.6], [3.5, 'conga', 1]].forEach(function (one) { add(one[0], one[1], null, 1, one[2]) })
      if (part === 'c') {
        add(1, 'clap', null, 1, 0.7)
        add(3, 'clap', null, 1, 0.7)
      }
    },
    function (part, notes, add, isLast) {
      var i
      if (isLast) {
        for (i = 1; i < 4; i++) add(0, 'strings', notes[i], 4, 1.3)
        add(0, 'bass', notes[0], 2.5, 1)
        return ['kick', 'clap', 'crash'].forEach(function (name) { add(0, name, null, 1, 1) })
      }
      var isBreak = part === 'b'
      for (i = 0; i < 4; i++) {
        if (!isBreak || i % 2 === 0) add(i, 'kick', null, 1, 1)
        add(i + 0.5, 'open', null, 0.3, isBreak ? 0.5 : 1)
        if (i % 2) add(i, 'clap', null, 1, 1)
        if (part !== 'i') for (var h = 0; h < 4; h++) if (h !== 2) add(i + h / 4, 'hat', null, 0.1, h ? 0.45 : 0.7)
      }
      for (i = 0; i < 8; i++) if (!isBreak || i % 4 < 2) add(i / 2, 'bass', notes[0] + (i % 2 ? 12 : 0), 0.4, i % 2 ? 0.75 : 1)
      ;[0.75, 1.5, 2.25, 2.75, 3.5].forEach(function (at) { for (var k = 1; k < 4; k++) add(at, 'chank', notes[k], 0.2, part === 'c' ? 0.7 : 0.9) })
      if (part === 'c' || isBreak) for (i = 1; i < 4; i++) add(0, 'strings', notes[i], 3.9, isBreak ? 1.1 : 0.9)
    },
    function (part, notes, add, isLast) {
      var i
      if (isLast) {
        for (i = 1; i < 4; i++) add(0, 'brass', notes[i], 3, 0.6)
        add(0, 'bass', notes[0], 2.5, 1)
        return ['kick', 'clap', 'crash'].forEach(function (name) { add(0, name, null, 1, 1) })
      }
      var isBreak = part === 'b'
      ;[0, 0.75, 1.5, 2, 2.75, 3.5].forEach(function (at, n) {
        if (!isBreak) add(at, 'snare', null, 0.2, n % 3 === 0 ? 0.55 : 0.9)
        add(at, 'bass', notes[0] + (n % 3 === 2 ? 7 : 0), 0.5, n % 3 ? 0.8 : 1)
      })
      for (i = 0; i < 4; i++) {
        if (!isBreak || i === 0) add(i, 'kick', null, 1, 1)
        add(i + 0.5, 'hat', null, 0.1, 1)
        if (isBreak && i % 2) add(i, 'clap', null, 1, 0.9)
      }
      if (part === 'c') { add(1, 'clap', null, 1, 0.8); add(3, 'clap', null, 1, 0.8) }
      for (i = 0; i < 8; i++) add(i / 2, 'pluck', notes[[1, 2, 3, 2, 3, 2, 1, 2][i]] + (part === 'c' ? 12 : 0), 0.4, part === 'c' ? 0.6 : 0.8)
      if (isBreak) for (i = 1; i < 4; i++) add(0, 'strings', notes[i], 3.9, 1.2)
      if (part === 'c') for (i = 1; i < 4; i++) add(0, 'strings', notes[i], 3.9, 0.7)
    }
  ]

  // Who plays the melody in which part of the song, and how loud: [verse, chorus, everything else], and the second voice.
  var VOICES = [
    { i: [['marimba', 1]], v: [['marimba', 1]], c: [['pan', 1], ['marimba', 0.4]], e: [['pan', 1]], second: ['marimba', 0.55] },
    { i: [['brass', 0.8]], v: [['brass', 0.9]], c: [['brass', 0.95], ['pan', 0.6]], b: [['pan', 1]], e: [['brass', 1]], second: ['strings', 1.2] },
    { i: [['brass', 0.8]], v: [['pan', 1], ['pluck', 0.5]], c: [['brass', 0.95], ['pan', 0.6]], b: [['pan', 1]], e: [['brass', 1]], second: ['brass', 0.5] }
  ]

  // Every sound of a song in its order: { at: beats, by, note, long: beats, loud, lead }.
  var written = []
  function notesOf(song) {
    if (written[song]) return written[song]
    var sheet = SONGS[song]
    var chords = sheet.chords.split(' ')
    var all = []
    // A swinging eighth comes a little late.
    function swung(at) { return at + (Math.abs(at % 1 - 0.5) < 0.1 ? sheet.swing : 0) }
    function melody(bar, line, voices, isLead) {
      var at = 0
      line.split(' ').forEach(function (word) {
        var cut = word.split('.')
        var long = Number(cut[1]) / 2
        if (cut[0] !== '-') {
          voices.forEach(function (voice, n) {
            all.push({ at: bar * 4 + swung(at), by: voice[0], note: noteOf(cut[0]), long: long * 0.92, loud: voice[1], lead: isLead && n === 0 })
          })
        }
        at += long
      })
    }
    for (var bar = 0; bar < sheet.form.length; bar++) {
      var part = sheet.form.charAt(bar)
      melody(bar, sheet.lead[bar], VOICES[song][part], true)
      if (sheet.second[bar]) melody(bar, sheet.second[bar], [VOICES[song].second], false)
      STYLES[song](part, CHORDS[chords[bar]].split(' ').map(noteOf), function (at, by, note, long, loud) {
        all.push({ at: bar * 4 + swung(at), by: by, note: note, long: long, loud: loud })
      }, bar === sheet.form.length - 1)
      if ((part === 'c' || part === 'b') && sheet.form.charAt(bar - 1) !== part) all.push({ at: bar * 4, by: 'crash', note: null, long: 1, loud: 0.8 })
    }
    written[song] = all.sort(function (a, b) { return a.at - b.at })
    return written[song]
  }

  // As tanh, which an old browser may not have.
  function flat(x) {
    var a = Math.exp(x)
    return (a - 1 / a) / (a + 1 / a)
  }

  // The players: they need a sound context and somewhere to play into.
  function createBand(audio, out) {
    var made = {}
    var sounding = []
    // The loudest moments are pressed down softly, so nothing is ever cut off, whatever comes together.
    var desk = audio.createWaveShaper()
    var curve = new Float32Array(2049)
    for (var c = 0; c < curve.length; c++) curve[c] = MOST_LOUD * flat((c / 1024 - 1) * 2 / MOST_LOUD)
    desk.curve = curve
    desk.connect(out)
    var table = audio.createGain()
    table.gain.value = 0.5 // The curve reaches from -2 to 2.
    table.connect(desk)
    // A soft echo for the melody.
    var echo = audio.createDelay(1)
    var again = audio.createGain()
    var wet = audio.createGain()
    again.gain.value = 0.28
    wet.gain.value = 0.16
    echo.connect(again)
    again.connect(echo)
    echo.connect(wet)
    wet.connect(table)

    function make(name) {
      made[name] = (BAND[name][1] || [null]).map(function (note) {
        var one = BAND[name][0](audio.sampleRate, note)
        var buffer = audio.createBuffer(1, one.data.length, audio.sampleRate)
        // As loud as each other, whatever the note.
        var most = 0
        for (var i = 0; i < one.data.length; i++) most = Math.max(most, Math.abs(one.data[i]))
        for (i = 0; i < one.data.length; i++) one.data[i] /= most
        for (i = 1; i <= 800 && i <= one.data.length; i++) one.data[one.data.length - i] *= (i - 1) / 800 // Never cut off.
        buffer.getChannelData(0).set(one.data)
        return { buffer: buffer, hz: one.hz }
      })
    }

    return {
      // Works out one more instrument for this song. true when they're all there.
      tune: function (song) {
        var notes = notesOf(song)
        echo.delayTime.value = 45 / SONGS[song].bpm
        for (var i = 0; i < notes.length; i++) {
          if (made[notes[i].by]) continue
          make(notes[i].by)
          return false
        }
        return true
      },
      // One note, `when` on the clock of the sound.
      play: function (one, when, beat) {
        var how = BAND[one.by]
        if (!made[one.by]) make(one.by)
        var hz = one.note === null ? 1 : hertz(one.note)
        var best = made[one.by].reduce(function (near, other) { return Math.abs(Math.log(other.hz / hz)) < Math.abs(Math.log(near.hz / hz)) ? other : near })
        var source = audio.createBufferSource()
        var gain = audio.createGain()
        source.buffer = best.buffer
        source.playbackRate.value = hz / best.hz
        gain.gain.setValueAtTime(how[2] * one.loud, when)
        var end = when + best.buffer.duration * best.hz / hz
        if (how[3] && when + one.long * beat < end) {
          end = when + one.long * beat
          gain.gain.setValueAtTime(how[2] * one.loud, end)
          gain.gain.linearRampToValueAtTime(0, end + 0.06)
          end += 0.06
        }
        source.connect(gain)
        gain.connect(table)
        if (one.lead) gain.connect(echo)
        source.start(when)
        source.stop(end)
        var mine = { source: source, gain: gain }
        sounding.push(mine)
        source.onended = function () {
          gain.disconnect()
          var i = sounding.indexOf(mine)
          if (i >= 0) sounding.splice(i, 1)
        }
      },
      hush: function (seconds) {
        sounding.forEach(function (one) {
          one.gain.gain.cancelScheduledValues(0)
          one.gain.gain.setTargetAtTime(0, audio.currentTime, seconds / 6)
          try { one.source.stop(audio.currentTime + seconds) } catch (_) { /* It hadn't begun, or was over. */ }
        })
        sounding = []
      }
    }
  }

  // --- The clock of the dance: what one hears just now ---

  var AHEAD = 1 // Seconds of notes that are handed over early, so a stutter of the picture is never heard.
  var LOST = 300 // Further than this from the round, in ms, and the band begins again at the right place.
  var STALE = 450 // No news from the round for so long, in ms: the TV has lost it, and the band waits for the next.
  var STUCK = 600

  // Context: the browser's way to make sound, or nothing. isOff: has somebody turned the sound off?
  function createPlayer(Context, isOff) {
    var audio = null
    var band, level
    var isBroken = !Context
    var askedAt = -Infinity
    var playing = null // { song, time, ms, rate, next }: at `time` on the clock of the sound the song was at `ms`.
    var heard = 0
    var heardAt = 0
    var newest = null // Where the round was last, and since when it's been there.
    var newsAt = 0
    var shown = -Infinity // The dancer never goes back behind this.
    var handed = { song: -1, notes: 0 } // So many notes of this song the band has had. None of them is played twice in a round.
    var bentAt = 0
    var last = -1 // The clock of the sound, and when it last moved.
    var movedAt = 0

    function late() { return Math.min(0.3, audio.outputLatency || audio.baseLatency || 0) }
    function place(time) { return playing.ms + (time - playing.time) * 1000 * playing.rate }

    // A browser may want a key first. Then it goes by the round's clock, and the band comes in as soon as it can.
    function isAwake(at) {
      if (isBroken) return false
      try {
        if (!audio) {
          audio = new Context()
          level = audio.createGain()
          level.gain.value = 0
          level.connect(audio.destination)
          band = createBand(audio, level)
        }
        if (audio.state !== 'running') {
          if (at - askedAt > 700) {
            askedAt = at
            var asked = audio.resume()
            if (asked && asked.catch) asked.catch(function () {})
          }
          return false
        }
      } catch (_) {
        isBroken = true
        return false
      }
      if (audio.currentTime !== last) {
        last = audio.currentTime
        movedAt = at
      }
      return at - movedAt < STUCK
    }

    function forget() {
      shown = -Infinity
      handed.notes = 0
    }

    // seconds: how long the sound takes to go.
    function stop(seconds) {
      if (!playing) return
      playing = null
      level.gain.cancelScheduledValues(0)
      level.gain.setTargetAtTime(0, audio.currentTime, seconds / 4)
      band.hush(seconds)
    }

    function begin(song, ms, at) {
      if (playing) band.hush(0.12)
      var notes = notesOf(song)
      var from = (ms + late() * 1000 + 20) * SONGS[song].bpm / 60000
      var next = 0
      if (handed.song !== song) handed = { song: song, notes: 0 }
      while (next < notes.length && (next < handed.notes || notes[next].at < from)) next++
      playing = { song: song, time: audio.currentTime, ms: ms + late() * 1000, rate: 1, next: next }
      heard = ms
      heardAt = at
    }

    function handOver() {
      var notes = notesOf(playing.song)
      var beat = 60 / SONGS[playing.song].bpm
      for (; playing.next < notes.length; playing.next++) {
        var when = playing.time + (notes[playing.next].at * beat * 1000 - playing.ms) / 1000 / playing.rate
        if (when > audio.currentTime + AHEAD) return
        if (when >= audio.currentTime) band.play(notes[playing.next], when, beat)
        handed.notes = playing.next + 1
      }
    }

    function listen(song, ms, at) {
      if (!playing || playing.song !== song) begin(song, ms, at)
      var real = place(audio.currentTime) - late() * 1000
      heard += (at - heardAt) * playing.rate // Between two steps of the sound's clock.
      heardAt = at
      heard += Math.abs(real - heard) > 90 ? real - heard : (real - heard) * 0.08
      var off = real - ms
      if (Math.abs(off) > LOST) {
        begin(song, ms, at)
        off = 0
      }
      // Two clocks are never quite the same. The band plays up to a twentieth quicker or slower, in the same key, and gets
      // there bit by bit, so nobody hears it and the dancer never leaps.
      if (at - bentAt > 200) {
        bentAt = at
        var goal = Math.abs(off) < 30 ? 1 : 1 - Math.max(-0.05, Math.min(0.05, off / 3500))
        var rate = playing.rate + Math.max(-0.005, Math.min(0.005, goal - playing.rate))
        if (rate !== playing.rate) {
          playing.ms = place(audio.currentTime)
          playing.time = audio.currentTime
          playing.rate = rate
        }
      }
      level.gain.setTargetAtTime(isOff() ? 0 : 1, audio.currentTime, 0.05)
      handOver()
      return heard
    }

    return {
      // Where the song is, in ms. `ms` is where the round is, and `at` the browser's own clock.
      follow: function (song, ms, isStill, at) {
        if (ms !== newest) {
          if (ms < newest - 5000) forget() // Another round.
          newest = ms
          newsAt = at
        }
        var isLost = at - newsAt > STALE
        var now = ms
        if (!isAwake(at) || !band.tune(song)) {
          if (audio && playing) stop(0.12)
        } else if (isStill || isLost || ms < -1200) {
          // While everything stands still, so does the band. Afterwards it goes on from there. When the round is lost it
          // fades instead, and comes in again where the round is then.
          stop(isLost ? 0.5 : 0.12)
        } else now = listen(song, ms, at)
        if (isLost && !isStill) now = Math.max(ms, shown)
        shown = Math.max(shown, now)
        return shown
      },
      tune: function (song, at) { if (isAwake(at)) band.tune(song) },
      stop: function () {
        forget()
        if (audio) stop(0.12)
      },
      close: function () {
        if (!audio) return
        stop(0.12)
        var over = audio.close && audio.close()
        if (over && over.catch) over.catch(function () {})
        audio = null
        isBroken = true
      }
    }
  }

  // --- The moves: the same as in moves.mjs, where they're explained ---

  var MOVES = [
    ['Sway high', 4, [0, -88, -92, 24, -104, -16, 0, 0, 0], [2, -24, -104, 88, -92, 16, 0, 0, 0]],
    ['Clap high', 2, [0, -84, -66, 84, -66, 0, 8, 0, 0], [1, -9, -112, 9, -112, 0, -4, 0, 0]],
    ['Touch the sky', 4, [0, -46, 64, 92, -94, 8, -4, 0, 1], [2, -46, 64, -8, 60, -8, 8, 0, 1]],
    ['Roll arms', 4, [0, -20, 45, 20, 18, 0, 8, 0, 0], [0.5, 0, 48, 0, 0, 0, 8, 0, 0], [1, 20, 10, -20, -8, 0, 2, 0, 0], [1.5, 0, -28, 0, -4, 0, -5, 0, 0], [2, -20, -25, 20, 12, 0, -4, 0, 0], [2.5, 0, 8, 0, 40, 0, 1, 0, 0], [3, 20, 10, -20, 40, 0, 2, 0, 0], [3.5, 0, 12, 0, 44, 0, 2, 0, 0]],
    ['Wave, wave', 4, [0, -104, -76, 57, 92, -10, 0, 0, 0], [0.5, -62, -98, 57, 92, -10, 0, 0, 0], [1, -104, -76, 57, 92, -10, 0, 0, 0], [2, -57, 92, 104, -76, 10, 0, 0, 0], [2.5, -57, 92, 62, -98, 10, 0, 0, 0], [3, -57, 92, 104, -76, 10, 0, 0, 0]],
    ['Shoulders', 2, [0, -48, 12, 48, 36, -28, 0, 0, 0], [1, -48, 36, 48, 12, 28, 0, 0, 0]],
    ['Step, touch', 4, [0, -66, 58, 30, 36, -46, 0, 0, 0], [1, -48, 20, 48, 20, -46, 4, -1, 0], [2, -30, 36, 66, 58, 46, 0, 0, 0], [3, -48, 20, 48, 20, 46, 4, 1, 0]],
    ['Punch up', 2, [0, -52, -108, 44, 18, -8, 0, 0, 0], [1, -44, 18, 52, -108, 8, 0, 0, 0]],
    ['Swim', 4, [0, -12, 8, 12, 8, 0, 6, 0, 0], [1, -16, -62, 16, -62, 0, -4, 0, 0], [2, -120, -34, 120, -34, 0, 0, 0, 0], [3, -104, 42, 104, 42, 0, 4, 0, 0]],
    ['Hula arms', 4, [0, -118, 10, -42, 24, 20, 4, 0, 0], [1, -112, -16, -36, 2, 24, 0, 0, 0], [2, 42, 24, 118, 10, -20, 4, 0, 0], [3, 36, 2, 112, -16, -24, 0, 0, 0]],
    ['Flap wings', 2, [0, -116, -46, 116, -46, 0, -6, 0, 0], [1, -104, 54, 104, 54, 0, 10, 0, 0]],
    ['Hi, and bow', 4, [0, -92, -66, 92, -66, 0, -4, 0, 0], [2, -56, 74, 56, 74, 0, 48, 0, 0]],
    ['Head, hips', 4, [0, -34, -76, 34, -76, 0, 0, 0, 0], [2, -46, 68, 46, 68, 0, 8, 0, 0]],
    ['Be a star', 2, [0, -98, -86, 98, -86, 0, -12, 0, 1], [1, -54, 90, 54, 90, 0, 10, 0, 0]],
    ['Big sun', 4, [0, -14, 62, 14, 62, 0, 8, 0, 0], [1, -116, 0, 116, 0, 0, 0, 0, 0], [2, -20, -112, 20, -112, 0, -6, 0, 0], [3, -116, 0, 116, 0, 0, 0, 0, 0]],
    ['Twist', 2, [0, -76, 44, 0, 44, 10, 4, 0, 1], [1, 0, 44, 76, 44, -10, 4, 0, 1]],
    ['Hold it!', 1, [0, -112, -52, -28, -78, -14, 0, 0, 0]],
    ['Hold it!', 1, [0, -46, 64, 92, -94, 10, 0, 0, 1]],
    ['Hold it!', 1, [0, -92, -92, 92, -92, 0, 0, 0, 1]]
  ]
  var PLANS = [
    [[0, 8, 0, 0], [9, 8, 0, 0], [4, 8, 0, 1], [14, 8, 0, 0], [1, 8, 0, 0], [10, 8, 0, 0], [6, 8, 0, 0], [9, 8, 1, 1], [1, 8, 0, 0], [10, 8, 0, 0], [1, 8, 0, 0], [10, 8, 0, 0], [16, 8, 0, 1]],
    [[6, 8, 0, 0], [5, 8, 0, 0], [15, 8, 0, 0], [12, 8, 0, 0], [2, 8, 0, 1], [3, 8, 0, 0], [2, 8, 1, 1], [1, 8, 0, 0], [11, 8, 0, 0], [4, 8, 0, 1], [2, 8, 0, 1], [3, 8, 0, 0], [2, 8, 1, 1], [1, 8, 0, 0], [17, 8, 0, 1]],
    [[15, 8, 0, 0], [8, 8, 0, 0], [7, 8, 0, 1], [12, 8, 0, 0], [13, 8, 0, 0], [10, 8, 0, 0], [1, 8, 0, 0], [8, 8, 0, 0], [11, 8, 0, 0], [5, 8, 0, 0], [7, 8, 0, 1], [12, 8, 0, 0], [13, 4, 0, 0], [10, 4, 0, 0], [13, 4, 0, 0], [10, 4, 0, 0], [7, 4, 0, 1], [1, 4, 0, 0], [7, 4, 0, 1], [13, 4, 0, 0], [18, 8, 0, 0]]
  ]
  var INTRO = 8
  var FIRST_POSE = 16

  function smooth(t) { return t * t * (3 - 2 * t) }

  function poseAt(id, beat, flip, two) {
    var move = MOVES[id]
    var at = ((beat % move[1]) + move[1]) % move[1]
    var i = move.length - 1
    while (move[i][0] > at) i -= 1
    var next = i + 1 < move.length ? move[i + 1] : move[2]
    var until = (i + 1 < move.length ? next[0] : move[1]) - at
    var part = until >= 1 ? 0 : smooth(1 - until / Math.min(1, until + at - move[i][0]))
    var p = []
    for (var n = 1; n < 9; n++) p.push(move[i][n] + (next[n] - move[i][n]) * part)
    if (flip) p = [-p[2], p[3], -p[0], p[1], -p[4], p[5], -p[6], p[7]]
    if (two) {
      p[0] = Math.max(-90, Math.min(90, p[0]))
      p[2] = Math.max(-90, Math.min(90, p[2]))
      p[4] *= 0.6
    }
    return p
  }

  var slotLists = []
  function slotsOf(song) {
    if (!slotLists[song]) {
      var from = INTRO
      slotLists[song] = PLANS[song].map(function (slot) {
        from += slot[1]
        return { id: slot[0], from: from - slot[1], to: from, flip: slot[2], apart: slot[3] }
      })
    }
    return slotLists[song]
  }

  // Which move it is at this beat. Before the first one the dancer shows it already.
  function slotAt(song, beat) {
    var slots = slotsOf(song)
    var n = 0
    while (n + 1 < slots.length && beat >= slots[n + 1].from) n++
    return n
  }

  // The dancer goes over into the next move just before its first beat.
  function danceAt(song, beat, place, people) {
    var slots = slotsOf(song)
    var n = slotAt(song, beat)
    function pose(k) {
      var slot = slots[k]
      return poseAt(slot.id, beat - slot.from, people === 2 && slot.apart && place === 1 ? 1 - slot.flip : slot.flip, people === 2)
    }
    var now = pose(n)
    if (n + 1 === slots.length || slots[n + 1].from - beat > 0.6) return now
    var part = smooth(1 - (slots[n + 1].from - beat) / 0.6)
    return pose(n + 1).map(function (to, i) { return now[i] + (to - now[i]) * part })
  }

  // --- From a pose to thirteen joints, as the beasts of games/body/art.js want them ---

  var ARM = 67
  function between(a, b, t) { return a + (b - a) * t }
  // The elbow of an arm from a to b: outwards, and rather down. Where both ways are as good it's in between, so the arm
  // points at whoever looks and the elbow never leaps.
  function bend(a, b, side) {
    var x = b[0] - a[0]
    var y = b[1] - a[1]
    var far = Math.max(12, Math.sqrt(x * x + y * y))
    var out = Math.sqrt(Math.max(0, ARM * ARM - far * far / 4))
    var better = (-y * side + x * 0.35) / far * out / 45
    var way = Math.max(-1, Math.min(1, better)) * out
    // A hand that passes its own shoulder: the elbow stays out at the side.
    var free = smooth(Math.min(1, far / 100))
    return [a[0] + between(side * 52, x / 2 - y / far * way, free), a[1] + between(26, y / 2 + x / far * way, free)]
  }

  // Somebody 480 high whose feet are at 515. `beat` gives them a little bounce of their own.
  function jointsOf(pose, x, beat, sits) {
    var bounce = beat === null ? 0 : 5 * Math.abs(Math.sin(beat * Math.PI))
    var middle = [x + pose[4] * 1.25, 205 + pose[5] * 1.25 + bounce]
    var hips = [x + pose[4] * 0.8, 330 + pose[5] * 0.55 + bounce * 0.7]
    var tilt = pose[4] * 0.12
    var a = [middle[0] - 46, middle[1] - tilt]
    var b = [middle[0] + 46, middle[1] + tilt]
    var left = [middle[0] + pose[0] * 1.25, middle[1] + pose[1] * 1.25]
    var right = [middle[0] + pose[2] * 1.25, middle[1] + pose[3] * 1.25]
    var joints = [[middle[0] + pose[4] * 0.2, middle[1] - 60 + Math.max(0, pose[5]) * 0.5], a, b, bend(a, left, -1), bend(b, right, 1), left, right, [hips[0] - 26, hips[1]], [hips[0] + 26, hips[1]]]
    if (sits) return joints.concat([null, null, null, null])
    var knees = []
    var feet = []
    for (var side = -1; side <= 1; side += 2) {
      var up = Math.max(0, -side * pose[6])
      var foot = [x + pose[4] * 1.1 + side * (32 + pose[7] * 30) - side * up * 14, 510 - up * 34]
      feet.push(foot)
      knees.push([(hips[0] + side * 26 + foot[0]) / 2 + side * (6 + (hips[1] - 330) * 0.7 + up * 16), (hips[1] + foot[1]) / 2 - up * 8])
    }
    return joints.concat(knees, feet)
  }

  // --- The dancer: a gecko with one yellow glove and one pink one ---

  var GLOVES = ['#ffd13b', '#ff6fb1'] // On the left and the right of the TV, on the dancer and on whoever dances along.
  var GREEN = '#58c27a'
  var LIME = '#b8efb0'
  var MOSS = '#1f7a4d'
  var kit, art, pictures, player, state, screen

  function headOf(song, isWow) {
    return kit.drawn(320, 320, function (c) {
      c.scale(1.6, 1.6)
      c.translate(100, 118)
      var side
      if (song === 1) { // A cloud of curls.
        for (var i = 0; i < 11; i++) {
          var turn = Math.PI * (1 + i / 10)
          art.dot(c, Math.cos(turn) * 62, Math.sin(turn) * 62 - 14, 31, art.INK)
        }
        for (i = 0; i < 11; i++) {
          turn = Math.PI * (1 + i / 10)
          art.dot(c, Math.cos(turn) * 58, Math.sin(turn) * 58 - 14, 25, i % 2 ? '#7a4a2a' : '#8d5932')
        }
      }
      art.oval(c, 0, 4, 68, 48)
      art.inked(c, GREEN, 7)
      art.oval(c, 0, 20, 50, 27)
      c.fillStyle = LIME
      c.fill()
      for (side = -1; side <= 1; side += 2) {
        art.dot(c, side * 40, -34, 27, art.INK)
        art.dot(c, side * 40, -34, 21, GREEN)
        if (song === 1) continue
        art.dot(c, side * 40, -34, 17, '#ffffff')
        art.oval(c, side * 38, -32, 7, 12)
        c.fillStyle = art.INK
        c.fill()
        art.dot(c, side * 38 + 3, -38, 3.6, '#ffffff')
      }
      for (side = -1; side <= 1; side += 2) {
        art.dot(c, side * 50, 12, 9, '#ff9db0')
        art.dot(c, side * 7, 0, 3, art.INK)
        art.dot(c, side * 24, -12, 4, MOSS)
      }
      c.beginPath()
      if (isWow) art.oval(c, 0, 26, 17, 16)
      else {
        c.moveTo(-34, 14)
        c.quadraticCurveTo(0, 28, 34, 14)
        c.quadraticCurveTo(26, 44, 0, 44)
        c.quadraticCurveTo(-26, 44, -34, 14)
        c.closePath()
      }
      art.inked(c, '#8c1c30', 5)
      art.oval(c, 0, 37, 12, 5)
      c.fillStyle = '#ff8fa0'
      c.fill()
      if (song === 0) flower(c, 50, -56, 22, '#ff6f91')
      if (song === 1) {
        // Sunglasses.
        c.lineWidth = 7
        c.strokeStyle = art.INK
        c.beginPath()
        c.moveTo(-20, -34)
        c.lineTo(20, -34)
        c.stroke()
        for (side = -1; side <= 1; side += 2) {
          art.oval(c, side * 40, -34, 27, 20)
          art.inked(c, '#34245e', 7)
          art.oval(c, side * 40 - 8, -41, 8, 4, -0.4)
          c.fillStyle = '#c9b8ff'
          c.fill()
        }
      }
      if (song === 2) {
        art.shape(c, [-26, -44, 26, -44, 4, -108])
        art.inked(c, '#ff5f7e', 6)
        c.save()
        art.shape(c, [-26, -44, 26, -44, 4, -108])
        c.clip()
        c.fillStyle = '#ffd13b'
        c.fillRect(-30, -66, 60, 9)
        c.fillRect(-30, -88, 60, 7)
        c.restore()
        art.dot(c, 4, -106, 11, art.INK)
        art.dot(c, 4, -106, 7.5, '#ffffff')
      }
    })
  }

  function flower(c, x, y, r, fill) {
    for (var ring = 0; ring < 2; ring++) {
      for (var i = 0; i < 5; i++) {
        var turn = i * Math.PI * 0.4 - Math.PI / 2
        art.dot(c, x + Math.cos(turn) * r * 0.6, y + Math.sin(turn) * r * 0.6, r * (ring ? 0.46 : 0.6), ring ? fill : art.INK)
      }
    }
    art.dot(c, x, y, r * 0.3, '#ffd13b')
  }

  var SHIRTS = ['#ff7f50', '#7a5cf0', '#1fa6c9']
  function bodyOf(song) {
    return kit.drawn(260, 300, function (c) {
      c.scale(1.6, 1.6)
      c.translate(81, 14)
      function outline() {
        c.beginPath()
        c.moveTo(-34, 0)
        c.bezierCurveTo(-60, 20, -56, 90, -44, 140)
        c.quadraticCurveTo(0, 160, 44, 140)
        c.bezierCurveTo(56, 90, 60, 20, 34, 0)
        c.closePath()
      }
      outline()
      art.inked(c, SHIRTS[song], 7)
      c.save()
      outline()
      c.clip()
      art.shape(c, [-18, -6, 18, -6, 12, 160, -12, 160])
      c.fillStyle = LIME
      c.fill()
      flower(c, -38, 40, 15, '#ffffff')
      flower(c, 38, 62, 15, '#ffffff')
      flower(c, -32, 88, 12, '#ffe08a')
      flower(c, 34, 22, 11, '#ffe08a')
      c.fillStyle = art.INK
      c.fillRect(-60, 108, 120, 6)
      c.fillStyle = '#fff3dd'
      c.fillRect(-60, 114, 120, 60)
      c.restore()
      outline()
      c.lineWidth = 7
      c.strokeStyle = art.INK
      c.stroke()
    })
  }

  function drawArm(g, from, elbow, hand, glove) {
    g.lineCap = g.lineJoin = 'round'
    g.beginPath()
    g.moveTo(from[0], from[1])
    g.lineTo(elbow[0], elbow[1])
    g.lineTo(hand[0], hand[1])
    g.lineWidth = 34
    g.strokeStyle = art.INK
    g.stroke()
    g.lineWidth = 23
    g.strokeStyle = GREEN
    g.stroke()
    // A glove with three round fingers, the way the arm points.
    var turn = Math.atan2(hand[1] - elbow[1], hand[0] - elbow[0])
    for (var ring = 0; ring < 2; ring++) {
      g.beginPath()
      g.arc(hand[0], hand[1], ring ? 20 : 26, 0, Math.PI * 2)
      for (var i = -1; i <= 1; i++) {
        var x = hand[0] + Math.cos(turn + i * 0.75) * 25
        var y = hand[1] + Math.sin(turn + i * 0.75) * 25
        g.moveTo(x, y)
        g.arc(x, y, ring ? 7.5 : 13, 0, Math.PI * 2)
      }
      g.fillStyle = ring ? glove : art.INK
      g.fill()
    }
  }

  function drawDancer(g, points, song, beat, isWow) {
    var a = points[1]
    var b = points[2]
    var hips = [(points[7][0] + points[8][0]) / 2, points[7][1]]
    var wag = Math.sin(beat * Math.PI) * 26
    // The tail.
    for (var ring = 0; ring < 2; ring++) {
      g.lineCap = 'round'
      g.lineWidth = ring ? 20 : 31
      g.strokeStyle = ring ? GREEN : art.INK
      g.beginPath()
      g.moveTo(hips[0], hips[1] + 18)
      g.bezierCurveTo(hips[0] + 70, hips[1] + 90, hips[0] + 96 + wag, hips[1] + 110, hips[0] + 104 + wag, hips[1] + 62)
      g.stroke()
    }
    for (var side = 0; side < 2; side++) {
      var hip = points[7 + side]
      var knee = points[9 + side]
      var foot = points[11 + side]
      art.limb(g, hip[0], hip[1], knee[0], knee[1], foot[0], foot[1], 25, GREEN)
      art.oval(g, foot[0] + (side ? 7 : -7), foot[1] + 4, 27, 15)
      art.inked(g, '#ffffff', 6)
    }
    var middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    var turn = Math.atan2(middle[0] - hips[0], hips[1] - middle[1])
    var tall = hips[1] - middle[1]
    g.save()
    g.translate(middle[0], middle[1])
    g.rotate(turn)
    if (pictures.bodies[song]) g.drawImage(pictures.bodies[song], -78, -20, 156, (tall + 52) * 1.05)
    else {
      art.oval(g, 0, tall / 2 + 10, 52, tall / 2 + 26)
      art.inked(g, SHIRTS[song], 7)
    }
    g.restore()
    g.save()
    g.translate(points[0][0], points[0][1] - 10)
    g.rotate(turn * 0.5 + Math.sin(beat * Math.PI) * 0.05)
    var head = (isWow && pictures.wows[song]) || pictures.heads[song]
    if (head) g.drawImage(head, -100, -118, 200, 200)
    else {
      art.oval(g, 0, 4, 68, 48)
      art.inked(g, GREEN, 7)
      art.dot(g, -40, -34, 14, art.INK)
      art.dot(g, 40, -34, 14, art.INK)
    }
    g.restore()
    drawArm(g, a, points[3], points[5], GLOVES[0])
    drawArm(g, b, points[4], points[6], GLOVES[1])
  }

  // Everybody is drawn 480 high, and stands on the floor at `y` in this size.
  function on(g, x, y, size, from, draw) {
    g.save()
    g.translate(x, y)
    g.scale(size, size)
    g.translate(-from, -515)
    draw()
    g.restore()
  }

  function shadow(g, x, y, size) {
    art.oval(g, x, y + 2, 92 * size, 17 * size)
    g.fillStyle = 'rgba(20,16,40,0.32)'
    g.fill()
  }

  // --- The beach, the floor and the lights ---

  var LOOKS = [
    { sky: ['#ffdf94', '#ff9d7c'], sea: '#38b6c4', foam: '#8fe3dc', sand: '#f3d08f', floor: '#c98a4b', edge: '#7c4a22', tiles: ['#ffcf5c', '#ff9d6e', '#7fe0c3', '#ffe9a6'] },
    { sky: ['#1a1548', '#5b3a94'], sea: '#2c3f86', foam: '#5f74c4', sand: '#6d5a8f', floor: '#33245f', edge: '#1a1140', tiles: ['#ff5fa8', '#59d7ff', '#a77bff', '#ffd84f'] },
    { sky: ['#2f4fa3', '#ff8f8a'], sea: '#1f7fae', foam: '#7fc8e2', sand: '#e0a878', floor: '#a8623c', edge: '#5e3219', tiles: ['#ff6b6b', '#ffd13b', '#4fe0b0', '#ff9bd2'] }
  ]

  function palm(c, x, y, high, way, trunk, green) {
    c.lineCap = 'round'
    c.strokeStyle = trunk
    c.lineWidth = 22
    c.beginPath()
    c.moveTo(x, y)
    c.quadraticCurveTo(x + way * 6, y - high * 0.5, x + way * 40, y - high)
    c.stroke()
    for (var i = 0; i < 7; i++) {
      c.save()
      c.translate(x + way * 40, y - high)
      c.rotate(-Math.PI * 1.13 + i * Math.PI * 0.21)
      c.beginPath()
      c.moveTo(0, 0)
      c.quadraticCurveTo(74, -44, 142, 14)
      c.quadraticCurveTo(70, -6, 0, 0)
      c.closePath()
      c.fillStyle = green[i % 2]
      c.fill()
      c.restore()
    }
  }

  // The lights on their string: where they hang.
  function bulbs() {
    var all = []
    for (var i = 0; i < 15; i++) {
      var t = (i + 0.5) / 15
      all.push([t * 960, 86 + Math.abs(Math.sin(t * Math.PI * 3)) * 34])
    }
    return all
  }

  // The beach by day and by night, in parts: a TV that opens in the middle of a song can't paint all of it in one picture.
  function paintBeach(song) {
    var look = LOOKS[song]
    var c, i
    var parts = [
      function () {
        pictures.base = kit.drawn(960, 540, function (context) { c = context })
        var sky = c.createLinearGradient(0, 0, 0, 300)
        sky.addColorStop(0, look.sky[0])
        sky.addColorStop(1, look.sky[1])
        c.fillStyle = sky
        c.fillRect(0, 0, 960, 540)
        if (song !== 1) {
          c.globalAlpha = 0.35
          art.dot(c, 480, 262, 128, '#fff3c4')
          c.globalAlpha = 1
          art.dot(c, 480, 262, 88, song ? '#ffd28a' : '#fff6d6')
        }
        c.fillStyle = look.sea
        c.fillRect(0, 262, 960, 90)
        c.strokeStyle = look.foam
        c.lineWidth = 4
        c.lineCap = 'round'
        for (i = 0; i < 22; i++) {
          var x = (i * 211) % 960
          var y = 276 + (i * 37) % 50
          c.beginPath()
          c.moveTo(x, y)
          c.quadraticCurveTo(x + 18, y - 6, x + 36, y)
          c.stroke()
        }
        c.fillStyle = look.sand
        c.beginPath()
        c.moveTo(0, 338)
        c.quadraticCurveTo(240, 316, 480, 330)
        c.quadraticCurveTo(720, 344, 960, 322)
        c.lineTo(960, 540)
        c.lineTo(0, 540)
        c.closePath()
        c.fill()
      },
      function () {
        var leaves = song === 1 ? ['#223a66', '#2c4a7c'] : ['#2f8f63', '#3fae76']
        palm(c, 34, 380, 262, 1, song === 1 ? '#2a1f4f' : '#8a5a33', leaves)
        palm(c, 934, 384, 230, -1, song === 1 ? '#2a1f4f' : '#8a5a33', leaves)
        // The string with its lights.
        c.strokeStyle = art.INK
        c.lineWidth = 4
        c.beginPath()
        for (i = 0; i <= 90; i++) {
          var t = i / 90
          c.lineTo(t * 960, 72 + Math.abs(Math.sin(t * Math.PI * 3)) * 34)
        }
        c.stroke()
        // Where they dance.
        art.shape(c, [70, 350, 890, 350, 960, 456, 0, 456])
        art.inked(c, look.floor, 8)
        c.fillStyle = look.edge
        c.fillRect(0, 452, 960, 88)
      },
      function () { pictures.dim[song] = lit(song, false) },
      function () { pictures.bright[song] = lit(song, true) }
    ]
    function starry(from) {
      return function () {
        for (var n = from; n < from + 35; n++) art.dot(c, (n * 167 + 31) % 960, (n * 71 + 13) % 230, n % 7 ? 1.6 : 2.8, n % 3 ? '#ffffff' : '#ffe9a6')
      }
    }
    return song === 1 ? [parts[0], starry(0), starry(35)].concat(parts.slice(1)) : parts
  }

  // The lamps, off or on.
  function lit(song, isBright) {
    var look = LOOKS[song]
    return kit.drawn(960, 540, function (c) {
      c.drawImage(pictures.base, 0, 0)
      bulbs().forEach(function (at, n) {
        if (isBright) {
          c.globalAlpha = 0.28
          art.dot(c, at[0], at[1], 32, look.tiles[n % 4])
          c.globalAlpha = 1
        }
        art.dot(c, at[0], at[1], 12, art.INK)
        art.dot(c, at[0], at[1], 8.5, isBright ? '#fffbe0' : look.tiles[n % 4])
      })
      if (!isBright) {
        c.fillStyle = 'rgba(16,18,58,' + (song === 1 ? 0.3 : 0.38) + ')'
        c.fillRect(0, 0, 960, 540)
      }
    })
  }

  // Tiles that glow in slow waves, the more the better it goes.
  function drawFloor(g, song, beat, heat) {
    var look = LOOKS[song]
    for (var row = 0; row < 3; row++) {
      var top = 354 + row * row * 6 + row * 24
      var low = 354 + (row + 1) * (row + 1) * 6 + (row + 1) * 24
      for (var n = 0; n < 8; n++) {
        var wave = 0.5 + 0.5 * Math.sin(beat * Math.PI / 4 + n * 0.8 + row * 1.7)
        g.globalAlpha = 0.1 + heat * (0.25 + 0.4 * wave)
        art.shape(g, [edge(top, n) + 3, top, edge(top, n + 1) - 3, top, edge(low, n + 1) - 3, low - 4, edge(low, n) + 3, low - 4])
        g.fillStyle = look.tiles[(n + row * 3) % 4]
        g.fill()
      }
    }
    g.globalAlpha = 1
  }
  function edge(y, n) {
    var t = (y - 350) / 106
    return 74 - 66 * t + n / 8 * (812 + 132 * t)
  }

  // The coconut with its mirrors, and the spots it sends over the beach.
  function drawBall(g, beat, heat) {
    var turn = beat * 0.16
    var tiles = LOOKS[1].tiles
    for (var i = 0; i < 16; i++) {
      var x = 480 + Math.sin(turn + i * 0.94) * (190 + (i * 97) % 330)
      var y = 110 + (i * 61) % 300
      g.globalAlpha = heat * 0.34 * Math.max(0, Math.cos(turn + i * 0.94) * 0.5 + 0.5)
      art.oval(g, x, y, 24, 15)
      g.fillStyle = tiles[i % 4]
      g.fill()
    }
    g.globalAlpha = 1
    g.strokeStyle = art.INK
    g.lineWidth = 5
    g.beginPath()
    g.moveTo(480, 62)
    g.lineTo(480, 82)
    g.stroke()
    g.drawImage(pictures.ball, 444, 78, 72, 72)
  }

  function paintBall() {
    return kit.drawn(144, 144, function (c) {
      c.scale(2, 2)
      art.dot(c, 36, 36, 34, art.INK)
      art.dot(c, 36, 36, 29, '#8d74d8')
      c.save()
      c.beginPath()
      c.arc(36, 36, 29, 0, Math.PI * 2)
      c.clip()
      for (var row = 0; row < 6; row++) {
        for (var n = 0; n < 6; n++) {
          c.fillStyle = ['#e6dcff', '#b9a5f5', '#fff3b8', '#a6e8ff'][(row * 5 + n * 3) % 4]
          c.fillRect(8 + n * 10, 8 + row * 10, 8, 8)
        }
      }
      c.restore()
      for (n = -1; n < 2; n++) art.dot(c, 36 + n * 9, n ? 24 : 34, 4, '#4b3320')
    })
  }

  // --- Whoever watches: they sleep until it's worth waking up ---

  // [who, x, y, size, from how much warmth on they're awake]
  var CROWD = [
    ['crab', 118, 352, 0.72, 10], ['gecko', 206, 346, 0.66, 34], ['bird', 292, 348, 0.6, 58], ['crab', 420, 345, 0.56, 74], ['gecko', 548, 345, 0.56, 42],
    ['bird', 668, 348, 0.6, 20], ['crab', 764, 346, 0.66, 50], ['gecko', 852, 352, 0.72, 28],
    ['bird', 40, 440, 0.95, 16], ['crab', 922, 440, 0.95, 38]
  ]

  // how: 0 asleep, 1 awake, 2 cheering.
  function paintFan(who, how) {
    return kit.drawn(220, 220, function (c) {
      c.scale(2, 2)
      c.translate(55, 100)
      var side
      var colour = who === 'crab' ? '#ff6f61' : who === 'gecko' ? '#74cf8c' : '#4fb8f0'
      var light = who === 'crab' ? '#ffb3a3' : who === 'gecko' ? '#d5f7c9' : '#fff3dd'
      for (side = -1; side <= 1; side += 2) {
        // Arms, claws or wings.
        var hand = how === 2 ? [side * 40, -74] : how === 1 ? [side * 42, -40] : [side * 36, -8]
        art.limb(c, side * 22, -30, side * 38, -28, hand[0], hand[1], who === 'bird' ? 13 : 8, colour)
        if (who === 'crab') {
          c.beginPath()
          c.arc(hand[0], hand[1], 12, -Math.PI * 0.2, Math.PI * 1.5)
          c.lineTo(hand[0], hand[1])
          c.closePath()
          art.inked(c, colour, 5)
        }
      }
      art.oval(c, 0, who === 'crab' ? -24 : -32, who === 'crab' ? 34 : 27, who === 'crab' ? 24 : 32)
      art.inked(c, colour, 6)
      art.oval(c, 0, who === 'crab' ? -14 : -20, 18, who === 'crab' ? 10 : 17)
      c.fillStyle = light
      c.fill()
      if (who === 'bird') {
        c.beginPath()
        c.moveTo(-4, -62)
        c.quadraticCurveTo(-10, -80, 4, -78)
        c.quadraticCurveTo(14, -84, 10, -62)
        c.closePath()
        art.inked(c, '#ffd13b', 4)
      }
      for (side = -1; side <= 1; side += 2) {
        var x = side * (who === 'bird' ? 10 : 13)
        var y = who === 'crab' ? -46 : -48
        art.dot(c, x, y, 11, art.INK)
        art.dot(c, x, y, 8, how ? '#ffffff' : colour)
        if (how) art.dot(c, x, y + 1, 4, art.INK)
        else {
          c.lineWidth = 3
          c.strokeStyle = art.INK
          c.beginPath()
          c.arc(x, y - 2, 6, 0.2, Math.PI - 0.2)
          c.stroke()
        }
      }
      if (who === 'bird') {
        art.shape(c, [-8, -38, 8, -38, 0, how === 2 ? -22 : -27])
        art.inked(c, '#ff9d2e', 4)
      } else {
        c.lineWidth = 4
        c.strokeStyle = art.INK
        c.beginPath()
        if (how) c.arc(0, who === 'crab' ? -30 : -33, 8, 0.1, Math.PI - 0.1)
        else {
          c.moveTo(-4, -28)
          c.lineTo(4, -28)
        }
        c.stroke()
      }
    })
  }

  function drawCrowd(g, beat, heat, isStill) {
    CROWD.forEach(function (one, i) {
      if (pictures.fans[one[0]].length < 3) return
      var isAwake = heat * 100 >= one[4]
      var warm = Math.min(1, Math.max(0, heat * 100 - one[4]) / 40)
      var t = isStill || kit.still ? 0 : beat + (i % 2) * 0.5
      var hop = isAwake ? Math.abs(Math.sin(t * Math.PI)) * (5 + 15 * warm) : 0
      var how = !isAwake ? 0 : warm > 0.5 && Math.floor(t / 2) % 2 === i % 2 ? 2 : 1
      g.save()
      g.translate(one[1], one[2] - hop * one[3])
      if (isAwake) g.rotate(Math.sin(t * Math.PI / 2) * 0.1)
      g.scale(one[3], isAwake ? one[3] : one[3] * (0.96 + 0.03 * Math.sin(beat * 0.8 + i)))
      g.drawImage(pictures.fans[one[0]][how], -55, -100, 110, 110)
      g.restore()
    })
  }

  // Simple shapes, until the beach is painted.
  function drawSimply(g, look) {
    [[look.sky[1], 0, 262], [look.sea, 262, 70], [look.sand, 332, 20], [look.floor, 352, 100], [look.edge, 452, 88]].forEach(function (one) {
      g.fillStyle = one[0]
      g.fillRect(0, one[1], 960, one[2])
    })
  }

  function drawPlace(g, song, beat, heat, isStill) {
    if (pictures.dim[song]) g.drawImage(pictures.dim[song], 0, 0)
    else drawSimply(g, LOOKS[song])
    if (pictures.bright[song]) {
      g.globalAlpha = Math.min(1, 0.15 + heat)
      g.drawImage(pictures.bright[song], 0, 0)
      g.globalAlpha = 1
    }
    if (song === 1 && pictures.ball) drawBall(g, kit.still ? 0 : beat, 0.25 + heat * 0.75)
    drawFloor(g, song, kit.still ? 0 : beat, heat)
    drawCrowd(g, beat, heat, isStill)
  }

  // --- The row at the bottom: what's danced now, and what comes ---

  var NOW = 290 // Where a move begins, and how wide a beat is.
  var WIDE = 36

  function drawFigure(g, x, y, pose) {
    var points = jointsOf(pose, 0, null, false)
    function line(list) {
      g.beginPath()
      g.moveTo(points[list[0]][0], points[list[0]][1])
      for (var i = 1; i < list.length; i++) g.lineTo(points[list[i]][0], points[list[i]][1])
      g.stroke()
    }
    g.save()
    g.translate(x, y)
    g.scale(0.152, 0.152)
    g.translate(0, -300)
    g.lineCap = g.lineJoin = 'round'
    g.strokeStyle = g.fillStyle = '#ffffff'
    g.lineWidth = 44
    line([9 + 2, 9, 7, 8, 10, 12])
    g.lineWidth = 70
    g.beginPath()
    g.moveTo((points[1][0] + points[2][0]) / 2, points[1][1] + 24)
    g.lineTo((points[7][0] + points[8][0]) / 2, points[7][1])
    g.stroke()
    g.lineWidth = 34
    line([1, 3, 5])
    line([2, 4, 6])
    art.dot(g, points[0][0], points[0][1] - 14, 46, '#ffffff')
    art.dot(g, points[5][0], points[5][1], 34, GLOVES[0])
    art.dot(g, points[6][0], points[6][1], 34, GLOVES[1])
    g.restore()
  }

  function card(wide, tone) {
    var key = wide + tone
    if (!pictures.cards[key]) {
      pictures.cards[key] = kit.drawn(wide, 78, function (c) {
        var r = 16
        c.beginPath()
        c.moveTo(r, 0)
        c.arc(wide - r, r, r, -Math.PI / 2, 0)
        c.arc(wide - r, 78 - r, r, 0, Math.PI / 2)
        c.arc(r, 78 - r, r, Math.PI / 2, Math.PI)
        c.arc(r, r, r, Math.PI, Math.PI * 1.5)
        c.closePath()
        c.fillStyle = tone
        c.fill()
      })
    }
    return pictures.cards[key]
  }

  function drawRow(g, song, beat, people) {
    g.fillStyle = 'rgba(10,14,36,0.78)'
    g.fillRect(0, 454, 960, 86)
    // While they count in, the first two wait side by side, and then the row begins to move.
    var along = Math.max(beat, INTRO - 2)
    slotsOf(song).forEach(function (slot) {
      var left = NOW + (slot.from - along) * WIDE
      var wide = (slot.to - slot.from) * WIDE - 10
      if (left > 960 || left + wide < 0) return
      var isNow = beat >= slot.from && beat < slot.to
      g.drawImage(card(wide, isNow ? '#0f8f83' : '#33406b'), left, 458)
      // The picture dances too, so one can see how it goes before it's there.
      var flip = slot.flip
      drawFigure(g, left + (wide > 200 ? 54 : wide / 2), 497, poseAt(slot.id, isNow ? beat - slot.from : kit.still ? 0 : beat, flip, people === 2))
      if (wide > 200) kit.fit(MOVES[slot.id][0], left + 104, 498, 32, wide - 112, '#ffffff', 'left')
    })
    // Here it is now.
    g.fillStyle = '#ffd13b'
    art.shape(g, [NOW - 16, 448, NOW + 6, 448, NOW - 5, 466])
    art.inked(g, '#ffd13b', 4)
  }

  // --- Stars, words and paper ---

  function starPath(c, x, y, r) {
    var points = []
    for (var i = 0; i < 10; i++) points.push(x + Math.sin(i * Math.PI / 5) * r * (i % 2 ? 0.52 : 1), y - Math.cos(i * Math.PI / 5) * r * (i % 2 ? 0.52 : 1))
    art.shape(c, points)
  }

  function paintStar(fill) {
    return kit.drawn(104, 104, function (c) {
      starPath(c, 52, 55, 42)
      art.inked(c, fill, 8)
    })
  }

  function drawMeter(g, fill) {
    if (!pictures.empty) return
    for (var i = 0; i < 5; i++) {
      var part = Math.max(0, Math.min(1, fill / 20 - i))
      var x = 16 + i * 55
      g.drawImage(pictures.empty, x, 8, 56, 56)
      if (part > 0) g.drawImage(pictures.star, 0, 0, 104 * (0.08 + 0.84 * part), 104, x, 8, 56 * (0.08 + 0.84 * part), 56)
    }
  }

  var WORDS = [null, ['Good!', '#8ff0dc'], ['Super!', '#ffd13b'], ['Wow!', '#ff9ccb'], ['Your own dance!', '#8ff0dc'], ['Nice moves!', '#8ff0dc']]
  var FLIGHT = 750
  var WORD_MS = 1300

  function throwPaper(x, y, n, up) {
    if (kit.still) return
    for (var i = 0; i < n && state.paper.length < 70; i++) {
      state.paper.push({ x: x + (Math.random() - 0.5) * 60, y: y - Math.random() * 60, vx: (Math.random() - 0.5) * 340, vy: up * (0.6 + Math.random() * 0.7), fill: LOOKS[state.song].tiles[i % 4], r: 5 + Math.random() * 5 })
    }
  }

  function drawPaper(g, passed) {
    var t = Math.min(0.05, passed / 1000)
    state.paper = state.paper.filter(function (one) {
      one.vy += 420 * t
      one.vx *= 1 - t
      if (one.vy > 130) one.vy = 130
      one.x += one.vx * t
      one.y += one.vy * t
      g.fillStyle = one.fill
      g.fillRect(one.x, one.y, one.r, one.r * 1.4)
      return one.y < 452
    })
  }

  // Where everybody stands: [x, y of the feet, size].
  function spots(people) {
    return people === 2
      ? { dancer: [480, 418, 0.74], pair: [[380, 416, 0.6], [580, 416, 0.6]], them: [[196, 440, 0.58], [758, 440, 0.58]] }
      : { dancer: [318, 424, 0.79], pair: null, them: [[652, 430, 0.74]] }
  }
  var CENTRES = { 1: [480], 2: [270, 690] }

  function drawThem(g, one, i, people, live, at, passed) {
    var spot = spots(people).them[i]
    var from = CENTRES[people][i]
    // The light around them says how it goes, all the time.
    var glow = state.glow[i] += (live / 100 - state.glow[i]) * Math.min(1, passed / 250)
    g.globalAlpha = 0.15 + glow * 0.85
    if (pictures.glow) g.drawImage(pictures.glow, spot[0] - 150 * spot[2], spot[1] - 40 * spot[2], 300 * spot[2], 80 * spot[2])
    g.globalAlpha = 1
    if (!one.points) return
    on(g, spot[0], spot[1], spot[2], from, function () {
      var word = state.words[i]
      var isWow = word && word.kind === 3 && at - word.at < 1500
      if (!one.points[9] && !one.points[10] && pictures.stool) {
        // On a stool, for whoever has no legs in the picture.
        g.drawImage(pictures.stool, (one.points[1] && one.points[2] ? (one.points[1][0] + one.points[2][0]) / 2 : from) - 80, 318, 160, 200)
      }
      art.drawPuppet(g, one.slot, one.points, { face: isWow ? 'wow' : 'happy', hands: GLOVES })
    })
    // Sparks at the hands of whoever is right in it.
    if (glow > 0.6 && !kit.still) {
      for (var hand = 5; hand < 7; hand++) {
        if (!one.points[hand]) continue
        var x = spot[0] + (one.points[hand][0] - from) * spot[2]
        var y = spot[1] + (one.points[hand][1] - 515) * spot[2]
        for (var k = 0; k < 3; k++) {
          var turn = at / 300 + k * 2.1 + hand
          art.dot(g, x + Math.cos(turn) * 30, y + Math.sin(turn) * 30, 4.5 * (glow - 0.5) * 2, GLOVES[hand - 5])
        }
      }
    }
  }

  function drawWords(g, people, at) {
    state.words.forEach(function (word, i) {
      if (!word || at - word.at > WORD_MS) return
      var spot = spots(people).them[i]
      var t = (at - word.at) / WORD_MS
      var grow = kit.still ? 1 : t < 0.12 ? 0.5 + t / 0.12 * 0.65 : t < 0.2 ? 1.15 - (t - 0.12) / 0.08 * 0.15 : 1
      // At their feet: above them are the faces, and the camera's picture is up there too.
      kit.write(WORDS[word.kind][0], spot[0], 402 - 14 * t, word.kind > 3 ? 40 : word.kind === 3 ? 74 : 64, WORDS[word.kind][1], null, grow)
    })
    // Their stars fly to the meter, and it fills when they get there.
    state.flying = state.flying.filter(function (one) {
      var t = (at - one.at) / FLIGHT
      if (t < 0) return true
      if (t >= 1 || !pictures.star) return false
      var go = smooth(t)
      var x = one.x + (150 - one.x) * go
      var y = one.y + (36 - one.y) * go - Math.sin(go * Math.PI) * 60
      g.drawImage(pictures.star, x - 24, y - 24, 48, 48)
      return true
    })
  }

  // What the dancer says, in a bubble beside its head.
  function says(g, people, one, two) {
    // Between the two of it when there are two, and not while it's turning into them.
    if (state.apart > 0.03 && state.apart < 0.97) return
    var x = people === 1 ? 497 : state.apart > 0.5 ? 480 : 330
    var y = people === 1 ? 196 : state.apart > 0.5 ? 96 : 104
    var size = 0.82
    if (pictures.bubble) g.drawImage(pictures.bubble, x - 86 * size, y - 58 * size, 172 * size, 122 * size)
    kit.write(one, x, y - 24 * size, 34, '#ffffff')
    kit.write(two, x, y + 18 * size, 34, '#ffd13b')
  }

  function newState(song) {
    return { song: song, heat: 0, fill: 0, glow: [0, 0], words: [null, null], said: null, flying: [], paper: [], at: null, isOver: false }
  }

  // Everything that's painted once and then only shown. What matters most comes first.
  function makePictures(song) {
    if (pictures.song === song) return
    pictures.song = song
    var beach = pictures.bright[song] ? [] : paintBeach(song)
    pictures.jobs = beach.concat(pictures.wows[song] ? [] : [
      function () { pictures.heads[song] = headOf(song, false) },
      function () { pictures.bodies[song] = bodyOf(song) },
      function () { pictures.wows[song] = headOf(song, true) }
    ], pictures.isReady ? [] : [
      function () { pictures.star = paintStar('#ffd13b') },
      function () { pictures.empty = paintStar('#8088ad') },
      function () {
        pictures.bubble = kit.drawn(344, 244, function (c) {
          c.scale(2, 2)
          c.beginPath()
          c.moveTo(34, 6)
          c.lineTo(138, 6)
          c.quadraticCurveTo(166, 6, 166, 34)
          c.lineTo(166, 78)
          c.quadraticCurveTo(166, 104, 138, 104)
          c.lineTo(64, 104)
          c.lineTo(20, 118)
          c.lineTo(34, 102)
          c.quadraticCurveTo(6, 100, 6, 76)
          c.lineTo(6, 34)
          c.quadraticCurveTo(6, 6, 34, 6)
          c.closePath()
          art.inked(c, '#0f8f83', 6)
        })
      },
      function () {
        pictures.stool = kit.drawn(320, 400, function (c) {
          c.scale(2, 2)
          for (var side = -1; side <= 1; side += 2) art.limb(c, 80 + side * 34, 60, 80 + side * 40, 120, 80 + side * 48, 188, 13, '#b56a34')
          art.oval(c, 80, 44, 66, 22)
          art.inked(c, '#e2b372', 7)
        })
      },
      function () {
        pictures.glow = kit.drawn(300, 80, function (c) {
          for (var i = 9; i > 0; i--) {
            c.globalAlpha = 0.16
            art.oval(c, 150, 40, 15 * i, 4 * i)
            c.fillStyle = '#fff6b0'
            c.fill()
          }
        })
      },
      function () { pictures.ball = paintBall() }
    ], pictures.isReady ? [] : ['crab', 'gecko', 'bird'].reduce(function (all, who) {
      return all.concat([0, 1, 2].map(function (how) { return function () { pictures.fans[who][how] = paintFan(who, how) } }))
    }, []), [function () { pictures.isReady = true }])
  }

  // One of them for each picture of the TV, so that none takes long.
  function paintNext() {
    var job = pictures.jobs.shift()
    if (job) job()
  }

  function mount(tools) {
    kit = tools
    art = kit.art
    pictures = { song: null, jobs: [], isReady: false, base: null, dim: [], bright: [], heads: [], wows: [], bodies: [], cards: {}, fans: { crab: [], gecko: [], bird: [] } }
    state = newState(0)
    player = createPlayer(root.AudioContext || root.webkitAudioContext, function () { return Boolean(root.HafaSound && root.HafaSound.state() === 'off') })
  }

  var api = {
    title: 'Dance along',
    names: { 1: [[652, 436]], 2: [[196, 440], [758, 440]] }, // At their feet: the moves that come stand under them.
    music: { songs: SONGS, notesOf: notesOf, createBand: createBand, createPlayer: createPlayer, hertz: hertz },
    moves: { MOVES: MOVES, PLANS: PLANS, poseAt: poseAt, danceAt: danceAt, jointsOf: jointsOf },
    mount: mount,
    unmount: function () {
      player.close()
      kit = art = pictures = player = state = screen = null
    },
    // A rest begins with it too, and the crowd is still awake then.
    begin: function () {
      var warm = Math.max(state.heat, state.before || 0)
      state = newState(state.song)
      state.before = warm
    },
    // Behind the rest, and on the TV in the set-up picture. There's no dance then, so there's no music either.
    back: function (g, at) {
      player.stop()
      if (!screen) screen = g // The first thing after mount, before anybody knows which song it is.
      else {
        makePictures(state.song)
        // The picture on a card is drawn only once, so it has all of the beach.
        if (g !== screen) while (!pictures.bright[state.song]) paintNext()
        paintNext()
      }
      drawPlace(g, state.song, at / 700, Math.max(0.3, state.before || 0), false)
    },
    demo: function (g, ms, view) {
      var song = view.song || 0
      state.song = song
      makePictures(song)
      paintNext()
      player.tune(song, performance.now()) // So that the band is ready when they are.
      var beat = ms / 620
      var show = [0, 10, 4, 1]
      var n = Math.floor(beat / 4) % show.length
      function pose(late) {
        var then = Math.max(0, beat - late)
        return poseAt(show[Math.floor(then / 4) % show.length], then, 0, false)
      }
      drawPlace(g, song, beat, 0.55, false)
      shadow(g, 300, 432, 0.8)
      on(g, 300, 432, 0.8, 0, function () { drawDancer(g, jointsOf(pose(0), 0, beat, false), song, beat, false) })
      var two = view.people === 2
      for (var i = 0; i < (two ? 2 : 1); i++) {
        var x = two ? 600 + 210 * i : 660
        shadow(g, x, 436, two ? 0.6 : 0.74)
        on(g, x, 436, two ? 0.6 : 0.74, 0, function () {
          art.drawPuppet(g, view.slots[i], jointsOf(pose(0.35), 0, null, false), { face: 'happy', hands: GLOVES })
        })
      }
      g.fillStyle = 'rgba(10,14,36,0.78)'
      g.fillRect(0, 454, 960, 86)
      kit.write(MOVES[show[n]][0] + '!', 480, 498, 50, '#ffffff')
    },
    // The newest numbers of `show` in rules.mjs: [song, warmth, how full the meter is, [stars, move, word, how it goes] for each].
    frame: function (show) {
      var said = show[3].map(function (one) { return one[1] })
      var before = state.said
      state.said = said
      if (!before) return
      var best = 0
      show[3].forEach(function (one, i) {
        if (one[1] === before[i] || one[2] === 0) return
        var at = performance.now()
        var spot = spots(show[3].length).them[i]
        state.words[i] = { kind: one[2], at: at }
        for (var n = 0; n < (one[2] > 3 ? 1 : one[2]); n++) state.flying.push({ x: spot[0] + (n - 1) * 34, y: 170, at: at + 260 + n * 130 })
        if (one[2] === 3) throwPaper(spot[0], 190, 14, -230)
        best = Math.max(best, one[2] > 3 ? 1 : one[2])
      })
      if (best) kit.sound(['', 'pop', 'good', 'gold'][best])
    },
    draw: function (g, now) {
      var show = now.newest
      var song = show[0]
      var people = show[3].length
      var passed = state.at === null ? 16 : Math.min(200, now.at - state.at)
      state.at = now.at
      state.song = song
      makePictures(song)
      paintNext()
      var ms = player.follow(song, now.ms, now.isStill, now.at)
      var beat = ms * SONGS[song].bpm / 60000
      var slots = slotsOf(song)
      var n = slotAt(song, beat)
      var slot = slots[n]
      var isPose = slot.id >= FIRST_POSE && beat >= slot.from
      state.heat += (show[1] / 100 - state.heat) * Math.min(1, passed / 900)
      state.fill += (show[2] - state.fill) * (state.flying.length > 0 ? 0 : Math.min(1, passed / 220))
      drawPlace(g, song, beat, state.heat, now.isStill)

      var places = spots(people)
      var shown = Math.max(0, beat)
      // Two of the dancer when two people do it turned towards each other.
      var goal = people === 2 && beat >= slot.from - 0.5 && slot.apart ? 1 : 0
      state.apart = state.apart === undefined ? goal : state.apart + (goal - state.apart) * Math.min(1, passed / 160)
      var isWow = isPose || (state.heat > 0.7 && beat % 16 > 14)
      var dancers = state.apart > 0.02 ? [0, 1] : [0]
      dancers.forEach(function (i) {
        var spot = places.dancer
        if (places.pair) spot = places.dancer.map(function (value, k) { return value + (places.pair[i][k] - value) * state.apart })
        var points = jointsOf(beat < 0 ? [-58, 98, 58, 98, 0, 0, 0, 0] : danceAt(song, shown, i, people), 0, beat, false)
        shadow(g, spot[0], spot[1], spot[2])
        on(g, spot[0], spot[1], spot[2], 0, function () { drawDancer(g, points, song, beat, isWow) })
      })
      now.people.forEach(function (one, i) { drawThem(g, one, i, people, now.isStill ? 0 : show[3][i][3], now.at, passed) })

      if (isPose && !state.isOver) {
        state.isOver = true
        throwPaper(300, 60, 30, 40)
        throwPaper(640, 60, 30, 40)
      }
      drawPaper(g, passed)
      drawRow(g, song, beat, people)
      drawMeter(g, state.fill)
      if (beat < 0) return
      if (beat < INTRO - 0.5) says(g, people, 'Copy', 'me!')
      else if (isPose && beat < slot.to) says(g, people, 'Hold', 'it!')
      drawWords(g, people, now.at)
    }
  }
  root.HafaBody.add('dance', api)
}(typeof window !== 'undefined' ? window : this))
