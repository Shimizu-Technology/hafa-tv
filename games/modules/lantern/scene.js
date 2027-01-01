/* Portable Lantern Run scene. The host supplies live pictures, cue events and a clock. */
(function (root) {
  'use strict'

  var QUALITY = [
    { height: 360, aa: false, shadow: false, fog: false, particles: 0, rings: 3, wedges: 6 },
    { height: 540, aa: false, shadow: true, fog: true, particles: 7, rings: 4, wedges: 8 },
    { height: 720, aa: true, shadow: true, fog: true, particles: 12, rings: 5, wedges: 9 },
    { height: 900, aa: true, shadow: true, fog: true, particles: 18, rings: 6, wedges: 10 }
  ]
  var DEFAULT_STEP = 1
  var NAMES = ['MARKET PIER', 'MANGROVE CUT', 'STORM WALL', 'LANTERN TOWER']
  var SKY = [[0.34,0.53,0.61], [0.23,0.39,0.40], [0.22,0.28,0.38], [0.38,0.34,0.48]]
  var SEA = [[0.13,0.29,0.35], [0.10,0.26,0.25], [0.13,0.23,0.34], [0.22,0.25,0.37]]
  var DECK = [[0.45,0.41,0.35], [0.29,0.35,0.32], [0.30,0.33,0.39], [0.45,0.36,0.39]]
  var INK = [0.08,0.12,0.17], STONE = [0.35,0.41,0.46], LIGHT = [0.79,0.86,0.87]
  var GOLD = [1.16,0.68,0.20], SAFE = [0.20,0.77,0.70], DANGER = [0.83,0.33,0.24]
  var FOAM = [0.57,0.79,0.83], WHITE = [1,0.99,0.90]
  var SUITS = [[0.92,0.63,0.27], [0.25,0.72,0.75]]
  var RANGE = 76, LANE_WIDTH = 1.67, HALF_ROAD = 2.62
  var TAU = 2 * Math.PI, STEP = 1000 / 30
  var OPEN = 0, BLOCK = 1, RAIL = 2, BOOM = 3
  var CLEAR = 1, HIT = 2, UNSURE = 3, SHIELD = 4
  var W = 960, H = 540

  function clamp(x, l, h) { return Math.min(h, Math.max(l, x)) }
  function mix(a, b, x) { return a + (b - a) * x }
  function ease(n) { n = clamp(n, 0, 1); return n * n * (3 - 2 * n) }
  function laneOf(n) { return (n - 1) * LANE_WIDTH }
  function color(a, b, x) { return [mix(a[0], b[0], x), mix(a[1], b[1], x), mix(a[2], b[2], x)] }
  function roadAt(distance) { return 1.25 * Math.sin(distance / 22) + 0.56 * Math.sin(distance / 10.5) }
  function statsOf(samples) {
    if (!samples.length) return [0, 0, 0, 0]
    var all = samples.slice().sort(function (a, b) { return a - b })
    return [all.length, Math.round(all[Math.floor((all.length - 1) * 0.5)]),
      Math.round(all[Math.ceil((all.length - 1) * 0.95)]), Math.round(all[all.length - 1])]
  }
  function makeActor() {
    return {
      x: 0, aim: 0, lean: 0, tuck: 0, lane: 1, jump: 0, landed: 0, lastJump: -1e6, lastCue: -1e6,
      shield: -1e6, impact: -1e6, burst: -1e6, brush: -1e6, pips: 3, pose: null,
      charge: 0, armed: 0, score: 0, streak: 0, streakAt: -1e6, applied: {}, warned: {}, foot: -1, pending: null
    }
  }

  function create(host, options) {
    options = options || {}
    var step = clamp(options.quality === undefined ? DEFAULT_STEP : options.quality, 0, QUALITY.length - 1) | 0
    var quality = QUALITY[step], motion = !options.steady
    var canvas = document.createElement('canvas'), hud = document.createElement('canvas')
    var mount = document.createElement('div')
    mount.className = 'lantern-scene'
    mount.setAttribute('aria-hidden', 'true')
    mount.appendChild(canvas)
    mount.appendChild(hud)
    host.appendChild(mount)
    var g = hud.getContext('2d'), mesh = root.HafaLanternMesh.create(canvas, quality)
    var emit = options.sound || root.HafaLanternAudio.player(), pulse = root.HafaLanternAudio.pulse(emit)
    var actors = [makeActor(), makeActor()]
    var valid = !!mesh, at = 0, last = null, clock = 0, metres = 0, stage = 0
    var view = {}, playAt = -Infinity, ended = false, endAt = -Infinity, delivered = false, cueCounts = 0, outcomeCount = 0
    var frameGaps = [], delays = [], decisionDelays = []
    var titleAt = null, countdown = null
    hud.width = 1280; hud.height = 720
    canvas.width = Math.round(quality.height * 16 / 9); canvas.height = quality.height

    function lost(event) {
      event.preventDefault()
      valid = false
    }
    function restored() {
      mesh = root.HafaLanternMesh.create(canvas, quality)
      valid = !!mesh
      sceneView(view)
    }
    canvas.addEventListener('webglcontextlost', lost, false)
    canvas.addEventListener('webglcontextrestored', restored, false)

    function text(value, x, y, px, fill, align, weight) {
      g.textAlign = align || 'left'
      g.textBaseline = 'middle'
      g.font = (weight || 700) + ' ' + px + 'px Helvetica, Arial, sans-serif'
      g.lineWidth = Math.max(2, px / 9)
      g.lineJoin = 'round'
      g.strokeStyle = 'rgba(14,21,31,0.88)'
      g.strokeText(value, x, y)
      g.fillStyle = fill || '#f2f4ef'
      g.fillText(value, x, y)
    }
    function pill(x, y, width, height, fill) {
      var r = Math.min(11, height / 2)
      g.beginPath()
      g.moveTo(x+r,y); g.arcTo(x+width,y,x+width,y+height,r); g.arcTo(x+width,y+height,x,y+height,r)
      g.arcTo(x,y+height,x,y,r); g.arcTo(x,y,x+width,y,r); g.closePath()
      g.fillStyle = fill
      g.fill()
    }

    function reset() {
      actors = [makeActor(), makeActor()]
      at = clock = metres = stage = 0
      last = null; countdown = null; titleAt = null
      playAt = -Infinity; ended = false; endAt = -Infinity; delivered = false
      cueCounts = outcomeCount = 0
      frameGaps = []; delays = []; decisionDelays = []
      pulse.reset()
    }

    function cue(codes, now, ages) {
      if (!codes || view.step !== 'play') return
      codes.forEach(function (code, i) {
        if (!code || !actors[i] || actors[i].pips === 0) return
        var actor = actors[i]
        actor.pose = { code: code, until: now + (code === 5 ? 380 : 230), at: now }
        actor.pending = { at: now, age: ages && ages[i] || 0 }
        actor.lastCue = now
        if (code < 3) emit('step')
        else if (code === 3) emit('rise')
        else if (code === 4) emit('duck')
      })
    }

    function sceneView(next) {
      if (next.step === 'play' && (view.step !== 'play' || next.stageNumber !== view.stageNumber)) reset()
      if (view.step === 'play' && next.step === 'rest') {
        ended = true
        endAt = at
        var result = next.result && next.result.runners || []
        for (var i = 0; i < result.length; i++) {
          var actor = actors[i], one = result[i]
          if (!one.delivered && one.health < actor.pips) {
            actor.impact = at
            if (one.health === 0) emit('out')
          }
          actor.pips = one.health
          actor.score = one.score
          actor.ended = !one.delivered
          metres = Math.max(metres, one.distance)
        }
        delivered = result.some(function (runner) { return runner.delivered })
        if (delivered) emit('finish')
      }
      view = next
      mount.hidden = !valid || (next.step !== 'ready' && next.step !== 'play' && next.step !== 'rest')
    }

    function animate(actor, runner, dt, time) {
      if (!runner) return
      var nextLane = runner[3]
      actor.lane = nextLane
      var nudge = 0
      var age = actor.pose ? at - actor.pose.at : 0
      var cueActive = actor.pose && at < actor.pose.until && actor.pips > 0
      if (cueActive && actor.pose.code < 3) nudge = Math.sin(Math.PI * clamp(age / 230, 0, 1)) * (actor.pose.code === 1 ? -0.32 : 0.32)
      var goal = laneOf(nextLane) + nudge
      actor.aim = mix(actor.aim, goal, 1 - Math.exp(-dt / (motion ? 76 : 60)))
      actor.x = mix(actor.x, goal, 1 - Math.exp(-dt / 53))
      actor.lean = mix(actor.lean, clamp((goal - actor.x) * -0.29, -0.32, 0.32), 1 - Math.exp(-dt / 44))
      actor.tuck = mix(actor.tuck, runner[4] || cueActive && actor.pose.code === 4 ? 1 : 0, 1 - Math.exp(-dt / 35))
      var count = runner[10] || 0
      if (count !== actor.jump) {
        actor.jump = count
        if (count > 0) actor.lastJump = at - (cueActive && actor.pose.code === 3 ? Math.min(age, 110) : 0)
      }
      if (actor.pending) {
        cueCounts += 1
        delays.push(Math.max(0, at - actor.pending.at) + actor.pending.age)
        actor.pending = null
      }
      if (runner[0] < actor.pips) {
        actor.impact = at
        emit(runner[0] ? 'hit' : 'out')
      }
      if (actor.landed !== count && count > 0 && at - actor.lastJump >= 425) {
        actor.landed = count
        if (actor.pips > 0) emit('land')
      }
      actor.pips = runner[0]; actor.score = runner[1]; actor.charge = runner[5]; actor.armed = runner[6]
      if (runner[2] !== actor.streak && (runner[2] === 3 || runner[2] === 6)) {
        actor.streakAt = at
        actor.multiplier = runner[2] === 3 ? 2 : 3
        emit('streak')
      }
      actor.streak = runner[2]
      if (actor.armed && !actor.wasArmed) { actor.shield = at; emit('flare') }
      actor.wasArmed = actor.armed
      actor.ended = runner[7]
      var rows = runner[9]
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], until = row[1] - time
        var approaching = row[2 + nextLane]
        if (!row[8] && !row[11] && until > 95 && until <= 300 && approaching !== OPEN &&
            !actor.ended && !actor.warned[row[0]]) {
          actor.warned[row[0]] = true
          emit(approaching === RAIL ? 'warnRail' : approaching === BOOM ? 'warnBoom' : 'warnBlock')
        }
        if (row[8] && !actor.applied[row[0]]) {
          actor.applied[row[0]] = true
          var late = Math.max(0, time - row[1])
          if (late < 1100) {
            outcomeCount++
            decisionDelays.push(late)
            actor.burst = at
            actor.effect = row[8]
            if (row[9] === 1) { actor.brush = at; emit('brush') }
            if (row[8] === CLEAR) emit(row[9] === 2 ? 'spark' : 'clear')
            if (row[8] === SHIELD) { actor.shield = at; emit('shield') }
          }
        }
      }
      var foot = Math.floor(time / (stage > 1 ? 195 : 245))
      if (time >= 0 && foot !== actor.foot && !actor.ended && actor === actors[0] && at - actor.lastJump > 490 && at - actor.lastCue > 170) emit('step')
      actor.foot = foot
    }

    function board(index, z, distance, deck, sea, chapter) {
      var center = roadAt(distance + z) - roadAt(distance)
      var tone = index % 3 ? deck : color(deck, STONE, 0.2)
      mesh.box(center, -0.11, z, HALF_ROAD + 0.14, 0.12, 1.26, tone)
      for (var grain = -1; grain <= 1; grain++) {
        mesh.box(center, 0.014, z + grain * 0.74, HALF_ROAD - 0.02, 0.010, 0.023, color(deck, INK, 0.30))
      }
      mesh.box(center + Math.sin(index * 7.02) * 1.6, 0.019, z + 0.31, 0.58, 0.010, 0.018, color(deck, LIGHT, 0.26))
      for (var way = -1; way <= 1; way += 2) {
        var side = way * HALF_ROAD
        mesh.box(center + side, 0.03, z, 0.055, 0.055, 1.21, LIGHT)
        mesh.box(center + way * LANE_WIDTH / 2, 0.019, z, 0.018, 0.012, 0.61, LIGHT)
        if (index % 2 === 0) {
          mesh.box(center + side, 0.45, z, 0.083, 0.47, 0.10, STONE)
          mesh.box(center + side, 0.93, z, 0.10, 0.047, 0.13, index % 6 ? LIGHT : GOLD)
          if (chapter !== 2 && index % 6 === 0) {
            mesh.box(center + side, 1.34, z, 0.035, 0.43, 0.039, INK)
            mesh.box(center + side - way * 0.24, 1.65 + Math.sin(at / 220 + index) * 0.05, z,
              0.27, 0.115, 0.036, chapter === 0 ? GOLD : SAFE, way * 0.10, way * 0.13)
          }
          mesh.box(center + side, -0.8, z, 0.17, 0.82, 0.15, sea)
        }
        if (index % 4 === 0) {
          var outer = center + way * (3.60 + 0.45 * Math.sin(index))
          if (chapter === 0) {
            mesh.box(outer, 0.17, z, 0.50, 0.42, 0.52, color(STONE, DECK[0], 0.55), way * 0.22)
            mesh.box(outer, 0.52, z, 0.54, 0.055, 0.53, LIGHT, way * 0.22)
          } else if (chapter === 1) {
            mesh.box(outer + way * 0.6, 0.82, z, 0.17, 1.65, 0.19, STONE, 0, -way * 0.16)
            mesh.oval(outer + way * 0.45, 2.61, z, 0.8, 0.52, 0.9, color(sea, STONE, 0.38))
          } else {
            mesh.box(outer, -0.1, z, 0.69, 0.94, 0.92, STONE, index * 0.13)
            mesh.box(outer - way * 0.15, 0.44, z - 0.1, 0.25, 0.37, 0.31, color(sea, STONE, 0.35))
          }
        }
      }
    }

    function world(distance, chapter, angle) {
      var palette = chapter === 0 ? 0 : ease((clock - [0,16000,34000,52000][chapter]) / 1900)
      var prev = Math.max(0, chapter - 1)
      var deck = color(DECK[prev], DECK[chapter], chapter ? palette : 1)
      var sea = color(SEA[prev], SEA[chapter], chapter ? palette : 1)
      mesh.box(0, -1.13, 39, 100, 0.1, 80, sea)
      var first = Math.floor((distance - 7) / 2.45)
      for (var index = first; index < first + 33; index++) {
        var z = index * 2.45 - distance
        board(index, z, distance, deck, sea, chapter)
        if (index % 3 === 0) {
          for (var way = -1; way <= 1; way += 2) {
            mesh.box(way * (4.1 + Math.abs(Math.sin(index)) * 2.8), -1.007, z + Math.sin(angle + index) * 0.22,
              0.64, 0.009, 0.19, color(sea, FOAM, 0.29), 0.25)
          }
        }
      }
      var courseEnd = view.courseLength || 516
      var tower = Math.max(12, courseEnd + 14 - distance)
      // A quiet broken skyline gives the ground scroll a fixed reference.
      for (var j = 0; j < 8; j++) {
        var px = (j % 4) * 7.4 + 10.1
        var hill = chapter === 0 ? 0.86 : chapter === 1 ? 1.26 : 0.45
        mesh.box(j < 4 ? -px : px, -0.47 + hill, 51 + (j % 4) * 5,
          3.6 + j % 2, hill + Math.abs(Math.sin(j)) * 1.1, 5.8,
          color(sea, STONE, 0.24 + j % 3 * 0.04), j * 0.12)
      }
      if (view.bestDistance > 0 && Math.abs(view.bestDistance - distance) < 40) {
        var flagZ = view.bestDistance - distance
        var flagX = roadAt(distance + flagZ) - roadAt(distance) - HALF_ROAD - 0.2
        mesh.box(flagX, 0.96, flagZ, 0.047, 0.96, 0.047, LIGHT)
        mesh.box(flagX - 0.30, 1.74, flagZ, 0.28, 0.15, 0.034, GOLD)
      }
      var x = tower > 80 ? 4.0 : roadAt(distance + tower) - roadAt(distance) + Math.min(tower / 9, 4.0)
      var zTower = Math.min(70, tower)
      mesh.box(x, 2.9, zTower, 0.79, 3.63, 0.79, stoneLight(chapter), 0.38)
      mesh.box(x, 6.6, zTower, 1.10, 0.19, 1.11, INK, 0.38)
      mesh.box(x, 7.15, zTower, 0.69, 0.39, 0.69, delivered ? GOLD : LIGHT, 0.38)
      if (delivered) {
        var sweep = Math.sin((at - endAt) / 570)
        var side = (0.3 + sweep * 0.7) * 22
        mesh.triangle([x, 7.1, zTower], [x + side + 9, 0.7, zTower - 30], [x + side - 9, 1.3, zTower - 29],
          color(sea, GOLD, 0.48))
        mesh.box(x, 7.16, zTower, 0.78, 0.21, 0.78, WHITE, 0.36)
      }
      if (chapter === 2 && clock < 46300) {
        var rise = ease((clock - 34100) / 2600) * (1 - ease((clock - 44900) / 1500))
        for (var part = 0; part < 16; part++) {
          var zWave = part * 2.85 + 2.5 - ease((clock - 35100) / 5400) * 13
          var crest = rise * (1.9 + 0.76 * Math.sin(part * 0.56 + angle * 0.59))
          var surge = 3.4 + 0.55 * Math.sin(part * 0.52 - angle * 0.32)
          mesh.box(surge + 0.83, crest * 0.45 - 0.76, zWave, 0.99, 0.55 + crest * 0.57,
            1.59, color(sea, FOAM, rise * 0.55), -0.14, -0.18 * rise)
          mesh.box(surge + 0.49, crest - 0.20, zWave + 0.19, 0.77, 0.069, 1.44,
            color(sea, WHITE, rise * 0.85), -0.10)
        }
      }
    }
    function stoneLight(chapter) { return chapter === 2 ? STONE : LIGHT }

    function track(rows, distance, now) {
      var center = roadAt(distance)
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], distanceRow = row[10] / 100
        if (!(distanceRow >= 0)) continue
        var age = now - row[1]
        var pending = !row[8] && age > 0
        var z = pending ? Math.max(0.60, distanceRow - distance) : distanceRow - distance
        if (z < -1.15 || z > RANGE || row[8] && age > 510) continue
        var offset = roadAt(distance + z) - center
        var vanishing = row[8] ? ease((age - 118) / 490) : 0
        var cueAge = -age
        var signal = cueAge < 330 ? 1.0 : 0.78
        var hint = row[11] === 1
        for (var lane = 0; lane < 3; lane++) {
          var move = row[2 + lane], x = offset + laneOf(lane), y = -vanishing * 1.9
          if (move !== OPEN && !row[8]) {
            var stripe = move === BLOCK ? DANGER : move === RAIL ? GOLD : FOAM
            var floor = hint ? 0.35 : signal
            mesh.box(x, 0.032, z - 0.42, 0.62, 0.017, hint ? 0.035 : 0.062, color(STONE, stripe, floor))
          }
          if (move !== OPEN && !hint) {
            if (move === BLOCK) {
              mesh.box(x, 0.68 + y, z, 0.62, 0.69, 0.31, DANGER)
              mesh.box(x, 1.38 + y, z, 0.64, 0.05, 0.33, LIGHT)
              mesh.box(x, 0.64 + y, z - 0.322, 0.11, 0.18, 0.03, INK, 0, -0.70)
              mesh.box(x, 0.64 + y, z - 0.322, 0.11, 0.18, 0.03, INK, 0, 0.70)
            } else {
              var high = move === BOOM ? 1.13 : 0.31
              mesh.box(x, high + y, z, 0.79, 0.115, 0.16, move === BOOM ? FOAM : GOLD)
              mesh.box(x - 0.67, high * 0.55 + y, z, 0.065, high * 0.55, 0.10, STONE)
              if (move === RAIL) mesh.box(x, 0.13 + y, z - 0.17, 0.46, 0.018, 0.055, GOLD)
            }
          }
          if (move === OPEN && !row[8]) {
            mesh.box(x, 0.034, z - 0.36, 0.61, 0.024, 0.065, color(STONE, SAFE, signal))
            mesh.box(x - 0.13, 0.045, z - 0.60, 0.037, 0.011, 0.22, SAFE, -0.68)
            mesh.box(x + 0.13, 0.045, z - 0.60, 0.037, 0.011, 0.22, SAFE, 0.68)
          }
          if (lane === row[5] && !row[8]) {
            var gold = row[6] ? GOLD : SAFE, size = row[6] ? 0.15 : 0.10
            for (var n = 0; n < 3; n++) {
              mesh.box(x, 0.27 + 0.06 * Math.sin(at / 130 + n), z - 0.57 - n * 0.55, size, size, size, gold, at / 550 + n, 0.62)
            }
          }
        }
        if (row[7] && age < 650 && !hint) {
          var archZ = z + (row[7] - row[1]) * 0.009
          mesh.box(offset, 2.45, archZ, 2.56, 0.052, 0.086, GOLD)
          mesh.box(offset - 2.56, 1.28, archZ, 0.059, 1.18, 0.077, GOLD)
          mesh.box(offset + 2.56, 1.28, archZ, 0.059, 1.18, 0.077, GOLD)
        }
      }
      if (now > 56000) {
        var finish = Math.max(0, (view.courseLength || 516) - distance)
        mesh.box(0, 0.018, finish, HALF_ROAD, 0.027, 0.14, GOLD)
        mesh.box(-2.5, 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        mesh.box(2.5, 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        mesh.box(0, 3.36, finish, 2.6, 0.12, 0.19, GOLD)
      }
    }

    function hero(actor, index, time, title) {
      var since = at - actor.lastJump, knock = at - actor.impact
      var hit = knock < 440, front = title || ended || hit || at - actor.brush < 250
      var yHop = since >= 0 && since < 430 ? Math.sin(Math.PI * since / 430) * 0.75 : 0
      if (actor.pose && actor.pose.code === 3 && at - actor.pose.at < 170) yHop = Math.max(yHop, ease((at - actor.pose.at) / 140) * 0.21)
      var landing = since > 394 && since < 514 ? Math.sin(Math.PI * (since - 394) / 120) * 0.11 : 0
      var pushed = hit && motion ? -0.33 * Math.sin(Math.PI * knock / 440) : 0
      var stride = Math.sin(time / (stage > 1 ? 61 : 78)) * (actor.ended || ended || title ? 0.12 : 1)
      var short = (1 - actor.tuck * 0.34 - landing) * (actor.ended ? 0.73 : hit && knock < 100 ? 0.81 : 1)
      var x = actor.x, z = pushed
      var y = yHop
      var roll = motion ? actor.lean + (hit ? 0.24 * Math.sin(knock / 80) * (1 - knock / 440) : 0) : 0
      var body = hit ? color(SUITS[index], DANGER, 0.40 * (1 - knock / 440)) : SUITS[index]
      if (quality.shadow) mesh.oval(x, 0.023, z + 0.03, 0.53 - yHop * 0.26, 0.012, 0.52 - yHop * 0.24, INK)
      var bootCue = actor.pose && at < actor.pose.until && actor.pips > 0
      if (bootCue && actor.pose.code < 5) {
        var code = actor.pose.code
        var flash = 1 - clamp((at - actor.pose.at) / 220, 0, 1)
        var side = code === 1 ? -1 : code === 2 ? 1 : 0
        mesh.box(x + side * 0.38, 0.025, z + 0.21, 0.25 + flash * 0.16, 0.01, 0.072, color(SEA[stage], GOLD, flash), side * -0.26)
      }
      var boots = title ? 0 : stride * 0.23
      mesh.box(x - 0.21, y + 0.13 + Math.max(0, stride) * 0.13, z + boots, 0.16, 0.14, 0.26, INK)
      mesh.box(x + 0.21, y + 0.13 + Math.max(0, -stride) * 0.13, z - boots, 0.16, 0.14, 0.26, INK)
      mesh.box(x - 0.19, y + 0.39 * short, z + boots * 0.62, 0.115, 0.27 * short, 0.14, STONE, 0, roll * 0.35)
      mesh.box(x + 0.19, y + 0.39 * short, z - boots * 0.62, 0.115, 0.27 * short, 0.14, STONE, 0, roll * 0.35)
      mesh.oval(x + roll * 0.34, y + 0.88 * short, z, 0.43, 0.49 * short, 0.30, body, 0)
      mesh.oval(x + roll * 0.63, y + 1.44 * short, z, 0.37, 0.40 * short, 0.33, body, 0)
      mesh.box(x + roll * 0.73, y + 1.52 * short, z + (front ? -0.20 : 0.23), 0.25, 0.065, 0.19, body, 0, roll)
      mesh.box(x + roll * 0.3, y + 0.66 * short, z - 0.27, 0.25, 0.073, 0.061, INK, 0, roll)
      var raised = ended && !actor.ended || actor.pose && actor.pose.code === 5 && at < actor.pose.until
      mesh.box(x - 0.46 + roll * 0.38, y + (raised ? 1.30 : 0.84) * short, z - boots, 0.105, 0.25, 0.11, body, 0, 0.23 + roll)
      mesh.box(x + 0.46 + roll * 0.38, y + (raised ? 1.40 : 0.85) * short, z + boots, 0.105, 0.25, 0.11, body, 0, -0.23 + roll)
      var lanternY = y + (ended && !actor.ended ? 1.71 : 0.60) * short
      var lantern = actor.pips !== 0 ? GOLD : STONE
      mesh.box(x + 0.42 + roll * 0.2, lanternY, z - 0.33 + stride * 0.075, 0.11, 0.15, 0.11, lantern, 0.41, roll - stride * 0.13)
      mesh.box(x + 0.42 + roll * 0.2, lanternY + 0.17, z - 0.33, 0.11, 0.034, 0.11, INK, 0.41)
      if (front) {
        var faceX = x + roll * 0.63
        mesh.oval(faceX, y + 1.38 * short, z - 0.256, 0.25, 0.24 * short, 0.10, WHITE)
        mesh.box(faceX - 0.087, y + 1.44 * short, z - 0.348, 0.028, 0.051, 0.025, INK)
        mesh.box(faceX + 0.087, y + 1.44 * short, z - 0.348, 0.028, 0.051, 0.025, INK)
        mesh.box(faceX, y + 1.34 * short, z - 0.352, 0.059, hit ? 0.035 : 0.020, 0.019, INK)
      }
      var glint = at - actor.shield, burst = at - actor.burst
      var brushing = at - actor.brush < 240
      if (glint < 570 || burst < 270 || brushing) {
        var t = glint < 570 ? glint / 570 : burst / 270
        var effect = glint < 570 ? GOLD : brushing ? LIGHT : actor.effect === HIT ? DANGER : SAFE
        for (var i = 0; i < quality.particles; i++) {
          var a = i * 2.399, r = 0.43 + t * (0.85 + i * 0.055), size = Math.max(0.018, 0.065 * (1 - t))
          mesh.box(x + Math.cos(a) * r, 0.14 + (1 - t) * (0.54 + i * 0.08), z + Math.sin(a) * r, size, size, size, effect, a)
        }
      }
    }

    function countAt(play) {
      var next = play < 0 ? Math.ceil(-play / 1000) : 0
      if (next !== countdown && (next > 0 || countdown > 0)) emit(next > 0 ? 'ready' : 'go')
      countdown = next
    }

    function display(runner, index, total, time, stopped) {
      var actor = actors[index]
      var left = index * W / total
      var width = W / total
      var mid = left + width / 2
      var small = total === 2
      var f = small ? 16 : 18
      var pads = nextHint(runner, time)
      pill(left + 14, 16, width - 28, 52, 'rgba(12,19,28,.82)')
      for (var i = 0; i < 3; i++) {
        g.fillStyle = i < actor.pips ? (index === 0 ? '#ffca67' : '#70dce2') : '#60717a'
        var lx = left + 32 + i * 26
        g.fillRect(lx, 34, 13, 17); g.fillRect(lx + 3, 29, 7, 6)
      }
      text(actor.score, left + 119, 42, f + 3, '#e9ecea')
      if (!ended && at - actor.streakAt < 900) {
        text('×' + actor.multiplier, left + 173, 42, f, '#ffd585')
      }
      text(Math.round(metres) + ' m', left + width - 28, 42, f + 1, '#f0f4ed', 'right')
      text(NAMES[stage], mid + (small ? 38 : 0), 42, f, '#c9d8de', 'center')
      if (!ended && view.bestDistance > 0) {
        var goal = left + 15 + (width - 30) * clamp(view.bestDistance / (view.courseLength || 516), 0, 1)
        g.fillStyle = 'rgba(17,30,34,.65)'
        g.fillRect(left + 15, 73, width - 30, 5)
        g.fillStyle = '#dbac67'
        g.fillRect(left + 15, 73, (width - 30) * clamp(metres / (view.courseLength || 516), 0, 1), 5)
        g.fillStyle = '#edf3f1'
        g.fillRect(goal, 71, 4, 10)
      }
      if (!ended && (actor.charge > 0 || actor.armed)) {
        var charge = actor.armed ? 'SHIELDED' : actor.charge === 2 ? 'FLARE READY' : 'SPARK 1 / 2'
        pill(left + 20, 102, 141, 31, 'rgba(34,26,24,.82)')
        text(charge, left + 91, 118, 14, '#ffd586', 'center')
      }

      var arch = runner && runner[9].some(function (row) { return row[7] && row[7] - time < 1160 && time - row[7] < 250 })
      if (!ended && !stopped && arch && actor.charge === 2 && !actor.armed) {
        text(view.byThumb ? 'Use flare' : 'Hands up!', mid, 150, 27, '#ffdf91', 'center')
      }
      if (at - actor.impact < 420) {
        var force = Math.max(0, 1 - (at - actor.impact) / 420)
        var vignette = g.createRadialGradient(mid, H / 2, H / 3.5, mid, H / 2, width / 1.5)
        vignette.addColorStop(0, 'rgba(151,45,29,0)')
        vignette.addColorStop(1, 'rgba(151,45,29,' + force.toFixed(2) + ')')
        g.fillStyle = vignette
        g.fillRect(left, 76, width, H - 76)
        if (actor.pips) text('HIT', mid, 155, 28, '#ff9b76', 'center')
      }

      if ((ended || actor.ended) && at - endAt > 210) {
        var one = view.result && view.result.runners && view.result.runners[index]
        pill(mid - 155, 165, 310, 159, 'rgba(17,24,34,.94)')
        text(one && one.delivered ? 'Lantern delivered' : 'Lantern out', mid, 200, small ? 27 : 32, one && one.delivered ? '#ffd585' : '#ffad92', 'center')
        text((one ? one.distance : Math.round(metres)) + ' m   ·   ' + actor.score + ' points', mid, 244, 21, '#eaf2ee', 'center')
        if (ended) text('OK to run again', mid, 290, 20, '#ffffff', 'center')
        return
      }
      if (stopped) {
        pill(mid - 157, 205, 314, 75, 'rgba(17,24,34,.9)')
        text('Hold your spot', mid, 244, 28, '#ffffff', 'center')
      } else if (time < 0 || time < 380) {
        text(time < 0 ? Math.ceil(-time / 1000) : 'Go', mid, 214, 76, '#ffd783', 'center')
      } else if (at - actor.brush < 320) {
        text('CLOSE!', mid, 149, 24, '#fdf8dd', 'center')
      }
      if (stage === 2 && time < 35350 && time >= 34000) {
        text('WAVE AHEAD', mid, 132, 31, '#e2f1ff', 'center')
      }
      if (pads.length && !stopped && time >= 0 && at - actor.impact >= 420) {
        if (pads[0][0] === pads[1][0] && pads[1][0] === pads[2][0]) {
          pill(mid - 52, 477, 104, 37, 'rgba(10,19,25,.9)')
          text(pads[1][0], mid, 495, 18, pads[1][1], 'center')
          return
        }
        var spread = small ? 101 : 112
        for (var j = 0; j < 3; j++) {
          var boxX = mid + (j - 1) * spread
          pill(boxX - 50, 473, 100, 41, 'rgba(10,19,25,.9)')
          var tip = pads[j]
          text(tip[0], boxX, 493, 16, tip[1], 'center')
        }
      }
    }

    function nextHint(runner, time) {
      var next = runner && runner[9].filter(function (row) { return row[1] >= time && !row[8] && !row[11] })[0]
      if (!next) return []
      var words = ['OPEN', 'BLOCKED', 'JUMP', 'DUCK']
      var colors = ['#a8e8de', '#ffad92', '#ffd989', '#b1dfff']
      return [0,1,2].map(function (lane) {
        var move = next[lane + 2], reward = next[5] === lane && next[6]
        return [reward ? '✦ ' + words[move] : words[move], reward ? '#ffd989' : colors[move]]
      })
    }

    function paint(picture) {
      if (!valid || mount.hidden) return
      at = picture.at
      var dt = last === null ? STEP / 2 : clamp(at - last, 0, 48)
      var gap = last === null ? 0 : at - last
      last = at
      var runnerData = picture.newest && picture.newest[2] || []
      var drawing = view.step === 'play' || view.step === 'rest'
      var title = view.step === 'ready'
      var active = drawing && !ended
      if (active && picture.ms >= 0) {
        if (playAt === -Infinity) playAt = at
        else if (gap > 0 && frameGaps.length < 10000) frameGaps.push(gap)
      }
      if (active) {
        var from = picture.from || picture.newest
        var to = picture.to || picture.newest
        clock = picture.ms
        metres = from && to ? mix(from[1], to[1], picture.mix) / 100 : 0
        var chapter = Math.max(0, from && from[0] || 0)
        if (chapter !== stage && chapter === 2) emit('wave')
        stage = chapter
        if (!picture.isStill && clock >= 0) pulse.tick(clock, stage)
        countAt(clock)
        for (var i = 0; i < runnerData.length; i++) animate(actors[i], runnerData[i], dt, clock)
      } else if (title) {
        if (titleAt === null) titleAt = at
        metres = 0
      }
      var persons = title ? 1 : (view.people || runnerData.length || 1)
      g.setTransform(hud.width / W, 0, 0, hud.height / H, 0, 0)
      g.clearRect(0, 0, W, H)
      mesh.reset()
      for (var index = 0; index < persons; index++) {
        var actor = actors[index], data = runnerData[index]
        var part = Math.round(canvas.width * index / persons)
        var width = Math.round(canvas.width * (index + 1) / persons) - part
        var animTime = title ? at - titleAt : ended ? 0 : clock
        var tight = at - actor.impact
        var shake = motion && tight < 290 ? Math.sin(tight / 21) * (1 - tight / 290) * 0.055 : 0
        var drift = motion && !title ? actor.aim * 0.27 : 0
        var camera = {
          x: (title ? 0.53 : drift) + shake, y: (title ? 2.32 : persons === 2 ? 2.64 : 2.36) + shake * 0.49,
          z: title ? -4.1 : persons === 2 ? -8.0 : -5.65,
          yaw: title ? -0.095 : drift * 0.092 + (roadAt(metres + 12) - roadAt(metres)) * 0.031,
          pitch: title ? 0.21 : 0.204,
          fov: (persons === 2 ? 0.86 : 0.99) + (motion && !title ? 0.13 * clamp(clock / 60000, 0, 1) : 0)
        }
        var fade = stage === 0 ? 1 : ease((clock - [0,16000,34000,52000][stage]) / 1900)
        mesh.start(part, width, camera, color(SKY[Math.max(0, stage - 1)], SKY[stage], fade))
        world(metres, stage, Math.max(0, animTime) / 280)
        if (data) track(data[9], metres, clock)
        hero(actor, index, animTime, title)
        mesh.draw()
        if (index) {
          var roomLeft = index * W / persons
          g.fillStyle = '#0b131e'
          g.fillRect(roomLeft - 2, 0, 4, H)
        }
        if (title) {
          pill(50, 134, 309, 205, 'rgba(14,23,33,.9)')
          text('Lantern Run', 75, 189, 41, '#ffdb93')
          text('Carry the light', 75, 244, 24)
          text('through the storm.', 75, 274, 24)
          text('OK to play', 75, 312, 18, '#bee8de')
        } else {
          display(data, index, persons, clock, picture.isStill)
        }
      }
    }

    return {
      isReady: function () { return valid },
      view: sceneView,
      intent: cue,
      draw: paint,
      metrics: function () { return { tier: step, gaps: statsOf(frameGaps), input: statsOf(delays),
        decision: statsOf(decisionDelays), cues: cueCounts, outcomes: outcomeCount, batch: mesh ? mesh.stats() : [0,0] } },
      copy: function (target) {
        target.drawImage(canvas, 0, 0, 1280, 720)
        target.drawImage(hud, 0, 0)
      },
      close: function () {
        canvas.removeEventListener('webglcontextlost', lost, false)
        canvas.removeEventListener('webglcontextrestored', restored, false)
        if (valid && mesh) mesh.close()
        if (mount.parentNode) mount.parentNode.removeChild(mount)
      }
    }
  }

  root.HafaLanternScene = { create: create, defaultQuality: DEFAULT_STEP }
}(typeof window !== 'undefined' ? window : this))
