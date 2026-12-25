/* The TV's part of Island Mini Golf, in the style an old TV browser reads. It also makes the balls for the phone:
 * phone.js loads this file too and uses only HafaGolfArt.
 *
 * What stands still (the sea, the hole, the players' cards) is on canvases of their own and drawn again only when it
 * changes. Moving, at the very most: 8 balls, 8 arrows, 8 little animals, 2 crabs or pieces of driftwood, the flag,
 * 8 short effects, and 24 bits of confetti for a hole in one.
 */
(function (root) {
  'use strict'

  var CONFETTI = 24 // The one number that cuts the decoration. 0 is none.

  // --- Pictures: eight balls ---

  var INK = '#1a2332'
  // The shared player colours (games/look), each with a pattern of its own.
  var COLOURS = [
    { name: 'coral with dots', colour: '#c72646', mark: 'rgba(255,255,255,0.55)', deep: '#5c0f1d', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294f0', mark: 'rgba(255,255,255,0.6)', deep: '#06385a', shape: 'waves' },
    { name: 'gold with stripes', colour: '#b58e00', mark: 'rgba(255,255,255,0.55)', deep: '#4a3a00', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#7149f5', mark: 'rgba(255,255,255,0.55)', deep: '#2a1a66', shape: 'diamonds' },
    { name: 'teal with zigzags', colour: '#007c70', mark: 'rgba(255,255,255,0.55)', deep: '#003a36', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#f0489a', mark: 'rgba(110,10,70,0.55)', deep: '#5e1440', shape: 'rings' },
    { name: 'green with checks', colour: '#1fa65e', mark: 'rgba(26,35,50,0.4)', deep: '#0c4527', shape: 'checks' },
    { name: 'brown with bars', colour: '#ad6306', mark: 'rgba(255,255,255,0.55)', deep: '#4a2a02', shape: 'bars' }
  ]

  function newCanvas(width, height) {
    var canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }

  function dot(c, x, y, r) {
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fill()
  }

  function line(c, points) {
    c.beginPath()
    c.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.stroke()
  }

  // On a ball 100 wide with its middle at 0. Few and big: on the TV a ball is small.
  var SHAPES = {
    dots: function (c) { dot(c, 0, 0, 13); dot(c, -30, -16, 10); dot(c, 30, -16, 10); dot(c, -17, 30, 10); dot(c, 19, 30, 10); dot(c, 0, -36, 9) },
    waves: function (c) {
      for (var y = -24; y <= 26; y += 25) {
        c.beginPath()
        c.moveTo(-50, y)
        c.quadraticCurveTo(-25, y - 22, 0, y)
        c.quadraticCurveTo(25, y + 22, 50, y)
        c.stroke()
      }
    },
    stripes: function (c) { line(c, [-50, 10, 10, -50]); line(c, [-40, 40, 40, -40]); line(c, [-10, 50, 50, -10]) },
    diamonds: function (c) {
      c.beginPath()
      c.moveTo(0, -36)
      c.lineTo(28, 0)
      c.lineTo(0, 36)
      c.lineTo(-28, 0)
      c.fill()
    },
    zigzags: function (c) { line(c, [-50, -8, -25, -28, 0, -8, 25, -28, 50, -8]); line(c, [-50, 26, -25, 6, 0, 26, 25, 6, 50, 26]) },
    rings: function (c) {
      c.beginPath()
      c.arc(0, 0, 24, 0, Math.PI * 2)
      c.stroke()
    },
    checks: function (c) { c.fillRect(-50, -50, 50, 50); c.fillRect(0, 0, 50, 50) },
    bars: function (c) { c.fillRect(-24, -50, 14, 100); c.fillRect(10, -50, 14, 100) }
  }

  function makeBall(slot, size) {
    var look = COLOURS[slot]
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.translate(size / 2, size / 2)
    c.scale(size / 128, size / 128)
    c.fillStyle = INK
    dot(c, 0, 0, 63)
    c.fillStyle = '#ffffff'
    dot(c, 0, 0, 56)
    c.save()
    c.beginPath()
    c.arc(0, 0, 47, 0, Math.PI * 2)
    c.clip()
    c.fillStyle = look.colour
    c.fillRect(-50, -50, 100, 100)
    c.fillStyle = c.strokeStyle = look.mark
    c.lineWidth = 11
    SHAPES[look.shape](c)
    c.restore()
    return canvas
  }

  // From the ball toward (cos, sin): the longer and the more dots, the stronger. `strong` goes from 0 to 1.
  function drawArrow(c, x, y, turn, strong, colour, size) {
    var cos = Math.cos(turn)
    var sin = Math.sin(turn)
    var from = 17 * size
    var to = from + (18 + strong * 118) * size
    var head = (9 + strong * 5) * size
    var wide = (3.4 + strong * 2.6) * size
    for (var i = 0; i < 2; i++) {
      var more = i === 0 ? 3 * size : 0
      c.fillStyle = i === 0 ? INK : colour
      c.beginPath()
      c.moveTo(x + cos * (from - more) - sin * (wide * 0.5 + more), y + sin * (from - more) + cos * (wide * 0.5 + more))
      c.lineTo(x + cos * (to - head) - sin * (wide + more), y + sin * (to - head) + cos * (wide + more))
      c.lineTo(x + cos * (to - head - more) - sin * (head + more * 1.8), y + sin * (to - head - more) + cos * (head + more * 1.8))
      c.lineTo(x + cos * (to + head * 0.4 + more * 1.6), y + sin * (to + head * 0.4 + more * 1.6))
      c.lineTo(x + cos * (to - head - more) + sin * (head + more * 1.8), y + sin * (to - head - more) - cos * (head + more * 1.8))
      c.lineTo(x + cos * (to - head) + sin * (wide + more), y + sin * (to - head) - cos * (wide + more))
      c.lineTo(x + cos * (from - more) + sin * (wide * 0.5 + more), y + sin * (from - more) - cos * (wide * 0.5 + more))
      c.fill()
    }
  }

  // White, and at full strength gold.
  function strengthColour(strong) {
    return strong > 0.8 ? '#ffb53b' : strong > 0.45 ? '#ffe28a' : '#ffffff'
  }

  root.HafaGolfArt = { COLOURS: COLOURS, makeBall: makeBall, drawArrow: drawArrow, strengthColour: strengthColour }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  // The same as in rules.mjs and ground.mjs.
  var STEPS = 30
  var FIELDS = 6
  var STILL = 0
  var ROLLING = 1
  var WET = 2
  var TUNNEL = 3
  var IN = 4
  var GONE = 5
  var AIR = 8
  var CUPS = [16, 24, 33, 43]
  var CUP = CUPS[0]
  var CRAB = 19
  var TURN = Math.PI * 2

  var BALL = 27 // A ball's picture. The one that rolls is 20, and the rest is its rim.
  var PIN = 34
  var FACE = 48
  var CARDS = 450 // From here down are the players' cards.
  var GOAL = 'Pull back, let go, into the hole!'
  var EFFECT_MS = 550
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
  var CONFETTI_COLOURS = ['#ffd13b', '#ef4b4c', '#3ba3f8', '#ffffff', '#ff9bb3']

  var ctx, still, view, g, stage, cover, coverKey, shoutEl, loop
  var ground, groundOf, cards, cardsKey, crab, faces, avatars, balls, pins, pinKey, made
  var hole, clock, spins, places, effects, aces, holed, bounced, animals, digits, digitsKey, rings, ringsKey, putted

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    stage = ctx.el('div', 'golf-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'golf-cover')
    cover.hidden = true
    stage.appendChild(cover)
    ground = newCanvas(960, 540).getContext('2d')
    cards = newCanvas(960, 540 - CARDS).getContext('2d')
    groundOf = null
    cardsKey = null
    faces = {}
    avatars = {} // By player: a picture stays when somebody leaves.
    balls = []
    made = 0
    coverKey = null
    shoutEl = null
    loop = null
    view = null
    crab = load('art/crab.svg')
    animals = {}
    digits = newCanvas(120, 72).getContext('2d')
    rings = newCanvas(100, 100).getContext('2d')
    clearRound()
  }

  function unmount() {
    closeCover()
  }

  function load(path) {
    var img = ctx.art(path)
    img.onload = arrived
    return img
  }

  function arrived() {
    made += 1
    cardsKey = null
    if (view) redraw()
  }

  function ready(img) {
    return img && img.complete && img.naturalWidth ? img : null
  }

  function clearRound() {
    hole = null
    clock = null
    spins = []
    places = []
    effects = []
    holed = []
    aces = null
    pins = []
    pinKey = null
    bounced = 0
    digitsKey = null
    ringsKey = null
    putted = []
  }

  function playerOf(golfer) {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === golfer.id) return view.players[n]
    return null // They left, or it's a computer.
  }

  function nameOf(golfer) {
    if (golfer.name) return golfer.name
    var player = playerOf(golfer)
    return player ? ctx.name(player) : ''
  }

  function faceOf(golfer) {
    var player = playerOf(golfer)
    if (player) avatars[golfer.id] = player.avatar
    if (golfer.name) avatars[golfer.id] = animalFor(golfer)
    var avatar = avatars[golfer.id]
    if (avatar && !faces[avatar]) faces[avatar] = load(avatar)
    return ready(faces[avatar])
  }

  // A computer player gets an animal nobody has, and keeps it while that's so.
  function animalFor(golfer) {
    var taken = {}
    var n
    for (n = 0; n < view.players.length; n++) taken[view.players[n].avatar] = true
    for (var id in animals) if (id !== golfer.id) taken[animals[id]] = true
    if (animals[golfer.id] && !taken[animals[golfer.id]]) return animals[golfer.id]
    for (n = 1; n < 12; n++) if (!taken[animal(n)]) break
    return (animals[golfer.id] = animal(n))
  }

  function animal(n) {
    return 'avatar-' + (n < 10 ? '0' : '') + n
  }

  function ballOf(golfer) {
    if (!balls[golfer.slot]) balls[golfer.slot] = makeBall(golfer.slot, 96)
    return balls[golfer.slot]
  }

  // --- The hole, from above ---

  function path(c, points) {
    c.beginPath()
    c.moveTo(points[0][0], points[0][1])
    for (var i = 1; i < points.length; i++) c.lineTo(points[i][0], points[i][1])
    c.closePath()
  }

  function areaPath(c, area) {
    c.beginPath()
    if (area.oval) {
      c.save()
      c.translate(area.oval[0], area.oval[1])
      c.scale(area.oval[2] / 100, area.oval[3] / 100)
      c.arc(0, 0, 100, 0, TURN)
      c.restore()
    } else c.rect(area.box[0], area.box[1], area.box[2], area.box[3])
  }

  function each(list, run) {
    for (var i = 0; i < list.length; i++) run(list[i], i)
  }

  // The same picture for a round and for the putt of the game.
  function drawHole(c, all) {
    c.fillStyle = '#1f86b3'
    c.fillRect(0, 0, 960, 540)
    c.lineJoin = 'round'
    c.lineCap = 'round'
    // An island in the shape of the hole.
    each([[132, '#2b9cc4'], [104, '#4fbdd4'], [70, '#f0cf95'], [62, '#f6dcaa']], function (ring) {
      c.strokeStyle = c.fillStyle = ring[1]
      c.lineWidth = ring[0]
      each(all.floors, function (floor) {
        path(c, floor)
        c.stroke()
        c.fill()
      })
      if (!all.tunnel) return
      c.lineWidth = ring[0] - 10
      line(c, all.tunnel.from.concat(all.tunnel.to))
    })
    if (all.tunnel) {
      c.setLineDash([2, 17])
      c.strokeStyle = '#c99c5e'
      c.lineWidth = 7
      line(c, all.tunnel.from.concat(all.tunnel.to))
      c.setLineDash([])
    }
    // Planks round the floor. Half of a line is under the grass.
    each([[24, INK], [16, '#a9672f'], [8, '#c98a4b']], function (ring) {
      c.strokeStyle = ring[1]
      c.lineWidth = ring[0]
      each(all.floors, function (floor) {
        path(c, floor)
        c.stroke()
      })
    })
    each(all.floors, function (floor) {
      c.save()
      path(c, floor)
      c.clip()
      c.fillStyle = '#93d6a0'
      c.fillRect(0, 0, 960, 540)
      c.fillStyle = '#a2dfac'
      for (var x = 0; x < 960; x += 96) c.fillRect(x, 0, 48, 540)
      drawFloor(c, all)
      c.restore()
    })
    each(all.blocks, function (block) {
      path(c, block)
      c.fillStyle = '#c98a4b'
      c.fill()
      c.lineWidth = 5
      c.strokeStyle = INK
      c.stroke()
    })
    each(all.rocks, function (rock) {
      c.fillStyle = INK
      dot(c, rock[0], rock[1], rock[2] + 2)
      c.fillStyle = '#8da0b5'
      dot(c, rock[0], rock[1], rock[2] - 3)
      c.fillStyle = '#cbd7e3'
      dot(c, rock[0] - rock[2] * 0.2, rock[1] - rock[2] * 0.24, rock[2] * 0.52)
    })
    if (all.tunnel) {
      mouth(c, all.tunnel.from[0], all.tunnel.from[1])
      mouth(c, all.tunnel.to[0], all.tunnel.to[1])
      var out = all.tunnel.way * Math.PI / 180 // Which way they come out.
      each([44, 62], function (far) { chevron(c, all.tunnel.to[0] + Math.cos(out) * far, all.tunnel.to[1] + Math.sin(out) * far, out, 14) })
    }
  }

  function drawFloor(c, all) {
    // The tee.
    c.fillStyle = 'rgba(26,35,50,0.13)'
    roundBox(c, all.tee[0] - 46, all.tee[1] - 56, 64, 112, 10)
    c.fill()
    each(all.slopes, function (slope) {
      if (slope.box) {
        c.fillStyle = 'rgba(16,94,60,0.2)'
        c.fillRect(slope.box[0], slope.box[1], slope.box[2], slope.box[3])
        var way = Math.atan2(slope.push[1], slope.push[0])
        var columns = Math.max(1, Math.round(slope.box[2] / 60))
        var rows = Math.max(1, Math.round(slope.box[3] / 54))
        for (var n = 0; n < columns; n++) {
          for (var m = 0; m < rows; m++) {
            chevron(c, slope.box[0] + (n + 0.5) / columns * slope.box[2], slope.box[1] + (m + 0.5) / rows * slope.box[3], way, 13)
          }
        }
        return
      }
      if (slope.push < 0) { // A crater: everything rolls to its middle.
        c.fillStyle = '#8ccf97'
        dot(c, slope.hill[0], slope.hill[1], slope.hill[3] - 7)
        for (var k = 0; k < 6; k++) {
          var to = (k + 0.5) / 6 * TURN
          chevron(c, slope.hill[0] + Math.cos(to) * 40, slope.hill[1] + Math.sin(to) * 40, to + Math.PI, 8)
        }
        return
      }
      each([[slope.hill[3], 'rgba(16,94,60,0.2)'], [(slope.hill[3] + slope.hill[2]) / 2, 'rgba(16,94,60,0.12)']], function (ring) {
        c.fillStyle = ring[1]
        dot(c, slope.hill[0], slope.hill[1], ring[0])
      })
      c.fillStyle = '#c4f0c8'
      dot(c, slope.hill[0], slope.hill[1], slope.hill[2])
      for (var i = 0; i < 10; i++) {
        var turn = (i + 0.5) / 10 * TURN
        var far = (slope.hill[2] + slope.hill[3]) / 2 + 4
        chevron(c, slope.hill[0] + Math.cos(turn) * far, slope.hill[1] + Math.sin(turn) * far, turn, 11)
      }
    })
    each(all.sand, function (area) {
      areaPath(c, area)
      c.fillStyle = '#f3d694'
      c.fill()
      c.lineWidth = 5
      c.strokeStyle = '#d9b36a'
      c.stroke()
      c.save()
      areaPath(c, area)
      c.clip()
      c.fillStyle = '#d9b36a'
      var middle = area.oval || [area.box[0] + area.box[2] / 2, area.box[1] + area.box[3] / 2, area.box[2], area.box[3]]
      for (var i = 0; i < 46; i++) dot(c, middle[0] + Math.cos(i * 2.4) * Math.sqrt(i / 46) * middle[2] * 0.93, middle[1] + Math.sin(i * 2.4) * Math.sqrt(i / 46) * middle[3] * 0.93, 2.4)
      c.restore()
    })
    each(all.water, function (area) {
      areaPath(c, area)
      c.fillStyle = '#2f8fe0'
      c.fill()
      c.save()
      areaPath(c, area)
      c.clip()
      c.strokeStyle = 'rgba(255,255,255,0.55)'
      c.lineWidth = 4
      var box = area.box || [area.oval[0] - area.oval[2], area.oval[1] - area.oval[3], area.oval[2] * 2, area.oval[3] * 2]
      for (var y = box[1] + 24, n = 0; y < box[1] + box[3]; y += 30, n++) {
        for (var x = box[0] + (n % 2 ? 48 : 18); x < box[0] + box[2]; x += 62) {
          c.beginPath()
          c.moveTo(x - 13, y)
          c.quadraticCurveTo(x, y - 9, x + 13, y)
          c.stroke()
        }
      }
      c.restore()
      areaPath(c, area)
      c.lineWidth = 6
      c.strokeStyle = '#eafaff'
      c.stroke()
    })
    each(all.jumps, function (jump) {
      c.fillStyle = INK
      roundBox(c, jump.box[0] - 3, jump.box[1] - 3, jump.box[2] + 6, jump.box[3] + 6, 7)
      c.fill()
      c.fillStyle = '#f2c58d'
      roundBox(c, jump.box[0], jump.box[1], jump.box[2], jump.box[3], 5)
      c.fill()
      for (var n = 0; n < 3; n++) chevron(c, jump.box[0] + jump.box[2] / 2, jump.box[1] + (n + 0.5) / 3 * jump.box[3], jump.way * Math.PI / 180, 13, '#8f4e24')
    })
    // The cup.
    c.fillStyle = '#ffffff'
    dot(c, all.cup[0], all.cup[1], CUP + 3)
    c.fillStyle = INK
    dot(c, all.cup[0], all.cup[1], CUP)
  }

  // Which way it goes down, or where to roll.
  function chevron(c, x, y, way, size, colour) {
    c.save()
    c.translate(x, y)
    c.rotate(way)
    c.strokeStyle = colour || 'rgba(12,69,39,0.5)'
    c.lineWidth = size * 0.42
    line(c, [-size * 0.4, -size * 0.8, size * 0.4, 0, -size * 0.4, size * 0.8])
    c.restore()
  }

  function mouth(c, x, y) {
    c.fillStyle = INK
    dot(c, x, y, CUP + 13)
    c.fillStyle = '#8da0b5'
    for (var i = 0; i < 9; i++) dot(c, x + Math.cos(i / 9 * TURN) * (CUP + 5), y + Math.sin(i / 9 * TURN) * (CUP + 5), 6.5)
    c.fillStyle = '#0a1420'
    dot(c, x, y, CUP + 1)
  }

  function roundBox(c, x, y, width, height, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arcTo(x + width, y, x + width, y + height, r)
    c.arcTo(x + width, y + height, x, y + height, r)
    c.arcTo(x, y + height, x, y, r)
    c.arcTo(x, y, x + width, y, r)
    c.closePath()
  }

  function showGround(all) {
    if (groundOf === all) return
    groundOf = all
    drawHole(ground, all)
  }

  // --- What moves ---

  // The same sums as moverAt in ground.mjs.
  function moverAt(mover, step) {
    var t = (step / STEPS / mover.every + (mover.late || 0)) % 1
    if (mover.spin) {
      var dx = Math.cos(t * TURN) * mover.spin[2]
      var dy = Math.sin(t * TURN) * mover.spin[2]
      return [mover.spin[0] - dx, mover.spin[1] - dy, mover.spin[0] + dx, mover.spin[1] + dy]
    }
    var there = mover.crab ? Math.max(0, Math.min(1, (t < 0.5 ? t : 1 - t) * 2.5 - 0.125)) : (1 - Math.cos(t * TURN)) / 2
    var from = mover.crab || mover.gate
    var mx = mover.by[0] * there
    var my = mover.by[1] * there
    return mover.crab ? [from[0] + mx, from[1] + my] : [from[0] + mx, from[1] + my, from[2] + mx, from[3] + my]
  }

  function drawMovers(all, step) {
    each(all.movers, function (mover) {
      var at = moverAt(mover, step)
      if (mover.crab) {
        var size = CRAB * 2.9
        var before = moverAt(mover, step - 1)
        var walks = Math.abs(before[0] - at[0]) + Math.abs(before[1] - at[1]) > 0.05
        g.fillStyle = 'rgba(26,35,50,0.22)'
        dot(g, at[0], at[1] + 8, CRAB)
        g.save()
        g.translate(at[0], at[1])
        if (walks && !still) g.rotate(Math.sin(step / 2.2) * 0.13)
        if (ready(crab)) g.drawImage(crab, -size / 2, -size * 0.56, size, size)
        else {
          g.fillStyle = '#ff8533'
          dot(g, 0, 0, CRAB)
        }
        g.restore()
        return
      }
      g.lineCap = 'round'
      each([[17, INK], [10, '#c98a4b']], function (ring) {
        g.strokeStyle = ring[1]
        g.lineWidth = ring[0]
        line(g, at)
      })
      g.strokeStyle = '#8f4e24'
      g.lineWidth = 2.5
      var x = (at[2] - at[0]) * 0.18
      var y = (at[3] - at[1]) * 0.18
      line(g, [at[0] + x, at[1] + y, at[2] - x * 2, at[3] - y * 2])
      if (!mover.spin) return
      g.fillStyle = INK
      dot(g, mover.spin[0], mover.spin[1], 9)
      g.fillStyle = '#ffd13b'
      dot(g, mover.spin[0], mover.spin[1], 5)
    })
  }

  function drawFlag(all, now, pale) {
    var x = all.cup[0]
    var y = all.cup[1]
    var wave = still ? 0 : Math.sin(now / 300) * 3
    g.globalAlpha = pale ? 0.35 : 1
    g.lineCap = 'round'
    g.strokeStyle = INK
    g.lineWidth = 7
    line(g, [x, y - 2, x, y - 58])
    g.strokeStyle = '#ffffff'
    g.lineWidth = 3
    line(g, [x, y - 2, x, y - 58])
    g.beginPath()
    g.moveTo(x + 1, y - 59)
    g.quadraticCurveTo(x + 18, y - 58 + wave, x + 36, y - 47 + wave)
    g.quadraticCurveTo(x + 18, y - 42 - wave, x + 1, y - 34)
    g.closePath()
    g.fillStyle = '#ef4b4c'
    g.fill()
    g.lineJoin = 'round'
    g.strokeStyle = INK
    g.lineWidth = 4
    g.stroke()
    g.globalAlpha = 1
  }

  function drawBall(golfer, spin, x, y, up) {
    var size = BALL * (1 + up * 0.5)
    g.fillStyle = 'rgba(26,35,50,0.3)'
    dot(g, x + 2 + up * 10, y + 4 + up * 26, BALL * 0.46)
    g.save()
    g.translate(x, y - up * 14)
    g.rotate(spin || 0)
    g.drawImage(ballOf(golfer), -size / 2, -size / 2, size, size)
    g.restore()
  }

  // Over a ball that lies still is its player's animal, so everybody finds their own. Where two would hide each other
  // or the cup, one goes round to where there's room. They stay there until a ball lies somewhere else.
  function placePins(numbers) {
    var key = made + '|'
    var list = []
    for (var i = 0; i < view.golfers.length; i++) {
      if (numbers[i * FIELDS + 2] !== STILL) continue
      list.push({ i: i, x: numbers[i * FIELDS] / 2, y: numbers[i * FIELDS + 1] / 2 })
      key += i + ':' + numbers[i * FIELDS] + ',' + numbers[i * FIELDS + 1] + ';'
    }
    if (key === pinKey) return
    pinKey = key
    pins = []
    each(list, function (one) {
      var best = null
      for (var far = 34; far <= 118 && !(best && best.cost === 0); far += 21) {
        for (var n = 0; n < 12; n++) {
          var turn = -Math.PI / 2 + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * Math.PI / 6
          var x = one.x + Math.cos(turn) * far
          var y = one.y + Math.sin(turn) * far
          var cost = x < 20 || x > 940 || y < 20 || y > CARDS - 22 ? 500 : 0
          for (var m = 0; m < pins.length; m++) cost += Math.max(0, PIN + 2 - Math.hypot(pins[m].px - x, pins[m].py - y))
          for (m = 0; m < list.length; m++) cost += Math.max(0, PIN / 2 + 11 - Math.hypot(list[m].x - x, list[m].y - y))
          cost += Math.max(0, PIN / 2 + CUP + 4 - Math.hypot(hole.cup[0] - x, hole.cup[1] - y))
          if (!best || cost < best.cost - 0.01) best = { cost: cost, x: x, y: y }
          if (cost === 0) break
        }
      }
      pins.push({ i: one.i, x: one.x, y: one.y, px: best.x, py: best.y })
    })
  }

  function drawPins(now) {
    each(pins, function (pin) {
      var golfer = view.golfers[pin.i]
      var up = still ? 0 : Math.sin(now / 260 + pin.i) * 1.5
      var turn = Math.atan2(pin.y - pin.py, pin.x - pin.px)
      var look = COLOURS[golfer.slot]
      g.strokeStyle = INK
      g.lineWidth = 5
      line(g, [pin.x - Math.cos(turn) * 13, pin.y - Math.sin(turn) * 13, pin.px, pin.py + up])
      g.fillStyle = INK
      dot(g, pin.px, pin.py + up, PIN / 2 + 1)
      g.fillStyle = look.colour
      dot(g, pin.px, pin.py + up, PIN / 2 - 1.5)
      g.fillStyle = '#fff6e5'
      dot(g, pin.px, pin.py + up, PIN / 2 - 4.5)
      var face = faceOf(golfer)
      if (face) g.drawImage(face, pin.px - 12, pin.py + up - 12, 24, 24)
    })
  }

  // --- The cards along the bottom ---

  function drawCards(numbers) {
    var key = [made]
    for (var i = 0; i < view.golfers.length; i++) key.push(nameOf(view.golfers[i]), numbers[i * FIELDS + 2] === IN ? 'in' : numbers[i * FIELDS + 2] === GONE ? 'gone' : '', numbers[i * FIELDS + 3], putted[i] || 0)
    key = key.join('|')
    if (key === cardsKey) return
    cardsKey = key
    var c = cards
    var many = view.golfers.length
    var wide = Math.min(206, 946 / many)
    var left = (960 - wide * many) / 2
    c.fillStyle = '#0b2a3d'
    c.fillRect(0, 0, 960, 540 - CARDS)
    c.textBaseline = 'middle'
    for (i = 0; i < many; i++) {
      var golfer = view.golfers[i]
      var state = numbers[i * FIELDS + 2]
      var x = left + i * wide + 3
      var w = wide - 6
      c.globalAlpha = state === GONE ? 0.45 : 1
      c.fillStyle = state === IN ? '#1d5a45' : '#123a52'
      roundBox(c, x, 6, w, 78, 13)
      c.fill()
      c.fillStyle = COLOURS[golfer.slot].colour
      roundBox(c, x, 6, w, 7, 3)
      c.fill()
      var face = faceOf(golfer)
      var middle = x + w / 2 - 4
      c.drawImage(ballOf(golfer), middle - 52, 28, 26, 26)
      var size = golfer.name ? 34 : 42
      if (face) c.drawImage(face, middle - 32 - size / 10, 17, size, size)
      c.fillStyle = state === IN ? '#ffd13b' : '#ffffff'
      c.textAlign = 'center'
      var strokes = numbers[i * FIELDS + 3]
      var free = golfer.free > (putted[i] || 0) && strokes === 0 && state !== IN
      if (free) c.fillStyle = '#ffd13b'
      c.font = '900 ' + (free ? 17 : strokes > 9 ? 27 : 36) + FONT
      c.fillText(free ? 'FREE' : String(strokes), middle + (strokes > 9 ? 25 : 30), golfer.name ? 34 : 38)
      if (state === IN) { // A little flag: in the hole.
        c.fillStyle = '#ef4b4c'
        c.beginPath()
        c.moveTo(middle + 46, 18)
        c.lineTo(middle + 60, 24)
        c.lineTo(middle + 46, 30)
        c.fill()
        c.fillStyle = '#ffffff'
        c.fillRect(middle + 44, 17, 3, 26)
      }
      c.fillStyle = '#ffffff'
      c.font = '800 17' + FONT
      c.fillText(nameOf(golfer), middle + 4, golfer.name ? 60 : 70, w - 10)
      if (golfer.name) {
        c.fillStyle = '#ffd13b'
        c.font = '800 14' + FONT
        c.fillText('Computer', middle + 4, 76, w - 10)
      }
      c.globalAlpha = 1
    }
  }

  function drawClock() {
    if (clock[1] !== 1) return
    if (digitsKey !== clock[2]) { // A picture of the number: an old TV is slow at outlined letters.
      digitsKey = clock[2]
      var hurry = clock[2] <= 10
      digits.clearRect(0, 0, 120, 72)
      digits.font = '900 ' + (hurry ? 50 : 34) + FONT
      digits.textAlign = 'center'
      digits.textBaseline = 'middle'
      digits.lineJoin = 'round'
      digits.lineWidth = 8
      digits.strokeStyle = INK
      digits.strokeText(String(clock[2]), 60, 36)
      digits.fillStyle = hurry ? '#ffd13b' : '#ffffff'
      digits.fillText(String(clock[2]), 60, 36)
    }
    g.drawImage(digits.canvas, 862, 0)
  }

  // The bigger holes, each in the colours of those who play to it, until they're in.
  function drawRings(numbers) {
    var key = ''
    each(view.golfers, function (golfer, i) { if (golfer.wide && numbers[i * FIELDS + 2] !== IN && numbers[i * FIELDS + 2] !== GONE) key += i + ',' })
    if (key !== ringsKey) {
      ringsKey = key
      rings.clearRect(0, 0, 100, 100)
      var who = key.split(',').slice(0, -1)
      for (var size = CUPS.length - 1; size > 0; size--) {
        var same = who.filter(function (i) { return view.golfers[i].wide === size })
        if (!same.length) continue
        rings.fillStyle = INK
        dot(rings, 50, 50, CUPS[size] + 4)
        rings.lineWidth = 6
        each(same, function (i, n) {
          rings.strokeStyle = COLOURS[view.golfers[i].slot].colour
          rings.beginPath()
          rings.arc(50, 50, CUPS[size], n / same.length * TURN - Math.PI / 2, (n + 1) / same.length * TURN - Math.PI / 2)
          rings.stroke()
        })
      }
      if (who.length) { // The cup everybody has is still there in the middle.
        rings.fillStyle = '#ffffff'
        dot(rings, 50, 50, CUP + 2)
        rings.fillStyle = INK
        dot(rings, 50, 50, CUP)
      }
    }
    if (key) g.drawImage(rings.canvas, hole.cup[0] - 50, hole.cup[1] - 50)
  }

  // --- Between the holes ---

  function update(next) {
    var before = view
    view = next
    if (!before || before.stageNumber !== view.stageNumber) {
      shout('')
      if (view.step === 'play') {
        clearRound()
        closeCover()
      }
    }
    if (view.step !== 'play') cardsKey = null
    redraw()
  }

  function redraw() {
    if (view.step === 'ready') showReady()
    if (view.step === 'wait') showWait()
    if (view.step === 'count') showCount()
    if (view.step === 'best') showBest()
  }

  function closeCover() {
    if (loop) cancelAnimationFrame(loop)
    loop = null
    cover.hidden = true
    cover.textContent = ''
    coverKey = null
  }

  function openCover(kind, key) {
    if (coverKey === kind + key) return false
    var same = coverKey && coverKey.indexOf(kind) === 0
    closeCover()
    coverKey = kind + key
    cover.className = 'golf-cover is-' + kind + (same ? ' is-same' : '')
    cover.hidden = false
    return true
  }

  function people() {
    var key = made + ';'
    each(view.golfers, function (golfer) { key += golfer.slot + nameOf(golfer) + ';' })
    return key
  }

  function portrait(golfer, size) {
    var canvas = newCanvas(size * 1.5, size)
    var c = canvas.getContext('2d')
    c.drawImage(ballOf(golfer), 0, size * 0.36, size * 0.6, size * 0.6)
    var face = faceOf(golfer)
    if (face) c.drawImage(face, size * 0.42, 0, size, size)
    return canvas
  }

  function everyone() {
    var row = ctx.el('div', 'golf-row' + (view.golfers.length > 5 ? ' is-many' : ''))
    each(view.golfers, function (golfer) {
      var card = ctx.el('div', 'golf-who')
      card.appendChild(portrait(golfer, 96))
      card.appendChild(ctx.el('div', 'golf-name', nameOf(golfer)))
      card.appendChild(ctx.el('div', 'golf-tag', golfer.name ? 'Computer' : ' '))
      row.appendChild(card)
    })
    return row
  }

  function showReady() {
    if (!openCover('ready', people())) return
    cover.appendChild(ctx.el('div', 'golf-goal', GOAL))
    var picture = newCanvas(860, 300)
    picture.className = 'golf-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Pull your thumb back on the phone, let go, and the ball rolls the other way.')
    cover.appendChild(picture)
    cover.appendChild(everyone())
    playDemo(picture)
  }

  function showWait() {
    if (openCover('wait', '')) cover.appendChild(ctx.el('div', 'golf-goal', 'Waiting for a golfer'))
  }

  // How to play in one moving picture: pull back, let go, in.
  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var slot = view.golfers.length ? view.golfers[0].slot : 0
    var ball = makeBall(slot, 96)
    var began = performance.now()

    function paint(t) {
      var pulled = t < 0.5 ? 0 : t < 1.5 ? (t - 0.5) : t < 2.1 ? 1 : 0
      var rolled = Math.max(0, Math.min(1, (t - 2.1) / 1.1))
      rolled = 1 - (1 - rolled) * (1 - rolled)
      c.clearRect(0, 0, 860, 300)
      c.fillStyle = '#ffffff'
      roundBox(c, 40, 6, 184, 288, 26)
      c.fill()
      c.fillStyle = COLOURS[slot].deep
      roundBox(c, 50, 16, 164, 268, 18)
      c.fill()
      if (pulled > 0) {
        c.strokeStyle = 'rgba(255,255,255,0.6)'
        c.lineWidth = 7
        c.lineCap = 'round'
        line(c, [132, 112, 132, 112 + pulled * 96])
        c.fillStyle = '#ffffff'
        dot(c, 132, 112, 9)
        drawArrow(c, 132, 112, -Math.PI / 2, pulled * 0.5, strengthColour(pulled * 0.9), 0.9)
      }
      if (t > 0.25 && t < 2.5) drawThumb(c, 132, 112 + (t < 2.1 ? pulled : 1) * 96, t < 2.1 ? 1 : 1.12, t < 2.1 ? 1 : 1 - (t - 2.1) / 0.4)
      // The hole beside it, the ball at the bottom.
      c.fillStyle = INK
      roundBox(c, 294, 0, 542, 300, 24)
      c.fill()
      c.fillStyle = '#c98a4b'
      roundBox(c, 298, 4, 534, 292, 21)
      c.fill()
      c.save()
      roundBox(c, 310, 16, 510, 268, 14)
      c.clip()
      for (var x = 310; x < 820; x += 51) {
        c.fillStyle = x % 102 === 4 ? '#93d6a0' : '#a2dfac'
        c.fillRect(x, 0, 51, 300)
      }
      c.fillStyle = '#ffffff'
      dot(c, 565, 66, 26)
      c.fillStyle = INK
      dot(c, 565, 66, 22)
      var y = 236 - rolled * 170
      if (pulled > 0) drawArrow(c, 565, 236, -Math.PI / 2, pulled * 0.8, strengthColour(pulled * 0.9), 1.1)
      var size = rolled === 1 ? Math.max(0, 40 - (t - 3.2) * 260) : 40
      if (size > 0) c.drawImage(ball, 565 - size / 2, y - size / 2, size, size)
      if (rolled === 1 && t < 3.9) burst(c, 565, 66, 1 - (t - 3.2) / 0.7, 9, '#ffd13b')
      c.restore()
    }
    function run(at) {
      paint((at - began) / 1000 % 4.4)
      loop = requestAnimationFrame(run)
    }
    if (still) paint(1.7)
    else run(began)
  }

  function drawThumb(c, x, y, size, alpha) {
    c.save()
    c.globalAlpha = Math.max(0, alpha)
    c.translate(x, y)
    c.rotate(-0.35)
    c.scale(size, size)
    c.fillStyle = INK
    roundBox(c, -21, -26, 42, 116, 21)
    c.fill()
    c.fillStyle = '#f2c58d'
    roundBox(c, -16, -21, 32, 106, 16)
    c.fill()
    c.fillStyle = '#fff6e5'
    roundBox(c, -10, -16, 20, 24, 9)
    c.fill()
    c.restore()
  }

  function burst(c, x, y, strength, spokes, colour) {
    if (strength <= 0) return
    c.globalAlpha = Math.min(1, strength)
    c.strokeStyle = colour
    c.lineWidth = 6
    c.lineCap = 'round'
    var out = (1 - strength) * 30
    c.beginPath() // All in one line: a TV is slow at starting new ones.
    for (var n = 0; n < spokes; n++) {
      var way = n / spokes * TURN
      c.moveTo(x + Math.cos(way) * (20 + out), y + Math.sin(way) * (20 + out))
      c.lineTo(x + Math.cos(way) * (32 + out * 1.3), y + Math.sin(way) * (32 + out * 1.3))
    }
    c.stroke()
    c.globalAlpha = 1
  }

  // The card: everybody's strokes for each hole, and their points.
  function showCount() {
    if (!openCover('count', view.stageNumber + people())) return
    var head = ctx.el('div', 'golf-title')
    head.appendChild(ctx.el('span', '', view.name))
    head.appendChild(ctx.el('span', 'golf-par', view.double ? 'Double points' : 'Par ' + view.par))
    cover.appendChild(head)
    var list = view.golfers.slice()
    // The computers come after everybody: they have no points.
    list.sort(function (a, b) { return (a.name ? 1 : 0) - (b.name ? 1 : 0) || (view.totals[b.id] || 0) - (view.totals[a.id] || 0) })
    var table = ctx.el('div', 'golf-table' + (view.many > 5 ? ' is-long' : '') + (list.length > 5 ? ' is-many' : list.length > 2 ? '' : ' is-few'))
    var top = ctx.el('div', 'golf-line is-head')
    top.appendChild(ctx.el('div', 'golf-whom', 'Hole'))
    for (var n = 0; n < view.many; n++) top.appendChild(ctx.el('div', 'golf-cell', String(n + 1)))
    top.appendChild(ctx.el('div', 'golf-got', ' '))
    top.appendChild(ctx.el('div', 'golf-total', 'Points'))
    table.appendChild(top)
    each(list, function (golfer) {
      var row = ctx.el('div', 'golf-line')
      var who = ctx.el('div', 'golf-whom')
      who.appendChild(portrait(golfer, 64))
      var words = ctx.el('div', 'golf-words')
      words.appendChild(ctx.el('div', 'golf-name', nameOf(golfer)))
      var help = view.help[golfer.id]
      if (golfer.name) words.appendChild(ctx.el('div', 'golf-tag', 'Computer'))
      else if (help) words.appendChild(ctx.el('div', 'golf-tag', 'Next: ' + (help[0] ? 'bigger hole' : '') + (help[0] && help[1] ? ', ' : '') + (help[1] ? help[1] > 1 ? '2 free putts' : 'free putt' : '')))
      who.appendChild(words)
      row.appendChild(who)
      each(view.card[golfer.id], function (strokes, at) {
        var cell = ctx.el('div', 'golf-cell')
        // 0: they didn't get in.
        if (strokes !== null) cell.appendChild(ctx.el('span', 'golf-strokes' + (view.aces[golfer.id] && view.aces[golfer.id].indexOf(at) !== -1 ? ' is-ace' : strokes === 0 ? ' is-out' : ''), strokes === 0 ? '–' : String(strokes)))
        row.appendChild(cell)
      })
      var got = view.last.points[golfer.id]
      row.appendChild(ctx.el('div', 'golf-got', got ? '+' + got : ' '))
      row.appendChild(ctx.el('div', 'golf-total', golfer.name ? ' ' : String(view.totals[golfer.id] || 0)))
      table.appendChild(row)
    })
    cover.appendChild(table)
    var foot = view.nextDouble ? 'Last hole: double points!' : view.versus ? tally() : ' '
    cover.appendChild(ctx.el('div', 'golf-foot', foot))
    if (coverKey !== null && cover.className.indexOf('is-same') === -1) ctx.sound('win')
  }

  // The holes each side has won.
  function tally() {
    var me = view.golfers.filter(function (golfer) { return !golfer.name })[0]
    return (me && nameOf(me) || 'You') + ' ' + view.versus[0] + ' \u00b7 Computer ' + view.versus[1]
  }

  // The putt of the game, once more.
  function showBest() {
    var best = view.best
    var who = { id: best.by, slot: best.slot, name: best.name }
    var key = 'best' + view.stageNumber
    if (coverKey === key) return
    closeCover()
    coverKey = key
    showGround(best.hole)
    var points = best.path
    var began = performance.now()
    var ended = 0
    function run(at) {
      var name = nameOf(who)
      var step = still ? 1e6 : (at - began - 900) / 1000 * STEPS
      var place = Math.max(0, Math.min(points.length / 2 - 1, step / 2))
      var n = Math.floor(place)
      var part = place - n
      var x = points[n * 2]
      var y = points[n * 2 + 1]
      if (n * 2 + 3 < points.length && Math.hypot(points[n * 2 + 2] - x, points[n * 2 + 3] - y) < 60) {
        x += (points[n * 2 + 2] - x) * part
        y += (points[n * 2 + 3] - y) * part
      }
      g.drawImage(ground.canvas, 0, 0)
      g.setLineDash([3, 13])
      g.lineCap = 'round'
      g.lineWidth = 6
      g.strokeStyle = '#ffffff'
      g.beginPath()
      g.moveTo(points[0], points[1])
      for (var i = 1; i <= n; i++) {
        if (Math.hypot(points[i * 2] - points[i * 2 - 2], points[i * 2 + 1] - points[i * 2 - 1]) < 60) g.lineTo(points[i * 2], points[i * 2 + 1])
        else g.moveTo(points[i * 2], points[i * 2 + 1])
      }
      g.stroke()
      g.setLineDash([])
      drawMovers(best.hole, best.start + Math.max(0, step))
      var done = n >= points.length / 2 - 1
      if (!done) drawBall(who, x / 18, x, y, 0)
      drawFlag(best.hole, at, false)
      if (done && !ended) {
        ended = at
        ctx.sound('gold')
      }
      if (done && !still) burst(g, best.hole.cup[0], best.hole.cup[1], 1 - (at - ended) / 900, 11, '#ffd13b')
      g.fillStyle = '#0b2a3d'
      g.fillRect(0, CARDS, 960, 540 - CARDS)
      var face = faceOf(who)
      if (face) g.drawImage(face, 40, CARDS + 8, 72, 72)
      g.textAlign = 'left'
      g.textBaseline = 'middle'
      g.fillStyle = '#ffd13b'
      g.font = '900 34' + FONT
      g.fillText('Putt of the game', 132, CARDS + 28)
      g.fillStyle = '#ffffff'
      g.font = '800 26' + FONT
      g.fillText((name ? name + ', hole ' : 'Hole ') + best.number + (best.ace ? ': in one!' : ''), 132, CARDS + 62, 780)
      loop = still && ready(face) ? null : requestAnimationFrame(run)
    }
    run(began)
  }

  // --- The live round ---

  // Also in the middle of a round. All the rest is in every frame, and a new round has cleared the old one.
  function scene(all) {
    hole = all.hole
    showGround(hole)
  }

  var SOUNDS = ['pop', 'tick', 'bump', 'splash', 'tick', 'good', 'gold', 'dash', 'dash', 'dash', 'bump', 'pop']

  // Events are EVENTS in rules.mjs: putt, bump, kick, splash, lip, in, ace, tunnel, out, jump, land, cheer.
  function frame(numbers) {
    var now = performance.now()
    var events = numbers[2]
    for (var i = 0; i < events.length; i += 3) {
      var kind = events[i]
      var who = events[i + 1]
      if (kind !== 1 || (events[i + 2] > 3 && now - bounced > 120)) ctx.sound(SOUNDS[kind])
      if (kind === 1) bounced = now
      if (kind === 0) putted[who] = (putted[who] || 0) + 1
      if (kind === 5 || kind === 6) holed[who] = { at: now, from: places[who] || hole.cup }
      if (kind === 6) {
        aces = { who: who, at: now }
        shout('Hole in one!', 'is-ace', nameOf(view.golfers[who]))
      }
      if ((kind >= 2 && kind <= 6) || kind === 11) effects.push({ kind: kind, who: who, x: numbers[1][who * FIELDS] / 2, y: numbers[1][who * FIELDS + 1] / 2, at: now })
    }
    while (effects.length > 8) effects.shift()
  }

  function tellTime(next) {
    var before = clock
    clock = next
    if (before && before[1] === next[1] && before[2] === next[2]) return
    if (next[1] === 0 && !before) shout(view.name, 'is-hole', view.double ? 'Double points!' : 'Par ' + view.par)
    else if (next[1] === 1 && (!before || before[1] === 0)) {
      if (before) ctx.sound('go')
      shout('')
    } else if (next[1] === 2 && before && before[1] === 1 && next[2] === 0) {
      shout('Time!', 'is-hole')
      ctx.sound('oops')
    } else if (next[1] === 1 && next[2] <= 5) ctx.sound('tick')
  }

  function shout(text, kind, more) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'golf-shout ' + kind)
    shoutEl.appendChild(ctx.el('div', 'golf-big', text))
    if (more) shoutEl.appendChild(ctx.el('div', 'golf-small', more))
    stage.appendChild(shoutEl)
  }

  function draw(from, to, mix) {
    var now = performance.now()
    var a = from[1]
    var b = to[1]
    var i
    tellTime(from[0])
    drawCards(b)
    g.drawImage(ground.canvas, 0, 0)
    drawRings(b)
    drawMovers(hole, from[0][0] + (to[0][0] - from[0][0]) * mix)
    placePins(b)
    var near = false
    var order = []
    for (i = 0; i < view.golfers.length; i++) {
      var at = i * FIELDS
      var x = b[at] / 2
      var y = b[at + 1] / 2
      var ox = a[at] / 2
      var oy = a[at + 1] / 2
      if (Math.abs(ox - x) + Math.abs(oy - y) < 70) { // Farther is out of a tunnel or back from the water.
        x = ox + (x - ox) * mix
        y = oy + (y - oy) * mix
      }
      if (places[i]) spins[i] = (spins[i] || 0) + (x - places[i][0]) * 0.05
      places[i] = [x, y]
      var state = b[at + 2]
      if (state === ROLLING || state === STILL || state >= AIR) {
        order.push(i)
        if (Math.abs(x - hole.cup[0] - 10) < 44 && y > hole.cup[1] - 74 && y < hole.cup[1] + 8) near = true
      }
    }
    for (i = 0; i < order.length; i++) if (b[order[i] * FIELDS + 4] >= 0) aimOf(order[i], a, b, mix)
    each(order, function (who) { drawBall(view.golfers[who], spins[who], places[who][0], places[who][1], flying(who, a, b, mix)) })
    drawPins(now)
    drawFlag(hole, now, near)
    drawHoled(now)
    drawEffects(now)
    drawClock()
    g.drawImage(cards.canvas, 0, CARDS)
    if (!aces) return
    if (!still) drawConfetti(now)
    if (now - aces.at > 2600) {
      aces = null
      if (clock[1] === 1) shout('')
    }
  }

  // How high a ball is, 0 to 1: up and down again in an arc.
  function flying(i, a, b, mix) {
    var before = a[i * FIELDS + 2] >= AIR ? a[i * FIELDS + 5] : 0
    var after = b[i * FIELDS + 2] >= AIR ? b[i * FIELDS + 5] : 0
    return (before + (after - before) * mix) / 100
  }

  function aimOf(i, a, b, mix) {
    var at = i * FIELDS
    var turn = b[at + 4]
    var strong = b[at + 5]
    if (a[at + 4] >= 0) {
      var off = ((turn - a[at + 4]) % 360 + 540) % 360 - 180
      turn = a[at + 4] + off * mix
      strong = a[at + 5] + (strong - a[at + 5]) * mix
    }
    var x = places[i][0]
    var y = places[i][1]
    drawArrow(g, x, y, turn * Math.PI / 180, strong / 100, strengthColour(strong / 100), 1)
  }

  // It gets smaller and is gone.
  function drawHoled(now) {
    for (var i = 0; i < holed.length; i++) {
      var part = holed[i] ? (now - holed[i].at) / 260 : 1
      if (part >= 1) continue
      // From the edge of its hole to the middle first: some holes are big.
      var go = Math.min(1, part * 2)
      var size = BALL * Math.min(1, 2 - part * 2)
      var x = holed[i].from[0] + (hole.cup[0] - holed[i].from[0]) * go
      var y = holed[i].from[1] + (hole.cup[1] - holed[i].from[1]) * go
      g.drawImage(ballOf(view.golfers[i]), x - size / 2, y - size / 2, size, size)
    }
  }

  function drawEffects(now) {
    var kept = []
    each(effects, function (effect) {
      var part = (now - effect.at) / (effect.kind >= 5 ? EFFECT_MS * 2 : EFFECT_MS)
      if (part >= 1) return
      kept.push(effect)
      if (effect.kind === 11) { // Somebody who's in cheers for the others.
        var face = faceOf(view.golfers[effect.who])
        if (face) g.drawImage(face, hole.cup[0] - 90 + effect.who * 23, hole.cup[1] - 86 - (still ? 0 : Math.sin(part * Math.PI) * 26), 34, 34)
        return
      }
      burst(g, effect.x, effect.y, 1 - part, effect.kind >= 5 ? 11 : 7, effect.kind === 3 ? '#ffffff' : effect.kind >= 5 ? '#ffd13b' : INK)
    })
    effects = kept
  }

  function drawConfetti(now) {
    var t = (now - aces.at) / 1000
    if (t > 2.6) return
    for (var i = 0; i < CONFETTI; i++) {
      var way = i * 2.4
      var x = hole.cup[0] + Math.cos(way) * (60 + (i * 37) % 170) * Math.min(1, t * 1.4)
      var y = hole.cup[1] - 30 + Math.sin(way) * 50 * Math.min(1, t * 1.4) - 190 * t + 150 * t * t
      g.fillStyle = CONFETTI_COLOURS[i % CONFETTI_COLOURS.length]
      g.save()
      g.translate(x, y)
      g.rotate(t * 5 + i)
      g.fillRect(-7, -4, 14, 8)
      g.restore()
    }
  }

  root.HafaGames.add('golf', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
