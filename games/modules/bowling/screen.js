(function (root) {
  'use strict'

  var kit, scenery, coconut, bamboo, lastSound
  var INK = '#192f37', CREAM = '#fff2c8', GOLD = '#ffd16a', MINT = '#a6ead0', CORAL = '#f27d6c'
  var WOOD = '#173d3c', EDGE = '#416259'
  var NEXT = 0, SETTLE = 1, AIM = 2, ROLL = 3, REACT = 4, FINISH = 5
  var STRIKE = 1, SPARE = 2, GUTTER = 3, MISS = 4
  var COLOURS = [GOLD, MINT, CORAL, '#c8b9fb', '#ffb582', '#a2e3f4']

  function oval(g, x, y, rx, ry, color) {
    g.fillStyle = color
    g.beginPath()
    g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
    g.fill()
  }

  function shape(g, coords, color) {
    g.fillStyle = color
    g.beginPath()
    g.moveTo(coords[0], coords[1])
    for (var i = 2; i < coords.length; i += 2) g.lineTo(coords[i], coords[i + 1])
    g.closePath()
    g.fill()
  }

  function line(g, x, y, a, b, weight, color) {
    g.lineCap = 'round'
    g.strokeStyle = color
    g.lineWidth = weight
    g.beginPath()
    g.moveTo(x, y)
    g.lineTo(a, b)
    g.stroke()
  }

  function box(g, x, y, w, h, radius, color) {
    g.fillStyle = color
    g.beginPath()
    g.moveTo(x + radius, y)
    g.lineTo(x + w - radius, y)
    g.quadraticCurveTo(x + w, y, x + w, y + radius)
    g.lineTo(x + w, y + h - radius)
    g.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
    g.lineTo(x + radius, y + h)
    g.quadraticCurveTo(x, y + h, x, y + h - radius)
    g.lineTo(x, y + radius)
    g.quadraticCurveTo(x, y, x + radius, y)
    g.fill()
  }

  function label(g, words, x, y, size, color, room, align) {
    g.fillStyle = color
    g.textAlign = align || 'left'
    g.textBaseline = 'middle'
    g.font = '800 ' + size + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
    g.fillText(String(words), x, y, room || 900)
  }

  function palm(g, x, y, size, way) {
    g.save()
    g.translate(x, y)
    g.scale(way * size, size)
    g.fillStyle = '#755745'
    g.beginPath()
    g.moveTo(-9, 0)
    g.quadraticCurveTo(2, -72, 29, -117)
    g.lineTo(39, -116)
    g.quadraticCurveTo(16, -57, 7, 0)
    g.fill()
    for (var i = 0; i < 5; i++) line(g, i * 4 - 2, -18 * i - 9, i * 4 + 7, -18 * i - 8, 2, '#b68464')
    var ends = [[-58,-116,-29,-161], [-39,-154,-12,-176], [29,-169,18,-172], [106,-141,77,-169], [113,-100,85,-145], [66,-67,79,-122], [-11,-82,-20,-133]]
    ends.forEach(function (frond, n) {
      g.fillStyle = n % 2 ? '#317b65' : '#245d59'
      g.beginPath()
      g.moveTo(33, -116)
      g.quadraticCurveTo(frond[2], frond[3], frond[0], frond[1])
      g.quadraticCurveTo(frond[2] + 11, frond[3] + 17, 33, -116)
      g.fill()
    })
    oval(g, 29, -113, 8, 7, '#554139')
    oval(g, 40, -113, 7, 6, '#6e4e34')
    g.restore()
  }

  function project(x, z) {
    return [633 - z * 7 + x * 129 / (1 + z * 0.145), 521 - z * 15 - 132 * (1 - Math.exp(-z * 0.55)), 1 / (1 + z * 0.145)]
  }

  function laneBand(g, a, b, near, far, color) {
    var p = [project(a, near), project(a, far), project(b, far), project(b, near)]
    shape(g, [p[0][0],p[0][1],p[1][0],p[1][1],p[2][0],p[2][1],p[3][0],p[3][1]], color)
  }

  function beach(g) {
    var sky = g.createLinearGradient(0, 0, 0, 194)
    sky.addColorStop(0, '#5bb4b6')
    sky.addColorStop(0.58, '#ffad8a')
    sky.addColorStop(1, '#ffdda0')
    g.fillStyle = sky
    g.fillRect(0, 0, 960, 215)
    oval(g, 651, 113, 86, 86, '#ffd78c')
    oval(g, 651, 113, 64, 64, '#fff1ae')
    for (var i = 0; i < 8; i++) oval(g, 66 + i * 126, 45 + (i % 3) * 29, 57 - i % 4 * 7, 4, '#ffe8bb')

    var water = g.createLinearGradient(0, 173, 0, 320)
    water.addColorStop(0, '#457e83')
    water.addColorStop(1, '#68bca6')
    g.fillStyle = water
    g.fillRect(0, 174, 960, 170)
    shape(g, [0,175,29,160,70,161,106,142,141,136,185,147,210,162,265,175], '#547371')
    shape(g, [0,178,25,172,102,168,151,157,209,165,266,178], '#5d8681')
    shape(g, [748,176,792,162,844,157,868,143,923,144,960,127,960,177], '#537773')
    for (i = 0; i < 46; i++) {
      var x = (i * 221 + 31) % 960, y = 181 + i * 37 % 115
      line(g, x, y, x + 13 + i * 9 % 71, y, 1 + i % 3, i % 3 === 0 ? '#a8dbc4' : '#73aea9')
    }
    for (i = 0; i < 7; i++) oval(g, 640 - i * 3, 181 + i * 6, 46 - i * 3, 2, '#fbd09b')

    g.fillStyle = '#fae9ba'
    g.beginPath()
    g.moveTo(0, 250)
    g.bezierCurveTo(255, 326, 383, 223, 582, 232)
    g.bezierCurveTo(799, 239, 841, 295, 960, 246)
    g.lineTo(960, 540)
    g.lineTo(0, 540)
    g.fill()
    g.fillStyle = '#eeb881'
    g.beginPath()
    g.moveTo(0, 264)
    g.bezierCurveTo(255, 342, 381, 234, 581, 245)
    g.bezierCurveTo(789, 250, 841, 308, 960, 257)
    g.lineTo(960, 540)
    g.lineTo(0, 540)
    g.fill()
    for (i = 0; i < 135; i++) {
      var sandX = i * 191 % 960, sandY = 295 + i * 47 % 250
      oval(g, sandX, sandY, 1.5 + i % 4, 0.7 + i % 2, i % 3 === 0 ? '#fbd19c' : '#d7a678')
    }

    // The lane is raked sand with raised wooden edges and two shallow channels.
    laneBand(g, -2.75, 2.80, -0.18, 11.1, '#a37557')
    laneBand(g, -2.48, 2.48, -0.18, 11.1, '#4e756f')
    laneBand(g, -2.28, 2.28, -0.18, 11.1, '#77a492')
    laneBand(g, -1.94, 1.94, -0.18, 11.1, '#e7a973')
    laneBand(g, -1.76, 1.76, -0.18, 11.1, '#f3c98f')
    for (i = -3; i <= 3; i++) laneBand(g, i * 0.47, i * 0.47 + 0.018, -0.18, 11, '#e9b983')
    for (i = 0; i < 78; i++) {
      var grain = project(i * 0.881 % 3.4 - 1.7, 0.31 + i * 0.571 % 10.5)
      oval(g, grain[0], grain[1], grain[2] * (3 + i % 3), grain[2], i % 3 === 0 ? '#f8d39c' : '#eab983')
    }
    laneBand(g, -1.95, 1.95, 8.09, 8.14, '#c39464')
    laneBand(g, -1.95, 1.95, 0.32, 0.39, '#b9815e')
    for (i = -2; i <= 2; i++) {
      var mark = project(i * 0.58, 3.2 - Math.abs(i) * 0.36)
      shape(g, [mark[0],mark[1]-8,mark[0]-5,mark[1]+4,mark[0]+5,mark[1]+4], '#a77d5e')
    }

    // Bamboo sweep rail, distant pandanus and palms around the edge of the beach.
    var a = project(-2.15, 11.25), b = project(2.15, 11.25)
    line(g, a[0], a[1] - 40, a[0], a[1], 9, '#624936')
    line(g, b[0], b[1] - 40, b[0], b[1], 9, '#624936')
    line(g, a[0] - 7, a[1] - 37, b[0] + 7, b[1] - 37, 13, '#634c3d')
    line(g, a[0] - 7, a[1] - 40, b[0] + 7, b[1] - 40, 8, '#c69255')
    for (i = 0; i < 7; i++) {
      var slat = a[0] + 15 + i * 32
      line(g, slat, a[1] - 42, slat + 1, a[1] - 33, 2, '#685340')
    }
    palm(g, 74, 303, 1.34, 1)
    palm(g, 10, 344, 1.78, -1)
    palm(g, 915, 285, 1.03, -1)
    palm(g, 958, 309, 1.46, -1)
    oval(g, 875, 353, 26, 8, '#bb946d')
    oval(g, 875, 348, 24, 10, '#b57862')
    oval(g, 820, 292, 15, 6, '#c59977')
  }

  function paintCoconut(g) {
    oval(g, 48, 48, 42, 41, INK)
    oval(g, 48, 47, 37, 36, '#925331')
    oval(g, 42, 39, 28, 26, '#b66c3b')
    g.strokeStyle = '#de9251'
    g.lineWidth = 4
    g.beginPath()
    g.arc(47, 46, 26, 3.39, 4.79)
    g.stroke()
    g.strokeStyle = '#754329'
    g.beginPath()
    g.arc(50, 50, 27, 3.8 + Math.PI, Math.PI * 2 + 0.5)
    g.stroke()
    oval(g, 61, 38, 4.2, 4.2, '#492f29')
    oval(g, 70, 47, 4.2, 4.2, '#492f29')
    oval(g, 58, 51, 4.2, 4.2, '#492f29')
  }

  function paintBamboo(g) {
    g.lineJoin = 'round'
    g.beginPath()
    g.moveTo(24, 139)
    g.bezierCurveTo(13, 130, 13, 101, 24, 78)
    g.bezierCurveTo(34, 55, 29, 36, 28, 17)
    g.bezierCurveTo(28, 3, 52, 3, 52, 17)
    g.bezierCurveTo(51, 37, 46, 56, 56, 78)
    g.bezierCurveTo(67, 101, 67, 130, 57, 139)
    g.quadraticCurveTo(41, 144, 24, 139)
    g.closePath()
    g.strokeStyle = INK; g.lineWidth = 8; g.stroke()
    var cane = g.createLinearGradient(17, 0, 64, 0)
    cane.addColorStop(0, '#96a75b'); cane.addColorStop(0.36, '#f7efad'); cane.addColorStop(1, '#a7bb6d')
    g.fillStyle = cane; g.fill()
    g.save()
    g.clip()
    g.fillStyle = '#b5513d'; g.fillRect(21, 46, 39, 16)
    g.fillStyle = '#e58258'; g.fillRect(21, 48, 39, 6)
    line(g, 18, 111, 64, 111, 3, '#7e965c')
    line(g, 23, 112, 58, 112, 1, '#ebdf9c')
    line(g, 34, 16, 34, 42, 2, '#fff6ce')
    line(g, 29, 84, 26, 101, 2, '#fff6ce')
    g.restore()
    oval(g, 40, 13, 9, 4, '#83935b')
    oval(g, 40, 13, 5, 2, '#4f684d')
  }

  function back(g) {
    g.drawImage(scenery, 0, 0)
  }

  function drawPin(g, x, z, lean, angle) {
    if (z > 11.9 || Math.abs(x) > 3.75) return
    var p = project(x, z), s = p[2] * 0.87
    oval(g, p[0] + 3, p[1] + 1, (18 + lean * 29) * s, 7 * s, 'rgba(88,56,37,.27)')
    g.save()
    g.translate(p[0], p[1])
    var f = Math.cos(angle), d = Math.sin(angle)
    g.rotate(lean * f * 1.52)
    g.scale(s, s * (1 - 0.72 * lean * Math.abs(d)))
    g.drawImage(bamboo, -40, -139 + 25 * d * lean)
    g.restore()
  }

  function drawBall(g, x, z, way, spin, release, tick) {
    if (z > 11.65) return
    var p = project(x, z), s = Math.max(0.19, p[2] * 0.66) * (way === -1 || way === 1 ? 0.72 : 1)
    var y = p[1] - 37 * s
    var launch = release && release.length && tick < 9 && !kit.still
    if (launch) {
      var hand = frontPoint(release)
      var t = tick / 9
      p[0] = hand[0] + (p[0] - hand[0]) * t
      y = hand[1] + (y - hand[1]) * t - 13 * Math.sin(t * Math.PI)
      s = 0.36 + (s - 0.36) * t
    } else oval(g, p[0] + 4, p[1] + 2, 43 * s, 13 * s, 'rgba(88,56,37,.32)')
    g.save()
    g.translate(p[0], y)
    if (!kit.still) g.rotate(spin)
    g.drawImage(coconut, -48 * s, -48 * s, 96 * s, 96 * s)
    g.restore()
  }

  function marker(g, at) {
    var x = at * 0.01
    for (var i = 1; i < 8; i++) {
      var z = i * 0.95
      var p = project(x * (0.42 + 0.46 * z / 8), z)
      oval(g, p[0], p[1], p[2] * 8, p[2] * 4, i % 2 ? '#fff4cb' : '#c98150')
    }
    var tip = project(x * 0.90, 7.32)
    shape(g, [tip[0],tip[1]-15,tip[0]-15,tip[1],tip[0],tip[1]+8,tip[0]+15,tip[1]], INK)
    shape(g, [tip[0],tip[1]-10,tip[0]-10,tip[1],tip[0],tip[1]+5,tip[0]+10,tip[1]], GOLD)
  }

  var FRONT_X = 455, FRONT_Y = 524, FRONT_SCALE = 0.51
  function frontPoint(point) {
    return [FRONT_X + (point[0] - 480) * FRONT_SCALE, FRONT_Y + (point[1] - 516) * FRONT_SCALE]
  }

  function bowler(g, one, hand, holding) {
    if (!one || !one.here || !one.points) return
    g.save()
    g.translate(FRONT_X, FRONT_Y)
    g.scale(FRONT_SCALE, FRONT_SCALE)
    g.translate(-480, -516)
    var p = one.points
    if (!p[9] && !p[10] && p[1] && p[2]) {
      var x = (p[1][0] + p[2][0]) / 2
      var hip = p[7] && p[8] ? (p[7][1] + p[8][1]) / 2 : 333
      var seat = Math.min(394, Math.max(291, hip + 20))
      oval(g, x, 512, 68, 9, 'rgba(79,58,40,.27)')
      line(g, x - 42, seat, x - 55, 509, 17, '#784c39')
      line(g, x + 42, seat, x + 55, 509, 17, '#784c39')
      line(g, x - 48, seat + (509 - seat) * 0.6, x + 48, seat + (509 - seat) * 0.6, 11, '#a97149')
      box(g, x - 62, seat - 7, 124, 22, 8, '#d19758')
    }
    kit.art.drawPuppet(g, one.slot, p)
    g.restore()
    var wrist = one.points[5 + hand]
    if (holding && hand >= 0 && wrist) {
      var grip = frontPoint(wrist)
      g.drawImage(coconut, grip[0] - 17, grip[1] - 17, 34, 34)
    }
  }

  function octopus(g, cheering, at) {
    var t = kit.still ? 1 : at / (cheering ? 62 : 550)
    var height = cheering ? 1 + 4 * Math.abs(Math.sin(t / 2)) : Math.sin(t) * 2
    g.save()
    g.translate(875, 336 - height)
    g.scale(cheering ? 1.31 : 0.91, cheering ? 1.31 : 0.91)
    oval(g, 1, 44 + height, 58, 11, 'rgba(100,65,40,.26)')
    for (var i = 0; i < 8; i++) {
      var side = i < 4 ? -1 : 1, j = i % 4
      var x = side * (31 + j * 10), y = 44 - 4 * j
      if (cheering && j > 1) {
        y = -35 - j * 6
        x = side * (j === 3 ? 10 + 25 * (1 - Math.cos(t)) / 2 : 34 + 11 * Math.sin(t + j))
      }
      g.beginPath()
      g.moveTo(side * (10 + j * 4), 18)
      g.quadraticCurveTo(side * (19 + j * 13), 58 - j * 6, x, y)
      g.strokeStyle = INK; g.lineCap = 'round'; g.lineWidth = 15; g.stroke()
      g.strokeStyle = i % 2 ? '#d7809b' : '#ac658c'; g.lineWidth = 10; g.stroke()
      oval(g, x, y - 1, 2.8, 2.8, '#ffc0b1')
    }
    oval(g, 0, 2, 41, 34, INK)
    oval(g, 0, 0, 37, 30, '#ce7899')
    oval(g, -10, -15, 20, 10, '#eab0b7')
    oval(g, -13, 1, 4, 7, INK)
    oval(g, 13, 1, 4, 7, INK)
    oval(g, -23, 10, 6, 3, CORAL)
    oval(g, 23, 10, 6, 3, CORAL)
    g.beginPath()
    g.arc(0, 10, cheering ? 8 : 5, 0, Math.PI)
    g.strokeStyle = INK; g.lineWidth = 3; g.stroke()
    g.restore()
  }

  function sandBurst(g, tick, saved, strike) {
    if (kit.still || !saved && !strike) return
    var count = strike ? 23 : 8
    for (var i = 0; i < count; i++) {
      var t = (tick + (i % 4) * 4) % 52 / 52
      var drift = Math.sin(i * 159) * (strike ? 160 : 22)
      var x = (strike ? 590 : project(saved * 2.08, 7.4)[0]) + drift * (0.4 + t)
      var y = (strike ? 235 : 268) - 183 * t + 173 * t * t - i % 4 * 8
      oval(g, x, y, 2 + i % 4, 2 + i % 3, COLOURS[i % COLOURS.length])
    }
  }

  function name(view, i) {
    var id = view.roster && view.roster[i], players = view.players || []
    for (var j = 0; id && j < players.length; j++) {
      if (players[j].id === id) return kit.name(players[j]) || 'Player ' + (i + 1)
    }
    return view.names && view.names[i] || 'Player ' + (i + 1)
  }

  function cells(code) {
    var number = Math.floor(code / 1000), rolls = []
    for (var i = 0; number > 0 && i < 3; i++) {
      var n = number % 13
      rolls.push(n === 12 ? 'X' : n === 11 ? '/' : n === 1 ? '–' : String(n - 1))
      number = Math.floor(number / 13)
    }
    return rolls
  }

  function total(card) {
    for (var i = card.length - 1; i >= 0; i--) if (card[i] % 1000) return card[i] % 1000 - 1
    return 0
  }

  function cell(g, code, x, y, width, active) {
    g.fillStyle = active ? '#536e56' : '#28504a'
    g.fillRect(x, y, width, 43)
    line(g, x + 3, y + 20, x + width - 3, y + 20, 1, '#749283')
    var rolls = cells(code)
    rolls.forEach(function (mark, i) {
      label(g, mark, x + (i + 0.5) * width / 3, y + 11, 20, mark === 'X' || mark === '/' ? GOLD : CREAM, width / 3, 'center')
    })
    if (code % 1000) label(g, code % 1000 - 1, x + width / 2, y + 33, 20, CREAM, width - 4, 'center')
  }

  function board(g, view, cards, raw, bowler, frameNo, num, phase) {
    box(g, 24, 97, 303, 415, 18, '#784e3a')
    box(g, 28, 98, 295, 407, 15, '#e5b578')
    box(g, 34, 104, 283, 395, 10, WOOD)
    oval(g, 42, 112, 2.4, 2.4, GOLD)
    oval(g, 309, 112, 2.4, 2.4, GOLD)
    var color = COLOURS[bowler]
    label(g, 'COCONUT BOWLING', 53, 129, 17, MINT, 247)
    line(g, 52, 148, 298, 148, 1, EDGE)
    label(g, phase === NEXT ? 'NEXT UP' : 'AT THE LANE', 53, 173, 16, color)
    label(g, name(view, bowler), 53, 208, 40, CREAM, 240)
    var card = cards[bowler]
    var sub = 'Frame ' + (frameNo + 1) + ' of ' + num
    if (phase !== REACT) sub += '  ·  Roll ' + (cells(card[frameNo] || 0).length + 1)
    label(g, sub, 53, 244, 19, '#bbd1ba', 242)
    var start = Math.max(0, Math.min(frameNo - 2, num - 5))
    for (var i = start; i < Math.min(start + 5, num); i++) {
      var x = 52 + (i - start) * 50
      label(g, i + 1, x + 23, 276, 15, frameNo === i ? GOLD : '#b9d5c7', 41, 'center')
      cell(g, card[i] || 0, x, 288, 45, frameNo === i)
    }
    line(g, 52, 350, 298, 350, 1, EDGE)
    for (i = 0; i < cards.length; i++) {
      var y = 369 + i * 22
      oval(g, 57, y, 4, 4, COLOURS[i])
      label(g, name(view, i), 69, y, 19, i === bowler ? GOLD : CREAM, 147)
      var pending = cards[i].some(function (code) { return code % 1000 === 0 })
      label(g, pending ? 'So far ' + raw[i] : total(cards[i]), 298, y, 22, pending ? MINT : CREAM, 84, 'right')
    }
  }

  function finalBoard(g, view, cards, num, done, scores) {
    var width = Math.min(92, Math.floor(495 / num))
    var right = 244 + width * num
    var height = 137 + cards.length * 45
    var top = 88 + (6 - cards.length) * 15
    box(g, 32, top, right + 24 - 32, height + 7, 22, '#784e3a')
    box(g, 38, top + 1, right + 18 - 38, height, 17, '#e5b578')
    box(g, 45, top + 8, right + 11 - 45, height - 14, 13, WOOD)
    label(g, 'SCORECARD', 66, top + 35, 17, MINT)
    label(g, done === false ? 'Score so far' : 'Bowling complete!', 66, top + 70, 34, CREAM)
    for (var j = 0; j < num; j++) label(g, j + 1, 199 + j * width + (width - 4) / 2, top + 107, 15, MINT, width, 'center')
    label(g, 'Total', right, top + 107, 16, MINT, 48, 'right')
    cards.forEach(function (card, i) {
      var y = top + 122 + i * 45
      oval(g, 72, y + 20, 4, 4, COLOURS[i])
      label(g, name(view, i), 84, y + 20, 18, CREAM, 106)
      for (var j = 0; j < num; j++) cell(g, card[j] || 0, 199 + j * width, y, width - 4, false)
      label(g, scores ? scores[i] : total(card), right, y + 20, 27, GOLD, 40, 'right')
    })
  }

  function callout(g, main, sub, color, x, y) {
    x = x || 554
    y = y || 78
    var height = sub ? 86 : 62
    box(g, x - 168, y, 336, height + 3, 19, '#564334')
    box(g, x - 166, y - 3, 332, height, 17, INK)
    label(g, main, x, y + (sub ? 25 : 28), 40, color, 302, 'center')
    if (sub) label(g, sub, x, y + 60, 24, CREAM, 302, 'center')
  }

  function swingCoach(g, person, at) {
    var p = person && person.points
    var seated = p && (!p[9] && !p[10] || [0, 1].every(function (side) {
      var shoulder = p[1 + side], hip = p[7 + side], knee = p[9 + side]
      return shoulder && hip && knee && knee[1] - hip[1] < (hip[1] - shoulder[1]) * 0.4
    }))
    var reach = kit.still ? 1 : smooth((at % 2100 - 420) / 620)
    var angle = -0.25 + reach * 1.47
    var x = 839, y = 207
    box(g, 771, 164, 163, 140, 16, INK)
    if (seated) {
      line(g, x - 18, y + 51, x - 22, y + 83, 6, '#d19758')
      line(g, x + 15, y + 51, x + 15, y + 83, 6, '#d19758')
      line(g, x - 20, y + 51, x + 16, y + 51, 8, '#f1be76')
    }
    var knee = seated ? x + 29 : x + 11
    line(g, x, y + 43, knee, y + (seated ? 49 : 65), 11, MINT)
    line(g, knee, y + (seated ? 49 : 65), knee - (seated ? 1 : -3), y + 79, 9, MINT)
    line(g, x, y + 2, x, y + 44, 19, MINT)
    oval(g, x + 2, y - 15, 13, 13, CREAM)
    // The arrow gives a direction even with motion reduced.
    g.beginPath()
    g.arc(x, y, 58, 0.04, 1.52)
    g.strokeStyle = '#638d89'
    g.lineWidth = 3
    g.stroke()
    shape(g, [x+58,y-6,x+51,y+8,x+65,y+8], '#638d89')
    var handX = x + Math.sin(angle) * 49
    var handY = y + Math.cos(angle) * 49
    line(g, x, y, handX, handY, 9, GOLD)
    oval(g, handX, handY, 7, 7, CREAM)
  }

  function lane(g, values, from, mix, tick) {
    var detail = values[3], ball = values[4], pins = values[5], beforePins = from[5]
    var list = []
    for (var i = 0; i < pins.length; i += 4) {
      var p = pins.slice(i, i + 4)
      if (!kit.still && beforePins && beforePins.length === pins.length && from[3][3] === detail[3]) {
        p = p.map(function (v, j) { return j === 3 ? v : beforePins[i + j] + (v - beforePins[i + j]) * mix })
      }
      list.push(p)
    }
    if (ball.length) {
      var a = from[4]
      var share = !kit.still && a && a.length && from[3][3] === detail[3] ? mix : 1
      list.push([share === 1 ? ball[0] : a[0] + (ball[0] - a[0]) * share, share === 1 ? ball[1] : a[1] + (ball[1] - a[1]) * share, 0, ball[2], 1])
    }
    list.sort(function (a, b) { return b[1] - a[1] })
    list.forEach(function (p) {
      if (p[4]) drawBall(g, p[0] / 100, p[1] / 100, p[3], p[1] * 0.017, values[7], tick)
      else drawPin(g, p[0] / 100, p[1] / 100, p[2] / 100, p[3] / 100)
    })
  }

  function smooth(n) {
    n = Math.max(0, Math.min(1, n))
    return n * n * (3 - 2 * n)
  }

  function draw(g, now) {
    var values = now.newest, phase = values[0], row = values[1], frameNo = values[2], d = values[3], cards = values[6]
    if (!d || !cards || !cards[row]) { back(g); return }
    var view = now.view
    var pins = d[1], cue = d[2]
    var strike = phase === REACT && cue === STRIKE
    var before = now.from.length ? now.from : values
    var to = now.to[0] === phase && now.to[3][3] === d[3] ? now.to : values
    var share = !kit.still && before[0] === phase && before[3][3] === d[3] ? now.mix : 1
    var tick = share === 1 ? to[3][0] : before[3][0] + (to[3][0] - before[3][0]) * share
    var close = 0
    if (phase === ROLL && to[4].length) {
      var z = share === 1 ? to[4][1] : before[4][1] + (to[4][1] - before[4][1]) * share
      close = smooth((z - 545) / 175)
    }
    if (phase === REACT) close = 1 - smooth((tick - 8) / 23)
    if (kit.still) close = close >= 0.5 ? 1 : 0
    g.save()
    g.translate(575 + close * 24, 252 + close * 73)
    g.scale(1 + close, 1 + close)
    g.translate(-575, -252)
    back(g)
    lane(g, to, before, now.mix, tick)
    if (!now.isStill && (phase === AIM || phase === NEXT || phase === SETTLE || phase === ROLL && tick < 24)) {
      var hand = d[11], person = now.people[0]
      if (hand < 0 && person && person.points) {
        var left = person.points[5], right = person.points[6]
        hand = left && (!right || left[1] > right[1]) ? 0 : right ? 1 : -1
      }
      bowler(g, person, hand, phase === AIM || phase === SETTLE)
    }
    if (phase === AIM && !now.isStill) marker(g, d[5])
    g.restore()

    octopus(g, strike || phase === FINISH, now.at)
    if (phase === FINISH) {
      finalBoard(g, view, cards, d[10])
      return
    }
    board(g, view, cards, values[8], row, frameNo, d[10], phase)
    if (now.ms < 0 || now.isStill) return
    if (phase === NEXT) callout(g, d[6] ? 'Hold still' : 'Raise a hand', d[6] ? 'Stay in view for 3 seconds' : 'Step up for your turn', GOLD)
    else if (d[6] === 2 && (phase === SETTLE || phase === AIM)) {
      callout(g, 'Swing forward', 'Let your arm hang first', MINT)
      swingCoach(g, now.people[0], now.at)
    } else if (phase === SETTLE) callout(g, 'Get set', 'Hands down. Hold still.', CREAM)
    else if (phase === AIM) callout(g, 'Lean to aim.', 'Then swing!', MINT)
    else if (phase === ROLL && d[8]) {
      sandBurst(g, tick, tick < 103 ? d[8] : 0, false)
      callout(g, 'Back in!', '', GOLD)
    } else if (phase === REACT) {
      sandBurst(g, tick, false, strike)
      if (strike) callout(g, 'Strike!', '', GOLD)
      else if (cue === SPARE) callout(g, 'Spare!', '', MINT)
      else if (cue === GUTTER) callout(g, 'In the gutter!', '', CORAL)
      else if (cue === MISS) callout(g, 'Still standing', '', CREAM)
      else callout(g, pins + (pins === 1 ? ' pin!' : ' pins!'), '', GOLD)
    }
  }

  function rest(g, view, at) {
    octopus(g, Boolean(view.result && view.result.done), at)
    if (view.card && view.result) finalBoard(g, view, view.card, view.result.frames, view.result.done, view.result.scores)
  }

  function demo(g, ms, view) {
    back(g)
    var time = ms % 4400
    var swing = Math.max(0, Math.min(1, (time - 640) / 680))
    var shot = Math.max(0, Math.min(1, (time - 1270) / 1680))
    var tip = Math.max(0, Math.min(1, (shot - 0.72) * 4))
    for (var i = 3; i >= 0; i--) {
      for (var j = 0; j <= i; j++) drawPin(g, (j - i / 2) * 0.76 + tip * (j - i / 2) * 0.4, 8.4 + i * 0.67 + tip * 0.42, tip, j % 2 ? 0.3 : 2.8)
    }
    drawBall(g, shot * 0.23, shot * 11.3, 0, shot * 18)
    octopus(g, tip > 0.75, ms)
    box(g, 32, 96, 344, 398, 19, WOOD)
    label(g, 'COCONUT', 59, 139, 43, CREAM, 285)
    label(g, 'BOWLING', 59, 187, 49, GOLD, 285)
    label(g, 'Swing an arm to roll', 61, 237, 23, MINT, 279)
    g.save()
    g.translate(204, 477)
    g.scale(0.49, 0.49)
    g.translate(-480, -516)
    kit.art.drawPuppet(g, view.slots[0], kit.art.standIn({ x: 480, right: [556 + 22 * swing, 317 - 190 * swing] }))
    g.restore()
  }

  function frame(values) {
    var d = values[3]
    if (!d) return
    var phase = values[0]
    if (lastSound) {
      if (phase === AIM && lastSound[0] !== AIM) kit.sound('go')
      if (phase === ROLL && lastSound[0] === AIM) kit.sound('dash')
      if (phase === ROLL && d[8] && !lastSound[2]) kit.sound('splash')
      if (phase === ROLL && d[7] > lastSound[1]) kit.sound('bump')
      if (phase === REACT && lastSound[0] !== REACT) kit.sound(d[2] === STRIKE ? 'win' : d[2] === SPARE ? 'gold' : d[1] ? 'good' : 'blop')
    }
    lastSound = [phase, d[7], d[8]]
  }

  root.HafaBody.add('bowling', {
    title: 'Coconut Bowling',
    hideTime: true, rest: rest,
    mount: function (tools) {
      kit = tools
      scenery = kit.drawn(960, 540, beach)
      coconut = kit.drawn(96, 96, paintCoconut)
      bamboo = kit.drawn(80, 148, paintBamboo)
    },
    begin: function () { lastSound = null },
    back: back, demo: demo, draw: draw, frame: frame
  })
}(typeof window !== 'undefined' ? window : this))
