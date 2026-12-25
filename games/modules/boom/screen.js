/* The TV's part of Coconut Boom, written in ES5 for older TV browsers.
 * phone.js also loads this file for HafaBoomArt (COLOURS and makeCrab).
 *
 * Static beach, grid, rocks, sandcastles, tide and player cards live on an offscreen canvas
 * redrawn only when the board, clock or scores change.
 */
(function (root) {
  'use strict'

  // --- Shared Art: eight accessible crab colours + patterns + coconut helmet ---

  var INK = '#1a2332'
  var COLOURS = [
    { name: 'coral with dots', colour: '#c72646', mark: 'rgba(255,255,255,0.4)', deep: '#5c0f1d', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294f0', mark: 'rgba(255,255,255,0.5)', deep: '#06385a', shape: 'waves' },
    { name: 'gold with stripes', colour: '#b58e00', mark: 'rgba(255,255,255,0.45)', deep: '#4a3a00', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#7149f5', mark: 'rgba(255,255,255,0.4)', deep: '#2a1a66', shape: 'diamonds' },
    { name: 'teal with zigzags', colour: '#007c70', mark: 'rgba(255,255,255,0.4)', deep: '#003a36', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#f0489a', mark: 'rgba(110,10,70,0.42)', deep: '#5e1440', shape: 'rings' },
    { name: 'green with checks', colour: '#1fa65e', mark: 'rgba(26,35,50,0.26)', deep: '#0c4527', shape: 'checks' },
    { name: 'brown with bars', colour: '#ad6306', mark: 'rgba(255,255,255,0.4)', deep: '#4a2a02', shape: 'bars' }
  ]
  var ART = 256
  var TILE = 40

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

  var SHAPES = {
    dots: function (c) { dot(c, 10, 10, 6); dot(c, 30, 30, 6) },
    waves: function (c) {
      for (var y = 10; y < 40; y += 20) {
        c.beginPath()
        c.moveTo(-10, y)
        for (var x = -10; x < 50; x += 20) c.bezierCurveTo(x + 6, y - 11, x + 14, y + 11, x + 20, y)
        c.stroke()
      }
    },
    stripes: function (c) { line(c, [-10, 50, 50, -10]); line(c, [-10, 10, 10, -10]); line(c, [30, 50, 50, 30]) },
    diamonds: function (c) {
      c.beginPath()
      c.moveTo(20, 5)
      c.lineTo(32, 20)
      c.lineTo(20, 35)
      c.lineTo(8, 20)
      c.fill()
    },
    zigzags: function (c) { line(c, [-10, 0, 10, 20, 30, 0, 50, 20]); line(c, [-10, 20, 10, 40, 30, 20, 50, 40]) },
    rings: function (c) {
      c.beginPath()
      c.arc(20, 20, 11, 0, Math.PI * 2)
      c.stroke()
    },
    checks: function (c) { c.fillRect(0, 0, 20, 20); c.fillRect(20, 20, 20, 20) },
    bars: function (c) { c.fillRect(0, 6, 40, 8); c.fillRect(0, 26, 40, 8) }
  }

  function paintOf(c, slot) {
    var look = COLOURS[slot % COLOURS.length]
    var tile = newCanvas(TILE, TILE)
    var t = tile.getContext('2d')
    t.fillStyle = look.colour
    t.fillRect(0, 0, TILE, TILE)
    t.fillStyle = t.strokeStyle = look.mark
    t.lineWidth = 6
    SHAPES[look.shape](t)
    return c.createPattern(tile, 'repeat')
  }

  function tinted(shape, size, style) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.scale(size / ART, size / ART)
    c.drawImage(shape, 0, 0, ART, ART)
    c.globalCompositeOperation = 'source-in'
    c.fillStyle = typeof style === 'number' ? paintOf(c, style) : style
    c.fillRect(0, 0, ART, ART)
    return canvas
  }

  function drawHelmet(c, hasFace) {
    c.save()
    var cy = hasFace ? 46 : 126
    var r = hasFace ? 50 : 60
    c.fillStyle = '#8f4e24'
    c.strokeStyle = INK
    c.lineWidth = 9
    c.lineJoin = 'round'
    c.beginPath()
    c.arc(128, cy, r, Math.PI, 0, false)
    c.quadraticCurveTo(128, cy + 12, 128 - r, cy)
    c.closePath()
    c.fill()
    c.stroke()
    c.fillStyle = '#c87d44'
    c.beginPath()
    c.arc(110, cy - r * 0.42, r * 0.24, 0, Math.PI * 2)
    c.fill()
    // Little green sprout on top so the helmet reads from across the room without hiding the animal's face.
    c.fillStyle = '#43c667'
    c.beginPath()
    c.ellipse(142, cy - r - 2, 16, 8, -0.45, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    c.restore()
  }

  function makeCrab(parts, slot, face, size, helmet) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var inside = Math.round(size * 0.9)
    c.translate((size - inside) / 2, (size - inside) / 2)
    var edges = [['#ffffff', 12], [INK, 6]]
    for (var n = 0; n < edges.length; n++) {
      var flat = tinted(parts.shape, inside, edges[n][0])
      var far = edges[n][1] * inside / ART
      for (var i = 0; i < 12; i++) c.drawImage(flat, Math.cos(i / 6 * Math.PI) * far, Math.sin(i / 6 * Math.PI) * far)
    }
    c.drawImage(tinted(parts.shape, inside, slot), 0, 0)
    c.scale(inside / ART, inside / ART)
    c.drawImage(parts.lines, 0, 0, ART, ART)
    if (face) c.drawImage(face, 66, 6, 124, 124)
    if (helmet) drawHelmet(c, Boolean(face))
    return canvas
  }

  function makeGhostCrab(parts, slot, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var look = COLOURS[slot % COLOURS.length]
    // High-contrast floating bubble badge in the crab's own colour so ghosts pop clearly on the lagoon rim.
    c.fillStyle = 'rgba(255,255,255,0.92)'
    c.strokeStyle = INK
    c.lineWidth = Math.max(3, Math.round(size * 0.06))
    c.beginPath()
    c.arc(size / 2, size * 0.56, size * 0.4, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    c.strokeStyle = look.colour
    c.lineWidth = Math.max(3, Math.round(size * 0.065))
    c.beginPath()
    c.arc(size / 2, size * 0.56, size * 0.34, 0, Math.PI * 2)
    c.stroke()
    // Cute crab inside the ghost bubble, slightly misty.
    var base = makeCrab(parts, slot, null, Math.round(size * 0.76), false)
    c.save()
    c.globalAlpha = 0.85
    c.drawImage(base, Math.round(size * 0.12), Math.round(size * 0.14))
    c.restore()
    return canvas
  }

  root.HafaBoomArt = { COLOURS: COLOURS, makeCrab: makeCrab }
  if (!root.HafaGames) return // Phone only needs HafaBoomArt.

  // --- The TV ---

  var COLS = 15
  var ROWS = 9
  var CELLS = COLS * ROWS
  var CELL_PX = 42
  var BOARD_X = 165
  var BOARD_Y = 81
  var TILE_OPEN = 0
  var TILE_ROCK = 1
  var TILE_CASTLE = 2
  var TILE_TIDE = 3

  var FLAG_GHOST = 1
  var FLAG_HELMET = 2
  var FLAG_INVULN = 4
  var FLAG_SMALL = 8
  var FLAG_GONE = 16
  var FLAG_READY_THROW = 32
  var FLAG_MOVING = 64

  var FIELDS = 4
  var SPRITE = 58
  var GOAL = 'Drop a coconut, then run!'
  var NAMES_MS = 1600
  var HINT_MS = 3200
  var SPLASH_MS = 420
  var EFFECT_MS = 460
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
  var DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]

  var ctx, still, view, g, ground, clockCanvas, clockKey, art, props, faces, avatars, sprites, made, late, names
  var stage, cover, coverKey, shoutEl, shoutTimer, shoutUntil, demo, standing
  var tiles, tideRing, tideWarnRing, clock, playedAt, activeSplashes, effects, hops, ghostedAt, threwHint, winners, ghostNow, groundKey
  var throwHintCanvas, botTagCanvas

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    stage = ctx.el('div', 'boom-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'boom-cover')
    cover.hidden = true
    stage.appendChild(cover)
    ground = newCanvas(960, 540).getContext('2d')
    clockCanvas = newCanvas(108, 62)
    clockKey = null
    props = {}
    avatars = {}
    faces = {}
    sprites = []
    names = []
    made = 0
    late = false
    coverKey = null
    shoutEl = null
    shoutTimer = null
    shoutUntil = 0
    demo = null
    standing = null
    view = null
    threwHint = {}
    throwHintCanvas = wordsOf('Tap Throw!', 20, 180, 34, '#ffffff')
    botTagCanvas = wordsOf('Computer', 16, 120, 26, '#9ff3dc')
    art = {}
    var files = ['idle', 'idle-lines', 'dizzy', 'dizzy-lines', 'castle', 'rock', 'coconut', 'splash']
    for (var i = 0; i < files.length; i++) art[files[i]] = load('art/' + files[i] + '.svg')
    clearRound()
  }

  function unmount() {
    if (shoutTimer && typeof clearTimeout === 'function') clearTimeout(shoutTimer)
    shoutTimer = null
    shoutUntil = 0
    closeCover()
  }

  function load(path) {
    var img = ctx.art(path)
    img.onload = img.onerror = arrived
    return img
  }

  function arrived() {
    if (!view) return
    groundKey = null
    makeSprites()
  }

  function ready(img) {
    return img && img.complete && img.naturalWidth ? img : null
  }

  function clearRound() {
    tiles = []
    for (var i = 0; i < CELLS; i++) tiles.push(0)
    tideRing = -1
    tideWarnRing = -1
    clock = null
    playedAt = 0
    activeSplashes = []
    effects = []
    hops = []
    ghostedAt = []
    winners = []
    ghostNow = []
    groundKey = null
    clockKey = null
  }

  function playerOf(i) {
    var crab = view.crabs[i]
    if (!crab || crab.id === null) return null
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === crab.id) return view.players[n]
    return null
  }

  // The name beside the rounds won, or nothing: whoever played alone against the computer can have left since.
  function soloName() {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.solo) return ctx.name(view.players[n])
    return ''
  }

  function nameOf(i) {
    var crab = view.crabs[i]
    if (!crab) return ''
    if (crab.id === null) return crab.name || 'Computer'
    var player = playerOf(i)
    return player ? ctx.name(player) : ''
  }

  function isBot(i) {
    return view.crabs[i] && view.crabs[i].id === null
  }

  function stampCanvas(img, size) {
    var canvas = newCanvas(size, size)
    canvas.getContext('2d').drawImage(img, 0, 0, size, size)
    return canvas
  }

  function makeCoconutCanvas(slot, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var look = COLOURS[slot % COLOURS.length]
    var cx = size / 2
    var cy = size * 0.56
    var r = size * 0.39
    // Whole coconut filled with the crab's colour AND bold geometric pattern (readable from across the room at 720p).
    c.save()
    c.beginPath()
    c.arc(cx, cy, r, 0, Math.PI * 2)
    c.clip()
    c.fillStyle = look.colour
    c.fillRect(0, 0, size, size)
    c.save()
    c.scale(size / 54, size / 54)
    c.fillStyle = c.strokeStyle = look.mark
    c.lineWidth = 7
    for (var py = 0; py < 2; py++) {
      for (var px = 0; px < 2; px++) {
        c.save()
        c.translate(px * 40, py * 40)
        SHAPES[look.shape](c)
        c.restore()
      }
    }
    c.restore()
    // Subtle shading so it still reads unmistakably as a round coconut.
    c.fillStyle = 'rgba(26,35,50,0.18)'
    c.beginPath()
    c.arc(cx + r * 0.35, cy + r * 0.35, r * 0.95, 0, Math.PI * 2)
    c.fill()
    c.restore()
    // Crisp dark outline.
    c.strokeStyle = INK
    c.lineWidth = Math.max(2, size * 0.07)
    c.beginPath()
    c.arc(cx, cy, r, 0, Math.PI * 2)
    c.stroke()
    // Three coconut dimples + glowing fuse spark on top.
    c.fillStyle = INK
    var dr = Math.max(1.4, size * 0.055)
    dot(c, cx - r * 0.28, cy - r * 0.24, dr)
    dot(c, cx + r * 0.22, cy - r * 0.24, dr)
    dot(c, cx - r * 0.03, cy + r * 0.06, dr)
    c.strokeStyle = INK
    c.lineWidth = Math.max(2, size * 0.065)
    c.beginPath()
    c.moveTo(cx, cy - r)
    c.quadraticCurveTo(cx + r * 0.25, cy - r * 1.32, cx + r * 0.45, cy - r * 1.15)
    c.stroke()
    c.fillStyle = '#ffd13b'
    dot(c, cx + r * 0.45, cy - r * 1.15, Math.max(2.5, size * 0.095))
    return canvas
  }

  function makePropCanvases() {
    if (!props.coconuts) {
      props.coconuts = []
      props.miniCoconuts = []
      for (var s = 0; s < COLOURS.length; s++) {
        props.coconuts.push(makeCoconutCanvas(s, 40))
        props.miniCoconuts.push(makeCoconutCanvas(s, 22))
      }
    }
    if (ready(art.rock) && !props.rock) props.rock = stampCanvas(art.rock, CELL_PX - 2)
    if (ready(art.castle) && !props.castle) props.castle = stampCanvas(art.castle, CELL_PX - 2)
    if (ready(art.coconut) && !props.coconut) {
      props.coconut = stampCanvas(art.coconut, 38)
    }
  }

  function makeSprites() {
    makePropCanvases()
    var before = made
    var here = 0
    var settled = true
    for (var name in art) {
      if (ready(art[name])) here += 1
      if (!art[name].complete) settled = false
    }
    for (var i = 0; i < view.crabs.length; i++) {
      var player = playerOf(i)
      if (player) avatars[player.id] = player.avatar
      var avatar = view.crabs[i].id ? avatars[view.crabs[i].id] : null
      if (avatar && !faces[avatar]) faces[avatar] = load(avatar)
      var whole = late || (settled && (!avatar || faces[avatar].complete))
      var key = [view.crabs[i].slot, avatar || 'bot', nameOf(i), whole ? here : 'dot', whole && avatar && ready(faces[avatar]) ? 1 : 0].join()
      if (sprites[i] && sprites[i].key === key) continue
      made += 1
      sprites[i] = {
        key: key,
        big: crabPicture(i, 'idle', 220, whole, false),
        idle: crabPicture(i, 'idle', SPRITE, whole, false),
        helmet: crabPicture(i, 'idle', SPRITE, whole, true),
        dizzy: crabPicture(i, 'dizzy', SPRITE, whole, false),
        ghost: ghostPicture(i, SPRITE, whole)
      }
      names[i] = wordsOf(nameOf(i), 18, 170, 28, '#ffffff', 150)
    }
    if (made === before) return
    var places = cover.querySelectorAll('.boom-crab')
    for (i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-crab')))
    if (standing) standing()
  }

  function crabPicture(i, pose, size, whole, helmet) {
    var parts = { shape: ready(art[pose]), lines: ready(art[pose + '-lines']) }
    var avatar = view.crabs[i].id ? avatars[view.crabs[i].id] : null
    if (whole && parts.shape && parts.lines) {
      return makeCrab(parts, view.crabs[i].slot, avatar ? ready(faces[avatar]) : null, size, helmet)
    }
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.fillStyle = COLOURS[view.crabs[i].slot % COLOURS.length].colour
    dot(c, size / 2, size * 0.62, size * 0.28)
    return canvas
  }

  function ghostPicture(i, size, whole) {
    var parts = { shape: ready(art.idle), lines: ready(art['idle-lines']) }
    if (whole && parts.shape && parts.lines) return makeGhostCrab(parts, view.crabs[i].slot, size)
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.globalAlpha = 0.65
    c.fillStyle = '#c2e8ff'
    dot(c, size / 2, size * 0.62, size * 0.28)
    return canvas
  }

  function wordsOf(text, high, width, height, colour, most) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 6
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2, most || width)
    c.fillStyle = colour
    c.fillText(text, width / 2, height / 2, most || width)
    return canvas
  }

  function round(c, x, y, width, height, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arcTo(x + width, y, x + width, y + height, r)
    c.arcTo(x + width, y + height, x, y + height, r)
    c.arcTo(x, y + height, x, y, r)
    c.arcTo(x, y, x + width, y, r)
    c.closePath()
    c.fill()
  }

  function ringOf(col, row) {
    return Math.min(col, COLS - 1 - col, row, ROWS - 1 - row)
  }

  function applyTideToTiles(ring) {
    if (ring < 0) return
    for (var r = 0; r < ROWS; r++) {
      for (var col = 0; col < COLS; col++) {
        if (ringOf(col, r) <= ring) tiles[r * COLS + col] = TILE_TIDE
      }
    }
  }

  // --- Static Ground Canvas ---

  function drawGround() {
    var key = [tiles.join(''), tideRing, ghostNow.join(), made, props.rock ? 1 : 0, props.castle ? 1 : 0]
    for (var i = 0; i < view.players.length; i++) key.push(view.players[i].score)
    key = key.join('|')
    if (key === groundKey) return
    groundKey = key

    var c = ground
    // Lagoon water backdrop.
    c.fillStyle = '#1875a8'
    c.fillRect(0, 0, 960, 540)
    c.fillStyle = '#2594c2'
    round(c, 120, 32, 720, 476, 36)

    // Ghost rim track just outside the board.
    c.strokeStyle = 'rgba(255,255,255,0.28)'
    c.lineWidth = 3
    c.setLineDash([8, 8])
    c.strokeRect(BOARD_X - 27, BOARD_Y - 27, COLS * CELL_PX + 54, ROWS * CELL_PX + 54)
    c.setLineDash([])

    // Raised beach frame around the 15x9 maze.
    c.fillStyle = '#c88d52'
    round(c, BOARD_X - 8, BOARD_Y - 8, COLS * CELL_PX + 16, ROWS * CELL_PX + 16, 14)

    var rockImg = props.rock
    var castleImg = props.castle
    for (var r = 0; r < ROWS; r++) {
      for (var col = 0; col < COLS; col++) {
        var tx = BOARD_X + col * CELL_PX
        var ty = BOARD_Y + r * CELL_PX
        var tile = tiles[r * COLS + col]
        if (tile === TILE_TIDE) {
          c.fillStyle = (col + r) % 2 === 0 ? '#2797c4' : '#2ea3cf'
          c.fillRect(tx, ty, CELL_PX, CELL_PX)
          c.strokeStyle = 'rgba(255,255,255,0.35)'
          c.lineWidth = 2
          c.beginPath()
          c.moveTo(tx + 8, ty + 22)
          c.quadraticCurveTo(tx + 21, ty + 16, tx + 34, ty + 22)
          c.stroke()
        } else {
          c.fillStyle = (col + r) % 2 === 0 ? '#f8dfb4' : '#f1cf98'
          c.fillRect(tx, ty, CELL_PX, CELL_PX)
          if (tile === TILE_ROCK) {
            if (rockImg) c.drawImage(rockImg, tx + 1, ty + 1)
            else {
              c.fillStyle = '#6c7d8e'
              round(c, tx + 4, ty + 4, CELL_PX - 8, CELL_PX - 8, 8)
            }
          } else if (tile === TILE_CASTLE) {
            if (castleImg) c.drawImage(castleImg, tx + 1, ty + 1)
            else {
              c.fillStyle = '#e5a965'
              round(c, tx + 5, ty + 5, CELL_PX - 10, CELL_PX - 10, 6)
            }
          }
        }
      }
    }

    drawCards(c)
  }

  function drawClock() {
    if (!clock || clock[0] !== 1) return
    var key = String(clock[1])
    if (key !== clockKey) {
      clockKey = key
      var c = clockCanvas.getContext('2d')
      c.clearRect(0, 0, 108, 62)
      c.fillStyle = 'rgba(8,19,28,0.78)'
      round(c, 0, 0, 108, 62, 16)
      c.font = '900 40' + FONT
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = clock[1] <= 25 ? '#ffd13b' : '#ffffff'
      c.fillText(key, 54, 32)
    }
    g.drawImage(clockCanvas, 846, 466)
  }

  function drawCards(c) {
    var active = []
    var i
    for (i = 0; i < view.crabs.length; i++) {
      if (isBot(i) || playerOf(i)) active.push(i)
    }
    var left = Math.ceil(active.length / 2)
    for (var n = 0; n < active.length; n++) {
      i = active[n]
      var x = n < left ? 6 : 846
      var y = 12 + (n < left ? n : n - left) * 112
      var player = playerOf(i)
      var ghost = Boolean(ghostNow[i])
      c.globalAlpha = ghost ? 0.55 : 1
      c.fillStyle = 'rgba(8,19,28,0.8)'
      round(c, x, y, 108, 104, 14)
      c.fillStyle = COLOURS[view.crabs[i].slot % COLOURS.length].colour
      round(c, x, y + 12, 6, 80, 3)
      if (player) {
        c.drawImage(ghost ? sprites[i].ghost : sprites[i].idle, x + 8, y + 6, 54, 54)
        c.fillStyle = '#ffd13b'
        c.font = '900 28' + FONT
        c.fillText(String(player.score), x + 84, y + 34)
      } else {
        c.drawImage(ghost ? sprites[i].ghost : sprites[i].idle, x + 27, y + 5, 54, 54)
      }
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = '#ffffff'
      c.font = '800 16' + FONT
      c.fillText(nameOf(i), x + 54, y + 71, 94)
      if (ghost) {
        c.fillStyle = '#c2e8ff'
        c.font = '800 16' + FONT
        c.fillText('Ghost', x + 54, y + 91, 94)
      } else if (isBot(i)) {
        c.fillStyle = '#9ff3dc'
        c.font = '800 16' + FONT
        c.fillText('Computer', x + 54, y + 91, 94)
      }
      c.globalAlpha = 1
    }
  }

  // --- Between Rounds ---

  function update(next) {
    var before = view
    view = next
    late = view.step !== 'ready' && before !== null
    makeSprites()
    if (!before || before.stageNumber !== view.stageNumber) {
      shout('')
      if (view.step === 'play') {
        clearRound()
        closeCover()
      }
    }
    if (view.step === 'ready') showReady()
    if (view.step === 'wait') showWait()
    if (view.step === 'count') showCount()
  }

  function people() {
    var key = ''
    for (var i = 0; i < view.crabs.length; i++) {
      key += view.crabs[i].slot + nameOf(i) + (view.crabs[i].off ? '-' : '+') + (isBot(i) ? 'b' : 'h') + ';'
    }
    return key
  }

  function closeCover() {
    if (demo) cancelAnimationFrame(demo)
    demo = null
    standing = null
    cover.hidden = true
    cover.textContent = ''
    coverKey = null
  }

  function openCover(kind, key) {
    if (coverKey === kind + key) return false
    closeCover()
    coverKey = kind + key
    cover.className = 'boom-cover is-' + kind
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(220, 220)
    canvas.className = 'boom-crab'
    canvas.setAttribute('data-crab', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!view.crabs[i] || !sprites[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 220, 220)
    c.drawImage(sprites[i].big, 0, 0)
  }

  function who(i) {
    var card = ctx.el('div', 'boom-who')
    card.appendChild(portrait(i))
    card.appendChild(ctx.el('div', 'boom-name', nameOf(i)))
    if (isBot(i)) card.appendChild(ctx.el('div', 'boom-tag', 'Computer'))
    return card
  }

  function newRow() {
    return ctx.el('div', 'boom-row' + (view.crabs.length > 6 ? ' is-many' : view.crabs.length < 5 ? ' is-few' : ''))
  }

  function everyone(includes) {
    var row = newRow()
    for (var i = 0; i < view.crabs.length; i++) if ((isBot(i) || playerOf(i)) && includes(i)) row.appendChild(who(i))
    return row
  }

  function showReady() {
    if (!openCover('ready', people())) return
    cover.appendChild(ctx.el('div', 'boom-goal', GOAL))
    var picture = newCanvas(860, 290)
    picture.className = 'boom-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Slide your thumb to glide through the maze. Press Drop to place a coconut, then run around a rock before the milk splashes.')
    cover.appendChild(picture)
    cover.appendChild(everyone(function () { return true }))
    playDemo(picture)
  }

  function showWait() {
    if (!openCover('wait', people())) return
    cover.appendChild(ctx.el('div', 'boom-goal', 'Waiting for'))
    cover.appendChild(everyone(function (i) { return view.crabs[i].off }))
  }

  function showCount() {
    if (!openCover('count', view.stageNumber + people())) return
    var winList = view.winners || []
    var top = ctx.el('div', 'boom-top')
    var i
    for (i = 0; i < winList.length && i < 4; i++) top.appendChild(portrait(winList[i]))
    cover.appendChild(top)
    var headline = winList.length === 0 ? 'Everyone got splashed!'
      : winList.length > 1 ? 'They share the beach!'
        : nameOf(winList[0]) + ' is last crab standing!'
    cover.appendChild(ctx.el('div', 'boom-goal', headline))
    if (view.against && soloName()) {
      cover.appendChild(ctx.el('div', 'boom-against', soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1]))
    }

    var here = []
    for (i = 0; i < view.crabs.length; i++) if (isBot(i) || playerOf(i)) here.push(i)
    here.sort(function (a, b) {
      var sa = playerOf(a) ? playerOf(a).score : -1
      var sb = playerOf(b) ? playerOf(b).score : -1
      return sb - sa || a - b
    })
    var row = newRow()
    for (i = 0; i < here.length; i++) {
      var idx = here[i]
      var card = who(idx)
      var player = playerOf(idx)
      if (player) {
        var pts = view.points[view.crabs[idx].id]
        card.appendChild(ctx.el('div', 'boom-points', pts ? '+' + pts : ' '))
        card.appendChild(ctx.el('div', 'boom-total', String(player.score)))
      } else {
        var botWon = winList.indexOf(idx) !== -1
        card.appendChild(ctx.el('div', 'boom-points', botWon ? 'Won!' : ' '))
        card.appendChild(ctx.el('div', 'boom-total', ' '))
      }
      row.appendChild(card)
    }
    cover.appendChild(row)
    ctx.sound('win')
  }

  // Animated how-to demo on the Ready screen: press Drop, crab runs around rock, milk pops sandcastle!
  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var began = performance.now()
    var firstSlot = view.crabs[0] ? view.crabs[0].slot : 0

    function paint(t) {
      var press = t > 0.35 && t < 0.7
      var dropped = t > 0.5 && t < 2.2
      var run = Math.max(0, Math.min(1, (t - 0.65) / 0.85))
      var pop = t >= 2.2 && t < 2.9
      c.clearRect(0, 0, 860, 290)
      // Phone on left.
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = '#ffffff'
      round(c, 36, 8, 178, 274, 24)
      c.fillStyle = COLOURS[firstSlot % COLOURS.length].deep
      round(c, 46, 18, 158, 254, 16)
      c.fillStyle = press ? '#ffffff' : '#ffd13b'
      round(c, 58, press ? 214 : 208, 134, 52, 16)
      c.fillStyle = INK
      c.font = '900 26' + FONT
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('Drop!', 125, press ? 240 : 234)
      c.strokeStyle = 'rgba(255,255,255,0.5)'
      c.lineWidth = 4
      c.beginPath()
      c.arc(125, 114, 48, 0, Math.PI * 2)
      c.stroke()
      drawThumb(c, 125 - (run > 0 && run < 0.5 ? 28 : 0), 114 + (run >= 0.5 ? 28 : 0), 0.9)

      // Mini sand maze on right.
      c.save()
      c.fillStyle = '#f8dfb4'
      round(c, 286, 8, 540, 274, 20)
      c.clip()
      var cell = 84
      var gx = 320
      var gy = 20
      for (var r = 0; r < 3; r++) {
        for (var col = 0; col < 5; col++) {
          c.fillStyle = (col + r) % 2 === 0 ? '#f8dfb4' : '#f1cf98'
          c.fillRect(gx + col * cell, gy + r * cell, cell, cell)
        }
      }
      var rockImg = props.rock || ready(art.rock)
      var castleImg = props.castle || ready(art.castle)
      var cocoImg = props.coconut || ready(art.coconut)
      if (rockImg) {
        c.drawImage(rockImg, gx + cell + 4, gy + cell + 4, cell - 8, cell - 8)
        c.drawImage(rockImg, gx + cell * 3 + 4, gy + cell + 4, cell - 8, cell - 8)
      }
      if (!pop && t < 2.2 && castleImg) {
        c.drawImage(castleImg, gx + cell * 3 + 4, gy + 4, cell - 8, cell - 8)
      }
      if (dropped && cocoImg) {
        var wob = still ? 0 : Math.sin(t * 24) * 0.15
        c.save()
        c.translate(gx + cell * 2.5, gy + cell * 0.5)
        c.rotate(wob)
        c.drawImage(cocoImg, -30, -30, 60, 60)
        c.restore()
      }
      if (pop) {
        c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = '#ffffff'
        round(c, gx + cell * 0.6, gy + 18, cell * 3.8, 48, 22)
        round(c, gx + cell * 2.5 - 24, gy + 8, 48, cell * 2.6, 22)
      }
      // Crab drops at (2, 0), runs left to (0, 0), then down to (0, 1) safe behind rock!
      var cx = run < 0.6 ? gx + cell * (2.5 - (run / 0.6) * 2.0) : gx + cell * 0.5
      var cy = run < 0.6 ? gy + cell * 0.5 : gy + cell * (0.5 + ((run - 0.6) / 0.4) * 1.1)
      if (sprites[0]) c.drawImage(sprites[0].idle, cx - 38, cy - 38, 76, 76)
      c.restore()
    }

    function run(at) {
      paint((at - began) / 1000 % 3.4)
      demo = requestAnimationFrame(run)
    }
    if (still) (standing = function () { paint(2.45) })()
    else run(began)
  }

  function drawThumb(c, x, y, size) {
    c.save()
    c.translate(x, y)
    c.rotate(-0.35)
    c.scale(size, size)
    c.fillStyle = INK
    round(c, -18, -22, 36, 98, 18)
    c.fillStyle = '#f2c58d'
    round(c, -14, -18, 28, 90, 14)
    c.fillStyle = '#fff6e5'
    round(c, -8, -14, 16, 20, 8)
    c.restore()
  }

  // --- Live Round ---

  function scene(all) {
    if (all && all.tiles) {
      tiles = []
      for (var i = 0; i < all.tiles.length; i++) tiles.push(Number(all.tiles.charAt(i)))
    }
    tideRing = all && typeof all.tideRing === 'number' ? all.tideRing : -1
    applyTideToTiles(tideRing)
    groundKey = null
  }

  // Events: 0 hop, 1 drop, 2 pop, 3 pickup, 4 hit, 5 helmet, 6 comeback, 7 tide, 8 throwBomb
  function frame(numbers) {
    var now = performance.now()
    var nextClock = numbers[0]
    var nextTide = nextClock[2]
    if (nextTide > tideRing) {
      tideRing = nextTide
      applyTideToTiles(tideRing)
    }
    tideWarnRing = nextClock[3]

    // Broken sandcastles (idempotent).
    var broken = numbers[5]
    for (var b = 0; b < broken.length; b++) {
      var cell = broken[b]
      if (tiles[cell] === TILE_CASTLE) {
        tiles[cell] = TILE_OPEN
        effects.push({ kind: 'sand', x: BOARD_X + (cell % COLS + 0.5) * CELL_PX, y: BOARD_Y + (Math.floor(cell / COLS) + 0.5) * CELL_PX, at: now })
      }
    }

    // New milk splashes: [cell, up, right, down, left, slot].
    var splashes = numbers[4]
    for (var s = 0; s < splashes.length; s += 6) {
      activeSplashes.push({
        c: splashes[s] % COLS,
        r: Math.floor(splashes[s] / COLS),
        arms: [splashes[s + 1], splashes[s + 2], splashes[s + 3], splashes[s + 4]],
        slot: splashes[s + 5],
        at: now
      })
    }

    var events = numbers[6]
    var sounds = ['pop', 'bump', 'splat', 'good', 'fall', 'bump', 'gold', 'splash', 'dash']
    for (var i = 0; i < events.length; i += 3) {
      var kind = events[i]
      var whoIdx = events[i + 1]
      ctx.sound(sounds[kind] || 'pop')
      if (kind === 0) hops[whoIdx] = now
      if (kind === 8 && view.crabs[whoIdx]) threwHint[view.crabs[whoIdx].id || whoIdx] = true
      if (kind === 4) {
        ghostedAt[whoIdx] = now
        effects.push({ kind: 'hit', x: numbers[1][whoIdx * FIELDS], y: numbers[1][whoIdx * FIELDS + 1], at: now })
      }
      if (kind === 5 || kind === 6) {
        effects.push({ kind: 'star', x: numbers[1][whoIdx * FIELDS], y: numbers[1][whoIdx * FIELDS + 1], at: now })
      }
      if (kind === 6 && view.crabs[whoIdx]) {
        shout(nameOf(whoIdx) + ' is back!', 'is-word is-short is-high')
      }
    }
    while (effects.length > 8) effects.shift()
    winners = numbers[7]
  }

  function tellTime(next) {
    var before = clock
    clock = next
    if (before && before[0] === next[0] && before[1] === next[1] && before[3] === next[3]) return
    if (next[0] === 0) {
      shout(String(next[1]), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      if (before && before[0] === 2) return
      shout(winners.length === 1 ? nameOf(winners[0]) + '!' : 'Together!', 'is-word is-high')
      ctx.sound('gold')
    } else if (before && before[0] === 0) {
      playedAt = performance.now()
      shout('Drop!', 'is-word is-short is-go')
      ctx.sound('go')
    } else if (before && next[3] === 0 && before[3] !== 0) {
      shout('The tide is coming in!', 'is-word is-short is-high')
    } else if (next[1] <= 5) {
      ctx.sound('tick')
    }
  }

  function shout(text, kind) {
    if (shoutTimer && typeof clearTimeout === 'function') clearTimeout(shoutTimer)
    shoutTimer = null
    shoutUntil = 0
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'boom-shout ' + kind, text)
    stage.appendChild(shoutEl)
    if (kind && kind.indexOf('is-short') !== -1) {
      shoutUntil = performance.now() + 1250
      if (typeof setTimeout === 'function') {
        shoutTimer = setTimeout(function () { shout('') }, 1250)
      }
    }
  }

  function draw(from, to, mix) {
    var now = performance.now()
    if (shoutEl && shoutUntil > 0 && now >= shoutUntil) shout('')
    var i
    for (i = 0; i < view.crabs.length; i++) ghostNow[i] = (to[1][i * FIELDS + 3] & FLAG_GHOST) !== 0
    tellTime(from[0])
    drawGround()
    g.drawImage(ground.canvas, 0, 0)
    drawClock()

    drawTideWarning(now)
    drawDangerZones(to[2], now)
    drawPickups(to[3], now)
    drawBombs(to[2], now)
    drawSplashes(now)

    var order = []
    var tags = []
    for (i = 0; i < view.crabs.length; i++) {
      if (!(to[1][i * FIELDS + 3] & FLAG_GONE)) order.push(i)
    }
    order.sort(function (a, b) { return to[1][a * FIELDS + 1] - to[1][b * FIELDS + 1] })
    for (i = 0; i < order.length; i++) drawCrab(order[i], from[1], to[1], mix, now, tags)

    for (i = 0; i < tags.length; i += 3) {
      var idx = tags[i]
      var tx = tags[i + 1]
      var ty = tags[i + 2]
      var above = ty > 400
      var ny = above ? ty - 58 : ty + 16
      g.drawImage(names[idx], tx - 85, ny)
      if (isBot(idx)) g.drawImage(botTagCanvas, tx - 60, above ? ny - 22 : ny + 24)
    }
    drawEffects(now)
    drawGhostHints(to[1], now)
  }

  // 2-second visual warning on the ring about to flood (pattern + cyan foam).
  function drawTideWarning(now) {
    if (tideWarnRing < 0) return
    var pulse = still ? 0.45 : 0.3 + Math.abs(Math.sin(now / 180)) * 0.35
    g.save()
    g.fillStyle = 'rgba(57,180,208,' + pulse.toFixed(2) + ')'
    g.strokeStyle = '#ffffff'
    g.lineWidth = 2.5
    g.beginPath()
    for (var r = 0; r < ROWS; r++) {
      for (var col = 0; col < COLS; col++) {
        if (ringOf(col, r) !== tideWarnRing || tiles[r * COLS + col] === TILE_TIDE) continue
        var tx = BOARD_X + col * CELL_PX
        var ty = BOARD_Y + r * CELL_PX
        g.fillRect(tx, ty, CELL_PX, CELL_PX)
        g.moveTo(tx + 6, ty + 16)
        g.quadraticCurveTo(tx + 21, ty + 10, tx + 36, ty + 16)
        g.moveTo(tx + 6, ty + 30)
        g.quadraticCurveTo(tx + 21, ty + 24, tx + 36, ty + 30)
      }
    }
    g.stroke()
    g.restore()
  }

  // Danger preview on every cell a wobbling coconut will splash: clear warning at first, bold pulse in last second.
  // Chained coconuts inherit the earliest trigger fuse in their chain so they never pop without warning!
  function drawDangerZones(bombs, now) {
    if (!bombs || bombs.length === 0) return
    var items = []
    var i, j, d, k
    for (i = 0; i < bombs.length; i += 4) {
      var flags = bombs[i + 3]
      if (flags & 16) continue // Still arcing through the air.
      var cell = bombs[i]
      var fuse = bombs[i + 1]
      var range = bombs[i + 2]
      var bc = cell % COLS
      var br = Math.floor(cell / COLS)
      var cells = [cell]
      for (d = 0; d < 4; d++) {
        for (k = 1; k <= range; k++) {
          var nc = bc + DIRS[d][0] * k
          var nr = br + DIRS[d][1] * k
          if (nc < 0 || nc >= COLS || nr < 0 || nr >= ROWS) break
          var t = tiles[nr * COLS + nc]
          if (t === TILE_ROCK || t === TILE_TIDE) break
          cells.push(nr * COLS + nc)
          if (t === TILE_CASTLE) break
        }
      }
      items.push({ cell: cell, fuse: fuse, cells: cells })
    }
    var changed = true
    while (changed) {
      changed = false
      for (i = 0; i < items.length; i++) {
        for (j = 0; j < items.length; j++) {
          if (i === j) continue
          if (items[i].cells.indexOf(items[j].cell) !== -1 && items[i].fuse + 2 < items[j].fuse) {
            items[j].fuse = items[i].fuse + 2
            changed = true
          }
        }
      }
    }
    var urgent = []
    var faint = []
    for (i = 0; i < items.length; i++) {
      var dest = items[i].fuse <= 30 ? urgent : faint
      for (k = 0; k < items[i].cells.length; k++) dest.push(items[i].cells[k])
    }
    if (faint.length > 0) paintDangerCells(faint, false, now)
    if (urgent.length > 0) paintDangerCells(urgent, true, now)
  }

  function paintDangerCells(cells, hot, now) {
    var seen = {}
    var alpha = hot ? (still ? 0.56 : 0.44 + Math.abs(Math.sin(now / 95)) * 0.28) : 0.34
    g.save()
    g.fillStyle = hot ? 'rgba(255,209,59,' + alpha.toFixed(2) + ')' : 'rgba(255,224,102,' + alpha.toFixed(2) + ')'
    g.strokeStyle = hot ? 'rgba(26,35,50,0.82)' : 'rgba(26,35,50,0.44)'
    g.lineWidth = hot ? 2.8 : 2
    g.beginPath()
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i]
      if (seen[cell]) continue
      seen[cell] = 1
      var tx = BOARD_X + (cell % COLS) * CELL_PX
      var ty = BOARD_Y + Math.floor(cell / COLS) * CELL_PX
      g.fillRect(tx + 1, ty + 1, CELL_PX - 2, CELL_PX - 2)
      // Diagonal hazard stripes + crisp inset box so every threatened square reads clearly at 720p.
      g.moveTo(tx + 6, ty + CELL_PX - 6)
      g.lineTo(tx + CELL_PX - 6, ty + 6)
      g.moveTo(tx + 6, ty + 20)
      g.lineTo(tx + 20, ty + 6)
      if (hot) {
        g.moveTo(tx + 22, ty + CELL_PX - 6)
        g.lineTo(tx + CELL_PX - 6, ty + 22)
        g.rect(tx + 3, ty + 3, CELL_PX - 6, CELL_PX - 6)
      } else {
        g.rect(tx + 2, ty + 2, CELL_PX - 4, CELL_PX - 4)
      }
    }
    g.stroke()
    g.restore()
  }

  function drawPickups(pickups, now) {
    if (!pickups || pickups.length === 0) return
    var bob = still ? 0 : Math.sin(now / 220) * 3
    for (var i = 0; i < pickups.length; i += 2) {
      var cell = pickups[i]
      var kind = pickups[i + 1]
      var x = BOARD_X + (cell % COLS + 0.5) * CELL_PX
      var y = BOARD_Y + (Math.floor(cell / COLS) + 0.5) * CELL_PX + bob
      g.save()
      g.fillStyle = kind === 0 ? '#ffd13b' : kind === 1 ? '#9ff3dc' : '#ff9bb3'
      g.strokeStyle = INK
      g.lineWidth = 3
      g.beginPath()
      g.arc(x, y, 15, 0, Math.PI * 2)
      g.fill()
      g.stroke()
      if (kind === 0) {
        // +1 Coconut
        g.fillStyle = '#8f4e24'
        dot(g, x - 2, y + 2, 7)
        g.strokeStyle = INK
        g.lineWidth = 2.5
        line(g, [x + 4, y - 7, x + 10, y - 7])
        line(g, [x + 7, y - 10, x + 7, y - 4])
      } else if (kind === 1) {
        // Longer splash (4-way cross)
        g.strokeStyle = INK
        g.lineWidth = 3.5
        g.lineCap = 'round'
        line(g, [x - 8, y, x + 8, y])
        line(g, [x, y - 8, x, y + 8])
      } else {
        // Quicker feet (lightning chevron)
        g.fillStyle = INK
        g.beginPath()
        g.moveTo(x + 2, y - 9)
        g.lineTo(x - 6, y + 1)
        g.lineTo(x, y + 1)
        g.lineTo(x - 3, y + 9)
        g.lineTo(x + 6, y - 1)
        g.lineTo(x, y - 1)
        g.closePath()
        g.fill()
      }
      g.restore()
    }
  }

  function drawBombs(bombs, now) {
    if (!bombs || bombs.length === 0) return
    for (var i = 0; i < bombs.length; i += 4) {
      var cell = bombs[i]
      var fuse = bombs[i + 1]
      var meta = bombs[i + 3]
      var slot = meta & 7
      var small = (meta & 8) !== 0
      var flying = (meta & 16) !== 0
      var x = BOARD_X + (cell % COLS + 0.5) * CELL_PX
      var y = BOARD_Y + (Math.floor(cell / COLS) + 0.5) * CELL_PX
      var lift = flying && !still ? Math.sin(Math.min(1, fuse / 9) * Math.PI) * 34 : 0
      var urgent = !flying && fuse <= 30
      var scale = small ? 0.78 : 1
      var swell = still || flying ? 1 : 1 + Math.sin(now / (urgent ? 65 : 140) + cell) * (urgent ? 0.14 : 0.06)
      var tilt = still || flying ? 0 : Math.sin(now / (urgent ? 55 : 120) + cell) * (urgent ? 0.22 : 0.1)

      g.save()
      g.fillStyle = 'rgba(26,35,50,0.22)'
      dot(g, x, y + 13, 13 * scale)
      g.translate(x, y - lift)
      g.rotate(tilt)
      g.scale(scale * swell, scale * (2 - swell))
      // Whole coconut carries the crab's colour + geometric pattern so ownership reads clearly at 720p.
      var patterned = props.coconuts && props.coconuts[slot % props.coconuts.length]
      if (patterned) {
        g.drawImage(patterned, -20, -22)
      } else if (props.coconut) {
        g.drawImage(props.coconut, -19, -21)
      } else {
        g.fillStyle = COLOURS[slot % COLOURS.length].colour
        dot(g, 0, 0, 14)
      }
      if (urgent && !still && Math.floor(now / 90) % 2 === 0) {
        g.fillStyle = 'rgba(255,255,255,0.55)'
        dot(g, 0, 0, 14)
      }
      g.restore()
    }
  }

  // Creamy coconut milk splash waves + floating bubbles (zero fire, zero red!).
  function drawSplashes(now) {
    var keep = []
    for (var i = 0; i < activeSplashes.length; i++) {
      var sp = activeSplashes[i]
      var age = (now - sp.at) / SPLASH_MS
      if (age >= 1) continue
      keep.push(sp)
      var alpha = age < 0.7 ? 1 : 1 - (age - 0.7) / 0.3
      var wide = (28 + (still ? 0 : Math.sin(age * Math.PI) * 8))
      var cx = BOARD_X + (sp.c + 0.5) * CELL_PX
      var cy = BOARD_Y + (sp.r + 0.5) * CELL_PX
      var up = sp.arms[0] * CELL_PX
      var right = sp.arms[1] * CELL_PX
      var down = sp.arms[2] * CELL_PX
      var left = sp.arms[3] * CELL_PX

      g.save()
      g.globalAlpha = Math.max(0, alpha)
      // Outer sky-mint foam rim.
      g.fillStyle = '#c2e8ff'
      round(g, cx - left - wide / 2, cy - wide / 2, left + right + wide, wide, wide / 2)
      round(g, cx - wide / 2, cy - up - wide / 2, wide, up + down + wide, wide / 2)
      // Bright creamy-white coconut milk core.
      var inner = wide * 0.68
      g.fillStyle = '#ffffff'
      round(g, cx - left - inner / 2, cy - inner / 2, left + right + inner, inner, inner / 2)
      round(g, cx - inner / 2, cy - up - inner / 2, inner, up + down + inner, inner / 2)
      // Cute bubbles popping out.
      if (!still) {
        g.fillStyle = '#fff6e5'
        g.strokeStyle = '#39b4d0'
        g.lineWidth = 2
        var spread = age * 22
        for (var b = 0; b < 4; b++) {
          var ang = b * 1.57 + 0.75
          g.beginPath()
          g.arc(cx + Math.cos(ang) * (14 + spread), cy + Math.sin(ang) * (14 + spread), 5 * (1 - age * 0.5), 0, Math.PI * 2)
          g.fill()
          g.stroke()
        }
      }
      g.restore()
    }
    activeSplashes = keep
  }

  function drawCrab(i, from, to, mix, now, tags) {
    var at = i * FIELDS
    var x = from[at] + (to[at] - from[at]) * mix
    var y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
    var flags = to[at + 3]
    var ghost = (flags & FLAG_GHOST) !== 0
    var helmet = (flags & FLAG_HELMET) !== 0
    var invuln = (flags & FLAG_INVULN) !== 0
    var small = (flags & FLAG_SMALL) !== 0
    var moving = (flags & FLAG_MOVING) !== 0
    var readyThrow = (flags & FLAG_READY_THROW) !== 0

    if (invuln && !still && Math.floor(now / 85) % 2 === 0) return

    var size = small && !ghost ? Math.round(SPRITE * 0.84) : SPRITE
    var bob = 0
    if (ghost) bob = still ? 0 : Math.sin(now / 320 + i) * 3.5
    else if (hops[i] && now - hops[i] < 280 && !still) bob = Math.sin((now - hops[i]) / 280 * Math.PI) * 16
    else if (clock && clock[0] === 2 && winners.indexOf(i) !== -1 && !still) bob = Math.abs(Math.sin(now / 130)) * 18
    else if (moving && !still) bob = Math.abs(Math.sin(now / 70 + i)) * 3.5

    // Ground shadow.
    if (!ghost) {
      g.fillStyle = 'rgba(26,35,50,0.22)'
      dot(g, x, y + 14, size * 0.28)
    }

    var img = ghost ? sprites[i].ghost : helmet ? sprites[i].helmet : sprites[i].idle
    g.drawImage(img, x - size / 2, y - size * 0.62 - bob, size, size)

    // Ghost ready to throw: show inward aim chevron + tiny coconut!
    if (ghost) {
      var dirRad = to[at + 2] * Math.PI / 18
      var ax = x + Math.cos(dirRad) * 26
      var ay = y + Math.sin(dirRad) * 26 - bob
      g.save()
      g.translate(ax, ay)
      g.rotate(dirRad)
      g.fillStyle = readyThrow ? '#ffd13b' : 'rgba(255,255,255,0.65)'
      g.strokeStyle = INK
      g.lineWidth = 2.5
      g.beginPath()
      g.moveTo(9, 0)
      g.lineTo(-5, -7)
      g.lineTo(-2, 0)
      g.lineTo(-5, 7)
      g.closePath()
      g.fill()
      g.stroke()
      g.restore()
      if (readyThrow && props.miniCoconuts) {
        g.drawImage(props.miniCoconuts[view.crabs[i].slot % props.miniCoconuts.length], x - 11, y - 34 - bob)
      }
    }

    if ((clock && clock[0] === 0) || now - playedAt < NAMES_MS) {
      tags.push(i, x, y)
    }
  }

  function drawEffects(now) {
    var keep = []
    for (var i = 0; i < effects.length; i++) {
      var e = effects[i]
      var age = (now - e.at) / EFFECT_MS
      if (age >= 1) continue
      keep.push(e)
      g.save()
      g.globalAlpha = Math.max(0, 1 - age)
      var out = age * 26
      if (e.kind === 'sand') {
        g.fillStyle = '#f2c58d'
        for (var k = 0; k < 5; k++) {
          var a = k * 1.25 + 0.3
          dot(g, e.x + Math.cos(a) * out, e.y + Math.sin(a) * out, 6 * (1 - age * 0.5))
        }
      } else {
        // Dizzy stars & milk bubbles for hits / helmets / comebacks!
        g.fillStyle = e.kind === 'star' ? '#ffd13b' : '#ffffff'
        g.strokeStyle = INK
        g.lineWidth = 2
        for (var s = 0; s < 6; s++) {
          var ang = s * 1.047 + age * 2
          g.beginPath()
          g.arc(e.x + Math.cos(ang) * (10 + out), e.y + Math.sin(ang) * (10 + out), 5.5, 0, Math.PI * 2)
          g.fill()
          g.stroke()
        }
      }
      g.restore()
    }
    effects = keep
  }

  function drawGhostHints(crabs, now) {
    if (!clock || clock[0] !== 1) return
    for (var i = 0; i < view.crabs.length; i++) {
      if (isBot(i) || !ghostNow[i] || !ghostedAt[i]) continue
      if (threwHint[view.crabs[i].id || i] || now - ghostedAt[i] > HINT_MS) continue
      var x = Math.max(240, Math.min(720, crabs[i * FIELDS]))
      var y = crabs[i * FIELDS + 1] < 270 ? crabs[i * FIELDS + 1] + 34 : crabs[i * FIELDS + 1] - 54
      g.drawImage(throwHintCanvas, x - 90, y)
    }
  }

  root.HafaGames.add('boom', {
    mount: mount,
    update: update,
    unmount: unmount,
    scene: scene,
    frame: frame,
    draw: draw
  })
}(typeof window !== 'undefined' ? window : this))
