/* The music and sound of Lantern Run, from the files in sound/ (made by sound/make.mjs; the why is in sound/README.md).
 *
 *   HafaLanternAudio.load()          gets and decodes the files -> a promise. player() does it by itself.
 *   HafaLanternAudio.player()        what the scene plays its cues on: emit(name, level), and emit.close()
 *   HafaLanternAudio.pulse(emit)     follows the course's clock: tick(ms, stage, streak, breath, lanterns) and reset()
 *   HafaLanternAudio.synth(audio, out)  the sound itself: play(name, when, level), and play.close(). Live and offline alike.
 *                                       `state` in its options is how the run stands, for one that begins in the middle.
 *
 * The run is four recordings that go together: `core` always sounds, `lead` has the tune, `warm` goes with the lanterns
 * that are left and `glow` with the streak. They follow the clock of the course, so a place begins on its bar.
 * Cues that begin with @ come from here: @title, @reset, @run (seconds + 1), @lanterns and @streak (number + 1), @hold.
 * Without its files the game is silent and everything else goes on.
 */
(function (root) {
  'use strict'
  var HOME = '/games/lantern/sound/', FILES = ['effects', 'title', 'core', 'lead', 'warm', 'glow', 'home', 'lost']
  var LAYERS = ['core', 'lead', 'warm', 'glow'], MUSIC_RATE = 24000, EFFECT_RATE = 32000
  var LEAD_IN = 0.15, LOOP = [0.3, 32.3], RUN_LONG = 61.4 // Seconds: from the click to the first sound, the loop after that, and the run.
  var CLIPS = {"stepWood":[[0,0.265],[0.32,0.265],[0.64,0.265],[0.96,0.265],[1.28,0.265],[1.6,0.265]],"stepWet":[[1.92,0.305],[2.28,0.305],[2.64,0.305],[3,0.305],[3.36,0.305],[3.72,0.305]],"stepStone":[[4.08,0.245],[4.38,0.245],[4.68,0.245],[4.98,0.245],[5.28,0.245],[5.58,0.245]],"swish":[[5.88,0.345],[6.28,0.345],[6.68,0.345]],"jump":[[7.08,0.505],[7.64,0.505],[8.2,0.505]],"landWood":[[8.76,0.455],[9.27,0.455],[9.78,0.455]],"landStone":[[10.29,0.455],[10.8,0.455],[11.31,0.455]],"duck":[[11.82,0.555],[12.43,0.555],[13.04,0.555]],"near":[[13.65,0.505],[14.21,0.505],[14.77,0.505]],"crate":[[15.33,1.005],[16.39,1.005],[17.45,1.005]],"rail":[[18.51,0.605],[19.17,0.605],[19.83,0.605]],"beam":[[20.49,0.805],[21.35,0.805],[22.21,0.805]],"scrape":[[23.07,0.455],[23.58,0.455],[24.09,0.455]],"groan":[[24.6,0.505],[25.16,0.505]],"knock":[[25.72,0.355],[26.13,0.355]],"barrel":[[26.54,2.805]],"wave":[[29.4,3.805],[33.26,3.805]],"wash":[[37.12,1.205],[38.38,1.205]],"thunder":[[39.64,3.405],[43.1,3.405],[46.56,3.405]],"flare":[[50.02,1.105],[51.18,1.105]],"gone":[[52.34,0.805]],"tower":[[53.2,2.205]],"rise":[[55.46,1.005],[56.52,1.005]],"burst":[[57.58,2.005],[59.64,2.005],[61.7,2.005],[63.76,2.005]],"crackle":[[65.82,1.505],[67.38,1.505]],"wood":[[68.94,1.005]],"wood2":[[70,0.905]],"string":[[70.96,1.405]],"bell":[[72.42,1.605]],"tick":[[74.08,0.225]],"count":[[74.36,0.705]],"strum":[[75.12,1.505]]}; // Made by sound/make.mjs: [from, seconds] in effects.m4a.
  // Notes the game plays itself: what they're in the file, and the five notes that fit every chord of their place.
  var PITCH = { wood: 72, wood2: 79, string: 74, bell: 84, tick: 84, count: 67, strum: 60 }
  var FIVES = [[67, 69, 72, 74, 76, 79, 81, 84], [69, 71, 74, 76, 78, 81, 83, 86]], RAISED = 48 // From here on it's in D.
  var WARM = [0, 0, 0.7, 1.3], GLOW = [0, 0.95, 1.5]
  // What only the clock knows: [seconds, clip, take, level]. Thunder comes half a second after the lightning of look/weather.js,
  // and a little later each time as the storm goes away. The barrel is heard in place of the third one.
  var CLOCK = [[35, 'thunder', 0, 0.9], [38.9, 'wave', 0, 0.75], [39.1, 'thunder', 1, 1], [40.2, 'barrel', 0, 1], [43.8, 'thunder', 2, 0.9], [46.5, 'thunder', 0, 0.7], [49.4, 'thunder', 2, 0.6]]
  var MOST = 11 // Effects at once, beside four recordings of music.
  var bank = {}, loading = null, holders = 0

  function bytes(address) {
    return new Promise(function (done, failed) {
      var ask = new XMLHttpRequest()
      ask.open('GET', address)
      ask.responseType = 'arraybuffer'
      ask.onload = function () { if (ask.status === 200 && ask.response) done(ask.response); else failed(new Error(address)) }
      ask.onerror = failed
      ask.send()
    })
  }
  // A codec puts some silence in front, and not every browser takes it off. The click in each file tells where it begins.
  function beginning(buffer) {
    var data = buffer.getChannelData(0), most = 0
    for (var i = 1; i < buffer.sampleRate * 0.19; i++) if (Math.abs(data[i]) > Math.abs(data[most])) most = i
    return most / buffer.sampleRate + LEAD_IN
  }
  // One after the other, so that a slow TV has the picture's work in between.
  function load(from) {
    if (loading) return loading
    var mine = bank = {}
    loading = FILES.reduce(function (before, name) {
      return before.then(function () {
        if (mine !== bank) return null
        return bytes((from || HOME) + name + '.m4a').then(function (data) {
          var audio = new (root.OfflineAudioContext || root.webkitOfflineAudioContext)(1, 1, name === 'effects' ? EFFECT_RATE : MUSIC_RATE)
          return new Promise(function (done, failed) { audio.decodeAudioData(data, done, failed) })
        }).then(function (buffer) { mine[name] = { buffer: buffer, zero: beginning(buffer) } })
      }).catch(function () { /* This one stays silent. */ })
    }, Promise.resolve()).then(function () { return mine })
    return loading
  }
  function forget() { bank = {}; loading = null }

  // How a run stands as far as the sound cares. It is kept up to date while the sound is off, too.
  // `title`: how loud the title plays when nobody runs, and 0 during a run.
  function standing() { return { lanterns: 3, streak: 0, medals: -1, title: 1 } }
  function remember(state, name, level) {
    if (name === '@reset') { state.lanterns = 3; state.streak = 0; state.medals = -1; state.title = 0.55 } // Softly, under the counting.
    else if (name === '@run') state.title = 0
    else if (name === '@title') state.title = level
    else if (name === 'finish' || name === 'out') state.title = 1
    else if (name === '@lanterns') state.lanterns = Math.max(0, Math.min(3, level - 1))
    else if (name === '@streak') state.streak = level - 1
    else if (name === '@medals') state.medals = level - 1
    else if (name === 'hit') { state.lanterns = Math.max(1, state.lanterns - 1); state.streak = 0 }
  }

  function synth(audio, out, options) {
    var steady = options && options.steady, state = options && options.state || standing()
    var bed, under = audio.createGain(), effects = audio.createGain(), master = audio.createGain(), limiter = audio.createDynamicsCompressor(), last = audio.createGain()
    limiter.threshold.value = -5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12
    last.gain.value = 0.88 // The limiter turns up what it turned down, and some more.
    under.connect(master); effects.connect(master); master.connect(limiter); limiter.connect(last); last.connect(out)
    var voices = [], before = {}, seed = 30517
    var song = null, title = null, ending = null, layer = {}, place = null // place: { pos, at, rate } of the run that plays.
    var jobs = [] // What the ending still has to get ready. Live, a little at a time: a slow TV has pictures to draw.
    var warned = 'rail', stepAt = -1, usual = 0.17, foot = 0, heardTo = 0, outAt = -1 // outAt: somebody's last lantern went out, and nobody has run since.

    function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    // A loudness that moves in straight lines and knows where it is at any time, so that it can turn off on the way.
    function fader(to, level) {
      var gain = audio.createGain(), points = [[0, level]]
      gain.gain.setValueAtTime(level, 0)
      gain.connect(to)
      function at(when) {
        for (var i = points.length - 1; i > 0; i--) {
          var a = points[i - 1], b = points[i]
          if (when >= b[0]) return b[1]
          if (when > a[0]) return a[1] + (b[1] - a[1]) * (when - a[0]) / (b[0] - a[0])
        }
        return points[0][1]
      }
      return {
        node: gain,
        // From `when` on through these points: [seconds later, loudness].
        go: function (when, next) {
          var all = [[when, at(when)]].concat(next.map(function (one) { return [when + one[0], one[1]] }))
          points = points.filter(function (one) { return one[0] < when }).slice(-2).concat(all)
          if (points[0][0] >= when) points.unshift([0, all[0][1]])
          gain.gain.cancelScheduledValues(when)
          all.forEach(function (one) { gain.gain.linearRampToValueAtTime(one[1], one[0]) })
        }
      }
    }
    bed = fader(under, 1)
    under.gain.value = 0.7; effects.gain.value = 0.72
    if (options && options.music === false) under.disconnect() // Each alone, only to measure it.
    if (options && options.effects === false) effects.disconnect()

    // Sounds that come and go together. Once it's stopped and the last one is over, nothing of it stays.
    function group(at, level, into, to) {
      var gain = fader(to, 0), stopped = false
      var all = { gain: gain, sources: [],
        over: function (source) {
          all.sources = all.sources.filter(function (one) { return one !== source })
          if (stopped && !all.sources.length) gain.node.disconnect()
        },
        stop: function (when, long) {
          stopped = true
          gain.go(when, [[long, 0]])
          all.sources.forEach(function (one) { try { one.stop(when + long + 0.01) } catch (_) {} })
          all.over()
        }
      }
      gain.go(at, [[into, level]])
      return all
    }
    function record(name, at, from, all, loop, to) {
      var one = bank[name]
      if (!one) return
      var source = audio.createBufferSource()
      source.buffer = one.buffer
      if (loop) { source.loop = true; source.loopStart = one.zero + LOOP[0]; source.loopEnd = one.zero + LOOP[1] }
      source.connect((to || all.gain).node)
      source.onended = function () { all.over(source) }
      source.start(at, one.zero + from)
      all.sources.push(source)
      return source
    }
    // The music makes room for a moment.
    function dip(at, db, hold, back) {
      var low = Math.pow(10, db / 20)
      bed.go(at, [[0.03, low], [0.03 + hold, low], [0.03 + hold + back, 1]])
    }

    // One effect. `rank` 0 is the first to go when there are too many.
    function clip(name, at, level, more) {
      var takes = CLIPS[name], file = bank.effects
      if (!takes || !file) return
      more = more || {}
      var take = more.take === undefined ? Math.floor(random() * takes.length) : more.take
      if (more.take === undefined && takes.length > 1 && take === before[name]) take = (take + 1) % takes.length
      before[name] = take
      var rate = more.rate || 1, rank = more.rank === undefined ? 1 : more.rank, long = takes[take][1] / rate
      voices = voices.filter(function (one) { return one.end > audio.currentTime })
      var now = voices.filter(function (one) { return one.at < at + 0.5 && one.end > at }) // With what's about to begin.
      now.sort(function (a, b) { return a.rank - b.rank || a.end - b.end })
      while (now.length >= MOST) {
        if (!rank || now[0].rank > rank) return
        var gone = now.shift()
        gone.gain.gain.setTargetAtTime(0, at, 0.004); gone.end = at
        try { gone.source.stop(at + 0.03) } catch (_) {}
      }
      var source = audio.createBufferSource(), gain = audio.createGain(), side = more.side && audio.createStereoPanner ? audio.createStereoPanner() : null
      source.buffer = file.buffer
      source.playbackRate.value = rate
      gain.gain.setValueAtTime(level === undefined ? 1 : level, at)
      source.connect(gain)
      var to = more.all ? more.all.gain.node : effects
      if (side) { side.pan.value = more.side; gain.connect(side); side.connect(to) } else gain.connect(to)
      source.onended = function () { gain.disconnect(); if (side) side.disconnect(); if (more.all) more.all.over(source) }
      source.start(at, file.zero + takes[take][0], takes[take][1])
      if (more.all) more.all.sources.push(source)
      voices.push({ source: source, gain: gain, at: at, end: at + long, rank: rank })
    }
    function varied(name, at, level, more) { // Never twice the same.
      more = more || {}
      more.rate = (more.rate || 1) * (0.95 + random() * 0.1)
      clip(name, at, level * (0.88 + random() * 0.24), more)
    }
    function here(at) { return place ? place.pos + (at - place.at) * place.rate : 0 }
    function fives(at, n) { return FIVES[here(at) >= RAISED ? 1 : 0][Math.max(0, Math.min(7, n))] }
    function note(name, pitch, at, level, more) {
      more = more || {}
      more.rate = Math.pow(2, (pitch - PITCH[name]) / 12)
      clip(name, at, level, more)
    }

    // --- The music ---
    function wanted() { return { core: 1, lead: 1, warm: WARM[state.lanterns], glow: GLOW[state.streak >= 6 ? 2 : state.streak >= 3 ? 1 : 0] } }
    function layers(at, long) {
      var want = wanted()
      LAYERS.forEach(function (name) { if (layer[name]) layer[name].go(at, [[long, want[name]]]) })
    }
    function stopRun(at, long) { if (song) song.stop(at, long); song = place = null; layer = {} }
    function stopTitle(at, long) { if (title) title.stop(at, long); title = null }
    function stopEnding(at, long) { jobs = []; if (ending) { ending.stop(at, long); ending.party.stop(at, long) } ending = null }
    function startTitle(at, level, into) {
      if (title || !bank.title) return
      title = group(at, level, into, bed.node)
      record('title', at, LOOP[0], title, true)
    }
    function startRun(at, pos) {
      song = group(at, 1, pos < 0.3 ? 0.01 : 0.04, bed.node)
      place = { pos: pos, at: at, rate: 1 }
      addLayers(at)
    }
    // All there are. One whose file comes late joins in where the others are.
    function addLayers(at) {
      var want = wanted(), late = song.sources.length > 0, pos = here(at)
      LAYERS.forEach(function (name) {
        if (layer[name] || !bank[name] || pos >= RUN_LONG) return
        layer[name] = fader(song.gain.node, late ? 0 : want[name])
        if (late) layer[name].go(at, [[0.5, want[name]]])
        record(name, at, pos, song, false, layer[name])
      })
    }
    // The clock of the course says where it is, a few times a second.
    function follow(at, pos) {
      if (outAt >= 0) { outAt = -1; if (song) song.gain.go(at, [[0.25, 0.4], [0.7, 1]]) } // Somebody else still runs, so it isn't over.
      stopEnding(at, 0.2)
      stopTitle(at, 0.12)
      if (!song || !song.sources.length) { if (song) stopRun(at, 0.01); if (pos < RUN_LONG) startRun(at, pos) } else {
        var off = pos - here(at)
        if (Math.abs(off) > 0.09) { stopRun(at, 0.04); startRun(at, pos) } else {
          place = { pos: here(at), at: at, rate: Math.abs(off) > 0.015 ? 1 + (off > 0 ? 0.005 : -0.005) : 1 }
          addLayers(at)
          song.sources.forEach(function (one) { one.playbackRate.setValueAtTime(place.rate, at) })
        }
      }
      if (Math.abs(pos - heardTo) > 1) heardTo = pos - 0.01
      CLOCK.forEach(function (one) {
        if (one[0] <= heardTo || one[0] > pos + 0.3) return
        clip(one[1], at + Math.max(0, one[0] - pos), one[3], { take: one[2] % (CLIPS[one[1]] || [0]).length, rank: 2 })
      })
      heardTo = pos + 0.3
    }

    // --- The endings ---
    function later(run) { if (options && options.live) jobs.push(run); else run() }
    // The times are those of the picture: look/finish.js and look/signs.js.
    function closing(at) {
      stopEnding(at, 0.05)
      ending = group(at, 1, 0.01, bed.node)
      ending.party = group(at, 1, 0.01, effects)
      return { all: ending.party, rank: 2 }
    }
    function plus(all, more) { for (var key in more) all[key] = more[key]; return all }
    function delivered(at) {
      var party = closing(at), many = state.medals >= 0 ? state.medals : state.lanterns === 3 ? 3 : 2
      function also(more) { return plus(plus({}, party), more) }
      outAt = -1
      stopRun(at, 0.5)
      record('home', at, 0, ending)
      clip('tower', at + 0.78, 1, also({}))
      ;(steady ? [] : [0, 1, 2, 3, 4, 5]).forEach(function (k) { later(function () {
        var shot = at + 1.9 + k * 0.95 + 0.25 * Math.sin(k * 5), side = k % 2 ? 0.35 : -0.35
        clip('rise', shot - 0.75, 0.9, also({ side: side, rate: 1 + (k % 3) * 0.06, rank: 1 }))
        clip('burst', shot, [0.9, 0.7, 0.8, 0.65, 0.85, 1][k], also({ side: side, take: k % 4, rate: [1, 1.08, 0.94, 1.1, 1, 0.9][k] }))
        if (k % 2) clip('crackle', shot + 0.35, 0.9, also({ side: -side, rank: 1 }))
      }) })
      ;[0, 4, 8].forEach(function (first) { later(function () {
        for (var i = first; i < Math.min(11, first + 4); i++) note('tick', FIVES[1][Math.min(7, Math.floor(i * 0.75))], at + 2.45 + i * 0.11, 0.55 + i * 0.03, also({ rank: 1 }))
      }) })
      ;[81, 83, 86].slice(0, many).forEach(function (pitch, i) { later(function () { // The theme's first three notes, a medal each.
        note('bell', pitch, at + 2.75 + i * 0.32, 1.25, also({}))
        note('string', pitch - 12, at + 2.75 + i * 0.32, 0.9, also({}))
      }) })
      startTitle(at + 8.2, 1.45, 1.4)
    }
    function nearly(at, reached) {
      var party = closing(at)
      ending.gain.go(at, [[0.01, 1.2]])
      record('lost', at, 0, ending)
      clip('wash', at + 0.2, 0.35, plus({}, party))
      if (state.medals < 0 && reached >= 34 || state.medals > 0) note('bell', 79, at + 1.9, 0.9, plus({}, party)) // One medal from the storm on.
      startTitle(at + 5.1, 1.45, 1)
    }

    // --- The cues ---
    function swish(at, level) { varied('swish', at, 0.95 * level, { rank: 1 }) }
    var CUES = {
      step: function (at, level) {
        // A step aside has the same name, but it comes between two others.
        var gap = at - stepAt
        if (stepAt >= 0 && gap < usual * 0.8) { swish(at, level); return }
        if (gap < 0.6) usual += (gap - usual) * 0.2
        stepAt = at; foot = 1 - foot
        var pos = here(at)
        varied(pos < 16 ? 'stepWood' : pos < 34 ? 'stepWet' : 'stepStone', at, (foot ? 1 : 0.72) * level, { rank: 0 })
      },
      swish: swish,
      rise: function (at, level) { varied('jump', at, level) },
      duck: function (at, level) { varied('duck', at, level) },
      land: function (at, level) { varied(here(at) < 34 ? 'landWood' : 'landStone', at, level, { rank: 2 }) },
      clear: function (at, level) { note(state.streak > 3 ? 'wood2' : 'wood', fives(at, Math.min(6, state.streak)), at, 0.8 * level) }, // Each one a step higher while the streak lasts.
      spark: function (at, level) { note('bell', fives(at, 4), at, 1.25 * level, { rank: 2 }); note('string', fives(at, 6), at + 0.07, 1.5 * level, { rank: 2 }) },
      brush: function (at, level) { varied('near', at, level) },
      scrape: function (at, level) { varied('scrape', at, level) },
      warnRail: function (at, level) { warned = 'rail'; varied('groan', at, level, { take: 0 }) },
      warnBoom: function (at, level) { warned = 'beam'; varied('groan', at, level, { take: 1 }) },
      warnBlock: function (at, level) { warned = 'crate'; varied('knock', at, level) },
      hit: function (at, level) {
        varied(warned, at, level, { rank: 3 })
        if (place && Math.abs(here(at) - 41.8) < 1) clip('barrel', at + 0.1, 0.6, { rank: 2 })
        clip('gone', at + 0.12, 0.9, { rank: 2 })
        note('string', fives(at, 3) - 0, at + 0.2, 0.75, { rank: 2 }); note('string', fives(at, 1), at + 0.38, 0.65, { rank: 2 })
        dip(at, -9, 0.2, 0.7)
        layers(at, 0.5)
      },
      shield: function (at, level) {
        varied(warned, at, 0.7 * level, { rank: 2 }); clip('flare', at, level, { rank: 2 })
        note('bell', fives(at, 7), at + 0.05, 1.4 * level, { rank: 2 })
        dip(at, -6, 0.12, 0.5)
      },
      musicDip: function (at) { dip(at, -6, 0.12, 0.5) },
      flare: function (at, level) {
        clip('flare', at, level, { rank: 3 })
        for (var i = 0; i < 4; i++) note('string', fives(at, [0, 2, 4, 7][i]), at + 0.06 + i * 0.085, 0.75 * level, { rank: 2 })
        note('bell', fives(at, 7), at + 0.4, 0.8 * level, { rank: 2 })
        dip(at, -4, 0.3, 0.6)
      },
      wave: function (at, level) { clip('wave', at, level, { take: 1, rank: 3 }); dip(at, -2, 0.5, 1) },
      surge: function (at, level) { clip('wave', at, 1.15 * level, { take: 0, rank: 3 }); clip('wash', at + 0.45, 0.7 * level, { rank: 2 }); dip(at, -3, 0.9, 1) },
      wash: function (at, level) { varied('wash', at, level, { rank: 2 }) },
      streak: function (at, level) {
        var first = state.streak >= 6 ? 4 : 2
        for (var i = 0; i < 3; i++) note('string', fives(at, first + i), at + i * 0.09, 0.9 * level, { rank: 2 })
        note('bell', fives(at, first + 3), at + 0.27, level, { rank: 2 })
      },
      ready: function (at, level) { note('count', 67, at, level, { rank: 3 }) },
      go: function (at, level) { clip('strum', at, level, { rank: 3 }); note('count', 72, at, level, { rank: 3 }) },
      out: function (at, level) {
        outAt = at
        varied(warned, at, 0.8 * level, { rank: 3 }); clip('gone', at + 0.1, 1.1, { rank: 2 })
        note('string', fives(at, 4), at + 0.16, 0.8, { rank: 2 }); note('string', fives(at, 2), at + 0.36, 0.7, { rank: 2 })
        if (song) song.gain.go(at, [[0.2, 0.3]])
      },
      finish: delivered,
      '@title': function (at, level) { startTitle(at, 1.45 * level, 0.6) },
      '@reset': function (at) {
        outAt = stepAt = -1; heardTo = 0
        stopRun(at, 0.1); stopEnding(at, 0.4)
        if (title) { stopTitle(at, 0.4) }
        startTitle(at, 1.45 * state.title, 0.35)
      },
      '@run': function (at, level) { follow(at, level - 1) },
      '@lanterns': function (at) { layers(at, 0.5) },
      '@streak': function (at) { layers(at, state.streak ? 0.35 : 0.9) },
      '@medals': function () {},
      '@hold': function (at) { // Nobody runs: a pause, or the last lantern of the last one.
        if (outAt < 0) { stopRun(at, 0.07); return }
        var starts = Math.max(at, outAt + 0.55), reached = here(outAt)
        outAt = -1
        stopRun(at, 0.3)
        nearly(starts, reached)
      }
    }

    function play(name, when, level) {
      if (level === undefined) level = 1
      remember(state, name, level)
      if (CUES.hasOwnProperty(name)) CUES[name](when, level)
    }
    play.voices = function (at) { return voices.filter(function (one) { return one.at <= at && one.end > at }).length + [song, title, ending].reduce(function (sum, one) { return sum + (one ? one.sources.length : 0) }, 0) }
    play.work = function () { var next = jobs.shift(); if (next) next() }
    play.close = function () {
      jobs = []
      ;[song, title, ending, ending && ending.party].forEach(function (all) { if (all) all.sources.forEach(stop) })
      voices.forEach(function (one) { stop(one.source) })
      song = title = ending = place = null; voices = []; layer = {}
      ;[bed.node, under, effects, master, limiter, last].forEach(function (one) { one.disconnect() })
    }
    function stop(source) { source.onended = null; try { source.stop() } catch (_) {} source.disconnect() }
    return play
  }

  function player(options) {
    var last = null, play = null, ticked = 0, running = false, again = true, greeted = false, closed = false, state = standing()
    holders++
    load()
    function now() { return root.performance.now() }
    function ready() {
      var bus = root.HafaSound && root.HafaSound.bus && root.HafaSound.bus()
      if (closed || !bus || !bank.effects) { if (play && !bus) { play.close(); play = last = null } return false }
      if (last !== bus.audio) {
        if (play) play.close()
        last = bus.audio; greeted = false
        play = synth(bus.audio, bus.out, { steady: options && options.steady, live: true, state: state })
      }
      return true
    }
    function makeSound(name, level) {
      if (name === 'out') { ticked = now(); running = again = true } // Was it the last one? The next picture tells, or none comes.
      if (ready()) play(name, last.currentTime + 0.018, level); else remember(state, name, level)
    }
    // Every picture of a run that goes on. When they stop, so does the music. True when it goes on again.
    makeSound.tick = function () { var was = again; ticked = now(); running = true; again = false; return was }
    var watch = root.setInterval(function () {
      if (!ready()) return
      play.work()
      if (running && now() - ticked > 180) { running = false; again = true; play('@hold', last.currentTime + 0.005) }
      if (!greeted && bank.title) { greeted = true; if (state.title) play('@title', last.currentTime + 0.05, state.title) } // The sound was just switched on, or its file has just come.
    }, 60)
    makeSound.close = function () {
      if (closed) return
      closed = true
      root.clearInterval(watch)
      if (play) play.close()
      play = last = null
      if (--holders === 0) forget()
    }
    return makeSound
  }

  function pulse(emit) {
    var next = 0, streakWas = 0, lanternsWas = 3, was = -1
    return {
      reset: function () { next = streakWas = 0; lanternsWas = 3; was = -1; emit('@reset') },
      tick: function (ms, stage, streak, breath, lanterns) {
        var again = emit.tick && emit.tick()
        if (again || ms >= next || ms < was - 250) { emit('@run', 1 + ms / 1000); next = (Math.floor(ms / 250) + 1) * 250 }
        was = ms
        if (streak !== streakWas) { streakWas = streak; emit('@streak', (streak || 0) + 1) }
        if (lanterns !== undefined && lanterns !== lanternsWas) { lanternsWas = lanterns; emit('@lanterns', lanterns + 1) }
      }
    }
  }

  root.HafaLanternAudio = { synth: synth, player: player, pulse: pulse, load: load, forget: forget, FILES: FILES, clips: function () { return CLIPS } }
}(typeof window !== 'undefined' ? window : this))
