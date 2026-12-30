/* Goalkeeper's beach pitch. The round clock drives the kick and the flight; the newest outline always drives the keeper. */
(function (root) {
  'use strict'

  var kit, art, beach, nets, spectators, shooters, gloves, ballArt, sparks, chair, heard
  var INK = '#172e3a'
  var CREAM = '#fff5d9'
  var GOLDEN = '#ffcf59'
  var TEAL = '#166e73'
  var CORAL = '#ec6c4f'
  var SKY = '#94e2ed'
  var MINT = '#99f8db'
  var TAU = 2 * Math.PI
  var ROLL = 2, BOUNCE = 3, CURVE = 4, DOUBLE = 5, BALLOON = 6, GOLD = 7
  var SAVE = 1, CATCH = 2, GOAL = 3, OUT = 4
  var HAND = 1, HEAD = 2, BODY = 3, FOOT = 4
  var GOALS = { 1: [[175, 785]], 2: [[58, 461], [499, 902]] }
  var ANIMALS = ['Crab', 'Bird', 'Pig']
  var SHOTS = ['', '', 'Low roller', 'Bounce', 'Curve', 'Double shot', 'Balloon', 'Gold ball']

  function mix(a, b, p) { return a + (b - a) * p }
  function bound(p) { return Math.min(1, Math.max(0, p)) }
  function ease(p) { return p * p * (3 - 2 * p) }
  function oval(g, x, y, a, b, fill, ink) {
    art.oval(g, x, y, a, b)
    g.fillStyle = fill
    g.fill()
    if (ink) { g.strokeStyle = INK; g.lineWidth = ink; g.stroke() }
  }
  function shape(g, ps, fill, ink) {
    art.shape(g, ps)
    g.fillStyle = fill
    g.fill()
    if (ink) { g.strokeStyle = INK; g.lineWidth = ink; g.stroke() }
  }
  function line(g, ps, fill, width) {
    g.beginPath()
    g.moveTo(ps[0], ps[1])
    for (var i = 2; i < ps.length; i += 2) g.lineTo(ps[i], ps[i + 1])
    g.lineCap = g.lineJoin = 'round'
    g.strokeStyle = fill
    g.lineWidth = width
    g.stroke()
  }

  function cloud(g, x, y, s) {
    g.save()
    g.translate(x, y)
    g.scale(s, s)
    g.fillStyle = '#edffef'
    g.beginPath()
    g.moveTo(-80, 15)
    g.quadraticCurveTo(-84, -5, -56, -5)
    g.quadraticCurveTo(-50, -28, -24, -20)
    g.quadraticCurveTo(1, -49, 30, -19)
    g.quadraticCurveTo(68, -25, 70, 3)
    g.quadraticCurveTo(92, 5, 88, 15)
    g.closePath()
    g.fill()
    g.restore()
  }

  function palm(g, x, y, side, s) {
    g.save()
    g.translate(x, y)
    g.scale(side * s, s)
    g.beginPath()
    g.moveTo(-14, 0)
    g.quadraticCurveTo(-25, -120, 51, -196)
    g.lineTo(61, -187)
    g.quadraticCurveTo(5, -106, 13, 0)
    g.closePath()
    g.fillStyle = '#946744'
    g.fill()
    g.strokeStyle = '#264948'
    g.lineWidth = 4
    g.stroke()
    for (var i = 0; i < 5; i++) {
      var w = i / 5
      var a = w * w * 42
      line(g, [a - 7, -25 - i * 30, a + 7, -22 - i * 31], '#c28d55', 4)
    }
    g.translate(53, -190)
    for (var j = 0; j < 6; j++) {
      g.save()
      g.rotate(-2.95 + j * 0.51)
      g.beginPath()
      g.moveTo(0, 0)
      g.quadraticCurveTo(54, -54, 103, -9)
      g.quadraticCurveTo(53, -13, 0, 7)
      g.closePath()
      g.fillStyle = j % 2 ? '#247b67' : '#369378'
      g.fill()
      g.strokeStyle = '#245550'
      g.lineWidth = 3
      g.stroke()
      g.restore()
    }
    oval(g, 5, 4, 10, 13, '#a66b46', 3)
    g.restore()
  }

  function paintBeach(g) {
    g.lineJoin = 'round'
    var sky = g.createLinearGradient(0, 0, 0, 215)
    sky.addColorStop(0, '#5cb8d9')
    sky.addColorStop(1, '#d7f3df')
    g.fillStyle = sky
    g.fillRect(0, 0, 960, 225)
    oval(g, 677, 88, 78, 78, 'rgba(255,232,155,0.26)')
    oval(g, 677, 88, 61, 61, 'rgba(255,239,162,0.36)')
    oval(g, 677, 88, 44, 44, '#ffe6a5')
    cloud(g, 152, 116, 1.04)
    cloud(g, 359, 86, 0.53)
    cloud(g, 837, 119, 0.8)
    shape(g, [0, 166, 31, 148, 72, 150, 111, 137, 147, 149, 178, 168], '#78a9a0')
    shape(g, [660, 167, 741, 152, 789, 155, 834, 138, 889, 144, 960, 122, 960, 170], '#74a59d')

    var sea = g.createLinearGradient(0, 167, 0, 347)
    sea.addColorStop(0, '#298ba5')
    sea.addColorStop(1, '#72d8c2')
    g.fillStyle = sea
    g.fillRect(0, 167, 960, 185)
    g.fillStyle = 'rgba(236,255,232,.55)'
    g.fillRect(0, 167, 960, 2)
    for (var i = 0; i < 45; i++) {
      var y = 173 + i * 3.35
      var x = (i * 139 + 38) % 967
      oval(g, x, y, 12 + (i * 17) % 86, 0.8 + i / 22, i % 3 ? 'rgba(236,255,232,.22)' : 'rgba(16,102,124,.16)')
    }
    for (var b = 0; b < 3; b++) {
      var at = [47, 622, 910][b]
      var top = [203, 184, 210][b]
      shape(g, [at - 3, top - 20, at - 3, top + 3, at - 19, top + 3], '#ffefc9', 1.3)
      shape(g, [at + 1, top - 16, at + 16, top + 3, at + 1, top + 3], b % 2 ? CORAL : '#ffad57', 1.3)
      shape(g, [at - 23, top + 6, at + 21, top + 6, at + 12, top + 13, at - 15, top + 13], '#305b68', 1.5)
    }

    var sand = g.createLinearGradient(0, 322, 0, 540)
    sand.addColorStop(0, '#f0ca8d')
    sand.addColorStop(1, '#d8915a')
    g.beginPath()
    g.moveTo(0, 355)
    g.bezierCurveTo(285, 282, 590, 277, 960, 341)
    g.lineTo(960, 540)
    g.lineTo(0, 540)
    g.closePath()
    g.fillStyle = sand
    g.fill()
    g.strokeStyle = '#e9f5cf'
    g.lineWidth = 7
    g.stroke()

    g.beginPath()
    g.moveTo(0, 430)
    g.bezierCurveTo(270, 357, 602, 355, 960, 416)
    g.strokeStyle = 'rgba(255,237,182,.38)'
    g.lineWidth = 22
    g.stroke()
    for (var t = 0; t < 115; t++) {
      oval(g, (t * 139 + 51) % 963, 363 + (t * 67) % 177, 1 + t % 4, 0.8 + t % 3 * 0.32,
        t % 4 ? 'rgba(119,71,43,.13)' : 'rgba(255,244,211,.5)')
    }
    palm(g, 16, 355, 1, 1.02)
    palm(g, 944, 353, -1, 0.86)
    oval(g, 30, 356, 45, 6, 'rgba(49,79,60,.21)')
    oval(g, 924, 355, 36, 6, 'rgba(49,79,60,.21)')

    // Small stands, strung with the same canvas as the flags on the posts.
    for (var side = 0; side < 2; side++) {
      g.save()
      g.translate(side ? 960 : 0, 0)
      g.scale(side ? -1 : 1, 1)
      line(g, [31, 337, 33, 251, 144, 271, 143, 342], '#805439', 5)
      for (var f = 0; f < 4; f++) {
        var px = 36 + f * 26
        var py = 253 + f * 4.7
        shape(g, [px, py, px + 21, py + 4, px + 10, py + 25], [CORAL, GOLDEN, TEAL, '#fbac73'][f], 1.7)
      }
      shape(g, [7, 361, 147, 358, 166, 382, 0, 389], '#b7794a', 3)
      line(g, [0, 378, 153, 371], '#eda867', 4)
      g.restore()
    }
  }

  // Net strands bend around the impact; cache their resting shape so play and two-side setup stay cheap.
  function net(g, box, hit, force) {
    var left = box[0], right = box[1]
    var top = 99, bottom = 508
    var inset = 38, deep = 47
    var columns = Math.round((right - left) / 34), rows = 14
    function node(col, row, moves) {
      var u = col / columns, v = row / rows
      var x = mix(left + inset * v, right - inset * v, u)
      var y = mix(top + deep, bottom - 15, v)
      if (hit && col > 0 && col < columns && row > 0 && row < rows) {
        var dx = x - hit[0], dy = y - hit[1]
        var flex = force * Math.exp(-(dx * dx + dy * dy) / 7600)
        x += dx * flex * 0.58
        y += (dy * 0.7 + 48) * flex
      }
      if (moves) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
    shape(g, [left, top, right, top, right - inset, bottom - 15, left + inset, bottom - 15], 'rgba(16,89,106,.13)')
    g.beginPath()
    for (var c = 0; c <= columns; c++) {
      node(c, 0, true)
      if (hit) for (var r = 1; r < rows; r++) node(c, r, false)
      node(c, rows, false)
    }
    for (var row = 0; row <= rows; row++) {
      node(0, row, true)
      if (hit) for (var col = 1; col < columns; col++) node(col, row, false)
      node(columns, row, false)
    }
    g.strokeStyle = hit ? 'rgba(255,251,214,.76)' : 'rgba(246,255,229,.39)'
    g.lineWidth = hit ? 2.2 : 1.45
    g.stroke()
    g.beginPath()
    for (var k = 0; k < 9; k++) {
      var f = k / 8
      g.moveTo(mix(left, right, f), top)
      g.lineTo(mix(left, right, f), top + deep)
      g.moveTo(left, mix(top, bottom, f))
      g.lineTo(left + inset * f, mix(top + deep, bottom - 15, f))
      g.moveTo(right, mix(top, bottom, f))
      g.lineTo(right - inset * f, mix(top + deep, bottom - 15, f))
    }
    g.strokeStyle = 'rgba(255,255,226,.48)'
    g.lineWidth = 1.6
    g.stroke()
  }

  function postArt(g, box, trim) {
    var x = box[0], right = box[1], y = 99
    oval(g, x, 509, 28, 7, 'rgba(110,67,45,.28)')
    oval(g, right, 509, 28, 7, 'rgba(110,67,45,.28)')
    var rail = [x, 503, x, y, right, y, right, 503]
    line(g, rail, INK, 19)
    line(g, rail, CREAM, 12)
    line(g, [x + 2, 111, right - 2, 111], '#375a5d', 2.5)
    for (var i = 0; i < 5; i++) {
      var at = 130 + i * 89
      line(g, [x, at, x, at + 15], trim, 12)
      line(g, [right, at, right, at + 15], trim, 12)
    }
    line(g, [x, 504, x + 34, 519, right - 34, 519, right, 504], 'rgba(255,249,217,.79)', 2.7)
  }

  function scoreboard(g, score, turn, total) {
    g.save()
    g.translate(21, 21)
    g.rotate(-0.026)
    line(g, [18, -16, 35, 13, 151, 13, 167, -17], '#735238', 4)
    shape(g, [0, 11, 175, 6, 188, 20, 182, 63, 187, 81, 171, 90, 8, 88, 0, 70, 5, 43], '#9c5838', 5)
    shape(g, [4, 14, 175, 9, 182, 20, 177, 61, 6, 65, 9, 44], '#bc7b4d', 0)
    line(g, [6, 66, 178, 61], '#6f4233', 2)
    line(g, [12, 18, 65, 16, 78, 21, 107, 18], '#d39460', 2)
    oval(g, 16, 45, 3.3, 3.3, '#533d34')
    oval(g, 169, 40, 3.3, 3.3, '#533d34')
    kit.write(String(score), 49, 42, 40, CREAM)
    kit.write('POINTS', 121, 41, 20, CREAM)
    var spacing = 151 / (total - 1)
    var dot = Math.min(3.2, spacing * 0.33)
    function dots(first, last, colour) {
      if (first === last) return
      g.beginPath()
      for (var i = first; i < last; i++) {
        var x = 16 + i * spacing
        g.moveTo(x + dot, 75)
        g.arc(x, 75, dot, 0, TAU)
      }
      g.fillStyle = colour
      g.fill()
    }
    dots(0, turn, GOLDEN)
    dots(turn, total, '#694536')
    g.restore()
  }

  function paintChair(g) {
    var frame = [19, 174, 34, 65, 100, 65, 114, 174]
    line(g, frame, INK, 12)
    line(g, frame, '#be8054', 7)
    line(g, [26, 130, 107, 130], INK, 9)
    line(g, [26, 130, 107, 130], '#edb47b', 5)
    shape(g, [21, 14, 113, 14, 103, 71, 32, 71], '#397e7b', 5)
    shape(g, [18, 62, 117, 62, 111, 81, 24, 81], '#e8b578', 5)
    line(g, [28, 70, 107, 70], CREAM, 2)
  }

  function keeper(g, one, surprised) {
    var p = one.points
    if (!p || !p[1] || !p[2]) return
    var x = (p[1][0] + p[2][0]) / 2
    oval(g, x, 517, 52, 9, 'rgba(79,58,40,.27)')
    if (!p[9] && !p[10]) {
      var low = p[7] && p[8] ? (p[7][1] + p[8][1]) / 2 : 333
      var seat = Math.min(393, Math.max(291, low + 22))
      // The virtual chair grounds the upper-body outline when no knees are in the picture.
      g.drawImage(chair, x - 69, seat - 76, 137, 511 - (seat - 76))
    }
    art.drawPuppet(g, one.slot, p, { face: surprised ? 'wow' : 'happy', hands: [CORAL, CORAL] })
    for (var i = 0; i < 2; i++) {
      var hand = p[5 + i], elbow = p[3 + i] || p[1 + i]
      if (!hand) continue
      g.save()
      g.translate(hand[0], hand[1])
      g.rotate(Math.atan2(hand[0] - elbow[0], elbow[1] - hand[1]))
      g.drawImage(gloves[i], -26, -29, 52, 58)
      g.restore()
    }
  }

  function glove(g, x, y, scale, way, turn, colour) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.scale(way * scale, scale)
    g.beginPath()
    g.moveTo(-17, 20)
    g.quadraticCurveTo(-28, 13, -34, -3)
    g.quadraticCurveTo(-38, -17, -29, -18)
    g.quadraticCurveTo(-22, -19, -17, -6)
    g.lineTo(-20, -31)
    g.quadraticCurveTo(-21, -42, -13, -43)
    g.quadraticCurveTo(-6, -45, -4, -34)
    g.lineTo(-1, -22)
    g.lineTo(1, -42)
    g.quadraticCurveTo(2, -51, 10, -49)
    g.quadraticCurveTo(17, -49, 16, -36)
    g.lineTo(15, -22)
    g.lineTo(21, -34)
    g.quadraticCurveTo(26, -43, 32, -38)
    g.quadraticCurveTo(38, -36, 33, -25)
    g.lineTo(27, -9)
    g.quadraticCurveTo(34, -18, 39, -13)
    g.quadraticCurveTo(44, -10, 39, -1)
    g.lineTo(29, 16)
    g.quadraticCurveTo(25, 26, 16, 29)
    g.lineTo(14, 36)
    g.lineTo(-17, 33)
    g.closePath()
    art.inked(g, colour, 5.5)
    oval(g, 4, 4, 16, 14, CREAM, 3.1)
    shape(g, [-18, 25, 17, 29, 14, 44, -21, 40], GOLDEN, 4)
    g.restore()
  }

  function eye(g, x, y, size, look) {
    oval(g, x, y, size * 0.85, size, CREAM, 3.4)
    oval(g, x + look * size * 0.32, y + size * 0.05, size * 0.44, size * 0.52, INK)
    oval(g, x + look * size * 0.32 - 1.5, y - size * 0.14, size * 0.14, size * 0.13, '#ffffff')
  }

  function crab(g, mood, step) {
    for (var s = -1; s <= 1; s += 2) {
      for (var i = 0; i < 3; i++) {
        var foot = [s * (32 + i * 12), 0, s * (52 + i * 10), 7, s * (54 + i * 11), 16 + (i === 2 ? step * s : 0)]
        line(g, foot, INK, 11)
        line(g, foot, '#d86255', 6)
      }
      line(g, [s * 37, -5, s * 64, 0, s * 75, -23 - mood * 12], INK, 13)
      line(g, [s * 37, -5, s * 64, 0, s * 75, -23 - mood * 12], CORAL, 8)
      g.save()
      g.translate(s * 75, -24 - mood * 12)
      g.scale(s, 1)
      g.rotate(0.16 - mood * 0.31)
      g.beginPath()
      g.moveTo(0, 16)
      g.bezierCurveTo(-23, 16, -26, -3, -17, -20)
      g.quadraticCurveTo(-11, -32, -1, -32)
      g.quadraticCurveTo(-9, -9, 7, -10)
      g.quadraticCurveTo(14, -12, 14, -31)
      g.bezierCurveTo(36, -18, 27, 12, 0, 16)
      g.closePath()
      art.inked(g, CORAL, 4)
      oval(g, 12, 2, 7, 4, '#ffa080')
      g.restore()
    }
    oval(g, 0, -4, 53, 33, '#ee7256', 5)
    oval(g, 0, 8, 35, 14, '#ffb67f')
    for (var n = -1; n <= 1; n += 2) {
      line(g, [n * 18, -21, n * 22, -50], INK, 12)
      line(g, [n * 18, -21, n * 22, -50], CORAL, 7)
      eye(g, n * 22, -49, 14, 1)
      oval(g, n * 31, 1, 6, 4, '#d5564d')
    }
    oval(g, 5, 2, mood ? 10 : 6, mood ? 7 : 3, INK)
  }

  function bird(g, mood, stride) {
    var f = mood ? 19 : 5
    line(g, [-13, 2, -20 - stride, 22, -7 - stride, 22], INK, 5)
    line(g, [15, 2, 23 + stride, 18, 39 + stride, 18], INK, 5)
    shape(g, [-27, -9, -71, -22, -50, -32, -19, -31], '#268a87', 4)
    oval(g, 2, -14, 38, 29, '#60c7ac', 5)
    oval(g, 21, -15, 19, 22, '#d7efc8')
    shape(g, [-26, -15, -15 - f, -41 - f, 6, -27, 12, -11, -5, -4], '#23918d', 4)
    oval(g, 24, -49, 26, 24, '#fff0d1', 4.5)
    shape(g, [41, -53, 65, -48, 45, -38], '#f9a84f', 3.4)
    line(g, [13, -69, 21, -81, 28, -70], '#238980', 5)
    eye(g, 33, -53, 8.4, 1)
    oval(g, 25, -40, 7, 4, '#f6af8f')
  }

  function pig(g, mood, stride) {
    var step = stride * 0.75
    for (var i = 0; i < 4; i++) {
      var x = -37 + i * 21
      line(g, [x, -1, x + (i % 2 ? step : -step), 19], INK, 13)
      line(g, [x, -1, x + (i % 2 ? step : -step), 16], '#8c5046', 7)
    }
    oval(g, -12, -15, 54, 34, '#ac6c50', 5)
    for (var j = 0; j < 4; j++) {
      var px = -48 + j * 19
      shape(g, [px, -38 - j * 2, px + 5, -60 - j * 2, px + 14, -49 - j * 2, px + 18, -37 - j * 2], '#63473d', 3)
    }
    shape(g, [11, -45, 5, -77, 31, -65, 32, -41], '#d5926d', 4.5)
    shape(g, [18, -58, 13, -69, 25, -62, 26, -53], '#f2a790')
    oval(g, 34, -27, 38, 29, '#c1805f', 5)
    oval(g, 65, -21, 19, 14, '#eaa683', 4.5)
    oval(g, 66, -23, 3, 4.5, INK)
    oval(g, 75, -23, 2.3, 3.5, INK)
    eye(g, 37, -38, 10, 1)
    shape(g, [47, -12, 61, -7, 61, -21 - mood * 2], CREAM, 2.7)
    line(g, [-66, -21, -77, -25, -78, -36, -71, -37], INK, 3.8)
  }

  function animal(g, which, x, y, scale, facing, lean, mood, step) {
    g.save()
    g.translate(x, y)
    g.scale(facing * scale, scale)
    g.rotate(lean)
    g.lineJoin = 'round'
    if (which === 0) crab(g, mood, step)
    else if (which === 1) bird(g, mood, step)
    else pig(g, mood, step)
    g.restore()
  }

  function crowd(g, ms, cheer, still) {
    for (var i = 0; i < 8; i++) {
      var x = i < 4 ? 18 + i * 33 : 942 - (i - 4) * 33
      var y = 356 + i % 2 * 7
      var sway = still ? 0 : Math.sin(ms / (cheer ? 100 : 410) + i * 1.7)
      var size = 0.35 + (i % 2) * 0.045
      g.save()
      g.translate(x, y - Math.abs(sway) * (cheer ? 12 : 1.5))
      g.rotate(sway * (cheer ? 0.17 : 0.08))
      g.scale(i < 4 ? size : -size, size)
      g.drawImage(spectators[i % 3][cheer ? 1 : 0], -108, -94)
      g.restore()
    }
  }

  function paintBall(g, kind) {
    var gold = kind === GOLD
    var float = kind === BALLOON
    var r = 42
    g.translate(54, 54)
    if (float) {
      line(g, [0, r * 0.8, -r * 0.22, r * 1.24, r * 0.14, r * 1.68], INK, 2.5)
      oval(g, 0, 0, r * 0.88, r * 1.08, '#cb6ca1', 3.4)
      oval(g, -r * 0.24, -r * 0.36, r * 0.17, r * 0.32, '#ffd7e6')
    } else {
      oval(g, 0, 0, r, r, gold ? GOLDEN : CREAM, Math.max(2.6, r * 0.17))
      var trim = gold ? '#946128' : TEAL
      shape(g, [-r * 0.2, -r * 0.42, r * 0.39, -r * 0.23, r * 0.4, r * 0.36, -r * 0.08, r * 0.56, -r * 0.47, r * 0.12], trim)
      shape(g, [-r * 0.7, -r * 0.6, -r * 0.37, -r * 0.85, -r * 0.12, -r * 0.9, -r * 0.21, -r * 0.66, -r * 0.49, -r * 0.44], trim)
      shape(g, [r * 0.69, -r * 0.6, r * 0.49, -r * 0.52, r * 0.64, -r * 0.2, r * 0.92, -r * 0.15, r * 0.91, -r * 0.27], trim)
      shape(g, [r * 0.73, r * 0.47, r * 0.49, r * 0.55, r * 0.34, r * 0.87, r * 0.58, r * 0.75], trim)
      oval(g, -r * 0.41, -r * 0.38, r * 0.17, r * 0.1, '#ffffff')
    }
  }

  function ball(g, x, y, r, kind, roll) {
    var image = ballArt[kind === GOLD ? 1 : kind === BALLOON ? 2 : 0]
    var scale = r / 42
    g.save()
    g.translate(x, y)
    if (roll) g.rotate(roll)
    g.drawImage(image, -54 * scale, -54 * scale, 108 * scale, 132 * scale)
    g.restore()
  }

  function reactionGlove(g, x, y, scale, way, turn) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.drawImage(gloves[way > 0 ? 0 : 1], -44 * scale, -52 * scale, 88 * scale, 104 * scale)
    g.restore()
  }

  function launch(shot, balls, count) {
    var target = balls[0][0]
    var centre = count === 1 ? 480 : shot[1] ? 690 : 270
    var side = target < centre ? -1 : 1
    var x = count === 1 ? (side < 0 ? 175 : 785) : shot[1] ? 822 : 138
    var facing = count === 1 ? (target < x ? -1 : 1) : (shot[1] ? -1 : 1)
    return [x, 381, facing, count === 1 ? 1.18 : 0.91]
  }

  function flight(kind, x, y, from, t, i, still) {
    var swirl = Math.sin(t * Math.PI)
    var px = mix(from[0] + (i ? -14 : 0), x, t)
    var py = mix(from[1], y, t)
    if (kind === ROLL) py = mix(from[1], y, t * t)
    else if (kind === BOUNCE) py -= Math.abs(Math.sin(t * 3 * Math.PI)) * (1 - t) * 91
    else if (kind === CURVE) { px += from[2] * swirl * -82; py -= 36 * swirl }
    else if (kind === BALLOON) { px += (still ? 0 : Math.sin(t * 6 * Math.PI) * swirl * 26); py -= 45 * swirl }
    else py -= (kind === DOUBLE ? 47 + 21 * i : 69) * swirl
    return [px, py, 9 + t * t * 33]
  }

  function mark(g, x, y, progress) {
    // The warm rim closes in on the centre of the target, like an aperture.
    var hole = mix(40, 4, ease(progress))
    g.beginPath()
    g.arc(x, y, 46, 0, TAU)
    g.moveTo(x + hole, y)
    g.arc(x, y, hole, TAU, 0, true)
    g.fillStyle = 'rgba(255,182,58,.48)'
    g.fill()
    g.beginPath()
    g.arc(x, y, 46, 0, TAU)
    g.lineWidth = 8
    g.strokeStyle = INK
    g.stroke()
    g.lineWidth = 3
    g.strokeStyle = GOLDEN
    g.stroke()
    g.beginPath()
    g.arc(x, y, hole, 0, TAU)
    g.lineWidth = 2.6
    g.strokeStyle = '#65472d'
    g.stroke()
    line(g, [x - 46, y, x - 36, y], INK, 3)
    line(g, [x + 36, y, x + 46, y], INK, 3)
  }

  function paintStar(g, x, y, r, colour) {
    var edge = []
    for (var j = 0; j < 8; j++) {
      var t = j * TAU / 8
      var p = j % 2 ? r * 0.36 : r
      edge.push(x + Math.sin(t) * p, y + Math.cos(t) * p)
    }
    shape(g, edge, colour, 2.2)
  }

  function star(g, x, y, r, colour) {
    g.drawImage(sparks[colour === GOLDEN ? 1 : 0], x - r * 1.15, y - r * 1.15, r * 2.3, r * 2.3)
  }

  function hero(g, shot, balls, count, ms, still) {
    var from = launch(shot, balls, count)
    var x = from[0], y = from[1], facing = from[2], scale = from[3]
    var winding = bound((ms - shot[4]) / (shot[5] - shot[4]))
    var coiling = bound((ms - shot[5] + 400) / 400)
    var loading = ease(coiling)
    var release = ms >= shot[5] ? 1 - bound((ms - shot[5]) / 330) : 0
    var judged = balls.some(function (one) { return one[2] && ms - one[3] < 1050 })
    var dance = balls.some(function (one) { return one[2] === GOAL && ms - one[3] < 1400 })
    var stride = still ? 1 : Math.round(1 + Math.sin(winding * 19) * (1 - coiling))
    var up = still || !dance ? 0 : Math.abs(Math.sin(ms / 100)) * 27
    var tilt = bound((balls[0][1] - 125) / 280) * 0.30 - 0.17
    var lean = tilt + (ms < shot[5] ? -loading * 0.35 : release * 0.38)
    if (dance) lean += still ? -0.17 : Math.sin(ms / 104) * 0.27
    var run = (1 - ease(winding)) * 23 + (ms < shot[5] ? loading * 15 : -release * 11)
    var heroX = x - facing * (23 + run)
    oval(g, heroX, y + 23, 51 * scale, 9 * scale, 'rgba(83,66,47,.31)')
    g.save()
    g.translate(heroX, y + 1 - up + (ms < shot[5] ? loading * 8 : -release * 8))
    g.scale(facing * scale, scale)
    g.rotate(lean)
    var pose = release > 0 || judged || coiling > 0.45 && ms < shot[5] ? 1 : 0
    g.drawImage(shooters[shot[3]][pose][stride], -112, -97)
    g.restore()
    if (ms < shot[5]) {
      balls.forEach(function (_, i) { ball(g, x - i * 15, y - i * 13, 12, shot[2], 0) })
    }
  }

  function sandDust(g, from, elapsed, still) {
    if (still || elapsed < 0 || elapsed >= 450) return
    var t = elapsed / 450
    g.globalAlpha = (1 - t) * 0.8
    for (var i = 0; i < 6; i++) {
      var px = from[0] - from[2] * i * t * 11
      oval(g, px, from[1] + 6 - (i % 3) * 12 * t, 3 + i % 3 * 2, 2 + t * 5, CREAM)
    }
    g.globalAlpha = 1
  }

  function drift(x, y, from, elapsed, still) {
    var p = ease(bound(elapsed / 900))
    return [x + (still ? 0 : (x < from[0] ? -1 : 1) * 18 * p),
      mix(y, Math.min(492, y + 43), p), mix(42, 28, p)]
  }

  function incoming(g, shot, balls, count, ms, still, front) {
    var from = launch(shot, balls, count)
    var kind = shot[2]
    var t = bound((ms - shot[5]) / (shot[6] - shot[5]))
    if (!front) sandDust(g, from, ms - shot[5], still)
    balls.forEach(function (one, i) {
      var x = one[0], y = one[1]
      var out = one[2]
      if (!out || ms < one[3]) {
        var pending = ms - shot[6]
        if (front && pending < 420) {
          g.globalAlpha = 1 - bound((pending - 100) / 320)
          mark(g, x, y, t)
          g.globalAlpha = 1
        }
        if (ms < shot[5]) {
          if (!front) return
          // A short chalk-coloured hint near the ball connects the animal's gaze to that goal.
          g.globalAlpha = 0.65
          for (var j = 1; j <= 4; j++) {
            var cue = flight(kind, x, y, from, j * 0.075, i, true)
            oval(g, cue[0], cue[1], 4.8 - j * 0.55, 4.8 - j * 0.55, CREAM, 1.2)
          }
          g.globalAlpha = 1
          return
        }
        var p = pending > 0 ? drift(x, y, from, pending, still) : flight(kind, x, y, from, t, i, still)
        if (!front) {
          var ground = mix(from[1] + 14, Math.max(y + 10, 498), t)
          oval(g, p[0], ground, p[2] * 0.85, 3 + t * 5, 'rgba(77,58,41,.31)')
        }
        // The ball starts beyond the keepers. It only comes in front as it reaches their goal.
        if ((t >= 0.76 && pending < 105) !== front) return
        if (!still && t < 1) {
          for (var k = 1; k <= 5; k++) {
            g.globalAlpha = 0.5 - k * 0.078
            var tail = flight(kind, x, y, from, bound(t - k * 0.037), i, still)
            var size = tail[2] * (0.81 - k * 0.11)
            oval(g, tail[0], tail[1], size, size, kind === GOLD ? GOLDEN : CREAM)
          }
          g.globalAlpha = 1
        }
        ball(g, p[0], p[1], p[2], kind, still ? 0 : (t * 7 + i) * from[2])
      } else if (front === (out !== GOAL)) feedback(g, one, shot, from, ms, still)
    })
  }

  function feedback(g, one, shot, from, ms, still) {
    var x = one[0], y = one[1], out = one[2], part = one[4], kind = shot[2]
    var elapsed = ms - one[3]
    var p = drift(x, y, from, one[3] - shot[6], still)
    var t = bound(elapsed / 700)
    var way = x < 480 ? -1 : 1
    if (out === GOAL) {
      var bounce = still ? 0 : Math.sin(t * 9) * (1 - t) * 16
      ball(g, p[0] + (still ? 0 : way * t * 16), mix(p[1], Math.min(492, y + 134), still ? 0.76 : ease(t)) - bounce, mix(p[2], 19, t), kind, t * way)
      return
    }
    if (out === OUT) {
      if (t < 1) {
        g.globalAlpha = 1 - t
        ball(g, p[0], p[1] - (still ? 38 : t * 88), p[2] * (1 - t * 0.4), kind, 0)
        g.globalAlpha = 1
      }
      return
    }

    var handoff = still ? 1 : ease(bound(elapsed / 120))
    var contactX = mix(p[0], x, handoff), contactY = mix(p[1], y, handoff)
    if (out === CATCH && elapsed < 820) {
      ball(g, contactX, contactY - 5 * handoff, mix(p[2], 38, handoff), kind, 0)
      reactionGlove(g, x - 42, y + 20, 0.76, 1, -0.88)
      reactionGlove(g, x + 42, y + 20, 0.76, -1, 0.88)
    } else if (out === SAVE && t < 1) {
      if (!still) ball(g, contactX + way * t * 124, contactY - t * 142 + t * t * 37, mix(mix(p[2], 44, handoff), 9, t), kind, way * t * 6)
      if (part === HAND) reactionGlove(g, x - way * 12, y + 19, 0.72, way, way * -0.37)
    }
    if (elapsed < 590) {
      var spread = still ? 0.35 : ease(t)
      for (var i = 0; i < 5; i++) {
        var a = -Math.PI + i * 0.62
        var r = 49 + spread * 31
        star(g, x + Math.cos(a) * r, y + Math.sin(a) * r, 7 + i % 2 * 5, kind === GOLD ? GOLDEN : MINT)
      }
    }
  }

  function reaction(shot, balls, ms) {
    var active = balls.filter(function (one) { return one[2] && ms >= one[3] && ms - one[3] < 1430 })
    if (active.length === 0 || active.length !== balls.length) return ''
    var hits = active.filter(function (one) { return one[2] === SAVE || one[2] === CATCH }).length
    if (hits === 2) return 'Double save!'
    if (active.some(function (one) { return one[2] === CATCH })) return shot[2] === GOLD ? 'Caught! +4' : 'Caught! +2'
    if (hits) {
      var saved = active.filter(function (one) { return one[2] === SAVE })[0]
      var name = saved[4] === HEAD ? 'Header!' : saved[4] === FOOT ? 'Foot save!' : saved[4] === BODY ? 'Body block!' : 'Smack!'
      return shot[2] === GOLD ? (saved[4] === HAND ? 'Gold save!' : name) + ' +3' : name + ' +1'
    }
    return active.some(function (one) { return one[2] === GOAL }) ? 'Goal!' : 'Ball out!'
  }

  function back(g) { g.drawImage(beach, 0, 0) }

  function field(g, count, ms, lanes, still) {
    back(g)
    var cheer = lanes.some(function (lane) { return lane && reaction(lane[0], lane[1], ms) })
    crowd(g, ms, cheer || ms > 73600, still)
    GOALS[count].forEach(function (box, i) {
      var lane = lanes[i]
      var goal = null
      if (lane) lane[1].forEach(function (one) {
        if (one[2] === GOAL && ms >= one[3] && ms - one[3] < 620) goal = one
      })
      if (goal) {
        net(g, box, goal, still ? 0.62 : (1 - (ms - goal[3]) / 620) * 1.28)
        postArt(g, box, i ? TEAL : CORAL)
      } else g.drawImage(nets[count][i], 0, 0)
    })
  }

  function draw(g, now) {
    var show = now.newest
    var ms = now.ms
    var still = kit.still
    var count = now.people.length === 2 ? 2 : 1
    var board = show[0] || [0, 0, 0, count, count === 2 ? 32 : 18]
    count = board[3]
    var lanes = (show[1] || []).map(function (lane) { return lane.length && ms >= lane[0][4] ? lane : null })
    field(g, count, ms, lanes, still)
    // Preserve the indexes for the net and both keepers even when only the right lane has a shot.
    lanes.forEach(function (lane) {
      if (!lane) return
      hero(g, lane[0], lane[1], count, ms, still)
      incoming(g, lane[0], lane[1], count, ms, still, false)
    })
    now.people.forEach(function (one, i) {
      var lane = lanes[i]
      var surprised = lane && lane[1].some(function (b) { return b[2] === GOAL && ms - b[3] < 820 })
      keeper(g, one, surprised)
    })
    lanes.forEach(function (lane) {
      if (!lane) return
      var shot = lane[0], balls = lane[1]
      incoming(g, shot, balls, count, ms, still, true)
      var message = reaction(shot, balls, ms)
      var label = shot[7] ? (shot[2] === GOLD ? 'Gold penalty' : 'Penalty') : SHOTS[shot[2]]
      var at = count === 1 ? 480 : shot[1] ? 690 : 270
      var heading = count === 1 ? 480 : shot[1] ? 666 : 324
      if (label) kit.fit(label, heading, 69, 30, 196, shot[2] === GOLD ? GOLDEN : CREAM)
      if (message) kit.fit(message, at, 462, 60, count === 1 ? 640 : 355, message === 'Goal!' ? CREAM : GOLDEN)
      else if (ms < shot[5]) kit.write(ANIMALS[shot[3]] + ' lines up', at, 462, 32, CREAM)
    })
    if (!lanes.some(function (lane) { return Boolean(lane) }) && ms >= 73600) {
      kit.write('Full time!', 480, 460, 74, GOLDEN)
      for (var s = 0; s < 8; s++) star(g, 74 + s * 116, 309 + s % 3 * 53 + (still ? 0 : Math.sin(ms / 250 + s) * 9), 12 + s % 2 * 9, MINT)
    }
    scoreboard(g, board[0], board[2], board[4])
  }

  function demo(g, ms, view) {
    var count = view.people === 2 ? 2 : 1
    var t = kit.still ? 3100 : ms % 4600
    var x = count === 2 ? 270 : 480
    var shot = [1, 0, 1, 0, 0, 1250, 2850, 0]
    var hand = [x - 138, count === 2 ? 165 : 119]
    var hit = t >= 2850
    var balls = [[hand[0], hand[1], hit ? SAVE : 0, 2850, HAND]]
    field(g, count, t, [[shot, balls]], kit.still)
    hero(g, shot, balls, count, t, kit.still)
    incoming(g, shot, balls, count, t, kit.still, false)
    var reaching = ease(bound((t - 960) / 990))
    var left = [mix(x - 75, hand[0], reaching), mix(308, hand[1], reaching)]
    keeper(g, { slot: view.slots[0], points: art.standIn({ x: x, left: left }) })
    if (count === 2) keeper(g, { slot: view.slots[1], points: art.standIn({ x: 690 }) })
    incoming(g, shot, balls, count, t, kit.still, true)
    scoreboard(g, hit ? 1 : 0, 1, count === 2 ? 32 : 18)
    kit.write(hit ? 'Smack!' : 'Reach to save it', 480, 475, 63, GOLDEN)
  }

  function reset() { heard = [null, null] }

  function frame(show, now) {
    if (now.isStill) return
    var lanes = show[1] || []
    lanes.forEach(function (lane, i) {
      if (!lane.length) return
      var shot = lane[0], balls = lane[1]
      var n = shot[0]
      if (!heard[i] || n !== heard[i].n) heard[i] = { n: n, kick: now.ms > shot[5] + 220, result: [false, false] }
      var seen = heard[i]
      if (!seen.kick && now.ms >= shot[5]) { seen.kick = true; kit.sound('keeperKick') }
      balls.forEach(function (one, j) {
        if (!one[2] || seen.result[j]) return
        seen.result[j] = true
        if (now.ms - one[3] > 290) return
        if (one[2] === SAVE || one[2] === CATCH) {
          kit.sound('keeperSmack')
          if (shot[2] === GOLD) kit.sound('gold')
          else if (one[2] === CATCH) kit.sound('good')
        } else if (one[2] === GOAL) kit.sound('keeperCrowd')
      })
    })
  }

  root.HafaBody.add('keeper', {
    title: 'Watch the shot!',
    mount: function (tools) {
      kit = tools
      art = kit.art
      beach = kit.drawn(960, 540, paintBeach)
      chair = kit.drawn(137, 183, paintChair)
      gloves = [1, -1].map(function (side) {
        return kit.drawn(88, 104, function (g) { glove(g, 44, 52, 1, side, 0, CORAL) })
      })
      ballArt = [ROLL, GOLD, BALLOON].map(function (kind) {
        return kit.drawn(108, 132, function (g) { paintBall(g, kind) })
      })
      sparks = [MINT, GOLDEN].map(function (colour) {
        return kit.drawn(46, 46, function (g) { paintStar(g, 23, 23, 20, colour) })
      })
      shooters = [0, 1, 2].map(function (which) {
        return [0, 1].map(function (mood) {
          return [-13, 0, 13].map(function (stride) {
            return kit.drawn(224, 130, function (g) { animal(g, which, 112, 97, 1, 1, 0, mood, stride) })
          })
        })
      })
      spectators = [0, 1, 2].map(function (which) {
        return [0, 1].map(function (cheer) {
          return kit.drawn(216, 124, function (g) { animal(g, which, 108, 94, 1, 1, 0, cheer, cheer ? 7 : 0) })
        })
      })
      nets = {}
      Object.keys(GOALS).forEach(function (count) {
        nets[count] = GOALS[count].map(function (box, i) {
          return kit.drawn(960, 540, function (g) { net(g, box, null, 0); postArt(g, box, i ? TEAL : CORAL) })
        })
      })
      reset()
    },
    unmount: function () { kit = art = beach = nets = spectators = shooters = gloves = ballArt = sparks = chair = heard = null },
    back: back, demo: demo, begin: reset, frame: frame, draw: draw
  })
}(typeof window !== 'undefined' ? window : this))
