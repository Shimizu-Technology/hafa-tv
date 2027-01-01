// ES5 for the TV. Art and projection use the same 960 × 540 stage as the flight rules.
(function (root) {
  'use strict'

  var INK = '#241a35'
  var CREAM = '#fff2c8'
  var HORIZON = 207
  var FLIGHT = 3600
  var SWARM = 65000
  var kit, day, night, island, shore, tree, sprites, flock, heard

  function mix(a, b, p) { return a + (b - a) * p }
  function clamp(n, low, high) { return Math.max(low, Math.min(high, n)) }
  function smooth(p) { p = clamp(p, 0, 1); return p * p * (3 - 2 * p) }

  function fill(g, colour, stroke, wide) {
    g.fillStyle = colour
    g.fill()
    if (stroke) {
      g.strokeStyle = stroke
      g.lineWidth = wide || 3
      g.lineJoin = 'round'
      g.stroke()
    }
  }

  function poly(g, pts, colour, stroke, wide) {
    g.beginPath()
    g.moveTo(pts[0], pts[1])
    for (var i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1])
    g.closePath()
    fill(g, colour, stroke, wide)
  }

  function oval(g, x, y, w, h, colour, stroke) {
    kit.art.oval(g, x, y, w, h)
    fill(g, colour, stroke)
  }

  function line(g, pts, colour, wide) {
    g.beginPath()
    g.moveTo(pts[0], pts[1])
    for (var i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1])
    g.strokeStyle = colour
    g.lineWidth = wide
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.stroke()
  }

  function gradient(g, y, end, colours) {
    var paint = g.createLinearGradient(0, y, 0, end)
    for (var i = 0; i < colours.length; i += 1) paint.addColorStop(i / (colours.length - 1), colours[i])
    return paint
  }

  function landscape(g, after) {
    g.fillStyle = gradient(g, 0, HORIZON + 23, after ?
      ['#171635', '#493759', '#ad637b', '#e79887'] : ['#5e4975', '#ae6b82', '#f2a27e', '#ffe09a'])
    g.fillRect(0, 0, 960, HORIZON + 23)
    g.fillStyle = gradient(g, HORIZON, 540, after ? ['#736285', '#355970', '#193c55'] : ['#b58587', '#4d929a', '#23616d'])
    g.fillRect(0, HORIZON, 960, 540 - HORIZON)
    var x, y, i
    if (after) {
      oval(g, 688, 114, 67, 67, 'rgba(255,220,176,.10)')
      oval(g, 688, 114, 55, 55, '#fff2ce', '#ddabb1')
      oval(g, 669, 102, 13, 9, '#f3d8b7')
      oval(g, 710, 126, 16, 11, '#f5dbbb')
      oval(g, 690, 146, 7, 5, '#f3d8b7')
      for (i = 0; i < 38; i += 1) {
        x = 15 + (i * 173 % 934)
        y = 19 + (i * 97 % 142)
        if (x > 610 && x < 768) continue
        var r = i % 4 === 0 ? 3 : 1.5
        poly(g, [x-r,y,x,y-1.5*r,x+r,y,x,y+1.5*r], i % 3 ? '#ffe1bb' : '#e8ccc8')
      }
    } else {
      oval(g, 222, 168, 85, 67, 'rgba(255,219,135,.20)')
      oval(g, 222, 171, 60, 59, '#ffda8a')
    }
    for (i = 0; i < 12; i += 1) {
      x = (i * 151 + 67) % 970
      y = 63 + (i * 29 % 111)
      if (after && x > 550 && x < 770) continue
      oval(g, x, y, 29 + i % 4 * 29, 3 + i % 5, after ? 'rgba(204,128,157,.20)' : 'rgba(255,213,172,.24)')
    }
    for (i = 0; i < 24; i += 1) {
      x = i * 97 % 948
      y = 215 + i * 43 % 320
      line(g, [x,y,x+22+(y-HORIZON)/3,y], i % 4 ? 'rgba(231,246,225,.15)' : 'rgba(255,231,190,.35)', 1 + (y - HORIZON) / 180)
    }
  }

  function ridge(g) {
    poly(g, [0,220,0,191,65,164,119,177,172,162,201,178,268,185,318,202,365,209,
      429,197,483,170,514,176,555,151,617,173,666,174,708,191,754,185,796,193,852,167,902,167,960,190,960,219],
      '#61516f')
    poly(g, [0,232,0,206,86,196,150,206,212,196,263,213,332,218,375,207,434,202,493,211,558,189,612,200,684,208,740,220,
      790,206,855,198,916,201,960,192,960,233,897,227,822,239,730,226,672,232,604,224,523,236,431,225,342,233,251,224,151,237,69,227],
      '#34364d')
    line(g, [0,232,69,227,151,237,251,224,342,233,431,225,523,236,604,224,672,232,730,226,822,239,897,227,960,233], '#d6a48a', 2)
  }

  function palm(g) {
    g.beginPath()
    g.moveTo(-14, 88)
    g.quadraticCurveTo(-17, 19, 11, -51)
    g.lineTo(26, -46)
    g.quadraticCurveTo(5, 27, 8, 88)
    g.closePath()
    fill(g, '#946853', INK, 5)
    line(g, [-10,60,5,62,-8,37,9,39,-2,14,13,18,3,-7,18,-5], '#c28b63', 4)
    for (var i = 0; i < 6; i += 1) {
      g.save()
      g.translate(17, -46)
      g.rotate(-1.9 + i * 0.65)
      g.beginPath()
      g.moveTo(0, 1)
      g.bezierCurveTo(22, -34, 68, -35, 94, 4)
      g.quadraticCurveTo(65, -10, 75, 11)
      g.quadraticCurveTo(61, 0, 60, 17)
      g.quadraticCurveTo(40, 3, 38, 14)
      g.quadraticCurveTo(20, 0, 0, 1)
      g.closePath()
      fill(g, i % 2 ? '#538a68' : '#31685f', INK, 4)
      line(g, [9,-5,34,-14,57,-15,80,-3], i % 2 ? '#a5ad70' : '#6b9d7a', 2)
      g.restore()
    }
    oval(g, 15, -45, 12, 10, '#9e674d', INK)
    oval(g, 29, -44, 10, 8, '#b88451', INK)
  }

  function cliff(g) {
    poly(g, [-96,70,-72,34,-57,-47,-19,-72,24,-62,53,-36,61,11,89,39,99,69], '#80647b', INK, 5)
    poly(g, [-96,70,-72,34,-48,38,-24,-2,-19,-72,-57,-47,-64,24], '#b9857d')
    poly(g, [-48,38,-36,68,99,69,89,39,61,11,46,18,22,60,-1,61,-24,-2], '#65516d')
    poly(g, [-58,-42,-39,-65,-19,-72,24,-62,53,-36,20,-45,-7,-42,-26,-52], '#599174', INK, 3)
    line(g, [-47,-23,-53,12,-68,33], '#e0a98b', 3)
    line(g, [23,-26,36,-5,33,17,17,32], '#af7e87', 4)
    line(g, [52,39,66,34,76,44], '#bd908a', 3)
  }

  function owl(g) {
    poly(g, [-31,-7,-60,-29,-68,-12,-59,16,-41,27,-25,12,25,12,42,27,60,13,69,-12,59,-29,31,-7], '#936976', INK, 4)
    oval(g, 0, 0, 37, 44, '#986854', INK)
    poly(g, [-33,-21,-38,-51,-15,-40,14,-40,36,-52,33,-21,21,-8,-20,-8], '#b88b6d', INK, 4)
    oval(g, -14, -14, 16, 14, '#ffe5a2')
    oval(g, 15, -14, 16, 14, '#ffe5a2')
    oval(g, -12, -12, 5, 7, INK)
    oval(g, 13, -12, 5, 7, INK)
    line(g, [-30,-23,-7,-18,0,-15,8,-18,28,-24], INK, 5)
    poly(g, [-6,-9,7,-9,1,3], '#e9a353', INK, 2)
    line(g, [-14,16,-8,21,-2,16,8,21,15,16], '#e7ba91', 3)
  }

  function fruit(g, kind) {
    var outer = ['#ffc247', '#f39a53', '#b8db72'][kind]
    var light = ['#fff088', '#ffcb70', '#eafaab'][kind]
    g.save()
    g.rotate(kind === 2 ? 0.18 : -0.52)
    g.beginPath()
    g.moveTo(2, -23)
    g.bezierCurveTo(24, -27, 27, -3, 19, 13)
    g.bezierCurveTo(9, 38, -23, 26, -23, 4)
    g.bezierCurveTo(-24, -13, -11, -25, 2, -23)
    g.closePath()
    fill(g, outer, INK, 4)
    oval(g, -11, -5, 5, 12, light)
    if (kind === 1) line(g, [8,-17,12,-7,11,6,5,16], '#ce6d51', 3)
    if (kind === 2) oval(g, 11, 14, 4, 4, '#70874f')
    g.beginPath()
    g.moveTo(0, -20)
    g.quadraticCurveTo(3, -43, 23, -37)
    g.quadraticCurveTo(23, -22, 0, -20)
    g.closePath()
    fill(g, '#73a968', INK, 3)
    g.restore()
  }

  function fireflies(g, phase) {
    g.save()
    g.strokeStyle = 'rgba(255,230,134,.44)'
    g.lineWidth = 2
    kit.art.oval(g, 0, 0, 49, 41)
    g.stroke()
    for (var i = 0; i < 12; i += 1) {
      var turn = i * Math.PI / 6 + phase
      var x = Math.cos(turn) * 51
      var y = Math.sin(turn) * 42
      oval(g, x, y, 9, 8, 'rgba(255,204,88,.19)')
      poly(g, [x-5,y,x,y-7,x+5,y,x,y+7], '#ffe4a1')
      oval(g, x, y, 2, 2, '#fff7dc')
    }
    g.restore()
  }

  function bat(g, wing, bank, blink, small) {
    g.save()
    g.rotate(bank)
    for (var i = -1; i <= 1; i += 2) {
      g.save()
      g.scale(i, 1)
      var tip = wing * 1.3
      g.beginPath()
      g.moveTo(17, -10)
      g.bezierCurveTo(39, -29 + wing * 0.5, 72, -39 + tip, 103, -19 + tip)
      g.quadraticCurveTo(96, -11 + tip, 98, 19 + tip)
      g.quadraticCurveTo(78, -3 + wing, 66, 23 + wing * 0.55)
      g.quadraticCurveTo(47, 6 + wing * 0.5, 43, 36 + wing * 0.22)
      g.quadraticCurveTo(32, 23, 14, 30)
      g.closePath()
      fill(g, small ? '#765470' : '#b7767e', INK, small ? 6 : 4)
      line(g, [18,-2,45,-19+wing*0.6,72,-15+tip,98,17+tip], small ? '#a77b8e' : '#e3a18b', 3)
      if (!small) {
        line(g, [46,-18+wing*0.6,56,2+wing*0.6,66,21+wing*0.55], '#764c68', 2.5)
        line(g, [29,-9,38,5+wing*0.3,43,33+wing*0.22], '#764c68', 2.5)
        oval(g, 16, 34, 7, 10, '#624454', INK)
      }
      g.restore()
    }
    oval(g, 0, 11, 25, 36, '#584253', INK)
    g.beginPath()
    g.moveTo(-25, -19)
    g.quadraticCurveTo(-29, -32, -27, -43)
    g.quadraticCurveTo(-21, -53, -11, -36)
    g.quadraticCurveTo(0, -40, 12, -35)
    g.quadraticCurveTo(21, -53, 28, -42)
    g.quadraticCurveTo(29, -30, 25, -18)
    g.quadraticCurveTo(22, 2, 0, 5)
    g.quadraticCurveTo(-22, 2, -25, -19)
    g.closePath()
    fill(g, '#8d625c', INK, 4)
    if (!small) {
      line(g, [-21,-39,-18,-31, -17,-24], '#d58f83', 4)
      line(g, [22,-38,19,-29,18,-25], '#d58f83', 4)
      line(g, [-16,-5,-11,-9,-7,-5,0,-9,7,-5,11,-9,16,-5], '#dba583', 3)
      line(g, [-12,13,-8,25,-2,31], blink ? '#eaa076' : '#9d6a69', 3)
    }
    g.restore()
  }

  function treeArt(g) {
    poly(g, [46,274,102,246,136,208,240,213,276,239,315,273,277,306,99,307], '#364a54', INK, 5)
    poly(g, [46,274,111,276,156,259,207,268,270,260,315,273,277,306,99,307], '#528776')
    poly(g, [102,284,143,255,152,168,127,125,156,112,171,156,191,143,214,106,235,128,205,185,
      202,248,246,284,201,265,181,282,165,268,132,287], '#866053', INK, 5)
    line(g, [163,253,174,214,172,178,148,130], '#be896c', 5)
    line(g, [187,244,192,182,221,133], '#654754', 4)
    for (var i = 0; i < 11; i += 1) {
      var x = 63 + i * 23
      var y = 121 - 38 * Math.sin(i * Math.PI / 10) + (i * 13 % 21)
      oval(g, x, y, 43 + (i % 3) * 5, 24 + (i % 3) * 5, i % 2 ? '#426d61' : '#54836a', INK)
      line(g, [x-17,y-8,x-4,y-15,x+10,y-15], '#7f9e77', 3)
    }
    for (i = 0; i < 9; i += 1) oval(g, 90 + 23 * i, 132 + (i * 17 % 23), 4, 5, '#e6a767')
  }

  function stamp(g, sprite, x, y, scale) {
    var w = sprite.width * scale, h = sprite.height * scale
    g.drawImage(sprite, x - w / 2, y - h / 2, w, h)
  }

  function buildSprites() {
    day = kit.drawn(960, 540, function (g) { landscape(g, false) })
    night = kit.drawn(960, 540, function (g) { landscape(g, true) })
    island = kit.drawn(960, 270, ridge)
    sprites = [0, 1, 2, 3, 4, 5, 6].map(function (kind) {
      return kit.drawn(244, 294, function (g) {
        g.translate(122, 147)
        if (kind < 3) fruit(g, kind)
        else if (kind === 3) fireflies(g, 0)
        else if (kind === 4) {
          oval(g, -9, 75, 38, 11, '#547b71', INK)
          line(g, [-47,81,-30,85,-1,85,28,80], '#9bb9a3', 2.5)
          g.translate(-9, -5)
          g.scale(0.88, 0.88)
          palm(g)
        }
        else if (kind === 5) cliff(g)
        else owl(g)
      })
    })
    tree = kit.drawn(360, 320, treeArt)
    flock = [-18, 0, 16, 0].map(function (wing) {
      return kit.drawn(220, 140, function (g) { g.translate(110, 70); bat(g, wing, 0, false, true) })
    })
    shore = kit.drawn(380, 270, function (g) {
      poly(g, [0,139,49,148,76,166,115,177,145,202,192,223,264,248,326,270,0,270], '#344a59', INK, 3)
      poly(g, [0,157,68,169,106,193,148,209,216,247,259,270,0,270], '#52736a')
      line(g, [0,139,49,148,76,166,115,177,145,202,192,223,264,248,326,270], '#ddbb9e', 3)
      for (var i = 0; i < 3; i += 1) {
        g.save()
        g.translate(15 + i * 40, 150 + i * 30)
        g.scale(0.76 - i * 0.14, 0.76 - i * 0.14)
        palm(g)
        g.restore()
      }
    })
  }

  function back(g, ms, x) {
    var dusk = smooth((ms - 28400) / 22800)
    g.drawImage(day, 0, 0)
    if (dusk > 0) {
      g.globalAlpha = dusk
      g.drawImage(night, 0, 0)
      g.globalAlpha = 1
    }
    g.drawImage(island, 0, 0)
    var edge = (x || 480) - 480
    g.save()
    g.translate(-49 - edge * 0.105, 277)
    g.drawImage(shore, 0, 0)
    g.restore()
    g.save()
    g.translate(1002 - edge * 0.11, 274)
    g.scale(-1, 1)
    g.drawImage(shore, 0, 0)
    g.restore()

    // Reflections and the wake give the water a little depth between rows.
    var t = kit.still ? 0 : Math.max(0, ms)
    for (var i = 0; i < 12; i += 1) {
      var d = (i / 12 + t / 5700) % 1
      var y = HORIZON + 18 + d * d * 300
      var dx = 20 + d * 79
      var px = 185 + (i * 133 % 630) - edge * 0.045
      line(g, [px-dx,y,px+dx,y], 'rgba(255,230,199,' + (0.06 + d * 0.17).toFixed(2) + ')', 1 + d * 2)
    }
  }

  function readyPose(g, x, y, name, t, kind) {
    var hand = kind === 1 ? -19 + 17 * Math.sin(t / 200) : 0
    oval(g, x, y, 40, 39, '#55394c', '#d1a18c')
    var dx = kind === 2 ? 11 : 0
    var left = kind === 2 ? [x-26,y-10] : kind === 3 ? [x-15,y+22] : [x-23,y+hand]
    var right = kind === 2 ? [x+32,y+13] : kind === 3 ? [x+15,y+22] : [x+23,y+hand]
    line(g, [left[0],left[1],x-13+dx,y,x+13+dx,y,right[0],right[1]], CREAM, 5)
    line(g, [x+dx,y,x,y+21], CREAM, 6)
    oval(g, x+dx, y-12, 7, 7, CREAM)
    kit.write(name, x, y + 63, 26, CREAM)
  }

  function demo(g, ms) {
    var t = kit.still ? 0 : ms
    back(g, 2000, 480)
    stamp(g, sprites[0], 510, 210, 0.74)
    stamp(g, sprites[1], 570, 176, 0.47)
    stamp(g, sprites[2], 622, 151, 0.30)
    g.save()
    g.translate(447 + 18 * Math.sin(t / 660), 311 + 10 * Math.sin(t / 410))
    g.scale(1.36, 1.36)
    bat(g, -7 + 9 * Math.sin(t / 320), 0.1 * Math.sin(t / 660), false, false)
    g.restore()
    readyPose(g, 232, 439, 'Glide', t, 0)
    readyPose(g, 397, 439, 'Flap', t, 1)
    readyPose(g, 563, 439, 'Tilt', t, 2)
    readyPose(g, 728, 439, 'Dive', t, 3)
  }

  function flightOf(now) {
    var a = now.from[0] || now.newest[0]
    var b = now.to[0] || now.newest[0]
    return a.map(function (n, i) { return mix(n, b[i], now.mix) })
  }

  function drawThing(g, item, from, to, p, x, ms) {
    var kind = item[1], state = item[5], since = item[6]
    if (state === 2) return
    var left = item[4]
    if (from && to) left = mix(from[4], to[4], p)
    var d = clamp(1 - left / FLIGHT, 0, 1)
    var depth = 0.17 + 0.83 * d * d
    var px = mix(480, item[2], depth)
    var py = mix(HORIZON, item[3], depth)
    var rain = kind < 3 && ms + item[4] >= SWARM
    if (rain) py -= 96 * (1 - d) * d
    var pass = state ? smooth(since / 500) : 0
    if (pass) {
      px += (px < x ? -1 : 1) * pass * (kind >= 4 ? 240 : 125)
      py += pass * (kind === 6 ? -110 : 65)
    }
    g.save()
    g.globalAlpha = Math.min(1, d * 8) * (1 - pass)
    if (kind <= 3) {
      var ground = mix(HORIZON + 18, 462, depth)
      var half = (kind === 3 ? 38 : 18) * depth
      line(g, [px, py + half, px, ground], 'rgba(255,230,182,.27)', 1.3)
      oval(g, px, ground, half + 5, 3 + 3 * depth, 'rgba(17,38,54,.33)')
      line(g, [px-half,ground-1,px+half,ground-1], 'rgba(240,211,167,.59)', 1.6)
    }
    var scale = depth * (kind === 3 ? 1.92 : 1) * (1 + pass * 0.65)
    if (kind === 3 && !kit.still) {
      g.translate(px, py)
      g.scale(scale, scale)
      fireflies(g, ms / 2100)
    } else stamp(g, sprites[kind], px, py, scale)
    g.restore()
  }

  function swarm(g, ms, x, y, bank) {
    var t = smooth((ms - SWARM) / 10000)
    stamp(g, tree, 480 - (x - 480) * 0.17, 224 + t * 31, 0.32 + t * 1.28)
    g.save()
    g.globalAlpha = Math.min(1, (ms - SWARM) / 720)
    for (var i = 0; i < 23; i += 1) {
      var side = i % 2 ? -1 : 1
      var p = kit.still ? 0.42 : clamp((ms - SWARM - i * 145) / 6500, 0, 1)
      if (!kit.still && p === 0) continue
      var follow = smooth(p * 2.6) * (1 - smooth((p - 0.46) / 0.54))
      var px = mix(480 + side * (520 - i * 12), 480 + side * (26 + i * 4), smooth(p))
      var py = mix(342 + i * 7 % 137, 177 + i * 19 % 85, p)
      px += (x - 480) * follow * 0.82
      py += (y - 355 + side * bank * 1.35) * follow * 0.72
      if (!kit.still) py += 9 * Math.sin(i + ms / 200)
      var wing = kit.still ? 1 : (Math.floor(ms / 105) + i * 3) % flock.length
      stamp(g, flock[wing], px, py, (1 - p) * 0.38 + 0.085)
    }
    g.restore()
  }

  function effects(g, events, ms, x, y) {
    events.forEach(function (event) {
      var kind = event[1]
      if (kind === 4) return
      var age = ms - event[4]
      var p = clamp(age / (kind === 3 ? 1020 : 680), 0, 1)
      if ((age < 0 && kind !== 1) || p === 1) return
      var px = kind === 3 ? x : mix(event[2], x, p * 0.45)
      var py = kind === 3 ? y : mix(event[3], y, p * 0.45)
      g.save()
      g.globalAlpha = 1 - p * p
      if (kind === 1 && p < 0.48) {
        var travel = smooth(p / 0.48)
        stamp(g, sprites[event[5]], mix(event[2], x, travel), mix(event[3], y, travel), 1 - travel * 0.43)
      }
      var spread = kit.still ? 0.38 : p
      var count = age < 0 ? 0 : kind === 2 ? 14 : 8
      for (var i = 0; i < count; i += 1) {
        var a = i * 2.4
        var u = px + Math.cos(a) * (16 + 86 * spread)
        var v = py + Math.sin(a) * (12 + 52 * spread)
        if (kind === 3) oval(g, u, v, 8, 4, i % 2 ? '#9aba72' : '#d5c479', INK)
        else poly(g, [u-4,v,u,v-7,u+4,v,u,v+7], kind === 2 ? '#ffe38e' : '#fff2c8')
      }
      if (kind === 3 && event[5]) stamp(g, sprites[0], px + 25 + spread * 63, py + 19 + spread * spread * 85, 0.55)
      if (kind === 2) kit.write('+3', px, py - 42 - spread * 16, 34, CREAM)
      g.restore()
    })
  }

  function badge(g, score) {
    poly(g, [25,25,164,25,178,37,178,81,164,93,25,93,13,81,13,37], '#3b2a43', '#e9b990', 2)
    stamp(g, sprites[0], 45, 61, 0.72)
    kit.write(String(score), 115, 62, 34, CREAM)
  }

  function draw(g, now) {
    var show = now.newest
    var ms = Math.max(0, now.ms)
    var f = flightOf(now)
    var x = f[0], y = f[1]
    back(g, ms, x)
    if (ms >= SWARM) swarm(g, ms, x, y, f[2])
    var before = now.from[2] || []
    var after = now.to[2] || []
    var path = show[2]
    function objects(near) {
      for (var i = path.length - 1; i >= 0; i -= 1) {
        var item = path[i]
        if ((item[1] <= 3 && item[4] < 560) !== near) continue
        var a = before.filter(function (row) { return row[0] === item[0] })[0]
        var b = after.filter(function (row) { return row[0] === item[0] })[0]
        drawThing(g, item, a, b, now.mix, x, ms)
      }
    }
    objects(false)
    oval(g, x + 8, 462, 42 + (y - 250) / 10, 7, 'rgba(25,40,55,.31)')
    line(g, [x-49,461,x+62,461], 'rgba(204,240,220,.43)', 2)
    var flap = Math.max(0, f[4]) / 430
    var tumble = clamp(1 - f[5] / 1030, 0, 1)
    g.save()
    g.translate(x, y)
    g.scale(0.86, 0.86)
    if (!kit.still && f[5] > 0) {
      g.rotate(2 * Math.PI * smooth(tumble))
      g.scale(1 + 0.23 * Math.sin(tumble * Math.PI), 1 - 0.18 * Math.sin(tumble * Math.PI))
    }
    var wing = f[3] - (kit.still ? 0 : 32 * Math.sin(flap * Math.PI))
    bat(g, wing, kit.still ? 0 : f[2] * Math.PI / 180, f[5] > 0, false)
    g.restore()
    objects(true)
    effects(g, show[3], ms, x, y)

    badge(g, show[1])
    var thumb = now.people[0] && now.people[0].joints === null && now.people[0].here
    if (ms >= SWARM && ms < 69100) kit.write('Fruit rain!', 480, 82, 31, CREAM)
    var cue = show[4] > 0 ? 'Flap to rise' : show[4] < 0 ? (thumb ? 'Slide down to dive' : 'Arms down to dive')
      : !thumb && ms < 1900 ? 'Arms out to glide' : !thumb && ms < 3850 ? 'Dip a wing to turn' : ''
    if (cue) kit.write(cue, 480, 501, 28, CREAM)
  }

  root.HafaBody.add('bat', {
    title: 'Fruit Bat',
    names: { 1: [[95, 122]] }, // Under the fruit: what to do stands at the bottom.
    mount: function (tools) { kit = tools; buildSprites() },
    unmount: function () { kit = day = night = island = shore = tree = sprites = flock = null },
    begin: function () { heard = null },
    back: back,
    demo: demo,
    draw: draw,
    frame: function (show) {
      var events = show[3]
      events.forEach(function (event) {
        if (heard !== null && event[0] > heard) kit.sound(['', 'pop', 'gold', 'bump', 'good'][event[1]])
      })
      heard = events.length ? events[events.length - 1][0] : 0
    }
  })
}(window))
