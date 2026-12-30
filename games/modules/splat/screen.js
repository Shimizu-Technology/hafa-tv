/* The TV's part of Splat!: the wall by the beach, the balloons, whoever gets out of their way, and the paint on whoever
 * doesn't. Which balloons, when and who touched one is in rules.mjs and patterns.mjs, and the rest of the picture in
 * games/body/screen.js. Written for an old browser. */
(function (root) {
  'use strict'

  // How a burst ended for somebody, and what's new about one: as in rules.mjs.
  var WAITS = 0
  var DRY = 1
  var SPLAT = 2
  var AWAY = 3
  var LEFT = 4
  var SLIDES = 1
  var GROWS = 2
  var STAR = 3
  var GREAT = 5
  // Which numbers of a place are what.
  var POINTS = 0
  var RUN = 1
  var RISE = 2
  var PAINT = 3
  var KIND = 4
  var WAY = 5
  var OUT = 6
  var DECIDED = 7
  var TOUCHED = 8
  var IS_OUT = 9
  var COMES = 10
  var HELD = 11
  var BALLOONS = 12
  var HELP = 13

  // For whoever can read. The first ones say what to do, and the others what's new.
  var KINDS = { 0: 'Step!', 1: 'Duck!', 2: 'Arms!', 4: 'Lean!', 5: 'One arm!', 6: 'Lean!', 7: 'Squeeze!', 8: 'Find the gap!', 9: 'Low sky!' }
  var TWISTS = ['', 'They slide!', 'They grow!', 'Grab the star?', 'Swap!', 'The big one!']

  var MIDDLE = 480
  var MIDDLES = { 1: [480], 2: [270, 690] }
  var SIZE = 0.82 // The stage is a little smaller here, so there's sky over everybody's head.
  var FLOOR = 540
  var COMES_MS = 650
  var BURST_MS = 620
  var MINT = '#6fffd0'
  var PAINTS = [
    { colour: '#f2486b', light: '#ffa7ba', deep: '#a91d42' },
    { colour: '#ffc21f', light: '#ffe894', deep: '#b87a00' },
    { colour: '#17a99c', light: '#8cebdd', deep: '#076158' },
    { colour: '#8a5cf0', light: '#cfb9ff', deep: '#4a2399' },
    { colour: '#5cbf3a', light: '#c0f0a2', deep: '#2b6f14' },
    { colour: '#ff7f2a', light: '#ffc79a', deep: '#ad4400' },
    { colour: '#2f8ff0', light: '#a9d4ff', deep: '#0c4b8c' }, // These two only take the place of one that somebody is themselves.
    { colour: '#a0673a', light: '#dfb48c', deep: '#5c3413' }
  ]
  var COLOURS = 6
  var ALIKE = [0, 6, 1, 3, 2, 0, 4, 5] // Which paint looks like which of the room's eight colours.
  // Where paint goes on each part, in the order of patterns.mjs: a joint, or halfway between some, how far from there, and how large.
  var SPOTS = [
    [[0], -34, -52, 34], [[1, 2], 12, 30, 50], [[7, 8], -8, -34, 54], [[1, 3], 0, 0, 34], [[2, 4], 0, 0, 34],
    [[5], 0, 0, 33], [[6], 0, 0, 33], [[9], 0, 0, 34], [[10], 0, 0, 34], [[11], 0, 0, 31], [[12], 0, 0, 31]
  ]

  var kit, art, pictures, wall, wallInk, told, photos, seen // `seen`: whose colours there are.

  // --- Drawn once, ahead of time ---

  // `plain`: only for the look of it, pale and without an X, so nobody thinks that it counts.
  function balloonPicture(paint, plain) {
    return kit.drawn(168, 190, function (c) {
      if (plain) c.globalAlpha = 0.4
      c.translate(84, 84)
      art.shape(c, [-15, 92, 0, 74, 15, 92])
      art.inked(c, paint.deep, 6)
      c.beginPath()
      c.moveTo(0, -74)
      c.bezierCurveTo(46, -74, 76, -40, 76, 0)
      c.bezierCurveTo(76, 44, 40, 76, 0, 78)
      c.bezierCurveTo(-40, 76, -76, 44, -76, 0)
      c.bezierCurveTo(-76, -40, -46, -74, 0, -74)
      c.closePath()
      c.save()
      art.inked(c, paint.colour, 8)
      c.clip()
      if (!plain) c.globalAlpha = 0.45
      art.oval(c, 16, 58, 74, 34, -0.3)
      c.fillStyle = paint.deep
      c.fill()
      c.restore()
      c.lineCap = 'round'
      for (var i = plain ? 2 : 0; i < 2; i++) {
        c.lineWidth = i ? 20 : 34
        c.strokeStyle = i ? '#ffffff' : art.INK
        c.beginPath()
        c.moveTo(-27, -25)
        c.lineTo(27, 29)
        c.moveTo(27, -25)
        c.lineTo(-27, 29)
        c.stroke()
      }
      c.lineWidth = 10
      c.strokeStyle = paint.light
      c.beginPath()
      c.arc(0, 0, 60, -Math.PI * 0.94, -Math.PI * 0.66)
      c.stroke()
      art.dot(c, -26, -56, 5, paint.light)
    })
  }

  // The same shapes every time: a round one, a wide one and one that runs.
  function wobbly(c, seed, r) {
    var lobes = 9 + seed % 3
    c.beginPath()
    for (var i = 0; i <= lobes; i++) {
      var a = i * Math.PI * 2 / lobes
      var long = r * (0.86 + 0.24 * (((i % lobes) * 37 + seed * 53) % 10) / 10)
      var before = a - Math.PI / lobes
      if (i === 0) c.moveTo(Math.cos(a) * long, Math.sin(a) * long)
      else c.quadraticCurveTo(Math.cos(before) * r * 0.62, Math.sin(before) * r * 0.62, Math.cos(a) * long, Math.sin(a) * long)
    }
    c.closePath()
  }

  // `isDry`: what's left on the wall, without an edge.
  function splashPicture(paint, seed, isDry) {
    return kit.drawn(200, 230, function (c) {
      c.translate(100, 100)
      for (var pass = isDry ? 1 : 0; pass < 2; pass++) {
        var edge = pass ? 0 : 5
        c.fillStyle = pass ? paint.colour : art.INK
        wobbly(c, seed, 74 + edge)
        c.fill()
        for (var i = 0; i < 3; i++) {
          var x = -34 + i * 32
          var long = 66 + (i * 41 + seed * 29) % 45
          c.lineCap = 'round'
          c.lineWidth = 13 + edge * 2
          c.strokeStyle = c.fillStyle
          c.beginPath()
          c.moveTo(x, 20)
          c.lineTo(x, long)
          c.stroke()
        }
        for (i = 0; i < 5; i++) {
          var a = i * 1.26 + seed
          art.dot(c, Math.cos(a) * 88, Math.sin(a) * 84, 5 + (i + seed) % 3 * 2 + edge)
        }
      }
      c.globalAlpha = 0.8
      art.oval(c, -24, -30, 20, 9, -0.6)
      c.fillStyle = paint.light
      c.fill()
    })
  }

  // Paint on somebody: small, thick, and it runs down.
  function spotPicture(paint, seed) {
    return kit.drawn(140, 160, function (c) {
      c.translate(70, 64)
      for (var pass = 0; pass < 2; pass++) {
        var edge = pass ? 0 : 6
        c.fillStyle = c.strokeStyle = pass ? paint.colour : art.INK
        wobbly(c, seed, 46 + edge)
        c.fill()
        c.lineCap = 'round'
        c.lineWidth = 14 + edge * 2
        c.beginPath()
        c.moveTo(-22, 10)
        c.lineTo(-22, 56 + seed * 8)
        c.moveTo(20, 10)
        c.lineTo(20, 76 - seed * 9)
        c.stroke()
        art.dot(c, 50, -30 + seed * 14, 8 + edge)
      }
      c.globalAlpha = 0.85
      art.oval(c, -14, -20, 14, 6, -0.6)
      c.fillStyle = paint.light
      c.fill()
    })
  }

  function star(c, x, y, r, fill, edge) {
    var points = []
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + i * Math.PI / 5
      points.push(x + Math.cos(a) * r * (i % 2 ? 0.48 : 1), y + Math.sin(a) * r * (i % 2 ? 0.48 : 1))
    }
    art.shape(c, points)
    if (edge) return art.inked(c, fill, edge)
    c.fillStyle = fill
    c.fill()
  }

  function three(picture, isDry) {
    return PAINTS.map(function (paint) { return [0, 1, 2].map(function (seed) { return picture(paint, seed, isDry) }) })
  }

  // Light behind whoever stands there, so they're easy to see on a wall full of paint.
  function lightPicture() {
    return kit.drawn(200, 200, function (c) {
      var light = c.createRadialGradient(100, 100, 20, 100, 100, 100)
      light.addColorStop(0, 'rgba(255,250,236,0.95)')
      light.addColorStop(0.55, 'rgba(255,250,236,0.72)')
      light.addColorStop(1, 'rgba(255,250,236,0)')
      c.fillStyle = light
      c.fillRect(0, 0, 200, 200)
    })
  }

  function starPicture() {
    return kit.drawn(120, 120, function (c) {
      star(c, 60, 62, 50, '#ffd13b', 8)
      star(c, 60, 62, 24, '#fff1b0')
    })
  }

  function sparkPicture() {
    return kit.drawn(48, 48, function (c) {
      art.shape(c, [24, 2, 30, 18, 46, 24, 30, 30, 24, 46, 18, 30, 2, 24, 18, 18])
      art.inked(c, MINT, 3)
    })
  }

  function frond(c, x, y, long, turn, fill) {
    c.save()
    c.translate(x, y)
    c.rotate(turn)
    c.beginPath()
    c.moveTo(0, 0)
    c.quadraticCurveTo(long * 0.5, -long * 0.34, long, 0)
    c.quadraticCurveTo(long * 0.5, long * 0.12, 0, 0)
    c.closePath()
    c.fillStyle = fill
    c.fill()
    c.restore()
  }

  // The sea and the sun behind a white wall, with sand in front of it. The paint of a round stays on the wall.
  var WALL_TOP = 74
  var WALL_LOW = 478
  function paintWall(c) {
    var sky = c.createLinearGradient(0, 0, 0, WALL_TOP)
    sky.addColorStop(0, '#6fd0ee')
    sky.addColorStop(1, '#c9f0ee')
    c.fillStyle = sky
    c.fillRect(0, 0, 960, WALL_TOP)
    art.dot(c, 214, 44, 42, 'rgba(255,240,170,0.55)')
    art.dot(c, 214, 44, 28, '#fff0a4')
    c.fillStyle = '#2aa6b8'
    c.fillRect(0, 56, 960, 20)
    var plaster = c.createLinearGradient(0, WALL_TOP, 0, WALL_LOW)
    plaster.addColorStop(0, '#fff6e2')
    plaster.addColorStop(1, '#ffe3b8')
    c.fillStyle = plaster
    c.fillRect(0, WALL_TOP, 960, WALL_LOW - WALL_TOP)
    // Blocks, only just to be seen.
    c.fillStyle = 'rgba(196,140,80,0.17)'
    for (var row = 0; row < 7; row++) {
      var y = WALL_TOP + 16 + row * 57
      c.fillRect(0, y, 960, 3)
      for (var x = row % 2 ? 60 : 120; x < 960; x += 120) c.fillRect(x, y, 3, 57)
    }
    c.fillStyle = '#ffffff'
    c.fillRect(0, WALL_TOP - 4, 960, 15)
    c.fillStyle = 'rgba(160,104,52,0.35)'
    c.fillRect(0, WALL_TOP + 11, 960, 4)
    c.fillStyle = '#efc37d'
    c.fillRect(0, WALL_LOW, 960, 540 - WALL_LOW)
    c.fillStyle = 'rgba(150,92,36,0.28)'
    c.fillRect(0, WALL_LOW, 960, 8)
    for (var i = 0; i < 26; i++) art.dot(c, (i * 173 + 40) % 960, WALL_LOW + 20 + (i * 37) % 38, 2 + i % 3, i % 2 ? '#d9a45c' : '#f9dca8')
    for (var side = -1; side <= 1; side += 2) {
      for (i = 0; i < 5; i++) frond(c, side < 0 ? -14 : 974, 58, 128 - i * 8, side < 0 ? -0.75 + i * 0.42 : Math.PI + 0.75 - i * 0.42, i % 2 ? '#2e9c62' : '#1f7d4c')
    }
  }

  function freshWall() {
    paintWall(wallInk)
  }

  // Paint stays inside of the wall.
  function stamp(x, y, r, colour, seed) {
    var picture = pictures.stains[paintFor(colour % COLOURS)][seed % 3]
    wallInk.save()
    wallInk.beginPath()
    wallInk.rect(0, WALL_TOP + 12, 960, WALL_LOW - WALL_TOP - 12)
    wallInk.clip()
    wallInk.translate(x, y)
    wallInk.rotate((seed * 0.7) % 0.6 - 0.3)
    wallInk.globalAlpha = 0.5 // Paler than what's in front of it.
    wallInk.drawImage(picture, -r * 1.25, -r * 1.25, r * 2.5, r * 2.9)
    wallInk.restore()
  }

  // --- The stage, a little smaller ---

  function shiftOf(count) { return count === 2 ? 430 : 480 }
  function onto(g, count) {
    g.translate(shiftOf(count), FLOOR)
    g.scale(SIZE, SIZE)
    g.translate(-MIDDLE, -FLOOR)
  }
  function screenX(x, count) { return shiftOf(count) + (x - MIDDLE) * SIZE }
  function screenY(y) { return FLOOR + (y - FLOOR) * SIZE }

  // Nobody gets paint in their own colour: one wouldn't see it.
  function paintFor(colour) {
    var own = seen.map(function (slot) { return ALIKE[slot % ALIKE.length] })
    if (own.indexOf(colour) < 0) return colour
    return own.indexOf(COLOURS) < 0 ? COLOURS : COLOURS + 1
  }

  function balloonsOf(lane) {
    var list = []
    for (var i = 0; i < lane[BALLOONS].length; i += 4) list.push(lane[BALLOONS].slice(i, i + 3).concat(paintFor(lane[BALLOONS][i + 3])))
    return list
  }

  function smooth(t) { t = art.clamp(t, 0, 1); return t * t * (3 - 2 * t) }

  // Where a balloon is, `t` from 0 when it's first seen to 1 at zero. It floats in, and then some slide or grow.
  function whereIs(one, n, lane, t, ms) {
    var x = one[0]
    var y = one[1]
    var r = one[2]
    if (kit.still) return [x, y, r]
    if (lane[COMES] === SLIDES) x = x * art.mix(-1, 1, smooth((t - 0.34) / 0.26))
    if (lane[COMES] === GROWS) r *= art.mix(0.42, 1, smooth(t * 1.02))
    var come = smooth(ms / COMES_MS - n * 0.05)
    return [x + (1 - come) * (x < 0 ? -190 : 190), y + (1 - come) * (n % 2 ? 230 : -260), r]
  }

  // --- Whoever stands there ---

  function lower(points, by) {
    return points.map(function (at) { return at && [at[0], at[1] + by] })
  }

  function drawPaint(g, points, paint) {
    for (var i = 0; i < paint.length; i += 2) {
      var spot = SPOTS[paint[i]]
      var from = spot[0].map(function (joint) { return points[joint] })
      if (from.indexOf(null) >= 0 || from.indexOf(undefined) >= 0) continue
      var x = (from[0][0] + from[from.length - 1][0]) / 2 + spot[1]
      var y = (from[0][1] + from[from.length - 1][1]) / 2 + spot[2]
      var size = spot[3] / 46
      g.drawImage(pictures.spots[paintFor(paint[i + 1])][paint[i] % 3], x - 70 * size, y - 64 * size, 140 * size, 160 * size)
    }
  }

  function drawFigure(g, slot, points, face, paint) {
    art.drawPuppet(g, slot, points, { face: face })
    drawPaint(g, points, paint)
  }

  // Where they'd be dry: somebody made of light, for whoever hasn't found out yet.
  function drawHelp(g, list, middle, at) {
    var LIMBS = [[1, 2], [1, 7], [2, 8], [7, 8], [1, 3], [3, 5], [2, 4], [4, 6], [7, 9], [9, 11], [8, 10], [10, 12]]
    function x(i) { return list[i * 2] - 400 + middle }
    function y(i) { return list[i * 2 + 1] }
    g.save()
    g.globalAlpha = kit.still ? 0.6 : 0.5 + 0.18 * Math.sin(at / 200)
    g.lineCap = g.lineJoin = 'round'
    for (var pass = 0; pass < 2; pass++) {
      g.lineWidth = pass ? 20 : 30
      g.strokeStyle = g.fillStyle = pass ? '#c8fff0' : '#0e8f77'
      g.beginPath()
      LIMBS.forEach(function (bone) {
        if (list[bone[0] * 2 + 1] < 0 || list[bone[1] * 2 + 1] < 0) return
        g.moveTo(x(bone[0]), y(bone[0]))
        g.lineTo(x(bone[1]), y(bone[1]))
      })
      g.stroke()
      art.dot(g, x(0), y(0), pass ? 38 : 43)
    }
    g.restore()
  }

  // In front of them: here goes the head, and here the hands.
  function drawHelpRings(g, list, middle, at) {
    ;[0, 5, 6].forEach(function (joint) {
      if (list[joint * 2 + 1] < 0) return
      var beat = kit.still ? 0 : Math.sin(at / 160) * 3
      for (var pass = 0; pass < 2; pass++) {
        g.lineWidth = pass ? 6 : 12
        g.strokeStyle = pass ? MINT : art.INK
        g.beginPath()
        g.arc(middle + list[joint * 2] - 400, list[joint * 2 + 1], (joint ? 24 : 48) + beat, 0, Math.PI * 2)
        g.stroke()
      }
    })
  }

  // --- The balloons ---

  function drawBalloon(g, x, y, r, colour, turn, wide, high, plain) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.scale(r / 78 * wide, r / 78 * high)
    g.drawImage((plain ? pictures.plain : pictures.balloons)[colour], -84, -84)
    g.restore()
  }

  function drawBalloons(g, lane, middle, now, show) {
    var ms = now.ms - show[2] * 10
    var long = (show[3] - show[2]) * 10
    var t = art.clamp(ms / long, 0, 1)
    var isLate = ms > long // Zero: they tremble until it's known who touched one.
    balloonsOf(lane).forEach(function (one, n) {
      var here = whereIs(one, n, lane, t, ms)
      var touched = (lane[TOUCHED] >> n) & 1
      var x = middle + here[0]
      var beat = kit.still ? 0 : Math.sin(now.at / (touched ? 55 : 260) + n * 1.7)
      // Where it's going to be, or how large.
      if (lane[COMES] && t < 1) {
        g.save()
        g.globalAlpha = 0.8
        g.lineWidth = 5
        g.strokeStyle = art.INK
        if (g.setLineDash) g.setLineDash([12, 11])
        g.beginPath()
        g.arc(middle + one[0], one[1], one[2], 0, Math.PI * 2)
        g.stroke()
        g.restore()
      }
      var squeeze = isLate && !kit.still ? 0.08 * Math.sin(now.at / 24 + n) : beat * (touched ? 0.05 : 0.02)
      drawBalloon(g, x + (isLate && !kit.still ? Math.sin(now.at / 19 + n) * 3 : 0), here[1] + (touched || isLate ? 0 : beat * 4), here[2], one[3], beat * 0.05, 1 + squeeze, 1 - squeeze)
      if (ms < COMES_MS * 0.8) return
      // The ring closes until zero.
      g.lineWidth = touched ? 9 : 6
      g.strokeStyle = touched ? '#ff3b30' : '#ffffff'
      g.beginPath()
      g.arc(middle + one[0], one[1], one[2] + 3 + (1 - t) * 40, 0, Math.PI * 2)
      g.stroke()
      g.lineWidth = 2
      g.strokeStyle = art.INK
      g.beginPath()
      g.arc(middle + one[0], one[1], one[2] + 3 + (1 - t) * 40 + (touched ? 5.5 : 4), 0, Math.PI * 2)
      g.stroke()
    })
  }

  function drawStar(g, lane, middle, now, show) {
    var at = lane[HELD]
    if (at.length === 0) return
    var ms = now.ms - show[2] * 10
    var grow = kit.still ? 1 : smooth(ms / 400)
    var held = lane[OUT] !== WAITS
    if (held && !at[2]) return
    var age = held ? now.ms - lane[DECIDED] * 10 : 0
    if (age > 900) return
    var size = 88 * grow * (1 + (kit.still ? 0 : 0.07 * Math.sin(now.at / 150))) * (held ? 1 + age / 900 : 1)
    g.save()
    g.globalAlpha = held ? 1 - age / 900 : 1
    g.translate(middle + at[0], at[1] - age * 0.08)
    if (!kit.still) g.rotate(Math.sin(now.at / 400) * 0.18)
    g.drawImage(pictures.star, -size / 2, -size / 2, size, size)
    g.restore()
  }

  // They burst: a splash as large as the balloon was, and drops that fly and fall.
  function drawBurst(g, lane, middle, age, now) {
    if (age > BURST_MS) return
    var t = age / BURST_MS
    var grow = kit.still ? 1 : Math.min(1, 0.35 + age / 110)
    balloonsOf(lane).forEach(function (one, n) {
      var r = one[2]
      g.globalAlpha = kit.still ? 1 - t : 1 - smooth((t - 0.45) / 0.55)
      g.drawImage(pictures.splashes[one[3]][n % 3], middle + one[0] - r * 1.45 * grow, one[1] - r * 1.45 * grow, r * 2.9 * grow, r * 3.3 * grow)
      if (kit.still) return
      g.fillStyle = PAINTS[one[3]].colour
      g.beginPath()
      for (var i = 0; i < 6; i++) {
        var a = i * 1.05 + n * 0.8
        var far = r * (0.8 + t * (1.2 + (i * 7 + n) % 5 * 0.24))
        var x = middle + one[0] + Math.cos(a) * far
        var y = one[1] + Math.sin(a) * far + t * t * 210
        var size = (11 - i) * (1 - t * 0.6)
        g.moveTo(x + size, y)
        g.arc(x, y, size, 0, Math.PI * 2)
      }
      g.fill()
      g.lineWidth = 3
      g.strokeStyle = art.INK
      g.stroke()
    })
    g.globalAlpha = 1
  }

  // Nobody knows who touched one, or nobody was there: up and away.
  function drawAway(g, lane, middle, age, now) {
    if (age > 1300) return
    balloonsOf(lane).forEach(function (one, n) {
      drawBalloon(g, middle + one[0] + (kit.still ? 0 : Math.sin(now.at / 170 + n) * 12), one[1] - age * age / 2300, one[2], one[3], 0, 1, 1)
    })
  }

  // --- The words ---

  function wayBack(g, x, way, at) {
    g.save()
    g.translate(x + (kit.still ? 0 : Math.sin(at / 150) * 9) * way, 300)
    g.scale(way * 1.15, 1.15)
    art.shape(g, [-60, -20, 10, -20, 10, -52, 66, 0, 10, 52, 10, 20, -60, 20])
    art.inked(g, '#ffd13b', 8)
    g.restore()
  }

  // Under everybody's feet, how it went.
  function drawWord(g, lane, x, now) {
    var age = now.ms - lane[DECIDED] * 10
    var out = lane[OUT]
    if (out === LEFT) { kit.write('Come back!', x, 505, 44, '#ffd23f'); return }
    if (out !== DRY && out !== SPLAT) return
    var grow = kit.still ? 1 : 1 + 0.5 * Math.max(0, 1 - age / 130)
    if (out === SPLAT) kit.write('SPLAT!', x, 498, 66, PAINTS[paintFor(lane[BALLOONS][3])].light, null, grow)
    else if (lane[RUN] > 0 && lane[RUN] % 3 === 0) kit.write(lane[RUN] + ' in a row!', x, 501, 56, '#ffd23f', null, grow)
    else kit.write(lane[HELD][2] ? 'Star! +2' : 'Dry! +1', x, 501, 56, lane[HELD][2] ? '#ffd23f' : MINT, null, grow)
  }

  function drawCount(g, show, now, count) {
    var left = show[3] * 10 - now.ms
    var unit = Math.min(1000, (show[3] - show[2]) * 10 * 0.31)
    if (left <= 0) return
    var n = Math.ceil(left / unit)
    if (n <= 3) {
      var part = n - left / unit
      // Where no balloon ever is: beside somebody alone, and between two.
      return kit.write(String(n), count === 2 ? shiftOf(2) : 120, count === 2 ? 98 : 220, count === 2 ? 82 : 130, '#ffd13b', null, kit.still ? 1 : 1 + 0.4 * Math.max(0, 1 - part * 5))
    }
    var words = wordsFor(show)
    if (words) kit.fit(words, count === 2 ? shiftOf(2) : MIDDLE, 98, 58, 440, show[1] === STAR ? '#ffd23f' : '#ffffff')
  }

  function wordsFor(show) {
    if (show[1]) return TWISTS[show[1]]
    var kinds = show.slice(4).filter(function (lane) { return lane.length > KIND }).map(function (lane) { return lane[KIND] })
    return kinds.length > 0 && kinds.every(function (kind) { return kind === kinds[0] }) ? KINDS[kinds[0]] || '' : ''
  }
  function countOf(show, ms) {
    var left = show[3] * 10 - ms
    return Math.max(0, Math.ceil(left / Math.min(1000, (show[3] - show[2]) * 10 * 0.31)))
  }

  function drawScore(g, bodies, people) {
    var sum = 0
    bodies.forEach(function (body) { sum += body[POINTS] })
    g.drawImage(pictures.drop, 20, 14, 62, 62)
    kit.write(String(sum), 98, 46, 62, '#ffffff', 'left')
    if (people.length < 2) return
    bodies.forEach(function (body, i) {
      var x = 34 + i * 92
      art.dot(g, x, 104, 15, art.INK)
      art.dot(g, x, 104, 11, art.PAINTS[people[i].slot].colour)
      kit.write(String(body[POINTS]), x + 20, 104, 34, '#ffffff', 'left')
    })
  }

  function dropPicture() {
    return kit.drawn(124, 124, function (c) {
      c.beginPath()
      c.moveTo(62, 8)
      c.bezierCurveTo(74, 34, 104, 54, 104, 80)
      c.bezierCurveTo(104, 104, 84, 118, 62, 118)
      c.bezierCurveTo(40, 118, 20, 104, 20, 80)
      c.bezierCurveTo(20, 54, 50, 34, 62, 8)
      c.closePath()
      art.inked(c, '#ffffff', 10)
      c.lineWidth = 12
      c.strokeStyle = '#17a99c'
      c.beginPath()
      c.moveTo(40, 78)
      c.lineTo(56, 95)
      c.lineTo(86, 62)
      c.stroke()
    })
  }

  // --- The photos on the string ---

  var CAPTIONS = ['Dry!', 'Splat!', 'On the head!', 'Got the star!', 'Work of art!'] // As in rules.mjs.
  // A digit for each part of the body, of 7: as in rules.mjs.
  function paintOf(number) {
    var list = []
    for (var part = 0; number > 0; part++) {
      if (number % (COLOURS + 1)) list.push(part, number % (COLOURS + 1) - 1)
      number = Math.floor(number / (COLOURS + 1))
    }
    return list
  }

  function photoPicture(shot, n, slot) {
    var isDry = shot[1] === 0 || shot[1] === 3
    return kit.drawn(260, 330, function (c) {
      c.fillStyle = art.INK
      c.fillRect(0, 0, 260, 330)
      c.fillStyle = '#ffffff'
      c.fillRect(7, 7, 246, 316)
      c.save()
      c.beginPath()
      c.rect(20, 20, 220, 246)
      c.clip()
      c.drawImage(wall, 40 + n * 107 % 600, 120, 280, 313, 20, 20, 220, 246)
      c.fillStyle = 'rgba(255,250,236,0.5)'
      c.fillRect(20, 20, 220, 246)
      var points = shot[4].map(function (at) { return at < 0 ? null : [Math.floor(at / 100) * 8 - 400, at % 100 * 8] })
      var x = (points[1] && points[2] ? (points[1][0] + points[2][0]) / 2 : 0) * 0.75 // Nearly in the middle, and one still sees where they went.
      c.translate(130, 262)
      c.scale(0.51, 0.51)
      c.translate(-x, -530)
      drawFigure(c, slot, points, isDry ? 'happy' : 'dizzy', paintOf(shot[3]))
      c.restore()
      if (isDry) c.drawImage(shot[1] === 3 ? pictures.star : pictures.spark, 188, 214, 58, 58)
      else c.drawImage(pictures.splashes[paintFor(shot[2])][0], 176, 196, 74, 85)
      c.fillStyle = art.INK
      c.font = '900 34px "Helvetica Neue", Helvetica, Arial, sans-serif'
      c.textAlign = 'center'
      c.fillText(CAPTIONS[shot[1]], 130, 307)
    })
  }

  function string(g, x1, x2, y) {
    g.lineCap = 'round'
    for (var i = 0; i < 2; i++) {
      g.lineWidth = i ? 4 : 9
      g.strokeStyle = i ? '#ffffff' : art.INK
      g.beginPath()
      g.moveTo(x1, y)
      g.quadraticCurveTo((x1 + x2) / 2, y + 34, x2, y)
      g.stroke()
    }
  }

  function hang(g, photo, x, y, wide, at, n) {
    var age = at - photo.at
    var drop = kit.still ? 1 : Math.min(1, age / 260)
    g.save()
    g.translate(x, y)
    g.rotate(((n * 37) % 7 - 3) * 0.012 + (kit.still ? 0 : Math.sin(at / 700 + n) * 0.025 + Math.max(0, 1 - age / 900) * Math.sin(age / 90) * 0.16))
    g.globalAlpha = drop
    g.drawImage(photo.picture, -wide / 2, 4 - (1 - drop) * 60, wide, wide * 330 / 260)
    g.globalAlpha = 1
    g.fillStyle = art.INK
    g.fillRect(-7, -10, 14, 28)
    g.fillStyle = '#ffd13b'
    g.fillRect(-4, -7, 8, 22)
    g.restore()
  }

  function drawPhotos(g, now, show) {
    var count = show[1]
    string(g, -10, 970, 158)
    var each = Math.min(230, 930 / Math.max(1, count))
    for (var n = 0; n < count; n++) {
      if (!photos[n]) continue
      var x = MIDDLE + (n - (count - 1) / 2) * each
      hang(g, photos[n], x, 158 + 17 * (1 - Math.pow((x - MIDDLE) / 490, 2)), each - 14, now.at, n)
    }
    kit.write('Look at you!', MIDDLE, 100, 62, '#ffd23f')
    now.people.forEach(function (one, i) {
      if (!one.points || !show[3][i]) return
      g.save()
      g.translate(now.people.length === 2 ? 330 + i * 300 : MIDDLE, FLOOR)
      g.scale(0.4, 0.4)
      g.translate(-MIDDLES[now.people.length][i], -FLOOR)
      drawFigure(g, one.slot, lower(one.points, show[3][i][RISE]), 'happy', paintOf(show[3][i][PAINT]))
      g.restore()
    })
    drawScore(g, show[3], now.people)
  }

  // --- The round ---

  function drawLane(g, one, lane, show, now, middle) {
    var hasBalloons = lane.length > KIND
    var out = hasBalloons ? lane[OUT] : WAITS
    var age = out === WAITS ? 0 : now.ms - lane[DECIDED] * 10
    var left = show[3] * 10 - now.ms
    if (one.points && one.points[7] && one.points[1]) g.drawImage(pictures.light, one.points[1][0] - 180, 40, 420, 540)
    if (hasBalloons) {
      if (out === WAITS) drawBalloons(g, lane, middle, now, show)
      if (out === AWAY || out === LEFT) drawAway(g, lane, middle, age, now)
      if (out === WAITS && lane[HELP].length > 0) drawHelp(g, lane[HELP], middle, now.at)
      if (out === DRY) drawBurst(g, lane, middle, age, now)
    }
    if (one.points) {
      var points = lower(one.points, lane[RISE])
      var face = out === SPLAT ? 'dizzy' : out === WAITS && hasBalloons && lane[TOUCHED] && left < 1300 ? 'wow' : 'happy'
      g.save()
      if (out === SPLAT && !kit.still && age < 170) {
        var flat = 0.2 * (1 - age / 170)
        g.translate(middle, 530)
        g.scale(1 + flat, 1 - flat)
        g.translate(-middle, -530)
      }
      drawFigure(g, one.slot, points, face, paintOf(lane[PAINT]))
      g.restore()
      if (out === DRY && age < 900 && points[1] && points[2]) {
        var x = (points[1][0] + points[2][0]) / 2
        var y = (points[1][1] + points[2][1]) / 2 + 50
        for (var i = 0; i < 8; i++) {
          var a = i * Math.PI / 4 + 0.3
          var far = kit.still ? 150 : 110 + 80 * smooth(age / 600)
          var size = 44 * (kit.still ? 1 : 1 - smooth((age - 350) / 550))
          g.drawImage(pictures.spark, x + Math.cos(a) * far - size / 2, y + Math.sin(a) * far * 1.25 - size / 2, size, size)
        }
      }
    }
    if (!hasBalloons) return
    if (out === WAITS && lane[HELP].length > 0) drawHelpRings(g, lane[HELP], middle, now.at)
    if (out === SPLAT) drawBurst(g, lane, middle, age, now) // Over them: that's what it is.
    drawStar(g, lane, middle, now, show)
    if (lane[IS_OUT] && out === WAITS || out === LEFT) wayBack(g, middle, one.side > 0 ? -1 : 1, now.at)
  }

  // Far away there are more of them for the great one: small, pale and without an X, because they don't count.
  function drawSky(g, show, now, count) {
    if (show[1] !== GREAT || show[0] < 0) return
    var ms = now.ms - show[2] * 10
    var gone = Math.max(0, now.ms - show[3] * 10 - 250)
    var come = kit.still ? 1 : smooth(ms / 1100)
    var free = count === 2 ? [890, 930] : [36, 128, 216, 744, 836, 926]
    for (var i = 0; i < free.length * 3; i++) {
      var x = free[i % free.length]
      var y = 200 + Math.floor(i / free.length) * 112 + (i % 2) * 52
      if (count === 1 && x < 180 && y < 330) continue // There's the 3, 2, 1.
      drawBalloon(g, x, y - (1 - come) * 420 - gone * gone / 1800, 24 + i * 7 % 3 * 4, paintFor(i * 5 % COLOURS), kit.still ? 0 : Math.sin(now.at / 300 + i) * 0.08, 1, 1, true)
    }
  }

  function draw(g, now) {
    var show = now.newest
    var count = now.people.length
    g.drawImage(wall, 0, 0)
    if (show[0] === -2) return drawPhotos(g, now, show)
    drawSky(g, show, now, count)
    var lanes = show.slice(4)
    g.save()
    onto(g, count)
    now.people.forEach(function (one, i) {
      if (lanes[i]) drawLane(g, one, lanes[i], show, now, MIDDLES[count][i])
    })
    g.restore()
    drawScore(g, lanes, now.people)
    if (show[0] < 0) return
    drawCount(g, show, now, count)
    lanes.forEach(function (lane, i) {
      if (lane.length > KIND && lane[OUT] !== WAITS) drawWord(g, lane, screenX(MIDDLES[count][i], count), now)
    })
  }

  // --- What happens once: sounds, and paint that stays on the wall ---

  function paintBurst(lane, i, count, n) {
    balloonsOf(lane).forEach(function (one, k) {
      stamp(screenX(MIDDLES[count][i] + one[0], count), screenY(one[1]), one[2] * SIZE, lane[BALLOONS][k * 4 + 3], n + k + i)
    })
    // And some of it flies further, so that the whole wall gets its share.
    for (var k = 0; k < 2; k++) stamp((n * 283 + k * 487 + i * 191 + 60) % 940, 130 + (n * 97 + k * 151 + i * 60) % 310, 30 + (n * 7 + k * 11) % 20, lane[BALLOONS][3] + k, n + k)
  }

  function frame(show, how) {
    if (show[0] === -2) return photoFrame(show)
    if (show[0] < 0) {
      // A new round, and not only the moment before its first balloons that a new TV sees.
      if (!told || told.n !== -1) { freshWall(); photos = [] }
      told = { n: -1, outs: [], count: 0 }
      return
    }
    var lanes = show.slice(4)
    var outs = lanes.map(function (lane) { return lane.length > KIND ? lane[OUT] : WAITS })
    if (!told || told.n !== show[0]) {
      if (!told || told.n > show[0]) {
        // In the middle of a round: as much paint as there'd be by now, somewhere.
        freshWall()
        photos = []
        for (var k = 0; k < show[0] * 2; k++) stamp((k * 283 + 60) % 940, 130 + (k * 97) % 310, 40, k, k)
      }
      told = { n: show[0], outs: lanes.map(function () { return WAITS }), count: 9, slid: false }
      kit.sound(show[1] === GREAT ? 'go' : 'pop')
    }
    var n = countOf(show, how.ms)
    if (n < told.count && n <= 3 && n > 0) kit.sound('tick')
    told.count = n
    if (show[1] === SLIDES && !told.slid && how.ms - show[2] * 10 > (show[3] - show[2]) * 10 * 0.34) { told.slid = true; kit.sound('dash') }
    outs.forEach(function (out, i) {
      if (out === told.outs[i]) return
      if (out === DRY || out === SPLAT) paintBurst(lanes[i], i, lanes.length, show[0])
      if (out === SPLAT) kit.sound('splat')
      if (out === DRY) {
        kit.sound('blop')
        kit.sound(lanes[i][RUN] % 3 === 0 ? 'win' : lanes[i][HELD][2] ? 'gold' : 'good')
      }
      if (out === AWAY || out === LEFT) kit.sound('hop')
    })
    told.outs = outs
  }

  function photoFrame(show) {
    if (!told || told.n !== -2) {
      if (!told) freshWall()
      photos = []
      told = { n: -2, outs: [], count: 0 }
    }
    // Usually one more than before. For a TV that has just joined, all there are.
    var isNew = false
    show[4].forEach(function (shot, n) {
      if (photos[n]) return
      isNew = true
      photos[n] = { at: performance.now(), picture: photoPicture(shot, n, seen[shot[0]] || 0) }
    })
    if (isNew) kit.sound(photos.length === show[1] ? 'win' : 'pop')
  }

  // --- Behind everything, and the first picture ---

  function back(g, at) {
    g.drawImage(wall, 0, 0)
    if (!at || photos.length === 0 || !photos[0]) return
    // In the rest the two funniest stay up, where there's room beside whoever stands there.
    var both = seen.length > 1
    var places = both ? [[560, 40], [694, 40]] : [[848, 208], [848, 372]]
    if (both) string(g, 500, 775, 26)
    places.forEach(function (place, n) {
      if (photos[n]) hang(g, photos[n], place[0], place[1], 122, at, n)
    })
  }

  // Twice the same balloon: once they step out of the way, and once they don't.
  var TURN_MS = 3900
  function demo(g, ms, view) {
    var turn = kit.still ? 0 : Math.floor(ms / TURN_MS) % 2
    var t = kit.still ? 2650 : ms % TURN_MS
    var zero = 2500
    var paint = turn ? 5 : 2
    seen = view.slots.slice(0, 1)
    var goes = turn ? 0 : smooth((t - 1100) / 600)
    g.drawImage(wall, 0, 0)
    g.save()
    onto(g, 1)
    var points = art.standIn({ x: MIDDLE - goes * 130 })
    var lane = [0, 0, 0, [], 0, -1, 0, 0, 0, 0, 0, [], [84, 205, 66, paint, 88, 345, 54, paint], []]
    var now = { ms: t, at: ms }
    var show = [0, 0, 0, zero / 10]
    if (t < zero) drawBalloons(g, lane, MIDDLE, now, show)
    if (t >= zero && !turn) drawBurst(g, lane, MIDDLE, t - zero, now)
    if (turn && t >= zero && t < zero + 170 && !kit.still) {
      g.translate(MIDDLE, 530)
      g.scale(1.18, 0.82)
      g.translate(-MIDDLE, -530)
    }
    drawFigure(g, view.slots[0], points, turn && t >= zero ? 'dizzy' : turn && t > 1700 ? 'wow' : 'happy', turn && t >= zero ? [1, paint, 0, paint, 6, paint] : [])
    if (turn && t >= zero) drawBurst(g, lane, MIDDLE, t - zero, now)
    g.restore()
    if (t < zero) {
      var n = Math.ceil((zero - t) / 700)
      if (n <= 3) kit.write(String(n), 170, 250, 120, '#ffd13b')
    } else if (turn) kit.write('SPLAT!', 200, 260, 88, PAINTS[paintFor(paint)].light)
    else kit.write('Dry!', 170, 260, 88, MINT)
    kit.write('Don\u2019t get splatted!', MIDDLE, 52, 60, '#ffffff')
  }

  root.HafaBody.add('splat', {
    title: 'Dodge the balloons',
    mount: function (tools) {
      kit = tools
      art = kit.art
      photos = []
      seen = []
      told = null
      pictures = {
        balloons: PAINTS.map(function (paint) { return balloonPicture(paint, false) }),
        plain: PAINTS.map(function (paint) { return balloonPicture(paint, true) }),
        splashes: three(splashPicture), stains: three(splashPicture, true), spots: three(spotPicture),
        light: lightPicture(), star: starPicture(), spark: sparkPicture(), drop: dropPicture()
      }
      wall = kit.drawn(960, 540, function (c) { wallInk = c })
      freshWall()
    },
    unmount: function () { pictures = wall = wallInk = photos = seen = told = kit = art = null },
    begin: function () { told = null },
    back: back,
    demo: demo,
    frame: frame,
    draw: function (g, now) {
      seen = now.people.map(function (one) { return one.slot })
      draw(g, now)
    }
  })
}(typeof window !== 'undefined' ? window : this))
