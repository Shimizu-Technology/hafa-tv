/* The TV's part of Coconut Catch, in the style an old TV browser reads. It also has the basket the phone draws:
 * phone.js loads this file too and uses only HafaCoconutArt.
 *
 * What moves in a wave, at most: 8 baskets, 16 things in the air (17 with the giant one), 3 gulls. All of them are
 * pictures made once and copied. The beach is one picture, and the canoe is painted again only when it changes.
 */
(function (root) {
  'use strict'

  // Turn this down on a slow TV. 2: everything. 1: no coconuts flying to the canoe and no sparks. 0: no shadows and
  // no names either. Never more than 8 coconuts fly and 8 sparks show at once.
  var EXTRAS = 2

  // --- Pictures: eight baskets ---

  var INK = '#1a2332'
  var CREAM = '#fff6e5'
  var GOLD = '#ffd13b'
  // The colours and patterns of games/look/palette.mjs: told apart by everybody, also without the colour.
  var PAINTS = [
    { name: 'coral with dots', colour: '#c72646', light: '#ff8096', deep: '#4b0e1a', mark: 'rgba(255,255,255,0.72)', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294f0', light: '#7ccbff', deep: '#06304f', mark: 'rgba(255,255,255,0.72)', shape: 'waves' },
    { name: 'yellow with stripes', colour: '#b58e00', light: '#ffd13b', deep: '#3b2e00', mark: 'rgba(26,35,50,0.45)', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#7149f5', light: '#bba3ff', deep: '#251558', mark: 'rgba(255,255,255,0.6)', shape: 'diamonds' },
    { name: 'dark green with zigzags', colour: '#007c70', light: '#6bead6', deep: '#00332e', mark: 'rgba(255,255,255,0.62)', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#f0489a', light: '#ff99cb', deep: '#55122f', mark: 'rgba(26,35,50,0.55)', shape: 'rings' },
    { name: 'green with a grid', colour: '#1fa65e', light: '#72e8a4', deep: '#093a20', mark: 'rgba(26,35,50,0.45)', shape: 'grid' },
    { name: 'brown with bars', colour: '#ad6306', light: '#ffa966', deep: '#3b2102', mark: 'rgba(255,255,255,0.62)', shape: 'bars' }
  ]
  var BASKET_HIGH = 62

  function newCanvas(width, height) {
    var canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }

  function line(c, points) {
    c.beginPath()
    c.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.stroke()
  }

  function dot(c, x, y, r) {
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fill()
  }

  // An oval without c.ellipse, which the oldest browsers don't have.
  function oval(c, x, y, wide, high) {
    c.save()
    c.translate(x, y)
    c.scale(wide, high)
    c.beginPath()
    c.arc(0, 0, 1, 0, Math.PI * 2)
    c.restore()
  }

  function star(c, x, y, r) {
    c.beginPath()
    for (var i = 0; i < 10; i++) {
      var way = -Math.PI / 2 + i * Math.PI / 5
      var far = i % 2 ? r * 0.48 : r
      c.lineTo(x + Math.cos(way) * far, y + Math.sin(way) * far)
    }
    c.closePath()
  }

  // A pattern over `wide` by `high`, from the middle outwards, so it's the same on both sides of a number.
  var SHAPES = {
    dots: function (c, w, h) {
      for (var y = 8, row = 0; y < h; y += 13, row++) for (var x = -w - (row % 2) * 9; x < w; x += 18) dot(c, x, y, 4)
    },
    waves: function (c, w, h) {
      for (var y = 10; y < h; y += 15) {
        c.beginPath()
        c.moveTo(-w, y)
        for (var x = -w; x < w; x += 20) c.bezierCurveTo(x + 6, y - 9, x + 14, y + 9, x + 20, y)
        c.stroke()
      }
    },
    stripes: function (c, w, h) { for (var x = -w - h; x < w; x += 17) line(c, [x, h, x + h, 0]) },
    diamonds: function (c, w, h) {
      for (var x = -w; x < w; x += 22) {
        c.beginPath()
        c.moveTo(x, 8)
        c.lineTo(x + 9, h / 2)
        c.lineTo(x, h - 8)
        c.lineTo(x - 9, h / 2)
        c.fill()
      }
    },
    zigzags: function (c, w, h) {
      for (var y = 14; y < h + 8; y += 16) {
        var points = []
        for (var x = -w, up = 0; x <= w; x += 11, up++) points.push(x, y - (up % 2) * 9)
        line(c, points)
      }
    },
    rings: function (c, w, h) {
      for (var x = -w; x < w; x += 24) {
        c.beginPath()
        c.arc(x, h * 0.42, 7.5, 0, Math.PI * 2)
        c.stroke()
      }
    },
    grid: function (c, w, h) {
      for (var x = -w + 6; x < w; x += 15) line(c, [x, 0, x, h])
      for (var y = 10; y < h; y += 15) line(c, [-w, y, w, y])
    },
    bars: function (c, w, h) { for (var y = 10; y < h; y += 13) line(c, [-w, y, w, y]) }
  }

  // A basket with its animal in it. 0, 0 is the middle of the rim, where a coconut goes in.
  function drawBasket(c, slot, face, half) {
    var paint = PAINTS[slot]
    c.lineCap = c.lineJoin = 'round'
    oval(c, 0, 0, half - 4, 11)
    c.fillStyle = '#543018'
    c.fill()
    c.lineWidth = 7
    c.strokeStyle = INK
    c.stroke()
    var size = Math.min(64, half * 1.7)
    if (face) c.drawImage(face, -size / 2, 14 - size, size, size)
    else {
      c.fillStyle = CREAM
      for (var side = -1; side <= 1; side += 2) {
        c.fillStyle = INK
        dot(c, side * 11, -12, 11)
        c.fillStyle = CREAM
        dot(c, side * 11, -12, 8)
        c.fillStyle = INK
        dot(c, side * 11, -10, 4)
      }
    }
    function front() {
      c.beginPath()
      c.moveTo(-half + 3, 2)
      c.quadraticCurveTo(0, 22, half - 3, 2)
      c.lineTo(half * 0.76, BASKET_HIGH - 8)
      c.quadraticCurveTo(half * 0.72, BASKET_HIGH, half * 0.55, BASKET_HIGH)
      c.lineTo(-half * 0.55, BASKET_HIGH)
      c.quadraticCurveTo(-half * 0.72, BASKET_HIGH, -half * 0.76, BASKET_HIGH - 8)
      c.closePath()
    }
    front()
    c.fillStyle = paint.colour
    c.fill()
    c.save()
    c.clip()
    c.fillStyle = c.strokeStyle = paint.mark
    c.lineWidth = 5
    SHAPES[paint.shape](c, half, BASKET_HIGH)
    c.restore()
    front()
    c.lineWidth = 6
    c.strokeStyle = INK
    c.stroke()
    // The rim in front.
    c.beginPath()
    c.moveTo(-half + 1, 0)
    c.quadraticCurveTo(0, 22, half - 1, 0)
    c.lineWidth = 14
    c.strokeStyle = INK
    c.stroke()
    c.lineWidth = 7
    c.strokeStyle = paint.light
    c.stroke()
  }

  function box(c, left, top, width, height, round, colour) {
    c.beginPath()
    c.moveTo(left + round, top)
    c.arcTo(left + width, top, left + width, top + height, round)
    c.arcTo(left + width, top + height, left, top + height, round)
    c.arcTo(left, top + height, left, top, round)
    c.arcTo(left, top, left + width, top, round)
    c.closePath()
    c.fillStyle = colour
    c.fill()
  }

  // A phone and where to touch it, on a basket that nobody has moved yet in this wave. The phone shows it too.
  function phoneToTouch(size) {
    var canvas = newCanvas(68 * size, 40 * size)
    var c = canvas.getContext('2d')
    c.scale(size, size)
    box(c, 21, 0, 26, 40, 6, INK)
    box(c, 24, 4, 20, 32, 3, '#ffffff')
    c.fillStyle = c.strokeStyle = '#c72646'
    dot(c, 34, 22, 4)
    c.lineWidth = 2
    c.beginPath()
    c.arc(34, 22, 8, 0, Math.PI * 2)
    c.stroke()
    return canvas
  }

  // Where things are, by how long they've been falling. The same as heightOf in rules.mjs.
  var TOP = 96
  var RIM = 398
  var SAND = 462
  var HANG = 13
  var KIND_FALL = [1, 0.86, 1.15, 1.6]
  var BOUNCE = 42
  var BOUNCE_HIGH = 190
  function heightOf(kind, way, age, fall) {
    if (way !== 0) return SAND - 4 * BOUNCE_HIGH * (age / BOUNCE) * (1 - age / BOUNCE)
    var part = Math.max(0, age - HANG) / (fall * KIND_FALL[kind])
    return TOP + (RIM - TOP) * (0.55 * part + 0.45 * part * part)
  }

  root.HafaCoconutArt = { PAINTS: PAINTS, drawBasket: drawBasket, phoneToTouch: phoneToTouch, heightOf: heightOf }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  var GOAL = 'Catch coconuts. Fill the canoe!'
  var GOAL_SOLO = 'Catch the most coconuts!'
  var RAIN_SECONDS = 9
  var GULL_SPEED = 7 // pixels a step, as in rules.mjs
  var STAR_MARKS = [0.4, 0.7, 1]
  var STAR_WORDS = ['On to the next wave!', 'One star!', 'Two stars!', 'Three stars!']
  var STAR_WORDS_LAST = ['Off it sails!', 'One star!', 'Two stars!', 'A full canoe!']
  var NAMES_MS = 2500
  var YOU_MS = 6000
  var WOBBLE_MS = 300
  var TOUCH_WIDE = 172
  var TALLY_MS = 2700 // TALLY_MS in rules.mjs less 900
  var FILES = ['coconut.svg', 'golden.svg', 'crab.svg', 'gull.svg', 'palm.svg', 'bow.svg']
  var COCONUT = 0
  var GOLDEN = 1
  var CRAB = 2
  var GIANT = 3
  var GIANT_WORTH = 5 // As GIANT in rules.mjs.
  var SIZES = [60, 66, 72, 150]
  var SPRITE_WIDE = 180
  var SPRITE_HIGH = 130
  var SPRITE_RIM = 58

  var still // Somebody asked for less movement.
  var ctx, view, g, stage, cover, wordsEl, clockEl, shoutEl
  var files, faces, avatars, beach, things, shadow, sprites, tags, names, spritesKey, pops, touchTag, touchWords
  var boat, boatKey, seats, sums
  var clock, startedAt, wobbles, spots, hinted, flying, sparks, giantSeen, starsSeen, coverKey, timers, demo

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    var top = ctx.el('div', 'coconut-top')
    wordsEl = ctx.el('div', 'coconut-words')
    clockEl = ctx.el('div', 'coconut-clock')
    top.appendChild(wordsEl)
    top.appendChild(clockEl)
    to.appendChild(top)
    stage = ctx.el('div', 'coconut-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'coconut-cover')
    cover.hidden = true
    stage.appendChild(cover)
    view = null
    shoutEl = null
    coverKey = null
    spritesKey = null
    timers = []
    demo = null
    faces = {}
    avatars = {} // By player, also of someone who left.
    pops = {}
    beach = newCanvas(960, 540)
    boat = newCanvas(960, 90)
    shadow = newCanvas(80, 20)
    var s = shadow.getContext('2d')
    s.fillStyle = 'rgba(26,35,50,0.28)'
    oval(s, 40, 10, 38, 9)
    s.fill()
    touchTag = phoneToTouch(1)
    files = {}
    for (var i = 0; i < FILES.length; i++) loadFile(FILES[i])
    makePictures()
    clearWave()
    g.drawImage(beach, 0, 0)
  }

  function unmount() {
    clearCover()
  }

  function ready(img) {
    return img && img.complete && img.naturalWidth ? img : null
  }

  function loadFile(name) {
    files[name] = ctx.art(name)
    files[name].onload = function () {
      makePictures()
      boatKey = null
      if (view && !cover.hidden) drawCover()
    }
  }

  function makePictures() {
    drawBeach(beach.getContext('2d'))
    things = []
    for (var kind = 0; kind < SIZES.length; kind++) {
      var size = SIZES[kind]
      var canvas = newCanvas(size, size)
      var img = ready(files[['coconut.svg', 'golden.svg', 'crab.svg', 'golden.svg'][kind]])
      if (img) canvas.getContext('2d').drawImage(img, 0, 0, size, size)
      things.push(canvas)
    }
    var gull = newCanvas(92, 92)
    if (ready(files['gull.svg'])) gull.getContext('2d').drawImage(files['gull.svg'], 0, 0, 92, 92)
    things.gull = gull
  }

  // Everything that never moves. The far part is pale, so nothing brown gets lost in front of it.
  function drawBeach(c) {
    c.fillStyle = '#a9e2f7'
    c.fillRect(0, 0, 960, 540)
    c.fillStyle = '#d6f3fb'
    c.fillRect(0, 170, 960, 120)
    c.fillStyle = '#58c4dc'
    c.fillRect(0, 286, 960, 60)
    c.fillStyle = '#8fdce8'
    c.fillRect(0, 306, 960, 40)
    c.strokeStyle = '#ffffff'
    c.lineWidth = 5
    c.lineCap = 'round'
    for (var x = 30; x < 960; x += 130) line(c, [x, 312 + x % 4 * 5, x + 46, 312 + x % 4 * 5])
    var palm = ready(files['palm.svg'])
    if (palm) {
      for (var i = 0; i < 4; i++) {
        c.save()
        c.translate(120 + i * 240, 0)
        c.scale(i % 2 ? -1 : 1, 1)
        c.drawImage(palm, -200, -34 + i % 2 * 10, 400, 400)
        c.restore()
      }
      // Only the leaves stay strong.
      c.fillStyle = 'rgba(214,243,251,0.17)'
      for (var haze = 0; haze < 6; haze++) c.fillRect(0, 148 + haze * 8, 960, 192 - haze * 8)
    }
    c.fillStyle = '#f7e3b8'
    c.beginPath()
    c.moveTo(0, 350)
    c.bezierCurveTo(240, 326, 420, 346, 560, 338)
    c.bezierCurveTo(720, 328, 840, 344, 960, 334)
    c.lineTo(960, 540)
    c.lineTo(0, 540)
    c.fill()
    c.fillStyle = '#ecd19a'
    for (var n = 0; n < 46; n++) dot(c, (n * 211 + 40) % 960, 362 + (n * 67) % 104, 2 + n % 3)
    // The water in front, where the canoe is.
    c.fillStyle = '#ffffff'
    wave(c, 474)
    c.fillStyle = '#2fa9cf'
    wave(c, 481)
    c.fillStyle = '#1f86b4'
    c.fillRect(0, 520, 960, 20)
  }

  function wave(c, y) {
    c.beginPath()
    c.moveTo(0, y)
    for (var x = 0; x < 960; x += 80) c.bezierCurveTo(x + 26, y - 9, x + 54, y + 9, x + 80, y)
    c.lineTo(960, 540)
    c.lineTo(0, 540)
    c.fill()
  }

  function clearWave() {
    clock = null
    startedAt = 0
    wobbles = [] // When each basket last caught something.
    spots = [] // Where each one is on the screen.
    hinted = [] // And whether it says to touch the phone.
    flying = []
    sparks = []
    seats = []
    sums = [] // What each has so far, with the waves before.
    tags = []
    giantSeen = false
    starsSeen = null
    boatKey = null
  }

  // --- Who is who ---

  function playerOf(i) {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.baskets[i].id) return view.players[n]
    return null
  }

  // A computer basket has no player, and a name from the rules.
  function isRival(i) {
    return view.baskets[i].id === null
  }

  // The name beside the waves won, or nothing: whoever played alone against the computer can have left since.
  function soloName() {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.solo) return ctx.name(view.players[n])
    return ''
  }

  function keyOf(i) {
    return isRival(i) ? 'rival' + view.baskets[i].slot : view.baskets[i].id
  }

  // It gets an animal nobody has, and keeps it while that's so.
  function rivalAvatar(i) {
    var taken = {}
    var n
    for (n = 0; n < view.players.length; n++) taken[view.players[n].avatar] = true
    for (n = 0; n < view.baskets.length; n++) if (n !== i && isRival(n)) taken[avatars[keyOf(n)]] = true
    if (avatars[keyOf(i)] && !taken[avatars[keyOf(i)]]) return avatars[keyOf(i)]
    for (n = 1; n < 12; n++) if (!taken[animal(n)]) break
    return animal(n)
  }

  function animal(n) {
    return 'avatar-' + (n < 10 ? '0' : '') + n
  }

  function nameOf(i) {
    if (isRival(i)) return view.baskets[i].name
    var player = playerOf(i)
    return player ? ctx.name(player) : '' // They left. What they caught stays.
  }

  function shorten(name) {
    var letters = Array.from ? Array.from(name) : name.split('')
    return letters.length > 12 ? letters.slice(0, 11).join('') + '…' : name
  }

  function faceOf(id) {
    return ready(faces[avatars[id]])
  }

  function loadFace(avatar) {
    faces[avatar] = ctx.art(avatar)
    faces[avatar].onload = function () {
      if (!view) return
      spritesKey = null
      boatKey = null
      makeSprites()
      if (!cover.hidden) drawCover()
    }
  }

  function makeSprites() {
    var key = [view.half]
    var i
    for (i = 0; i < view.players.length; i++) {
      var player = view.players[i]
      avatars[player.id] = player.avatar
      if (!faces[player.avatar]) loadFace(player.avatar)
    }
    for (i = 0; i < view.baskets.length; i++) {
      var id = keyOf(i)
      if (isRival(i)) avatars[id] = rivalAvatar(i)
      if (avatars[id] && !faces[avatars[id]]) loadFace(avatars[id])
      key.push(view.baskets[i].slot + (avatars[id] || '') + (faceOf(id) ? 1 : 0) + nameOf(i))
    }
    if (key.join() === spritesKey) return
    spritesKey = key.join()
    sprites = []
    names = []
    pops = {}
    touchWords = []
    for (i = 0; i < view.baskets.length; i++) {
      sprites.push([])
      names.push(wordsOf(shorten(nameOf(i)), 23, 210, 38))
      if (isRival(i)) names[i] = withTag(names[i])
      if (isMine(i)) names[i] = wordsOf('You', 46, 210, 58)
    }
  }

  // Only on the page of somebody who plays from far away: the picture is theirs alone, and `you` is in it. A TV has none.
  function isMine(i) {
    return Boolean(view.you) && view.baskets[i].id === view.you.id
  }

  function withTag(name) {
    var canvas = newCanvas(210, 58)
    var c = canvas.getContext('2d')
    var tag = wordsOf('Computer', 18, 210, 28, GOLD)
    c.drawImage(name, 0, 0)
    c.drawImage(tag, 0, 30)
    canvas.half = Math.max(name.half, tag.half)
    return canvas
  }

  // Each basket is painted once, and once more when it's a wide one.
  function spriteOf(i, wide) {
    if (!sprites[i][wide]) {
      var canvas = newCanvas(SPRITE_WIDE, SPRITE_HIGH)
      var c = canvas.getContext('2d')
      c.translate(SPRITE_WIDE / 2, SPRITE_RIM)
      drawBasket(c, view.baskets[i].slot, faceOf(keyOf(i)), Math.round(view.half * (!wide ? 1 : view.together ? 1.4 : 1.65)))
      sprites[i][wide] = canvas
    }
    return sprites[i][wide]
  }

  // White words with a dark edge, on a canvas of their own: a TV is slow at writing.
  function wordsOf(text, high, width, height, colour) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = high / 3.4
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2 + 1)
    c.fillStyle = colour || '#ffffff'
    c.fillText(text, width / 2, height / 2 + 1)
    canvas.half = Math.min(width, c.measureText(text).width + high / 3) / 2
    return canvas
  }

  // What a basket just got, in its colour and with its animal: baskets may lie over each other.
  function popOf(text, i) {
    if (!pops[text + i]) {
      var canvas = wordsOf(text, 32, 240, 48, PAINTS[view.baskets[i].slot].light)
      var face = faceOf(keyOf(i))
      if (face) canvas.getContext('2d').drawImage(face, 120 - canvas.half - 40, 4, 40, 40)
      pops[text + i] = canvas
    }
    return pops[text + i]
  }

  // With their animal and in their colour: another basket may stand in front of theirs.
  function wordsToTouch(i) {
    if (!touchWords[i]) {
      var canvas = touchWords[i] = newCanvas(TOUCH_WIDE, 60)
      var c = canvas.getContext('2d')
      var colour = PAINTS[view.baskets[i].slot].light
      var face = faceOf(view.baskets[i].id)
      c.drawImage(wordsOf('Touch your', 21, 130, 32, colour), 42, 0)
      c.drawImage(wordsOf('phone', 21, 130, 32, colour), 42, 24)
      if (face) c.drawImage(face, 0, 8, 46, 46)
    }
    return touchWords[i]
  }

  // --- The canoe ---

  var LOAD_LEFT = 196
  var LOAD_WIDE = 568

  // From the left to the right the canoe is a measure, with its stars where they're earned. `size` 1 is 960 wide.
  function drawCanoe(c, load, goal, stars, hulls) {
    var part = Math.min(1, load / goal)
    var nut = things[COCONUT]
    var i
    if (hulls) {
      for (i = 0; i < 3; i++) {
        var row = 30 - (i === 2 ? 1 : i)
        var y = [18, 3, -9][i]
        // The third row only when it's more than full.
        var full = i === 2 ? Math.min(1, Math.max(0, load / goal - 1) * 4) : part
        for (var n = 0; n < row; n++) {
          var at = (n + 0.5 + (i % 2) * 0.5) / 30
          if (at <= full) c.drawImage(nut, LOAD_LEFT + at * LOAD_WIDE - 17, y, 34, 34)
        }
      }
    }
    var bow = ready(files['bow.svg'])
    if (bow) {
      c.drawImage(bow, 100, 0, 90, 90)
      c.save()
      c.translate(860, 0)
      c.scale(-1, 1)
      c.drawImage(bow, 0, 0, 90, 90)
      c.restore()
    }
    // The planks between, at the same heights as in bow.svg.
    var k = 90 / 256
    c.fillStyle = '#c87d44'
    c.fillRect(188, 96 * k, 584, 118 * k)
    c.fillStyle = '#f2c58d'
    c.fillRect(188, 119 * k, 584, 10 * k)
    c.fillStyle = '#8f4e24'
    c.fillRect(188, 182 * k, 584, 26 * k)
    c.fillStyle = INK
    c.fillRect(188, 90 * k, 584, 12 * k)
    c.fillRect(188, 208 * k, 584, 12 * k)
    if (!hulls) return
    for (i = 0; i < 3; i++) {
      star(c, LOAD_LEFT + LOAD_WIDE * STAR_MARKS[i] - (i === 2 ? 14 : 0), 55, 18)
      c.lineJoin = 'round'
      c.lineWidth = 6
      c.strokeStyle = INK
      c.stroke()
      c.fillStyle = stars > i ? GOLD : '#6b3a1b'
      c.fill()
    }
  }

  // For yourself: everyone sits in the canoe, whoever has the most in front.
  function drawSeats(c, hidden) {
    drawCanoe(c, 0, 1, 0, false)
    var most = 0
    for (var s = 0; s < seats.length && !hidden; s++) most = Math.max(most, sums[seats[s]])
    for (var n = 0; n < seats.length; n++) {
      var i = seats[n]
      var x = seats.length === 1 ? 480 : 238 + n * 484 / (seats.length - 1)
      var face = faceOf(keyOf(i))
      var first = !hidden && most > 0 && sums[i] === most
      c.fillStyle = first ? GOLD : CREAM
      dot(c, x, 32, 27)
      c.lineWidth = 5
      c.strokeStyle = INK
      c.stroke()
      if (hidden) c.drawImage(wordsOf('?', 38, 50, 50), x - 25, 8)
      else if (face) c.drawImage(face, x - 24, 8, 48, 48)
      if (first) {
        star(c, x + 27, 17, 15)
        c.lineWidth = 6
        c.strokeStyle = INK
        c.stroke()
        c.fillStyle = GOLD
        c.fill()
      }
    }
  }

  function paintBoat(numbers) {
    var secret = numbers[4].length === 0
    var key
    if (view.together) key = numbers[4].join()
    else {
      if (!secret) seats = order(numbers)
      key = seats.join() + secret
      if (!secret) for (var n = 0, top = sums[seats[0]]; n < seats.length; n++) key += top > 0 && sums[seats[n]] === top ? 'x' : '-'
    }
    if (key === boatKey) return
    boatKey = key
    var c = boat.getContext('2d')
    c.clearRect(0, 0, 960, 90)
    if (view.together) drawCanoe(c, numbers[4][0], numbers[4][1], numbers[4][2], true)
    else drawSeats(c, secret)
  }

  function order(numbers) {
    var all = []
    for (var i = 0; i < view.baskets.length; i++) {
      sums[i] = view.had[i] + Math.max(0, numbers[1][i * 3 + 2])
      if (isRival(i) || playerOf(i)) all.push(i)
    }
    // Whoever has the most sits on the left, with the star. Just as many: they stay where they were.
    return all.sort(function (a, b) { return sums[b] - sums[a] || seats.indexOf(a) - seats.indexOf(b) || a - b })
  }

  // --- The live wave ---

  // Every frame says where everything is, so there is nothing to start again. This also comes in the middle of a wave:
  // what was flying flies on. A new wave is cleared in update.
  function scene() {
    boatKey = null
  }

  function frame(numbers) {
    var now = performance.now()
    var events = numbers[5]
    for (var i = 0; i < events.length; i += 3) {
      var kind = events[i]
      var who = events[i + 1]
      var x = events[i + 2]
      if (kind <= 2 || kind === 7) {
        wobbles[who] = now
        if (EXTRAS >= 2 && !still && view.together && flying.length < 8) flying.push({ kind: kind === 1 || kind === 7 ? GOLDEN : COCONUT, x: x, at: now })
        if (kind === 1) spark(who, '+5', now)
        if (kind === 2) spark(who, 'Saved!', now)
        if (kind === 7) spark(who, '+' + GIANT_WORTH, now)
        ctx.sound(kind === 0 ? 'pop' : kind === 2 ? 'good' : 'gold')
      } else if (kind === 3) {
        spark(who, 'Ouch!', now)
        ctx.sound('oops')
      } else if (kind === 4) ctx.sound('bump')
      else if (kind === 6 && EXTRAS >= 1) sparks.push({ crab: true, x: x, at: now })
    }
  }

  // One at a time for each basket, and above a neighbor's, or above a neighbor's hint, when they'd cover each other.
  function spark(who, text, now) {
    if (EXTRAS < 2 && text !== 'Ouch!') return
    var row = 0
    for (var i = sparks.length - 1; i >= 0; i--) {
      if (sparks[i].crab) continue
      if (sparks[i].who === who) sparks.splice(i, 1)
      else if (now - sparks[i].at < 800 && Math.abs(spots[sparks[i].who] - spots[who]) < 180) row = Math.max(row, (sparks[i].row + 1) % 3)
    }
    for (var n = 0; n < spots.length; n++) if (hinted[n] && Math.abs(spots[n] - spots[who]) < 180) row = 2
    if (sparks.length >= 8) sparks.shift()
    sparks.push({ text: text, who: who, row: row, at: now })
  }

  function tellTime(next, numbers) {
    var seconds = next[1]
    if (clock && clock[0] === next[0] && clock[1] === seconds) return
    var before = clock
    clock = [next[0], seconds]
    var rain = next[0] === 1 && seconds <= RAIN_SECONDS
    clockEl.textContent = next[0] === 1 ? seconds : ''
    clockEl.className = rain ? 'coconut-clock is-rain' + (still ? '' : ' beat-' + seconds % 2) : 'coconut-clock'
    if (next[0] === 0) {
      shout(String(seconds), 'is-count')
      wordsEl.textContent = view.together ? GOAL : GOAL_SOLO
      ctx.sound('tick')
      return
    }
    if (next[0] === 1 && before && before[0] === 0) {
      startedAt = performance.now()
      shout('Catch!', 'is-word is-short is-high')
      ctx.sound('go')
    } else if (rain && seconds === RAIN_SECONDS && before) {
      shout(view.last ? 'Golden rain!' : 'Coconut rain!', 'is-word is-short is-high')
      ctx.sound('gold')
    } else if (next[0] === 2 && !view.last) shout('Last ones!', 'is-word is-short is-high')
    else if (rain && seconds <= 5) ctx.sound('tick')
    if (!view.together) wordsEl.textContent = numbers[4].length ? 'The star has the most' : 'Who has the most?'
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'coconut-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  function draw(from, to, mix) {
    var now = performance.now()
    var steps = (to[0][2] - from[0][2]) * mix
    var i
    tellTime(from[0], from)
    paintBoat(from)
    if (view.together && clock[0] > 0) tellLoad(from[4])
    g.drawImage(beach, 0, 0)
    drawGulls(from[3], steps, now)
    if (EXTRAS >= 1) drawShadows(from[2], steps)
    // Wide ones behind, whoever just caught something in front of them, and whoever is tipped over on top.
    // The computer's are behind everybody's, so nobody loses their own.
    for (var layer = -5; layer < 5; layer++) {
      for (i = 0; i < view.baskets.length; i++) if (layerOf(i, to[1], now) === layer) drawPlayer(i, from[1], to[1], mix, now)
    }
    drawNames(to[1], now)
    drawMyArrow(to[1], now)
    drawThings(from[2], steps, now)
    g.drawImage(boat, 0, 454)
    drawFlying(now, from[4])
    drawSparks(now)
    if (clock[0] === 1 && clock[1] <= RAIN_SECONDS) {
      g.strokeStyle = 'rgba(255,209,59,' + (still ? 0.9 : 0.6 + 0.4 * Math.sin(now / 1000 * Math.PI * 4)).toFixed(2) + ')'
      g.lineWidth = 14
      g.strokeRect(0, 0, 960, 540)
    }
  }

  function tellLoad(numbers) {
    var words = numbers[0] + ' of ' + numbers[1] + ' coconuts'
    if (wordsEl.textContent !== words) wordsEl.textContent = words
    if (starsSeen !== null && numbers[2] > starsSeen) {
      shout(STAR_WORDS_LAST[numbers[2]], 'is-word is-short is-high')
      ctx.sound('win')
    }
    starsSeen = numbers[2]
  }

  function layerOf(i, baskets, now) {
    var state = baskets[i * 3 + 1]
    if (isMine(i)) return 4 // In front of everybody.
    if (isRival(i)) return state & 1 ? -1 : wobbles[i] && now - wobbles[i] < WOBBLE_MS ? -2 : -3
    if (state & 1) return 4
    if (wobbles[i] && now - wobbles[i] < WOBBLE_MS) return 3
    return state & 18 ? 0 : state & 8 ? 1 : 2
  }

  function drawPlayer(i, from, to, mix, now) {
    var at = i * 3
    var x = spots[i] = from[at] + (to[at] - from[at]) * mix
    var state = to[at + 1]
    var lean = Math.max(-0.16, Math.min(0.16, (to[at] - from[at]) * 0.006))
    // Wide and low for a moment, like jelly.
    var since = wobbles[i] ? (now - wobbles[i]) / WOBBLE_MS : 1
    var squash = since < 1 && !still ? Math.sin(since * Math.PI * 3) * (1 - since) * 0.16 : 0
    var tipped = state & 1
    if (state & 18) g.globalAlpha = state & 2 ? 0.4 : 0.6
    g.save()
    if (tipped) {
      g.translate(x, SAND - 38)
      g.rotate(1.75 + (still ? 0 : Math.sin(now / 90) * 0.07))
      g.translate(0, -34)
    } else {
      // A basket with a thumb on it hops until it starts, so everybody finds their own.
      g.translate(x, SAND - (clock[0] === 0 && state & 4 && !still ? Math.abs(Math.sin(now / 110)) * 12 : 0))
      g.rotate(still ? 0 : lean)
      g.scale(1 + squash, 1 - squash)
      g.translate(0, RIM - SAND)
    }
    g.drawImage(spriteOf(i, state & 8 ? 1 : 0), -SPRITE_WIDE / 2, -SPRITE_RIM)
    if (!tipped) g.drawImage((state & 18) === 16 ? touchTag : tagOf(i, to[at + 2]), -34, 20)
    g.restore()
    g.globalAlpha = 1
    if (tipped) g.drawImage(things[CRAB], x - 78, SAND - 88 - (still ? 0 : Math.abs(Math.sin(now / 130)) * 8), 64, 64)
  }

  // Above the baskets: the names until everybody has found their own, and then what to do for whoever hasn't touched
  // their phone. Where baskets stand close together they go on lines above each other, and never over another one.
  function drawNames(baskets, now) {
    var naming = EXTRAS >= 1 && (clock[0] === 0 || now - startedAt < NAMES_MS)
    var lines = [[], [], [], []]
    var high = 27
    for (var n = 0; n < view.baskets.length; n++) if (isRival(n)) high = 54 // Its name has a second line.
    for (var m = 0; m < view.baskets.length; m++) {
      if (isMine(m)) for (var l = 0; l < lines.length; l++) lines[l].push([spots[m] - 60, spots[m] + 60]) // drawMyArrow
    }
    for (var i = 0; i < view.baskets.length; i++) {
      var state = baskets[i * 3 + 1]
      hinted[i] = !naming && (state & 18) === 16
      if (isMine(i) || state & 2 || (!naming && !(state & 16))) continue
      var half = naming ? names[i].half : TOUCH_WIDE / 2
      var x = Math.max(half + 4, Math.min(956 - half, spots[i]))
      for (var row = 0; row < lines.length; row++) {
        if (!isFree(lines[row], x - half, x + half)) continue
        lines[row].push([x - half, x + half])
        if (naming) g.drawImage(names[i], x - 105, 352 - names[i].height - row * high)
        else g.drawImage(wordsToTouch(i), x - TOUCH_WIDE / 2, 290 - row * 50)
        break
      }
    }
  }

  // Over your own basket all the time, with "You" until you've found it.
  function drawMyArrow(baskets, now) {
    for (var i = 0; i < view.baskets.length; i++) {
      if (!isMine(i) || baskets[i * 3 + 1] & 1) continue
      var x = spots[i]
      var y = 356
      g.beginPath()
      g.moveTo(x - 24, y - 26)
      g.lineTo(x + 24, y - 26)
      g.lineTo(x, y)
      g.closePath()
      g.lineJoin = 'round'
      g.lineWidth = 12
      g.strokeStyle = INK
      g.stroke()
      g.fillStyle = '#ffffff'
      g.fill()
      if (clock[0] === 0 || now - startedAt < YOU_MS) g.drawImage(names[i], Math.max(names[i].half, Math.min(960 - names[i].half, x)) - 105, y - 90)
    }
  }

  function isFree(line, left, right) {
    for (var i = 0; i < line.length; i++) if (left < line[i][1] && right > line[i][0]) return false
    return true
  }

  // How many, on the front of the basket: for yourself with the waves before, as the star counts them. Painted again
  // only when it changes.
  function tagOf(i, caught) {
    var count = caught < 0 || view.together ? caught : view.had[i] + caught
    if (!tags[i] || tags[i].count !== count) {
      tags[i] = wordsOf(count < 0 ? '?' : String(count), 30, 68, 40)
      tags[i].count = count
    }
    return tags[i]
  }

  function drawThings(list, steps, now) {
    for (var i = 0; i < list.length; i += 4) {
      var kind = list[i]
      var way = list[i + 2]
      var age = list[i + 3] + steps
      var x = list[i + 1] + way * steps
      var y = heightOf(kind, way, age, view.fall)
      var size = SIZES[kind]
      if (kind === GIANT && !giantSeen) {
        giantSeen = true
        shout(view.together ? 'Everybody under it!' : 'The giant one: ' + GIANT_WORTH + '!', 'is-word is-high')
        ctx.sound('win')
      }
      if (way === 0 && age < HANG && !still) x += Math.sin(now / 22) * 4 // It shakes before it falls.
      if (way !== 0 && EXTRAS >= 1 && !still) {
        g.save()
        g.translate(x, y)
        g.rotate(way * age * 0.05)
        g.drawImage(things[kind], -size / 2, -size / 2)
        g.restore()
      } else g.drawImage(things[kind], x - size / 2, y - size / 2)
    }
  }

  // Where it will land, darker as it comes closer.
  function drawShadows(list, steps) {
    for (var i = 0; i < list.length; i += 4) {
      var y = heightOf(list[i], list[i + 2], list[i + 3] + steps, view.fall)
      var near = Math.max(0.25, Math.min(1, (y - TOP) / (SAND - TOP))) * (list[i] === GIANT ? 2 : 1)
      g.drawImage(shadow, list[i + 1] + list[i + 2] * steps - 40 * near, SAND - 8 * near, 80 * near, 20 * near)
    }
  }

  function drawGulls(list, steps, now) {
    for (var i = 0; i < list.length; i += 3) {
      var x = list[i] + list[i + 1] * GULL_SPEED * steps
      var y = 58 + (still ? 0 : Math.sin(now / 140) * 5)
      if (list[i + 2]) g.drawImage(things[CRAB], x - 32, y + 14, 64, 64)
      g.save()
      g.translate(x, y)
      g.scale(list[i + 1], 1)
      g.drawImage(things.gull, -46, -46)
      g.restore()
    }
  }

  // From a basket into the canoe.
  function drawFlying(now, load) {
    while (flying.length > 0 && now - flying[0].at > 460) flying.shift()
    var end = LOAD_LEFT + LOAD_WIDE * Math.min(1, load.length ? load[0] / load[1] : 0)
    for (var i = 0; i < flying.length; i++) {
      var part = (now - flying[i].at) / 460
      var x = flying[i].x + (end - flying[i].x) * part
      var y = 396 + 92 * part - Math.sin(part * Math.PI) * 74
      g.drawImage(things[flying[i].kind], x - 17, y - 17, 34, 34)
    }
  }

  function drawSparks(now) {
    while (sparks.length > 0 && now - sparks[0].at > 800) sparks.shift()
    for (var i = 0; i < sparks.length; i++) {
      var part = (now - sparks[i].at) / 800
      if (part > 1) continue
      if (sparks[i].crab) {
        // A crab nobody caught walks off into the water.
        var side = sparks[i].x < 480 ? -1 : 1
        g.globalAlpha = 1 - part * part
        g.drawImage(things[CRAB], sparks[i].x - 30 + (still ? 0 : side * part * 70), SAND - 42 + part * 16, 60, 60)
      } else {
        var out = 1 - (1 - part) * (1 - part)
        g.globalAlpha = part < 0.6 ? 1 : (1 - part) / 0.4
        g.drawImage(popOf(sparks[i].text, sparks[i].who), Math.max(90, Math.min(870, spots[sparks[i].who])) - 120, 312 - sparks[i].row * 38 - (still ? 0 : out * 30))
      }
    }
    g.globalAlpha = 1
  }

  // --- Between the waves ---

  function update(next) {
    var before = view
    view = next
    makeSprites()
    if (!before || before.stageNumber !== view.stageNumber) {
      clockEl.className = 'coconut-clock'
      clockEl.textContent = ''
      wordsEl.textContent = ''
      shout('')
      if (view.step === 'play') {
        clearWave()
        clearCover()
      }
    }
    drawCover()
    stage.parentNode.className = stage.parentNode.className.replace(/ is-\w+/g, '') + ' is-' + view.step
  }

  function clearCover() {
    for (var i = 0; i < timers.length; i++) clearTimeout(timers[i])
    timers = []
    if (demo) cancelAnimationFrame(demo)
    demo = null
    cover.hidden = true
    cover.textContent = ''
    coverKey = null
  }

  // The cover is made anew only when something on it is different.
  function drawCover() {
    if (view.step === 'play') return
    var key = [view.step, view.stageNumber, spritesKey]
    for (var i = 0; i < FILES.length; i++) key.push(ready(files[FILES[i]]) ? 1 : 0)
    if (key.join() === coverKey) return
    var again = coverKey !== null && coverKey.indexOf(view.step + ',' + view.stageNumber) === 0
    clearCover()
    coverKey = key.join()
    cover.className = 'coconut-cover is-' + view.step + (again ? ' is-again' : '')
    cover.hidden = false
    if (view.step === 'ready') showReady()
    if (view.step === 'tally' || view.step === 'count') showCounts(view.step === 'tally' && !again)
    if (view.step === 'titles') showTitles(!again)
  }

  function portrait(slot, id, className) {
    var canvas = newCanvas(260, 190)
    var c = canvas.getContext('2d')
    canvas.className = className || 'coconut-portrait'
    c.translate(130, 84)
    c.scale(1.45, 1.45)
    drawBasket(c, slot, faceOf(id), 50)
    return canvas
  }

  function people() {
    var here = []
    for (var i = 0; i < view.baskets.length; i++) if (nameOf(i)) here.push(i)
    return here
  }

  // How to play, in one moving picture, and everyone's basket.
  function showReady() {
    cover.appendChild(ctx.el('div', 'coconut-goal', view.together ? GOAL : GOAL_SOLO))
    var picture = newCanvas(900, 320)
    picture.className = 'coconut-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Slide your thumb on the phone and your basket goes to the same place')
    cover.appendChild(picture)
    var row = ctx.el('div', 'coconut-people' + (people().length > 5 ? ' is-many' : ''))
    var here = people()
    for (var n = 0; n < here.length; n++) {
      var card = ctx.el('div', 'coconut-who')
      card.appendChild(portrait(view.baskets[here[n]].slot, keyOf(here[n])))
      card.appendChild(ctx.el('div', 'coconut-name', nameOf(here[n])))
      if (view.alone || isRival(here[n])) card.appendChild(ctx.el('div', 'coconut-tag', isRival(here[n]) ? 'Computer' : '\u00a0'))
      row.appendChild(card)
    }
    cover.appendChild(row)
    playDemo(picture)
  }

  // Three coconuts, left, right, left, and a crab it steps away from. x goes from -1 to 1.
  var DEMO = [{ x: -0.7, at: 0.9, kind: COCONUT }, { x: 0.55, at: 1.9, kind: GOLDEN }, { x: 0.45, at: 2.9, kind: CRAB }, { x: -0.35, at: 3.5, kind: COCONUT }]
  var DEMO_SECONDS = 4.3
  var DEMO_WAY = [[0, 0], [0.8, -0.7], [1.2, -0.7], [1.8, 0.55], [2.2, 0.55], [2.7, -0.35], [4.3, -0.35]] // [second, x]

  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var basket = newCanvas(SPRITE_WIDE, SPRITE_HIGH)
    var b = basket.getContext('2d')
    b.translate(SPRITE_WIDE / 2, SPRITE_RIM)
    if (view.baskets.length > 0) drawBasket(b, view.baskets[0].slot, faceOf(view.baskets[0].id), 50)
    var colour = PAINTS[view.baskets.length > 0 ? view.baskets[0].slot : 0]
    var began = performance.now()

    function wayAt(seconds) {
      for (var i = 1; i < DEMO_WAY.length; i++) {
        if (seconds > DEMO_WAY[i][0]) continue
        var part = (seconds - DEMO_WAY[i - 1][0]) / (DEMO_WAY[i][0] - DEMO_WAY[i - 1][0])
        part = part * part * (3 - 2 * part)
        return DEMO_WAY[i - 1][1] + (DEMO_WAY[i][1] - DEMO_WAY[i - 1][1]) * part
      }
      return DEMO_WAY[DEMO_WAY.length - 1][1]
    }

    function paint(seconds) {
      var x = wayAt(seconds)
      c.clearRect(0, 0, 900, 320)
      // A phone with a thumb on it.
      box(c, 30, 20, 200, 292, 28, '#ffffff')
      box(c, 41, 31, 178, 270, 19, colour.deep)
      c.fillStyle = 'rgba(255,255,255,0.28)'
      c.fillRect(56, 172, 148, 8)
      c.fillStyle = colour.light
      dot(c, 130 + x * 56, 176, 27)
      c.save()
      c.translate(130 + x * 56, 176)
      c.rotate(-0.3)
      box(c, -19, -20, 38, 150, 19, INK)
      box(c, -15, -16, 30, 142, 15, '#f2c58d')
      box(c, -9, -11, 18, 21, 8, CREAM)
      c.restore()
      // The beach, and the basket at the same place.
      box(c, 290, 6, 580, 308, 24, '#d6f3fb')
      c.save()
      c.clip()
      c.fillStyle = '#f7e3b8'
      c.fillRect(290, 236, 580, 90)
      var palm = ready(files['palm.svg'])
      if (palm) for (var p = 0; p < 3; p++) c.drawImage(palm, 262 + p * 190, -26, 270, 290)
      for (var i = 0; i < DEMO.length; i++) {
        var left = DEMO[i].at - seconds
        if (left > 1 || (left < 0 && DEMO[i].kind !== CRAB) || left < -0.12) continue
        var part = 1 - left
        c.drawImage(things[DEMO[i].kind], 580 + DEMO[i].x * 220 - 32, 56 + 158 * part * (0.55 + 0.45 * part) - 32, 64, 64)
      }
      c.drawImage(basket, 580 + x * 220 - SPRITE_WIDE / 2, 214 - SPRITE_RIM)
      c.restore()
    }
    function run(at) {
      paint(Math.max(0, at - began) / 1000 % DEMO_SECONDS)
      demo = requestAnimationFrame(run)
    }
    if (still) paint(0.75)
    else demo = requestAnimationFrame(run)
  }

  // Together: the canoe fills up, with what each caught below it. For yourself: everybody's pile grows from what they had.
  function showCounts(moving) {
    var here = people()
    var most = 1
    var grow = 0
    var n
    for (n = 0; n < here.length; n++) {
      most = Math.max(most, view.had[here[n]] + view.caught[here[n]])
      grow = Math.max(grow, view.caught[here[n]])
    }
    var go = moving && !still
    if (view.together) {
      cover.appendChild(ctx.el('div', 'coconut-goal', view.step === 'count' ? STAR_WORDS[view.stars] : 'Into the canoe!'))
      cover.appendChild(bigCanoe(go))
    } else cover.appendChild(ctx.el('div', 'coconut-goal is-line', view.step === 'count' ? whoLeads(here, most) : 'Who has the most?'))
    var row = ctx.el('div', 'coconut-people' + (here.length > 5 ? ' is-many' : '') + (view.together ? '' : ' is-piles'))
    for (n = 0; n < here.length; n++) row.appendChild(countOf(here[n], most, grow, go))
    cover.appendChild(row)
    // Its place is kept while the coconuts are counted, so nothing moves when it comes.
    if (view.alone) cover.appendChild(ctx.el('div', 'coconut-rounds', view.against && soloName() ? soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1] : '\u00a0'))
    if (view.step === 'count') ctx.sound(view.together && view.stars === 0 ? 'good' : 'win')
  }

  function whoLeads(here, most) {
    var first = []
    for (var n = 0; n < here.length; n++) if (view.had[here[n]] + view.caught[here[n]] === most) first.push(here[n])
    if (first.length === 0) return 'Nobody has any yet!'
    if (first.length > 1) return view.last && !view.alone ? 'It\'s a tie!' : 'Just as many!'
    return nameOf(first[0]) + (view.last && !view.alone && !isRival(first[0]) ? ' wins!' : ' has the most!')
  }

  function bigCanoe(go) {
    var holder = ctx.el('div', 'coconut-boat')
    var canvas = newCanvas(1536, 192)
    canvas.className = 'coconut-boat-picture'
    var number = ctx.el('div', 'coconut-load', '')
    holder.appendChild(canvas)
    holder.appendChild(number)
    var c = canvas.getContext('2d')
    var shown = null
    follow(go, function (part) {
      var load = Math.round(view.before + (view.load - view.before) * part)
      if (load === shown) return
      shown = load
      var stars = 0
      for (var i = 0; i < 3; i++) if (load >= STAR_MARKS[i] * view.goal || (part === 1 && view.stars > i)) stars++
      c.setTransform(1, 0, 0, 1, 0, 0)
      c.clearRect(0, 0, 1536, 192)
      c.setTransform(1.9, 0, 0, 1.9, 768 - 480 * 1.9, 20)
      drawCanoe(c, load, view.goal, stars, true)
      number.textContent = load + ' of ' + view.goal
    })
    return holder
  }

  // Calls `paint` with 0 to 1 while the coconuts are counted, or once with 1.
  function follow(go, paint) {
    if (!go) return paint(1)
    var began = performance.now()
    paint(0)
    function again() {
      var part = Math.min(1, (performance.now() - began) / TALLY_MS)
      paint(1 - (1 - part) * (1 - part))
      if (part < 1) timers.push(setTimeout(again, 60))
    }
    timers.push(setTimeout(again, 60))
  }

  function countOf(i, most, grow, go) {
    var card = ctx.el('div', 'coconut-who')
    var number = ctx.el('div', 'coconut-count', '')
    var had = view.had[i]
    var count = had + view.caught[i]
    card.appendChild(number)
    if (!view.together) {
      var pile = pileOf()
      card.appendChild(pile.el)
      if (view.step === 'count' && count === most) card.className = 'coconut-who is-first'
      // All piles grow at the same speed, so the biggest one is the last to stop.
      follow(go, function (part) {
        var now = Math.min(count, had + Math.round(part * grow))
        number.textContent = now
        pile.fill(now / most)
      })
    } else follow(go, function (part) { number.textContent = '+' + Math.round(view.caught[i] * part) })
    card.appendChild(portrait(view.baskets[i].slot, keyOf(i)))
    card.appendChild(ctx.el('div', 'coconut-name', nameOf(i)))
    if (isRival(i)) card.appendChild(ctx.el('div', 'coconut-total coconut-tag', 'Computer'))
    else if (!view.together) card.appendChild(ctx.el('div', 'coconut-total', view.wave > 1 && !view.alone ? '+' + view.caught[i] + ' this wave' : ''))
    return card
  }

  function pileOf() {
    var canvas = newCanvas(200, 420)
    canvas.className = 'coconut-pile'
    var c = canvas.getContext('2d')
    var shown = -1
    return {
      el: canvas,
      fill: function (part) {
        var nuts = Math.round(part * 26)
        if (nuts === shown) return
        shown = nuts
        c.clearRect(0, 0, 200, 420)
        for (var n = 0; n < nuts; n++) {
          var row = Math.floor(n / 5) * 2 + (n % 5 > 2 ? 1 : 0)
          var x = n % 5 > 2 ? 72 + (n % 5 - 3) * 56 : 44 + n % 5 * 56
          c.drawImage(things[COCONUT], x - 33, 420 - 64 - row * 35, 66, 66)
        }
      }
    }
  }

  // The end, together: the stars, and a title for everybody.
  function showTitles(first) {
    var top = ctx.el('div', 'coconut-end')
    var stars = newCanvas(420, 130)
    var c = stars.getContext('2d')
    stars.className = 'coconut-stars'
    for (var i = 0; i < 3; i++) {
      star(c, 70 + i * 140, 72, 54)
      c.lineJoin = 'round'
      c.lineWidth = 12
      c.strokeStyle = INK
      c.stroke()
      c.fillStyle = view.stars > i ? GOLD : '#33506a'
      c.fill()
    }
    stars.setAttribute('role', 'img')
    stars.setAttribute('aria-label', view.stars + ' of 3 stars')
    top.appendChild(stars)
    top.appendChild(ctx.el('div', 'coconut-goal', STAR_WORDS_LAST[view.stars] + ' ' + view.load + ' coconuts'))
    cover.appendChild(top)
    var row = ctx.el('div', view.titles.length < 4 ? 'coconut-titles is-few' : 'coconut-titles')
    for (var n = 0; n < view.titles.length; n++) {
      var who = view.titles[n]
      var name = ''
      for (var p = 0; p < view.players.length; p++) if (view.players[p].id === who.id) name = ctx.name(view.players[p])
      if (!name) continue
      var card = ctx.el('div', 'coconut-title')
      card.style.animationDelay = first && !still ? 0.35 + n * 0.3 + 's' : '0s'
      card.appendChild(portrait(who.slot, who.id, 'coconut-title-picture'))
      var text = ctx.el('div', 'coconut-title-text')
      text.appendChild(ctx.el('div', 'coconut-name', name))
      text.appendChild(ctx.el('div', 'coconut-title-name', who.title))
      text.appendChild(ctx.el('div', 'coconut-title-note', who.note))
      card.appendChild(text)
      row.appendChild(card)
    }
    cover.appendChild(row)
    if (first) ctx.sound('win')
  }

  root.HafaGames.add('coconut', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
