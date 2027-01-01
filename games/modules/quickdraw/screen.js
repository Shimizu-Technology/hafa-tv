(function (root) {
  'use strict'

  var WAIT = 0, FAKE = 1, GO = 2, REPLAY = 3, END = 4
  var RESET = 0, EARLY = 2, TWICE = 3, OUT = 4, HIT = 5, RETURNING = 6
  var LEFT = 1, RIGHT = 2, DRAW = 3
  var HAND = 0, BOTH = 1, CLAP = 2, DUCK = 3, HOP = 4, STRETCH = 5, FISH = 6, OPPOSITE = 7
  var INK = '#163837', CREAM = '#fff4ce', YELLOW = '#ffd274', RED = '#a8393b'
  var GREEN = '#187669', BLUE = '#55cce5', SHADOW = 'rgba(102,65,42,.24)'
  var WORDS = ['Raise!', 'Both!', 'Clap!', 'Duck!', 'Hop!', 'Stretch!', 'Point!', 'Duck!']
  var VILLAGERS = ['Auntie', 'Postie', 'Baker', 'Fisher', 'Coach', 'Captain', 'Grandma']
  var HATS = ['#ed8055', '#9a83bc', '#f6da7e', '#62b7a3', '#f187a4', '#7db9d6', '#ffbb58']
  var kit, art, village, geckos, stool, tiles, fakeTiles, hats, shown, beat, called

  function shape(g, points, fill, stroke, wide) {
    g.beginPath()
    g.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1])
    g.closePath()
    g.fillStyle = fill
    g.fill()
    if (stroke) {
      g.strokeStyle = stroke
      g.lineWidth = wide || 3
      g.lineJoin = 'round'
      g.stroke()
    }
  }

  function oval(g, x, y, w, h, fill, stroke, wide) {
    g.save()
    g.translate(x, y)
    g.scale(w, h)
    g.beginPath()
    g.arc(0, 0, 1, 0, Math.PI * 2)
    g.restore()
    g.fillStyle = fill
    g.fill()
    if (stroke) {
      g.strokeStyle = stroke
      g.lineWidth = wide || 3
      g.stroke()
    }
  }

  function line(g, points, colour, wide) {
    g.beginPath()
    g.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1])
    g.strokeStyle = colour
    g.lineWidth = wide
    g.lineCap = g.lineJoin = 'round'
    g.stroke()
  }

  function house(g, x, y, size, roof, wall) {
    g.save()
    g.translate(x, y)
    g.scale(size, size)
    shape(g, [-27, 28, 169, 28, 141, 52, -50, 50], SHADOW)
    shape(g, [0, -44, 129, -44, 129, 34, 0, 34], wall, INK)
    shape(g, [89, -43, 129, -43, 129, 34, 89, 34], '#b97450', INK)
    shape(g, [-14, -42, 25, -90, 99, -90, 145, -42], roof, INK, 4)
    shape(g, [25, -90, 55, -90, 96, -32, -14, -42], '#f3b661', INK, 4)
    for (var i = 0; i < 5; i += 1) line(g, [10 + i * 15, -47, 35 + i * 11, -77], 'rgba(90,60,49,.3)', 2)
    shape(g, [13, -24, 44, -24, 44, 4, 13, 4], '#397476', INK)
    line(g, [13, -10, 44, -10], CREAM, 2)
    shape(g, [58, -10, 80, -10, 80, 34, 58, 34], '#599588', INK)
    line(g, [62, 12, 67, 12], YELLOW, 3)
    g.restore()
  }

  function palm(g, x, y, size) {
    g.save()
    g.translate(x, y)
    g.scale(size, size)
    line(g, [0, 0, 9, -43, 12, -98, 2, -132], '#654735', 14)
    line(g, [2, -3, 12, -45, 15, -98, 5, -132], '#bc8953', 7)
    var leaves = [[-66, -110], [-59, -144], [-43, -169], [18, -175], [56, -158], [70, -126], [43, -94]]
    leaves.forEach(function (end, i) {
      var x = end[0], y = end[1]
      shape(g, [1, -131, x * 0.44, (y - 132) / 2 - 17, x, y, x * 0.53, (y - 132) / 2 + 6], i % 2 ? '#548c65' : '#74a76a', '#426c56', 2)
    })
    oval(g, 8, -126, 8, 10, '#966139', INK, 2)
    g.restore()
  }

  function paintVillage(g) {
    var sky = g.createLinearGradient(0, 0, 0, 245)
    sky.addColorStop(0, '#8acfcc')
    sky.addColorStop(1, '#ecedd0')
    g.fillStyle = sky
    g.fillRect(0, 0, 960, 245)
    oval(g, 128, 87, 65, 65, 'rgba(255,241,157,.42)')
    oval(g, 128, 87, 51, 51, '#fff1a2')
    shape(g, [0, 179, 100, 161, 189, 176, 270, 158, 353, 181, 440, 189, 558, 174, 710, 181, 815, 156, 960, 172, 960, 272, 0, 272], '#86ad95')
    shape(g, [0, 197, 960, 192, 960, 301, 0, 304], '#6dac9f')
    shape(g, [0, 232, 244, 241, 485, 225, 715, 240, 960, 217, 960, 320, 0, 329], '#85c4ac')
    line(g, [0, 260, 136, 257, 261, 263, 507, 251, 716, 261, 960, 241], '#d6e8bd', 3)
    shape(g, [0, 284, 161, 273, 395, 291, 593, 272, 786, 281, 960, 269, 960, 540, 0, 540], '#e3b880')
    shape(g, [0, 352, 116, 325, 225, 337, 399, 301, 554, 312, 655, 297, 825, 315, 960, 325, 960, 540, 0, 540], '#f2cf91')
    for (var i = 0; i < 75; i += 1) {
      var x = (i * 167 + 39) % 960, y = 313 + (i * 61) % 227
      oval(g, x, y, 2 + i % 4, 0.7 + i % 3 * 0.3, i % 2 ? '#e5b77b' : '#ffe5a9')
    }
    palm(g, 77, 292, 1.55)
    palm(g, 820, 291, 1.21)
    palm(g, 909, 287, 1.37)
    house(g, 18, 290, 0.96, '#c9674d', '#f5d092')
    house(g, 147, 270, 0.53, '#5fa593', '#e4c18a')
    house(g, 774, 304, 0.75, '#6ba499', '#ecca86')
    house(g, 864, 291, 0.86, '#c87253', '#f3c485')
    line(g, [33, 170, 100, 196, 171, 201, 234, 193, 292, 170], '#79563c', 2)
    line(g, [663, 170, 724, 195, 804, 204, 881, 193, 940, 173], '#79563c', 2)
    for (var k = 0; k < 7; k += 1) {
      var dx = 52 + k * 32, dy = 178 + 24 * Math.sin(k / 6 * Math.PI)
      shape(g, [dx, dy, dx + 17, dy + 3, dx + 6, dy + 22], HATS[k], '#966f52', 1)
      shape(g, [dx + 636, dy + 4, dx + 653, dy + 7, dx + 643, dy + 26], HATS[6 - k], '#966f52', 1)
    }
    ;[257, 704].forEach(function (x) {
      oval(g, x, 478, 143, 48, '#ebc084')
      oval(g, x, 474, 142, 46, '#f5dba2', '#d2a36c', 3)
      line(g, [x - 98, 480, x - 78, 484, x - 42, 485], '#fff1bf', 3)
    })
    oval(g, 482, 471, 76, 15, SHADOW)
    shape(g, [424, 385, 536, 385, 532, 440, 520, 468, 439, 468, 428, 443], '#b67c53', INK, 4)
    oval(g, 480, 386, 57, 12, '#e6b17a', INK, 4)
    line(g, [455, 400, 459, 460], '#925a43', 3)
    line(g, [508, 400, 503, 460], '#925a43', 3)
    line(g, [429, 417, 467, 421, 504, 422, 534, 417], INK, 5)
    line(g, [432, 444, 468, 449, 505, 449, 531, 444], '#744d3d', 5)
  }

  function paintGecko(g, mood) {
    var skin = mood === 3 ? '#75bbaa' : '#7ab44f'
    g.save()
    g.translate(108, 94)
    g.beginPath()
    g.moveTo(-13, 25)
    g.bezierCurveTo(-36, 57, -102, 33, -89, 8)
    g.bezierCurveTo(-82, -3, -70, 4, -73, 10)
    g.bezierCurveTo(-61, 25, -23, 23, -26, 7)
    g.closePath()
    g.fillStyle = skin
    g.fill()
    g.strokeStyle = INK
    g.lineWidth = 4
    g.stroke()
    oval(g, 0, 12, 33, 27, skin, INK, 4)
    oval(g, 5, 18, 16, 18, '#cde280')
    line(g, [-17, 26, -30, 48, -43, 43], INK, 9)
    line(g, [17, 26, 30, 47, 42, 43], INK, 9)
    line(g, [-17, 26, -30, 48, -43, 43], skin, 5)
    line(g, [17, 26, 30, 47, 42, 43], skin, 5)
    var arm = mood === 1 ? -53 : mood === 2 ? -27 : 25
    line(g, [17, 3, 39, 15, 47, arm], INK, 10)
    line(g, [17, 3, 39, 15, 47, arm], skin, 6)
    oval(g, -1, -23, 43, 31, skin, INK, 4)
    for (var side = -1; side <= 1; side += 2) {
      oval(g, side * 21 - 3, -46, 18, mood === 0 ? 11 : 20, CREAM, INK, 4)
      oval(g, side * 21 + (mood === 2 ? -6 : 2), mood === 0 ? -43 : -45, 6, 8, INK)
    }
    if (mood === 3) {
      oval(g, 0, -15, 14, 11, INK)
      oval(g, 2, -10, 7, 4, '#ef886b')
    } else line(g, [-12, -16, 0, -10, 14, -17], INK, 3)
    oval(g, -26, -20, 5, 3, '#d9df73')
    oval(g, 27, -20, 5, 3, '#d9df73')
    if (mood === 1) {
      shape(g, [44, -52, 46, -66, 61, -63, 58, -52], YELLOW, INK)
      line(g, [53, -72, 54, -84], YELLOW, 4)
      line(g, [66, -68, 75, -76], YELLOW, 4)
    }
    if (mood === 2) line(g, [-19, 2, -31, -10, -40, -25], INK, 6)
    g.restore()
  }

  function bird(g, x, y, wing, fill) {
    shape(g, [x - 42, y + 3, x - 16, y - 5, x + 3, y, x + 18, y - 3, x + 41, y - 13,
      x + 25, y + 10, x + 3, y + 14, x - 21, y + 11], fill, INK, 2.6)
    shape(g, [x - 10, y + 5, x + 1, y - wing, x + 22, y - wing - 2, x + 9, y + 7], CREAM, INK, 2)
    oval(g, x + 22, y + 1, 2.6, 2.6, INK)
  }

  function fish(g, x, y, side, scale) {
    g.save()
    g.translate(x, y)
    g.scale(side * scale, scale)
    shape(g, [-20, 2, -42, -13, -41, 15, -22, 8], '#f99b61', INK)
    oval(g, 1, 0, 27, 15, '#ffbb68', INK)
    shape(g, [-14, 0, 2, 0, -9, 12], '#e57b50', INK, 2)
    oval(g, 15, -4, 5, 5, CREAM, INK, 2)
    oval(g, 17, -4, 2, 2, INK)
    g.restore()
  }

  function figureIcon(g, x, y, move, way, colour) {
    var duck = move === 3 || move === 7
    var hop = move === 4
    var top = y - (duck ? 12 : hop ? 61 : 44)
    var arms = [[-28, 23], [28, 23]]
    if (move === 0 || move === 1) arms[0] = [-24, -32]
    if (move === 1) arms[1] = [24, -32]
    if (move === 5 || move === 6) arms[way < 0 ? 0 : 1] = [way * 44, 0]
    if (duck) arms = [[-32, 14], [32, 14]]
    oval(g, x, top - 17, 11, 11, colour)
    line(g, [x, top, x, top + 24], colour, 9)
    if (move !== CLAP) line(g, [x + arms[0][0], top + arms[0][1], x, top + 5, x + arms[1][0], top + arms[1][1]], colour, 7)
    line(g, [x - 17, top + (duck ? 34 : 50), x, top + 23, x + 17, top + (duck ? 34 : 50)], colour, 7)
    if (move === CLAP) {
      for (var side = -1; side <= 1; side += 2) {
        line(g, [x + side * 11, top - 3, x + side * 31, top + 15, x, top + 5], colour, 6)
        oval(g, x + side * 7, top - 3, 8, 7, '#ffcc72', colour, 2.6)
        line(g, [x + side * 25, top - 21, x + side * 19, top - 13], '#c27729', 3)
        line(g, [x + side * 34, top - 9, x + side * 25, top - 6], '#c27729', 3)
      }
    }
    if (hop) line(g, [x - 21, y + 3, x + 21, y + 3], colour, 3)
    if (move === 5 || move === 6) fish(g, x + way * 60, top - 24, way, 0.49)
  }

  function board(g, x, y, w, h, fill, frame) {
    var corner = 13
    shape(g, [x + corner, y + 6, x + w - corner, y + 6, x + w + 4, y + corner + 6,
      x + w + 4, y + h - corner + 6, x + w - corner, y + h + 6, x + corner, y + h + 6, x + 4, y + h - corner + 6, x + 4, y + corner + 6], SHADOW)
    shape(g, [x + corner, y, x + w - corner, y, x + w, y + corner, x + w, y + h - corner,
      x + w - corner, y + h, x + corner, y + h, x, y + h - corner, x, y + corner], fill, frame || INK, 4)
  }

  function plaque(g, label, x, y, w, small, fill) {
    board(g, x - w / 2, y - 22, w, 43, fill || '#284e49')
    kit.fit(label, x, y, small, w - 14, CREAM)
  }

  function signWord(g, word) {
    g.font = '900 32px "Helvetica Neue", Helvetica, Arial, sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.strokeStyle = INK
    g.lineJoin = 'round'
    g.lineWidth = 7
    g.strokeText(word, 122, 31)
    g.fillStyle = CREAM
    g.fillText(word, 122, 31)
  }

  function paintTile(g, move, on, way) {
    var fill = on ? GREEN : '#895a36'
    board(g, 7, 5, 230, 186, fill)
    shape(g, [30, 56, 215, 56, 220, 128, 208, 159, 32, 159, 22, 132], on ? '#c9efd1' : '#ffe7b0', INK, 3)
    if (move === 6) {
      if (!on && way !== 0) fish(g, 122, 96, way, 0.91)
      ;[-1, 1].forEach(function (side) {
        if (way !== 0 && side !== way) return
        if (!on && way === 0) fish(g, 122 + side * 37, 95, side, 0.47)
        var tip = 122 + side * 80
        var end = 122 + side * 65
        line(g, [122 + side * 51, 96, tip, 96, end, 86], INK, 5)
        line(g, [tip, 96, end, 106], INK, 5)
      })
    } else if (move === 7) {
      figureIcon(g, 73, 145, 1, way, INK)
      line(g, [45, 79, 101, 145], RED, 8)
      line(g, [102, 79, 48, 145], RED, 8)
      figureIcon(g, 168, 123, 3, way, INK)
    } else figureIcon(g, 122, move === CLAP ? 137 : 123, move, way, INK)
    signWord(g, WORDS[move])
    if (on) {
      line(g, [20, 171, 30, 180, 45, 163], '#cdffc2', 6)
      line(g, [203, 171, 212, 180, 226, 163], '#cdffc2', 6)
    } else {
      line(g, [28, 165, 40, 165, 40, 180, 28, 180, 28, 165], YELLOW, 3)
      line(g, [206, 165, 218, 165, 218, 180, 206, 180, 206, 165], YELLOW, 3)
    }
  }

  function tile(move, on, way) {
    // Only Point and Stretch change with direction, and no duel uses more than two signs. The first frame after
    // changing stations can draw two new cards within the TV budget.
    var direction = move === 5 || move === 6 ? way : 0
    var key = move + '/' + on + '/' + direction
    if (!tiles[key]) tiles[key] = kit.drawn(244, 199, function (g) { paintTile(g, move, on, direction - 1) })
    return tiles[key]
  }

  function paintFake(g, kind) {
    board(g, 7, 5, 230, 186, RED)
    shape(g, [92, 51, 152, 51, 177, 77, 177, 130, 152, 155, 92, 155, 67, 130, 67, 77], '#ffe6ba', INK, 4)
    if (kind === 1) bird(g, 122, 107, 30, '#ecb267')
    else shape(g, [122, 68, 134, 94, 160, 99, 140, 117, 142, 143, 122, 130, 99, 143, 104, 116, 85, 98, 111, 93], YELLOW, INK)
    line(g, [82, 71, 162, 135], RED, 9)
    signWord(g, kind === 1 ? 'Gull!' : 'Now?')
    line(g, [115, 166, 115, 180], CREAM, 6)
    line(g, [129, 166, 129, 180], CREAM, 6)
  }

  function paintStool(g) {
    line(g, [17, 112, 29, 25, 72, 25, 84, 112], INK, 10)
    line(g, [17, 112, 29, 25, 72, 25, 84, 112], '#aa704a', 5)
    line(g, [23, 84, 77, 84], INK, 7)
    shape(g, [10, 20, 90, 20, 83, 36, 17, 36], '#eab57d', INK, 4)
  }

  function paintHat(g, colour) {
    shape(g, [7, 40, 28, 34, 34, 13, 57, 8, 82, 17, 90, 35, 114, 42, 101, 55, 22, 55], colour, INK, 4)
    line(g, [30, 36, 88, 36], '#704c46', 6)
    line(g, [46, 20, 60, 16, 76, 22], CREAM, 2.5)
  }

  function back(g) { g.drawImage(village, 0, 0) }

  function drawGecko(g, mood, ms, still) {
    var bob = still ? 0 : Math.sin(ms / (mood === 3 ? 105 : 460)) * (mood === 3 ? 8 : 2)
    g.drawImage(geckos[mood], 401, 272 + bob, 158, 114)
  }

  function ready(g, ms, view) {
    back(g)
    var still = kit.still
    var on = still || ms % 4500 > 1900
    board(g, 265, 79, 430, 330, '#284e49')
    kit.write('Quick Draw', 480, 124, 64, CREAM)
    kit.write('Move on the gecko’s sign', 480, 180, 27, CREAM)
    g.drawImage(tile(0, on ? 1 : 0, 1), 386, 210, 188, 152)
    drawGecko(g, on ? 1 : 0, ms, still)
    var left = on ? [194, 116] : null
    g.save()
    g.translate(0, 92)
    g.scale(1, 0.82)
    puppet(g, view.slots[0], art.standIn({ x: 207, left: left }), { chair: false, wet: 0 })
    puppet(g, view.people === 2 ? view.slots[1] : 6, art.standIn({ x: 752 }), { chair: false, wet: on ? 1 : 0, villager: view.people === 1, index: 0 })
    if (on) spray(g, 752, 198, 1, still ? 0.55 : Math.min(1, (ms % 4500 - 1900) / 1700))
    g.restore()
  }

  function decode(code) { return code < 0 ? null : [code % 100 * 10, Math.floor(code / 100) * 10] }

  function replayPoints(list, mix) {
    if (!list || !list[0].length) return null
    return list[0].map(function (code, i) {
      var a = decode(code), b = decode(list[1][i])
      if (!a || !b) return mix < 0.5 ? a : b
      return [a[0] + (b[0] - a[0]) * mix, a[1] + (b[1] - a[1]) * mix]
    })
  }

  function rivalPose(move, way, amount) {
    var x = 707
    var how = { x: x, sits: move === STRETCH }
    if (move === DUCK || move === OPPOSITE) how.duck = amount * 0.67
    if (move === HOP) how.y = 515 - amount * 52
    if (move === BOTH || move === CLAP || move === HAND || move === STRETCH || move === FISH) {
      for (var side = -1; side <= 1; side += 2) {
        if (side !== way && move !== BOTH && move !== CLAP) continue
        var near = move === CLAP ? 12 : move === STRETCH || move === FISH ? 159 : 73
        var high = move === CLAP ? 191 : move === STRETCH || move === FISH ? 205 : 83
        how[side < 0 ? 'left' : 'right'] = [x + side * (74 + (near - 74) * amount), 327 + (high - 327) * amount]
      }
    }
    return art.standIn(how)
  }

  function puppet(g, slot, points, look) {
    if (!points || !points[1] || !points[2]) return
    var middle = (points[1][0] + points[2][0]) / 2
    var hips = points[7] && points[8] ? (points[7][1] + points[8][1]) / 2 : 330
    var head = points[0] || [middle, points[1][1] - 65]
    oval(g, middle, 506, 57, 10, SHADOW)
    if (look.chair) g.drawImage(stool, middle - 58, hips + 2, 116, Math.max(84, 509 - hips))
    art.drawPuppet(g, slot, points, { face: look.surprised || look.wet === 1 ? 'wow' : 'happy' })
    if (look.villager) {
      var tilted = look.wet * 0.14
      g.save()
      g.translate(head[0], head[1] - 72)
      g.rotate(tilted)
      g.drawImage(hats[look.index], -70, -35, 140, 76)
      g.restore()
    } else if (look.wet >= 3) {
      // The resident fish has decided the wettest head is a perfectly good pond.
      fish(g, head[0] + 15, head[1] - 70, 1, 0.76)
    }
    if (look.wet) {
      for (var d = 0; d < Math.min(look.wet + 2, 6); d += 1) {
        oval(g, head[0] + (d % 2 ? 1 : -1) * (44 + d * 3), head[1] + 2 + d * 15, 4, 9, BLUE, INK, 1.6)
      }
    }
  }

  function spray(g, x, y, side, t) {
    var strength = Math.max(0, Math.sin(t * Math.PI))
    if (strength < 0.02) return
    var jump = Math.min(1, t * 2.4)
    var start = x - side * 148 * (1 - jump)
    line(g, [start - side * 68, y + 35, start - side * 28, y - 17, start, y], INK, 20 * strength)
    line(g, [start - side * 68, y + 35, start - side * 28, y - 17, start, y], BLUE, 15 * strength)
    for (var i = 0; i < 15; i += 1) {
      var direction = (i * 2.4 + 1) % (Math.PI * 2)
      var r = jump * (35 + i * 5)
      var a = start + Math.sin(direction) * r, b = y - Math.cos(direction) * r + t * t * 90
      oval(g, a, b, (6 + i % 4) * strength, (11 + i % 3) * strength, i % 3 ? BLUE : '#defbf4', INK, 1.5)
    }
  }

  function score(g, name, number, x, side) {
    board(g, x - 62, 365, 124, 68, side < 0 ? '#325951' : '#795037')
    kit.fit(name, x, 385, 20, 108, CREAM)
    kit.write(String(number), x, 411, 34, YELLOW)
  }

  function jumpingFish(g, sides, ms, still) {
    var t = still ? 0.73 : Math.min(0.78, Math.max(0.18, ms / 690))
    sides.forEach(function (side) {
      var x = 480 + side * (12 + t * 60)
      var y = 223 - Math.sin(t * Math.PI) * 52
      fish(g, x, y, side, 0.58)
      oval(g, x - side * 14, y + 17, 2, 5, BLUE, INK, 1)
    })
  }

  function villageLife(g, show, ms, still) {
    var n = show[0], phase = show[1]
    var t = still ? 0.38 : (ms % 9500) / 9500
    var x = 360 + 218 * t
    if (phase === WAIT || phase === FAKE) {
      oval(g, x, 454, 17, 4, SHADOW)
      g.save()
      g.translate(x, 441)
      g.rotate(still ? 0 : t * 11)
      oval(g, 0, 0, 17, 13, '#a57247', INK)
      line(g, [-8, -8, 1, -5, 7, 3], '#d4a26b', 3)
      g.restore()
    }
    bird(g, still ? 237 : 36 + ((ms / 8 + n * 99) % 265), still ? 121 : 111 + Math.sin(t * 5) * 17, still ? 16 : 20 + Math.sin(ms / 92) * 10, '#fff4d4')
    if (n === 6 && (phase === REPLAY || phase === END)) {
      var at = Math.max(0, ms - show[11] * 10)
      for (var i = 0; i < 12; i += 1) {
        var y = 381 - (still ? 60 + i % 3 * 18 : Math.max(0, Math.sin(at / 330 + i * 0.19)) * (42 + i * 7))
        oval(g, 413 + i * 12, y, 4, 8, i % 3 ? BLUE : CREAM, INK, 1.5)
      }
      if (phase === END) fish(g, 471, 386, -1, 0.75)
    }
  }

  function sound(show, ms, still) {
    if (still) { shown = null; return }
    var mark = show[0] * 5 + show[1]
    if (mark !== shown) {
      if (show[1] === GO && ms - show[10] * 10 < 220) kit.sound('drawGo')
      if (show[1] === FAKE) kit.sound('drawFake')
      if (show[1] === REPLAY && show[7]) kit.sound('drawSoak')
      if (show[1] === END) kit.sound('win')
      if (show[1] === WAIT && (shown === null || Math.floor(shown / 5) !== show[0])) kit.sound('drawWind')
      shown = mark
    }
    if (show[1] === WAIT && ms % 9500 > 1650 && called !== show[0]) {
      kit.sound('drawGull')
      called = show[0]
    }
    var early = show[4].join('')
    if (early !== beat) {
      if (show[1] === WAIT || show[1] === FAKE) {
        if (early.indexOf(String(EARLY)) !== -1 || early.indexOf(String(TWICE)) !== -1) kit.sound('bonk')
      }
      if (show[1] === GO && show[4].some(function (status, i) {
        return status === HIT && (!beat || beat[i] !== String(HIT))
      })) kit.sound('pop')
      beat = early
    }
  }

  function draw(g, now) {
    back(g)
    // The live player supplies undelayed poses in newest. Use the presented frame for the board, and sound the whistle
    // on the same paint that reveals it. Reading newest for the cue would give sound and image different clocks.
    var show = now.from
    if (!show || !show.length) return
    var n = show[0], phase = show[1], scoreNow = show[5], verdict = show[7], times = show[8]
    var ms = now.ms, since = Math.max(0, ms - show[11] * 10), still = now.isStill || kit.still
    var replay = phase === REPLAY && since < 1790
    var solo = now.people.length === 1
    var fraction = still ? 1 : Math.min(1, Math.max(0, (since - 190) / 930))
    var rightName = solo ? VILLAGERS[n] : 'RIGHT'
    var labels = [solo ? 'YOU' : 'LEFT', rightName]
    var flag = show[4]
    var centers = [solo ? 247 : 270, 690]
    villageLife(g, show, ms, still)
    now.people.forEach(function (one, i) {
      var p = replay ? replayPoints(show[12][i], fraction) : one.points
      if (!p) return
      var dx = solo ? -233 : 0
      g.save()
      g.translate(dx, 0)
      puppet(g, one.slot, p, { chair: Boolean(show[13][i]), wet: show[6][i], surprised: flag[i] === EARLY || flag[i] === TWICE })
      g.restore()
    })
    if (solo) {
      var gesture = phase === REPLAY && times[1] >= 0 ? fraction : 0
      var rival = rivalPose(show[2][0], show[3][0], gesture)
      puppet(g, 6, rival, { chair: show[2][0] === STRETCH, wet: show[6][1], villager: true, index: n })
    }

    drawGecko(g, phase === GO ? 1 : phase === FAKE ? 2 : replay ? 3 : 0, ms, still)
    score(g, labels[0], scoreNow[0], 82, -1)
    score(g, labels[1], scoreNow[1], 882, 1)
    if (solo && show[9] >= 0) plaque(g, 'Your best: ' + (show[9] / 100).toFixed(2) + ' s', 126, 469, 224, 21)
    kit.write('DUEL  ' + (n + 1) + ' / 7', 480, 66, 23, CREAM)

    if (phase === END) {
      var end = scoreNow[0] === scoreNow[1] ? 'A tie!' : scoreNow[0] > scoreNow[1]
        ? (solo ? 'You beat the village!' : 'Left wins!') : (solo ? 'Village wins!' : 'Right wins!')
      board(g, 350, 113, 260, 121, GREEN)
      kit.fit(end, 480, 160, 40, 230, CREAM)
      kit.write('Seven duels', 480, 205, 22, YELLOW)
    } else if (phase === REPLAY) {
      var said = verdict === DRAW ? 'Both soaked!' : verdict === LEFT ? labels[0] + ' wins!' : verdict === RIGHT ? labels[1] + ' wins!' : 'No splash!'
      if (solo && verdict === LEFT) said = 'You win!'
      board(g, 350, 113, 260, 120, verdict ? GREEN : '#805836')
      kit.write(replay ? 'SLOW MOTION' : 'DUEL ' + (n + 1), 480, 139, 18, YELLOW)
      kit.fit(said, 480, 184, 40, 228, CREAM)
      times.forEach(function (time, i) {
        if (time < 0) return
        plaque(g, (time / 100).toFixed(2) + ' s', centers[i], 514, 130, 26)
      })
      var splashAt = still ? 0.48 : Math.max(0, (since - 550) / 1070)
      if (splashAt < 1) {
        if (verdict === RIGHT || verdict === DRAW) spray(g, centers[0], 193, -1, splashAt)
        if (verdict === LEFT || verdict === DRAW) spray(g, centers[1], 193, 1, splashAt)
      }
    } else if (phase === FAKE) {
      g.drawImage(fakeTiles[show[14] - 1], 358, 96)
    } else if (show[15] || phase === GO) {
      var move = show[2][0], way = show[3][0] + 1
      if (move === FISH && !solo) way = 1
      var active = phase === GO ? 1 : 0
      if (!solo && (show[2][1] !== move || (move === STRETCH && show[3][0] !== show[3][1]))) {
        g.drawImage(tile(move, active, way), 350, 112, 127, 108)
        g.drawImage(tile(show[2][1], active, show[3][1] + 1), 483, 112, 127, 108)
      } else g.drawImage(tile(move, active, way), 358, 96)
      if (move === FISH && active) jumpingFish(g, show[3], ms - show[10] * 10, still)
      if (phase === WAIT) plaque(g, 'Wait…', 480, 500, 132, 26)
    } else plaque(g, 'Stay still…', 480, 187, 235, 32, '#805836')

    if (phase === WAIT || phase === FAKE || phase === GO) flag.forEach(function (status, i) {
      if (status === RESET && phase === WAIT) plaque(g, 'Stay still…', centers[i], 514, 172, 24)
      if (status === EARLY || status === TWICE) plaque(g, 'Too soon!', centers[i], 514, 172, 24, RED)
      if (status === OUT) plaque(g, 'Find your spot', centers[i], 514, 190, 24)
      if (status === RETURNING) plaque(g, 'Next duel', centers[i], 514, 172, 24)
      if (status === HIT) plaque(g, 'Got it!', centers[i], 514, 142, 25, GREEN)
    })
    sound(show, ms, now.isStill)
  }

  root.HafaBody.add('quickdraw', {
    title: 'Quick Draw',
    names: { 1: [[82, 462]], 2: [[82, 462], [880, 462]] }, // Under what each has: how quick they were stands at the bottom.
    mount: function (tools) {
      kit = tools
      art = kit.art
      art.warm(6)
      village = kit.drawn(960, 540, paintVillage)
      stool = kit.drawn(100, 121, paintStool)
      geckos = [0, 1, 2, 3].map(function (mood) { return kit.drawn(216, 156, function (g) { paintGecko(g, mood) }) })
      hats = HATS.map(function (colour) { return kit.drawn(121, 63, function (g) { paintHat(g, colour) }) })
      tiles = {}
      fakeTiles = [1, 2].map(function (kind) { return kit.drawn(244, 199, function (g) { paintFake(g, kind) }) })
    },
    unmount: function () { kit = art = village = geckos = stool = tiles = fakeTiles = hats = null },
    begin: function () { shown = beat = called = null },
    back: back,
    demo: ready,
    draw: draw
  })
}(typeof window !== 'undefined' ? window : this))
