/* Shape Up's coral wall and the body game canvas. This file runs on the TV's ES5 browser. */
(function (root) {
  'use strict'

  var kit, wallCanvas, wallInk, heard
  var INK = '#182a3a'
  var CREAM = '#fff2be'
  var MINT = '#a4ffbf'
  var LABELS = ['Arms up', 'Arms wide', 'One arm up', 'One arm up', 'Lean over', 'Lean over', 'Strong arms', 'Star shape', 'Slide', 'Slide', 'Disco', 'Disco']
  var TURNS = ['', 'Switch!', 'Now!', 'Flip!', 'One arm!'] // What the shape just did, by its number in rules.mjs.
  var RESULTS = ['', '', 'Bonk!', 'Through!', 'Perfect!']
  var SOUNDS = ['', 'splash', 'bonk', 'good', 'gold']
  var CORAL = [
    ['#ef886e', '#b94f59', '#ffb18e'],
    ['#ec7b8b', '#9b4769', '#ffa9a5'],
    ['#b090cc', '#664c8d', '#e3b7e2'],
    ['#f28b66', '#af4c51', '#ffd180'],
    ['#f3b457', '#a95a41', '#ffe192']
  ]
  var MIDDLE = { 1: [480], 2: [270, 690] }
  var LANES = { 1: [480], 2: [245, 605] }
  var WALL_WIDTH = 351
  var BUFFER_WIDTH = 362
  var SCALE = 0.74
  var TOP = 53
  var HIP = 311
  var BEATS = [71, 83, 94]

  function polygon(g, points, fill, edge) {
    kit.art.shape(g, points)
    if (edge) kit.art.inked(g, fill, edge)
    else { g.fillStyle = fill; g.fill() }
  }

  function stroke(g, points, width, colour) {
    g.beginPath()
    g.moveTo(points[0][0], points[0][1])
    for (var i = 1; i < points.length; i++) g.lineTo(points[i][0], points[i][1])
    g.lineJoin = g.lineCap = 'round'
    g.lineWidth = width
    g.strokeStyle = colour
    g.stroke()
  }

  function fish(g, x, y, size, fill, way) {
    g.save()
    g.translate(x, y)
    g.scale(size * way, size)
    polygon(g, [-9, 0, -24, -10, -23, 11], fill)
    kit.art.oval(g, 0, 0, 17, 9)
    g.fillStyle = fill
    g.fill()
    kit.art.dot(g, 8, -2, 2, '#17485a')
    g.restore()
  }

  function back(g, at, reef) {
    var phase = reef || 0
    var water = g.createLinearGradient(0, 0, 0, 540)
    water.addColorStop(0, phase === 4 ? '#236774' : '#228b98')
    water.addColorStop(0.55, '#10566a')
    water.addColorStop(1, '#193b56')
    g.fillStyle = water
    g.fillRect(0, 0, 960, 540)
    var time = kit.still ? 0 : at / 1000
    var sheen = Math.sin(time / 4) * 26
    polygon(g, [26 + sheen, 0, 165 + sheen, 0, 360, 441, 258, 441], 'rgba(177,247,223,.09)')
    polygon(g, [302 + sheen, 0, 385 + sheen, 0, 591, 424, 526, 424], 'rgba(177,247,223,.08)')
    polygon(g, [650 + sheen, 0, 777 + sheen, 0, 870, 414, 805, 427], 'rgba(177,247,223,.08)')
    polygon(g, [0, 369, 48, 360, 84, 401, 142, 393, 218, 456, 331, 456, 393, 423, 542, 445,
      682, 410, 736, 421, 816, 364, 899, 379, 960, 336, 960, 540, 0, 540], '#185169')
    polygon(g, [0, 494, 82, 477, 202, 498, 343, 471, 468, 492, 575, 469, 702, 494, 838, 471, 960, 483, 960, 540, 0, 540], '#246d77')
    stroke(g, [[0, 515], [168, 515], [223, 528], [343, 510], [473, 510]], 4, '#378b87')
    stroke(g, [[622, 524], [744, 512], [876, 522], [960, 514]], 4, '#378b87')
    for (var i = 0; i < 6; i++) {
      var way = i < 3 ? 1 : -1
      var x = (i < 3 ? 35 : 925) + way * (i % 3 * 33 + Math.sin(time + i) * 12)
      fish(g, x, 255 + i % 3 * 15 + Math.floor(i / 3) * 110, 0.7 + i % 3 * 0.16, phase === 4 ? '#ffbc72' : '#71cbbb', way)
    }
    for (var side = -1; side <= 1; side += 2) {
      g.save()
      g.translate(side < 0 ? 40 : 920, 531)
      g.scale(-side, 1)
      stroke(g, [[0, 4], [2, -30], [19, -69], [16, -99]], 13, '#153d56')
      stroke(g, [[2, -30], [-14, -60], [-32, -67]], 9, '#153d56')
      stroke(g, [[13, -54], [32, -65], [43, -90]], 9, '#153d56')
      kit.art.dot(g, -19, -29, 4, '#b0e7c7')
      kit.art.dot(g, -16, -48, 2.5, '#b0e7c7')
      g.restore()
    }
  }

  function bodyAt(one, count, i) {
    var centre = MIDDLE[count][i]
    var stage = LANES[count][i]
    var points = one && one.points
    if (!points) return null
    var a = points[7], b = points[8], left = points[1], right = points[2]
    var hips = a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      : left && right ? [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2 + 125] : [centre, 330]
    return points.map(function (p) {
      return p && [stage + (p[0] - hips[0]) * SCALE, HIP + (p[1] - hips[1]) * SCALE]
    })
  }

  function shift(g, x, y, scale) {
    g.translate(x, y)
    g.scale(scale, scale)
    g.translate(-x, -y)
  }

  function target(x, item, pose) {
    var radians = Math.PI / 180
    var a = pose && pose[1], b = pose && pose[2]
    var width = a && b ? kit.art.clamp(Math.abs(b[0] - a[0]) / 2, 28, 41) : 34
    var hipY = HIP
    var middle = x + Math.sin(item[5] * radians) * 91
    var shoulderY = 217
    var arms = [-1, 1].map(function (side, i) {
      var from = [middle + side * width, shoulderY]
      if (item[0] === 6) return [from, [x + side * 93, shoulderY + 10], [x + side * 97, shoulderY - 49]]
      var theta = item[3 + i] * radians
      var to = [from[0] + side * Math.cos(theta) * 95, from[1] + Math.sin(theta) * 95]
      return [from, to]
    })
    var legs = [-1, 1].map(function (side, i) {
      var from = [x + side * 20, hipY]
      if (!item[6]) {
        // The player's legs are free for an upper-body shape. Leave the reef open below those that the camera sees.
        var feet = pose && pose[11 + i]
        return feet ? [from, [kit.art.clamp(feet[0], from[0] - 46, from[0] + 46), 443]] : null
      }
      return [from, [from[0] + side * Math.tan(item[6] * radians) * 131, 442]]
    })
    return { arms: arms, legs: legs, lean: item[5], star: item[6], head: [middle + (middle - x) * 0.14, 166], axis: [[middle, shoulderY + 12], [x, hipY - 9]] }
  }

  // No shape yet: a round window, and whoever is there can be seen.
  function porthole(g, x, edge) {
    stroke(g, [[x, 205], [x, 372]], 190 + (edge ? 14 : 0), edge ? CREAM : '#000')
  }

  function hole(g, figure, edge, mask) {
    var colour = edge ? CREAM : '#000'
    var trim = edge ? 7 : 0
    var head = figure.head
    var leanFits = edge && figure.lean && (mask & 4)
    var legsFit = edge && figure.star && (mask & 4)
    kit.art.oval(g, head[0], head[1], 48 + trim, 44 + trim)
    g.fillStyle = leanFits ? MINT : colour
    g.fill()
    for (var i = 0; i < 2; i++) {
      if (figure.legs[i]) stroke(g, figure.legs[i], 42 + trim * 2, legsFit ? MINT : colour)
    }
    stroke(g, [[head[0], head[1] + 20], figure.axis[0]], 42 + trim * 2, leanFits ? MINT : colour)
    stroke(g, figure.axis, 82 + trim * 2, colour)
    for (i = 0; i < 2; i++) {
      var arm = figure.arms[i]
      stroke(g, arm, 39 + trim * 2, edge && (mask & (1 << i)) ? MINT : colour)
    }
  }

  function slab(g, x, width, y, depth, colours) {
    var l = x - width / 2, r = x + width / 2
    polygon(g, [l, y + 38, l + 24, y + 10, l + 75, y + 2, l + 124, y + 8, x, y - 2, r - 59, y + 4, r - 22, y + 15,
      r, y + 48, r - 4, y + depth - 18, r - 23, y + depth, l + 31, y + depth + 3, l + 3, y + depth - 17], colours[1], 8)
    polygon(g, [l, y + 38, l + 24, y + 10, l + 75, y + 2, l + 124, y + 8, x, y - 2, r - 59, y + 4, r - 22, y + 15,
      r, y + 48, r - 8, y + depth - 31, r - 24, y + depth - 16, l + 28, y + depth - 14, l + 10, y + depth - 32],
      colours[0], 5)
    stroke(g, [[l + 25, y + 27], [l + 75, y + 15], [x, y + 12], [r - 61, y + 17], [r - 30, y + 26]], 5, colours[2])
    for (var side = -1; side <= 1; side += 2) {
      var rim = x + side * (width / 2 - 22)
      stroke(g, [[rim, y + 60], [rim - side * 14, y + 76], [rim - side * 9, y + 112]], 4, colours[1])
      stroke(g, [[rim, y + depth - 96], [rim - side * 18, y + depth - 76], [rim - side * 13, y + depth - 52]], 5, colours[2])
      kit.art.dot(g, rim, y + 135, 6, colours[2])
      kit.art.dot(g, rim - side * 15, y + 149, 4, colours[1])
    }
  }

  function guide(g, figure, mask, opacity) {
    g.save()
    g.globalAlpha = opacity
    var arms = figure.arms
    var head = figure.head
    kit.art.oval(g, head[0], head[1], 46, 42)
    g.lineWidth = 4
    g.strokeStyle = figure.lean && (mask & 4) ? MINT : CREAM
    g.stroke()
    stroke(g, [figure.axis[0], figure.axis[1]], 8, CREAM)
    for (var i = 0; i < 2; i++) {
      stroke(g, arms[i], 7, mask & (1 << i) ? MINT : CREAM)
      var tip = arms[i][arms[i].length - 1]
      kit.art.dot(g, tip[0], tip[1], 18, mask & (1 << i) ? MINT : CREAM)
      if (figure.legs[i]) stroke(g, figure.legs[i], 8, figure.star && (mask & 4) ? MINT : CREAM)
    }
    g.restore()
  }

  function coral(g, x, item, pose, advance, contact, reaction, colours) {
    var outcome = item[2]
    var c = wallInk
    var figure = item[0] < 0 ? null : target(x, item, pose)
    if (outcome === 2 || outcome >= 3 && reaction >= 0.76 || outcome === 1 && reaction >= 0.91) return
    c.clearRect(0, 0, BUFFER_WIDTH, 540)
    c.save()
    c.translate(BUFFER_WIDTH / 2 - x, 0)
    slab(c, x, WALL_WIDTH, 82, 385, colours)
    // Draw the bright rim first, then punch a real window through the slab.
    if (figure) hole(c, figure, true, item[1])
    else porthole(c, x, true)
    c.globalCompositeOperation = 'destination-out'
    if (figure) hole(c, figure, false, 0)
    else porthole(c, x, false)
    c.restore()

    g.save()
    var size = kit.still ? 1 : 0.25 + Math.pow(advance, 1.65) * 0.75
    if (outcome === 1) {
      g.translate(0, kit.still ? 185 : reaction * 315)
      g.globalAlpha = kit.still ? 0.5 : 1 - reaction
    } else if (outcome >= 3) {
      g.translate(0, kit.still ? -170 : -reaction * 350)
      g.globalAlpha = kit.still ? 0.35 : 1 - reaction
    } else if (!kit.still) {
      var wobble = Math.sin(contact * 0.35) * Math.min(2.5, contact / 12)
      g.translate(wobble, -(1 - advance) * 204)
    }
    shift(g, x, 267, size)
    g.drawImage(wallCanvas, x - BUFFER_WIDTH / 2, 0)
    g.restore()
  }

  function effects(g, x, outcome, journey, pose, colours) {
    if (outcome < 1) return
    var i, power = kit.still ? 0.6 : journey
    if (outcome === 2) {
      g.save()
      g.globalAlpha = 1 - 0.8 * power
      for (i = 0; i < 12; i++) {
        var nx = x + ((i * 93 % 215) - 107) * (0.8 + power * 0.8)
        var ny = 140 + i % 4 * 66 + power * power * (92 + i % 4 * 59)
        g.save()
        g.translate(nx, ny)
        g.rotate(i + power * (i % 4 - 1))
        polygon(g, [-14, -8, 0, -14, 18, -3, 10, 13, -9, 11], colours[i % 3], 3)
        g.restore()
      }
      g.restore()
      if (!pose || !pose[0]) return
      var head = pose[0]
      g.save()
      g.translate(head[0] + 2, head[1] - 40 - Math.sin(Math.PI * power) * 24)
      g.rotate(0.22)
      polygon(g, [-31, 0, -16, -23, -2, -19, 9, -36, 19, -18, 27, -15, 33, 5, 1, 12], colours[0], 4)
      stroke(g, [[-21, -1], [0, 3], [22, 0]], 4, colours[2])
      g.restore()
    } else {
      g.save()
      g.globalAlpha = 1 - 0.72 * power
      for (i = 0; i < 12; i++) {
        var angle = i * Math.PI / 6
        var px = x + Math.cos(angle) * (56 + 113 * power)
        var py = (outcome === 1 ? 404 + 55 * power : 250) + Math.sin(angle) * (30 + 78 * power)
        if (outcome === 1) {
          kit.art.oval(g, px, py, 5 + i % 3, 5 + i % 3)
          g.lineWidth = 2
          g.strokeStyle = '#b5f8e6'
          g.stroke()
        } else {
          var r = outcome === 4 ? 10 : 7
          polygon(g, [px, py - r, px + r * 0.55, py, px, py + r, px - r * 0.55, py], outcome === 4 ? CREAM : MINT)
        }
      }
      g.restore()
    }
  }

  function drawFigure(g, one, pose, outcome) {
    if (!one || !pose) return
    g.save()
    g.translate(0, TOP)
    g.scale(SCALE, SCALE)
    var points = pose.map(function (point) { return point && [point[0] / SCALE, (point[1] - TOP) / SCALE] })
    kit.art.drawPuppet(g, one.slot, points, { face: outcome === 2 ? 'dizzy' : outcome === 4 ? 'wow' : 'happy' })
    g.restore()
  }

  function lane(g, one, i, count, item, advance, contact, colours, grand) {
    if (!item[8]) return
    var x = LANES[count][i]
    var pose = bodyAt(one, count, i)
    var outcome = item[2]
    var reaction = Math.min(1, item[7] / 77)
    coral(g, x, item, pose, advance, contact, reaction, colours)
    g.save()
    if (!kit.still && outcome >= 3) {
      var hop = Math.sin(reaction * Math.PI)
      g.translate(0, -hop * 21)
      shift(g, x, HIP, 1 + hop * 0.075)
    }
    // The wall and its hole are a different size until contact. Never draw coral over the live figure.
    drawFigure(g, one, pose, outcome)
    g.restore()
    if (!outcome && !kit.still && advance < 0.78 && item[0] >= 0) {
      guide(g, target(x, item, pose), item[1], Math.min(0.65, (0.78 - advance) * 3))
    }
    effects(g, x, outcome, reaction, pose, colours)
    var words = RESULTS[outcome] || (outcome === 1 ? '' : LABELS[item[0]] || 'Wait for it…')
    if (words) {
      polygon(g, [x - 125, 471, x - 113, 463, x + 113, 463, x + 125, 471, x + 125, 510,
        x + 111, 520, x - 111, 520, x - 125, 510], outcome >= 3 ? '#154f46' : '#193b50', 4)
      kit.fit(words, x, 491, 38, 224, outcome >= 3 ? MINT : '#fff7df')
    }
    if (item[9] && !outcome) {
      polygon(g, [x - 79, 74, x + 79, 74, x + 88, 91, x + 79, 108, x - 79, 108, x - 88, 91], '#78496c', 4)
      kit.write(TURNS[item[9]], x, 91, 30, CREAM)
    }
    if ((grand && outcome >= 3) || outcome === 4) {
      var cheer = kit.still ? 0.45 : Math.min(1, item[7] / 170)
      var school = grand ? 5 : 3
      for (var iFish = 0; iFish < school; iFish++) {
        var side = iFish % 2 ? -1 : 1
        fish(g, x + side * (62 + 16 * iFish + 78 * cheer), 423 - iFish * 17 - Math.sin(cheer * Math.PI) * 55,
          0.8 + iFish * 0.11, CREAM, side)
      }
    }
  }

  root.HafaBody.add('shapes', {
    title: 'Make the shape',
    names: { 1: [[480, 440]], 2: [[245, 440], [606, 440]] }, // Over the plate with the shape's name.
    mount: function (tools) {
      kit = tools
      wallCanvas = kit.art.newCanvas(BUFFER_WIDTH, 540)
      wallInk = wallCanvas.getContext('2d')
    },
    begin: function () { heard = null },
    // The Mac draws it, and its video is on the screen. The page's own canvas goes, and its sounds stay.
    away: function () {},
    // It has the whole screen then. A TV that gets no video plays on this canvas, with the page's lines around it.
    isMirror: true, // The Mac's picture shows them where they stand, also while they step into their spot.
    isWhole: function (view) { return Boolean(view && view.step !== 'camera' && kit && kit.isDrawn()) },
    // What look/painter.js paints before anybody plays, until its video is there.
    still: function (view) { return '/games/shapes/look/' + (view.people === 2 ? 'title-two.jpg' : 'title.jpg') },
    unmount: function () { wallCanvas = wallInk = kit = null },
    back: back,
    demo: function (g, ms) {
      back(g, ms)
      var lift = kit.still ? 1 : kit.art.clamp((ms % 3300 - 250) / 720, 0, 1)
      var item = [0, lift >= 0.84 ? 3 : lift >= 0.62 ? 1 : 0, 0, -89, -89, 0, 0, 0, 1, 0]
      var points = kit.art.standIn({ x: 480, sits: true, left: [400, 327 - 250 * lift], right: [553 + 11 * lift, 327 - 225 * lift] })
      lane(g, { slot: 0, points: points }, 0, 1, item, lift, 0, CORAL[0], false)
      kit.write('Make the shape!', 480, 64, 52, CREAM)
    },
    frame: function (show) {
      var wall = show[0]
      if (wall < 0) return
      var lanes = show[5]
      var same = heard && heard.wall === wall
      if (!same && show[1] < 15 && lanes.some(function (item) { return item[8] })) kit.sound('dash')
      var announced = false
      var checked = lanes.map(function (item, i) {
        var previous = same && heard.lanes[i]
        if (item[2] && item[8] && previous && !previous.outcome) kit.sound(SOUNDS[item[2]])
        if (item[9] && previous && previous.id !== item[0] && !announced) {
          kit.sound('side')
          announced = true
        }
        var lit = previous && previous.id === item[0] ? previous.lit : 0
        if (!item[2] && (item[1] & ~lit)) kit.sound('pop')
        return { id: item[0], lit: lit | item[1], outcome: item[2] }
      })
      if (same && lanes.some(function (item) { return item[8] && !item[2] }) &&
          BEATS.some(function (beat) { return heard.advance < beat && show[1] >= beat })) kit.sound('tick')
      heard = { wall: wall, lanes: checked, advance: show[1] }
    },
    draw: function (g, now) {
      var show = now.newest
      var wall = show[0]
      var colours = CORAL[Math.floor(Math.max(0, wall) / 2)]
      back(g, now.ms, Math.floor(Math.max(0, wall) / 2))
      if (wall < 0) {
        now.people.forEach(function (one, i) {
          drawFigure(g, one, bodyAt(one, now.people.length, i), 0)
        })
        return
      }
      var advance = show[1]
      var reaction = show[2]
      if (now.from[0] === wall && now.to[0] === wall) {
        advance = kit.art.mix(now.from[1], now.to[1], now.mix)
        reaction = kit.art.mix(now.from[2], now.to[2], now.mix)
      }
      show[5].forEach(function (item, i) {
        lane(g, now.people[i], i, show[5].length, item, advance / 100, reaction, colours, wall === 9)
      })
      kit.write(String(wall + 1) + ' / 10', 73, 28, 28, CREAM)
      if (show[6]) kit.write('Level ' + show[6], 880, 28, 28, CREAM)
      kit.write(String(show[3] + show[4]) + ' fit', 73, 58, 24, CREAM)
      if (wall === 9) kit.write('Golden wall', 480, 59, 24, CREAM)
    }
  })
}(typeof window !== 'undefined' ? window : this))
