/* The TV's part of Beach Ball, in the style an old TV browser reads. It also makes the crab and headband pictures
 * for the phone: phone.js loads this file too and uses only HafaBallArt.
 *
 * What stands still (sand, walls, goals, the score) is on a canvas of its own and drawn again only when it changes.
 * Moving, at the very most: 8 crabs with a ring each, the ball, 8 short effects and CONFETTI pieces after a goal.
 */
(function (root) {
  'use strict'

  var CONFETTI = 24 // The one number that cuts the decoration. 0 is none.

  // --- Pictures: a crab in its team's colour, with its player's pattern, animal and ring ---

  var INK = '#1a2332'
  // Colour, headband, goal and wall: everything says the team twice.
  var TEAMS = [
    { name: 'Coral', colour: '#f2553d', deep: '#7c1f14', light: '#ffd9cf', floor: '#fbdcc0', band: 'a flower headband' },
    { name: 'Lagoon', colour: '#0c8fa8', deep: '#064452', light: '#c9f1f5', floor: '#dcead6', band: 'a leaf headband' }
  ]
  // The shared player colours and patterns (games/look).
  var PLAYERS = [
    { name: 'coral with dots', colour: '#c72646', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294f0', shape: 'waves' },
    { name: 'gold with stripes', colour: '#b58e00', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#7149f5', shape: 'diamonds' },
    { name: 'teal with zigzags', colour: '#007c70', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#f0489a', shape: 'rings' },
    { name: 'green with checks', colour: '#1fa65e', shape: 'checks' },
    { name: 'brown with bars', colour: '#ad6306', shape: 'bars' }
  ]
  var ART = 256
  var TILE = 40
  var SHELL = 0.65 // A crab's shell is this far down its picture.
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'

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

  function rounded(c, x, y, width, height, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arcTo(x + width, y, x + width, y + height, r)
    c.arcTo(x + width, y + height, x, y + height, r)
    c.arcTo(x, y + height, x, y, r)
    c.arcTo(x, y, x + width, y, r)
    c.closePath()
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

  function patternOf(c, colour, mark, shape) {
    var tile = newCanvas(TILE, TILE)
    var t = tile.getContext('2d')
    t.fillStyle = colour
    t.fillRect(0, 0, TILE, TILE)
    t.fillStyle = t.strokeStyle = mark
    t.lineWidth = 6
    SHAPES[shape](t)
    return c.createPattern(tile, 'repeat')
  }

  // The flat picture of a crab, all in one colour or pattern.
  function tinted(shape, size, style) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.scale(size / ART, size / ART)
    c.drawImage(shape, 0, 0, ART, ART)
    c.globalCompositeOperation = 'source-in'
    c.fillStyle = typeof style === 'string' ? style : style(c)
    c.fillRect(0, 0, ART, ART)
    return canvas
  }

  // On a head whose top is at 0, 0 and that is about 100 wide. Coral wears a round flower, lagoon two long leaves.
  function drawBand(c, team) {
    c.lineCap = c.lineJoin = 'round'
    c.beginPath()
    c.moveTo(-47, 30)
    c.quadraticCurveTo(0, 6, 47, 30)
    c.strokeStyle = INK
    c.lineWidth = 23
    c.stroke()
    c.strokeStyle = TEAMS[team].colour
    c.lineWidth = 14
    c.stroke()
    c.strokeStyle = '#ffffff'
    c.lineWidth = 3
    c.stroke()
    c.strokeStyle = INK
    c.lineWidth = 5
    var i
    if (team === 0) {
      for (i = 0; i < 5; i++) {
        var way = i / 5 * Math.PI * 2 - Math.PI / 2
        c.beginPath()
        c.arc(24 + Math.cos(way) * 15, 2 + Math.sin(way) * 15, 12, 0, Math.PI * 2)
        c.fillStyle = '#ffffff'
        c.stroke()
        c.fill()
      }
      c.fillStyle = TEAMS[0].colour
      dot(c, 24, 2, 12)
      c.fillStyle = '#ffd13b'
      dot(c, 24, 2, 6)
      return
    }
    for (i = -1; i < 2; i += 2) {
      c.save()
      c.translate(0, 16)
      c.rotate(i * 0.42)
      c.beginPath()
      c.moveTo(0, 0)
      c.quadraticCurveTo(-17, -28, 0, -56)
      c.quadraticCurveTo(17, -28, 0, 0)
      c.fillStyle = '#b8f26b'
      c.fill()
      c.stroke()
      c.restore()
    }
  }

  // `parts` is { shape, lines }. `face` is its animal. Without one it wears its band on its shell.
  function makeCrab(parts, slot, team, face, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var inside = Math.round(size * 0.86)
    c.translate((size - inside) / 2, size - inside)
    var edges = [['#ffffff', 12], [INK, 6]]
    for (var n = 0; n < edges.length; n++) {
      var flat = tinted(parts.shape, inside, edges[n][0])
      var far = edges[n][1] * inside / ART
      for (var i = 0; i < 12; i++) c.drawImage(flat, Math.cos(i / 6 * Math.PI) * far, Math.sin(i / 6 * Math.PI) * far)
    }
    c.drawImage(tinted(parts.shape, inside, function (t) {
      return patternOf(t, TEAMS[team].colour, 'rgba(255,255,255,0.42)', PLAYERS[slot].shape)
    }), 0, 0)
    c.scale(inside / ART, inside / ART)
    c.drawImage(parts.lines, 0, 0, ART, ART)
    if (face) c.drawImage(face, 60, 0, 136, 136)
    c.translate(128, face ? 14 : 104)
    if (!face) c.scale(1.12, 1.12)
    drawBand(c, team)
    return canvas
  }

  // A beach ball that has rolled `turned`, a list of nine numbers. Three coloured pieces on white.
  var PIECES = ['#ffc928', '#e8439a', '#3a8dff']
  var points = [] // Used again and again: this runs for every picture on the TV.
  function drawBall(c, x, y, r, turned) {
    c.fillStyle = '#ffffff'
    dot(c, x, y, r)
    var m = turned
    for (var k = 0; k < 3; k++) {
      var many = 0
      var seen = false
      for (var side = 0; side < 2; side++) {
        var along = (k * 2 + side) * Math.PI / 3
        for (var n = 0; n <= 8; n++) {
          var down = (side ? 8 - n : n) / 8 * Math.PI
          var px = Math.sin(down) * Math.cos(along)
          var py = Math.sin(down) * Math.sin(along)
          var pz = Math.cos(down)
          var vx = m[0] * px + m[1] * py + m[2] * pz
          var vy = m[3] * px + m[4] * py + m[5] * pz
          if (m[6] * px + m[7] * py + m[8] * pz < 0) {
            // Behind: on the rim.
            var far = Math.sqrt(vx * vx + vy * vy) || 1
            vx /= far
            vy /= far
          } else seen = true
          points[many++] = x + vx * r
          points[many++] = y + vy * r
        }
      }
      if (!seen) continue
      c.beginPath()
      c.moveTo(points[0], points[1])
      for (n = 2; n < many; n += 2) c.lineTo(points[n], points[n + 1])
      c.closePath()
      c.fillStyle = PIECES[k]
      c.fill()
    }
    var front = m[8] >= 0 ? 1 : -1
    c.fillStyle = '#ffffff'
    dot(c, x + m[2] * front * r * 0.94, y + m[5] * front * r * 0.94, r * 0.16)
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.strokeStyle = INK
    c.lineWidth = Math.max(3, r * 0.14)
    c.stroke()
    c.fillStyle = 'rgba(255,255,255,0.75)'
    dot(c, x - r * 0.36, y - r * 0.42, r * 0.17)
  }

  // Rolls the ball dx, dy. It changes `m` itself.
  function roll(m, dx, dy, r) {
    var far = Math.sqrt(dx * dx + dy * dy)
    if (far < 0.01) return m
    var ax = -dy / far
    var ay = dx / far
    var cos = Math.cos(far / r)
    var sin = Math.sin(far / r)
    var t = 1 - cos
    for (var col = 0; col < 3; col++) {
      var a = m[col]
      var b = m[col + 3]
      var c = m[col + 6]
      m[col] = (cos + ax * ax * t) * a + ax * ay * t * b + ay * sin * c
      m[col + 3] = ax * ay * t * a + (cos + ay * ay * t) * b - ax * sin * c
      m[col + 6] = -ay * sin * a + ax * sin * b + cos * c
    }
    return m
  }
  var FIRST_TURN = roll([1, 0, 0, 0, 1, 0, 0, 0, 1], 0.7, 1.1, 1)

  root.HafaBallArt = { TEAMS: TEAMS, PLAYERS: PLAYERS, makeCrab: makeCrab, drawBall: drawBall, FIRST_TURN: FIRST_TURN }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  // The same as in court.mjs and rules.mjs.
  var X = 480
  var Y = 304
  var WIDE = 396
  var HIGH = 206
  var CORNER = 100
  var DEEP = 46
  var FIELDS = 4
  var GOAL = 'Push the ball into their goal!'

  var SPRITE = 98
  var SMALLER = 88 // With seven or eight.
  var TOP = 66 // The score is above this, and the court below.
  var NAMES_MS = 1400
  var EFFECT_MS = 420
  var LUNGE_MS = 200
  var CLIP_FRAME_MS = 1000 / 30
  var BEFORE = 57 // Just under two seconds of the play that led to the goal.
  var AFTER = 18 // The last 600 ms are after the ball was in.

  var ctx, still, view, g, ground, art, faces, avatars, sprites, made, late, names, tags
  var stage, cover, coverKey, shoutEl, moving, standing
  var clock, playedAt, effects, kicks, hops, groundKey, ballR, turned, rolledTo, tickedAt, goalAt, scored
  var seen, clip, leftNow, walls, clockFace, clockKey, demoTurn

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    stage = ctx.el('div', 'ball-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'ball-cover')
    cover.hidden = true
    stage.appendChild(cover)
    ground = newCanvas(960, 540).getContext('2d')
    walls = [patternOf(ground, TEAMS[0].colour, 'rgba(255,255,255,0.7)', 'dots'), patternOf(ground, TEAMS[1].colour, 'rgba(255,255,255,0.7)', 'stripes')]
    clockFace = newCanvas(124, 56).getContext('2d')
    clockKey = null
    demoTurn = []
    avatars = {} // By player.
    faces = {}
    sprites = []
    names = []
    made = 0 // How many crabs were made so far.
    late = false
    coverKey = null
    shoutEl = null
    moving = null
    standing = null
    view = null
    ballR = 27
    leftNow = 0
    clip = null
    art = { shape: load('art/crab.svg'), lines: load('art/crab-lines.svg') }
    clearRound()
  }

  function unmount() {
    closeCover()
  }

  // Also when it doesn't come: nobody waits for it then.
  function load(path) {
    var img = ctx.art(path)
    img.onload = img.onerror = arrived
    return img
  }

  function arrived() {
    if (view) makeSprites()
  }

  function ready(img) {
    return img && img.complete && img.naturalWidth ? img : null
  }

  function clearRound() {
    clock = null
    playedAt = 0
    effects = []
    kicks = []
    hops = []
    groundKey = null
    turned = FIRST_TURN.slice()
    rolledTo = null
    tickedAt = 0
    goalAt = 0
    scored = -1
    seen = []
  }

  function playerOf(i) {
    if (view.crabs[i].id === null) return null
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.crabs[i].id) return view.players[n]
    return null // They left.
  }

  // A computer crab has no player, and a name from the rules.
  function isRival(i) {
    return view.crabs[i].id === null
  }

  function isHere(i) {
    return isRival(i) || playerOf(i) !== null
  }

  function keyOf(i) {
    return isRival(i) ? 'rival' + view.crabs[i].slot : view.crabs[i].id
  }

  // It gets an animal nobody has, and keeps it while that's so. The same as in the other games.
  function rivalAvatar(i) {
    var taken = {}
    var n
    for (n = 0; n < view.players.length; n++) taken[view.players[n].avatar] = true
    for (n = 0; n < view.crabs.length; n++) if (n !== i && isRival(n)) taken[avatars[keyOf(n)]] = true
    if (avatars[keyOf(i)] && !taken[avatars[keyOf(i)]]) return avatars[keyOf(i)]
    for (n = 1; n < 12; n++) if (!taken[animal(n)]) break
    return animal(n)
  }

  function animal(n) {
    return 'avatar-' + (n < 10 ? '0' : '') + n
  }

  function nameOf(i) {
    var player = playerOf(i)
    return view.crabs[i].name || (player ? ctx.name(player) : '')
  }

  // A crab is made once, when all its pictures have come: an old TV is slow at it. Until then it's a plain dot.
  // `late`: the first round starts, and what isn't there by then is made without.
  function makeSprites() {
    var before = made
    var shape = ready(art.shape)
    var lines = ready(art.lines)
    for (var i = 0; i < view.crabs.length; i++) {
      var crab = view.crabs[i]
      var player = playerOf(i)
      if (player) avatars[player.id] = player.avatar
      if (isRival(i)) avatars[keyOf(i)] = rivalAvatar(i)
      var avatar = avatars[keyOf(i)]
      if (avatar && !faces[avatar]) faces[avatar] = load(avatar)
      var face = ready(faces[avatar])
      var whole = shape && lines && (late || !avatar || faces[avatar].complete)
      var key = [crab.slot, crab.team, avatar, nameOf(i), whole ? 'crab' : 'dot', face ? 1 : 0].join()
      if (sprites[i] && sprites[i].key === key) continue
      made += 1
      var big = whole ? makeCrab({ shape: shape, lines: lines }, crab.slot, crab.team, face, 240) : plainCrab(crab, 240)
      var small = newCanvas(SPRITE * 2, SPRITE * 2)
      small.getContext('2d').drawImage(big, 0, 0, SPRITE * 2, SPRITE * 2)
      sprites[i] = { key: key, big: big, small: small, colour: PLAYERS[crab.slot].colour, team: crab.team }
      names[i] = nameTag(nameOf(i), crab.id === null)
    }
    sprites.length = names.length = view.crabs.length
    if (made === before) return
    var places = cover.querySelectorAll('.ball-crab')
    for (i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-crab')))
    if (standing) standing() // Without motion the explaining is one picture, and nothing else paints it again.
  }

  function plainCrab(crab, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.fillStyle = TEAMS[crab.team].colour
    dot(c, size / 2, size * SHELL, size * 0.27)
    return canvas
  }

  // Words on a canvas of their own: a TV is slow at writing.
  function nameTag(name, computer) {
    var canvas = newCanvas(200, 56)
    var c = canvas.getContext('2d')
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 7
    c.strokeStyle = INK
    c.font = '900 22' + FONT
    c.strokeText(name, 100, 16, 150)
    c.fillStyle = '#ffffff'
    c.fillText(name, 100, 16, 150)
    if (!computer) return canvas
    c.font = '800 17' + FONT
    c.strokeText('Computer', 100, 40, 150)
    c.fillStyle = '#ffd13b'
    c.fillText('Computer', 100, 40, 150)
    return canvas
  }

  // --- What stands still ---

  function wall(c) {
    rounded(c, X - WIDE, Y - HIGH, WIDE * 2, HIGH * 2, CORNER)
  }

  function score(team) {
    return view.score[team] + (scored === team ? 1 : 0)
  }

  function drawGround(to) {
    var open = [to[0][2], to[0][3]]
    var key = open.join() + '|' + score(0) + '|' + score(1) + '|' + view.stageNumber
    if (key === groundKey) return
    groundKey = key
    var c = ground
    c.fillStyle = '#2f9fc4'
    c.fillRect(0, 0, 960, 540)
    c.fillStyle = '#e3b06f'
    rounded(c, 18, TOP + 6, 924, 480, 60)
    c.fill()
    drawGoal(c, 0, open[0])
    drawGoal(c, 1, open[1])
    // Each half in a little of its team's colour, a line of rope between them.
    c.save()
    wall(c)
    c.clip()
    c.fillStyle = TEAMS[0].floor
    c.fillRect(0, 0, X, 540)
    c.fillStyle = TEAMS[1].floor
    c.fillRect(X, 0, X, 540)
    c.strokeStyle = 'rgba(255,255,255,0.85)'
    c.lineWidth = 7
    line(c, [X, 0, X, 540])
    c.beginPath()
    c.arc(X, Y, 62, 0, Math.PI * 2)
    c.stroke()
    for (var team = 0; team < 2; team++) {
      c.beginPath()
      c.arc(X + (team ? WIDE : -WIDE), Y, open[team] + 34, 0, Math.PI * 2)
      c.stroke()
    }
    c.restore()
    // The wall, in each team's colour and pattern, but not in front of the goals.
    for (team = 0; team < 2; team++) {
      c.save()
      c.beginPath()
      c.rect(team ? X : 0, 0, X, Y - open[team])
      c.rect(team ? X : 0, Y + open[team], X, 540)
      c.clip()
      wall(c)
      c.strokeStyle = INK
      c.lineWidth = 17
      c.stroke()
      c.strokeStyle = walls[team]
      c.lineWidth = 11
      c.stroke()
      c.restore()
      for (var side = -1; side < 2; side += 2) {
        c.fillStyle = INK
        dot(c, X + (team ? WIDE : -WIDE), Y + side * open[team], 12)
        c.fillStyle = '#ffffff'
        dot(c, X + (team ? WIDE : -WIDE), Y + side * open[team], 8)
      }
    }
    drawScore(c)
  }

  function drawGoal(c, team, open) {
    var x = team ? X + WIDE - 6 : X - WIDE - DEEP
    rounded(c, x, Y - open - 4, DEEP + 6, open * 2 + 8, 14)
    c.fillStyle = walls[team]
    c.fill()
    c.strokeStyle = INK
    c.lineWidth = 5
    c.stroke()
  }

  function flag(c, team, x, y) {
    c.save()
    c.translate(x, y)
    c.scale(0.62, 0.62)
    drawBand(c, team)
    c.restore()
  }

  function drawScore(c) {
    c.textBaseline = 'middle'
    for (var team = 0; team < 2; team++) {
      var x = team ? 556 : 124
      c.fillStyle = TEAMS[team].deep
      rounded(c, x, 6, 280, 52, 26)
      c.fill()
      c.fillStyle = '#ffffff'
      c.font = '900 30' + FONT
      c.textAlign = team ? 'right' : 'left'
      c.fillText(TEAMS[team].name, team ? 766 : 194, 33)
      flag(c, team, team ? 802 : 158, 26)
      c.font = '900 46' + FONT
      c.textAlign = 'center'
      c.fillStyle = '#ffd13b'
      c.fillText(String(score(team)), team ? 594 : 366, 34)
    }
  }

  // On its own canvas, so that the court isn't drawn again every second.
  function drawClock() {
    var secs = clock[0] === 0 ? leftNow : clock[1]
    var last = clock[0] === 1 && secs <= 20
    if (clockKey === secs + '|' + last) return
    clockKey = secs + '|' + last
    var c = clockFace
    c.clearRect(0, 0, 124, 56)
    c.fillStyle = last ? '#ffd13b' : '#08131c'
    rounded(c, 0, 0, 124, 56, 20)
    c.fill()
    c.fillStyle = last ? INK : '#ffffff'
    c.font = '900 38' + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(Math.floor(secs / 60) + ':' + ('0' + secs % 60).slice(-2), 62, 30)
  }

  // --- Between the rounds ---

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
    if (view.step === 'half' || view.step === 'end') showScore()
  }

  function people() {
    var key = ''
    for (var i = 0; i < view.crabs.length; i++) key += view.crabs[i].slot + '/' + view.crabs[i].team + nameOf(i) + ';'
    return key
  }

  function closeCover() {
    if (moving) cancelAnimationFrame(moving)
    moving = null
    standing = null
    cover.hidden = true
    cover.textContent = ''
    coverKey = null
  }

  function openCover(kind, key) {
    if (coverKey === kind + key) return false
    closeCover()
    coverKey = kind + key
    cover.className = 'ball-cover is-' + kind
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(240, 240)
    canvas.className = 'ball-crab'
    canvas.setAttribute('data-crab', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!sprites[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 240, 240)
    c.drawImage(sprites[i].big, 0, 0)
  }

  // The two teams beside each other. `more` puts something under a crab's name.
  function teams(more) {
    var row = ctx.el('div', 'ball-teams')
    for (var team = 0; team < 2; team++) {
      var box = ctx.el('div', 'ball-team is-' + (team ? 'lagoon' : 'coral'))
      if (view.step === 'ready') box.appendChild(ctx.el('div', 'ball-team-name', TEAMS[team].name))
      var list = ctx.el('div', 'ball-row')
      for (var i = 0; i < view.crabs.length; i++) {
        if (view.crabs[i].team !== team || !isHere(i)) continue
        var card = ctx.el('div', 'ball-who')
        card.appendChild(portrait(i))
        card.appendChild(ctx.el('div', 'ball-name', nameOf(i)))
        card.appendChild(ctx.el('div', 'ball-note', more(i) || (view.crabs[i].id === null ? 'Computer' : ' ')))
        list.appendChild(card)
      }
      box.appendChild(list)
      row.appendChild(box)
    }
    return row
  }

  function showReady() {
    if (!openCover('ready', people())) return
    cover.appendChild(ctx.el('div', 'ball-goal', GOAL))
    var picture = newCanvas(880, 260)
    picture.className = 'ball-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Slide your thumb to run into the ball. Hold Kick and let go: the longer, the harder.')
    cover.appendChild(picture)
    cover.appendChild(teams(function () { return '' }))
    play(function (at) { drawDemo(picture.getContext('2d'), at) }, 1500)
  }

  function showWait() {
    if (!openCover('wait', '')) return
    cover.appendChild(ctx.el('div', 'ball-goal', 'Waiting for somebody to play'))
  }

  // Half time and the end: the score, the last goal again, and who did what.
  function showScore() {
    var end = view.step === 'end'
    if (!openCover(view.step, view.stageNumber)) return
    var a = view.score[0]
    var b = view.score[1]
    var won = a === b ? -1 : a > b ? 0 : 1
    cover.appendChild(ctx.el('div', 'ball-goal', end ? (won === -1 ? 'Nobody could win it!' : TEAMS[won].name + ' wins!')
      : view.pill === 'First half' ? 'Half time!' : 'Short break!'))
    var top = ctx.el('div', 'ball-top')
    top.appendChild(ctx.el('div', 'ball-big is-coral', String(a)))
    var picture = newCanvas(960, 540 - TOP)
    picture.className = 'ball-clip'
    var middle = ctx.el('div', 'ball-middle')
    middle.appendChild(picture)
    middle.appendChild(ctx.el('div', 'ball-clip-name', clip ? 'The last goal' : ' '))
    top.appendChild(middle)
    top.appendChild(ctx.el('div', 'ball-big is-lagoon', String(b)))
    cover.appendChild(top)
    cover.appendChild(teams(function (i) {
      var points = view.points[view.crabs[i].id]
      var goals = view.goals[i]
      var saves = view.saves[i]
      var did = goals ? goals + (goals === 1 ? ' goal' : ' goals') : saves ? saves + (saves === 1 ? ' save' : ' saves') : ''
      return (points ? '+' + points : '') + (points && did ? ' · ' : '') + did
    }))
    var c = picture.getContext('2d')
    if (clip) clip.turns = turnsOf(clip.frames)
    if (clip) play(function (at) { drawClip(c, at) }, clip.goal * CLIP_FRAME_MS)
    else drawBall(c, 480, 230, 150, FIRST_TURN)
    ctx.sound('win')
  }

  // Paints something in a cover, again and again, or the picture at `best` when nothing should move.
  function play(paint, best) {
    var began = performance.now()
    function run(at) {
      paint(Math.max(0, at - began)) // The first time can be a little before `began`.
      moving = requestAnimationFrame(run)
    }
    if (still) (standing = function () { paint(best) })()
    else run(began)
  }

  // How the ball lies in each of them.
  function turnsOf(frames) {
    var turns = [FIRST_TURN]
    for (var i = 1; i < frames.length; i++) {
      turns.push(roll(turns[i - 1].slice(), frames[i][1][0] - frames[i - 1][1][0], frames[i][1][1] - frames[i - 1][1][1], ballR))
    }
    return turns
  }

  function drawClip(c, at) {
    var long = clip.frames.length
    var place = Math.min(long - 1, at % (long * CLIP_FRAME_MS + 900) / CLIP_FRAME_MS)
    var from = clip.frames[Math.floor(place)]
    var to = clip.frames[Math.min(long - 1, Math.floor(place) + 1)]
    var mix = place % 1
    var i
    c.save()
    c.translate(0, -TOP)
    c.drawImage(clip.ground, 0, 0)
    var x = from[1][0] + (to[1][0] - from[1][0]) * mix
    var y = from[1][1] + (to[1][1] - from[1][1]) * mix
    var order = byHeight(to[2], clip.sprites.length)
    for (i = 0; i < order.length; i++) {
      var k = order[i] * FIELDS
      if (to[2][k + 3] & 1) continue
      crabOn(c, clip.sprites[order[i]], from[2][k] + (to[2][k] - from[2][k]) * mix, from[2][k + 1] + (to[2][k + 1] - from[2][k + 1]) * mix, 0, 1)
    }
    ballOn(c, x, y, ballR, clip.turns[Math.floor(place)])
    c.restore()
  }

  // How to play in one moving picture: run, hold, let go, goal.
  function drawDemo(c, at) {
    var t = at / 1000 % 3.6
    var run = Math.min(1, t / 0.9)
    var hold = Math.max(0, Math.min(1, (t - 0.9) / 0.7))
    var press = t > 0.9 && t < 1.6
    var fly = Math.max(0, Math.min(1, (t - 1.6) / 0.6))
    c.clearRect(0, 0, 880, 260)
    // A phone, a thumb on it and the button.
    c.fillStyle = '#ffffff'
    rounded(c, 30, 4, 168, 252, 26)
    c.fill()
    c.fillStyle = TEAMS[0].deep
    rounded(c, 40, 14, 148, 232, 18)
    c.fill()
    c.fillStyle = '#a07c14'
    rounded(c, 50, 186, 128, 50, 16)
    c.fill()
    c.fillStyle = '#ffd13b'
    if (hold > 0) c.fillRect(56, 190, 116 * (t < 1.6 ? hold : 0), 42)
    c.fillStyle = '#ffffff'
    c.font = '900 26' + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('Kick!', 114, 212)
    c.strokeStyle = 'rgba(255,255,255,0.55)'
    c.lineWidth = 5
    c.beginPath()
    c.arc(114, 98, 46, 0, Math.PI * 2)
    c.stroke()
    thumb(c, 114 + 30 * Math.min(1, t / 0.25), 98, 0.9)
    if (press) thumb(c, 150, 216, 0.75)
    // The beach beside it, with their goal at the end.
    c.save()
    rounded(c, 240, 4, 610, 252, 24)
    c.clip()
    c.fillStyle = TEAMS[0].floor
    c.fillRect(240, 0, 300, 260)
    c.fillStyle = TEAMS[1].floor
    c.fillRect(540, 0, 320, 260)
    c.fillStyle = walls[1]
    c.fillRect(780, 40, 80, 180)
    c.strokeStyle = INK
    c.lineWidth = 5
    c.strokeRect(780, 40, 90, 180)
    var x = 300 + run * 120
    var ballX = 482 + fly * 330
    if (sprites[0]) {
      c.fillStyle = sprites[demoCrab()].colour
      dot(c, x, 140, 42)
      c.strokeStyle = '#ffffff'
      c.lineWidth = 4
      c.stroke()
    }
    if (sprites[0]) c.drawImage(sprites[demoCrab()].big, x - 66 + (fly > 0 && fly < 0.3 ? 14 : 0), 44, 132, 132)
    if (press) {
      c.beginPath()
      c.arc(x, 140, 66, -Math.PI / 2, -Math.PI / 2 + hold * Math.PI * 2)
      c.strokeStyle = '#ffd13b'
      c.lineWidth = 9
      c.stroke()
    }
    for (var n = 0; n < 9; n++) demoTurn[n] = FIRST_TURN[n]
    drawBall(c, ballX, 146, 34, roll(demoTurn, fly * 330, 0, 34))
    c.restore()
    if (fly === 1) {
      c.lineWidth = 12
      c.lineJoin = 'round'
      c.strokeStyle = INK
      c.fillStyle = '#ffd13b'
      c.font = '900 64' + FONT
      c.strokeText('Goal!', 610, 70)
      c.fillText('Goal!', 610, 70)
    }
  }

  // Somebody of the coral team, whose goal is the one on the left.
  function demoCrab() {
    for (var i = 0; i < view.crabs.length; i++) if (view.crabs[i].team === 0) return i
    return 0
  }

  function thumb(c, x, y, size) {
    c.save()
    c.translate(x, y)
    c.rotate(-0.35)
    c.scale(size, size)
    c.fillStyle = INK
    rounded(c, -21, -26, 42, 116, 21)
    c.fill()
    c.fillStyle = '#f2c58d'
    rounded(c, -16, -21, 32, 106, 16)
    c.fill()
    c.fillStyle = '#fff6e5'
    rounded(c, -10, -16, 20, 24, 9)
    c.fill()
    c.restore()
  }

  // --- The live round ---

  // Also in the middle of a round. All the rest is in every frame, and a new round has cleared the old one.
  function scene(all) {
    ballR = all.r
    leftNow = all.left
  }

  // Events are EVENTS in rules.mjs: hop, kick, touch, wall, post, save, goal, miss, free.
  function frame(numbers) {
    var now = performance.now()
    var events = numbers[3]
    var x = numbers[1][0]
    var y = numbers[1][1]
    for (var i = 0; i < events.length; i += 3) {
      var kind = events[i]
      var crab = events[i + 1]
      var hard = events[i + 2]
      ctx.sound(['pop', hard > 12 ? 'splat' : 'bump', 'bump', 'pop', 'tick', 'good', 'gold', 'dash', 'pop'][kind])
      if (kind === 0) hops[crab] = now
      if (kind === 1 || kind === 7) kicks[crab] = { at: now, x: x, y: y, hit: kind === 1 }
      if (kind === 1 || kind === 8) effects.push({ kind: 'burst', x: x, y: y, at: now, big: hard > 12 || kind === 8 })
      if (kind === 5) effects.push({ kind: 'save', by: crab, at: now })
      if (kind === 6 && !goalAt) scoredNow(numbers, now)
    }
    while (effects.length > 8) effects.shift()
    if (numbers[4][0] !== -1 && !goalAt) scoredNow(numbers, now) // The TV came back after the goal.
    if (!goalAt) {
      seen.push(numbers)
      if (seen.length > BEFORE) seen.shift()
    } else {
      if (!clip || clip.frames !== seen) {
        drawGround(numbers) // A goal may be in the first frame after the TV comes back.
        clip = { frames: seen, goal: seen.length, sprites: sprites.slice(), ground: copyOfGround() }
      }
      if (seen.length < clip.goal + AFTER) seen.push(numbers)
    }
  }

  function copyOfGround() {
    var copy = newCanvas(960, 540)
    copy.getContext('2d').drawImage(ground.canvas, 0, 0)
    return copy
  }

  function scoredNow(numbers, now) {
    var team = numbers[4][0]
    var by = numbers[4][1]
    if (team === -1) return
    goalAt = now || 1
    scored = team
    // Whoever was last on it is named only when it was their own team's goal.
    shout(['Goal!', by === -1 || !nameOf(by) ? TEAMS[team].name + ' scores!' : nameOf(by) + ' scores!'], 'is-goal is-' + (team ? 'lagoon' : 'coral'))
  }

  function tellTime(next, now) {
    var before = clock
    clock = next
    if (clock[0] === 1 && clock[1] <= 10 && clock[1] > 0 && now - tickedAt >= 490) {
      tickedAt = now // Twice as quick for the last ten.
      ctx.sound('tick')
    }
    if (before && before[0] === next[0] && before[1] === next[1]) return
    if (next[0] === 0) {
      shout([String(next[1]), view.extra ? 'Next goal wins!' : ''], 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      if (goalAt || (before && before[0] === 2)) return
      shout([next[1] === 0 ? 'Time!' : 'New teams!'], 'is-word')
      ctx.sound('gold')
    } else if (before && before[0] === 0) {
      playedAt = now
      shout(['Go!'], 'is-word is-short is-high') // Not on the ball.
      ctx.sound('go')
    } else if (next[1] <= 20) {
      if (next[1] === 20 && !view.extra) shout(['20 seconds!'], 'is-word is-short is-high')
      if (next[1] > 10) ctx.sound('tick')
    }
  }

  function shout(lines, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!lines) return
    shoutEl = ctx.el('div', 'ball-shout ' + kind)
    shoutEl.appendChild(ctx.el('div', 'ball-shout-big', lines[0]))
    if (lines[1]) shoutEl.appendChild(ctx.el('div', 'ball-shout-small', lines[1]))
    stage.appendChild(shoutEl)
  }

  // Whoever is lower on the screen is in front.
  function byHeight(crabs, many) {
    var order = []
    for (var i = 0; i < many; i++) order.push(i)
    return order.sort(function (a, b) { return crabs[a * FIELDS + 1] - crabs[b * FIELDS + 1] })
  }

  function draw(from, to, mix) {
    var now = performance.now()
    var i
    tellTime(from[0], now)
    drawGround(to)
    drawClock()
    g.drawImage(ground.canvas, 0, 0)
    g.drawImage(clockFace.canvas, 418, 4)
    var x = from[1][0] + (to[1][0] - from[1][0]) * mix
    var y = from[1][1] + (to[1][1] - from[1][1]) * mix
    if (rolledTo) roll(turned, x - rolledTo[0], y - rolledTo[1], ballR)
    else rolledTo = [x, y]
    rolledTo[0] = x
    rolledTo[1] = y
    var order = byHeight(to[2], view.crabs.length)
    tags = []
    for (i = 0; i < order.length; i++) drawRing(order[i], from[2], to[2], mix)
    for (i = 0; i < order.length; i++) drawPlayer(order[i], from[2], to[2], mix, now)
    ballOn(g, x, y, ballR, turned) // On top of everybody: nobody may lose sight of it.
    for (i = 0; i < tags.length; i += 3) g.drawImage(names[tags[i]], tags[i + 1] - 100, Math.min(484, tags[i + 2] + 24))
    drawEffects(to[2], now)
    if (goalAt && !still) drawConfetti(now)
  }

  function ballOn(c, x, y, r, turn) {
    c.fillStyle = 'rgba(26,35,50,0.28)'
    dot(c, x + 4, y + 7, r)
    drawBall(c, x, y - 2, r, turn)
  }

  // Under each crab, in its player's colour. With the button down it fills up in gold.
  function drawRing(i, from, to, mix) {
    var at = i * FIELDS
    var full = to[at + 3] >> 1
    if (to[at + 3] & 1) return
    var x = from[at] + (to[at] - from[at]) * mix
    var y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
    g.fillStyle = sprites[i].colour
    dot(g, x, y, 31)
    g.strokeStyle = '#ffffff'
    g.lineWidth = 3
    g.stroke()
    if (!full) return
    g.beginPath()
    g.arc(x, y, 38, -Math.PI / 2, -Math.PI / 2 + full / 10 * Math.PI * 2)
    g.strokeStyle = INK
    g.lineWidth = 11
    g.stroke()
    g.strokeStyle = '#ffd13b'
    g.lineWidth = 7
    g.stroke()
  }

  function crabOn(c, sprite, x, y, up, squash) {
    var wide = view.crabs.length > 6 ? SMALLER : SPRITE
    var high = wide * squash
    c.drawImage(sprite.small, x - wide / 2, y + wide * 0.3 - high - up, wide, high)
  }

  function drawPlayer(i, from, to, mix, now) {
    var at = i * FIELDS
    if (to[at + 3] & 1) return
    var x = from[at] + (to[at] - from[at]) * mix
    var y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
    var way = to[at + 2]
    var up = 0
    var squash = to[at + 3] > 1 ? 0.93 : 1
    if (!still) {
      if (hops[i] && now - hops[i] < 300) up = Math.sin((now - hops[i]) / 300 * Math.PI) * 22
      else if (goalAt && view.crabs[i].team === scored) up = Math.abs(Math.sin(now / 130 + i)) * 20
      else if (way >= 0 && clock[0] === 1) up = Math.abs(Math.sin(now / 75 + i)) * 3
      var kick = kicks[i] && (now - kicks[i].at) / LUNGE_MS
      if (kick < 1) {
        var far = Math.sqrt(Math.pow(kicks[i].x - x, 2) + Math.pow(kicks[i].y - y, 2)) || 1
        var out = Math.sin(kick * Math.PI) * 13
        if (kicks[i].hit) {
          x += (kicks[i].x - x) / far * out
          y += (kicks[i].y - y) / far * out
        } else squash = 1 - Math.sin(kick * Math.PI) * 0.15
      }
    }
    if (way >= 0 && clock[0] < 2) drawArrow(x, y, way * Math.PI / 18)
    crabOn(g, sprites[i], x, y, up, squash)
    // With four or fewer, people keep their name: it's how they find themselves.
    if (clock[0] === 0 || now - playedAt < NAMES_MS || (view.crabs.length < 5 && view.crabs[i].id !== null)) tags.push(i, x, y)
  }

  // Which way the thumb points.
  function drawArrow(x, y, way) {
    g.beginPath()
    g.moveTo(x + Math.cos(way) * 62, y + Math.sin(way) * 62)
    g.lineTo(x + Math.cos(way - 0.24) * 46, y + Math.sin(way - 0.24) * 46)
    g.lineTo(x + Math.cos(way + 0.24) * 46, y + Math.sin(way + 0.24) * 46)
    g.closePath()
    g.lineJoin = 'round'
    g.lineWidth = 6
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = '#ffffff'
    g.fill()
  }

  function drawEffects(crabs, now) {
    var kept = []
    for (var i = 0; i < effects.length; i++) {
      var effect = effects[i]
      var part = (now - effect.at) / (effect.kind === 'save' ? EFFECT_MS * 3 : EFFECT_MS)
      if (part >= 1) continue
      kept.push(effect)
      g.globalAlpha = part < 0.6 ? 1 : (1 - part) / 0.4
      if (effect.kind === 'save') {
        g.font = '900 30' + FONT
        g.textAlign = 'center'
        g.textBaseline = 'middle'
        g.lineJoin = 'round'
        g.lineWidth = 8
        g.strokeStyle = INK
        g.fillStyle = '#ffd13b'
        var x = Math.max(80, Math.min(880, crabs[effect.by * FIELDS]))
        var y = crabs[effect.by * FIELDS + 1] - 74 - (still ? 0 : part * 14)
        g.strokeText('Saved!', x, y)
        g.fillText('Saved!', x, y)
      } else {
        var out = (effect.big ? 46 : 30) * (still ? 0.8 : 0.4 + part * 0.6)
        g.strokeStyle = '#ffffff'
        g.lineWidth = effect.big ? 7 : 5
        g.lineCap = 'round'
        g.beginPath() // All in one line: a TV is slow at starting new ones.
        for (var n = 0; n < 9; n++) {
          var way = n / 9 * Math.PI * 2
          g.moveTo(effect.x + Math.cos(way) * out, effect.y + Math.sin(way) * out)
          g.lineTo(effect.x + Math.cos(way) * (out + 13), effect.y + Math.sin(way) * (out + 13))
        }
        g.stroke()
      }
      g.globalAlpha = 1
    }
    effects = kept
  }

  // Out of the goal, in two colours, in two paths.
  function drawConfetti(now) {
    var t = (now - goalAt) / 1000
    if (t > 1.8) return
    var side = scored === 0 ? 1 : -1
    for (var colour = 0; colour < 2; colour++) {
      g.beginPath()
      for (var i = colour; i < CONFETTI; i += 2) {
        var speed = 180 + (i * 53) % 260
        var way = ((i * 37) % 100 / 100 - 0.5) * 2.2
        var x = X + side * (WIDE - Math.cos(way) * speed * t)
        var y = Y + Math.sin(way) * speed * t + 90 * t * t
        g.rect(x, y, 15, 5 + Math.abs(Math.sin(t * 9 + i)) * 12)
      }
      g.fillStyle = colour ? '#ffffff' : '#ffd13b'
      g.fill()
      g.strokeStyle = INK
      g.lineWidth = 1.5
      g.stroke()
    }
  }

  root.HafaGames.add('ball', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
