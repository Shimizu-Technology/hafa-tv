/* The TV's part of Crab Freeze: the crab on its mangoes, whoever sneaks up to them, and what it thinks of that. Who, when and
 * how many is in rules.mjs, and the rest of the picture in games/body/screen.js. Written for an old browser. */
(function (root) {
  'use strict'

  var NAP = 1
  var WAKE = 2
  var LOOK = 3
  var YAWN = 4
  var DEEP = 5
  var CHEER = 6
  var WORDS = ['', 'Wave!', 'Stomp!', 'Twist!']
  var HEAP = { 1: 60, 2: 110 } // As in rules.mjs.
  var ROWS = [8, 7, 6, 5]
  var MANGOES = 26 // As many are drawn for a full heap.
  var FIRST = 7 // In `show`, where the numbers of the first place begin, and how many each has.
  var EACH = 9
  var SNORE_MS = 1700
  var GROUND = 500
  var MIDDLE = 480
  var SHELL = '#6f55bd'
  var LIGHT = '#a893ea'
  var DEEP_SHELL = '#412d80'
  var CLAW = '#e8604c'

  var kit, art, pictures, state

  // --- Drawn once, ahead of time ---

  function leaf(c, x, y, long, turn, fill) {
    c.save()
    c.translate(x, y)
    c.rotate(turn)
    c.beginPath()
    c.moveTo(0, 0)
    c.quadraticCurveTo(long * 0.5, -long * 0.3, long, 0)
    c.quadraticCurveTo(long * 0.5, long * 0.16, 0, 0)
    c.closePath()
    c.fillStyle = fill
    c.fill()
    c.restore()
  }

  function palm(c, x, y, high, way, trunk, leaves) {
    c.lineCap = 'round'
    c.lineWidth = 24
    c.strokeStyle = trunk
    c.beginPath()
    c.moveTo(x, y)
    c.quadraticCurveTo(x + way * 8, y - high * 0.55, x + way * 46, y - high)
    c.stroke()
    for (var i = 0; i < 7; i++) leaf(c, x + way * 46, y - high, 165, -Math.PI * 1.12 + i * Math.PI * 0.205, leaves[i % 2])
  }

  // The clearing in the afternoon, and the same one at night for the last deep sleep.
  function clearing(night) {
    return kit.drawn(960, 540, function (c) {
      var sky = c.createLinearGradient(0, 0, 0, 330)
      sky.addColorStop(0, night ? '#161c4c' : '#ffcf74')
      sky.addColorStop(1, night ? '#4b3b86' : '#ff9a76')
      c.fillStyle = sky
      c.fillRect(0, 0, 960, 540)
      var i
      if (night) {
        for (i = 0; i < 60; i++) art.dot(c, (i * 167 + 31) % 960, (i * 71 + 13) % 260, i % 7 === 0 ? 3 : 1.7, i % 3 ? '#ffffff' : '#ffe9a6')
        art.dot(c, 700, 120, 46, '#fff3c4')
        art.dot(c, 720, 106, 40, '#2a2a68')
      } else {
        c.globalAlpha = 0.4
        art.dot(c, 250, 190, 96, '#fff0bd')
        c.globalAlpha = 1
        art.dot(c, 250, 190, 66, '#fff6d6')
      }
      // Hills, bushes and palms, the nearer the darker.
      var hills = night ? ['#343075', '#22265c', '#141b45'] : ['#e8806f', '#4f9f80', '#2c7a5c']
      for (i = 0; i < 4; i++) {
        art.oval(c, 90 + i * 270, 372, 230, 120 + i % 2 * 46)
        c.fillStyle = hills[0]
        c.fill()
      }
      palm(c, 34, 440, 300, 1, night ? '#1a1a44' : '#a8623a', night ? ['#1d2a5e', '#172150'] : ['#3fae72', '#2f9160'])
      palm(c, 934, 440, 270, -1, night ? '#1a1a44' : '#a8623a', night ? ['#1d2a5e', '#172150'] : ['#3fae72', '#2f9160'])
      for (i = 0; i < 13; i++) {
        art.oval(c, i * 82, 388 + i % 3 * 12, 78, 62)
        c.fillStyle = hills[1 + i % 2]
        c.fill()
      }
      var sand = c.createLinearGradient(0, 400, 0, 540)
      sand.addColorStop(0, night ? '#5f5a94' : '#f6d694')
      sand.addColorStop(1, night ? '#46427c' : '#dfae66')
      c.fillStyle = sand
      c.beginPath()
      c.moveTo(0, 424)
      c.quadraticCurveTo(480, 392, 960, 424)
      c.lineTo(960, 540)
      c.lineTo(0, 540)
      c.closePath()
      c.fill()
      c.fillStyle = night ? 'rgba(20,20,60,0.35)' : 'rgba(140,84,40,0.28)'
      art.oval(c, MIDDLE, 498, 268, 28)
      c.fill()
      for (i = 0; i < 16; i++) art.dot(c, (i * 211 + 60) % 960, 446 + (i * 37) % 84, 2.6, night ? '#7d78b5' : '#c99450')
    })
  }

  function mango(gold) {
    return kit.drawn(76, 64, function (c) {
      c.translate(38, 36)
      c.rotate(-0.25)
      art.oval(c, 0, 0, 30, 22)
      art.inked(c, gold ? '#ffd52e' : '#ff9d2e', 6)
      c.save()
      art.oval(c, 0, 0, 27, 19)
      c.clip()
      art.oval(c, 16, 10, 22, 16)
      c.fillStyle = gold ? '#f0a80c' : '#f0603a'
      c.fill()
      art.oval(c, -11, -9, 10, 5, -0.3)
      c.fillStyle = 'rgba(255,255,255,0.75)'
      c.fill()
      c.restore()
      c.lineWidth = 5
      c.strokeStyle = '#6a3514'
      c.lineCap = 'round'
      c.beginPath()
      c.moveTo(24, -14)
      c.lineTo(29, -23)
      c.stroke()
      leaf(c, 27, -20, 22, 2.8, '#2f9160')
    })
  }

  function basket() {
    return kit.drawn(116, 78, function (c) {
      art.shape(c, [10, 14, 106, 14, 92, 70, 24, 70])
      art.inked(c, '#d99a4e', 7)
      c.lineWidth = 4
      c.strokeStyle = '#a5652a'
      c.beginPath()
      for (var i = 0; i < 4; i++) { c.moveTo(26 + i * 21, 20); c.lineTo(32 + i * 17, 66) }
      c.moveTo(16, 34); c.lineTo(100, 34)
      c.moveTo(20, 51); c.lineTo(96, 51)
      c.stroke()
      c.lineWidth = 17
      c.lineCap = 'round'
      c.strokeStyle = art.INK
      c.beginPath()
      c.moveTo(11, 14)
      c.lineTo(105, 14)
      c.stroke()
      c.lineWidth = 8
      c.strokeStyle = '#efbf7c'
      c.stroke()
    })
  }

  // A big claw that points to the left and up.
  function claw() {
    return kit.drawn(190, 170, function (c) {
      c.translate(112, 108)
      c.beginPath()
      c.moveTo(34, 36)
      c.bezierCurveTo(-20, 62, -86, 40, -88, -14)
      c.bezierCurveTo(-90, -62, -52, -92, -20, -88)
      c.quadraticCurveTo(-44, -58, -34, -30)
      c.quadraticCurveTo(-14, -34, 2, -62)
      c.bezierCurveTo(48, -44, 62, 8, 34, 36)
      c.closePath()
      art.inked(c, CLAW, 8)
      c.globalAlpha = 0.45
      art.oval(c, -56, -14, 14, 30, 0.25)
      c.fillStyle = '#ffc2a3'
      c.fill()
      c.globalAlpha = 1
      for (var i = 0; i < 3; i++) art.dot(c, 0 + i * 13, 20 - i * 16, 4.5, '#a83428')
    })
  }

  function body() {
    return kit.drawn(330, 232, function (c) {
      c.translate(165, 130)
      // What it carries behind it, like half a coconut with stripes.
      art.oval(c, 0, -46, 104, 74)
      art.inked(c, DEEP_SHELL, 8)
      c.lineWidth = 6
      c.strokeStyle = LIGHT
      c.globalAlpha = 0.45
      for (var i = 0; i < 3; i++) {
        c.beginPath()
        c.arc(0, 20, 76 + i * 15, Math.PI * 1.22, Math.PI * 1.78)
        c.stroke()
      }
      c.globalAlpha = 1
      art.oval(c, 0, 12, 146, 82)
      art.inked(c, SHELL, 8)
      c.save()
      art.oval(c, 0, 12, 141, 77)
      c.clip()
      c.globalAlpha = 0.65
      art.oval(c, -34, -46, 104, 26, -0.08)
      c.fillStyle = LIGHT
      c.fill()
      c.globalAlpha = 1
      art.oval(c, 0, 78, 112, 44)
      c.fillStyle = '#ffe3c0'
      c.fill()
      c.lineWidth = 4
      c.strokeStyle = '#dba878'
      for (i = 0; i < 2; i++) {
        c.beginPath()
        c.arc(0, 160, 112 - i * 18, Math.PI * 1.3, Math.PI * 1.7)
        c.stroke()
      }
      c.globalAlpha = 0.6
      art.dot(c, -98, 26, 17, '#ff8fa0')
      art.dot(c, 98, 26, 17, '#ff8fa0')
      c.restore()
      for (i = 0; i < 6; i++) art.dot(c, -100 + i * 40, -22 - Math.abs(i % 3 - 1) * 9, 5, DEEP_SHELL)
    })
  }

  function cap() {
    return kit.drawn(180, 160, function (c) {
      c.beginPath()
      c.moveTo(22, 132)
      c.quadraticCurveTo(34, 40, 84, 26)
      c.quadraticCurveTo(140, 14, 152, 72)
      c.quadraticCurveTo(116, 62, 112, 132)
      c.closePath()
      art.inked(c, '#38bfd0', 7)
      c.lineWidth = 11
      c.strokeStyle = '#ffffff'
      c.globalAlpha = 0.85
      c.beginPath()
      c.moveTo(42, 84)
      c.quadraticCurveTo(76, 74, 112, 88)
      c.moveTo(66, 42)
      c.quadraticCurveTo(96, 40, 116, 66)
      c.stroke()
      c.globalAlpha = 1
      c.beginPath()
      c.arc(152, 82, 17, 0, Math.PI * 2)
      art.inked(c, '#ffffff', 6)
      c.lineCap = 'round'
      c.lineWidth = 31
      c.strokeStyle = art.INK
      c.beginPath()
      c.moveTo(26, 134)
      c.quadraticCurveTo(68, 144, 110, 134)
      c.stroke()
      c.lineWidth = 19
      c.strokeStyle = '#ffffff'
      c.stroke()
    })
  }

  // The edges go dark while it looks.
  function hush() {
    return kit.drawn(480, 270, function (c) {
      var dark = c.createRadialGradient(240, 130, 110, 240, 130, 300)
      dark.addColorStop(0, 'rgba(16,14,50,0)')
      dark.addColorStop(1, 'rgba(16,14,50,0.78)')
      c.fillStyle = dark
      c.fillRect(0, 0, 480, 270)
    })
  }

  function starPicture() {
    return kit.drawn(44, 44, function (c) {
      var points = []
      for (var i = 0; i < 10; i++) points.push(22 + Math.sin(i * Math.PI / 5) * (i % 2 ? 8 : 18), 22 - Math.cos(i * Math.PI / 5) * (i % 2 ? 8 : 18))
      art.shape(c, points)
      art.inked(c, '#ffe25c', 4)
    })
  }

  // --- The heap ---

  var places = [] // From the bottom up, and in each row from the middle outwards, so the outer ones go first.
  ROWS.forEach(function (count, row) {
    var list = []
    for (var i = 0; i < count; i++) list.push([MIDDLE + (i - (count - 1) / 2) * 56, GROUND - 14 - row * 33, (i * 5 + row * 3) % 7 / 7 - 0.4])
    list.sort(function (a, b) { return Math.abs(a[0] - MIDDLE) - Math.abs(b[0] - MIDDLE) })
    places.push.apply(places, list)
  })

  function topOf(count) {
    for (var row = 0, left = count; row < ROWS.length; row++) {
      if (left <= ROWS[row]) return GROUND + 6 - (row + left / ROWS[row]) * 33
      left -= ROWS[row]
    }
    return GROUND + 6 - ROWS.length * 33
  }

  function drawMango(g, x, y, size, turn, gold) {
    g.save()
    g.translate(x, y)
    if (turn) g.rotate(turn)
    g.drawImage(gold ? pictures.gold : pictures.mango, -38 * size, -34 * size, 76 * size, 64 * size)
    g.restore()
  }

  function drawHeap(g, count) {
    for (var i = 0; i < count; i++) drawMango(g, places[i][0], places[i][1], 0.98, places[i][2])
  }

  // --- The crab ---

  function drawEye(g, side, open, look, squint, grim, size) {
    var x = side * 60
    var y = -204
    art.limb(g, side * 42, -128, side * 44, -160, x, y + 24, 18, SHELL)
    if (size) {
      g.save()
      g.translate(x, y)
      g.scale(size, size)
      g.translate(-x, -y)
      drawEye(g, side, open, look, squint, grim)
      g.restore()
      return
    }
    art.dot(g, x, y, 38, art.INK)
    art.dot(g, x, y, 32, open > 0.06 && !squint ? '#ffffff' : SHELL)
    if (squint) {
      // Laughing: ^ ^
      g.lineWidth = 8
      g.strokeStyle = art.INK
      g.beginPath()
      g.moveTo(x - 17, y + 7)
      g.quadraticCurveTo(x, y - 20, x + 17, y + 7)
      g.stroke()
      return
    }
    if (open <= 0.06) {
      g.lineWidth = 7
      g.strokeStyle = art.INK
      g.beginPath()
      g.moveTo(x - 23, y + 3)
      g.quadraticCurveTo(x, y + 21, x + 23, y + 3)
      g.stroke()
      return
    }
    g.save()
    g.beginPath()
    g.arc(x, y, 32, 0, Math.PI * 2)
    g.clip()
    art.dot(g, x + look[0] * 13, y + look[1] * 11, 16, art.INK)
    art.dot(g, x + look[0] * 13 + 5, y + look[1] * 11 - 6, 5.5, '#ffffff')
    if (open < 1) {
      g.fillStyle = SHELL
      g.fillRect(x - 34, y - 34, 68, 68 * (1 - open))
      g.fillStyle = art.INK
      g.fillRect(x - 34, y - 36 + 68 * (1 - open), 68, 6)
    }
    g.restore()
    if (!grim) return
    g.lineWidth = 11
    g.strokeStyle = art.INK
    g.beginPath()
    g.moveTo(x - side * 25, y - 24)
    g.lineTo(x + side * 27, y - 43)
    g.stroke()
  }

  function drawMouth(g, mouth, t) {
    g.beginPath()
    if (mouth === 'laugh' || mouth === 'shock') {
      var wide = mouth === 'laugh' ? 46 : 24
      var deep = mouth === 'laugh' ? 40 + Math.sin(t / 60) * 8 : 34
      g.moveTo(-wide, -66)
      g.quadraticCurveTo(0, mouth === 'laugh' ? -58 : -88, wide, -66)
      g.quadraticCurveTo(wide * 0.8, -66 + deep, 0, -66 + deep)
      g.quadraticCurveTo(-wide * 0.8, -66 + deep, -wide, -66)
      g.closePath()
      art.inked(g, '#7c1a34', 7)
      if (mouth === 'laugh') {
        art.oval(g, 0, -66 + deep - 11, 20, 8)
        g.fillStyle = '#ff8fa0'
        g.fill()
      }
      return
    }
    if (mouth === 'snore' || mouth === 'yawn') {
      art.oval(g, 0, -52, mouth === 'yawn' ? 25 : 11 + t * 4, mouth === 'yawn' ? 24 : 9 + t * 5)
      art.inked(g, '#7c1a34', 6)
      return
    }
    g.lineWidth = 8
    g.strokeStyle = art.INK
    g.moveTo(-28, -54)
    if (mouth === 'grim') g.quadraticCurveTo(0, -68, 28, -54)
    else g.quadraticCurveTo(0, -36, 28, -54)
    g.stroke()
  }

  // Sits on the heap at x, y. how: { swell: 0 to 1, open: [left eye, right eye], look: [x, y], mouth, lift: 0 to 1, or one
  // for each claw, eye: how large the right one is, turn, squint, grim, shake, t }
  function drawCrab(g, x, y, size, how) {
    var swell = how.swell || 0
    var lifts = how.lift && how.lift.length ? how.lift : [how.lift || 0, how.lift || 0]
    g.save()
    g.translate(x + (how.shake || 0), y)
    if (how.turn) g.rotate(how.turn)
    g.scale(size, size)
    g.lineCap = g.lineJoin = 'round'
    var side, i
    for (side = -1; side <= 1; side += 2) {
      for (i = 0; i < 3; i++) art.limb(g, side * 96, -58, side * (196 - i * 10), -108 + i * 34, side * (206 - i * 34), 4 + i * 8, 15, i % 2 ? SHELL : LIGHT)
    }
    g.save()
    g.scale(1 + swell * 0.025, 1 + swell * 0.07)
    g.drawImage(pictures.body, -165, -204, 330, 232)
    g.restore()
    var up = swell * 9
    g.save()
    g.translate(0, -up)
    g.drawImage(pictures.cap, -72 + (how.wag || 0), -272, 180, 160)
    drawEye(g, -1, how.open[0], how.look, how.squint, how.grim)
    drawEye(g, 1, how.open[1], how.look, how.squint, how.grim, how.eye)
    drawMouth(g, how.mouth, how.t || 0)
    g.restore()
    for (side = -1; side <= 1; side += 2) {
      var lift = lifts[side < 0 ? 0 : 1]
      g.save()
      g.translate(side * (150 + lift * 14), -34 - lift * 66 - up * 0.5)
      g.scale(side < 0 ? 1 : -1, 1)
      g.rotate(-0.5 + lift * 0.62 + (how.clap || 0) * 0.3)
      g.drawImage(pictures.claw, -122, -112, 190, 170)
      g.restore()
    }
    g.restore()
  }

  // The bubble at its nose, which gets larger with each breath.
  function drawBubble(g, x, y, r) {
    g.beginPath()
    g.arc(x + r * 0.7, y - r * 0.4, r, 0, Math.PI * 2)
    g.fillStyle = 'rgba(190,240,255,0.55)'
    g.fill()
    g.lineWidth = 4
    g.strokeStyle = 'rgba(255,255,255,0.95)'
    g.stroke()
    art.dot(g, x + r * 0.4, y - r * 0.8, Math.max(1.5, r * 0.16), '#ffffff')
  }

  function drawBurst(g, x, y, r) {
    g.lineWidth = 6
    g.strokeStyle = '#ffffff'
    g.beginPath()
    for (var i = 0; i < 8; i++) {
      var a = i * Math.PI / 4
      g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r)
      g.lineTo(x + Math.cos(a) * (r + 13), y + Math.sin(a) * (r + 13))
    }
    g.stroke()
  }

  function sleeping(t) {
    var swell = 0.5 - Math.cos(t / SNORE_MS * Math.PI * 2) / 2
    return { swell: swell, open: [0, 0], look: [0, 0], mouth: 'snore', t: swell, lift: 0 }
  }

  function drawSleep(g, x, y, size, t, still) {
    var how = sleeping(still ? SNORE_MS / 2 : t)
    drawCrab(g, x, y, size, how)
    drawBubble(g, x + 22 * size, y - 74 * size, 8 + how.swell * 27)
    for (var i = 0; i < 3; i++) {
      var go = still ? 0.3 + i * 0.25 : (t / 2600 + i / 3) % 1
      g.globalAlpha = Math.min(1, (1 - go) * 2.4)
      kit.write('z', x + (118 + go * 58 + Math.sin(go * 9) * 9) * size, y - (168 + go * 92) * size, 34 + i * 10, '#ffffff')
    }
    g.globalAlpha = 1
  }

  // From the first moment one eye is wide open and a claw is up, so nobody has to read or hear anything. The eye looks about.
  function waking(t, still) {
    var pop = still ? 1 : 0.7 + 0.3 * Math.min(1, t / 130) + 0.12 * Math.sin(Math.min(1, t / 260) * Math.PI)
    return { open: [0, 1], eye: 1.55 * pop, look: [still ? -0.7 : -Math.cos(t / 190) * 0.9, 0.35], mouth: 'flat', lift: [0.1, pop] }
  }

  // --- Whoever plays ---

  // Where the figure of a place is: at the edge, or by the heap.
  function spotOf(count, i, near) {
    if (count === 1) return { x: art.mix(142, 292, near), size: 0.68, basket: 62 }
    return i === 0 ? { x: art.mix(140, 262, near), size: 0.56, basket: 58 } : { x: art.mix(820, 698, near), size: 0.56, basket: 902 }
  }

  // A thumb has no joints: the beast dances with it.
  function byThumb(one) {
    var way = one.side / 100
    return art.standIn({ x: MIDDLE + way * 34, left: [390 + way * 40, 230 - way * 96], right: [570 + way * 40, 230 + way * 96], duck: Math.abs(way) * 0.12 })
  }

  function drawFigure(g, one, spot, centre, face, shake) {
    var points = one.points || (one.joints ? null : byThumb(one))
    if (!one.here || !points) return
    g.save()
    g.translate(spot.x + shake, 520)
    g.scale(spot.size, spot.size)
    g.translate(-centre, -515)
    // Somebody whose legs aren't in the picture sits on something.
    if (!points[9] && !points[10]) {
      var x = points[7] && points[8] ? (points[7][0] + points[8][0]) / 2 : centre
      g.fillStyle = '#b56a34'
      g.strokeStyle = art.INK
      g.lineWidth = 10
      g.fillRect(x - 62, 338, 124, 176)
      g.strokeRect(x - 62, 338, 124, 176)
      art.oval(g, x, 338, 62, 17)
      art.inked(g, '#efbf7c', 9)
    }
    art.drawPuppet(g, one.slot, points, { face: face })
    g.restore()
  }

  function drawPath(g, spot, count, i, near) {
    var to = spotOf(count, i, 1).x
    var from = spotOf(count, i, 0).x
    for (var n = 0; n < 5; n++) {
      var share = n / 4
      art.oval(g, art.mix(from, to, share), 521 + n % 2 * 7, 9, 5)
      g.fillStyle = share <= near ? '#ffffff' : 'rgba(90,50,20,0.35)'
      g.fill()
    }
  }

  function drawBasket(g, x, count, bump) {
    var shown = Math.min(5, Math.ceil(count / 3))
    for (var i = 0; i < shown; i++) drawMango(g, x + [-22, 22, 0, -14, 15][i], 464 - (i > 2 ? 22 : i === 2 ? 5 : 0), 0.62, i * 0.7 - 0.6)
    g.save()
    g.translate(x, 530)
    g.scale(1 + bump * 0.12, 1 - bump * 0.1)
    g.drawImage(pictures.basket, -58, -76, 116, 78)
    g.restore()
  }

  // --- What happens once ---

  function forget() {
    state = {
      seen: null, kind: null, start: null, from: 0, night: false, at: null, near: [null, null], rolls: [0, 0], heapTop: null, caughtAt: -9999, snores: null,
      flying: [], floats: [], bumps: [-9999, -9999], hits: [-9999, -9999], quiet: 0, word: null, gaze: [0, 0]
    }
  }

  // One at a time for each of them: the newest.
  function float(text, place, fill, at) {
    state.floats = state.floats.filter(function (one) { return one.place !== place })
    state.floats.push({ text: text, place: place, fill: fill, at: at })
  }
  // way: 'back', 'ground' for one that has rolled to the basket, or 'heap'.
  function fly(place, way, gold, at) { if (state.flying.length < 14) state.flying.push({ place: place, way: way, gold: gold, at: at }) }
  function say(text, fill, ms, at) { state.word = { text: text, fill: fill, ms: ms, at: at } }

  function began(kind, before, show, at) {
    if (kind === NAP) say(before === WAKE ? 'Just a dream!' : 'Dance!', '#ffffff', 1500, at)
    if (kind === DEEP) say('Double mangoes!', '#ffd13b', 2300, at)
    // Whatever is still in the air is in the basket now: nothing but the crab moves.
    if (kind === WAKE) { state.flying = []; say('Shh\u2026', '#ffffff', 1100, at); kit.sound('wake') }
    if (kind === LOOK) kit.sound('freeze')
    if (kind === YAWN && !show[6]) { say('Phew!', '#ffffff', 1100, at); kit.sound('dash') }
    if (kind === CHEER && show[5]) { say('All the mangoes!', '#ffd13b', 3000, at); kit.sound('win') }
    if (kind === DEEP) kit.sound('gold')
  }

  // Everybody's numbers now and before: what's new gets a sound, a word and something that flies.
  function changed(show, was, at) {
    var both = show.length > FIRST + EACH
    for (var i = 0; i < (both ? 2 : 1); i++) {
      var n = FIRST + i * EACH
      var got = show[n + 1] - was[n + 1]
      if (show[n + 4] > was[n + 4]) {
        kit.sound('laugh')
        state.caughtAt = state.hits[i] = at
        say(both ? 'Got one!' : 'Got you!', '#ff9c8f', 1500, at)
        if (was[n + 1] > 0) { fly(i, 'back', false, at); float('-1', i, '#ff9c8f', at) }
        continue
      }
      if (got <= 0) continue
      state.bumps[i] = at + 450
      var gold = show[n + 7] > was[n + 7]
      var pose = show[n + 5] > was[n + 5]
      var asked = show[n + 6] > was[n + 6]
      for (var k = 0; k < Math.min(got, 3) && show[0] !== WAKE; k++) fly(i, gold || pose || asked ? 'heap' : 'ground', gold, at + k * 90)
      if (gold) { float('+3', i, '#ffd13b', at); if (!show[5]) say('Golden mango!', '#ffd13b', 1700, at) }
      else if (pose) float('What a pose! +1', i, '#8ff0ff', at)
      else if (asked) float('+' + got, i, '#8ff0ff', at)
      else if (Math.floor(show[n + 1] / 10) > Math.floor(was[n + 1] / 10)) float(Math.floor(show[n + 1] / 10) * 10 + '!', i, '#ffffff', at)
      kit.sound(gold || asked ? 'gold' : pose || show[n + 1] % 10 === 0 ? 'good' : 'pop')
    }
  }

  // --- The picture ---

  function drawInvite(g, move, at, slot) {
    var t = kit.still ? 0.8 : at
    art.dot(g, 250, 132, 60, '#ffd13b')
    art.dot(g, 250, 132, 53, '#fffdf3')
    g.save()
    g.translate(250, 178)
    g.scale(0.4, 0.4)
    art.drawBuddy(g, slot, {
      face: 'happy',
      left: move === 1 ? 0.05 : 0.4,
      right: move === 1 ? 0.8 + Math.sin(t / 110) * 0.2 : 0.4,
      lean: move === 3 ? Math.sin(t / 150) * 0.8 : 0,
      stride: move === 2 ? t / 95 : null
    })
    g.restore()
    kit.write(WORDS[move], 108, 134, 46, '#ffffff', null, kit.still ? 1 : 1 + Math.sin(at / 130) * 0.05)
  }

  // Two beams from its eyes, so everybody sees where it looks.
  function drawBeams(g, y, to) {
    g.fillStyle = 'rgba(255,240,150,0.2)'
    for (var side = -1; side <= 1; side += 2) {
      var x = MIDDLE + side * 65
      art.shape(g, [x - 14, y, x + 14, y, to + side * 34 + 74, 524, to + side * 34 - 74, 524])
      g.fill()
    }
  }

  // Whom it laughs at: -1 the one on the left, 1 the one on the right, 0 both.
  function laughsAt(show) { return show[6] === 3 ? 0 : show[6] === 2 ? 1 : -1 }

  function gazeAt(g, show, count, at) {
    // Whoever moves gets its eyes. Until then they wander.
    for (var i = 0; i < count; i++) if (show[FIRST + i * EACH + 3]) return i === 0 ? 190 : 780
    if (kit.still) return count === 1 ? 220 : MIDDLE
    return count === 1 ? 260 + Math.sin(at / 520) * 150 : MIDDLE + Math.sin(at / 480) * 330
  }

  function drawFlying(g, count, at) {
    state.flying = state.flying.filter(function (one) { return at - one.at < 650 })
    state.flying.forEach(function (one) {
      var t = (at - one.at) / 650
      if (t < 0) return
      var spot = spotOf(count, one.place, 1)
      var side = one.place ? 1 : -1
      var from = one.way === 'ground' ? [spot.basket - side * 72, 506] : [MIDDLE + side * 130, state.heapTop + 40]
      var to = [spot.basket, 462]
      if (one.way === 'back') {
        // It rolls back over the ground.
        drawMango(g, art.mix(to[0], MIDDLE + side * 200, t), 508 - Math.abs(Math.sin(t * 9)) * 16, 0.9, -side * t * 11)
        return
      }
      drawMango(g, art.mix(from[0], to[0], t), art.mix(from[1], to[1], t) - Math.sin(t * Math.PI) * (one.way === 'ground' ? 70 : 130), one.gold ? 1.25 : 0.9, side * t * 6, one.gold)
    })
  }

  function drawFloats(g, count, at) {
    state.floats = state.floats.filter(function (one) { return at - one.at < 1500 })
    state.floats.forEach(function (one) {
      var t = (at - one.at) / 1500
      var high = count === 1 ? 236 - (kit.still ? 0 : t * 46) : 270 - (kit.still ? 0 : t * 20) // For two it stays under the small mirror.
      var x = count === 1 ? 210 : one.place ? 790 : 170
      kit.write(one.text, Math.max(x, 30 + one.text.length * 11), high, 44, one.fill, null, kit.still ? 1 : Math.min(1, 0.5 + t * 6))
    })
  }

  function crabNow(g, kind, since, show, size, y, count, at) {
    var target = gazeAt(g, show, count, at)
    state.gaze = [art.clamp((target - MIDDLE) / 300, -1, 1), 0.55]
    var shakes = kit.still ? 0 : 1
    if (kind === NAP || kind === DEEP) return drawSleep(g, MIDDLE, y, size, since, kit.still)
    if (kind === WAKE) {
      drawCrab(g, MIDDLE, y, size, waking(since, kit.still))
      if (since < 260 && !kit.still) drawBurst(g, MIDDLE + 60, y - 204, 64 + since / 9)
      return
    }
    // Whoever is caught gets all of it: eyes, claw and laugh. For the other one the look is over, and it has to look like that.
    if ((kind === LOOK && show[6]) || (kind === YAWN && at - state.caughtAt < 1300)) {
      var to = laughsAt(show)
      if (to !== 0) return drawCrab(g, MIDDLE + to * 40, y - shakes * Math.abs(Math.sin(at / 85)) * 12, size, { open: [1, 1], look: [to, 0.55], turn: to * 0.09, mouth: 'laugh', t: at, lift: to < 0 ? [0.6 + shakes * Math.sin(at / 80) * 0.15, 0.1] : [0.1, 0.6 + shakes * Math.sin(at / 80) * 0.15], wag: shakes * Math.sin(at / 60) * 6 })
      return drawCrab(g, MIDDLE, y - shakes * Math.abs(Math.sin(at / 85)) * 12, size, { open: [1, 1], squint: true, look: [0, 0], mouth: 'laugh', t: at, lift: 0.85, clap: shakes * Math.sin(at / 80), wag: shakes * Math.sin(at / 60) * 6 })
    }
    if (kind === LOOK) {
      var pop = kit.still ? 1 : Math.min(1, since / 120)
      return drawCrab(g, MIDDLE, y, size * (1 + 0.05 * Math.max(0, 1 - since / 260) * shakes), { open: [pop, pop], look: state.gaze, mouth: 'grim', lift: pop, grim: true })
    }
    if (kind === YAWN) {
      var tired = Math.min(1, since / 1300)
      return drawCrab(g, MIDDLE, y, size, { open: [0.75 - tired * 0.6, 0.75 - tired * 0.6], look: [0, 0.8], mouth: since < 850 ? 'yawn' : 'flat', lift: 0.8 * (1 - tired) })
    }
    // The end: it has nothing left, or it takes it well.
    if (show[5]) return drawCrab(g, MIDDLE, y, size, { open: [1, 1], look: [0, 0.9], mouth: 'shock', lift: 1, wag: shakes * Math.sin(at / 60) * 4 })
    drawCrab(g, MIDDLE, y - shakes * Math.abs(Math.sin(at / 120)) * 9, size, { open: [1, 1], squint: true, look: [0, 0], mouth: 'laugh', t: at, lift: 0.9, clap: shakes * Math.sin(at / 100) })
  }

  function drawWord(g, kind, show, at) {
    if (kind === LOOK && !show[6]) {
      var since = at - state.from
      kit.write('Freeze!', MIDDLE, 492, 104, '#ffd13b', null, kit.still ? 1 : 1 + 0.3 * Math.max(0, 1 - since / 200))
      return
    }
    var word = state.word
    if (!word || at - word.at > word.ms) return
    var t = at - word.at
    kit.fit(word.text, MIDDLE, 492, 76, 460 * (kit.still ? 1 : Math.min(1, 0.6 + t / 300)), word.fill)
  }

  // Stars that rise while it's a feast.
  function drawStars(g, at) {
    for (var i = 0; i < 16; i++) {
      var go = kit.still ? i / 16 : (at / 2600 + i / 16) % 1
      g.globalAlpha = Math.min(1, (1 - go) * 2)
      g.drawImage(pictures.star, (i * 251 + 40) % 930 + Math.sin(go * 7 + i) * 14, 500 - go * 420, 24 + i % 3 * 8, 24 + i % 3 * 8)
    }
    g.globalAlpha = 1
  }

  function back(g) { g.drawImage(pictures.day, 0, 0, 960, 540) }

  root.HafaBody.add('crab', {
    title: 'Dance, then freeze!',

    mount: function (tools) {
      kit = tools
      art = kit.art
      pictures = {
        day: clearing(false), night: clearing(true), mango: mango(false), gold: mango(true), basket: basket(), claw: claw(), body: body(), cap: cap(),
        hush: hush(), star: starPicture()
      }
      forget()
    },
    unmount: function () { kit = art = pictures = state = null },
    begin: forget,
    back: back,

    // It sleeps and somebody dances, it wakes, and everybody stands.
    demo: function (g, ms, view) {
      var t = ms % 6200
      var sleeps = t < 3200
      var looks = t >= 4200
      var by = Math.sin(t / 170)
      back(g)
      if (looks) g.drawImage(pictures.hush, 0, 0, 960, 540)
      drawHeap(g, MANGOES)
      if (sleeps) drawSleep(g, MIDDLE, topOf(MANGOES) + 14, 1, t, kit.still)
      else drawCrab(g, MIDDLE, topOf(MANGOES) + 14, 1, looks ? { open: [1, 1], look: [-0.9, 0.5], mouth: 'grim', lift: 1, grim: true } : waking(t - 3200, false))
      for (var i = 0; i < view.people; i++) {
        var spot = spotOf(view.people, i, sleeps ? t / 3200 : 1)
        var way = i ? -by : by
        var how = sleeps || !looks && t < 3600
          ? { x: MIDDLE + way * 14, left: [390, 220 - way * 90], right: [570, 220 + way * 90], duck: Math.abs(by) * 0.15 }
          : { x: MIDDLE, left: [386, 96], right: [600, 262], duck: 0.1 }
        drawFigure(g, { here: true, slot: view.slots[i], points: art.standIn(how) }, spot, MIDDLE, looks ? 'wow' : 'happy', 0)
      }
      if (looks) kit.write('Freeze!', MIDDLE, 488, 100, '#ffd13b')
      else kit.write(sleeps ? 'Dance while it snores!' : 'Shh\u2026', MIDDLE, 492, 62, '#ffffff')
    },

    frame: function (show, now) {
      var at = now.ms
      if (show.length === 0) return
      if (state.kind !== show[0] || state.start !== show[1]) {
        // A picture that starts in the middle of something says nothing about it.
        if (state.kind !== null || at - show[1] < 300) began(show[0], state.kind, show, at)
        state.kind = show[0]
        state.from = state.start = show[1]
        state.snores = null
      }
      if (state.seen) changed(show, state.seen, at)
      state.seen = show.slice()
      if ((show[0] === NAP || show[0] === DEEP) && !now.isStill) {
        var breath = Math.floor((at - show[1]) / SNORE_MS)
        if (breath !== state.snores) { state.snores = breath; kit.sound('snore') }
      }
    },

    draw: function (g, now) {
      var show = now.newest
      var count = now.people.length
      var at = Math.max(0, now.ms)
      var kind = show[0]
      var since = Math.max(0, at - show[1])
      var passed = state.at === null ? 0 : art.clamp(at - state.at, 0, 200)
      state.at = at
      var i, n, spot

      // The sky gets dark for the last sleep, and slowly.
      state.night = state.night || kind === DEEP || show[4] === 1
      var night = kind === DEEP ? Math.min(1, since / 900) : state.night ? 1 : 0
      if (night < 1) back(g)
      if (night > 0) {
        g.globalAlpha = night
        g.drawImage(pictures.night, 0, 0, 960, 540)
        g.globalAlpha = 1
      }
      if (kind === DEEP || kind === CHEER) drawStars(g, at)

      var full = Math.ceil(show[2] / HEAP[count] * MANGOES)
      var top = topOf(show[2] / HEAP[count] * MANGOES) + 14
      state.heapTop = state.heapTop === null ? top : art.mix(state.heapTop, top, Math.min(1, passed / 200))
      drawHeap(g, full)
      if (kind === LOOK && !show[6]) drawBeams(g, state.heapTop - 200, gazeAt(g, show, count, at))
      crabNow(g, kind, since, show, 1, state.heapTop, count, at)
      if (kind === LOOK && show[4]) drawMango(g, MIDDLE, state.heapTop - 268 + (kit.still ? 0 : Math.sin(at / 200) * 6), 1.25, 0, true)
      if (kind === LOOK || kind === WAKE) {
        var dark = kind === LOOK ? Math.min(1, 0.45 + since / 300) : Math.min(0.45, since / 2000)
        g.globalAlpha = kind === LOOK && show[6] ? dark * Math.max(0, 1 - (at - state.caughtAt) / 300) : dark
        g.drawImage(pictures.hush, 0, 0, 960, 540)
        g.globalAlpha = 1
      }

      var dances = false
      for (i = 0; i < count; i++) {
        n = FIRST + i * EACH
        var near = show[n] / 100
        state.near[i] = state.near[i] === null ? near : art.mix(state.near[i], near, Math.min(1, passed / 220))
        spot = spotOf(count, i, state.near[i])
        dances = dances || show[n + 2] > 0
        drawPath(g, spot, count, i, state.near[i])
        var hit = at - state.hits[i]
        drawFigure(g, now.people[i], spot, count === 1 ? MIDDLE : i ? 690 : 270, hit < 1700 ? 'dizzy' : (kind === LOOK && !show[6]) || kind === WAKE ? 'wow' : 'happy', hit < 500 && !kit.still ? Math.sin(hit / 22) * 9 : 0)
        // The next one rolls to the basket, as far as they've danced for it.
        var rolls = show[n] === 100 && show[2] > 0 ? show[n + 8] / 10 : 0
        state.rolls[i] = rolls < state.rolls[i] ? rolls : art.mix(state.rolls[i], rolls, Math.min(1, passed / 200))
        if (rolls > 0) drawMango(g, art.mix(spot.x, spot.basket + (i ? -72 : 72), state.rolls[i]), 506, 0.9, (i ? 1 : -1) * state.rolls[i] * 6)
        var bump = at - state.bumps[i]
        drawBasket(g, spot.basket, show[n + 1], bump > 0 && bump < 200 && !kit.still ? 1 - bump / 200 : 0)
        if (count === 2) kit.write(String(show[n + 1]), spot.basket, 502, 40, '#ffffff')
      }
      drawFlying(g, count, at)

      drawMango(g, 42, 48, 0.95, 0)
      kit.write(String(show[FIRST + 1] + (count === 2 ? show[FIRST + EACH + 1] : 0)), 84, 50, 72, '#ffffff', 'left')
      if (show[3]) drawInvite(g, show[3], at, now.people[0].slot)
      drawFloats(g, count, at)

      // Nobody dances although it sleeps: it says so again.
      state.quiet = dances || kind !== NAP && kind !== DEEP ? 0 : state.quiet + passed
      if (state.quiet > 2500 && at > 0) kit.write('Dance!', MIDDLE, 492, 76, '#ffffff', null, kit.still ? 1 : 1 + Math.sin(at / 160) * 0.06)
      else drawWord(g, kind, show, at)
    }
  })
}(typeof window !== 'undefined' ? window : this))
