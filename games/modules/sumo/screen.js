/* The TV's part of Crab Sumo, in the style an old TV browser reads. It also makes the crab pictures for the
 * phone: phone.js loads this file too and uses only HafaSumoArt.
 *
 * What stands still (sea, sand, the players' cards, the clock) is on a canvas of its own and drawn again only when it changes.
 * Moving, at the very most: 8 crabs, 7 waves, 8 arrows, 8 short effects, the water's edge and SPARKLE glints.
 */
(function (root) {
  'use strict'

  var SPARKLE = 8 // The one number that cuts the decoration. 0 is none.

  // --- Pictures: eight crabs ---

  var INK = '#1a2332'
  // The shared player colours (games/look), each with a pattern of its own.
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
    var look = COLOURS[slot]
    var tile = newCanvas(TILE, TILE)
    var t = tile.getContext('2d')
    t.fillStyle = look.colour
    t.fillRect(0, 0, TILE, TILE)
    t.fillStyle = t.strokeStyle = look.mark
    t.lineWidth = 6
    SHAPES[look.shape](t)
    return c.createPattern(tile, 'repeat')
  }

  // The flat picture of a crab, all in one colour or paint.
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

  // One crab in its paint, with a dark edge, a white rim and its animal on top. `parts` is { shape, lines }.
  function makeCrab(parts, slot, face, size) {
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
    if (face) c.drawImage(face, 62, -8, 132, 132)
    else {
      // Without an animal it has a topknot.
      c.fillStyle = INK
      c.fillRect(121, 104, 14, 20)
      dot(c, 128, 98, 13)
    }
    return canvas
  }

  root.HafaSumoArt = { COLOURS: COLOURS, makeCrab: makeCrab }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  // The same as in rules.mjs: the middle of the picture, and what a crab's state adds up.
  var X = 480
  var Y = 284
  var READY = 1
  var DASH = 2
  var SLIDE = 4
  var OFF = 8
  var GONE = 16
  var LOOSE = 32
  var SOFT = 0.5
  var SOFT_MOST = 80
  var FIELDS = 4

  var SPRITE = 94
  var WAVE = 88
  var SHELL = 0.65 // A crab's shell is this far down its picture.
  var GOAL = 'Bump them off the island!'
  var NAMES_MS = 1000
  var HINT_MS = 3000
  var MOVE_MS = 1500
  var FALL_MS = 450
  var EFFECT_MS = 450
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
  var POSES = ['idle', 'dash', 'dizzy']

  var ctx, still, view, g, ground, art, faces, avatars, sprites, made, late, names, plusOne, hint, move, waveSprite
  var stage, cover, coverKey, shoutEl, demo, standing
  var island, clock, playedAt, effects, falls, hops, offNow, winners, pushes, waved, moved, tags, groundKey

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    stage = ctx.el('div', 'sumo-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'sumo-cover')
    cover.hidden = true
    stage.appendChild(cover)
    ground = newCanvas(960, 540).getContext('2d')
    avatars = {} // By player.
    faces = {}
    sprites = []
    names = []
    made = 0 // How many crabs were made so far.
    late = false
    coverKey = null
    shoutEl = null
    demo = null
    standing = null
    view = null
    island = 170
    waved = {} // By player: whoever has sent a wave needs no hint any more,
    moved = {} // and "Move!" is for the first time somebody wobbles.
    plusOne = wordsOf('+1', 40, 90, 54, '#ffd13b')
    hint = wordsOf('Press for a wave!', 24, 240, 36, '#ffffff')
    move = wordsOf('Move!', 26, 110, 38, '#ffd13b')
    waveSprite = newCanvas(WAVE, WAVE)
    art = {}
    var files = ['float', 'wave', 'rock', 'shell']
    for (var i = 0; i < POSES.length; i++) files.push(POSES[i], POSES[i] + '-lines')
    for (i = 0; i < files.length; i++) loadArt(files[i])
    clearRound()
  }

  function unmount() {
    closeCover()
  }

  function loadArt(name) {
    art[name] = load('art/' + name + '.svg')
  }

  // Also when it doesn't come: nobody waits for it then.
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
    clock = null
    playedAt = 0
    effects = []
    falls = []
    hops = []
    offNow = []
    winners = []
    pushes = []
    groundKey = null
  }

  function playerOf(i) {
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

  function nameOf(i) {
    if (isRival(i)) return view.crabs[i].name
    var player = playerOf(i)
    return player ? ctx.name(player) : ''
  }

  // The name beside the rounds won, or nothing: whoever played alone against the computer can have left since.
  function soloName() {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.solo) return ctx.name(view.players[n])
    return ''
  }

  function keyOf(i) {
    return isRival(i) ? 'rival' + view.crabs[i].slot : view.crabs[i].id
  }

  // It gets an animal nobody has, and keeps it while that's so.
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

  // A crab is made once, when all its pictures have come: an old TV is slow at it. Until then it's a plain dot.
  // `late`: the first round starts, and what isn't there by then is made without.
  function makeSprites() {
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
      if (isRival(i)) avatars[keyOf(i)] = rivalAvatar(i)
      var avatar = avatars[keyOf(i)]
      if (avatar && !faces[avatar]) faces[avatar] = load(avatar)
      var whole = late || (settled && (!avatar || faces[avatar].complete))
      var key = [view.crabs[i].slot, avatar, nameOf(i), view.crabs.length > 5, whole ? here : 'dot', whole && ready(faces[avatar]) ? 1 : 0].join()
      if (sprites[i] && sprites[i].key === key) continue
      made += 1
      sprites[i] = { key: key, big: crabPicture(i, 'idle', 240, whole) }
      for (var n = 0; n < POSES.length; n++) sprites[i][POSES[n]] = crabPicture(i, POSES[n], SPRITE, whole)
      sprites[i].float = onFloat(sprites[i].big, SPRITE)
      names[i] = wordsOf(nameOf(i), 22, 200, 34, '#ffffff', view.crabs.length > 5 ? 100 : 180) // They start this close.
      if (isRival(i)) names[i] = withTag(names[i])
    }
    if (made === before) return
    if (ready(art.wave)) waveSprite.getContext('2d').drawImage(art.wave, 0, 0, WAVE, WAVE)
    var places = cover.querySelectorAll('.sumo-crab')
    for (i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-crab')))
    if (standing) standing() // Without motion the explaining is one picture, and nothing else paints it again.
  }

  function crabPicture(i, pose, size, whole) {
    var parts = { shape: ready(art[pose]), lines: ready(art[pose + '-lines']) }
    if (whole && parts.shape && parts.lines) return makeCrab(parts, view.crabs[i].slot, ready(faces[avatars[keyOf(i)]]), size)
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.fillStyle = COLOURS[view.crabs[i].slot].colour
    dot(c, size / 2, size * SHELL, size * 0.27)
    return canvas
  }

  // The crab sits in its ring: the back of the ring, the crab, the front of the ring.
  function onFloat(crab, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var ring = ready(art.float)
    if (ring) c.drawImage(ring, 0, 0, size, size)
    c.drawImage(crab, size * 0.1, 0, size * 0.8, size * 0.8)
    if (ring) c.drawImage(ring, 0, 184, ART, 72, 0, size * 184 / ART, size, size * 72 / ART)
    return canvas
  }

  // Words on a canvas of their own: a TV is slow at writing.
  function wordsOf(text, high, width, height, colour, most) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 7
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2, most || width)
    c.fillStyle = colour
    c.fillText(text, width / 2, height / 2, most || width)
    return canvas
  }

  function withTag(name) {
    var canvas = newCanvas(200, 54)
    var c = canvas.getContext('2d')
    c.drawImage(name, 0, 0)
    c.drawImage(wordsOf('Computer', 17, 200, 28, '#ffd13b'), 0, 26)
    return canvas
  }

  // --- What stands still ---

  function drawGround() {
    var key = [island, clock[0] === 1 ? clock[1] : '', offNow.join(), pushes.join(), made]
    for (var i = 0; i < view.players.length; i++) key.push(view.players[i].score)
    key = key.join('|')
    if (key === groundKey) return
    groundKey = key
    var c = ground
    c.fillStyle = '#1d7fb0'
    c.fillRect(0, 0, 960, 540)
    c.fillStyle = '#2797c4'
    dot(c, X, Y, island + 120)
    c.fillStyle = '#39b4d0'
    dot(c, X, Y, island + 62)
    // The sand, and the ring of rope they start on.
    c.fillStyle = '#d99f62'
    dot(c, X, Y, island)
    c.fillStyle = '#f2c58d'
    dot(c, X, Y - 3, island - 8)
    c.fillStyle = '#fff0d6'
    dot(c, X, Y - 4, island * 0.8)
    c.lineCap = 'round'
    c.lineWidth = 9
    c.strokeStyle = '#dba66c'
    for (i = 0; i < 20; i++) {
      c.beginPath()
      c.arc(X, Y - 4, island * 0.8, (i + 0.12) / 10 * Math.PI, (i + 0.88) / 10 * Math.PI)
      c.stroke()
    }
    var things = [['shell', 0.9, 2.5, 24], ['rock', 0.91, 5.5, 26], ['shell', 0.89, 0.55, 20]]
    for (i = 0; i < things.length; i++) {
      var picture = ready(art[things[i][0]])
      var size = things[i][3]
      if (picture) c.drawImage(picture, X + Math.cos(things[i][2]) * island * things[i][1] - size / 2, Y + Math.sin(things[i][2]) * island * things[i][1] - size / 2, size, size)
    }
    drawCards(c)
    if (clock[0] === 1) {
      c.font = '900 64' + FONT
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = clock[1] <= 5 ? '#ffd13b' : '#ffffff'
      c.fillText(String(clock[1]), 880, 496)
    }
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

  // In the extra round, whoever isn't in it gets no points.
  function counts(i) {
    return !(view.extra && view.crabs[i].off)
  }

  // Everybody's points, and the pushes of this round, on both sides of the island. Whoever is in the water is pale.
  function drawCards(c) {
    var here = []
    var i
    for (i = 0; i < view.crabs.length; i++) if (isHere(i)) here.push(i)
    var left = Math.ceil(here.length / 2)
    for (var n = 0; n < here.length; n++) {
      i = here[n]
      var x = n < left ? 8 : 808
      var y = 8 + (n < left ? n : n - left) * 110
      c.globalAlpha = offNow[i] ? 0.45 : 1
      c.fillStyle = 'rgba(8,19,28,0.78)'
      round(c, x, y, 144, 102, 16)
      c.fillStyle = COLOURS[view.crabs[i].slot].colour
      round(c, x, y + 14, 7, 74, 3)
      var rival = isRival(i)
      c.drawImage(sprites[i].idle, x + 8, y, rival ? 64 : 76, rival ? 64 : 76)
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      var plus = pushes[i] && counts(i)
      if (!rival) {
        c.fillStyle = '#ffd13b'
        c.font = '900 40' + FONT
        c.fillText(String(playerOf(i).score), x + 111, y + (plus ? 32 : 44))
      }
      if (plus) {
        c.fillStyle = '#ffffff'
        c.font = '900 26' + FONT
        c.fillText('+' + pushes[i], x + 111, y + (rival ? 36 : 63))
      }
      c.fillStyle = '#ffffff'
      c.font = '800 19' + FONT
      c.fillText(nameOf(i), x + 74, y + (rival ? 70 : 86), 124)
      if (rival) {
        c.fillStyle = '#ffd13b'
        c.font = '800 16' + FONT
        c.fillText('Computer', x + 74, y + 89, 124)
      }
      c.globalAlpha = 1
    }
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
    if (view.step === 'count') showCount()
  }

  // The same cover stays up until somebody else is on it.
  function people() {
    var key = ''
    for (var i = 0; i < view.crabs.length; i++) key += view.crabs[i].slot + nameOf(i) + (view.crabs[i].off ? '-' : '+') + ';'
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
    cover.className = 'sumo-cover is-' + kind
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(240, 240)
    canvas.className = 'sumo-crab'
    canvas.setAttribute('data-crab', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!view.crabs[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 240, 240)
    c.drawImage(sprites[i].big, 0, 0)
  }

  function who(i) {
    var card = ctx.el('div', 'sumo-who')
    card.appendChild(portrait(i))
    card.appendChild(ctx.el('div', 'sumo-name', nameOf(i)))
    if (isRival(i)) card.appendChild(ctx.el('div', 'sumo-tag', 'Computer'))
    return card
  }

  function newRow() {
    return ctx.el('div', 'sumo-row' + (view.crabs.length > 6 ? ' is-many' : view.crabs.length < 5 ? ' is-few' : ''))
  }

  function everyone(includes) {
    var row = newRow()
    for (var i = 0; i < view.crabs.length; i++) if (isHere(i) && includes(i)) row.appendChild(who(i))
    return row
  }

  function showReady() {
    if (!openCover('ready', people())) return
    cover.appendChild(ctx.el('div', 'sumo-goal', GOAL))
    var picture = newCanvas(860, 300)
    picture.className = 'sumo-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Slide your thumb to walk. Press Bump and your crab dashes into the others.')
    cover.appendChild(picture)
    cover.appendChild(everyone(function () { return true }))
    playDemo(picture)
  }

  function showWait() {
    if (!openCover('wait', people())) return
    cover.appendChild(ctx.el('div', 'sumo-goal', 'Waiting for'))
    cover.appendChild(everyone(function (i) { return view.crabs[i].off }))
  }

  // Who was last on the island, and what everybody got.
  function showCount() {
    if (!openCover('count', view.stageNumber + people())) return
    var lastOnes = []
    var here = []
    var i
    for (i = 0; i < view.crabs.length; i++) {
      if (!isHere(i)) continue
      if (view.last.indexOf(i) !== -1) lastOnes.push(i)
      here.push(i)
    }
    var top = ctx.el('div', 'sumo-top')
    for (i = 0; i < lastOnes.length && i < 4; i++) top.appendChild(portrait(lastOnes[i]))
    cover.appendChild(top)
    cover.appendChild(ctx.el('div', 'sumo-goal', lastOnes.length === 0 ? 'Everybody is wet!'
      : lastOnes.length > 1 ? 'They share it!' : nameOf(lastOnes[0]) + ' stayed on!'))
    here.sort(function (a, b) { return scoreOf(b) - scoreOf(a) || a - b })
    var row = newRow()
    for (i = 0; i < here.length; i++) {
      var card = who(here[i])
      row.appendChild(card)
      if (isRival(here[i])) continue
      var points = view.points[view.crabs[here[i]].id]
      card.appendChild(ctx.el('div', 'sumo-points', points ? '+' + points : ' '))
      card.appendChild(ctx.el('div', 'sumo-total', totalOf(playerOf(here[i]).score)))
    }
    cover.appendChild(row)
    cover.appendChild(ctx.el('div', 'sumo-next', view.level ? 'Level! One extra round.' : view.against && soloName() ? tally() : ' '))
    ctx.sound('win')
  }

  // The computer crabs come after everybody: they have no points.
  function scoreOf(i) {
    return isRival(i) ? -1 : playerOf(i).score
  }

  // Beside the rounds won it needs its word.
  function totalOf(score) {
    return view.against ? score + (score === 1 ? ' point' : ' points') : String(score)
  }

  // The rounds each side has won.
  function tally() {
    return soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1]
  }

  // How to play in one moving picture: walk, press, and the other one is in the water.
  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var began = performance.now()
    var other = view.crabs.length > 1 ? 1 : 0

    function paint(t) {
      var walked = Math.min(1, t / 1.1)
      var press = t > 1.1 && t < 1.5
      var dash = Math.max(0, Math.min(1, (t - 1.35) / 0.22))
      var flown = Math.max(0, Math.min(1, (t - 1.57) / 0.5))
      c.clearRect(0, 0, 860, 300)
      // A phone, a thumb on it and the button.
      c.fillStyle = '#ffffff'
      round(c, 40, 6, 184, 288, 26)
      c.fillStyle = COLOURS[view.crabs[0].slot].deep
      round(c, 50, 16, 164, 268, 18)
      c.fillStyle = press ? '#ffffff' : '#ffd13b'
      round(c, 62, press ? 224 : 218, 140, 54, 18)
      c.fillStyle = INK
      c.font = '900 28' + FONT
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText('Bump!', 132, press ? 252 : 246)
      c.strokeStyle = 'rgba(255,255,255,0.55)'
      c.lineWidth = 5
      c.beginPath()
      c.arc(132, 116, 54, 0, Math.PI * 2)
      c.stroke()
      drawThumb(c, 132 + 34 * (t < 1.9 ? Math.min(1, t / 0.3) : Math.max(0, 1 - (t - 1.9) / 0.2)), 116, 1)
      if (press) drawThumb(c, 180, 256, 0.8)
      // The island beside it.
      c.save()
      c.fillStyle = '#39b4d0'
      round(c, 300, 6, 530, 288, 22)
      c.clip()
      c.fillStyle = '#d99f62'
      dot(c, 500, 150, 190)
      c.fillStyle = '#fff0d6'
      dot(c, 500, 148, 176)
      var x = 390 + walked * 70 + dash * 88
      var crouch = t > 1.1 && t < 1.35 ? 0.86 : 1
      var pushed = sprites[other][flown === 0 ? 'idle' : flown < 1 ? 'dizzy' : 'float']
      var a = sprites[0][dash > 0 && flown < 1 ? 'dash' : 'idle']
      c.drawImage(pushed, 560 + flown * 160, 84 - Math.sin(flown * Math.PI) * 54, 130, 130)
      c.drawImage(a, x - 65, 84 + 130 * (1 - crouch), 130, 130 * crouch)
      if (dash === 1 && flown < 0.5) burst(c, x + 52, 160, 1 - flown * 2, 9, '#ffd13b')
      if (flown === 1 && t < 2.5) burst(c, 785, 180, 1 - (t - 2.07) / 0.43, 9, '#ffffff')
      c.restore()
    }
    function run(at) {
      paint((at - began) / 1000 % 3.4)
      demo = requestAnimationFrame(run)
    }
    if (still) (standing = function () { paint(1.75) })()
    else run(began)
  }

  function drawThumb(c, x, y, size) {
    c.save()
    c.translate(x, y)
    c.rotate(-0.35)
    c.scale(size, size)
    c.fillStyle = INK
    round(c, -21, -26, 42, 116, 21)
    c.fillStyle = '#f2c58d'
    round(c, -16, -21, 32, 106, 16)
    c.fillStyle = '#fff6e5'
    round(c, -10, -16, 20, 24, 9)
    c.restore()
  }

  function burst(c, x, y, strength, spokes, colour) {
    c.globalAlpha = Math.max(0, strength)
    c.strokeStyle = colour
    c.lineWidth = 7
    c.lineCap = 'round'
    var out = (1 - strength) * 34
    c.beginPath() // All in one line: a TV is slow at starting new ones.
    for (var n = 0; n < spokes; n++) {
      var way = n / spokes * Math.PI * 2
      c.moveTo(x + Math.cos(way) * (22 + out), y + Math.sin(way) * (22 + out))
      c.lineTo(x + Math.cos(way) * (38 + out * 1.3), y + Math.sin(way) * (38 + out * 1.3))
    }
    c.stroke()
    c.globalAlpha = 1
  }

  // --- The live round ---

  // Also in the middle of a round. All the rest is in every frame, and a new round has cleared the old one.
  function scene(all) {
    island = all.island
  }

  // Events are EVENTS in rules.mjs: hop, dash, bump, hit, fall, wave, wet.
  function frame(numbers) {
    var now = performance.now()
    var events = numbers[3]
    for (var i = 0; i < events.length; i += 3) {
      var kind = events[i]
      var crab = events[i + 1]
      var by = events[i + 2]
      var x = numbers[1][crab * FIELDS]
      var y = numbers[1][crab * FIELDS + 1]
      ctx.sound(['pop', 'dash', 'bump', 'splat', 'fall', 'splash', 'splash'][kind])
      if (kind === 0) hops[crab] = now
      if (kind === 5) waved[keyOf(crab)] = true
      if (kind === 4) {
        falls[crab] = now
        if (by !== -1 && counts(by)) effects.push({ kind: 'plus', by: by, at: now })
      }
      if (kind >= 2 && kind !== 5) effects.push({ kind: kind, x: x, y: y, at: now })
    }
    while (effects.length > 8) effects.shift()
    winners = numbers[4]
    pushes = numbers[5]
  }

  function tellTime(next, crabs) {
    var before = clock
    clock = next
    if (before && before[0] === next[0] && before[1] === next[1] && before[3] === next[3]) return
    if (next[0] === 0) {
      shout(String(next[1]), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      if (before && before[0] === 2) return
      shout(winners.length === 1 ? (nameOf(winners[0]) || 'Last one') + '!' : 'Together!', 'is-word ' + freeSide(crabs))
      ctx.sound('gold')
    } else if (before && before[0] === 0) {
      playedAt = performance.now()
      shout('Bump!', 'is-word is-short is-go ' + freeSide(crabs))
      ctx.sound('go')
    } else if (before && next[3] && !before[3]) {
      shout('The tide is coming in!', 'is-word is-short ' + freeSide(crabs))
      ctx.sound('splash')
    } else if (next[1] <= 5) ctx.sound('tick')
  }

  // Words go over or under the island, where they hide fewer floats.
  function freeSide(crabs) {
    var high = 0
    for (var i = 0; i < view.crabs.length; i++) {
      var x = crabs[i * FIELDS]
      var y = crabs[i * FIELDS + 1]
      if (offNow[i] && !(crabs[i * FIELDS + 3] & GONE) && Math.abs(x - X) < 300) high += y < 140 ? 1 : y > 420 ? -1 : 0
    }
    return high > 0 ? 'is-low' : 'is-high'
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'sumo-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  function draw(from, to, mix) {
    var now = performance.now()
    var i
    for (i = 0; i < view.crabs.length; i++) offNow[i] = (to[1][i * FIELDS + 3] & OFF) !== 0
    tellTime(from[0], to[1])
    drawGround()
    g.drawImage(ground.canvas, 0, 0)
    drawWater(from[0][2] + (to[0][2] - from[0][2]) * mix, now)
    drawWaves(from[2], to[2], mix)
    var order = []
    tags = []
    for (i = 0; i < view.crabs.length; i++) if (!(to[1][i * FIELDS + 3] & GONE) || now - falls[i] < FALL_MS) order.push(i)
    order.sort(function (a, b) { return to[1][a * FIELDS + 1] - to[1][b * FIELDS + 1] })
    for (i = 0; i < order.length; i++) drawPlayer(order[i], from[1], to[1], mix, now)
    for (i = 0; i < tags.length; i += 3) g.drawImage(names[tags[i]], tags[i + 1] - 100, Math.min(539 - names[tags[i]].height, tags[i + 2] + 22)) // No crab hides a name.
    drawEffects(to[1], now)
    drawHints(to[1], now)
  }

  // The water covers the sand from outside, so the beach that was there is still seen through it.
  function drawWater(radius, now) {
    // The wet sand in the middle, where nobody stands well for long.
    g.fillStyle = 'rgba(57,170,200,0.4)'
    dot(g, X, Y - 2, Math.min(SOFT_MOST, radius * SOFT))
    if (radius < island) {
      g.beginPath()
      g.arc(X, Y, island + 2, 0, Math.PI * 2)
      g.arc(X, Y, radius, 0, Math.PI * 2, true)
      g.fillStyle = 'rgba(57,180,208,0.84)'
      g.fill()
    }
    var breath = still ? 0 : Math.sin(now / 420) * 2.5
    g.beginPath()
    g.arc(X, Y, radius + 2, 0, Math.PI * 2)
    g.strokeStyle = '#ffffff'
    g.lineWidth = 6
    g.stroke()
    g.beginPath()
    g.arc(X, Y, radius + 14 + breath, 0, Math.PI * 2)
    g.strokeStyle = 'rgba(255,255,255,0.45)'
    g.lineWidth = 4
    g.stroke()
    if (SPARKLE === 0) return
    g.beginPath()
    for (var i = 0; i < SPARKLE; i++) {
      var way = i * 2.4
      var x = X + Math.cos(way) * (232 + (i * 37) % 60) + (still ? 0 : Math.sin(now / 900 + i) * 6) // Never on a card.
      var y = Y + Math.sin(way) * (222 + (i * 37) % 24)
      g.moveTo(x - 12, y)
      g.quadraticCurveTo(x, y - 7, x + 12, y)
    }
    g.lineWidth = 4
    g.stroke()
  }

  function drawWaves(from, to, mix) {
    for (var i = 0; i < to.length; i += 3) {
      var x = to[i + 1]
      var y = to[i + 2]
      var way = Math.atan2(Y - y, X - x)
      for (var n = 0; n < from.length; n += 3) {
        if (from[n] !== to[i] || (from[n + 1] === x && from[n + 2] === y)) continue
        way = Math.atan2(y - from[n + 2], x - from[n + 1])
        x = from[n + 1] + (x - from[n + 1]) * mix
        y = from[n + 2] + (y - from[n + 2]) * mix
      }
      g.save()
      g.translate(x, y)
      g.rotate(way)
      g.drawImage(waveSprite, -WAVE / 2, -WAVE / 2)
      g.restore()
    }
  }

  function drawPlayer(i, from, to, mix, now) {
    var at = i * FIELDS
    var x = from[at] + (to[at] - from[at]) * mix
    var y = from[at + 1] + (to[at + 1] - from[at + 1]) * mix
    var way = to[at + 2]
    var state = to[at + 3]
    var off = (state & OFF) !== 0
    var fallen = falls[i] ? (now - falls[i]) / FALL_MS : 2
    var wide = SPRITE
    var high = SPRITE
    var up = 0
    var pose = off ? 'float' : state & DASH ? 'dash' : state & SLIDE ? 'dizzy' : 'idle'
    if (off && fallen < 1) {
      pose = 'dizzy'
      up = still ? 0 : Math.sin(fallen * Math.PI) * 46
    } else if (off) up = still ? 0 : Math.sin(now / 380 + i * 2) * 3
    else if (state & READY) { // It crouches before it dashes.
      wide *= 1.12
      high *= 0.82
    } else if (hops[i] && now - hops[i] < 300 && !still) up = Math.sin((now - hops[i]) / 300 * Math.PI) * 22
    else if (clock[0] === 2 && winners.indexOf(i) !== -1 && !still) up = Math.abs(Math.sin(now / 130)) * 24
    else if (way >= 0 && clock[0] === 1 && !still) up = Math.abs(Math.sin(now / 75 + i)) * 3
    if (way >= 0 && !off && clock[0] < 2) drawArrow(x, y, way * Math.PI / 18, state)
    if (up > 6 && !off) {
      g.fillStyle = 'rgba(26,35,50,0.25)'
      dot(g, x, y + 10, 22)
    }
    var feet = y + SPRITE * (1 - SHELL)
    if (state & LOOSE && clock[0] === 1) { // It stood in the wet sand too long.
      g.save()
      g.translate(x, feet)
      g.rotate(still ? 0.2 : Math.sin(now / 70 + i) * 0.2)
      g.drawImage(sprites[i][pose], -wide / 2, -high * 0.94, wide, high * 0.94)
      g.restore()
    } else g.drawImage(sprites[i][pose], x - wide / 2, feet - high - up, wide, high)
    if (clock[0] === 0 || now - playedAt < NAMES_MS) tags.push(i, x, y)
  }

  // On top of everything and outside the island. Of two in one place, one is enough.
  function drawHints(crabs, now) {
    var lines = []
    for (var n = 0; n < view.crabs.length; n++) {
      var who = view.crabs[n].id
      if (isRival(n) || !(crabs[n * FIELDS + 3] & LOOSE) || clock[0] !== 1) continue
      if (!moved[who]) moved[who] = now
      if (now - moved[who] < MOVE_MS) g.drawImage(move, crabs[n * FIELDS] - 55, crabs[n * FIELDS + 1] - 104)
    }
    for (var i = 0; i < view.crabs.length; i++) {
      if (isRival(i) || !offNow[i] || clock[0] !== 1 || !falls[i] || now - falls[i] < FALL_MS) continue
      if (waved[view.crabs[i].id] || now - falls[i] > HINT_MS || crabs[i * FIELDS + 3] & GONE) continue
      var x = Math.max(156, Math.min(564, crabs[i * FIELDS] - 120))
      var y = crabs[i * FIELDS + 1] > Y ? Math.min(500, crabs[i * FIELDS + 1] + 28) : Math.max(4, crabs[i * FIELDS + 1] - 96)
      var free = true
      for (n = 0; n < lines.length; n++) if (Math.abs(lines[n][0] - x) < 220 && Math.abs(lines[n][1] - y) < 60) free = false
      if (!free) continue
      lines.push([x, y])
      g.drawImage(hint, x, y)
    }
  }

  // Which way the thumb points. It turns gold and longer when a dash is coming.
  function drawArrow(x, y, way, state) {
    var far = state & READY ? 62 : 52
    var size = state & READY ? 1.4 : 1
    var side = 0.2 * size
    g.beginPath()
    g.moveTo(x + Math.cos(way) * (far + 17 * size), y + Math.sin(way) * (far + 17 * size))
    g.lineTo(x + Math.cos(way - side) * far, y + Math.sin(way - side) * far)
    g.lineTo(x + Math.cos(way + side) * far, y + Math.sin(way + side) * far)
    g.closePath()
    g.lineJoin = 'round'
    g.lineWidth = 7
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = state & READY ? '#ffd13b' : '#ffffff'
    g.fill()
  }

  function drawEffects(crabs, now) {
    var kept = []
    for (var i = 0; i < effects.length; i++) {
      var effect = effects[i]
      var long = effect.kind === 'plus' ? EFFECT_MS * 2.4 : EFFECT_MS
      var part = (now - effect.at) / long
      if (part >= 1) continue
      kept.push(effect)
      if (effect.kind === 'plus') {
        g.globalAlpha = part < 0.7 ? 1 : (1 - part) / 0.3
        g.drawImage(plusOne, crabs[effect.by * FIELDS] - 45, crabs[effect.by * FIELDS + 1] - 118 - (still ? 0 : part * 22))
        g.globalAlpha = 1
      } else burst(g, effect.x, effect.y, 1 - part, effect.kind === 3 ? 11 : 7, effect.kind === 3 ? '#ffd13b' : effect.kind === 2 ? INK : '#ffffff')
    }
    effects = kept
  }

  root.HafaGames.add('sumo', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
