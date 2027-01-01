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
  var roadAt = root.HafaLanternWorld.roadAt, course = root.HafaLanternWorld.course, grade = course().grade, raised = root.HafaLanternWorld.raised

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
    var emit = options.sound || root.HafaLanternAudio.player({ isAhead: function () { return isAway } }), pulse = root.HafaLanternAudio.pulse(emit)
    var play = root.HafaLanternWorld.create({ steady: options.steady, sound: emit, beat: pulse.tick, resetBeat: pulse.reset })
    var isAway = false
    var valid = !!mesh, view = {}, at = 0, clock = 0, stage = 0, metres = 0
    var visualClock = 0, ended = false, endAt = -Infinity, delivered = false, waveWord = false, retryProgress = 0
    hud.width = Math.max(1280, Math.round(quality.height * 16 / 9)); hud.height = Math.max(720, quality.height)
    canvas.width = Math.round(quality.height * 16 / 9); canvas.height = quality.height

    function lost(event) {
      event.preventDefault()
      valid = false
      mount.hidden = true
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

    function sceneView(next) {
      play.view(next)
      view = next
      grade = course(next.pace).grade
      mount.hidden = !valid || (next.step !== 'ready' && next.step !== 'play' && next.step !== 'rest')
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

    function world(distance, chapter, angle, boards, warmth, wave) {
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
      if (delivered && ended) {
        var lift = ease((at - endAt) / 810)
        if (lift < 1) mesh.oval(mix(0.55,x,lift), mix(1.2,towerY + 7.1,lift), zTower * lift,
          0.21, 0.25, 0.23, GOLD)
        else {
          var ray = (at - endAt - 810) / 460
          mesh.triangle([x, towerY + 7.1, zTower], [x + 48 * Math.sin(ray - 0.16), 0.3, zTower + 48 * Math.cos(ray - 0.16)],
            [x + 48 * Math.sin(ray + 0.16), 0.3, zTower + 48 * Math.cos(ray + 0.16)], color(sea, GOLD, 0.67))
          mesh.box(x, towerY + 7.16, zTower, 0.78, 0.21, 0.78, WHITE, 0.36)
          for (var lamp = 0; lamp < 7; lamp++) {
            if (ray > lamp * 0.19) mesh.oval((lamp % 2 ? -1 : 1) * (10 + lamp * 2.5), 0.8, zTower + lamp * 1.45, 0.30, 0.32, 0.30, GOLD)
          }
        }
      }
      if (wave.rise > 0.015) {
        var ridge = color(sea, FOAM, 0.60), face = color(sea, [0.10,0.50,0.56], 0.72)
        var before
        for (var part = 0; part < 21; part++) {
          var zWave = part * 3.2 - 6
          var swell = Math.sin(part * 0.62 + angle * 0.49)
          var crest = wave.rise * (4.55 + 0.92 * swell)
          var waveY = grade(distance + zWave) - grade(distance)
          var waveX = roadAt(distance + zWave) - roadAt(distance)
          var surge = waveX + 4.55 + wave.pushback + swell * 0.45
          var cross = [
            [surge + 2.0, waveY - 2.5, zWave],
            [surge + 0.5, waveY + crest * 0.45, zWave],
            [surge - wave.reach * 0.68, waveY + crest, zWave],
            [surge - wave.reach - wave.rise * 1.8, waveY + crest * 0.88, zWave],
            [surge - wave.reach - wave.rise * 1.48, waveY + crest * 0.71, zWave]
          ]
          if (before) for (var edge = 0; edge < cross.length - 1; edge++) {
            var tint = edge < 2 ? color(face, ridge, edge * 0.54) : edge === 2 ? ridge : WHITE
            mesh.triangle(before[edge], cross[edge], cross[edge + 1], tint)
            mesh.triangle(before[edge], cross[edge + 1], before[edge + 1], tint)
          }
          before = cross
          if (part % 2 === 0 && quality.particles && wave.rise > 0.37) {
            var spray = (angle / 3 + part * 0.17) % 1
            mesh.box(cross[3][0] - spray * 1.2, cross[3][1] + Math.sin(Math.PI * spray) * 0.48,
              zWave - spray, 0.09, 0.07, 0.34, FOAM, spray * 0.75)
          }
          if (part < 16 && wave.wetEdge < HALF_ROAD) {
            var width = (HALF_ROAD - wave.wetEdge) / 2
            var wetX = waveX + wave.wetEdge + width, wetY = waveY + 0.040
            var yaw = Math.atan2(roadAt(distance + zWave + 2) - roadAt(distance + zWave), 2)
            mesh.box(wetX, wetY, zWave, width, 0.018, 1.61, color(deck, sea, 0.74), yaw)
            mesh.box(waveX + wave.wetEdge + Math.min(0.06, width), wetY + 0.034, zWave,
              Math.min(0.06, width), 0.014, 1.60, FOAM, yaw)
          }
        }
      }
    }
    function stoneLight(chapter) { return chapter === 2 ? STONE : LIGHT }

    function track(rows, distance, now, boards, obstacles, pose) {
      var center = roadAt(distance), base = grade(distance)
      for (var i = 0; i < obstacles.length; i++) {
          var item = obstacles[i], row = item.row
          var lane = item.lane, move = item.move, x = item.x, y = item.y, z = item.z
          var pitch = item.heading, offset = item.offset, age = item.ageMs
          if (item.lensFade <= 0) continue
          mesh.visibility(item.lensFade)
          var vanishing = item.vanishing, signal = item.signal
          var ink = move === BLOCK ? DANGER : move === RAIL ? GOLD : FOAM
          var location = y - vanishing * 1.9
          if (item.roller && move === BLOCK && age >= -1600 && age < 0) {
            for (var stripe = 1; stripe <= 5; stripe++) {
              var trail = z - 2 * stripe
              var trailX = roadAt(distance + trail) - center + laneOf(lane)
              mesh.box(trailX, grade(distance + trail) - base + 0.056, trail, 0.64, 0.025, 0.20, GOLD, pitch)
            }
          }
          if (move !== OPEN && !row[8]) {
            mesh.box(x, y + 0.048, z - 0.72, 0.74, 0.016, 0.105, color(STONE, ink, signal), pitch)
            if (row[11] === 1) {
              mesh.box(x, y + 0.046, z - 1.03, 0.74, 0.013, 0.037, ink, pitch)
            }
          }
          if (move === BLOCK) {
            if (vanishing >= 1 && !item.breakAmount) continue
            if (row[13] && !item.breakAmount) {
              var sweep = item.barrelRoll / 4, rollX = item.barrelX
              mesh.oval(rollX, location + 0.76, z, 0.73, 0.76, 0.66, DANGER, pitch)
              mesh.box(rollX, location + 0.72, z - 0.58, 0.54, 0.070, 0.048, GOLD, pitch, sweep * 4)
              mesh.box(rollX, location + 0.72, z + 0.51, 0.60, 0.10, 0.065, INK, pitch, sweep * 4)
            } else if (item.breakAmount > 0.015) {
              for (var shard = 0; shard < 9; shard++) {
                var column = shard % 3 - 1, band = Math.floor(shard / 3)
                var split = column * (0.54 + 1.55 * item.breakAmount)
                var lift = band * 0.68 + Math.sin(shard * 2.2) * item.breakAmount * 0.72
                mesh.box(x + split, location + 0.33 + lift, z + item.breakAmount * 0.9,
                  0.25, 0.31, 0.33, shard === 4 ? color(DANGER, GOLD, 0.38) : DANGER, pitch + split * item.breakAmount, split * item.breakAmount)
              }
            } else {
              mesh.box(x, location + 0.98, z, 0.83, 1.07, 0.38, DANGER, pitch)
              mesh.box(x, location + 2.04, z, 0.88, 0.075, 0.41, color(DANGER, LIGHT, 0.52), pitch)
              mesh.box(x, location + 0.99, z - 0.40, 0.13, 0.52, 0.036, INK, pitch, -0.76)
              mesh.box(x, location + 0.99, z - 0.40, 0.13, 0.52, 0.036, INK, pitch, 0.76)
            }
          } else if (move === RAIL) {
            location -= item.fold * 0.55
            mesh.box(x, location + 0.23, z, 0.86, 0.27, 0.28, GOLD, pitch)
            mesh.box(x, location + 0.47, z, 0.86, 0.068, 0.30, LIGHT, pitch)
            for (var rail = -1; rail <= 1; rail++) {
              mesh.box(x + rail * 0.48, location + 0.25, z - 0.30, 0.067, 0.12, 0.027, INK, pitch, -0.57)
            }
          } else if (move === BOOM) {
            var wing = item.fold * 1.18
            var swing = Math.sin(now / 255 + row[0]) * 0.08 * (1 - ease((age + 630) / 630))
            location = y + wing
            mesh.box(x, location + 1.64 + swing, z, 0.86, 0.30, 0.20, FOAM, pitch, swing * 0.23)
            mesh.box(x, location + 1.34 + swing, z - 0.02, 0.86, 0.031, 0.22, LIGHT, pitch)
            for (var rope = -1; rope <= 1; rope += 2) {
              mesh.box(x + rope * 0.70, y + 2.31 + wing * 0.5, z, 0.039, 0.69 - wing * 0.5, 0.039, INK, pitch, rope * 0.035)
            }
            mesh.box(x, y + 2.96, z, 0.89, 0.045, 0.072, color(FOAM, INK, 0.53), pitch)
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
          if (item.pickup) {
            var ball = item.pickup, t = ball.flight
            var px = mix(ball.x, pose.x + 0.5, t), py = mix(ball.y, pose.y + 0.78, t)
            var pz = mix(ball.z - 0.5, pose.z - 0.2, t)
            if (ball.kind === 'spark') {
              mesh.oval(px, py, pz, 0.12, 0.12, 0.12, [0.38,1.07,0.91], at / 410)
              mesh.oval(px, py + 0.01, pz - 0.02, 0.065, 0.063, 0.062, WHITE)
            } else {
              mesh.oval(px, ball.y - 0.39, pz, 0.11, 0.029, 0.22, SAFE)
            }
          }
        if (lane === 2 && row[7] && age < 650) {
          var archZ = row[10] / 100 - distance + (row[7] - row[1]) * (0.011 + Math.max(0, now) * 0.00000013)
          var archX = roadAt(distance + archZ) - center
          var archY = grade(distance + archZ) - base
          mesh.box(archX, archY + 2.82, archZ, 2.61, 0.067, 0.095, GOLD)
          mesh.box(archX - 2.61, archY + 1.41, archZ, 0.058, 1.40, 0.08, GOLD)
          mesh.box(archX + 2.61, archY + 1.41, archZ, 0.058, 1.40, 0.08, GOLD)
        }
      }
      mesh.visibility(1)
      if (now > 55000 && !delivered) {
        var finish = Math.max(0, (view.courseLength || 907) - distance)
        var finishX = roadAt(distance + finish) - center
        var finishY = grade(distance + finish) - base
        mesh.box(finishX, finishY + 0.042, finish, HALF_ROAD, 0.027, 0.15, GOLD)
        mesh.box(finishX - 2.5, finishY + 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        mesh.box(finishX + 2.5, finishY + 1.65, finish, 0.14, 1.65, 0.15, LIGHT)
        if (!delivered) mesh.box(finishX, finishY + 3.36, finish, 2.6, 0.12, 0.19, GOLD)
      }
    }

    function joint(box, x, aY, aZ, bY, bZ, width, shade, roll) {
      var h = bY - aY, d = bZ - aZ
      box(x, (aY + bY) / 2, (aZ + bZ) / 2, width, Math.sqrt(h*h + d*d) / 2 + 0.055,
        width * 0.78, shade, 0, roll, Math.atan2(d, h))
    }

    function hero(actor, index, time, title, pose) {
      var hop = pose.hop, short = pose.short, jumping = pose.jumping, hit = pose.hit, knock = pose.knock
      var x = pose.x, y = pose.y, z = pose.z, roll = pose.roll, coast = pose.coast, dip = pose.dip
      var angle = (pose.turn || 0) * Math.PI, sin = Math.sin(angle), cos = Math.cos(angle)
      function box(cx, cy, cz, sx, sy, sz, color, yaw, roll, pitch) {
        var dx = cx - x, dz = cz - z
        mesh.box(x + cos * dx + sin * dz, cy, z + cos * dz - sin * dx, sx, sy, sz, color, (yaw || 0) + angle, roll, pitch)
      }
      function oval(cx, cy, cz, sx, sy, sz, color, yaw) {
        var dx = cx - x, dz = cz - z
        mesh.oval(x + cos * dx + sin * dz, cy, z + cos * dz - sin * dx, sx, sy, sz, color, (yaw || 0) + angle)
      }
      var body = hit ? color(SUITS[index], actor.effect === HIT ? DANGER : GOLD, 0.36 * (1 - knock / 440)) : color(SUITS[index], GOLD, actor.light * 0.22)
      if (quality.shadow) mesh.oval(x, actor.deck + 0.025, z + 0.02, 0.53 - hop * 0.18, 0.012, 0.48 - hop * 0.14, INK)
      if (actor.pose && at < actor.pose.until && actor.pips > 0 && actor.pose.code < 5) {
        var code = actor.pose.code
        var flash = 1 - clamp((at - actor.pose.at) / 220, 0, 1)
        var offset = code === 1 ? -1 : code === 2 ? 1 : 0
        mesh.box(x + offset * 0.38, actor.deck + 0.043, z + 0.23, 0.28 + flash * 0.16, 0.01, 0.074,
          color(SEA[stage], GOLD, flash), offset * -0.26)
      }
      var raisedArms = ended && !actor.ended && at - endAt < 850 || actor.pose && actor.pose.code === 5 && at < actor.pose.until
      var lanternX = x, lanternY = y, lanternZ = z
      for (var side = -1; side <= 1; side += 2) {
        var swing = side * coast
        var push = !jumping && side * roll > 0 ? (pose.push || 0) : 0
        var footX = x + side * (0.22 + push * 0.20) + roll * 0.13
        var footY = y + 0.12 + Math.max(0, swing) * 0.24 + (jumping ? side * 0.06 + 0.12 : 0)
        var footZ = z + swing * 0.42 + (jumping ? side * 0.15 : 0)
        var kneeY = (footY + y + 0.76 * short) / 2 + Math.max(0, swing) * 0.10
        var kneeZ = footZ + 0.17 + dip * 0.44
        joint(box, footX, footY, footZ, kneeY, kneeZ, 0.103, STONE, roll * 0.26)
        joint(box, footX, kneeY, kneeZ, y + 0.66 * short, z + dip, 0.126, color(body, INK, 0.42), roll * 0.38)
        box(footX, footY, footZ + 0.055 + push * 0.17, 0.15, 0.12, 0.29, INK, 0, roll * 0.17, swing * 0.32)

        var armX = x + side * 0.42 + roll * 0.58
        var shoulderY = y + 1.21 * short + side * roll * 0.21
        var shoulderZ = z + dip + side * coast * 0.12
        var handY = raisedArms ? y + 1.66 * short : y + (0.75 + Math.max(0,-swing) * 0.16) * short
        var handZ = z - swing * 0.36 + dip * 0.40
        joint(box, armX, shoulderY, shoulderZ, (handY + shoulderY) / 2, handZ - 0.12, 0.113, body, side * 0.22)
        joint(box, armX + side * 0.04, (handY + shoulderY) / 2, handZ - 0.12, handY, handZ, 0.081, color(body, STONE, 0.33), side * -0.17)
        if (side === 1) { lanternX = armX + 0.08; lanternY = handY - 0.16; lanternZ = handZ - 0.17 }
      }
      oval(x + roll * 0.46, y + 0.93 * short, z + dip, 0.41, 0.39 * short, 0.285, body, coast * 0.22)
      oval(x + roll * 0.74, y + 1.48 * short, z + dip * 1.44, 0.34, 0.35 * short, 0.32, body, -coast * 0.23)
      box(x + roll * 0.45, y + 0.96 * short, z + dip - 0.28, 0.076, 0.33 * short, 0.066,
        color(STONE, INK, 0.35), coast * 0.13, -0.76 + roll)
      box(x + roll * 0.76, y + 1.51 * short, z + dip + 0.21, 0.26, 0.067, 0.19, body, 0, roll)
      var lantern = actor.pips ? color(GOLD, WHITE, actor.light * 0.50) : STONE
      box(lanternX, lanternY, lanternZ, 0.115, 0.148, 0.12, lantern, time / 700, -coast * 0.33)
      box(lanternX, lanternY + 0.17, lanternZ, 0.12, 0.035, 0.12, INK, time / 700)
      var trailFade = ended ? 1 - ease((at - endAt) / 140) : 1
      if (actor.light > 0.22 && quality.particles && trailFade > 0) {
        for (var trail = 1; trail <= Math.min(7, quality.particles); trail++) {
          var taper = (1 - trail / 8) * actor.light * trailFade
          var trailX = lanternX + Math.sin(time / 85 - trail * 0.42) * trail * 0.031
          mesh.box(trailX, lanternY + trail * 0.027, lanternZ - trail * 0.26,
            0.071 * taper, 0.048 * taper, 0.14, color(body, lantern, taper), 0, taper)
        }
      }
      if (actor.tuck > 0.55 && quality.particles && !ended) {
        for (var spray = 1; spray <= 6; spray++) {
          var trailAge = (time / 150 + spray * 0.192) % 1
          box(x + (spray % 2 ? -1 : 1) * (0.20 + trailAge * 0.26), actor.deck + 0.09 + trailAge * 0.18,
            z - trailAge * 0.96, 0.025, 0.018, 0.13 * (1 - trailAge), GOLD, spray)
        }
      }
      if (pose.turn > 0.25) {
        var faceX = x + roll * 0.74, faceZ = z + dip * 1.36
        oval(faceX, y + 1.43 * short, faceZ + 0.253, 0.25, 0.23 * short, 0.093, WHITE)
        box(faceX - 0.08, y + 1.47 * short, faceZ + 0.342, 0.028, 0.046, 0.021, INK)
        box(faceX + 0.08, y + 1.47 * short, faceZ + 0.342, 0.028, 0.046, 0.021, INK)
        box(faceX, y + 1.36 * short, faceZ + 0.345, 0.054, hit ? 0.034 : 0.017, 0.021, INK)
      }
      if (at - actor.landingAt < 150 && quality.particles) {
        var dust = ease((at - actor.landingAt) / 150)
        for (var mote = 0; mote < 6; mote++) {
          var angle = mote * 1.047, ring = 0.27 + dust * 0.65
          mesh.oval(x + Math.cos(angle) * ring, actor.deck + 0.08 + dust * 0.14, z + Math.sin(angle) * ring,
            0.066 * (1 - dust), 0.032, 0.074 * (1 - dust), LIGHT)
        }
      }
      if (actor.armed || at - actor.flareAt < 540) {
        var flare = Math.max(0, 1 - (at - actor.flareAt) / 540)
        var radius = 0.63 + flare * 0.75
        for (var piece = 0; piece < 16; piece++) {
          var bearing = piece * Math.PI / 8
          mesh.box(x + Math.cos(bearing) * radius, actor.deck + 0.16 + flare * 0.28,
            z + Math.sin(bearing) * radius, 0.018, 0.030, radius * 0.195, GOLD, -bearing)
        }
      }
      var glint = at - actor.shield, burst = at - actor.burst
      var brushing = at - actor.brush < 240
      if (glint < 570 || burst < 270 || brushing) {
        var t = glint < 570 ? glint / 570 : burst / 270
        var effect = glint < 570 ? GOLD : brushing ? LIGHT : actor.effect === HIT ? DANGER : actor.effect === 0 ? GOLD : SAFE
        for (var i = 0; i < quality.particles; i++) {
          var a = i * 2.399, r = 0.43 + t * (0.85 + i * 0.055), size = Math.max(0.018, 0.045 * (1 - t))
          mesh.box(x + Math.cos(a) * r, 0.14 + (1 - t) * (0.54 + i * 0.08), z + Math.sin(a) * r, size, size, size, effect, a)
        }
      }
    }

    function display(actor, runner, index, total, time, stopped, reads, seat) {
      var left = index * W / total
      var width = W / total
      var mid = left + width / 2
      var small = total === 2
      var f = 22
      for (var i = 0; i < 3; i++) {
        g.fillStyle = i < actor.pips ? (seat === 0 ? '#ffca67' : '#70dce2') : '#687485'
        var lx = left + 50 + i * 19
        g.fillRect(lx, 33, 11, 15); g.fillRect(lx + 3, 29, 5, 5)
      }
      pill(left + width - 186, 16, 153, actor.streak > 0 && !ended ? 87 : 45, 'rgba(17,24,34,.62)')
      text(actor.score, left + width - 48, 38, f + 6, '#fff8e2', 'right')
      if (!ended && !stopped && reads) text(reads, mid, 436, 24, '#fff1c1', 'center')
      if (!ended && actor.streak > 0) {
        var streakX = left + width - 48
        var expires = clamp((actor.streakLeft || 0) / 3600, 0, 1)
        text(actor.streak + '  ×' + (actor.streak >= 6 ? 3 : actor.streak >= 3 ? 2 : 1), streakX, 70, f, '#ffd585', 'right')
        g.fillStyle = '#40606b'; g.fillRect(streakX - 68, 88, 68, 4)
        g.fillStyle = '#ffd585'; g.fillRect(streakX - 68, 88, 68 * expires, 4)
      }
      if (!ended && time >= [0,16000,34000,52000][stage] && time < [0,16000,34000,52000][stage] + 1450) {
        text(NAMES[stage], mid, 51, 22, '#e5edec', 'center')
      }
      if (!ended && (actor.charge > 0 || actor.armed)) {
        var charge = actor.armed ? 'SHIELDED' : actor.charge === 2 ? 'FLARE READY' : 'SPARK 1 / 2'
        text(actor.armed ? '☀' : actor.charge + ' / 2', left + 50, 67, 22, '#ffd586')
      }

      var arch = runner && runner[9].some(function (row) { return row[7] && row[7] - time <= 1500 && row[7] - time > -240 })
      if (!ended && !stopped && arch && actor.charge === 2 && !actor.armed) {
        pill(mid - 147, 90, 294, 99, 'rgba(17,24,34,.92)')
        g.save()
        g.translate(mid, 119)
        g.scale(1.1, 1.1)
        g.strokeStyle = '#ffdf91'; g.fillStyle = '#ffdf91'; g.lineWidth = 4; g.lineCap = 'round'
        g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fill()
        g.beginPath()
        g.moveTo(0, 27); g.lineTo(0, 12); g.lineTo(-13, 4); g.lineTo(-21, -16)
        g.moveTo(0, 12); g.lineTo(13, 4); g.lineTo(21, -16)
        g.moveTo(-26, -9); g.lineTo(-22, -20); g.lineTo(-12, -15)
        g.moveTo(26, -9); g.lineTo(22, -20); g.lineTo(12, -15)
        g.stroke(); g.restore()
        text('Hold both hands up', mid, 164, 24, '#ffdf91', 'center')
      }
      if (at - actor.verdictAt < 420) {
        var force = Math.max(0, 1 - (at - actor.verdictAt) / 420)
        var vignette = g.createRadialGradient(mid, H / 2, H / 3.5, mid, H / 2, width / 1.5)
        vignette.addColorStop(0, 'rgba(151,45,29,0)')
        vignette.addColorStop(1, 'rgba(151,45,29,' + force.toFixed(2) + ')')
        g.fillStyle = vignette
        g.fillRect(left, 76, width, H - 76)
        if (actor.pips && !(actor.grazeAt >= actor.impact)) text(actor.effect === 4 ? 'SHIELD' : 'HIT', mid, 155, 28, '#ff9b76', 'center')
      }

      if ((ended || actor.ended) && at - endAt > (delivered ? 740 : 300)) {
        var cardIn = 1 - Math.pow(1 - clamp((at - endAt - (delivered ? 740 : 300)) / 260, 0, 1), 3)
        g.save()
        g.globalAlpha = cardIn
        g.translate(0, 23 * (1 - cardIn))
        var one = view.result && view.result.runners && view.result.runners[index]
        var deliveredHere = one && one.delivered
        var score = one ? one.score : actor.score
        var best = Math.max(score, view.eveningBest || 0)
        var goal = Math.ceil((best + 1) / 500) * 500
        var toStorm = Math.round(course(view.pace).places[2]) - 8
        var next = one && one.endedAt < 33500 ? toStorm : view.courseLength || course(view.pace).goal
        var why = root.HafaLanternWorld.whyNot(one)
        var card = deliveredHere && !small ? 232 : mid
        pill(card - 182, 106, 364, 263, 'rgba(17,24,34,.89)')
        text(deliveredHere ? 'Lantern delivered' : one && one.left ? 'Run ended' : why ? 'So close!' : 'Lantern out', card, 134, 27, '#ffd585', 'center')
        text(score.toLocaleString() + ' points', card, 174, 32, '#fff1cd', 'center')
        if (one) text(one.streak + ' best streak  ·  ' + (one.sparks || 0) + ' sparks', card, 220, 22, '#eaf2ee', 'center')
        text('Evening best ' + best.toLocaleString(), card, 253, 22, '#fff1cd', 'center')
        if (why) {
          text(why[0], card, 280, 22, '#ffe197', 'center')
          text(why[1], card, 304, 22, '#ffe197', 'center')
        } else text(deliveredHere ? 'Next  ' + goal.toLocaleString() + ' points'
          : Math.max(1, next - (one ? one.distance : metres)) + ' m to ' + (next === toStorm ? 'the storm' : 'the tower'),
          card, 291, 22, '#ffe197', 'center')
        if (ended) {
          text('Both hands up to run again', card + 13, 334, 21, '#ffffff', 'center')
          var ringX = card - 146, ringY = 340
          g.lineWidth = 3
          g.strokeStyle = '#627883'
          g.beginPath(); g.arc(ringX, ringY, 10, 0, Math.PI * 2); g.stroke()
          if (retryProgress > 0) {
            g.strokeStyle = '#ffdf91'
            g.beginPath(); g.arc(ringX, ringY, 10, -Math.PI / 2, Math.PI * (2 * retryProgress - 0.5)); g.stroke()
          }
        }
        g.restore()
        return
      }
      if (stopped) {
        pill(mid - 157, 205, 314, 75, 'rgba(17,24,34,.9)')
        text('Hold your spot', mid, 244, 28, '#ffffff', 'center')
      } else if (time < 0 || time < 380) {
        text(time < 0 ? Math.ceil(-time / 1000) : 'Go', mid, 214, 76, '#ffd783', 'center')
      } else if (at - actor.brush < 320) {
        text('Close!', mid, 210, 23, '#fff1c1', 'center')
      }
      if (waveWord && time < 35000 && time >= 34000) {
        text('WAVE AHEAD', mid, 132, 31, '#e2f1ff', 'center')
      }
    }

    function paint(picture) {
      if (!valid || mount.hidden) return
      if (emit.clock) emit.clock(picture.ms)
      var frame = play.draw(picture)
      if (isAway) return
      at = frame.at; clock = frame.clock; metres = frame.metres; stage = frame.place
      ended = frame.ended; endAt = frame.endAt; delivered = frame.delivered; waveWord = frame.waveWord; retryProgress = frame.retryProgress
      var title = frame.title, persons = frame.views.length
      g.setTransform(hud.width / W, 0, 0, hud.height / H, 0, 0)
      g.clearRect(0, 0, W, H)
      mesh.reset()
      for (var index = 0; index < persons; index++) {
        var partView = frame.views[index], actor = partView.actor, data = partView.runnerData
        var part = Math.round(canvas.width * index / persons)
        var width = Math.round(canvas.width * (index + 1) / persons) - part
        var distance = partView.distance, animTime = partView.animTime, speed = partView.speed
        visualClock = partView.visualClock
        var camera = partView.camera
        var fade = stage === 0 ? 1 : ease((visualClock - [0,16000,34000,52000][stage]) / 1900)
        var sky = color(SKY[Math.max(0, stage - 1)], SKY[stage], fade)
        var dim = partView.dim
        var wave = partView.wave
        var mood = Math.max(actor.light, wave.flash * 1.85)
        var darkness = Math.max(dim, wave.rise * 0.20)
        mesh.start(part, width, camera, color(color(sky, GOLD, Math.min(0.65, mood * 0.27)), INK, darkness), mood, darkness)
        var boards = data && data[12]
        world(distance, stage, Math.max(0, animTime) / 280, boards, actor.light, partView.wave)
        if (data) track(data[9], distance, visualClock, boards, partView.obstacles, partView.pose)
        for (var light = 0; light < partView.pickups.length; light++) {
          var bead = partView.pickups[light]
          if (bead.collected) continue
          mesh.oval(bead.x, bead.y, bead.z, 0.12, 0.060, 0.16, SAFE)
        }
        hero(actor, partView.seat, animTime, title, partView.pose)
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
          display(actor, data, index, persons, clock, picture.isStill, partView.hud.lesson, partView.seat)
          if (frame.waitCount) {
            var center = (index + 0.5) * W / persons
            pill(center - 126, H / 2 - 34, 252, 68, 'rgba(17,24,34,.89)')
            text(frame.waitCount > 0 ? frame.waitCount : 'Step back in', center, H / 2, 30, '#fff1c1', 'center')
          }
        }
      }
    }

    return {
      isReady: function () { return valid },
      // The video is on the screen. What happens still makes its sounds here, and nothing is painted.
      away: function (yes) {
        isAway = yes
        mount.style.visibility = yes ? 'hidden' : ''
      },
      view: sceneView,
      intent: function (codes, now, ages, goesOn) {
        if (goesOn !== undefined && emit.skip) emit.skip(goesOn) // It may say at once what it sounds like, before the picture that it waited for.
        play.intent(codes, now, ages)
      },
      draw: paint,
      said: function () { return emit.said ? emit.said() : null }, // How its sound went, for the log.
      metrics: function () {
        var result = play.metrics()
        result.tier = step
        result.batch = mesh ? mesh.stats() : [0,0]
        return result
      },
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
