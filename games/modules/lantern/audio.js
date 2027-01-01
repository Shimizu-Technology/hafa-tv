/* The music and sound of Lantern Run, from the files in sound/ (made by make.mjs and cut.mjs there; the why is in sound/README.md).
 *
 *   HafaLanternAudio.load()          gets and decodes the files -> a promise. player() does it by itself.
 *   HafaLanternAudio.player()        what the scene plays its cues on: emit(name, level), and emit.close()
 *   HafaLanternAudio.pulse(emit)     follows the course's clock: tick(ms, stage, streak, breath, lanterns) and reset(). `lanterns`: 1 to 3, all runners together
 *   HafaLanternAudio.synth(audio, out)  the sound itself: play(name, when, level), and play.close(). Live and offline alike.
 *                                       `state` in its options is how the run stands, for one that begins in the middle.
 *
 * Which music, and how it lies under the course, is in music.js. It follows the moment that's on the screen: with a video that
 * is later than the game, and jumps when the video is lost or back. So nothing here asks what the time is, only where the picture is.
 * Cues that begin with @ aren't effects: @title, @reset, @run (seconds + 1), @lanterns, @streak, @reached (by the one with the next 'streak') and @medals (number + 1), @leap, @hold, @stand.
 * Without its files the game is silent and everything else goes on.
 */
(function (root) {
  'use strict'
  var MUSIC = root.HafaLanternMusic, LAYERS = MUSIC.run.layers
  var HOME = '/games/lantern/sound/', FILES = ['effects', MUSIC.title.file].concat(LAYERS.map(function (one) { return one.file }), MUSIC.home.file, MUSIC.nearly.file)
  var EFFECT_RATE = 32000, LEAD_IN = 0.15 // Seconds from the click to the first sound.
  // How the music keeps to the picture, in seconds. Up to NEAR it's made up for without anybody hearing it, up to FAR a little faster,
  // and beyond that it begins again in the right place, as it does when the picture itself jumps. But when it's ahead, not before it has been
  // equally far ahead for LONG: a video that was held up catches up by itself.
  var EVEN = 0.02, NEAR = 0.09, FAR = 0.25, LONG = 0.75, EQUAL = 0.06
  // ms. The moment of a run may stand still for STOOD_MS, as it does when the line is held up: then the canvas has long taken over from the video.
  // More than LEAP_MS from one picture to the next: nobody saw what was between them, so its small sounds are left out.
  var STOOD_MS = 1200, LEAP_MS = 400, SAME_MS = 50
  var SMALL = ['step', 'swish', 'rise', 'duck', 'land', 'clear', 'brush', 'scrape', 'spark', 'streak', 'warnRail', 'warnBoom', 'warnBlock', 'wash']
  var SEA = { wave: [34000, 35200], surge: [36100, 37300] } // When these belong to the picture, also for a page that comes later.
  var CLIPS = {"stepWood":[[0,0.265],[0.32,0.265],[0.64,0.265],[0.96,0.265],[1.28,0.265],[1.6,0.265]],"stepWet":[[1.92,0.305],[2.28,0.305],[2.64,0.305],[3,0.305],[3.36,0.305],[3.72,0.305]],"stepStone":[[4.08,0.245],[4.38,0.245],[4.68,0.245],[4.98,0.245],[5.28,0.245],[5.58,0.245]],"swish":[[5.88,0.345],[6.28,0.345],[6.68,0.345]],"jump":[[7.08,0.505],[7.64,0.505],[8.2,0.505]],"landWood":[[8.76,0.455],[9.27,0.455],[9.78,0.455]],"landStone":[[10.29,0.455],[10.8,0.455],[11.31,0.455]],"duck":[[11.82,0.555],[12.43,0.555],[13.04,0.555]],"near":[[13.65,0.505],[14.21,0.505],[14.77,0.505]],"crate":[[15.33,1.005],[16.39,1.005],[17.45,1.005]],"rail":[[18.51,0.605],[19.17,0.605],[19.83,0.605]],"beam":[[20.49,0.805],[21.35,0.805],[22.21,0.805]],"scrape":[[23.07,0.455],[23.58,0.455],[24.09,0.455]],"groan":[[24.6,0.505],[25.16,0.505]],"knock":[[25.72,0.355],[26.13,0.355]],"barrel":[[26.54,2.805]],"wave":[[29.4,3.805],[33.26,3.805]],"wash":[[37.12,1.205],[38.38,1.205]],"thunder":[[39.64,3.405],[43.1,3.405],[46.56,3.405]],"flare":[[50.02,1.105],[51.18,1.105]],"gone":[[52.34,0.805]],"tower":[[53.2,2.205]],"rise":[[55.46,1.005],[56.52,1.005]],"burst":[[57.58,2.005],[59.64,2.005],[61.7,2.005],[63.76,2.005]],"crackle":[[65.82,1.505],[67.38,1.505]],"wood":[[68.94,1.005]],"wood2":[[70,0.905]],"string":[[70.96,1.405]],"bell":[[72.42,1.605]],"tick":[[74.08,0.225]],"count":[[74.36,0.705]],"strum":[[75.12,1.505]]}; // Made by sound/make.mjs: [from, seconds] in effects.m4a.
  // Notes the game plays itself: what they're in the file.
  var PITCH = { wood: 72, wood2: 79, string: 74, bell: 84, tick: 84, count: 67, strum: 60 }
  // What only the clock knows: [seconds, clip, take, level]. Thunder comes half a second after the lightning of look/weather.js,
  // and a little later each time as the storm goes away. The barrel is heard in place of the third one.
  var CLOCK = [[35, 'thunder', 0, 0.9], [38.9, 'wave', 0, 0.75], [39.1, 'thunder', 1, 1], [40.2, 'barrel', 0, 1], [43.8, 'thunder', 2, 0.9], [46.5, 'thunder', 0, 0.7], [49.4, 'thunder', 2, 0.6]]
  var MOST = 11 // Effects at once, beside four recordings of music.
  var bank = {}, loading = null, holders = 0, opened = null // opened: how many ms all the files took.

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
    var mine = bank = {}, began = root.performance.now()
    loading = FILES.reduce(function (before, name) {
      return before.then(function () {
        if (mine !== bank) return null
        return bytes((from || HOME) + name + '.m4a').then(function (data) {
          var audio = new (root.OfflineAudioContext || root.webkitOfflineAudioContext)(1, 1, name === 'effects' ? EFFECT_RATE : MUSIC.rate)
          return new Promise(function (done, failed) { audio.decodeAudioData(data, done, failed) })
        }).then(function (buffer) { mine[name] = { buffer: buffer, zero: beginning(buffer) } })
      }).catch(function () { /* This one stays silent. */ })
    }, Promise.resolve()).then(function () { if (mine === bank) opened = Math.round(root.performance.now() - began); return mine })
    return loading
  }
  function forget() { bank = {}; loading = opened = null }

  // How a run stands as far as the sound cares. It is kept up to date while the sound is off, too.
  // `title`: how loud the title plays when nobody runs, and 0 during a run.
  function standing() { return { lanterns: 3, streak: 0, reached: 0, medals: -1, title: 1 } }
  function remember(state, name, level) {
    if (name === '@reset') { state.lanterns = 3; state.streak = 0; state.medals = -1; state.title = 0.55 } // Softly, under the counting.
    else if (name === '@run') state.title = 0
    else if (name === '@title') state.title = level
    else if (name === 'finish' || name === 'out' || name === 'over') state.title = 1
    else if (name === '@lanterns') state.lanterns = Math.max(0, Math.min(3, level - 1))
    else if (name === '@streak') state.streak = level - 1
    else if (name === '@reached') state.reached = level - 1
    else if (name === '@medals') state.medals = level - 1
    else if (name === 'hit') state.streak = 0 // How many lanterns are left comes with the pulse, also for a page that wasn't there.
  }

  function synth(audio, out, options) {
    var steady = options && options.steady, state = options && options.state || standing(), seen = options && options.seen || { begins: 0, off: [] }
    var bed, under = audio.createGain(), effects = audio.createGain(), master = audio.createGain(), limiter = audio.createDynamicsCompressor(), last = audio.createGain()
    limiter.threshold.value = -5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12
    last.gain.value = 0.88 // The limiter turns up what it turned down, and some more.
    under.connect(master); effects.connect(master); master.connect(limiter); limiter.connect(last); last.connect(out)
    var voices = [], before = {}, seed = 30517
    var song = null, title = null, ending = null, layer = [], place = null // place: where the run is that plays. `off`: how far from the picture lately. `was`: how far the last time, and `since` when about that far.
    var jobs = [] // What the ending still has to get ready. Live, a little at a time: a slow TV has pictures to draw.
    var warned = 'rail', stepAt = -1, usual = 0.17, foot = 0, heardTo = 0, jumps = false, outAt = -1 // outAt: somebody's last lantern went out, and nobody has run since.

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
      if (loop) { source.loop = true; source.loopStart = one.zero + loop[0]; source.loopEnd = one.zero + loop[1] }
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
    function fives(at, n) {
      var pos = here(at), notes = MUSIC.places[0].notes
      MUSIC.places.forEach(function (one) { if (pos >= one.from) notes = one.notes })
      return notes[Math.max(0, Math.min(7, n))]
    }
    function note(name, pitch, at, level, more) {
      more = more || {}
      more.rate = Math.pow(2, (pitch - PITCH[name]) / 12)
      clip(name, at, level, more)
    }

    // --- The music ---
    function wanted(one) { return one.lanterns ? one.lanterns[state.lanterns] : one.streak ? one.streak[state.streak >= 6 ? 2 : state.streak >= 3 ? 1 : 0] : 1 }
    function layers(at, long) { LAYERS.forEach(function (one, i) { if (layer[i]) layer[i].go(at, [[long, wanted(one)]]) }) }
    function stopRun(at, long) { if (song) song.stop(at, long); song = place = null; layer = [] }
    function stopTitle(at, long) { if (title) title.stop(at, long); title = null }
    function stopEnding(at, long) { jobs = []; if (ending) { ending.stop(at, long); ending.party.stop(at, long) } ending = null }
    function startTitle(at, level, into) {
      if (title || !bank[MUSIC.title.file]) return
      title = group(at, MUSIC.title.level * level, into, bed.node)
      record(MUSIC.title.file, at, MUSIC.title.loop[0], title, MUSIC.title.loop)
    }
    function startRun(at, pos) {
      song = group(at, 1, pos < 0.3 ? 0.01 : 0.04, bed.node)
      place = { pos: pos, at: at, rate: 1, off: 0, was: 0, since: at }
      seen.begins++
      addLayers(at)
    }
    // All there are. One whose file comes late joins in where the others are.
    function addLayers(at) {
      var late = song.sources.length > 0, pos = here(at)
      LAYERS.forEach(function (one, i) {
        if (layer[i] || !bank[one.file] || pos >= MUSIC.run.long) return
        layer[i] = fader(song.gain.node, late ? 0 : wanted(one))
        if (late) layer[i].go(at, [[0.5, wanted(one)]])
        record(one.file, at, pos, song, null, layer[i])
      })
    }
    // The picture says where it is, a few times a second. A video goes in steps and a page may look rarely, so what counts is how far off it has been lately.
    function follow(at, pos) {
      if (outAt >= 0) { outAt = -1; if (song) song.gain.go(at, [[0.25, 0.4], [0.7, 1]]) } // Somebody else still runs, so it isn't over.
      stopEnding(at, 0.2)
      stopTitle(at, 0.12)
      if (!song || !song.sources.length) { if (song) stopRun(at, 0.01); if (pos < MUSIC.run.long) startRun(at, pos) } else {
        var off = pos - here(at)
        if (seen.off.length < 1000) seen.off.push(Math.round(Math.abs(off) * 1000))
        var since = Math.abs(off - place.was) > EQUAL ? at : place.since
        if (off > FAR || off < -FAR && at - since >= LONG || jumps && Math.abs(off) > NEAR) { stopRun(at, 0.04); startRun(at, pos) } else {
          var lately = place.off + (off - place.off) * 0.4, much = Math.abs(lately) <= EVEN ? 0 : Math.abs(lately) <= NEAR ? 0.005 : 0.02
          place = { pos: here(at), at: at, rate: 1 + (lately > 0 ? much : -much), off: lately, was: off, since: since }
          addLayers(at)
          song.sources.forEach(function (one) { one.playbackRate.setValueAtTime(place.rate, at) })
        }
      }
      jumps = false
      if (Math.abs(pos - heardTo) > 1) heardTo = pos - 0.01
      CLOCK.forEach(function (one) {
        if (one[0] <= heardTo || one[0] > pos + 0.3) return
        clip(one[1], at + Math.max(0, one[0] - pos), one[3], { take: one[2] % (CLIPS[one[1]] || [0]).length, rank: 2 })
      })
      heardTo = pos + 0.3
    }

    // --- The endings ---
    function later(run) { if (options && options.live) jobs.push(run); else run() }
    // The times are those of the picture: look/finish.js and look/signs.js. Live, all of it is as much earlier as the TV's sound is late.
    function early() { return options && options.early ? options.early() : 0 }
    function closing(at) {
      stopEnding(at, 0.05)
      ending = group(at, 1, 0.01, bed.node)
      ending.party = group(at, 1, 0.01, effects)
      return { all: ending.party, rank: 2 }
    }
    function plus(all, more) { for (var key in more) all[key] = more[key]; return all }
    function delivered(at) {
      var party = closing(at), many = state.medals >= 0 ? state.medals : state.lanterns === 3 ? 3 : 2, before = early()
      function also(more) { return plus(plus({}, party), more) }
      outAt = -1
      stopRun(at, 0.5)
      ending.gain.go(at, [[0.01, MUSIC.home.level]])
      record(MUSIC.home.file, at, before, ending)
      at -= before
      clip('tower', at + 0.78, 1, also({}))
      ;(steady ? [] : [0, 1, 2, 3, 4, 5]).forEach(function (k) { later(function () {
        var shot = at + 1.9 + k * 0.95 + 0.25 * Math.sin(k * 5), side = k % 2 ? 0.35 : -0.35
        clip('rise', shot - 0.75, 0.9, also({ side: side, rate: 1 + (k % 3) * 0.06, rank: 1 }))
        clip('burst', shot, [0.9, 0.7, 0.8, 0.65, 0.85, 1][k], also({ side: side, take: k % 4, rate: [1, 1.08, 0.94, 1.1, 1, 0.9][k] }))
        if (k % 2) clip('crackle', shot + 0.35, 0.9, also({ side: -side, rank: 1 }))
      }) })
      ;[0, 4, 8].forEach(function (first) { later(function () {
        for (var i = first; i < Math.min(11, first + 4); i++) note('tick', MUSIC.places[MUSIC.places.length - 1].notes[Math.min(7, Math.floor(i * 0.75))], at + 2.45 + i * 0.11, 0.55 + i * 0.03, also({ rank: 1 }))
      }) })
      MUSIC.home.medals.slice(0, many).forEach(function (pitch, i) { later(function () {
        note('bell', pitch, at + 2.75 + i * 0.32, 1.25, also({}))
        note('string', pitch - 12, at + 2.75 + i * 0.32, 0.9, also({}))
      }) })
      startTitle(at + MUSIC.home.title, 1, 1.4)
    }
    function nearly(at, reached) {
      var party = closing(at)
      ending.gain.go(at, [[0.01, MUSIC.nearly.level]])
      record(MUSIC.nearly.file, at, 0, ending)
      clip('wash', at + 0.2, 0.35, plus({}, party))
      if (state.medals < 0 && reached >= 34 || state.medals > 0) note('bell', MUSIC.nearly.medal, at + 1.9, 0.9, plus({}, party)) // One medal from the storm on.
      startTitle(at + MUSIC.nearly.title, 1, 1)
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
        var first = state.reached >= 6 ? 4 : 2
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
      // It ends, and nobody's last lantern went out just now: they got there without lighting the tower, or went away.
      over: function (at) { if (outAt < 0) { outAt = at; if (song) song.gain.go(at, [[0.5, 0.3]]) } },
      finish: delivered,
      '@title': function (at, level) { startTitle(at, level, 0.6) },
      '@reset': function (at) {
        outAt = stepAt = -1; heardTo = 0
        stopRun(at, 0.1); stopEnding(at, 0.4)
        if (title) { stopTitle(at, 0.4) }
        startTitle(at, state.title, 0.35)
      },
      '@run': function (at, level) { follow(at, level - 1) },
      '@lanterns': function (at) { layers(at, 0.5) },
      '@streak': function (at) { layers(at, state.streak ? 0.35 : 0.9) },
      '@medals': function () {},
      '@reached': function () {},
      '@leap': function () { jumps = true }, // The picture jumped just now, so the music may too.
      '@stand': function (at) { stopRun(at, 0.25) }, // They run, but the picture hasn't gone on for long.
      '@hold': function (at) { // Nobody runs: a pause, or the last lantern of the last one.
        if (outAt < 0) { stopRun(at, 0.07); return }
        var starts = Math.max(at, outAt + 0.55 - early()), reached = here(outAt)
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
      song = title = ending = place = null; voices = []; layer = []
      ;[bed.node, under, effects, master, limiter, last].forEach(function (one) { one.disconnect() })
    }
    function stop(source) { source.onended = null; try { source.stop() } catch (_) {} source.disconnect() }
    return play
  }

  // `isAhead()` in its options: the cues and the moments of the run come as early already as HafaSound.early says, because a video is on the screen.
  function player(options) {
    var last = null, play = null, ticked = 0, running = false, again = true, greeted = false, closed = false, state = standing()
    var moment = null, movedAt = 0, clock = null, isLeap = false, said = {}, seen = { begins: 0, off: [] }, heard = null, coarse = 0
    holders++
    load()
    function now() { return root.performance.now() }
    function early() { return (root.HafaSound && root.HafaSound.early || 0) / 1000 }
    function bus() { return root.HafaSound && root.HafaSound.bus && root.HafaSound.bus() }
    function ready() {
      var to = bus()
      if (closed || !to || !bank.effects) { if (play && !to) { play.close(); play = last = heard = null } return false }
      if (last !== to.audio) {
        if (play) play.close()
        last = to.audio; greeted = false
        play = synth(to.audio, to.out, { steady: options && options.steady, live: true, state: state, seen: seen, early: early })
      }
      return true
    }
    function isLeftOut(name) {
      var at = now()
      if (SEA[name] && clock !== null && (clock < SEA[name][0] || clock > SEA[name][1])) return true
      if (SMALL.indexOf(name) < 0) return false
      if (isLeap || at - said[name] < SAME_MS) return true
      said[name] = at
      return false
    }
    function makeSound(name, level) {
      if (level === undefined) level = 1
      if (name === '@reset') { moment = clock = null; isLeap = false; seen.begins = coarse = 0; seen.off = [] }
      if (name === '@run' && !(options && options.isAhead && options.isAhead())) level += early()
      if (name === 'out' || name === 'over') { ticked = now(); running = again = true } // Was it the last one? The next picture tells, or none comes.
      if (isLeftOut(name)) return
      if (name === '@run' && isLeap && ready()) play('@leap', last.currentTime, 1)
      if (ready()) play(name, last.currentTime + 0.018, level); else remember(state, name, level)
    }
    // Before each picture of a run: the moment it shows, in ms.
    makeSound.clock = function (ms) {
      isLeap = ms - (clock === null ? 0 : clock) > LEAP_MS
      clock = ms
    }
    // Gestures that waited for their picture come before it: by how many ms the picture goes on now.
    makeSound.skip = function (ms) { isLeap = ms > LEAP_MS }
    // Every picture of a run that goes on, and its moment. When they stop, so does the music. True when it goes on again.
    makeSound.tick = function (ms) {
      var was = again, at = now()
      if (last) { // How unevenly the clock of its sound goes.
        if (heard) coarse = Math.max(coarse, Math.abs((last.currentTime - heard[0]) * 1000 - (at - heard[1])))
        heard = [last.currentTime, at]
      }
      if (ms === undefined || ms !== moment) { moment = ms; movedAt = at }
      if (at - movedAt > STOOD_MS) {
        if (running) { running = false; again = true; if (ready()) play('@stand', last.currentTime + 0.005) }
        return false
      }
      ticked = at; running = true; again = false
      return was || isLeap
    }
    // For the log, in whole numbers: SOUND_NUMBERS in games/went.mjs has their names. -1 is what this browser doesn't say.
    makeSound.said = function () {
      var to = bus(), audio = to && to.audio, stamp = audio && audio.getOutputTimestamp && audio.getOutputTimestamp(), off = seen.off.slice().sort(function (a, b) { return a - b })
      function ms(seconds) { return typeof seconds === 'number' && seconds >= 0 ? Math.min(5000, Math.round(seconds * 1000)) : -1 }
      function share(part) { return Math.min(5000, off[Math.max(0, Math.ceil(off.length * part) - 1)] || 0) }
      return [audio ? 1 : 0, Object.keys(bank).length, opened === null ? -1 : Math.min(600000, opened), audio ? Math.round(audio.sampleRate) : -1, ms(audio && audio.baseLatency), ms(audio && audio.outputLatency),
        stamp && stamp.performanceTime > 0 ? ms(Math.max(0, audio.currentTime - stamp.contextTime - (now() - stamp.performanceTime) / 1000)) : -1, Math.min(5000, Math.round(coarse)),
        Math.round(early() * 1000), Math.min(1000, seen.begins), share(0.5), share(0.95)]
    }
    var watch = root.setInterval(function () {
      if (!ready()) return
      play.work()
      if (running && now() - ticked > 180) { running = false; again = true; play('@hold', last.currentTime + 0.005) }
      if (!greeted && bank[MUSIC.title.file]) { greeted = true; if (state.title) play('@title', last.currentTime + 0.05, state.title) } // The sound was just switched on, or its file has just come.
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
        var again = emit.tick && emit.tick(ms)
        // First how the run stands: then music that begins here begins right.
        if (streak !== streakWas) { streakWas = streak; emit('@streak', (streak || 0) + 1) }
        if (lanterns !== undefined && lanterns !== lanternsWas) { lanternsWas = lanterns; emit('@lanterns', lanterns + 1) }
        if (again || ms >= next || ms < was - 250) { emit('@run', 1 + ms / 1000); next = (Math.floor(ms / 250) + 1) * 250 }
        was = ms
      }
    }
  }

  root.HafaLanternAudio = { synth: synth, player: player, pulse: pulse, load: load, forget: forget, FILES: FILES, clips: function () { return CLIPS } }
}(typeof window !== 'undefined' ? window : this))
