/* The TV's part of Plug the Leaks: the inside of a glass-bottomed boat, the water that squirts in and bends around whatever
 * holds it back, the small crabs with their hammers, and the boat that sails home with everything they put in its holes.
 * Where the holes are and what counts is in rules.mjs, and the rest of the picture in games/body/screen.js. Written for an
 * old browser. */
(function (root) {
  'use strict'

  // As in rules.mjs and poses.mjs.
  var DRIPS = 1, SAWFISH = 2, OCTOPUS = 3, WAVE = 4, FINAL = 5, HOME = 6
  var WARNS = 1, OPEN = 2, SHUT = 3
  var STATE = 1, KIND = 2, WAY = 3, BY = 4, OPENS = 5, SHUT_AT = 6, DONE = 7, BOTH = 8, HOLES = 9, EACH = 5
  var LANES = 4 // Where the places begin in `show`.
  var NAMES = ['', '', '', '', '', 'Hooray!', 'Airplane!', 'Disco!', 'Chicken!', 'Karate!', 'Flamingo!', 'Peekaboo!', 'Starfish!', 'Surfer!', 'Windmill!', 'Lighthouse!', 'Robot!', 'Lookout!']
  var CHAPTERS = ['', 'Drip, drip!', 'Sawfish!', 'Octopus!', 'Big wave!', 'Hold it!', '']
  var HOLDERS = [0, 3, 4, 5, 6, 9, 10, 11, 12] // The joints that can hold a hole.
  var MIDDLES = { 1: [480], 2: [270, 690] }
  var MIDDLE = 480
  // The figures are a little smaller than the stage has them, so there's a wall over their heads. Everything on the wall goes with them.
  var SIZE = 0.86
  var FLOOR = 532
  var TAU = Math.PI * 2
  var FOAM = '#f4fdff'
  var LIGHT = '#a9ebff'
  var WATER = '#38b6ea'
  var DEEP = '#0e6fa8'
  var MINT = '#6fffd0'
  var GOLD = '#ffd23f'

  var kit, art, INK, pictures, walls, state

  function mix(a, b, t) { return a + (b - a) * t }
  function clamp(n, low, high) { return Math.max(low, Math.min(high, n)) }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t) }
  function wobble(n) { return Math.abs(Math.sin(n * 127.1) * 43758.5) % 1 } // The same number gives the same one.
  function toX(x) { return MIDDLE + (x - MIDDLE) * SIZE }
  function toY(y) { return FLOOR - (FLOOR - y) * SIZE }
  function line(c, points, width, colour) {
    c.lineCap = c.lineJoin = 'round'
    c.beginPath()
    c.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.lineWidth = width
    c.strokeStyle = colour
    c.stroke()
  }
  function blob(c, x, y, rx, ry, fill, ink, turn) {
    art.oval(c, x, y, rx, ry, turn)
    c.fillStyle = fill
    c.fill()
    if (ink) { c.lineWidth = ink; c.strokeStyle = INK; c.stroke() }
  }

  // ---------------------------------------------------------------- drawn once: the boat

  function coral(c, x, y, size, colour, kind) {
    c.save()
    c.translate(x, y)
    c.scale(size, size)
    c.lineCap = 'round'
    if (kind === 0) {
      c.strokeStyle = colour
      for (var i = -2; i <= 2; i++) {
        c.lineWidth = 9
        c.beginPath()
        c.moveTo(i * 4, 0)
        c.quadraticCurveTo(i * 6, -24, i * 14, -44 + Math.abs(i) * 7)
        c.stroke()
        art.dot(c, i * 14, -44 + Math.abs(i) * 7, 7, colour)
      }
    } else if (kind === 1) {
      art.dot(c, 0, -14, 26, colour)
      art.dot(c, -20, -6, 17, colour)
      art.dot(c, 21, -5, 18, colour)
      c.fillStyle = 'rgba(255,255,255,0.35)'
      for (var d = 0; d < 9; d++) art.dot(c, -24 + d * 6.4, -10 - (d * 7) % 19, 2.6)
    } else {
      c.strokeStyle = colour
      c.lineWidth = 7
      for (var w = -1; w <= 1; w++) {
        c.beginPath()
        c.moveTo(w * 11, 0)
        c.bezierCurveTo(w * 11 + 12, -18, w * 11 - 12, -34, w * 13, -56)
        c.stroke()
      }
    }
    c.restore()
  }

  function reef(c, x, y, wide, high, dark) {
    var sea = c.createLinearGradient(0, y, 0, y + high)
    sea.addColorStop(0, dark ? '#1c5f8d' : '#6fe0ea')
    sea.addColorStop(1, dark ? '#0b2f59' : '#1b8fc0')
    c.fillStyle = sea
    c.fillRect(x, y, wide, high)
  }

  // A brass ring with the reef behind it.
  function porthole(c, x, y, r, dark, n) {
    c.save()
    c.beginPath()
    c.arc(x, y, r, 0, TAU)
    c.clip()
    reef(c, x - r, y - r, r * 2, r * 2, dark)
    c.globalAlpha = 0.25
    c.fillStyle = '#ffffff'
    art.shape(c, [x - r * 0.3, y - r, x + r * 0.1, y - r, x - r * 0.4, y + r, x - r, y + r])
    c.fill()
    c.globalAlpha = 1
    coral(c, x - r * 0.45, y + r * 1.02, r / 62, dark ? '#6b4a8c' : '#ff8f7a', n % 3)
    coral(c, x + r * 0.4, y + r * 1.08, r / 74, dark ? '#4a5f9c' : '#ffd06b', (n + 1) % 3)
    c.restore()
    c.beginPath()
    c.arc(x, y, r + 5, 0, TAU)
    c.lineWidth = 24
    c.strokeStyle = INK
    c.stroke()
    c.lineWidth = 15
    c.strokeStyle = '#e9b04a'
    c.stroke()
    c.beginPath()
    c.arc(x, y, r + 7, Math.PI * 1.05, Math.PI * 1.6)
    c.lineWidth = 4
    c.strokeStyle = '#fff0b8'
    c.stroke()
    for (var i = 0; i < 6; i++) art.dot(c, x + Math.cos(i * TAU / 6 + 0.3) * (r + 5), y + Math.sin(i * TAU / 6 + 0.3) * (r + 5), 3.4, '#8a5a17')
  }

  var PORTHOLES = { 1: [[128, 300, 58], [838, 352, 58]], 2: [[480, 236, 50], [52, 330, 30], [908, 330, 30]] }

  function buildWall(count, dark) {
    return kit.drawn(1000, 580, function (c) {
      c.translate(20, 20)
      var planks = dark ? ['#8a5a3d', '#7d5038'] : ['#d99a58', '#cd8c4b']
      var row = 0
      for (var y = -20; y < 500; y += 52, row++) {
        c.fillStyle = planks[row % 2]
        c.fillRect(-20, y, 1000, 52)
        c.fillStyle = dark ? 'rgba(255,220,170,0.08)' : 'rgba(255,238,196,0.32)'
        c.fillRect(-20, y + 3, 1000, 5)
        c.fillStyle = dark ? '#51301f' : '#9b6130'
        c.fillRect(-20, y + 48, 1000, 4)
        c.strokeStyle = dark ? 'rgba(60,30,16,0.35)' : 'rgba(150,90,40,0.33)'
        c.lineWidth = 2
        for (var k = 0; k < 7; k++) {
          var x = (k * 157 + row * 83) % 980
          c.beginPath()
          c.moveTo(x, y + 18 + (k * 11) % 20)
          c.quadraticCurveTo(x + 40, y + 12 + (k * 11) % 20, x + 74 + k * 6, y + 19 + (k * 11) % 20)
          c.stroke()
        }
        c.fillStyle = dark ? '#51301f' : '#9b6130'
        c.fillRect((row * 317 + 130) % 940, y + 4, 4, 44)
      }
      // Ribs, further apart than anybody stands.
      ;(count === 1 ? [12, 948] : [8, 480, 952]).forEach(function (at) {
        c.fillStyle = INK
        c.fillRect(at - 21, -20, 42, 530)
        c.fillStyle = dark ? '#6b3f28' : '#b06f38'
        c.fillRect(at - 16, -20, 32, 530)
        c.fillStyle = dark ? 'rgba(255,220,170,0.12)' : 'rgba(255,232,180,0.45)'
        c.fillRect(at - 12, -20, 7, 530)
        for (var n = 0; n < 6; n++) art.dot(c, at + 4, 30 + n * 88, 4.5, dark ? '#3c2415' : '#7d4a20')
      })
      PORTHOLES[count].forEach(function (at, n) { porthole(c, at[0], at[1], at[2], dark, n) })
      // The rim, and the sky over it.
      var sky = c.createLinearGradient(0, -20, 0, 64)
      sky.addColorStop(0, dark ? '#39456b' : '#8fe3f7')
      sky.addColorStop(1, dark ? '#6f7ba0' : '#e4fbf3')
      c.fillStyle = sky
      c.fillRect(-20, -20, 1000, 80)
      c.fillStyle = INK
      c.fillRect(-20, 54, 1000, 28)
      c.fillStyle = dark ? '#a8542f' : '#ee7550'
      c.fillRect(-20, 59, 1000, 18)
      c.fillStyle = 'rgba(255,255,255,0.35)'
      c.fillRect(-20, 61, 1000, 5)
      // The bottom is glass, and there's the reef.
      c.fillStyle = INK
      c.fillRect(-20, 484, 1000, 100)
      c.fillStyle = dark ? '#a8542f' : '#ee7550'
      c.fillRect(-20, 488, 1000, 9)
      reef(c, -20, 502, 1000, 60, dark)
      c.save()
      c.beginPath()
      c.rect(-20, 502, 1000, 60)
      c.clip()
      for (var q = 0; q < 17; q++) coral(c, q * 61 + 8, 572 + (q * 13) % 16, 0.75 + (q % 3) * 0.17, (dark ? ['#6b4a8c', '#4a5f9c', '#8c4a6b'] : ['#ff8f7a', '#ffd06b', '#f27fb2', '#7fe0a4'])[q % (dark ? 3 : 4)], q % 3)
      c.restore()
      c.fillStyle = 'rgba(255,255,255,0.3)'
      for (var s = 0; s < 5; s++) { art.shape(c, [s * 214 + 40, 502, s * 214 + 74, 502, s * 214 + 50, 560, s * 214 + 16, 560]); c.fill() }
      ;[160, 320, 480, 640, 800].forEach(function (at) { c.fillStyle = INK; c.fillRect(at - 5, 498, 10, 64) })
      // A little darker towards the edges, so that one looks at whoever stands there.
      var shade = c.createRadialGradient(480, 300, 260, 480, 300, 640)
      shade.addColorStop(0, 'rgba(40,16,6,0)')
      shade.addColorStop(1, 'rgba(40,16,6,0.42)')
      c.fillStyle = shade
      c.fillRect(-20, 82, 1000, 402)
    })
  }

  // ---------------------------------------------------------------- drawn once: what the crabs put in

  var THINGS = [
    function (c) { // A rubber duck.
      blob(c, -4, 12, 30, 21, '#ffd52e', 6)
      art.dot(c, 14, -14, 19, INK)
      art.dot(c, 14, -14, 14.5, '#ffd52e')
      art.shape(c, [28, -16, 44, -10, 28, -4])
      art.inked(c, '#ff8b2e', 5)
      art.dot(c, 17, -18, 4, INK)
      c.beginPath(); c.moveTo(-18, 8); c.quadraticCurveTo(-6, 24, 8, 8); c.lineWidth = 5; c.strokeStyle = '#c98f10'; c.stroke()
    },
    function (c) { // A flip-flop.
      c.rotate(0.5)
      blob(c, 0, 0, 20, 36, '#f4589f', 6)
      blob(c, 0, 0, 12, 27, '#ff9fc9')
      line(c, [0, -20, -13, 2], 7, INK); line(c, [0, -20, 13, 2], 7, INK)
      line(c, [0, -20, -13, 2], 3.5, '#ffffff'); line(c, [0, -20, 13, 2], 3.5, '#ffffff')
    },
    function (c) { // A carrot, the point first.
      ;[-14, 0, 14].forEach(function (x) { line(c, [x * 0.3, -14, x, -38], 13, INK) })
      ;[-14, 0, 14].forEach(function (x) { line(c, [x * 0.3, -14, x, -38], 6.5, '#35b56e') })
      c.beginPath(); c.moveTo(-22, -14); c.quadraticCurveTo(0, -26, 22, -14); c.quadraticCurveTo(14, 20, 0, 38); c.quadraticCurveTo(-14, 20, -22, -14); c.closePath()
      art.inked(c, '#ff8b2e', 6)
      line(c, [-13, -2, 0, 0], 4, '#c95c12'); line(c, [12, 10, 2, 12], 4, '#c95c12')
    },
    function (c) { // A doughnut.
      art.dot(c, 0, 0, 34, INK); art.dot(c, 0, 0, 28.5, '#e0a050'); blob(c, 0, -2, 25, 23, '#ff8fbf')
      ;[[-15, -10, '#ffffff'], [2, -19, '#ffd23f'], [17, -6, '#6fffd0'], [-17, 8, '#ffd23f'], [12, 13, '#ffffff'], [-3, 17, '#2a9df4']].forEach(function (s) { art.dot(c, s[0], s[1], 3.6, s[2]) })
      art.dot(c, 0, 0, 11, INK); art.dot(c, 0, 0, 7, '#8a4b22')
    },
    function (c) { // A sock with stripes.
      c.beginPath(); c.moveTo(-16, -34); c.lineTo(14, -34); c.lineTo(14, 4); c.quadraticCurveTo(38, 8, 36, 22); c.quadraticCurveTo(34, 34, 14, 32); c.quadraticCurveTo(-16, 32, -16, 8); c.closePath()
      art.inked(c, '#fff3dd', 6)
      c.save(); c.clip(); c.fillStyle = '#e8455f'; c.fillRect(-18, -30, 34, 9); c.fillRect(-18, -13, 34, 9); c.fillRect(-18, 4, 34, 9); art.dot(c, 34, 24, 13); c.restore()
    },
    function (c) { // A pineapple.
      for (var i = -2; i <= 2; i++) line(c, [i * 3, -12, i * 9, -38 + Math.abs(i) * 5], 12, INK)
      for (i = -2; i <= 2; i++) line(c, [i * 3, -12, i * 9, -38 + Math.abs(i) * 5], 6, '#35b56e')
      blob(c, 0, 12, 23, 27, '#ffc22e', 6)
      for (i = -1; i <= 1; i++) { line(c, [i * 13 - 9, 28, i * 13 + 9, -4], 3, '#c17e12'); line(c, [i * 13 + 9, 28, i * 13 - 9, -4], 3, '#c17e12') }
    },
    function (c) { // A banana.
      c.beginPath(); c.moveTo(-30, -20); c.quadraticCurveTo(-18, 30, 32, 12); c.quadraticCurveTo(38, 22, 28, 28); c.quadraticCurveTo(-34, 46, -40, -16); c.closePath()
      art.inked(c, '#ffe04a', 6)
      c.beginPath(); c.moveTo(-31, -8); c.quadraticCurveTo(-18, 30, 26, 21); c.lineWidth = 3.5; c.strokeStyle = '#c9a010'; c.stroke()
      art.dot(c, -35, -20, 6, INK)
    },
    function (c) { // Ice cream.
      art.shape(c, [-20, -2, 20, -2, 0, 40]); art.inked(c, '#e2a75c', 6)
      line(c, [-9, 4, 6, 26], 3, '#a8672a'); line(c, [9, 4, -6, 26], 3, '#a8672a')
      art.dot(c, 0, -14, 25, INK); art.dot(c, 0, -14, 19.5, '#8fe8dc'); art.dot(c, -7, -20, 5, '#ffffff')
      art.dot(c, 2, -37, 8, INK); art.dot(c, 2, -37, 4.5, '#e8455f')
    },
    function (c) { // A cactus in its pot.
      line(c, [0, 14, 0, -26], 30, INK); line(c, [-24, -12, -24, 0, 0, 2], 19, INK); line(c, [22, -20, 22, -6, 0, -4], 19, INK)
      line(c, [0, 14, 0, -26], 19, '#3fbf73'); line(c, [-24, -12, -24, 0, 0, 2], 9, '#3fbf73'); line(c, [22, -20, 22, -6, 0, -4], 9, '#3fbf73')
      art.shape(c, [-20, 12, 20, 12, 14, 38, -14, 38]); art.inked(c, '#e0703c', 6)
      art.dot(c, 0, -30, 6, '#ff8fbf')
    },
    function (c) { // A teapot.
      c.beginPath(); c.arc(-28, 4, 12, 0, TAU); c.lineWidth = 14; c.strokeStyle = INK; c.stroke(); c.lineWidth = 6; c.strokeStyle = '#2a9df4'; c.stroke()
      line(c, [22, 12, 40, -14], 19, INK); line(c, [22, 12, 40, -14], 9, '#2a9df4')
      blob(c, 0, 8, 28, 24, '#2a9df4', 6)
      blob(c, 0, -15, 16, 6, '#a4d8ff', 5); art.dot(c, 0, -26, 7, INK); art.dot(c, 0, -26, 3.5, '#ffd23f')
      blob(c, -8, 2, 8, 5, '#a4d8ff', 0, -0.5)
    },
    function (c) { // A rubber boot.
      c.beginPath(); c.moveTo(-18, -36); c.lineTo(12, -36); c.lineTo(12, 6); c.quadraticCurveTo(36, 8, 36, 30); c.lineTo(-18, 30); c.closePath()
      art.inked(c, '#ff5f4a', 6)
      line(c, [-16, 30, 34, 30], 11, INK); line(c, [-15, 30, 33, 30], 4.5, '#ffffff'); line(c, [-15, -26, 9, -26], 5, '#ffb3a6')
    },
    function (c) { // A hot dog.
      c.rotate(-0.5)
      blob(c, 0, 0, 38, 21, '#e8b06a', 6); line(c, [-34, 0, 34, 0], 23, INK); line(c, [-34, 0, 34, 0], 13, '#d9502f')
      line(c, [-26, -3, -17, 4, -8, -4, 1, 4, 10, -4, 19, 4, 27, -2], 4.5, GOLD)
    },
    function (c) { // A beach ball.
      art.dot(c, 0, 0, 33, INK); art.dot(c, 0, 0, 27.5, '#ffffff')
      c.save(); c.beginPath(); c.arc(0, 0, 27.5, 0, TAU); c.clip()
      ;['#e8455f', '#ffd23f', '#2a9df4'].forEach(function (colour, i) { c.beginPath(); c.moveTo(-6, -8); c.arc(-6, -8, 60, i * TAU / 3, i * TAU / 3 + TAU / 6); c.closePath(); c.fillStyle = colour; c.fill() })
      c.restore(); art.dot(c, -6, -8, 5, '#ffffff')
    },
    function (c) { // A trumpet, the wide end first.
      line(c, [-36, -16, 18, -16], 15, INK); art.shape(c, [10, -22, 38, -38, 38, 6, 10, -10]); art.inked(c, GOLD, 6)
      c.beginPath(); c.arc(-6, 3, 17, 0, TAU); c.lineWidth = 15; c.strokeStyle = INK; c.stroke(); c.lineWidth = 6.5; c.strokeStyle = GOLD; c.stroke()
      line(c, [-36, -16, 16, -16], 6.5, GOLD); [-14, -4, 6].forEach(function (x) { line(c, [x, -20, x, -30], 8, INK); line(c, [x, -22, x, -29], 3.5, '#ffffff') })
    }
  ]

  function buildThing(paint, isOut) {
    return kit.drawn(200, 200, function (c) {
      c.translate(100, 100)
      c.scale(2, 2)
      // Stuck in the wood, a little shade under it.
      if (!isOut) blob(c, 2, 8, 37, 34, 'rgba(50,22,8,0.45)')
      paint(c)
    })
  }

  // ---------------------------------------------------------------- drawn once: who's there

  function buildCrab(arm) {
    return kit.drawn(200, 200, function (c) {
      c.translate(100, 100)
      c.scale(2, 2)
      if (arm) { // The claw with its hammer. It turns around 0, 0.
        line(c, [0, 0, 6, -20], 14, INK); line(c, [0, 0, 6, -20], 7, '#ff7a55')
        line(c, [-6, -26, 26, -26], 10, INK); line(c, [-6, -26, 26, -26], 5, '#c98a4b')
        c.fillStyle = INK; c.fillRect(17, -42, 20, 31)
        c.fillStyle = '#c9d6de'; c.fillRect(21, -38, 12, 23)
        art.dot(c, 5, -25, 9, INK); art.dot(c, 5, -25, 5.5, '#ff7a55')
        return
      }
      for (var side = -1; side <= 1; side += 2) for (var i = 0; i < 3; i++) line(c, [side * 14, 12, side * (26 + i * 3), 14 + i * 5, side * (25 + i * 5), 25 + i * 3], 5.5, INK)
      line(c, [-9, -8, -10, -24], 8, INK); line(c, [9, -8, 10, -24], 8, INK)
      blob(c, 0, 7, 27, 19, '#ff7a55', 6)
      blob(c, -7, -1, 11, 4, '#ffb59a')
      art.dot(c, -10, -25, 10, INK); art.dot(c, 10, -25, 10, INK); art.dot(c, -10, -25, 6.5, '#ffffff'); art.dot(c, 10, -25, 6.5, '#ffffff')
      art.dot(c, -9, -24, 3.4, INK); art.dot(c, 11, -24, 3.4, INK)
      c.beginPath(); c.arc(0, 8, 8, 0.2, Math.PI - 0.2); c.lineWidth = 4; c.strokeStyle = INK; c.stroke()
      // A yellow helmet.
      c.beginPath(); c.arc(0, -8, 15, Math.PI, 0); c.closePath(); art.inked(c, GOLD, 4.5)
      line(c, [-19, -8, 19, -8], 5, INK)
    })
  }

  function buildSawfish() {
    return kit.drawn(520, 200, function (c) {
      c.translate(20, 100)
      c.scale(1.7, 1.7)
      // Its saw is to the right.
      art.shape(c, [40, -30, 74, -56, 78, -22]); art.inked(c, '#7c93b5', 5)
      art.shape(c, [4, 0, -8, -30, 26, -10, 26, 10, -8, 30]); art.inked(c, '#7c93b5', 5)
      c.beginPath(); c.moveTo(14, 0); c.quadraticCurveTo(70, -46, 146, -20); c.quadraticCurveTo(176, 0, 146, 18); c.quadraticCurveTo(70, 40, 14, 0); c.closePath()
      art.inked(c, '#8fa8c9', 5)
      c.beginPath(); c.moveTo(24, 5); c.quadraticCurveTo(80, 30, 150, 14); c.quadraticCurveTo(80, 44, 24, 5); c.fillStyle = '#eef6ff'; c.fill()
      saw(c, 154, -1, 112, 9)
      art.dot(c, 132, -11, 11, INK); art.dot(c, 132, -11, 7.5, '#ffffff'); art.dot(c, 135, -10, 4, INK)
      line(c, [122, -25, 142, -20], 5, INK)
      c.beginPath(); c.arc(146, 3, 9, 0.4, 2.3); c.lineWidth = 4; c.stroke()
    })
  }

  function saw(c, x, y, long, high) {
    c.beginPath()
    c.moveTo(x, y - high)
    for (var i = 0; i < 6; i++) { c.lineTo(x + long * (i + 0.35) / 6, y - high); c.lineTo(x + long * (i + 0.6) / 6, y - high - 9); c.lineTo(x + long * (i + 0.85) / 6, y - high) }
    c.quadraticCurveTo(x + long + 10, y, x + long * 0.97, y + high)
    for (i = 5; i >= 0; i--) { c.lineTo(x + long * (i + 0.85) / 6, y + high); c.lineTo(x + long * (i + 0.6) / 6, y + high + 9); c.lineTo(x + long * (i + 0.35) / 6, y + high) }
    c.lineTo(x, y + high)
    c.closePath()
    art.inked(c, '#dfe9f1', 4.5)
  }

  function buildSaw() { return kit.drawn(300, 110, function (c) { c.translate(10, 55); c.scale(2, 2); saw(c, 4, 0, 124, 9) }) }

  function buildOctopus(face) {
    return kit.drawn(320, 320, function (c) {
      c.translate(160, 170)
      c.scale(2, 2)
      for (var i = -2; i <= 2; i++) line(c, [i * 13, 30, i * 21, 52, i * 27 + 5, 60], 22, INK)
      for (i = -2; i <= 2; i++) line(c, [i * 13, 30, i * 21, 52, i * 27 + 5, 60], 13, '#9a62e8')
      c.beginPath(); c.moveTo(-38, 26); c.bezierCurveTo(-62, -74, 62, -74, 38, 26); c.quadraticCurveTo(0, 50, -38, 26); c.closePath()
      art.inked(c, '#9a62e8', 6)
      blob(c, -14, -38, 14, 7, '#cda6ff', 0, -0.4)
      ;[-16, 16].forEach(function (x) { art.dot(c, x, -8, 15, INK); art.dot(c, x, -8, 11, '#ffffff'); art.dot(c, x + 2, face === 'sad' ? -4 : -7, 5.6, INK) })
      if (face === 'sad') {
        line(c, [-28, -20, -8, -26], 5, INK); line(c, [28, -20, 8, -26], 5, INK)
        c.beginPath(); c.arc(0, 26, 9, Math.PI * 1.15, Math.PI * 1.85); c.lineWidth = 5; c.strokeStyle = INK; c.stroke()
      } else {
        line(c, [-28, -28, -9, -22], 5, INK); line(c, [28, -28, 9, -22], 5, INK)
        c.beginPath(); c.arc(0, 11, 12, 0.15, Math.PI - 0.15); c.closePath(); art.inked(c, '#5c1f8a', 4.5)
      }
    })
  }

  function buildFish(colour, stripe) {
    return kit.drawn(180, 120, function (c) {
      c.translate(90, 60)
      c.scale(2, 2)
      art.shape(c, [-18, 0, -38, -18, -36, 18]); art.inked(c, stripe, 5)
      blob(c, 4, 0, 27, 18, colour, 5)
      c.save(); art.oval(c, 4, 0, 24, 15); c.clip(); c.fillStyle = stripe; c.fillRect(-10, -20, 7, 40); c.fillRect(4, -20, 7, 40); c.restore()
      art.dot(c, 19, -4, 7, INK); art.dot(c, 19, -4, 4.8, '#ffffff'); art.dot(c, 20, -4, 2.6, INK)
      c.beginPath(); c.arc(27, 5, 5, 1.2, 3.1); c.lineWidth = 3.5; c.strokeStyle = INK; c.stroke()
    })
  }

  // Where water comes in: splinters, and the dark behind them. The last one has no ring: it's a crack that begins.
  function buildHole(n) {
    return kit.drawn(200, 200, function (c) {
      c.translate(100, 100)
      c.scale(2, 2)
      var points = []
      for (var i = 0; i < 18; i++) {
        var a = i * TAU / 18
        var r = i % 2 ? 26 + wobble(n * 31 + i) * 5 : 37 + wobble(n * 17 + i) * 8
        points.push(Math.cos(a) * r, Math.sin(a) * r)
      }
      art.shape(c, points)
      art.inked(c, '#ffe2ae', 5)
      c.fillStyle = '#c48646'
      for (i = 0; i < 9; i++) line(c, [Math.cos(i * 0.7) * 26, Math.sin(i * 0.7) * 26, Math.cos(i * 0.7) * 34, Math.sin(i * 0.7) * 34], 3, '#c48646')
      blob(c, 0, 0, 25, 24, '#0b2a48', 5)
      blob(c, 3, 4, 19, 17, '#12507f')
    })
  }

  // A drop with an outline, and one without for a spray.
  function buildDrop() {
    return kit.drawn(60, 80, function (c) {
      c.beginPath(); c.moveTo(30, 6); c.bezierCurveTo(36, 24, 54, 38, 54, 52); c.bezierCurveTo(54, 66, 42, 74, 30, 74); c.bezierCurveTo(18, 74, 6, 66, 6, 52); c.bezierCurveTo(6, 38, 24, 24, 30, 6); c.closePath()
      art.inked(c, LIGHT, 7)
      blob(c, 21, 54, 5, 9, '#ffffff', 0, 0.3)
    })
  }

  // One splash where a jet lands, 0 to 1.
  function buildSplash() {
    return kit.drawn(200, 100, function (c) {
      c.translate(100, 86)
      c.beginPath(); c.moveTo(-84, 6); c.quadraticCurveTo(-66, -22, -56, -48); c.quadraticCurveTo(-42, -30, -34, -22); c.quadraticCurveTo(-20, -52, -8, -72); c.quadraticCurveTo(4, -40, 18, -24); c.quadraticCurveTo(30, -44, 48, -54); c.quadraticCurveTo(56, -24, 84, 6); c.closePath()
      art.inked(c, FOAM, 7)
      c.beginPath(); c.moveTo(-56, 4); c.quadraticCurveTo(-46, -12, -30, -4); c.quadraticCurveTo(-10, -34, 8, -6); c.quadraticCurveTo(34, -22, 56, 4); c.closePath(); c.fillStyle = LIGHT; c.fill()
    })
  }

  // Which part goes there, for whoever wonders: white on dark, and each has its own shape.
  function buildPart(part) {
    return kit.drawn(88, 88, function (c) {
      c.translate(44, 44)
      c.scale(2, 2)
      art.dot(c, 0, 0, 21, INK); art.dot(c, 0, 0, 17.5, '#ffffff'); art.dot(c, 0, 0, 15, '#17415f')
      c.strokeStyle = c.fillStyle = '#ffffff'
      if (part === 1) { // A hand.
        blob(c, 0, 4, 6.5, 6.5, '#ffffff')
        ;[-5, -1.8, 1.8, 5].forEach(function (x, i) { line(c, [x, 2, x * 1.25, [-6, -9, -9, -6][i]], 3, '#ffffff') })
        line(c, [-5, 5, -10, 0], 3, '#ffffff')
      } else if (part === 2) { // A foot.
        blob(c, -1, 3, 5.5, 9, '#ffffff', 0, 0.15)
        ;[-6, -2.4, 1.2, 4.5].forEach(function (x, i) { art.dot(c, x, -8.6 + i * 0.7, 2 + (i === 3 ? 0.6 : 0), '#ffffff') })
      } else if (part === 5) { // A head.
        art.dot(c, 0, 1, 9.5, '#ffffff'); art.dot(c, -7, -7, 4, '#ffffff'); art.dot(c, 7, -7, 4, '#ffffff')
        art.dot(c, -3.4, 0, 1.7, INK); art.dot(c, 3.4, 0, 1.7, INK); c.beginPath(); c.arc(0, 2.5, 4, 0.3, Math.PI - 0.3); c.lineWidth = 1.7; c.strokeStyle = INK; c.stroke()
      } else { // A knee and an elbow bend.
        line(c, part === 3 ? [-7, -8, 4, 0, -4, 10] : [-9, 7, 2, -6, 9, 6], 6.5, '#ffffff')
        art.dot(c, part === 3 ? 4 : 2, part === 3 ? 0 : -6, 4.6, GOLD)
      }
    })
  }

  function buildSnorkel() {
    return kit.drawn(200, 160, function (c) {
      c.translate(90, 80)
      c.scale(1.4, 1.4)
      line(c, [44, 26, 58, 20, 58, -44], 15, INK); line(c, [44, 26, 58, 20, 58, -44], 8, '#ff7a55')
      line(c, [58, -30, 58, -44], 8, '#ffffff')
      c.beginPath(); c.moveTo(-42, -22); c.lineTo(42, -22); c.quadraticCurveTo(50, -2, 40, 12); c.quadraticCurveTo(22, 22, 9, 8); c.quadraticCurveTo(0, 0, -9, 8); c.quadraticCurveTo(-22, 22, -40, 12); c.quadraticCurveTo(-50, -2, -42, -22); c.closePath()
      c.fillStyle = 'rgba(180,240,255,0.5)'; c.fill()
      c.lineWidth = 12; c.strokeStyle = INK; c.lineJoin = 'round'; c.stroke(); c.lineWidth = 6; c.strokeStyle = '#ffd23f'; c.stroke()
    })
  }

  // ---------------------------------------------------------------- water

  // A jet: a long bent tongue of water with an outline, light in the middle, and streaks that run along it.
  // force: 0 to 1.5. way: -1 to 1, where it goes.
  function jet(g, x, y, way, force, end, at, n) {
    var t = kit.still ? 0 : at / 1000
    var pulse = kit.still ? 1 : 1 + 0.07 * Math.sin(t * 19 + n * 2) + 0.05 * Math.sin(t * 31 + n)
    var out = way * (70 + 60 * force) * pulse
    var up = 34 + 46 * force * pulse
    if (x + out * 1.25 > 925) out = (925 - x) / 1.25
    if (x + out * 1.25 < 35) out = (35 - x) / 1.25
    var endX = x + out * 1.25 + (kit.still ? 0 : Math.sin(t * 7 + n) * 5)
    var topX = x + out * 0.62
    var thick = 13 + 13 * force
    var side = way < 0 ? -1 : 1
    function tongue(wide, shift) {
      g.beginPath()
      g.moveTo(x, y - wide * 0.62)
      g.bezierCurveTo(topX * 0.55 + x * 0.45, y - up - wide * 0.7, endX, y - up * 0.7, endX + side * wide * 0.95, end + shift)
      g.lineTo(endX - side * wide * 0.95, end + shift)
      g.bezierCurveTo(endX - side * wide * 0.7, y - up * 0.1 + wide, topX, y - up + wide * 1.2, x, y + wide * 0.62)
      g.closePath()
    }
    tongue(thick, 0)
    g.lineJoin = 'round'
    g.lineWidth = 9
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = WATER
    g.fill()
    tongue(thick * 0.62, 0)
    g.fillStyle = LIGHT
    g.fill()
    // Streaks: a white dashed line that runs with it.
    g.beginPath()
    g.moveTo(x, y)
    g.bezierCurveTo(topX * 0.55 + x * 0.45, y - up * 0.98, endX - side * 2, y - up * 0.55, endX, end - 6)
    g.lineWidth = thick * 0.42
    g.lineCap = 'round'
    g.strokeStyle = '#ffffff'
    if (g.setLineDash) { g.setLineDash([22, 26]); g.lineDashOffset = kit.still ? 0 : -t * 420 }
    g.stroke()
    if (g.setLineDash) g.setLineDash([])
    // Drops that fly off its back.
    for (var i = 0; i < 4; i++) {
      var p = kit.still ? (i + 0.5) / 4 : (t * 1.5 + i / 4 + n * 0.13) % 1
      var dropX = mix(x, endX + side * (34 + i * 9), p)
      var dropY = y - up * (1.35 + 0.25 * (i % 2)) * 4 * p * (1 - p) + (end - y) * p * p
      var size = 17 * (1 - p * 0.4)
      g.drawImage(pictures.drop, dropX - size / 2, dropY - size * 0.66, size, size * 1.33)
    }
    var wide = (74 + 40 * force) * (kit.still ? 1 : 0.9 + 0.16 * Math.abs(Math.sin(t * 11 + n)))
    g.drawImage(pictures.splash, endX - wide / 2, end - wide * 0.4, wide, wide * 0.5)
  }

  // Held shut: it squirts out all around the hand in thin jets that bend over it and fall. `left`: how much still gets
  // through, 1 to 0. offX, offY: where the hand is from the middle of the hole, so most of it comes out on the other side.
  // away: the side where nobody's face is.
  function fan(g, x, y, r, left, offX, offY, away, at, n) {
    var t = kit.still ? 0.3 : at / 1000
    var tips = []
    var pass, i
    for (i = 0; i < 7; i++) {
      var a = i * TAU / 7 + n * 1.3 + (kit.still ? 0 : Math.sin(t * 5 + n + i) * 0.16)
      var cos = Math.cos(a), sin = Math.sin(a)
      var toOpen = -(cos * offX + sin * offY) / 30
      var long = (16 + 44 * left) * (0.75 + 0.3 * (kit.still ? 0.5 : Math.sin(t * 13 + i * 2.1 + n))) * clamp(1 + 0.5 * cos * away + toOpen, 0.35, 1.8)
      tips.push([x + cos * r, y + sin * r, x + cos * (r + long), y + sin * (r + long) - 16 * left, x + cos * (r + long * 1.35), y + sin * (r + long * 0.8) + 12 + 30 * left])
    }
    g.lineJoin = 'round'
    // Each is wide at the hand and thin at its end.
    for (pass = 0; pass < 2; pass++) {
      g.beginPath()
      tips.forEach(function (p) {
        var dx = p[4] - p[0], dy = p[5] - p[1]
        var far = Math.sqrt(dx * dx + dy * dy) || 1
        var wide = (pass ? 3.6 : 8.5) * (0.6 + 0.4 * left)
        var wx = -dy / far * wide, wy = dx / far * wide
        g.moveTo(p[0] + wx, p[1] + wy)
        g.quadraticCurveTo(p[2] + wx, p[3] + wy, p[4], p[5])
        g.quadraticCurveTo(p[2] - wx, p[3] - wy, p[0] - wx, p[1] - wy)
        g.closePath()
      })
      if (!pass) { g.lineWidth = 8; g.strokeStyle = INK; g.stroke() }
      g.fillStyle = pass ? '#ffffff' : '#7fdcfa'
      g.fill()
    }
    for (i = 0; i < 4; i++) {
      var tip = tips[(i * 2 + n) % 7]
      var go = kit.still ? 0.5 : (t * 2.2 + i * 0.29) % 1
      var size = 17 * (0.6 + 0.4 * left) * (1 - go * 0.5)
      g.drawImage(pictures.drop, tip[4] + (tip[4] - x) * go * 0.35 - size / 2, tip[5] + go * go * 46 - size / 2, size, size * 1.33)
    }
  }

  // A crack from hole to hole: they belong together. Water sweats out of it.
  function crack(g, a, b, share, n) {
    var steps = 7
    var points = [a.x, a.y]
    var dx = b.x - a.x, dy = b.y - a.y
    var long = Math.sqrt(dx * dx + dy * dy) || 1
    for (var i = 1; i <= steps * share; i++) {
      var off = i === steps ? 0 : (wobble(n * 7 + i) - 0.5) * 34 + (i % 2 ? 7 : -7)
      points.push(a.x + dx * i / steps - dy / long * off, a.y + dy * i / steps + dx / long * off)
    }
    if (points.length < 4) return
    line(g, points, 13, INK)
    line(g, points, 5, LIGHT)
  }

  function levelY(water) { return 540 - 300 * water }

  // Everything under it is seen through it. Its top goes up and down, and what fell in swims on it.
  function drawWater(g, water, at) {
    if (water <= 0.012) return
    var top = levelY(water)
    var t = kit.still ? 0 : at / 1000
    function surface(shift) { return top + shift + Math.sin(t * 2.1 + shift) * 3 }
    g.beginPath()
    g.moveTo(-10, 550)
    g.lineTo(-10, surface(0))
    for (var i = 0; i < 8; i++) {
      var x = i * 122.5 - 10
      var way = i % 2 ? 1 : -1
      g.quadraticCurveTo(x + 61, surface(0) + way * (9 + 4 * Math.sin(t * 2.6 + i)), x + 122.5, surface(0))
    }
    g.lineTo(970, 550)
    g.closePath()
    g.fillStyle = 'rgba(38,152,214,0.5)'
    g.fill()
    g.lineWidth = 11
    g.lineJoin = 'round'
    g.strokeStyle = INK
    g.stroke()
    g.lineWidth = 5.5
    g.strokeStyle = FOAM
    g.stroke()
    // Bubbles, slowly up.
    g.fillStyle = 'rgba(255,255,255,0.65)'
    g.beginPath()
    for (i = 0; i < 9; i++) {
      var p = kit.still ? i / 9 : (t * 0.16 + i * 0.37) % 1
      var y = mix(545, top + 14, p)
      var bx = 40 + i * 109 + Math.sin(t * 2 + i) * 7
      g.moveTo(bx + 5, y)
      g.arc(bx, y, 3 + i % 3 * 1.6, 0, TAU)
    }
    g.fill()
  }

  function floats(g, water, at, count) {
    var top = levelY(water)
    var t = kit.still ? 0 : at / 1000
    function bob(picture, x, size, n) {
      g.save()
      g.translate(x + Math.sin(t * 0.5 + n) * 26, top - size * 0.18 + Math.sin(t * 2.1 + n) * 4)
      g.rotate(Math.sin(t * 1.4 + n) * 0.2)
      g.drawImage(picture, -size / 2, -size / 2, size, size)
      g.restore()
    }
    var spots = count === 1 ? [226, 736, 100, 868] : [480, 96, 866, 420]
    if (water > 0.2) bob(pictures.things[0], spots[0], 76, 1)
    if (water > 0.4) bob(pictures.things[1], spots[1], 70, 3)
    if (water > 0.55) bob(pictures.things[3], spots[2], 72, 5)
    if (water > 0.75) bob(pictures.things[9], spots[3], 74, 7)
  }

  // In high water somebody comes by to have a look.
  function visitors(g, water, at) {
    if (water < 0.5) return
    var t = kit.still ? 3.4 : at / 1000
    var top = levelY(water)
    for (var i = 0; i < (water > 0.8 ? 3 : 2); i++) {
      var way = i % 2 ? -1 : 1
      var p = (t * (0.11 + i * 0.02) + i * 0.41) % 1
      var x = way > 0 ? mix(-70, 1030, p) : mix(1030, -70, p)
      var y = Math.min(510, top + [58, 128, 34][i] + Math.sin(t * 3 + i) * 7)
      g.save()
      g.translate(x, y)
      g.scale(way, 1)
      g.drawImage(pictures.fish[i % 2], -45, -30, 90, 60)
      g.restore()
    }
  }

  // ---------------------------------------------------------------- the holes of one place

  function holesOf(lane) {
    var list = []
    for (var i = HOLES; i < lane.length; i += EACH) list.push({ x: toX(lane[i]), y: toY(lane[i + 1]), part: lane[i + 2], thing: lane[i + 3], by: lane[i + 4], sx: lane[i], sy: lane[i + 1] })
    return list
  }

  // Before it opens: what makes it, and where.
  function drawWarning(g, lane, holes, now) {
    var left = lane[OPENS] * 10 - now.ms
    var by = lane[BY]
    var long = by === SAWFISH ? 1500 : by === OCTOPUS ? 1400 : 800
    var t = clamp(1 - left / long, 0, 1)
    if (holes.length > 1 && by !== OCTOPUS) for (var k = 1; k < holes.length; k++) crack(g, holes[k - 1], holes[k], t, k + lane[OPENS])
    holes.forEach(function (hole, n) {
      // A crab does this one by itself: whoever stands there can't.
      if (hole.by === -1) { g.drawImage(pictures.things[hole.thing], hole.x - 36, hole.y - 36, 72, 72); return }
      if (by === SAWFISH) {
        // The saw comes through the wood and goes round. The line that's sawn already is dark, and the rest is dashed.
        var from = -Math.PI / 2
        g.beginPath()
        g.arc(hole.x, hole.y, 25, 0, TAU)
        g.lineWidth = 5
        g.strokeStyle = 'rgba(26,35,50,0.75)'
        if (g.setLineDash) g.setLineDash([7, 8])
        g.stroke()
        if (g.setLineDash) g.setLineDash([])
        g.beginPath()
        g.arc(hole.x, hole.y, 25, from, from + TAU * t)
        g.lineWidth = 9
        g.strokeStyle = INK
        g.stroke()
        var a = from + TAU * t
        var push = kit.still ? 0 : Math.sin(now.at / 38) * 15
        g.save()
        g.translate(hole.x + Math.cos(a) * 25, hole.y + Math.sin(a) * 25)
        g.rotate(a + Math.PI / 2 + 0.5)
        g.drawImage(pictures.saw, -40 + push, -21, 115, 42)
        g.restore()
        for (var d = 0; d < 4; d++) {
          var p = kit.still ? d / 4 : (now.at / 420 + d / 4) % 1
          art.dot(g, hole.x + Math.cos(a) * 25 + (d - 1.5) * 13 * p, hole.y + Math.sin(a) * 25 + p * p * 74, 4.5 * (1 - p * 0.5), '#ffe2ae')
        }
        return
      }
      if (by === OCTOPUS) {
        // What's in there wobbles, more and more: an arm has it.
        g.save()
        g.translate(hole.x, hole.y)
        g.rotate(kit.still ? 0 : Math.sin(now.at / 45) * (0.1 + 0.25 * t))
        g.scale(1 + t * 0.18, 1 + t * 0.18)
        g.drawImage(pictures.things[hole.thing], -40, -40, 80, 80)
        g.restore()
        return
      }
      // It drips, and the wood bulges.
      var grow = smooth(t) * (kit.still ? 1 : 1 + 0.07 * Math.sin(now.at / 40))
      blob(g, hole.x, hole.y, 32 * grow, 30 * grow, 'rgba(70,30,10,0.5)')
      line(g, [hole.x - 20 * grow, hole.y - 9, hole.x - 3, hole.y + 3, hole.x + 4, hole.y - 8, hole.x + 21 * grow, hole.y + 8], 6, INK)
      var fall = kit.still ? 0.4 : (now.at / 380 + n * 0.4) % 1
      g.drawImage(pictures.drop, hole.x - 11, hole.y + fall * fall * 78, 22, 29)
    })
  }

  // Is this over a face? Their noses are in `state.faces`.
  function hitsFace(left, top, right, bottom) {
    return state.faces.some(function (at) { return left < at[0] + 42 && right > at[0] - 42 && top < at[1] + 40 && bottom > at[1] - 34 })
  }

  // The first place that's free, and the one it had for as long as that's free: a face that trembles moves nothing.
  function place(key, list, isFree) {
    var had = state.spots[key]
    if (had !== undefined && isFree(list[had])) return list[had]
    for (var i = 0; i < list.length; i++) if (isFree(list[i])) { state.spots[key] = i; return list[i] }
    return list[had || 0]
  }

  // Which part goes there. It hops over the hole, or beside it: never over the score, the small mirror or a face.
  function badge(g, hole, now, size) {
    var hop = kit.still ? 0 : Math.abs(Math.sin(now.at / 230)) * 6
    var wide = 50 * size
    var out = hole.x < MIDDLE ? -1 : 1
    var spots = [[clamp(hole.x, 233, 757), hole.y - 74], [clamp(hole.x, 233, 757), hole.y - 94], [hole.x + out * 66, hole.y - 25], [hole.x - out * 66, hole.y - 25], [hole.x, hole.y + 30],
      [hole.x - 50, hole.y + 26], [hole.x + 50, hole.y + 26], [hole.x, hole.y + 80]]
    var at = place('badge ' + hole.sx + ' ' + hole.sy, spots, function (spot) {
      var left = spot[0] - wide / 2, right = left + wide, top = spot[1] - 6, bottom = spot[1] + wide
      var isBusy = (left < 206 && top < 142) || (right > 782 && top < 168) || left < 4 || right > 956 || top < 48 || Math.abs(spot[0] - hole.x) > 70
      return !isBusy && !hitsFace(left, top, right, bottom)
    })
    g.drawImage(pictures.parts[hole.part], at[0] - wide / 2, at[1] - hop, wide, wide)
  }

  function ringOf(g, hole, done, r) {
    g.beginPath()
    g.arc(hole.x, hole.y, r, 0, TAU)
    g.lineWidth = 17
    g.strokeStyle = INK
    g.stroke()
    g.lineWidth = 9
    g.strokeStyle = '#ffffff'
    g.stroke()
    if (done <= 0) return
    g.beginPath()
    g.arc(hole.x, hole.y, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(done, 0, 1))
    g.lineWidth = 9
    g.strokeStyle = '#19c98f'
    g.stroke()
  }

  // The crab has what it wants to put in over its head. While all of them are held it drives it in. dirX, dirY: which side
  // of the hole it's on, the outer one, or under it where there's no room.
  function crab(g, hole, thing, dirX, dirY, works, at) {
    var beat = works && !kit.still ? (at / 260) % 1 : 0
    var hit = beat < 0.5 ? smooth(beat * 2) : 1 - smooth(beat * 2 - 1)
    var hop = kit.still ? 0 : Math.abs(Math.sin(at / 230)) * (works ? 2 : 7)
    var size = works ? 58 : 54
    var x = hole.x + dirX * (works ? 98 : 84)
    var y = hole.y + (dirY ? 92 : 18) - hop
    if (works) g.drawImage(pictures.things[thing], hole.x + dirX * (50 - hit * 7) - size / 2, hole.y + (dirY ? 50 - hit * 7 : -4) - size / 2, size, size)
    else g.drawImage(pictures.things[thing], x - size / 2, y - 62 - size / 2, size, size)
    g.save()
    g.translate(x, y)
    g.scale(-(dirX || 1), 1)
    g.drawImage(pictures.crab, -42, -42, 84, 84)
    if (works) {
      g.translate(16, 4)
      g.rotate(dirY ? mix(-1.7, -0.5, hit) : mix(-0.9, 0.75, hit))
      g.drawImage(pictures.claw, -44, -44, 88, 88)
    }
    g.restore()
  }

  // The joint of theirs that's nearest to a hole, on the picture: [x, y, how far].
  function nearest(points, hole) {
    var best = [0, 0, 999]
    if (!points) return best
    for (var k = 0; k < HOLDERS.length; k++) {
      var at = points[HOLDERS[k]]
      if (!at) continue
      var x = toX(at[0]), y = toY(at[1])
      var far = Math.sqrt((x - hole.x) * (x - hole.x) + (y - hole.y) * (y - hole.y))
      if (far < best[2]) best = [x, y, far]
    }
    return best
  }

  function isHeld(hole) { return hole.by !== 0 }

  function drawOpen(g, lane, holes, now, i, count, points, water) {
    var middle = toX(MIDDLES[count][i])
    var age = now.ms - lane[OPENS] * 10
    var some = holes.some(isHeld)
    for (var k = 1; k < holes.length; k++) crack(g, holes[k - 1], holes[k], 1, k + lane[OPENS])
    holes.forEach(function (hole, n) {
      var burst = kit.still ? 1 : Math.min(1, 0.25 + age / 300)
      g.drawImage(pictures.holes[n % 3], hole.x - 47 * burst, hole.y - 47 * burst, 94 * burst, 94 * burst)
      // What the octopus pulled out flies away.
      if (lane[BY] === OCTOPUS && age < 700 && !kit.still) {
        g.save()
        g.translate(hole.x + (hole.x < middle ? -1 : 1) * age * 0.16, hole.y - age * 0.32 + age * age * 0.0009)
        g.rotate(age / 90)
        g.drawImage(pictures.things[hole.thing], -40, -40, 80, 80)
        g.restore()
      }
      if (hole.by === -1) { g.drawImage(pictures.things[hole.thing], hole.x - 36, hole.y - 36, 72, 72); return }
      if (hole.by > 0) return
      // Whatever comes near bends it to the other side, before it's shut.
      var hand = nearest(points, hole)
      var near = clamp((110 - hand[2]) / 70, 0, 1)
      var away = hole.x < middle ? -1 : 1
      if (Math.abs(hole.x - middle) < 24) away = lane[WAY]
      var push = near * clamp((hole.x - hand[0]) / 40, -1, 1)
      var way = clamp(away * (1 - near) + push * 1.5, -1.3, 1.3)
      if (Math.abs(way) < 0.3) way = away * 0.3
      if (hole.x < 90) way = Math.max(way, 0.3)
      if (hole.x > 870) way = Math.min(way, -0.3)
      var force = (some ? 1.15 : 0.8) * burst * (1 - near * 0.25) // One hand on one of them, and it presses harder out of the others.
      var end = Math.max(hole.y + 24, Math.min(524, levelY(water) + 4))
      jet(g, hole.x, hole.y, way, force, end, now.at, n + i * 3)
    })
  }

  // Over whoever stands there: the water around their hands, the ring, and the crab.
  function drawHeld(g, lane, holes, now, i, count, points) {
    var middle = toX(MIDDLES[count][i])
    var done = lane[DONE] / 100
    var works = lane[DONE] > state.done[i] || (state.works[i] && lane[DONE] === state.done[i])
    holes.forEach(function (hole, n) {
      var side = hole.x < middle ? -1 : 1
      if (Math.abs(hole.x - middle) < 24) side = lane[WAY]
      if (hole.x + side * 130 < 0 || hole.x + side * 130 > 960) side = -side
      if (hole.by > 0) {
        var hand = nearest(points, hole)
        var pull = state.pulls[i + '-' + n] || 0
        var x = mix(hand[2] < 80 ? hand[0] : hole.x, hole.x, pull), y = mix(hand[2] < 80 ? hand[1] : hole.y, hole.y, pull)
        var head = hole.by === 1
        fan(g, x, y, head ? 60 : 38, 1 - done * 0.8, x - hole.x, y - hole.y, hole.x < middle ? -1 : 1, now.at, n + i)
        ringOf(g, hole, done, head ? 56 : 34)
      } else if (hole.by === 0) badge(g, hole, now, 1)
      // Between two people there's no room beside a hole, and none beside the small mirror either.
      var isTight = (count === 2 && (hole.x - middle) * (MIDDLE - middle) > 0 && Math.abs(hole.x - middle) > 40) || (hole.x > 690 && hole.y < 230)
      if (hole.by !== -1) crab(g, hole, hole.thing, isTight ? 0 : side, isTight ? 1 : 0, works && hole.by > 0, now.at + n * 90)
    })
  }

  // Shut: it's in, it bounces, and there's the name of what they just looked like.
  function drawShut(g, lane, holes, now) {
    var age = now.ms - lane[SHUT_AT] * 10
    holes.forEach(function (hole, n) {
      var size = kit.still ? 84 : mix(92, 62, smooth((age - 420) / 300)) + 60 * Math.max(0, 1 - age / 160) + Math.sin(age / 45) * 10 * Math.max(0, 1 - age / 500)
      g.drawImage(pictures.things[hole.thing], hole.x - size / 2, hole.y - size / 2, size, size)
      if (hole.by === -1 || age > 620) return
      g.lineWidth = 7
      g.lineCap = 'round'
      g.strokeStyle = GOLD
      g.beginPath()
      for (var k = 0; k < 8; k++) {
        var a = k * TAU / 8 + n
        var r = 52 + (kit.still ? 10 : 46 * smooth(age / 500))
        g.moveTo(hole.x + Math.cos(a) * r, hole.y + Math.sin(a) * r)
        g.lineTo(hole.x + Math.cos(a) * (r + 15), hole.y + Math.sin(a) * (r + 15))
      }
      g.stroke()
    })
  }

  // ---------------------------------------------------------------- the octopus

  function arm(g, from, to, at, n) {
    var bend = kit.still ? 0 : Math.sin(at / 300 + n) * 16
    var midX = (from[0] + to[0]) / 2
    for (var pass = 0; pass < 2; pass++) {
      g.beginPath()
      g.moveTo(from[0], from[1])
      g.bezierCurveTo(from[0] + (to[0] - from[0]) * 0.2, from[1] - 90 + bend, midX + bend, to[1] + 80, to[0], to[1] + 8)
      g.lineCap = 'round'
      g.lineWidth = pass ? 17 : 27
      g.strokeStyle = pass ? '#9a62e8' : INK
      g.stroke()
    }
    // Its tip goes round what it wants.
    g.beginPath()
    g.arc(to[0], to[1], 30, 0.2, Math.PI * 1.25)
    g.lineWidth = 21
    g.strokeStyle = INK
    g.stroke()
    g.lineWidth = 12
    g.strokeStyle = '#9a62e8'
    g.stroke()
  }

  function drawOctopus(g, show, now, count) {
    if (show[0] !== OCTOPUS) return
    var age = now.ms - show[1] * 10
    var come = kit.still ? 1 : smooth(age / 900) * (1 - smooth((now.ms - 58600) / 1000))
    var lanes = show.slice(LANES)
    var x = count === 1 ? (now.people[0].side > 25 ? 120 : 850) : 480
    var y = mix(700, count === 1 ? 420 : 446, come)
    var sad = lanes.some(function (lane) { return lane[STATE] === SHUT && lane[BY] === OCTOPUS })
    lanes.forEach(function (lane, i) {
      if (lane[STATE] !== WARNS || lane[BY] !== OCTOPUS) return
      var t = smooth((1 - (lane[OPENS] * 10 - now.ms) / 1400) * 2.6)
      holesOf(lane).forEach(function (hole, n) { arm(g, [x, y], [mix(x, hole.x, t), mix(y, hole.y, t)], now.at, n + i) })
    })
    var size = 170
    g.drawImage(sad ? pictures.sad : pictures.octopus, x - size / 2, y - size * 0.55 + (kit.still ? 0 : Math.sin(now.at / 260) * 5), size, size)
  }

  // ---------------------------------------------------------------- whoever stands there

  // Their hands go right onto what they hold, as if it sucked them in. games/modules/leaks/poses.mjs says how near is enough.
  function glued(one, lane, i, ms) {
    var points = one.points.slice()
    var isOpen = lane[STATE] === OPEN || lane[STATE] === WARNS
    for (var n = 0; n < 3; n++) {
      var key = i + '-' + n
      var at = HOLES + n * EACH
      var by = isOpen && lane.length > at ? lane[at + 4] : 0
      var pull = state.pulls[key] || 0
      pull = clamp(pull + (by > 0 ? 1 : -1) * ms / 130, 0, 1)
      state.pulls[key] = pull
      if (by > 0) state.glue[key] = [by - 1, lane[at], lane[at + 1]]
      var glue = state.glue[key]
      if (pull === 0 || !glue || !points[glue[0]]) continue
      var from = points[glue[0]]
      var share = glue[0] === 0 ? 0.45 : 0.85
      points[glue[0]] = [mix(from[0], glue[1], smooth(pull) * share), mix(from[1], glue[2], smooth(pull) * share)]
    }
    return points
  }

  // Under whoever sits, and never on a guess: the rules say so when their legs are in the picture (1), or that they were a
  // moment ago (4). Otherwise it's for whoever has none there.
  function stool(g, points, says) {
    if (!points[7] || !points[8] || !(says & 1 || (!(says & 4) && !points[9] && !points[10]))) return
    g.save()
    g.translate((points[7][0] + points[8][0]) / 2, Math.min(FLOOR - 4, (points[7][1] + points[8][1]) / 2 + 128))
    g.scale(1.25, 1)
    ;[-1, 1].forEach(function (side) { art.limb(g, side * 34, -92, side * 40, -46, side * 48, 0, 11, '#e07b3c') })
    art.limb(g, -40, -40, 0, -40, 40, -40, 9, '#e07b3c')
    blob(g, 0, -100, 62, 17, '#ffb35c', 6)
    g.restore()
  }

  function drawOne(g, one, lane, i, now, water, says) {
    if (!one.points) return null
    var points = glued(one, lane, i, now.passed)
    if (points[0] && points[1] && points[2]) state.faces.push([toX(points[0][0]), toY(clamp(points[0][1], (points[1][1] + points[2][1]) / 2 - 110, (points[1][1] + points[2][1]) / 2 - 46))])
    var state_ = lane[STATE]
    var holds = false, open = false
    if (state_ === OPEN) holesOf(lane).forEach(function (hole) { if (hole.by > 0) holds = true; if (hole.by === 0) open = true })
    var face = state_ === SHUT ? 'happy' : holds || (open && now.ms - lane[OPENS] * 10 < 500) ? 'wow' : 'happy'
    g.save()
    onto(g)
    // Against the pressure one trembles a little.
    if (holds && !kit.still) g.translate(Math.sin(now.at / 21) * 1.6, 0)
    stool(g, points, says)
    art.drawPuppet(g, one.slot, points, { face: face })
    if (water > 0.72 && points[0] && points[1] && points[2]) {
      var y = clamp(points[0][1], (points[1][1] + points[2][1]) / 2 - 110, (points[1][1] + points[2][1]) / 2 - 46)
      g.drawImage(pictures.snorkel, points[0][0] - 66, y - 71, 146, 117)
    }
    g.restore()
    return points
  }

  function onto(g) {
    g.translate(MIDDLE, FLOOR)
    g.scale(SIZE, SIZE)
    g.translate(-MIDDLE, -FLOOR)
  }

  // ---------------------------------------------------------------- the round

  // What was in the way of a new hole drops out.
  function drawFalls(g, now) {
    state.falls = state.falls.filter(function (one) { return now.ms - one.ms < 900 && now.ms >= one.ms })
    state.falls.forEach(function (one) {
      var age = now.ms - one.ms
      g.save()
      g.translate(toX(one.x), toY(one.y) - age * 0.25 + age * age * 0.0011)
      g.rotate(kit.still ? 0 : age / 130)
      g.drawImage(pictures.things[one.thing], -31, -31, 62, 62)
      g.restore()
    })
  }

  function drawThings(g, show, now) {
    var busy = {}
    show.slice(LANES).forEach(function (lane) { for (var i = HOLES; i < lane.length; i += EACH) busy[lane[i] + ' ' + lane[i + 1]] = true })
    for (var n = 0; n < state.things.length; n++) {
      var thing = state.things[n]
      if (busy[thing[0] + ' ' + thing[1]]) continue
      g.drawImage(pictures.things[thing[2]], toX(thing[0]) - 31, toY(thing[1]) - 31, 62, 62)
    }
    drawFalls(g, now)
  }

  // Behind the glass: fish, the sawfish, and the wave that comes.
  function drawOutside(g, show, now, count) {
    var t = now.at / 1000
    var chapter = show[0]
    PORTHOLES[count].forEach(function (at, n) {
      g.save()
      g.beginPath()
      g.arc(at[0], at[1], at[2] - 4, 0, TAU)
      g.clip()
      var p = kit.still ? 0.5 : (t * 0.13 + n * 0.37) % 1
      if (chapter === SAWFISH) g.drawImage(pictures.sawfish, mix(at[0] - at[2] * 5.4, at[0] + at[2] * 1.4, p), at[1] - at[2] * 0.75, at[2] * 3.9, at[2] * 1.5)
      else if (chapter >= WAVE) {
        // It fills up from below, higher and higher.
        var high = at[1] + at[2] * (0.4 - 0.7 * clamp((now.ms - 60000) / 11000, 0, 1)) + (kit.still ? 0 : Math.sin(t * 3 + n) * 6)
        g.beginPath()
        g.moveTo(at[0] - at[2], high)
        g.quadraticCurveTo(at[0] - at[2] * 0.4, high - 22, at[0], high)
        g.quadraticCurveTo(at[0] + at[2] * 0.4, high + 20, at[0] + at[2], high - 6)
        g.lineTo(at[0] + at[2], at[1] + at[2])
        g.lineTo(at[0] - at[2], at[1] + at[2])
        g.closePath()
        g.fillStyle = '#0a3f74'
        g.fill()
        g.lineWidth = 9
        g.strokeStyle = FOAM
        g.stroke()
      } else g.drawImage(pictures.fish[n % 2], mix(at[0] - at[2] * 2, at[0] + at[2], p), at[1] - 20 + Math.sin(t * 2 + n) * 6, at[2] * 0.95, at[2] * 0.63)
      g.restore()
    })
    // And one under the glass floor.
    var way = (t * 0.07) % 1
    if (!kit.still) g.drawImage(pictures.fish[1], mix(-60, 980, way), 508, 42, 28)
  }

  function drawScore(g, lanes, people) {
    var sum = lanes.reduce(function (all, lane) { return all + lane[0] }, 0)
    g.drawImage(pictures.score, 12, 8, 186, people.length === 2 ? 128 : 96)
    g.drawImage(pictures.things[0], 22, 16, 68, 68)
    kit.write(String(sum), 104, 54, 64, '#ffffff', 'left')
    if (people.length < 2) return
    people.forEach(function (one, i) {
      art.dot(g, 42 + i * 82, 110, 14, INK)
      art.dot(g, 42 + i * 82, 110, 10, art.PAINTS[one.slot].colour)
      kit.write(String(lanes[i][0]), 60 + i * 82, 111, 30, '#ffffff', 'left')
    })
  }

  // How high a title is: over their heads, higher up when somebody is that near, and else down at their feet.
  function titleAt(text, x, size, isLow) {
    var wide = text.length * size * 0.31
    return place('title ' + text + x, isLow ? [440] : [118, 88, 440], function (y) { return !hitsFace(x - wide, y - size * 0.45, x + wide, y + size * 0.45) })
  }

  function drawWords(g, show, now, count) {
    var age = now.ms - show[1] * 10
    var lanes = show.slice(LANES)
    if (age >= 0 && age < 1900) {
      var grow = kit.still ? 1 : age < 200 ? 0.5 + 0.6 * age / 200 : age < 300 ? 1.1 - (age - 200) / 1000 : 1
      // At the end somebody who sits has a hole over the head, where the words would hide what goes there.
      var isLow = show[0] === FINAL && lanes.some(function (lane) { return NAMES[lane[KIND]] === 'Lighthouse!' })
      kit.write(CHAPTERS[show[0]], MIDDLE, titleAt(CHAPTERS[show[0]], MIDDLE, 76, isLow), 76, show[0] >= WAVE ? '#9fe8ff' : GOLD, null, grow)
      return
    }
    var both = lanes.length === 2 && lanes[0][BOTH] && lanes[1][BOTH] && lanes[0][STATE] !== SHUT
    if (both && show[0] < FINAL && now.ms - Math.max(lanes[0][OPENS], lanes[1][OPENS]) * 10 < 1300) return kit.write('Together!', MIDDLE, titleAt('Together!', MIDDLE, 68), 68, MINT)
    lanes.forEach(function (lane, i) {
      if (lane[STATE] !== SHUT || !NAMES[lane[KIND]]) return
      if (lane.slice(HOLES).some(function (n, k) { return k % EACH === 4 && n === -1 })) return
      var since = now.ms - lane[SHUT_AT] * 10
      var size = kit.still ? 1 : since < 160 ? 0.4 + 0.75 * since / 160 : 1
      if (lanes.length === 2 && lanes[1 - i][STATE] === SHUT && lanes[1 - i][KIND] === lane[KIND] && lane[BOTH]) {
        if (i === 0) kit.write(NAMES[lane[KIND]], MIDDLE, titleAt(NAMES[lane[KIND]], MIDDLE, 76), 76, GOLD, null, size)
        return
      }
      // Two of them fit between the score and the small mirror.
      var x = count === 1 ? MIDDLE : [346, 642][i]
      var high = count === 1 ? 72 : 46
      kit.write(NAMES[lane[KIND]], x, titleAt(NAMES[lane[KIND]], x, high), high, GOLD, null, size)
    })
  }

  function drawRound(g, now) {
    var show = now.newest
    var count = now.people.length
    if (show[0] === HOME) return drawHome(g, now)
    now.passed = Math.min(100, now.at - state.at)
    state.at = now.at
    var water = mix(now.from[2], now.to[2], now.mix) / 100
    if (now.from[0] === HOME || !(water >= 0)) water = show[2] / 100
    var lanes = show.slice(LANES)
    var dark = show[0] >= WAVE
    g.save()
    if (dark && !kit.still) {
      // The boat goes up and down on the great wave.
      var rock = smooth((now.ms - 60000) / 1500) * (show[0] === FINAL ? 1.4 : 1)
      g.translate(MIDDLE, 300)
      g.rotate(Math.sin(now.at / 620) * 0.012 * rock)
      g.translate(-MIDDLE, -300 + Math.sin(now.at / 450) * 4 * rock)
    }
    g.drawImage(walls[(dark ? 'dark' : 'day') + count], -20, -20)
    drawOutside(g, show, now, count)
    drawThings(g, show, now)
    // One crack through both: they need each other.
    if (count === 2 && lanes[0][BOTH] && lanes[1][BOTH] && lanes[0][STATE] !== SHUT && lanes[1][STATE] !== SHUT) {
      var a = holesOf(lanes[0]).sort(function (p, q) { return q.x - p.x })[0]
      var b = holesOf(lanes[1]).sort(function (p, q) { return p.x - q.x })[0]
      crack(g, a, b, 1, 3)
    }
    drawOctopus(g, show, now, count)
    lanes.forEach(function (lane, i) {
      if (lane.length < HOLES) return
      var holes = holesOf(lane)
      if (lane[STATE] === WARNS) drawWarning(g, lane, holes, now)
      if (lane[STATE] === OPEN) drawOpen(g, lane, holes, now, i, count, now.people[i].points, water)
    })
    state.faces = []
    var points = now.people.map(function (one, i) { return drawOne(g, one, lanes[i], i, now, water, show[3][0] >> i) })
    visitors(g, water, now.at)
    drawWater(g, water, now.at)
    floats(g, water, now.at, count)
    lanes.forEach(function (lane, i) {
      if (lane.length < HOLES) return
      var holes = holesOf(lane)
      // Never under water: where the next one is has to be seen.
      if (lane[STATE] === WARNS && lane[BY] !== OCTOPUS) holes.forEach(function (hole) { if (hole.by !== -1) badge(g, hole, now, 1) })
      if (lane[STATE] === OPEN) drawHeld(g, lane, holes, now, i, count, points[i])
      if (lane[STATE] === SHUT) drawShut(g, lane, holes, now)
    })
    g.restore()
    drawScore(g, lanes, now.people)
    drawWords(g, show, now, count)
  }

  // ---------------------------------------------------------------- home: the boat from outside

  function buildHome() {
    return kit.drawn(960, 540, function (c) {
      var sky = c.createLinearGradient(0, 0, 0, 380)
      sky.addColorStop(0, '#ff9a76'); sky.addColorStop(0.6, '#ffd58a'); sky.addColorStop(1, '#fff0c4')
      c.fillStyle = sky
      c.fillRect(0, 0, 960, 400)
      art.dot(c, 700, 300, 92, 'rgba(255,250,214,0.5)')
      art.dot(c, 700, 300, 66, '#fff7cf')
      c.fillStyle = '#c96f77'
      c.beginPath(); c.moveTo(0, 372); c.quadraticCurveTo(120, 262, 260, 340); c.quadraticCurveTo(330, 372, 420, 376); c.lineTo(0, 380); c.closePath(); c.fill()
      var sea = c.createLinearGradient(0, 366, 0, 540)
      sea.addColorStop(0, '#48c3cf'); sea.addColorStop(1, '#0f6c9c')
      c.fillStyle = sea
      c.fillRect(0, 370, 960, 170)
      c.strokeStyle = 'rgba(255,255,255,0.55)'
      c.lineWidth = 4
      c.lineCap = 'round'
      for (var i = 0; i < 16; i++) { c.beginPath(); c.moveTo((i * 197) % 960, 386 + (i * 31) % 40); c.lineTo((i * 197) % 960 + 34 + (i * 13) % 30, 386 + (i * 31) % 40); c.stroke() }
    })
  }

  // 760 wide. What was on the wall inside is at the same place outside, the other way round, and sticks out.
  function buildBoat() {
    return kit.drawn(820, 300, function (c) {
      c.translate(30, 10)
      c.beginPath(); c.moveTo(0, 20); c.quadraticCurveTo(380, 74, 760, 8); c.quadraticCurveTo(736, 190, 640, 236); c.lineTo(116, 236); c.quadraticCurveTo(26, 190, 0, 20); c.closePath()
      art.inked(c, '#e08a4a', 11)
      c.save()
      c.clip()
      c.strokeStyle = '#a85d28'
      c.lineWidth = 4
      for (var i = 1; i < 6; i++) { c.beginPath(); c.moveTo(0, 20 + i * 40); c.quadraticCurveTo(380, 70 + i * 37, 760, 10 + i * 40); c.stroke() }
      c.fillStyle = '#ee5a4a'
      c.beginPath(); c.moveTo(0, 20); c.quadraticCurveTo(380, 74, 760, 8); c.lineTo(760, 38); c.quadraticCurveTo(380, 104, 0, 50); c.closePath(); c.fill()
      c.fillStyle = 'rgba(80,30,10,0.25)'
      c.fillRect(0, 176, 760, 80)
      c.restore()
      c.beginPath(); c.moveTo(0, 20); c.quadraticCurveTo(380, 74, 760, 8); c.lineWidth = 11; c.strokeStyle = INK; c.stroke()
    })
  }

  function drawBoat(g, x, y, turn, at, people) {
    var t = kit.still ? 0 : at / 1000
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    // The mast and its flags.
    line(g, [0, -70, 0, -306], 17, INK)
    line(g, [0, -70, 0, -306], 8, '#b5743c')
    line(g, [-352, -118, 0, -300, 352, -126], 6, INK)
    for (var i = 0; i < 12; i++) {
      var side = i < 6 ? -1 : 1
      var p = (i % 6 + 0.7) / 6
      var fx = side * p * 352, fy = mix(-300, -122, p)
      art.shape(g, [fx - 13, fy - 6 * side * -1, fx + 13, fy + 6 * side, fx + Math.sin(t * 5 + i) * 5, fy + 32])
      art.inked(g, ['#ffd23f', '#6fffd0', '#ff8fbf', '#a9ebff'][i % 4], 4)
    }
    // The crew, as they stand now.
    people.forEach(function (one, n) {
      g.save()
      var middle = MIDDLES[people.length][n]
      g.translate(people.length === 1 ? -150 : n ? 170 : -170, -58)
      g.scale(0.72, 0.72)
      g.translate(-middle, -372) // Behind the rail from the hips down.
      art.drawPuppet(g, one.slot, one.points || art.standIn({ x: middle, right: [middle + 90, 90 + Math.sin(t * 9) * 22] }), { face: 'happy' })
      g.restore()
    })
    // Two of the crabs come along on the rail.
    ;[-300, 306].forEach(function (cx, n) { g.drawImage(pictures.crab, cx - 32, -168 + Math.abs(Math.sin(t * 6 + n)) * -9, 64, 64) })
    g.drawImage(pictures.boat, -410, -116)
    // Everything that keeps the water out.
    state.things.forEach(function (thing, n) {
      var tx = clamp((MIDDLE - toX(thing[0])) * 0.88, -300, 300)
      var ty = clamp(-34 + (toY(thing[1]) - 180) * 0.42, -34, 82)
      g.save()
      g.translate(tx, ty)
      g.rotate((kit.still ? 0 : Math.sin(t * 4 + n * 1.7) * 0.1) + (n % 5 - 2) * 0.13)
      g.drawImage(pictures.stuck[thing[2]], -33, -33, 66, 66)
      g.restore()
    })
    g.restore()
  }

  function seaInFront(g, at) {
    var t = kit.still ? 0 : at / 1000
    g.beginPath()
    g.moveTo(-10, 550)
    g.lineTo(-10, 476)
    for (var i = 0; i < 8; i++) g.quadraticCurveTo(i * 122.5 + 51, 476 + (i % 2 ? 15 : -15) * Math.cos(t * 1.7), i * 122.5 + 112.5, 476)
    g.lineTo(970, 550)
    g.closePath()
    g.fillStyle = '#1a86b4'
    g.fill()
    g.lineWidth = 6
    g.strokeStyle = FOAM
    g.stroke()
  }

  function drawHome(g, now) {
    var show = now.newest
    var age = Math.max(0, now.ms - show[1] * 10)
    var t = kit.still ? 0 : now.at / 1000
    var x = kit.still ? MIDDLE : mix(-420, MIDDLE, 1 - Math.pow(1 - clamp(age / 1900, 0, 1), 3)) + Math.max(0, age - 1900) * 0.006
    g.drawImage(pictures.home, 0, 0)
    drawBoat(g, x, 428 + Math.sin(t * 2.2) * 6, Math.sin(t * 1.7) * 0.022, now.at, now.people)
    seaInFront(g, now.at)
    var jump = (t * 0.45) % 1
    if (!kit.still && jump < 0.5) {
      var p = jump * 2
      g.save()
      g.translate(mix(90, 260, p), 490 - 4 * 130 * p * (1 - p))
      g.rotate(mix(-1, 1, p))
      g.drawImage(pictures.fish[0], -42, -28, 84, 56)
      g.restore()
    }
    var lanes = show.slice(LANES)
    drawScore(g, lanes, now.people)
    if (age > 1300) kit.write('Still afloat!', MIDDLE, 96, 70, GOLD, null, kit.still ? 1 : 0.6 + 0.4 * smooth((age - 1300) / 250))
  }

  // ---------------------------------------------------------------- what happens once

  function frame(show, how) {
    var lanes = show.slice(LANES)
    var first = !state.told
    if (first) state.told = { chapter: 0, lanes: [], beat: 0, hiss: 0, water: 0 }
    var told = state.told
    // A new round: none of the last one's things are in the wall.
    if (how.ms < 500 && told.chapter !== show[0] && show[0] === DRIPS) { state.things = []; state.falls = []; told.lanes = [] }
    // All that's in the wall, with every frame. What isn't there any more falls out, or the octopus has it.
    var things = show[3].slice(1).map(function (n) { return [Math.floor(n / 1890) * 4, Math.floor(n % 1890 / 14) * 4, n % 14] })
    var there = {}
    things.forEach(function (one) { there[one[0] + ' ' + one[1]] = true })
    lanes.forEach(function (lane) { if (lane[BY] === OCTOPUS) for (var k = HOLES; k < lane.length; k += EACH) there[lane[k] + ' ' + lane[k + 1]] = true })
    if (!first) state.things.forEach(function (one) { if (!there[one[0] + ' ' + one[1]]) state.falls.push({ x: one[0], y: one[1], thing: one[2], ms: how.ms }) })
    state.things = things
    if (told.chapter !== show[0]) {
      if (!first) kit.sound(['', 'pop', 'saw', 'laugh', 'wake', 'go', 'win'][show[0]])
      told.chapter = show[0]
    }
    if (how.isStill) return
    var hisses = false
    lanes.forEach(function (lane, i) {
      var before = told.lanes[i] || []
      var isNew = before[OPENS] !== lane[OPENS] || before[STATE] !== lane[STATE]
      if (lane[STATE] === WARNS && isNew) kit.sound(lane[BY] === SAWFISH ? 'saw' : lane[BY] === OCTOPUS ? 'tug' : 'tick')
      if (lane[STATE] === OPEN && isNew) kit.sound(lane[BY] === OCTOPUS ? 'pop' : 'splash')
      if (lane[STATE] === SHUT && isNew) {
        var many = (lane.length - HOLES) / EACH
        var mine = 0
        for (var k = HOLES; k < lane.length; k += EACH) if (lane[k + 4] !== -1) mine += 1
        if (mine) kit.sound('knock')
        if (mine) kit.sound(many > 2 ? 'win' : many > 1 ? 'gold' : 'good')
      }
      if (lane[STATE] === OPEN) {
        var held = 0
        for (k = HOLES; k < lane.length; k += EACH) {
          if (lane[k + 4] === 0) hisses = true
          if (lane[k + 4] > 0) held += 1
          if (lane[k + 4] > 0 && before[STATE] === OPEN && before[k + 4] === 0) kit.sound('smack')
        }
        state.works[i] = held > 0 && (lane[DONE] > (before[DONE] || 0) || (state.works[i] && lane[DONE] === before[DONE]))
        if (state.works[i] && how.ms - told.beat > 260) { told.beat = how.ms; kit.sound('knock') }
      } else state.works[i] = false
      state.done[i] = lane[STATE] === OPEN ? lane[DONE] : 0
    })
    if (hisses && (how.ms - told.hiss > 420 || how.ms < told.hiss)) { told.hiss = how.ms; kit.sound('squirt') }
    if (show[2] >= 50 && told.water < 50) kit.sound('blop')
    told.water = show[2]
    if (how.ms < told.beat) told.beat = 0
    told.lanes = lanes
  }

  // ---------------------------------------------------------------- behind everything, and the first picture

  function back(g, at) {
    if (state.things.length > 0 && at) {
      // After a round, the boat they kept afloat.
      g.drawImage(pictures.home, 0, 0)
      g.save()
      g.translate(690, 0)
      g.scale(0.62, 0.62)
      drawBoat(g, 0, 640, kit.still ? 0 : Math.sin(at / 600) * 0.02, at, [])
      g.restore()
      seaInFront(g, at)
      return
    }
    g.drawImage(walls.day1, -20, -20)
  }

  // It squirts, they hold it, the crab hammers, and there's a duck in the wall.
  function demo(g, ms, view) {
    var t = kit.still ? 2300 : ms % 5200
    var at = ms
    var reach = smooth((t - 900) / 450) * (1 - smooth((t - 4300) / 400))
    var isShut = t > 3500
    var left = [mix(406, 366, reach), mix(327, 124, reach)]
    var right = [mix(554, 594, reach), mix(327, 124, reach)]
    var foot = reach
    var points = art.standIn({ x: MIDDLE, y: 512 })
    points[5] = left; points[6] = right
    points[3] = [mix(412, 408, reach), mix(266, 176, reach)]; points[4] = [mix(548, 552, reach), mix(266, 176, reach)]
    points[12] = [mix(512, 590, foot), mix(510, 480, foot)]; points[10] = [mix(510, 548, foot), mix(420, 404, foot)]
    var by = t > 1300 ? [6, 7, 13] : [0, 0, 0]
    var done = Math.round(clamp((t - 1500) / 2000, 0, 1) * 100)
    var lane = [0, isShut ? SHUT : t < 300 ? WARNS : OPEN, 12, 1, DRIPS, 30, 350, done, 0, 362, 122, 1, 0, by[0], 598, 122, 1, 3, by[1], 594, 476, 2, 5, by[2]]
    var now = { ms: t, at: at, passed: 16, people: [{ slot: view.slots[0], points: points, side: 0 }] }
    if (!state) return
    state.works[0] = done > 0 && !isShut
    state.done[0] = done
    if (t < 100) { state.pulls = {}; state.glue = {} }
    var holes = holesOf(lane)
    g.drawImage(walls.day1, -20, -20)
    drawOutside(g, [DRIPS], now, 1)
    if (lane[STATE] === WARNS) drawWarning(g, lane, holes, now)
    if (lane[STATE] === OPEN) drawOpen(g, lane, holes, now, 0, 1, points, 0.05)
    var seen = drawOne(g, now.people[0], lane, 0, now, 0)
    drawWater(g, isShut ? 0.03 : 0.07, at)
    if (lane[STATE] === OPEN) drawHeld(g, lane, holes, now, 0, 1, seen)
    if (isShut) drawShut(g, lane, holes, now)
    if (view.people === 2) kit.write('Together!', 200, 300, 60, MINT)
    kit.write(isShut ? 'Starfish!' : 'Hold it shut!', MIDDLE, 40, 60, isShut ? GOLD : '#ffffff')
  }

  function freshState() { return { faces: [], spots: {}, things: [], falls: [], pulls: {}, glue: {}, works: [], done: [0, 0], told: null, at: 0 } }

  root.HafaBody.add('leaks', {
    title: 'Plug the leaks',
    mount: function (tools) {
      kit = tools
      art = kit.art
      INK = art.INK
      state = freshState()
      walls = { day1: buildWall(1, false), day2: buildWall(2, false), dark1: buildWall(1, true), dark2: buildWall(2, true) }
      pictures = {
        things: THINGS.map(function (paint) { return buildThing(paint) }), stuck: THINGS.map(function (paint) { return buildThing(paint, true) }),
        crab: buildCrab(), claw: buildCrab(true), sawfish: buildSawfish(), saw: buildSaw(), octopus: buildOctopus(), sad: buildOctopus('sad'),
        fish: [buildFish('#ffb02e', '#f4589f'), buildFish('#5fe0c8', '#2a6df4')], holes: [0, 1, 2].map(buildHole), drop: buildDrop(), splash: buildSplash(),
        parts: [1, 1, 2, 3, 4, 5].map(buildPart), snorkel: buildSnorkel(), home: buildHome(), boat: buildBoat(),
        score: kit.drawn(186, 128, function (c) { c.fillStyle = 'rgba(8,19,28,0.55)'; c.beginPath(); c.moveTo(22, 0); c.arc(164, 22, 22, -Math.PI / 2, 0); c.arc(164, 106, 22, 0, Math.PI / 2); c.arc(22, 106, 22, Math.PI / 2, Math.PI); c.arc(22, 22, 22, Math.PI, Math.PI * 1.5); c.closePath(); c.fill() })
      }
    },
    unmount: function () { pictures = walls = state = kit = art = null },
    begin: function () { state.told = null; state.spots = {}; state.pulls = {}; state.glue = {}; state.works = [] },
    back: back,
    demo: demo,
    frame: frame,
    draw: drawRound
  })
}(typeof window !== 'undefined' ? window : this))
