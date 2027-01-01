/* Portable Lantern Run scene. The host supplies live pictures, cue events and a clock. */
(function (root) {
  'use strict'

  var QUALITY = [
    { height: 360, aa: false, shadow: false, fog: false, particles: 0, rings: 3, wedges: 6 },
    { height: 540, aa: false, shadow: true, fog: true, particles: 7, rings: 4, wedges: 8 },
    { height: 720, aa: true, shadow: true, fog: true, particles: 12, rings: 5, wedges: 9 },
    { height: 1080, aa: true, shadow: true, fog: true, particles: 18, rings: 6, wedges: 10, webgl2: true }
  ]
  var DEFAULT_STEP = 3
  var NAMES = ['MARKET PIER', 'MANGROVE CUT', 'STORM WALL', 'LANTERN TOWER']
  var SKY = [[0.34,0.53,0.61], [0.23,0.39,0.40], [0.22,0.28,0.38], [0.38,0.34,0.48]]
  var SEA = [[0.13,0.29,0.35], [0.10,0.26,0.25], [0.13,0.23,0.34], [0.22,0.25,0.37]]
  var DECK = [[0.45,0.41,0.35], [0.29,0.35,0.32], [0.30,0.33,0.39], [0.45,0.36,0.39]]
  var INK = [0.08,0.12,0.17], STONE = [0.35,0.41,0.46], LIGHT = [0.79,0.86,0.87]
  var GOLD = [1.16,0.68,0.20], SAFE = [0.20,0.77,0.70], DANGER = [0.83,0.33,0.24]
  var FOAM = [0.57,0.79,0.83], WHITE = [1,0.99,0.90]
  var SUITS = [[0.92,0.63,0.27], [0.25,0.72,0.75]]
  var RANGE = 121, LANE_WIDTH = 1.72, HALF_ROAD = 2.62, POST_INTERVAL = 3.5
  var TAU = 2 * Math.PI, STEP = 1000 / 30
  var OPEN = 0, BLOCK = 1, RAIL = 2, BOOM = 3
  var CLEAR = 1, HIT = 2, UNSURE = 3, SHIELD = 4
  var W = 960, H = 540

  function clamp(x, l, h) { return Math.min(h, Math.max(l, x)) }
  function mix(a, b, x) { return a + (b - a) * x }
  function ease(n) { n = clamp(n, 0, 1); return n * n * (3 - 2 * n) }
  function laneOf(n) { return (n - 1) * LANE_WIDTH }
  function color(a, b, x) { return [mix(a[0], b[0], x), mix(a[1], b[1], x), mix(a[2], b[2], x)] }
  function roadAt(distance) {
    return 5.4 * Math.sin(distance / 31) + 2.1 * Math.sin(distance / 13)
  }
  function grade(distance) {
    var rise = 1.12 * ease((distance - 156) / 56) - 1.12 * ease((distance - 284) / 58)
    var drop = 1.45 * ease((distance - 419) / 6) - 1.45 * ease((distance - 558) / 49)
    return 0.65 * Math.sin(distance / 37) + 0.48 * Math.sin(distance / 16) + rise - drop
  }
  function raised(distance, boards) {
    if (!boards || boards.length < 3) return 0
    var start = boards[0] / 100, end = boards[1] / 100
    return 0.93 * ease((distance - start + 7) / 7) * (1 - ease((distance - end + 6) / 7))
  }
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
      charge: 0, armed: 0, score: 0, light: 0, visualDistance: 0, deck: 0, streak: 0, streakAt: -1e6, applied: {}, warned: {}, foot: -1, pending: null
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
    var visualClock = 0
    var view = {}, playAt = -Infinity, ended = false, endAt = -Infinity, delivered = false, cueCounts = 0, outcomeCount = 0
    var frameGaps = [], delays = [], decisionDelays = [], taught = {}, tips = [null,null]
    var evening = new Date(Date.now() - 6 * 3600000).toDateString()
    try {
      var saved = JSON.parse(root.localStorage.getItem('hafa-lantern-lessons'))
      if (saved && saved.evening === evening && saved.kinds) taught = saved.kinds
    } catch (_) {}
    var titleAt = null, countdown = null, waveWord = false
    hud.width = Math.max(1280, Math.round(quality.height * 16 / 9)); hud.height = Math.max(720, quality.height)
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
      last = null; countdown = null; titleAt = null; waveWord = false
      playAt = -Infinity; ended = false; endAt = -Infinity; delivered = false
      cueCounts = outcomeCount = 0
      frameGaps = []; delays = []; decisionDelays = []; tips = [null,null]
      pulse.reset()
    }

    function cue(codes, now, ages) {
      if (!codes || view.step !== 'play') return
      codes.forEach(function (code, i) {
        if (!code || !actors[i] || actors[i].pips === 0 || code < 3 && actors[i].route > 0) return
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
            actor.hitDistance = actor.visualDistance
            if (one.health === 0) { emit('musicDip'); emit('out') }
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
      actor.route = runner[11] || 0
      var nudge = 0
      var age = actor.pose ? at - actor.pose.at : 0
      var cueActive = actor.pose && at < actor.pose.until && actor.pips > 0
      if (cueActive && actor.pose.code < 3 && actor.route <= 0) nudge = Math.sin(Math.PI * clamp(age / 230, 0, 1)) * (actor.pose.code === 1 ? -0.32 : 0.32)
      var goal = laneOf(nextLane) + nudge
      actor.aim = mix(actor.aim, goal, 1 - Math.exp(-dt / (motion ? 76 : 60)))
      actor.x = mix(actor.x, goal, 1 - Math.exp(-dt / 53))
      actor.lean = mix(actor.lean, clamp((goal - actor.x) * -0.78, -0.46, 0.46), 1 - Math.exp(-dt / 44))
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
        actor.hitDistance = actor.visualDistance
        emit('musicDip')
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
      actor.light = mix(actor.light, clamp(actor.streak / 9, 0, 1), 1 - Math.exp(-dt / (actor.streak ? 800 : 270)))
      var boards = runner[12]
      var onRamp = boards && actor.route >= 0 && nextLane + 1 === boards[2]
      var deck = onRamp ? raised(metres, boards) : 0
      actor.deck = mix(actor.deck, deck, 1 - Math.exp(-dt / 64))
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
        if (row[8] && actor.applied[row[0]] === undefined) {
          actor.applied[row[0]] = at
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

    function timber(distance, z, boards, deck, long, index) {
      var start = distance + z, end = start + long + 0.02
      var x1 = roadAt(start) - roadAt(distance), x2 = roadAt(end) - roadAt(distance)
      var y1 = grade(start) - grade(distance), y2 = grade(end) - grade(distance)
      var lift1 = raised(start, boards), lift2 = raised(end, boards)
      var liftLane = boards && boards[2] ? boards[2] - 1 : -1
      var splits = lift1 || lift2 ? 3 : 1
      for (var lane = 0; lane < splits; lane++) {
        var left = splits === 1 ? -HALF_ROAD : (lane - 1.5) * LANE_WIDTH
        var right = splits === 1 ? HALF_ROAD : left + LANE_WIDTH
        var a = [x1 + left, y1 + (lane === liftLane ? lift1 : 0), z]
        var b = [x1 + right, a[1], z]
        var c = [x2 + right, y2 + (lane === liftLane ? lift2 : 0), z + long]
        var d = [x2 + left, c[1], z + long]
        var face = lane === liftLane ? color(deck, GOLD, 0.29) : deck
        mesh.triangle(a, b, c, face)
        mesh.triangle(a, c, d, face)
      }
      var x = roadAt(start + long * 0.5) - roadAt(distance)
      var y = grade(start + long * 0.5) - grade(distance)
      var yaw = Math.atan2(x2 - x1, long)
      if (z < 51 && !lift1 && !lift2) {
        var lines = long < 2 ? 2 : 1
        for (var i = 1; i <= lines; i++) {
          mesh.box(x, y + 0.027, z + long * i / 3, HALF_ROAD - 0.04, 0.009, 0.057, color(deck, INK, 0.40), yaw)
        }
      }
      for (var side = -1; side <= 1; side += 2) {
        var laneLift = side === 1 ? lift1 : 0
        mesh.box(x + side * HALF_ROAD, y + laneLift + 0.025, z + long / 2, 0.075, 0.05, long / 2, color(deck, LIGHT, 0.48), yaw)
        if (index % 2 === 0) mesh.box(x + side * LANE_WIDTH / 2, y + 0.022, z + long / 2, 0.017, 0.012,
          long / 3, color(deck, LIGHT, 0.49), yaw)
      }
      if (lift1 > 0.05 || lift2 > 0.05) {
        var seam = LANE_WIDTH / 2
        mesh.triangle([x1 + seam, y1, z], [x2 + seam, y2 + lift2, z + long], [x1 + seam, y1 + lift1, z], INK)
        mesh.triangle([x1 + seam, y1, z], [x2 + seam, y2, z + long], [x2 + seam, y2 + lift2, z + long], INK)
        if (lift1 > 0.45) mesh.box(x + seam, y + lift1 + 0.21, z + long / 2, 0.042, 0.038, long / 2, GOLD, yaw)
      }
    }

    function posts(distance, chapter, sea, deck) {
      var first = Math.ceil((distance - 6) / POST_INTERVAL)
      var limit = Math.ceil((distance + 76) / POST_INTERVAL)
      for (var index = first; index < limit; index++) {
        var spot = index * POST_INTERVAL, z = spot - distance
        var x = roadAt(spot) - roadAt(distance), y = grade(spot) - grade(distance)
        var high = chapter === 0 ? 3.45 : chapter === 1 ? 3.27 : 2.35
        var canopy = index % 5 === 0
        for (var side = -1; side <= 1; side += 2) {
          var edge = x + side * 2.83
          mesh.box(edge, y + 0.27, z, 0.095, 0.73, 0.12, color(deck, STONE, 0.34))
          mesh.box(edge, y + 0.98, z, 0.12, 0.043, 0.16, chapter === 0 ? GOLD : color(LIGHT, sea, 0.23))
          if (canopy && chapter !== 2) {
            mesh.box(edge + side * 0.26, y + high / 2, z, 0.115, high / 2, 0.14, STONE, 0, side * -0.075)
            mesh.box(edge - side * 0.42, y + high - 0.14, z, 0.15, 0.24, 0.16, chapter === 0 ? GOLD : SAFE)
          } else if (index % 2 === 1 && chapter === 1) {
            mesh.box(edge + side * 1.16, y + 1.43, z, 0.18, 1.89, 0.22, color(sea, STONE, 0.35), 0, side * -0.25)
            mesh.box(edge + side * 0.71, y + 3.25, z, 1.44, 0.24, 0.62, color(sea, STONE, 0.21), side * 0.19)
          }
        }
        if (chapter === 0 && canopy) {
          mesh.box(x, y + high + 0.1, z, 3.09, 0.054, 1.16, color(deck, GOLD, index % 8 ? 0.35 : 0.60), 0, -0.055)
          mesh.box(x, y + high - 0.01, z - 1.16, 3.09, 0.057, 0.035, GOLD)
        }
        if (chapter === 1 && canopy) {
          mesh.box(x, y + high + 0.32, z, 3.16, 0.12, 0.25, color(sea, STONE, 0.30), 0.14, -0.08)
        }
        if (chapter >= 2 && index % 2 === 0) {
          for (var wall = -1; wall <= 1; wall += 2) {
            mesh.box(x + wall * (3.65 + 0.33 * Math.sin(index * 6)), y - 0.25, z,
              0.67, 0.78, 0.86, color(deck, STONE, 0.45), index * 0.31)
          }
        }
      }
    }

    function world(distance, chapter, angle, boards, warmth) {
      var palette = chapter === 0 ? 0 : ease((visualClock - [0,16000,34000,52000][chapter]) / 1900)
      var prev = Math.max(0, chapter - 1)
      var deck = color(color(DECK[prev], DECK[chapter], chapter ? palette : 1), GOLD, warmth * 0.17)
      var sea = color(SEA[prev], SEA[chapter], chapter ? palette : 1)
      mesh.box(0, -3.32 - grade(distance), 53, 110, 0.1, 101, sea)
      var first = Math.floor((distance - 6) / 1.55)
      for (var index = first; index * 1.55 - distance < 120; index++) {
        var z = index * 1.55 - distance
        var span = z > 35 ? 3 : 1
        var face = index % 3 ? deck : color(deck, STONE, 0.21)
        if (chapter < 2 && z < 46) {
          var offset = (distance + z + 0.775) % (POST_INTERVAL * 5)
          var glow = 1 - ease(Math.min(offset, POST_INTERVAL * 5 - offset) / 3.1)
          face = color(face, chapter === 0 ? GOLD : SAFE, glow * 0.12)
        }
        timber(distance, z, boards, face, 1.55 * span, index)
        index += span - 1
      }
      posts(distance, chapter, sea, deck)
      var set = Math.floor(distance / 42)
      for (var k = set; k < set + 4; k++) {
        var island = k * 42 - distance
        var side = k % 2 ? 1 : -1
        var atX = roadAt(distance + island) - roadAt(distance) + side * (16 + k % 5)
        mesh.oval(atX, -0.61, island, 11.8, 2.6 + k % 5 * 0.34, 13.6, color(sea, STONE, 0.23), k * 0.7)
        mesh.oval(atX + side * 2.7, 0.44, island + 4, 7.0, 2.5 + k % 4 * 0.47, 9.1, color(sea, STONE, 0.29), k * 0.5)
      }
      var courseEnd = view.courseLength || 907
      var tower = Math.max(12, courseEnd + 14 - distance)
      if (view.bestDistance > 0 && Math.abs(view.bestDistance - distance) < 40) {
        var flagZ = view.bestDistance - distance
        var flagX = roadAt(distance + flagZ) - roadAt(distance) - HALF_ROAD - 0.2
        var flagY = grade(distance + flagZ) - grade(distance)
        mesh.box(flagX, flagY + 0.96, flagZ, 0.047, 0.96, 0.047, LIGHT)
        mesh.box(flagX - 0.30, flagY + 1.74, flagZ, 0.28, 0.15, 0.034, GOLD)
      }
      var x = tower > 80 ? 4.0 : roadAt(distance + tower) - roadAt(distance) + Math.min(tower / 9, 4.0)
      var zTower = Math.min(93, tower)
      var towerY = grade(distance + zTower) - grade(distance)
      mesh.box(x, towerY + 2.9, zTower, 0.79, 3.63, 0.79, stoneLight(chapter), 0.38)
      mesh.box(x, towerY + 6.6, zTower, 1.10, 0.19, 1.11, INK, 0.38)
      mesh.box(x, towerY + 7.15, zTower, 0.69, 0.39, 0.69, delivered ? GOLD : LIGHT, 0.38)
      if (delivered) {
        var sweep = Math.sin((at - endAt) / 570)
        var side = (0.3 + sweep * 0.7) * 22
        mesh.triangle([x, towerY + 7.1, zTower], [x + side + 9, 0.7, zTower - 30], [x + side - 9, 1.3, zTower - 29],
          color(sea, GOLD, 0.48))
        mesh.box(x, towerY + 7.16, zTower, 0.78, 0.21, 0.78, WHITE, 0.36)
      }
      if (chapter === 2 && visualClock < 46300) {
        var rise = ease((visualClock - 34100) / 2250) * (1 - ease((visualClock - 44200) / 2050))
        for (var part = 0; part < 16; part++) {
          var zWave = part * 2.85 + 2.5 - ease((visualClock - 35100) / 5400) * 13
          var crest = rise * (3.0 + 0.99 * Math.sin(part * 0.56 + angle * 0.59))
          var waveY = grade(distance + zWave) - grade(distance)
          var waveX = roadAt(distance + zWave) - roadAt(distance)
          var surge = waveX + 3.8 + 0.62 * Math.sin(part * 0.52 - angle * 0.32)
          mesh.box(surge + 0.83, waveY + crest * 0.53 - 0.85, zWave, 0.99, 0.55 + crest * 0.57,
            1.59, color(sea, FOAM, rise * 0.55), -0.14, -0.18 * rise)
          mesh.box(surge + 0.49, waveY + crest - 0.20, zWave + 0.19, 0.77, 0.069, 1.44,
            color(sea, WHITE, rise * 0.85), -0.10)
          if (quality.particles && rise > 0.50 && part % 2 === 0) {
            var foam = (angle / 5 + part * 0.139) % 1
            mesh.box(surge + 0.11 - foam * 1.03, waveY + crest + Math.sin(Math.PI * foam) * 0.59, zWave - foam * 1.16,
              0.13, 0.09, 0.29, FOAM, angle * 0.12, foam)
          }
        }
      }
    }
    function stoneLight(chapter) { return chapter === 2 ? STONE : LIGHT }

    function track(rows, distance, now, boards, actor) {
      var center = roadAt(distance), base = grade(distance)
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i], spot = row[10] / 100
        var age = now - row[1], pending = !row[8] && age > 0
        var resolvedAt = actor.applied[row[0]], since = resolvedAt === undefined ? 0 : at - resolvedAt
        var release = row[8] === HIT ? Math.max(0, since - 72) : since
        var held = row[8] && age > 0 && since < 310
        var z = pending ? Math.max(0.58, spot - distance)
          : held ? Math.max(spot - distance, 0.58 - ease(release / 260) * 3.0) : spot - distance
        if (z < -1.6 || z > RANGE || row[8] && since > 450) continue
        var offset = roadAt(distance + z) - center
        var pitch = Math.atan2(roadAt(distance + z + 3) - roadAt(distance + z), 3)
        var floor = grade(distance + z) - base
        var vanishing = row[8] ? ease(release / 295) : 0
        var signal = age > -330 ? 1.0 : 0.76
        for (var lane = 0; lane < 3; lane++) {
          var move = row[lane + 2], x = offset + laneOf(lane)
          var y = floor + (boards && lane + 1 === boards[2] ? raised(distance + z, boards) : 0)
          var ink = move === BLOCK ? DANGER : move === RAIL ? GOLD : FOAM
          var location = y - vanishing * 1.9
          if (move !== OPEN && !row[8]) {
            mesh.box(x, y + 0.048, z - 0.72, 0.74, 0.016, 0.105, color(STONE, ink, signal), pitch)
            if (row[11] === 1) {
              mesh.box(x, y + 0.046, z - 1.03, 0.74, 0.013, 0.037, ink, pitch)
            }
          }
          if (move === BLOCK) {
            if (row[13]) {
              var startLane = row[13] - 1
              var sweep = ease((age + 2410) / 1250)
              var rollX = offset + mix(laneOf(startLane), laneOf(lane), sweep)
              mesh.oval(rollX, location + 0.76, z, 0.73, 0.76, 0.66, DANGER, pitch)
              mesh.box(rollX, location + 0.72, z - 0.58, 0.54, 0.070, 0.048, GOLD, pitch, sweep * 4)
              mesh.box(rollX, location + 0.72, z + 0.51, 0.60, 0.10, 0.065, INK, pitch, sweep * 4)
            } else {
              mesh.box(x, location + 0.98, z, 0.83, 1.07, 0.38, DANGER, pitch)
              mesh.box(x, location + 2.04, z, 0.88, 0.075, 0.41, color(DANGER, LIGHT, 0.52), pitch)
              mesh.box(x, location + 0.99, z - 0.40, 0.13, 0.52, 0.036, INK, pitch, -0.76)
              mesh.box(x, location + 0.99, z - 0.40, 0.13, 0.52, 0.036, INK, pitch, 0.76)
            }
          } else if (move === RAIL) {
            mesh.box(x, location + 0.23, z, 0.86, 0.27, 0.28, GOLD, pitch)
            mesh.box(x, location + 0.47, z, 0.86, 0.068, 0.30, LIGHT, pitch)
            for (var rail = -1; rail <= 1; rail++) {
              mesh.box(x + rail * 0.48, location + 0.25, z - 0.30, 0.067, 0.12, 0.027, INK, pitch, -0.57)
            }
          } else if (move === BOOM) {
            var swing = Math.sin(now / 255 + row[0]) * 0.08 * (1 - ease((age + 630) / 630))
            mesh.box(x, location + 1.64 + swing, z, 0.86, 0.30, 0.20, FOAM, pitch, swing * 0.23)
            mesh.box(x, location + 1.34 + swing, z - 0.02, 0.86, 0.031, 0.22, LIGHT, pitch)
            for (var rope = -1; rope <= 1; rope += 2) {
              mesh.box(x + rope * 0.70, location + 2.31, z, 0.039, 0.69, 0.039, INK, pitch, rope * 0.035)
            }
            mesh.box(x, location + 2.96, z, 0.89, 0.045, 0.072, color(FOAM, INK, 0.53), pitch)
          }
          if (z > 28 && z < 99 && row[11] && move !== OPEN && !row[8]) {
            var signY = y + 4.0 + 0.11 * (row[11] - 1)
            var sign = color(ink, WHITE, 0.28)
            if (move === RAIL) {
              mesh.box(x, signY - 0.19, z, 0.73, 0.13, 0.072, sign, pitch)
              mesh.box(x - 0.51, signY - 0.41, z, 0.09, 0.14, 0.057, sign, pitch)
              mesh.box(x + 0.51, signY - 0.41, z, 0.09, 0.14, 0.057, sign, pitch)
            } else if (move === BOOM) {
              mesh.box(x, signY + 0.23, z, 0.73, 0.14, 0.072, sign, pitch)
              mesh.box(x - 0.52, signY + 0.47, z, 0.062, 0.14, 0.057, sign, pitch)
              mesh.box(x + 0.52, signY + 0.47, z, 0.062, 0.14, 0.057, sign, pitch)
            } else {
              mesh.box(x, signY, z, 0.36, 0.36, 0.087, sign, pitch, row[13] ? 0.76 : 0)
            }
          }
          if (view.pace === 'easy' && move === OPEN && !row[8] && z > 0 && z < 49) {
            mesh.box(x, y + 0.035, z - 0.73, 0.28, 0.02, 0.075, color(SAFE, WHITE, 0.19), pitch)
          }
          if (lane === row[5] && !row[8]) {
            if (!row[6]) {
              for (var light = 0; light < 3; light++) {
                mesh.box(x, y + 0.048, z - 0.76 - light * 0.62, 0.13 + light * 0.07, 0.025, 0.11, SAFE, pitch)
              }
            } else {
              for (var spark = 0; spark < 3; spark++) {
                var size = spark === 0 ? 0.27 : 0.19
                mesh.box(x, y + 0.57 + 0.1 * Math.sin(at / 140 + spark), z - 0.8 - spark * 0.81, size, size,
                  size, GOLD, at / 580 + spark, 0.79)
              }
            }
          }
        }
        if (row[7] && age < 650) {
          var archZ = spot - distance + (row[7] - row[1]) * (0.011 + Math.max(0, now) * 0.00000013)
          var archX = roadAt(distance + archZ) - center
          var archY = grade(distance + archZ) - base
          mesh.box(archX, archY + 2.82, archZ, 2.61, 0.067, 0.095, GOLD)
          mesh.box(archX - 2.61, archY + 1.41, archZ, 0.058, 1.40, 0.08, GOLD)
          mesh.box(archX + 2.61, archY + 1.41, archZ, 0.058, 1.40, 0.08, GOLD)
        }
      }
      if (now > 55000) {
        var finish = Math.max(0, (view.courseLength || 907) - distance)
        var finishX = roadAt(distance + finish) - center
        var finishY = grade(distance + finish) - base
        mesh.box(finishX, finishY + 0.042, finish, HALF_ROAD, 0.027, 0.15, GOLD)
        mesh.box(finishX - 2.5, finishY + 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        mesh.box(finishX + 2.5, finishY + 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        mesh.box(finishX, finishY + 3.36, finish, 2.6, 0.12, 0.19, GOLD)
      }
    }

    function joint(x, aY, aZ, bY, bZ, width, shade, roll) {
      var h = bY - aY, d = bZ - aZ
      mesh.box(x, (aY + bY) / 2, (aZ + bZ) / 2, width, Math.sqrt(h*h + d*d) / 2 + 0.055,
        width * 0.78, shade, 0, roll, Math.atan2(d, h))
    }

    function hero(actor, index, time, title) {
      var since = at - actor.lastJump, knock = at - actor.impact
      var hit = knock < 440, front = title || ended || hit || at - actor.brush < 250
      var jumping = since >= 0 && since < 430
      var hop = jumping ? Math.sin(Math.PI * since / 430) * 1.24 : 0
      if (actor.pose && actor.pose.code === 3 && at - actor.pose.at < 170) hop = Math.max(hop, ease((at - actor.pose.at) / 140) * 0.24)
      var landing = since > 410 && since < 555 ? Math.sin(Math.PI * (since - 410) / 145) * 0.19 : 0
      var pushed = hit && motion ? -0.34 * Math.sin(Math.PI * knock / 440) : 0
      var stride = Math.sin(time / (stage > 1 ? 66 : 86))
      var energy = actor.ended || ended || title ? 0.03 : Math.max(0.12, 1 - actor.tuck * 0.86)
      var compress = hit && knock < 72 ? 0.21 : landing
      var short = 1 - actor.tuck * 0.39 - compress
      var x = actor.x, z = pushed
      var y = hop + actor.deck
      var roll = motion ? actor.lean + (hit ? 0.21 * Math.sin(knock / 80) * (1 - knock / 440) : 0) : 0
      var coast = stride * energy, dip = actor.tuck * 0.29
      var body = hit ? color(SUITS[index], DANGER, 0.44 * (1 - knock / 440)) : color(SUITS[index], GOLD, actor.light * 0.22)
      if (quality.shadow) mesh.oval(x, actor.deck + 0.025, z + 0.02, 0.53 - hop * 0.18, 0.012, 0.48 - hop * 0.14, INK)
      if (actor.pose && at < actor.pose.until && actor.pips > 0 && actor.pose.code < 5) {
        var code = actor.pose.code
        var flash = 1 - clamp((at - actor.pose.at) / 220, 0, 1)
        var offset = code === 1 ? -1 : code === 2 ? 1 : 0
        mesh.box(x + offset * 0.38, actor.deck + 0.043, z + 0.23, 0.28 + flash * 0.16, 0.01, 0.074,
          color(SEA[stage], GOLD, flash), offset * -0.26)
      }
      var raisedArms = ended && !actor.ended || actor.pose && actor.pose.code === 5 && at < actor.pose.until
      var lanternX = x, lanternY = y, lanternZ = z
      for (var side = -1; side <= 1; side += 2) {
        var swing = side * coast
        var footX = x + side * 0.22 + roll * 0.13
        var footY = y + 0.12 + Math.max(0, swing) * 0.24 + (jumping ? side * 0.06 + 0.12 : 0)
        var footZ = z + swing * 0.42 + (jumping ? side * 0.15 : 0)
        var kneeY = (footY + y + 0.76 * short) / 2 + Math.max(0, swing) * 0.10
        var kneeZ = footZ + 0.17 + dip * 0.44
        joint(footX, footY, footZ, kneeY, kneeZ, 0.103, STONE, roll * 0.26)
        joint(footX, kneeY, kneeZ, y + 0.66 * short, z + dip, 0.126, color(body, INK, 0.42), roll * 0.38)
        mesh.box(footX, footY, footZ + 0.055, 0.15, 0.12, 0.29, INK, 0, roll * 0.17, swing * 0.32)

        var armX = x + side * 0.42 + roll * 0.58
        var shoulderY = y + 1.21 * short + side * roll * 0.21
        var shoulderZ = z + dip + side * coast * 0.12
        var handY = raisedArms ? y + 1.66 * short : y + (0.75 + Math.max(0,-swing) * 0.16) * short
        var handZ = z - swing * 0.36 + dip * 0.40
        joint(armX, shoulderY, shoulderZ, (handY + shoulderY) / 2, handZ - 0.12, 0.113, body, side * 0.22)
        joint(armX + side * 0.04, (handY + shoulderY) / 2, handZ - 0.12, handY, handZ, 0.081, color(body, STONE, 0.33), side * -0.17)
        if (side === 1) { lanternX = armX + 0.08; lanternY = handY - 0.16; lanternZ = handZ - 0.17 }
      }
      mesh.oval(x + roll * 0.46, y + 0.93 * short, z + dip, 0.41, 0.39 * short, 0.285, body, coast * 0.22)
      mesh.oval(x + roll * 0.74, y + 1.48 * short, z + dip * 1.44, 0.34, 0.35 * short, 0.32, body, -coast * 0.23)
      mesh.box(x + roll * 0.45, y + 0.96 * short, z + dip - 0.28, 0.076, 0.33 * short, 0.066,
        color(STONE, INK, 0.35), coast * 0.13, -0.76 + roll)
      mesh.box(x + roll * 0.76, y + 1.51 * short, z + dip + (front ? -0.21 : 0.21), 0.26, 0.067, 0.19, body, 0, roll)
      var lantern = actor.pips ? color(GOLD, WHITE, actor.light * 0.50) : STONE
      mesh.box(lanternX, lanternY, lanternZ, 0.115, 0.148, 0.12, lantern, time / 700, -coast * 0.33)
      mesh.box(lanternX, lanternY + 0.17, lanternZ, 0.12, 0.035, 0.12, INK, time / 700)
      if (actor.light > 0.22 && quality.particles) {
        for (var trail = 1; trail <= Math.min(7, quality.particles); trail++) {
          var taper = (1 - trail / 8) * actor.light
          var trailX = lanternX + Math.sin(time / 85 - trail * 0.42) * trail * 0.031
          mesh.box(trailX, lanternY + trail * 0.027, lanternZ - trail * 0.26,
            0.071 * taper, 0.048 * taper, 0.14, color(body, lantern, taper), 0, taper)
        }
      }
      if (actor.tuck > 0.55 && quality.particles && !ended) {
        for (var spray = 1; spray <= 6; spray++) {
          var trailAge = (time / 150 + spray * 0.192) % 1
          mesh.box(x + (spray % 2 ? -1 : 1) * (0.20 + trailAge * 0.26), actor.deck + 0.09 + trailAge * 0.18,
            z - trailAge * 0.96, 0.025, 0.018, 0.13 * (1 - trailAge), GOLD, spray)
        }
      }
      if (front) {
        var faceX = x + roll * 0.74, faceZ = z + dip * 1.36
        mesh.oval(faceX, y + 1.43 * short, faceZ - 0.253, 0.25, 0.23 * short, 0.093, WHITE)
        mesh.box(faceX - 0.08, y + 1.47 * short, faceZ - 0.342, 0.028, 0.046, 0.021, INK)
        mesh.box(faceX + 0.08, y + 1.47 * short, faceZ - 0.342, 0.028, 0.046, 0.021, INK)
        mesh.box(faceX, y + 1.36 * short, faceZ - 0.345, 0.054, hit ? 0.034 : 0.017, 0.021, INK)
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
      for (var i = 0; i < 3; i++) {
        g.fillStyle = i < actor.pips ? (index === 0 ? '#ffca67' : '#70dce2') : '#687485'
        var lx = left + 50 + i * 19
        g.fillRect(lx, 33, 11, 15); g.fillRect(lx + 3, 29, 5, 5)
      }
      text(actor.score, left + width - 48, 38, f + 6, '#fff8e2', 'right')
      var reads = lesson(runner, index, time)
      if (!ended && !stopped && reads) text(reads, mid, 436, 24, '#fff1c1', 'center')
      if (!ended && at - actor.streakAt < 900) text('×' + actor.multiplier, left + width - 48, 66, f, '#ffd585', 'right')
      if (!ended && time >= [0,16000,34000,52000][stage] && time < [0,16000,34000,52000][stage] + 1450) {
        text(NAMES[stage], mid, 51, 18, '#e5edec', 'center')
      }
      if (!ended && (actor.charge > 0 || actor.armed)) {
        var charge = actor.armed ? 'SHIELDED' : actor.charge === 2 ? 'FLARE READY' : 'SPARK 1 / 2'
        text(charge, left + 50, 67, 13, '#ffd586')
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

      if ((ended || actor.ended) && at - endAt > (delivered ? 520 : 235)) {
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
        text('Close call  +60', mid, 145, 23, '#fff1c1', 'center')
      }
      if (waveWord && stage === 2 && time < 35350 && time >= 34000) {
        text('WAVE AHEAD', mid, 132, 31, '#e2f1ff', 'center')
      }
    }

    function remember(kind) {
      taught[kind] = true
      try { root.localStorage.setItem('hafa-lantern-lessons', JSON.stringify({ evening: evening, kinds: taught })) }
      catch (_) {}
    }

    function lesson(runner, index, time) {
      var tip = tips[index]
      if (tip && time <= tip.end) return tip.label
      if (!runner || time < 600) return ''
      var words = ['','Move aside','Jump','Duck','Watch it roll']
      var rows = runner[9]
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i]
        if (row[1] < time || row[1] - time > 1920) continue
        var kind = row[13] ? 4 : row[runner[3] + 2]
        if (!kind || taught[kind]) continue
        remember(kind)
        tips[index] = { label: words[kind], end: row[1] + 170 }
        return words[kind]
      }
      return ''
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
        if (chapter !== stage && chapter === 2) {
          emit('wave')
          waveWord = !taught.wave
          if (waveWord) remember('wave')
        }
        stage = chapter
        countAt(clock)
        for (var i = 0; i < runnerData.length; i++) animate(actors[i], runnerData[i], dt, clock)
        if (!picture.isStill && clock >= 0) pulse.tick(clock, stage, Math.max(actors[0].streak, actors[1].streak))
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
        var tight = at - actor.impact, stopped = tight >= 0 && tight < 72
        var recover = tight < 72 ? 0 : ease((tight - 72) / 180)
        var slowed = actor.hitDistance === undefined ? metres : mix(actor.hitDistance, metres, recover)
        var distance = ended || title ? metres : slowed
        actor.visualDistance = distance
        visualClock = clock - (tight < 252 ? (1 - recover) * Math.max(0, tight) : 0)
        var shake = motion && tight < 280 ? Math.sin(tight / 21) * (1 - tight / 280) * 0.073 : 0
        var drift = motion && !title ? actor.aim * 0.36 : 0
        var landing = at - actor.lastJump
        var load = landing > 410 && landing < 560 ? Math.sin(Math.PI * (landing - 410) / 150) * 0.19 : 0
        var brush = motion ? Math.max(0, 1 - (at - actor.brush) / 230) : 0
        var speed = ease(Math.max(0, clock) / 60000)
        var bend = roadAt(distance + 14) - roadAt(distance)
        var gradeAhead = grade(distance + 11) - grade(distance)
        var height = title ? 2.20 : persons === 2 ? 2.35 : 1.91
        var camera = {
          x: (title ? 0.53 : drift + bend * 0.15) + shake + brush * actor.lean * 0.24,
          y: height + (motion ? actor.deck * 0.59 - actor.tuck * 0.41 - load : 0) + shake * 0.40,
          z: title ? -3.9 : persons === 2 ? -6.3 : -3.86 + brush * 0.29,
          yaw: title ? -0.095 : drift * 0.107 + bend * 0.048,
          pitch: title ? 0.20 : 0.15 - gradeAhead * 0.044 + (motion ? actor.tuck * 0.057 : 0),
          fov: (persons === 2 ? 0.92 : 1.09) + (motion && !title ? 0.24 * speed : 0)
        }
        var fade = stage === 0 ? 1 : ease((visualClock - [0,16000,34000,52000][stage]) / 1900)
        var sky = color(SKY[Math.max(0, stage - 1)], SKY[stage], fade)
        var dim = tight < 420 ? ease(1 - tight / 420) * 0.43 : 0
        mesh.start(part, width, camera, color(color(sky, GOLD, actor.light * 0.09), INK, dim), actor.light, dim)
        var boards = data && data[12]
        world(distance, stage, Math.max(0, stopped ? visualClock : animTime) / 280, boards, actor.light)
        if (data) track(data[9], distance, visualClock, boards, actor)
        hero(actor, index, stopped ? visualClock : animTime, title)
        mesh.draw()
        if (index) {
          var roomLeft = index * W / persons
          g.fillStyle = '#0b131e'
          g.fillRect(roomLeft - 2, 0, 4, H)
        }
        if (motion && !title && !ended && speed > 0.53 && quality.particles) {
          g.globalAlpha = (speed - 0.53) * 0.30
          g.strokeStyle = '#e5f9ff'
          g.lineWidth = 1.15
          for (var mark = 0; mark < 5; mark++) {
            var t = (visualClock / 310 + mark * 0.27) % 1
            var side = mark % 2 ? -1 : 1, midline = (index + 0.5) * W / persons
            var runX = midline + side * (0.34 + t * 0.15) * W / persons
            var runY = 253 + t * (182 + mark * 6)
            g.beginPath(); g.moveTo(runX, runY)
            g.lineTo(runX - side * (9 + t * 36), runY - (9 + t * 24)); g.stroke()
          }
          g.globalAlpha = 1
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
        decision: statsOf(decisionDelays), cues: cueCounts, outcomes: outcomeCount, roadsideSpacing: POST_INTERVAL, batch: mesh ? mesh.stats() : [0,0] } },
      copy: function (target) {
        var width = target.canvas.width, height = target.canvas.height
        target.drawImage(canvas, 0, 0, width, height)
        target.drawImage(hud, 0, 0, width, height)
      },
      close: function () {
        canvas.removeEventListener('webglcontextlost', lost, false)
        canvas.removeEventListener('webglcontextrestored', restored, false)
        if (valid && mesh) mesh.close()
        if (!options.sound) emit.close()
        if (mount.parentNode) mount.parentNode.removeChild(mount)
      }
    }
  }

  root.HafaLanternScene = { create: create, defaultQuality: DEFAULT_STEP }
}(typeof window !== 'undefined' ? window : this))
