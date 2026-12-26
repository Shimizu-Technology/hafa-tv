/* The TV's part of Reef Run, written in old-browser-safe style (ES5).
 * Also exports HafaReefArt so phone.js shares the exact same 8 accessible player colours, patterns and sprites.
 */
(function (root) {
  'use strict'

  // --- Shared storybook art: 8 CVD-safe colours + 8 distinct patterns ---

  var INK = '#1a2332'
  // Matches the shared 8-player order in games/look/palette.mjs (Coral, Sky, Marigold, Orchid, Lagoon, Hibiscus, Palm, Sunset).
  var PAINTS = [
    { name: 'coral red with dots', colour: '#C72646', mark: 'rgba(255,255,255,0.42)', deep: '#5c0f1d', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294F0', mark: 'rgba(255,255,255,0.5)', deep: '#06385a', shape: 'waves' },
    { name: 'marigold gold with stripes', colour: '#B58E00', mark: 'rgba(255,255,255,0.45)', deep: '#4f3b00', shape: 'stripes' },
    { name: 'orchid purple with diamonds', colour: '#7149F5', mark: 'rgba(255,255,255,0.36)', deep: '#281466', shape: 'diamonds' },
    { name: 'lagoon teal with zigzags', colour: '#007C70', mark: 'rgba(255,255,255,0.38)', deep: '#003a36', shape: 'zigzags' },
    { name: 'hibiscus pink with rings', colour: '#F0489A', mark: 'rgba(110,10,70,0.34)', deep: '#5e1440', shape: 'rings' },
    { name: 'palm green with checks', colour: '#1FA65E', mark: 'rgba(255,255,255,0.34)', deep: '#0e4527', shape: 'grid' },
    { name: 'sunset amber with bars', colour: '#AD6306', mark: 'rgba(255,255,255,0.32)', deep: '#4a2802', shape: 'bars' }
  ]
  var TILE = 32

  function newCanvas(width, height) {
    var canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }

  function line(c, pts) {
    c.beginPath()
    c.moveTo(pts[0], pts[1])
    for (var i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1])
    c.stroke()
  }

  function dot(c, x, y, r) {
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fill()
  }

  function oval(c, x, y, rx, ry) {
    c.beginPath()
    if (c.ellipse) c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
    else c.arc(x, y, (rx + ry) * 0.5, 0, Math.PI * 2)
  }

  var SHAPES = {
    dots: function (c) { dot(c, 8, 8, 5); dot(c, 24, 24, 5) },
    waves: function (c) {
      for (var y = 8; y < 32; y += 16) {
        c.beginPath()
        c.moveTo(-8, y)
        for (var x = -8; x < 40; x += 16) c.bezierCurveTo(x + 5, y - 9, x + 11, y + 9, x + 16, y)
        c.stroke()
      }
    },
    grid: function (c) { c.fillRect(0, 0, 16, 16); c.fillRect(16, 16, 16, 16) },
    diamonds: function (c) {
      c.beginPath()
      c.moveTo(16, 4)
      c.lineTo(26, 16)
      c.lineTo(16, 28)
      c.lineTo(6, 16)
      c.fill()
    },
    stripes: function (c) {
      c.lineWidth = 8
      line(c, [-8, 40, 40, -8])
      line(c, [-8, 8, 8, -8])
      line(c, [24, 40, 40, 24])
    },
    zigzags: function (c) {
      line(c, [-8, 0, 0, 8, 8, 16, 16, 8, 24, 0, 32, 8, 40, 16])
      line(c, [-8, 16, 0, 24, 8, 32, 16, 24, 24, 16, 32, 24, 40, 32])
    },
    rings: function (c) {
      c.beginPath()
      c.arc(16, 16, 9, 0, Math.PI * 2)
      c.stroke()
    },
    bars: function (c) { c.fillRect(0, 5, 32, 6); c.fillRect(0, 21, 32, 6) }
  }

  function paintOf(c, slot) {
    var paint = PAINTS[slot % PAINTS.length]
    var tile = newCanvas(TILE, TILE)
    var t = tile.getContext('2d')
    t.fillStyle = paint.colour
    t.fillRect(0, 0, TILE, TILE)
    t.fillStyle = t.strokeStyle = paint.mark
    t.lineWidth = 4
    SHAPES[paint.shape](t)
    return c.createPattern(tile, 'repeat')
  }

  // Draw a small golden scallop shell around 0, 0 (about 34 px wide).
  function drawShell(c, scale) {
    c.save()
    if (scale) c.scale(scale, scale)
    c.lineCap = c.lineJoin = 'round'
    // White outer glow for dark/busy backgrounds
    c.fillStyle = '#ffffff'
    dot(c, 0, 0, 18)
    // Scallop body
    c.beginPath()
    c.moveTo(-14, 4)
    c.quadraticCurveTo(-16, -13, 0, -15)
    c.quadraticCurveTo(16, -13, 14, 4)
    c.lineTo(7, 13)
    c.lineTo(-7, 13)
    c.closePath()
    c.fillStyle = '#ffd13b'
    c.fill()
    c.lineWidth = 4
    c.strokeStyle = INK
    c.stroke()
    // Shell ridges
    c.lineWidth = 2.4
    c.strokeStyle = '#ad6306'
    line(c, [0, 10, 0, -11])
    line(c, [-3, 10, -8, -8])
    line(c, [3, 10, 8, -8])
    // Sparkle highlight
    c.fillStyle = '#ffffff'
    dot(c, -6, -6, 2.5)
    c.restore()
  }

  // Draw a runner centered near (0, 0), feet near y = 44.
  // Has patterned body badge, white outline halo, animated feet, and animal avatar on top!
  function drawRunner(c, slot, face, stride, pattern) {
    var paint = PAINTS[slot % PAINTS.length]
    c.save()
    c.lineCap = c.lineJoin = 'round'

    // Running legs (stride: -1, 0, 1, or 2 for air jump pose)
    var legA = stride === 2 ? -10 : stride * 12
    var legB = stride === 2 ? 12 : -stride * 12
    var liftA = stride === 2 ? -6 : (stride > 0 ? -5 : 0)
    var liftB = stride === 2 ? -4 : (stride < 0 ? -5 : 0)

    // White halo under legs & body so runners stay sharp against any coral/wave colour
    c.lineWidth = 15
    c.strokeStyle = '#ffffff'
    line(c, [-9, 24, -10 + legA, 38 + liftA])
    line(c, [9, 24, 10 + legB, 38 + liftB])
    oval(c, 0, 14, 28, 20)
    c.fillStyle = '#ffffff'
    c.fill()
    c.lineWidth = 10
    c.stroke()

    // Legs ink & colour
    c.lineWidth = 10
    c.strokeStyle = INK
    line(c, [-9, 24, -10 + legA, 38 + liftA])
    line(c, [9, 24, 10 + legB, 38 + liftB])
    c.lineWidth = 4
    c.strokeStyle = paint.colour
    line(c, [-9, 24, -10 + legA, 38 + liftA])
    line(c, [9, 24, 10 + legB, 38 + liftB])

    // Patterned runner body
    oval(c, 0, 14, 26, 18)
    c.fillStyle = pattern || paint.colour
    c.fill()
    c.lineWidth = 5.5
    c.strokeStyle = INK
    c.stroke()

    // Little scarf tail streaming behind (left)
    c.beginPath()
    c.moveTo(-22, 8)
    c.quadraticCurveTo(-36, 4 + (stride === 1 ? -4 : 3), -40, 12 + (stride === 1 ? -3 : 4))
    c.quadraticCurveTo(-30, 18, -22, 16)
    c.closePath()
    c.fillStyle = paint.colour
    c.fill()
    c.lineWidth = 4
    c.strokeStyle = INK
    c.stroke()

    // Animal face perched on top, or cheerful default eyes for computer/unloaded avatars
    if (face) {
      // Crisp white backing circle behind avatar
      c.fillStyle = '#ffffff'
      dot(c, 2, -16, 26)
      c.lineWidth = 4
      c.strokeStyle = paint.colour
      c.beginPath()
      c.arc(2, -16, 25, 0, Math.PI * 2)
      c.stroke()
      c.drawImage(face, -23, -41, 50, 50)
    } else {
      // Cute reef-critter face with big bright eyes facing right
      c.fillStyle = '#ffffff'
      dot(c, 2, -10, 20)
      c.lineWidth = 5
      c.strokeStyle = INK
      c.beginPath()
      c.arc(2, -10, 19, 0, Math.PI * 2)
      c.fillStyle = paint.colour
      c.fill()
      c.stroke()
      for (var e = 0; e < 2; e++) {
        var ex = e === 0 ? 0 : 12
        c.fillStyle = '#ffffff'
        dot(c, ex, -14, 6.5)
        c.lineWidth = 2.5
        c.strokeStyle = INK
        c.stroke()
        c.fillStyle = INK
        dot(c, ex + 2, -14, 3)
      }
      c.lineWidth = 3
      c.strokeStyle = INK
      c.beginPath()
      c.arc(6, -5, 5, 0.2, Math.PI - 0.2)
      c.stroke()
    }
    c.restore()
  }

  // Draw a friendly emerald sea turtle carrying the runner on its back!
  function drawTurtle(c, slot, face, swim, pattern) {
    c.save()
    c.lineCap = c.lineJoin = 'round'
    var flip = swim ? -6 : 6

    // White halo
    c.fillStyle = '#ffffff'
    oval(c, 0, 26, 38, 17)
    c.fill()

    // Flippers
    c.fillStyle = '#43c667'
    c.strokeStyle = INK
    c.lineWidth = 4.5
    oval(c, -22, 34 + flip * 0.4, 12, 6)
    c.fill()
    c.stroke()
    oval(c, 16, 34 - flip * 0.4, 14, 6.5)
    c.fill()
    c.stroke()

    // Smiling turtle head facing right
    c.beginPath()
    c.arc(34, 21, 12, 0, Math.PI * 2)
    c.fillStyle = '#43c667'
    c.fill()
    c.stroke()
    c.fillStyle = '#ffffff'
    dot(c, 38, 18, 4.2)
    c.fillStyle = INK
    dot(c, 39.5, 18, 2.2)
    c.lineWidth = 2.5
    c.beginPath()
    c.arc(37, 24, 4, 0.2, Math.PI * 0.85)
    c.stroke()

    // Turtle shell
    c.beginPath()
    c.arc(0, 28, 28, Math.PI, 0)
    c.closePath()
    c.fillStyle = '#1fa65e'
    c.fill()
    c.lineWidth = 5
    c.strokeStyle = INK
    c.stroke()
    // Shell rim
    c.fillStyle = '#ffd13b'
    c.fillRect(-28, 24, 56, 7)
    c.strokeRect(-28, 24, 56, 7)

    // Runner perched cheerfully on top of the turtle!
    c.translate(-2, -4)
    c.scale(0.84, 0.84)
    drawRunner(c, slot, face, 2, pattern)
    c.restore()
  }

  root.HafaReefArt = {
    PAINTS: PAINTS,
    paintOf: paintOf,
    drawRunner: drawRunner,
    drawTurtle: drawTurtle,
    drawShell: drawShell
  }
  if (!root.HafaGames) return // Loaded by phone.js for shared art only.

  // --- The TV panel ---

  var WIDTH = 960
  var HEIGHT = 540
  var GROUND_Y = 416
  var SPRITE = 112
  var RUNNER_FIELDS = 5
  var GOAL = 'Tap to jump! Last one running wins.'
  var FINISH_RULE = 'Still running at the finish? More hearts, then shells, wins.'
  var BOT_NAMES = ['Salty', 'Sandy', 'Shelly', 'Pebble', 'Breezy', 'Coral', 'Misty']
  var BOT_AVATARS = ['avatar-12', 'avatar-06', 'avatar-07', 'avatar-05', 'avatar-09', 'avatar-10', 'avatar-11', 'avatar-04']
  var NAMES_MS = 3200
  var TUMBLE_NAME_MS = 1200
  var LANE_Y = [-12, 2, 16]
  var LANE_SCALE = [0.86, 0.95, 1.04]
  var BAR_HIGH = 52
  var SMALLEST_NAME = 1.3

  var still, ctx, view, g, sky, paints, sprites, turtles, names, spritesKey, avatars, pictures
  var crabSpr, woodSpr, waveSpr, jellySpr, shellSpr, finishSpr
  var waterStrip, reefTile, cliffEdgeSpr, shadowSprites, arrowSprites, heartSprites
  var flutterSpr, jellyBurstSpr, tumbleStarSpr, splashStarSpr, plusOneSpr, botTagSpr
  var pipSprites, turtlePipSprites
  var stage, cover, bar, barWide, lastBarKey, onResize, clockEl, shoutEl
  var course, clock, startedAt, effects, pops, tumbledAt, coverKind, timers, demo, lastDist, collectedMap

  function sizeBar() {
    if (!bar) return
    var w = bar.clientWidth
    var h = bar.clientHeight
    var next = w > 0 && h > 0 ? Math.round(BAR_HIGH * w / h) : 1200
    if (next > 0 && next !== barWide) {
      barWide = next
      bar.width = next
      lastBarKey = null
    }
  }

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    var top = ctx.el('div', 'reef-top')
    bar = newCanvas(1200, BAR_HIGH)
    bar.className = 'reef-bar'
    bar.setAttribute('aria-hidden', 'true')
    clockEl = ctx.el('div', 'reef-clock')
    top.appendChild(bar)
    top.appendChild(clockEl)
    to.appendChild(top)

    stage = ctx.el('div', 'reef-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'reef-cover')
    cover.hidden = true
    stage.appendChild(cover)

    sky = buildSky()
    paints = PAINTS.map(function (_, slot) { return paintOf(sky.getContext('2d'), slot) })
    crabSpr = buildCrab()
    woodSpr = buildWood()
    waveSpr = buildWave()
    jellySpr = buildJelly()
    shellSpr = buildShell()
    finishSpr = buildFinish()
    waterStrip = buildWaterStrip()
    reefTile = buildReefTile()
    cliffEdgeSpr = buildCliffEdge()
    shadowSprites = PAINTS.map(function (_, slot) { return buildShadow(slot) })
    arrowSprites = PAINTS.map(function (_, slot) { return buildArrow(slot) })
    heartSprites = [null, buildHearts(1), buildHearts(2)]
    flutterSpr = buildFlutterRing()
    jellyBurstSpr = buildJellyBurst()
    tumbleStarSpr = buildStarDot('#ffd13b')
    splashStarSpr = buildStarDot('#9ff3dc')
    plusOneSpr = buildPlusOne()
    botTagSpr = buildBotTag()
    pipSprites = PAINTS.map(function (_, slot) { return buildPip(slot, false) })
    turtlePipSprites = PAINTS.map(function (_, slot) { return buildPip(slot, true) })

    barWide = 1200
    lastBarKey = null
    sizeBar()
    onResize = function () { sizeBar() }
    window.addEventListener('resize', onResize)

    avatars = {}
    pictures = {}
    sprites = []
    turtles = []
    names = []
    spritesKey = null
    timers = []
    demo = null
    coverKind = null
    shoutEl = null
    clearRound()
    g.drawImage(sky, 0, 0)
  }

  function unmount() {
    clearCover()
    if (onResize) {
      window.removeEventListener('resize', onResize)
      onResize = null
    }
  }

  function clearRound() {
    course = null
    clock = null
    startedAt = 0
    lastBarKey = null
    effects = []
    pops = []
    tumbledAt = []
    lastDist = 0
    collectedMap = {}
  }

  // Pre-rendered sunlit Guam tropical lagoon background (drawn once on mount!).
  function buildSky() {
    var canvas = newCanvas(WIDTH, HEIGHT)
    var c = canvas.getContext('2d')
    var grad = c.createLinearGradient(0, 0, 0, GROUND_Y)
    grad.addColorStop(0, '#2ea4f7')
    grad.addColorStop(0.62, '#78d4ff')
    grad.addColorStop(1, '#c8f5ff')
    c.fillStyle = grad
    c.fillRect(0, 0, WIDTH, HEIGHT)

    // Warm sun
    c.fillStyle = 'rgba(255, 241, 168, 0.35)'
    dot(c, 810, 86, 62)
    c.fillStyle = '#ffe56b'
    dot(c, 810, 86, 38)

    // Soft storybook clouds
    c.fillStyle = 'rgba(255, 255, 255, 0.9)'
    var clouds = [[140, 82, 1], [430, 64, 0.85], [660, 108, 0.72]]
    for (var i = 0; i < clouds.length; i++) {
      var cx = clouds[i][0]
      var cy = clouds[i][1]
      var s = clouds[i][2]
      dot(c, cx, cy, 26 * s)
      dot(c, cx - 24 * s, cy + 8 * s, 20 * s)
      dot(c, cx + 26 * s, cy + 8 * s, 21 * s)
      c.fillRect(cx - 26 * s, cy + 8 * s, 52 * s, 20 * s)
    }

    // Distant lagoon islands with gentle tropical palm silhouettes
    c.fillStyle = '#4aa87c'
    c.beginPath()
    c.moveTo(0, 340)
    c.quadraticCurveTo(130, 272, 270, 340)
    c.quadraticCurveTo(470, 294, 620, 340)
    c.quadraticCurveTo(790, 265, 960, 340)
    c.lineTo(960, 360)
    c.lineTo(0, 360)
    c.closePath()
    c.fill()
    // Little silhouetted palms on the distant hills
    var palms = [[126, 296, 0.9], [164, 304, 0.7], [818, 290, 1], [856, 300, 0.75]]
    for (var p = 0; p < palms.length; p++) {
      var px = palms[p][0]
      var py = palms[p][1]
      var ps = palms[p][2]
      c.strokeStyle = '#33835e'
      c.lineWidth = 4 * ps
      c.lineCap = 'round'
      c.beginPath()
      c.moveTo(px, py + 24 * ps)
      c.quadraticCurveTo(px - 4 * ps, py + 8 * ps, px + 2 * ps, py - 12 * ps)
      c.stroke()
      c.fillStyle = '#33835e'
      for (var f = 0; f < 5; f++) {
        var ang = -Math.PI * 0.95 + f * 0.52
        c.beginPath()
        c.ellipse(px + 2 * ps + Math.cos(ang) * 10 * ps, py - 12 * ps + Math.sin(ang) * 7 * ps, 11 * ps, 3.5 * ps, ang, 0, Math.PI * 2)
        c.fill()
      }
    }

    // Distant turquoise ocean band
    c.fillStyle = '#1896d4'
    c.fillRect(0, 336, WIDTH, HEIGHT - 336)
    c.fillStyle = '#38bce8'
    c.fillRect(0, 336, WIDTH, 34)
    // Gentle horizon sparkles
    c.fillStyle = 'rgba(255, 255, 255, 0.35)'
    for (var sx = 40; sx < WIDTH; sx += 110) {
      c.fillRect(sx, 350, 44, 4)
      c.fillRect(sx + 52, 366, 28, 3)
    }
    return canvas
  }

  // Sleeping crab obstacle (76x54, base at y = 48).
  function buildCrab() {
    var canvas = newCanvas(76, 54)
    var c = canvas.getContext('2d')
    c.translate(38, 34)
    c.lineCap = c.lineJoin = 'round'
    // White halo
    c.fillStyle = '#ffffff'
    oval(c, 0, 0, 31, 19)
    c.fill()
    // Tucked claws & legs
    c.strokeStyle = INK
    c.lineWidth = 6
    line(c, [-24, 6, -32, 13])
    line(c, [-14, 10, -20, 15])
    line(c, [24, 6, 32, 13])
    line(c, [14, 10, 20, 15])
    // Shell body
    oval(c, 0, 2, 26, 15)
    c.fillStyle = '#f2573f'
    c.fill()
    c.lineWidth = 4.5
    c.strokeStyle = INK
    c.stroke()
    // Warm highlight spot
    c.fillStyle = '#ff967d'
    oval(c, -6, -4, 9, 4.5)
    c.fill()
    // Closed peaceful eyes (sleeping!)
    c.lineWidth = 3
    c.strokeStyle = INK
    c.beginPath()
    c.arc(-8, 1, 4.5, 0.15, Math.PI - 0.15)
    c.stroke()
    c.beginPath()
    c.arc(8, 1, 4.5, 0.15, Math.PI - 0.15)
    c.stroke()
    // Little Zzz
    c.font = '900 13px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.fillStyle = '#ffffff'
    c.strokeStyle = INK
    c.lineWidth = 3.5
    c.strokeText('z', 18, -14)
    c.fillText('z', 18, -14)
    return canvas
  }

  // Driftwood log obstacle (62x66, base at y = 60).
  function buildWood() {
    var canvas = newCanvas(62, 66)
    var c = canvas.getContext('2d')
    c.translate(31, 58)
    c.lineCap = c.lineJoin = 'round'
    // White halo
    c.fillStyle = '#ffffff'
    c.fillRect(-21, -51, 42, 52)
    // Main sturdy log upright/angled
    c.beginPath()
    c.moveTo(-16, 0)
    c.lineTo(-14, -44)
    c.quadraticCurveTo(0, -52, 14, -44)
    c.lineTo(18, 0)
    c.closePath()
    c.fillStyle = '#a46434'
    c.fill()
    c.lineWidth = 4.5
    c.strokeStyle = INK
    c.stroke()
    // Wood grain lines
    c.lineWidth = 2.5
    c.strokeStyle = '#6f3e1b'
    line(c, [-6, -38, -7, -6])
    line(c, [5, -34, 7, -8])
    // Knot ring
    c.fillStyle = '#e3b27d'
    oval(c, 0, -44, 13, 5)
    c.fill()
    c.lineWidth = 3.5
    c.strokeStyle = INK
    c.stroke()
    // Cute green beach sprout on side
    c.fillStyle = '#43c667'
    c.beginPath()
    c.moveTo(14, -24)
    c.quadraticCurveTo(28, -36, 26, -18)
    c.quadraticCurveTo(20, -14, 14, -24)
    c.fill()
    c.lineWidth = 3
    c.strokeStyle = INK
    c.stroke()
    return canvas
  }

  // Rolling curling ocean wave obstacle (84x64, base at y = 58).
  function buildWave() {
    var canvas = newCanvas(84, 64)
    var c = canvas.getContext('2d')
    c.translate(42, 56)
    c.lineCap = c.lineJoin = 'round'
    // Outer white foam silhouette
    c.beginPath()
    c.moveTo(-34, 0)
    c.quadraticCurveTo(-24, -48, 8, -46)
    c.quadraticCurveTo(32, -44, 34, 0)
    c.closePath()
    c.fillStyle = '#ffffff'
    c.fill()
    // Deep wave body curling left
    c.beginPath()
    c.moveTo(-30, 0)
    c.bezierCurveTo(-26, -30, -14, -44, 8, -42)
    c.bezierCurveTo(24, -40, 30, -20, 30, 0)
    c.closePath()
    c.fillStyle = '#0e78d4'
    c.fill()
    c.lineWidth = 4.5
    c.strokeStyle = INK
    c.stroke()
    // Bright turquoise curl crest
    c.beginPath()
    c.moveTo(-26, -12)
    c.quadraticCurveTo(-18, -38, 6, -36)
    c.quadraticCurveTo(-8, -24, -6, -10)
    c.closePath()
    c.fillStyle = '#5ee6ff'
    c.fill()
    // Frothy white foam beads along leading curl
    c.fillStyle = '#ffffff'
    dot(c, -22, -24, 6)
    dot(c, -13, -34, 6.5)
    dot(c, -2, -37, 5)
    c.strokeStyle = INK
    c.lineWidth = 3
    c.beginPath()
    c.arc(-22, -24, 6, Math.PI * 0.5, Math.PI * 1.6)
    c.stroke()
    return canvas
  }

  // Bouncing jellyfish (72x76, centered at 36, 36).
  function buildJelly() {
    var canvas = newCanvas(72, 76)
    var c = canvas.getContext('2d')
    c.translate(36, 34)
    c.lineCap = c.lineJoin = 'round'
    // Soft glow ring
    c.fillStyle = 'rgba(255, 255, 255, 0.7)'
    dot(c, 0, -2, 30)
    // Wiggly tentacles
    c.strokeStyle = '#d454c4'
    c.lineWidth = 4
    line(c, [-12, 8, -15, 22, -10, 32])
    line(c, [0, 10, 3, 24, -2, 34])
    line(c, [12, 8, 15, 22, 10, 32])
    // Bouncy dome
    c.beginPath()
    c.arc(0, 6, 24, Math.PI, 0)
    c.quadraticCurveTo(14, 14, 0, 10)
    c.quadraticCurveTo(-14, 14, -24, 6)
    c.closePath()
    c.fillStyle = '#ff8ae2'
    c.fill()
    c.lineWidth = 4.5
    c.strokeStyle = INK
    c.stroke()
    // Highlight spots + upward bounce chevron so kids know it bounces you UP!
    c.fillStyle = '#ffffff'
    dot(c, -10, -8, 4.5)
    dot(c, 10, -8, 4.5)
    c.strokeStyle = '#ffffff'
    c.lineWidth = 3.5
    line(c, [-7, 1, 0, -6, 7, 1])
    return canvas
  }

  function buildShell() {
    var canvas = newCanvas(44, 44)
    var c = canvas.getContext('2d')
    c.translate(22, 22)
    drawShell(c, 1)
    return canvas
  }

  function buildFinish() {
    var canvas = newCanvas(110, 210)
    var c = canvas.getContext('2d')
    c.lineCap = c.lineJoin = 'round'
    // Two bamboo poles
    c.fillStyle = '#d99a44'
    c.strokeStyle = INK
    c.lineWidth = 4.5
    c.fillRect(14, 30, 14, 174)
    c.strokeRect(14, 30, 14, 174)
    c.fillRect(82, 30, 14, 174)
    c.strokeRect(82, 30, 14, 174)
    // Checkered / tropical banner arch
    c.fillStyle = '#ffd13b'
    c.fillRect(8, 16, 94, 28)
    c.strokeRect(8, 16, 94, 28)
    c.fillStyle = '#ee2f48'
    for (var x = 14; x < 92; x += 22) c.fillRect(x, 19, 11, 22)
    return canvas
  }

  // Pre-baked sparkling water strip (1004 x 124) — copied once per frame instead of 24 arcs!
  function buildWaterStrip() {
    var canvas = newCanvas(WIDTH + 44, HEIGHT - GROUND_Y)
    var c = canvas.getContext('2d')
    c.fillStyle = '#0c5eb0'
    c.fillRect(0, 0, canvas.width, canvas.height)
    c.fillStyle = '#2095e0'
    c.fillRect(0, 4, canvas.width, 26)
    c.fillStyle = '#8ef0ff'
    for (var wx = 0; wx < canvas.width + 44; wx += 44) {
      c.beginPath()
      c.arc(wx, 16, 13, Math.PI, 0)
      c.fill()
    }
    return canvas
  }

  // Pre-baked seamless 396 px coral reef floor tile (all 3 coral/sea-fan/pebble variants baked once!).
  var REEF_TILE_W = 396
  var REEF_TILE_H = HEIGHT - GROUND_Y + 14
  function buildReefTile() {
    var canvas = newCanvas(REEF_TILE_W, REEF_TILE_H)
    var c = canvas.getContext('2d')
    // Lower sandstone & deeper cliff
    c.fillStyle = '#c97b4b'
    c.fillRect(0, 40, REEF_TILE_W, REEF_TILE_H - 40)
    c.fillStyle = '#b5673b'
    c.fillRect(0, 82, REEF_TILE_W, REEF_TILE_H - 82)
    // Variant 0 (x=66): coral pink reef cluster
    c.fillStyle = '#f07184'
    dot(c, 66, 76, 13)
    dot(c, 53, 82, 9)
    dot(c, 78, 83, 10)
    c.fillStyle = '#ff9cab'
    dot(c, 63, 72, 5)
    // Variant 1 (x=198): turquoise sea-fan tuft
    c.fillStyle = '#38b5a0'
    dot(c, 198, 78, 11)
    dot(c, 209, 82, 8)
    c.fillStyle = '#7ce6d2'
    dot(c, 196, 74, 4.5)
    // Variant 2 (x=330): warm sand stones
    c.fillStyle = '#e3b27d'
    oval(c, 330, 74, 15, 8)
    c.fill()
    oval(c, 348, 84, 9, 5)
    c.fill()
    // 3 subtle depth sand strips for back/mid/front lanes
    c.fillStyle = '#efd39a'
    c.fillRect(0, 0, REEF_TILE_W, 14)
    c.fillStyle = '#f6e2b3'
    c.fillRect(0, 14, REEF_TILE_W, 14)
    c.fillStyle = '#faeac5'
    c.fillRect(0, 28, REEF_TILE_W, 14)
    // Top dark storybook outline & track rim
    c.fillStyle = INK
    c.fillRect(0, 0, REEF_TILE_W, 4)
    c.fillStyle = 'rgba(26, 35, 50, 0.16)'
    c.fillRect(0, 40, REEF_TILE_W, 3)
    return canvas
  }

  function buildCliffEdge() {
    var canvas = newCanvas(5, REEF_TILE_H)
    var c = canvas.getContext('2d')
    c.fillStyle = INK
    c.fillRect(0, 0, 5, REEF_TILE_H)
    return canvas
  }

  function buildShadow(slot) {
    var canvas = newCanvas(64, 24)
    var c = canvas.getContext('2d')
    c.globalAlpha = 0.55
    c.fillStyle = PAINTS[slot % PAINTS.length].colour
    oval(c, 32, 12, 24, 6.5)
    c.fill()
    c.globalAlpha = 0.85
    c.lineWidth = 2
    c.strokeStyle = INK
    c.stroke()
    return canvas
  }

  function buildArrow(slot) {
    var canvas = newCanvas(20, 14)
    var c = canvas.getContext('2d')
    c.beginPath()
    c.moveTo(3, 2)
    c.lineTo(17, 2)
    c.lineTo(10, 11)
    c.closePath()
    c.fillStyle = PAINTS[slot % PAINTS.length].colour
    c.fill()
    c.lineWidth = 2.5
    c.strokeStyle = INK
    c.stroke()
    return canvas
  }

  function buildHearts(hearts) {
    var canvas = newCanvas(56, 24)
    var c = canvas.getContext('2d')
    c.fillStyle = 'rgba(26, 35, 50, 0.72)'
    oval(c, 28, 12, 24, 9.5)
    c.fill()
    for (var h = 0; h < 3; h++) {
      var hx = 15 + h * 13
      c.fillStyle = h < hearts ? '#ff3d57' : 'rgba(255, 255, 255, 0.28)'
      c.strokeStyle = '#ffffff'
      c.lineWidth = 2
      c.beginPath()
      c.arc(hx, 12, 4.8, 0, Math.PI * 2)
      c.fill()
      c.stroke()
    }
    return canvas
  }

  function buildFlutterRing() {
    var canvas = newCanvas(80, 80)
    var c = canvas.getContext('2d')
    c.strokeStyle = '#ffffff'
    c.lineWidth = 4
    c.beginPath()
    c.arc(40, 40, 34, 0, Math.PI * 2)
    c.stroke()
    return canvas
  }

  function buildJellyBurst() {
    var canvas = newCanvas(120, 120)
    var c = canvas.getContext('2d')
    c.strokeStyle = '#ff8ae2'
    c.lineWidth = 6
    c.beginPath()
    c.arc(60, 60, 52, 0, Math.PI * 2)
    c.stroke()
    return canvas
  }

  function buildStarDot(colour) {
    var canvas = newCanvas(16, 16)
    var c = canvas.getContext('2d')
    c.fillStyle = colour
    dot(c, 8, 8, 6)
    return canvas
  }

  function buildPlusOne() {
    var canvas = newCanvas(52, 34)
    var c = canvas.getContext('2d')
    c.font = '900 24px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 4
    c.strokeStyle = INK
    c.strokeText('+1', 26, 17)
    c.fillStyle = '#ffd13b'
    c.fillText('+1', 26, 17)
    return canvas
  }

  function buildBotTag() {
    var canvas = newCanvas(96, 22)
    canvas.setAttribute('data-label', 'Computer')
    var c = canvas.getContext('2d')
    c.fillStyle = 'rgba(26, 35, 50, 0.88)'
    c.beginPath()
    c.moveTo(11, 1)
    c.arcTo(95, 1, 95, 21, 10)
    c.arcTo(95, 21, 1, 21, 10)
    c.arcTo(1, 21, 1, 1, 10)
    c.arcTo(1, 1, 95, 1, 10)
    c.closePath()
    c.fill()
    c.lineWidth = 2
    c.strokeStyle = '#ffd13b'
    c.stroke()
    c.font = '800 13px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillStyle = '#ffffff'
    c.fillText('Computer', 48, 11.5)
    return canvas
  }

  function buildPip(slot, onTurtle) {
    var canvas = newCanvas(28, 28)
    var c = canvas.getContext('2d')
    c.fillStyle = PAINTS[slot % PAINTS.length].colour
    c.strokeStyle = onTurtle ? '#43c667' : '#ffffff'
    c.lineWidth = 3
    c.beginPath()
    c.arc(14, 14, onTurtle ? 8.5 : 10.5, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    return canvas
  }

  function playerOf(i) {
    if (!view || !view.runners[i]) return null
    for (var n = 0; n < view.players.length; n++) {
      if (view.players[n].id === view.runners[i].id) return view.players[n]
    }
    return null
  }

  // The name beside the rounds won, or nothing: whoever played alone against the computer can have left since.
  function soloName() {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.solo) return ctx.name(view.players[n])
    return ''
  }

  function nameOf(i) {
    var player = playerOf(i)
    if (player) return ctx.name(player)
    if (view.runners[i].name) return view.runners[i].name
    if (view.runners[i].id !== null) return ''
    var bots = 0
    for (var n = 0; n < i; n++) if (view.runners[n].id === null) bots++
    return BOT_NAMES[bots % BOT_NAMES.length]
  }

  function avatarOf(i) {
    if (view.runners[i].id !== null) return avatars[view.runners[i].id] || ''
    // Give each computer player an unused animal avatar so they look just like everyone else!
    var used = {}
    var n
    for (n = 0; n < view.players.length; n++) used[view.players[n].avatar] = true
    var botIdx = 0
    for (n = 0; n < i; n++) if (view.runners[n].id === null) botIdx++
    var pick = BOT_AVATARS[botIdx % BOT_AVATARS.length]
    if (!used[pick]) return pick
    for (n = 0; n < BOT_AVATARS.length; n++) if (!used[BOT_AVATARS[n]]) return BOT_AVATARS[n]
    return pick
  }

  function faceOf(avatar) {
    var img = pictures[avatar]
    return img && img.tagName === 'IMG' && img.complete && img.naturalWidth ? img : null
  }

  function loadFace(avatar) {
    var img = ctx.art(avatar)
    pictures[avatar] = img
    img.onload = function () {
      if (!view) return
      makeSprites()
      if (cover.hidden) return
      var places = cover.querySelectorAll('.reef-portrait')
      for (var i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-runner')))
    }
  }

  function spriteOf(i, stride, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var slot = view.runners[i].slot
    c.translate(size / 2, size * 0.56)
    c.scale(size / SPRITE, size / SPRITE)
    drawRunner(c, slot, faceOf(avatarOf(i)), stride, paints[slot])
    return canvas
  }

  function turtleSpriteOf(i, swim) {
    var canvas = newCanvas(SPRITE, SPRITE)
    var c = canvas.getContext('2d')
    var slot = view.runners[i].slot
    c.translate(SPRITE / 2, SPRITE * 0.58)
    drawTurtle(c, slot, faceOf(avatarOf(i)), swim, paints[slot])
    return canvas
  }

  function makeSprites() {
    var key = []
    var i
    for (i = 0; i < view.runners.length; i++) {
      var player = playerOf(i)
      if (player) avatars[player.id] = player.avatar
      var avatar = avatarOf(i)
      if (avatar && !pictures[avatar]) loadFace(avatar)
      key.push(view.runners[i].slot + avatar + (faceOf(avatar) ? 1 : 0) + nameOf(i))
    }
    if (key.join() === spritesKey) return
    spritesKey = key.join()
    sprites = []
    turtles = []
    names = []
    for (i = 0; i < view.runners.length; i++) {
      sprites.push([spriteOf(i, 1, SPRITE), spriteOf(i, -1, SPRITE), spriteOf(i, 2, SPRITE)])
      turtles.push([turtleSpriteOf(i, false), turtleSpriteOf(i, true)])
      names.push(wordsOf(shorten(nameOf(i)), 22, 220, 38))
    }
  }

  function shorten(name) {
    return name.length > 12 ? name.slice(0, 11) + '…' : name
  }

  function wordsOf(text, high, width, height) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    var maxW = width - 76
    c.font = '900 ' + high + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = high < 50 ? 6 : 12
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2, maxW)
    c.fillStyle = '#ffffff'
    c.fillText(text, width / 2, height / 2, maxW)
    return canvas
  }

  function update(next) {
    var before = view
    view = next
    makeSprites()
    if (!before || before.stageNumber !== view.stageNumber) {
      if (view.step === 'play') {
        clearRound()
        clockEl.textContent = ''
        clearCover()
      }
      if (view.step !== 'play') {
        clockEl.className = 'reef-clock'
        clockEl.textContent = ''
        shout('')
      }
      if (view.step === 'count') ctx.sound('win')
    }
    if (view.step === 'ready') showReady()
    if (view.step === 'count') showResults()
    stage.parentNode.className = stage.parentNode.className.replace(/ is-\w+/g, '') + ' is-' + view.step
  }

  function clearCover() {
    for (var i = 0; i < timers.length; i++) clearTimeout(timers[i])
    timers = []
    if (demo) cancelAnimationFrame(demo)
    demo = null
    cover.hidden = true
    cover.textContent = ''
    coverKind = null
  }

  function openCover(kind) {
    if (coverKind === kind) return false
    clearCover()
    coverKind = kind
    cover.className = 'reef-cover is-' + kind.split(' ')[0]
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(180, 180)
    canvas.className = 'reef-portrait'
    canvas.setAttribute('data-runner', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!view || !view.runners[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 180, 180)
    c.drawImage(spriteOf(i, 0, 180), 0, 0)
  }

  function isWide(node) {
    return node.scrollWidth > node.clientWidth
  }

  function fitNames(row) {
    var all = row.querySelectorAll('.reef-name')
    for (var i = 0; i < all.length; i++) {
      if (!isWide(all[i])) continue
      var size = parseFloat(getComputedStyle(all[i]).fontSize) / window.innerWidth * 100
      while (isWide(all[i]) && size > SMALLEST_NAME) {
        size = Math.max(SMALLEST_NAME, size - 0.05)
        all[i].style.fontSize = size + 'vw'
      }
      if (!isWide(all[i])) continue
      all[i].style.fontSize = ''
      all[i].className += ' is-two-lines'
      row.className = row.className.replace(' has-two-lines', '') + ' has-two-lines'
    }
  }

  function showReady() {
    var who = []
    var i
    for (i = 0; i < view.runners.length; i++) who.push(view.runners[i].slot + nameOf(i) + (view.runners[i].bot ? 'B' : ''))
    if (!openCover('ready ' + who.join())) return
    cover.appendChild(ctx.el('div', 'reef-goal', GOAL))
    cover.appendChild(ctx.el('div', 'reef-subgoal', FINISH_RULE))
    var picture = newCanvas(860, 286)
    picture.className = 'reef-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Tap the phone to jump over reef hazards, hold to jump higher, tap again in the air to flutter')
    cover.appendChild(picture)

    var row = ctx.el('div', 'reef-lineup')
    for (i = 0; i < view.runners.length; i++) {
      var card = ctx.el('div', 'reef-who')
      card.appendChild(portrait(i))
      card.appendChild(ctx.el('div', 'reef-name', nameOf(i)))
      if (view.runners[i].bot) card.appendChild(ctx.el('div', 'reef-bot-tag', 'Computer'))
      row.appendChild(card)
    }
    cover.appendChild(row)
    fitNames(row)
    playDemo(picture)
  }

  // Animated how-to demo on the TV: whole-phone tap -> runner jumps over sleeping crab & flutters for a shell!
  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var slot = view.runners[0] ? view.runners[0].slot : 0
    var began = performance.now()
    var CYCLE = 3.2

    function roundBox(x, y, w, h, r, colour) {
      c.beginPath()
      c.moveTo(x + r, y)
      c.arcTo(x + w, y, x + w, y + h, r)
      c.arcTo(x + w, y + h, x, y + h, r)
      c.arcTo(x, y + h, x, y, r)
      c.arcTo(x, y, x + w, y, r)
      c.closePath()
      c.fillStyle = colour
      c.fill()
    }

    function paintDemo(t) {
      c.clearRect(0, 0, 860, 286)
      // Phone on the left showing whole-screen TAP!
      var tap1 = t >= 0.65 && t <= 1.25
      var tap2 = t >= 1.55 && t <= 1.9
      var down = tap1 || tap2
      roundBox(40, 8, 174, 270, 26, '#ffffff')
      roundBox(50, 18, 154, 250, 18, down ? PAINTS[slot].colour : PAINTS[slot].deep)
      if (down) {
        c.strokeStyle = 'rgba(255,255,255,0.65)'
        c.lineWidth = 6
        c.beginPath()
        c.arc(127, 146, 52, 0, Math.PI * 2)
        c.stroke()
      }
      c.font = '900 32px "Helvetica Neue", Helvetica, Arial, sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = '#ffffff'
      c.fillText(tap2 ? 'FLUTTER!' : 'TAP!', 127, 88)
      // Thumb tapping phone
      c.save()
      c.translate(127, down ? 168 : 196)
      c.rotate(-0.28)
      roundBox(-18, -20, 36, 134, 18, INK)
      roundBox(-14, -16, 28, 126, 14, '#f2c58d')
      roundBox(-8, -11, 16, 20, 7, '#fff6e5')
      c.restore()

      // Mini reef scene on the right
      c.save()
      roundBox(278, 8, 548, 270, 22, '#6ed0ff')
      c.clip()
      c.fillStyle = '#1896d4'
      c.fillRect(278, 198, 548, 84)
      // Reef shelf with a gap
      var shift = (t / CYCLE) * 520
      var reefY = 222
      c.fillStyle = '#f6e2b3'
      c.fillRect(278, reefY, 548, 60)
      c.fillStyle = '#1474c4'
      var crabX = 760 - shift
      // Sleeping crab + shell above it
      c.drawImage(crabSpr, crabX - 38, reefY - 48)
      c.drawImage(shellSpr, crabX - 22, reefY - 142)

      // Runner arc: jump at t=0.65, flutter lift at t=1.55
      var jumpH = 0
      if (t >= 0.65 && t < 1.55) {
        var u = (t - 0.65) / 0.9
        jumpH = Math.sin(u * Math.PI) * 102
      } else if (t >= 1.55 && t < 2.3) {
        var v = (t - 1.55) / 0.75
        jumpH = Math.sin(v * Math.PI) * 68 + (1 - v) * 24
      }
      var rx = 415
      var ry = reefY - 44 - jumpH
      if (tap2) {
        c.strokeStyle = '#ffffff'
        c.lineWidth = 4
        c.beginPath()
        c.arc(rx, ry + 18, 34, 0, Math.PI * 2)
        c.stroke()
      }
      var pose = jumpH > 4 ? 2 : Math.floor(t * 10) % 2
      if (sprites[0]) c.drawImage(sprites[0][pose], rx - 52, ry - 52, 104, 104)
      c.restore()
    }

    function loop(now) {
      paintDemo((Math.max(0, now - began) / 1000) % CYCLE)
      demo = requestAnimationFrame(loop)
    }
    if (still) paintDemo(1.1)
    else demo = requestAnimationFrame(loop)
  }

  function ordinal(n) {
    if (n === 1) return '1st'
    if (n === 2) return '2nd'
    if (n === 3) return '3rd'
    return n + 'th'
  }

  function showResults() {
    if (!openCover('results ' + view.stageNumber)) return
    var heading = view.double ? 'Final run results!' : 'Run ' + view.round + ' results'
    cover.appendChild(ctx.el('div', 'reef-res-title', heading))

    var row = ctx.el('div', 'reef-cards')
    var topScore = 0
    var i
    for (i = 0; i < view.players.length; i++) topScore = Math.max(topScore, view.players[i].score)

    // Order cards by place (1st first), computers included with "Computer" tag.
    var order = []
    for (i = 0; i < view.runners.length; i++) {
      if (!nameOf(i)) continue
      order.push(i)
    }
    order.sort(function (a, b) {
      var ra = view.results[a]
      var rb = view.results[b]
      var pa = ra && ra.place !== null ? ra.place : 99
      var pb = rb && rb.place !== null ? rb.place : 99
      if (pa !== pb) return pa - pb
      return (rb ? rb.shells : 0) - (ra ? ra.shells : 0)
    })

    for (var k = 0; k < order.length; k++) {
      i = order[k]
      var res = view.results[i] || { place: null, shells: 0, turtle: false, points: 0 }
      var runner = view.runners[i]
      var player = playerOf(i)
      var card = ctx.el('div', res.place === 1 ? 'reef-card is-first' : 'reef-card')
      var placeText = res.place === null ? 'Away' : ordinal(res.place)
      card.appendChild(ctx.el('div', 'reef-place', placeText))
      card.appendChild(portrait(i))
      card.appendChild(ctx.el('div', 'reef-name', nameOf(i)))
      if (runner.bot) card.appendChild(ctx.el('div', 'reef-bot-tag', 'Computer'))
      else if (res.turtle) card.appendChild(ctx.el('div', 'reef-turtle-tag', 'Turtle rider'))
      else card.appendChild(ctx.el('div', 'reef-tag-gap', ''))

      var shellsText = res.shells + (res.shells === 1 ? ' shell' : ' shells')
      card.appendChild(ctx.el('div', 'reef-shells', shellsText))

      if (player) {
        var pts = view.points[player.id] || 0
        card.appendChild(ctx.el('div', 'reef-points', '+' + pts))
        if (view.round > 1) {
          var wins = view.double && !view.against && topScore > 0 && player.score === topScore
          var total = ctx.el('div', wins ? 'reef-total is-top' : 'reef-total', wins ? 'Wins: ' + topScore : player.score + ' in all')
          card.appendChild(total)
        }
      } else {
        card.appendChild(ctx.el('div', 'reef-points is-bot', ''))
      }
      row.appendChild(card)
    }
    cover.appendChild(row)
    if (view.against && soloName()) {
      cover.appendChild(ctx.el('div', 'reef-rounds', soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1]))
    }
    fitNames(row)
  }

  // --- Live round ---

  function scene(all) {
    course = all
  }

  function frame(numbers) {
    var i
    var picks = numbers[2]
    var now = performance.now()
    for (i = 0; i < picks.length; i += 2) {
      var sIdx = picks[i]
      var rIdx = picks[i + 1]
      collectedMap[sIdx + ':' + rIdx] = true
      var at = rIdx * RUNNER_FIELDS
      pops.push({ x: numbers[1][at], y: numbers[1][at + 1] - 42, slot: view.runners[rIdx].slot, at: now })
    }
    var evs = numbers[3]
    for (i = 0; i < evs.length; i += 2) {
      var kind = evs[i]
      var who = evs[i + 1]
      var pos = who * RUNNER_FIELDS
      effects.push({ kind: kind, x: numbers[1][pos], y: numbers[1][pos + 1], slot: view.runners[who] ? view.runners[who].slot : 0, at: now })
      if (kind === 0) ctx.sound('pop')
      else if (kind === 1) ctx.sound('dash')
      else if (kind === 2) ctx.sound('good')
      else if (kind === 3) { tumbledAt[who] = now; ctx.sound('bump') }
      else if (kind === 4) { tumbledAt[who] = now; ctx.sound('splash') }
      else if (kind === 5) ctx.sound('pop')
      else if (kind === 6) ctx.sound('gold')
    }
  }

  function tellTime(next) {
    if (clock && clock[0] === next[0] && clock[1] === next[1]) return
    var before = clock
    clock = next
    var sec = next[1]
    clockEl.textContent = next[0] === 1 ? String(sec) : ''
    clockEl.className = next[0] === 1 && sec <= 5 ? 'reef-clock is-rush' : 'reef-clock'
    if (next[0] === 0) {
      shout(String(sec), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      shout('Finish!', 'is-word')
    } else if (before && before[0] === 0) {
      startedAt = performance.now()
      shout('Run!', 'is-word is-short')
      ctx.sound('go')
    } else if (next[0] === 1 && sec <= 5 && sec > 0) {
      ctx.sound('tick')
    }
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'reef-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  function draw(from, to, mix) {
    var now = performance.now()
    tellTime(from[0])
    var dist = from[0][2] + (to[0][2] - from[0][2]) * mix
    lastDist = dist

    g.drawImage(sky, 0, 0)
    if (course) {
      drawReefFloor(dist, now)
      drawFinishArch(dist)
      drawCourseItems(dist, now)
    }
    drawRunners(from[1], to[1], mix, now)
    drawEffects(now)
    drawProgressBar(dist, to[1], to[4])
  }

  // Draw the scrolling coral reef surface with unmistakable water gaps using pre-baked tiles (0 fills, 0 arcs per frame!).
  function drawReefFloor(dist, now) {
    var gaps = course.gaps
    var segments = []
    var start = -20
    var i
    for (i = 0; i < gaps.length; i += 2) {
      var gx = gaps[i] - dist
      var gw = gaps[i + 1]
      if (gx + gw < -20) continue
      if (gx > WIDTH + 20) break
      if (gx > start) segments.push([start, gx])
      start = Math.max(start, gx + gw)
    }
    if (start < WIDTH + 20) segments.push([start, WIDTH + 20])

    // Animated sparkling gap water copied from pre-baked strip
    var waveOff = still ? 0 : Math.floor((now / 45) % 44)
    g.drawImage(waterStrip, -waveOff, GROUND_Y + 6)

    // Copy each solid coral reef segment from the seamless pre-baked reefTile
    var floorTop = GROUND_Y - 14
    for (i = 0; i < segments.length; i++) {
      var left = Math.max(0, Math.floor(segments[i][0]))
      var right = Math.min(WIDTH, Math.ceil(segments[i][1]))
      var x = left
      while (x < right) {
        var worldX = dist + x
        var srcX = ((worldX % REEF_TILE_W) + REEF_TILE_W) % REEF_TILE_W
        var chunk = Math.min(right - x, REEF_TILE_W - srcX)
        if (chunk > 0) g.drawImage(reefTile, srcX, 0, chunk, REEF_TILE_H, x, floorTop, chunk, REEF_TILE_H)
        x += Math.max(1, chunk)
      }
      if (segments[i][0] > -10) g.drawImage(cliffEdgeSpr, Math.floor(segments[i][0]), floorTop)
      if (segments[i][1] < WIDTH + 10) g.drawImage(cliffEdgeSpr, Math.floor(segments[i][1]) - 5, floorTop)
    }
  }

  function drawFinishArch(dist) {
    var fx = course.finishX - dist
    if (fx < -120 || fx > WIDTH + 120) return
    g.drawImage(finishSpr, fx - 55, GROUND_Y - 196)
  }

  function drawCourseItems(dist, now) {
    var i, sx, sy
    // Bouncing jellyfish
    var jellies = course.jellies
    for (i = 0; i < jellies.length; i += 2) {
      sx = jellies[i] - dist
      if (sx < -60 || sx > WIDTH + 60) continue
      sy = jellies[i + 1] + (still ? 0 : Math.sin(now / 260 + i) * 5)
      g.drawImage(jellySpr, sx - 36, sy - 34)
    }

    // Hazards (crab, driftwood, rolling wave)
    var hazards = course.hazards
    var waveRatio = course.waveRatio || 0.28
    for (i = 0; i < hazards.length; i += 2) {
      var kind = hazards[i]
      var baseX = hazards[i + 1]
      var worldX = kind === 2 ? baseX - Math.max(0, dist - (baseX - 980)) * waveRatio : baseX
      sx = worldX - dist
      if (sx < -80 || sx > WIDTH + 80) continue
      if (kind === 0) g.drawImage(crabSpr, sx - 38, GROUND_Y - 46)
      else if (kind === 1) g.drawImage(woodSpr, sx - 31, GROUND_Y - 58)
      else {
        var bob = still ? 0 : Math.sin(now / 120 + i) * 2.5
        g.drawImage(waveSpr, sx - 42, GROUND_Y - 54 + bob)
      }
    }

    // Golden shells
    var shells = course.shells
    for (i = 0; i < shells.length; i += 2) {
      sx = shells[i] - dist
      if (sx < -40 || sx > WIDTH + 40) continue
      // Hide shell once all present runners have either collected or passed it!
      var needed = false
      for (var r = 0; r < view.runners.length; r++) {
        if (!collectedMap[(i / 2) + ':' + r]) {
          needed = true
          break
        }
      }
      if (!needed) continue
      sy = shells[i + 1] + (still ? 0 : Math.sin(now / 220 + i) * 4)
      g.drawImage(shellSpr, sx - 22, sy - 22)
    }
  }

  function laneOf(i) {
    if (course && course.lanes && course.lanes[i] !== undefined) return course.lanes[i]
    return i % 3
  }

  function drawRunners(from, to, mix, now) {
    var order = []
    var i
    for (i = 0; i < view.runners.length; i++) order.push(i)
    // Draw strictly back-to-front by depth lane (0=back, 1=middle, 2=front), turtle riders slightly behind active runners in their lane.
    order.sort(function (a, b) {
      var la = laneOf(a)
      var lb = laneOf(b)
      if (la !== lb) return la - lb
      var fa = to[a * RUNNER_FIELDS + 3] & 8
      var fb = to[b * RUNNER_FIELDS + 3] & 8
      if (fa !== fb) return fb - fa
      return to[a * RUNNER_FIELDS] - to[b * RUNNER_FIELDS]
    })

    var startNamed = clock[0] === 0 || (startedAt > 0 && now - startedAt < NAMES_MS)
    var k, at, x, y, flags, hearts, inAir, fluttering, invuln, onTurtle, gone, lane, laneY, scale, drawY, size, slot
    for (k = 0; k < order.length; k++) {
      i = order[k]
      at = i * RUNNER_FIELDS
      x = from[at] + (to[at] - from[at]) * mix
      y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
      flags = to[at + 3]
      hearts = to[at + 4]
      inAir = (flags & 1) !== 0
      fluttering = (flags & 2) !== 0
      invuln = (flags & 4) !== 0
      onTurtle = (flags & 8) !== 0
      gone = (flags & 16) !== 0
      lane = laneOf(i)
      laneY = LANE_Y[lane]
      scale = LANE_SCALE[lane]
      drawY = y + laneY
      size = SPRITE * scale
      slot = view.runners[i].slot % PAINTS.length

      // Pre-baked coloured ground shadow in each runner's own colour
      if (!gone && !onTurtle && y <= GROUND_Y + 6) {
        var shadowScale = Math.max(0.38, 1 - Math.max(0, GROUND_Y - y) / 210) * scale
        var sw = 64 * shadowScale
        var sh = 24 * shadowScale
        g.drawImage(shadowSprites[slot], x - sw / 2, GROUND_Y + laneY + 3 - sh / 2, sw, sh)
      }

      if (gone) g.globalAlpha = 0.35
      else if (invuln && !still && Math.floor(now / 70) % 2 === 0) g.globalAlpha = 0.52

      // Pre-baked flutter sparkle ring!
      if (fluttering && !gone) {
        var fw = 80 * scale
        g.drawImage(flutterSpr, x - fw / 2, drawY - 24 * scale - fw / 2, fw, fw)
      }

      var img
      if (onTurtle) {
        var swim = !still && Math.floor(now / 180 + i) % 2 === 1
        img = turtles[i] ? turtles[i][swim ? 1 : 0] : null
      } else {
        var pose = inAir ? 2 : (clock[0] === 1 && !still ? Math.floor(now / 95 + i) % 2 : 0)
        img = sprites[i] ? sprites[i][pose] : null
      }
      if (img) g.drawImage(img, x - size / 2, drawY - size * 0.88, size, size)
      g.globalAlpha = 1

      // Pre-baked heart pips above active runner once they've taken a tumble.
      if (!gone && !onTurtle && clock[0] === 1 && hearts > 0 && hearts < 3 && heartSprites[hearts]) {
        g.drawImage(heartSprites[hearts], x - 28, drawY - 82 * scale - 12)
      }
    }

    // Second pass: name + coloured arrow (plus "Computer" tag on bots!) for first 3 s of EVERY run (1-5) & 1 s after a tumble.
    for (k = 0; k < order.length; k++) {
      i = order[k]
      at = i * RUNNER_FIELDS
      if ((to[at + 3] & 16) !== 0 || !names[i]) continue
      var recentlyTumbled = tumbledAt[i] && (now - tumbledAt[i] < TUMBLE_NAME_MS)
      if (!startNamed && !recentlyTumbled) continue
      x = from[at] + (to[at] - from[at]) * mix
      y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
      lane = laneOf(i)
      laneY = LANE_Y[lane]
      scale = LANE_SCALE[lane]
      slot = view.runners[i].slot % PAINTS.length
      var baseY = (clock[0] === 0 ? GROUND_Y : y) + laneY
      var stagger = startNamed ? (lane === 0 ? 58 : lane === 1 ? 30 : 0) : 0
      var arrowY = Math.max(54, baseY - 92 * scale - stagger)
      var nameY = Math.max(24, arrowY - 34)
      g.drawImage(arrowSprites[slot], x - 10, arrowY - 2)
      g.drawImage(names[i], x - 110, nameY)
      if (view.runners[i].bot) g.drawImage(botTagSpr, x - 48, Math.max(2, nameY - 20))
    }
  }

  function drawEffects(now) {
    while (effects.length > 0 && now - effects[0].at > 420) effects.shift()
    var i
    for (i = 0; i < effects.length; i++) {
      var ef = effects[i]
      var t = (now - ef.at) / 420
      g.globalAlpha = 1 - t
      if (ef.kind === 2) {
        var r = 18 + t * 38
        g.drawImage(jellyBurstSpr, ef.x - r, ef.y - r, r * 2, r * 2)
      } else if (ef.kind === 3 || ef.kind === 4) {
        var star = ef.kind === 4 ? splashStarSpr : tumbleStarSpr
        var sz = Math.max(2, 16 * (1 - t))
        for (var n = 0; n < 6; n++) {
          var a = (n / 6) * Math.PI * 2
          g.drawImage(star, ef.x + Math.cos(a) * (18 + t * 34) - sz / 2, ef.y - 20 + Math.sin(a) * (18 + t * 34) - sz / 2, sz, sz)
        }
      }
    }
    while (pops.length > 0 && now - pops[0].at > 520) pops.shift()
    for (i = 0; i < pops.length; i++) {
      var pop = pops[i]
      var u = (now - pop.at) / 520
      g.globalAlpha = 1 - u
      g.drawImage(plusOneSpr, pop.x - 26, pop.y - 17 - (still ? 10 : u * 28))
    }
    g.globalAlpha = 1
  }

  // Top progress track showing how far the pack is to the finish flag.
  // Cached layout (0 DOM reads per frame) and redrawn ONLY when its visible key changes!
  function drawProgressBar(dist, runnersFlat, shellCounts) {
    var wide = barWide
    var waiting = clock && clock[0] === 0
    var frac = course && course.finishX > 0 ? Math.min(1, dist / course.finishX) : 0
    var key
    if (waiting) {
      key = wide + ':wait:' + (view.double ? 1 : 0)
    } else {
      var parts = [wide, Math.round(frac * 240)]
      for (var j = 0; j < view.runners.length; j++) {
        var fl = runnersFlat[j * RUNNER_FIELDS + 3]
        parts.push((fl & 24) + ',' + Math.round(runnersFlat[j * RUNNER_FIELDS] / 8))
      }
      key = parts.join('|')
    }
    if (key === lastBarKey) return
    lastBarKey = key

    var c = bar.getContext('2d')
    c.fillStyle = '#0c273b'
    c.fillRect(0, 0, wide, BAR_HIGH)

    if (waiting) {
      c.textBaseline = 'middle'
      c.textAlign = 'center'
      c.fillStyle = '#ffd13b'
      c.font = '800 32px "Helvetica Neue", Helvetica, Arial, sans-serif'
      c.fillText(view.double ? 'Last run: double points!' : GOAL, wide / 2, BAR_HIGH / 2 + 2)
      return
    }

    var pad = 28
    var trackW = Math.max(40, wide - pad * 2)
    // Reef progress track
    c.fillStyle = 'rgba(255, 255, 255, 0.16)'
    c.fillRect(pad, BAR_HIGH / 2 - 6, trackW, 12)
    c.fillStyle = '#ffd13b'
    c.fillRect(pad, BAR_HIGH / 2 - 6, trackW * frac, 12)

    // Finish flag at right end
    c.fillStyle = '#ffffff'
    c.fillRect(wide - pad - 4, 10, 4, BAR_HIGH - 20)
    c.fillStyle = '#ee2f48'
    c.fillRect(wide - pad, 10, 14, 12)

    // Pre-baked runner pips along progress line (0 arcs per redraw!)
    var xBase = pad + trackW * frac
    for (var i = 0; i < view.runners.length; i++) {
      var flags = runnersFlat[i * RUNNER_FIELDS + 3]
      if (flags & 16) continue
      var onTurtle = (flags & 8) !== 0
      var rx = runnersFlat[i * RUNNER_FIELDS]
      var rel = onTurtle ? -26 - (i % 3) * 8 : ((rx - 280) / 190) * 22
      var px = Math.max(pad + 10, Math.min(wide - pad - 10, xBase + rel))
      var py = BAR_HIGH / 2 + (onTurtle ? 8 : (i % 2 === 0 ? -5 : 5))
      var pip = onTurtle ? turtlePipSprites[view.runners[i].slot % PAINTS.length] : pipSprites[view.runners[i].slot % PAINTS.length]
      c.drawImage(pip, px - 14, py - 14)
    }
    void shellCounts
  }

  root.HafaGames.add('reef', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
