/* The TV's part of Color Splash, in the style an old TV browser reads. It also has the pictures the phone draws
 * its own crab with: phone.js loads this file too and uses only HafaSplashArt.
 *
 * The floor is a canvas of its own. A frame only adds the new circles to it, so a TV paints one big picture,
 * the crabs and nothing else, however much floor is painted.
 */
(function (root) {
  'use strict'

  // --- Pictures: eight paints, crabs and tokens ---

  var INK = '#1a2332'
  var FLOOR = '#f7ebd2'
  // Told apart by everybody: the closest two are 9 apart (CIEDE2000) for any kind of colour blindness, 24 without,
  // and each has a pattern of its own. In the order of games/look/palette.mjs, so a person keeps their colour.
  var PAINTS = [
    { name: 'red with dots', colour: '#ee2f48', mark: 'rgba(255,255,255,0.42)', deep: '#5c0f1d', shape: 'dots' },
    { name: 'blue with waves', colour: '#14a3f4', mark: 'rgba(255,255,255,0.5)', deep: '#06385a', shape: 'waves' },
    { name: 'orange with stripes', colour: '#e89c00', mark: 'rgba(255,255,255,0.5)', deep: '#4f3500', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#5b2dee', mark: 'rgba(255,255,255,0.36)', deep: '#22105c', shape: 'diamonds' },
    { name: 'teal with zigzags', colour: '#00857c', mark: 'rgba(255,255,255,0.36)', deep: '#003a36', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#ff6fbe', mark: 'rgba(110,10,70,0.36)', deep: '#5e1440', shape: 'rings' },
    { name: 'lime with checks', colour: '#a2ee4a', mark: 'rgba(26,35,50,0.24)', deep: '#2c4a0c', shape: 'grid' },
    { name: 'brown with bars', colour: '#7a3014', mark: 'rgba(255,255,255,0.3)', deep: '#3a1608', shape: 'bars' }
  ]
  var TILE = 32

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
    var paint = PAINTS[slot]
    var tile = newCanvas(TILE, TILE)
    var t = tile.getContext('2d')
    t.fillStyle = paint.colour
    t.fillRect(0, 0, TILE, TILE)
    t.fillStyle = t.strokeStyle = paint.mark
    t.lineWidth = 4
    SHAPES[paint.shape](t)
    return c.createPattern(tile, 'repeat')
  }

  // A crab around 0, 0, about 100 wide. Its animal rides on top. Without one it has eyes on stalks.
  function drawCrab(c, slot, face, stride) {
    var colour = PAINTS[slot].colour
    function limbs(width, style) {
      c.lineWidth = width
      c.strokeStyle = style
      for (var side = -1; side <= 1; side += 2) {
        for (var leg = 0; leg < 3; leg++) {
          var lift = (leg % 2 === 0 ? stride : -stride) * side * 4
          line(c, [side * 22, 14 + leg * 7, side * (40 - leg * 4), 12 + leg * 10 + lift, side * (45 - leg * 6), 25 + leg * 9 + lift])
        }
        line(c, [side * 26, 8, side * 40, 0, side * 40, -10])
      }
    }
    function claw(side) {
      c.beginPath()
      c.arc(side * 40, -16, 11, -Math.PI * 0.5 + side * 0.42, -Math.PI * 0.5 + side * 0.42 + side * Math.PI * 1.62, side < 0)
      c.lineTo(side * 40, -14)
      c.closePath()
    }
    function body() {
      c.beginPath()
      if (c.ellipse) c.ellipse(0, 18, 33, 21, 0, 0, Math.PI * 2)
      else c.arc(0, 18, 27, 0, Math.PI * 2)
    }
    c.lineCap = c.lineJoin = 'round'
    // A white rim keeps a crab apart from paint of its own colour.
    limbs(17, '#ffffff')
    var parts = [body, function () { claw(-1) }, function () { claw(1) }]
    var i
    for (i = 0; i < 3; i++) {
      parts[i]()
      c.lineWidth = 15
      c.strokeStyle = '#ffffff'
      c.stroke()
    }
    limbs(10, INK)
    limbs(4, colour)
    for (i = 0; i < 3; i++) {
      parts[i]()
      c.lineWidth = 7
      c.strokeStyle = INK
      c.stroke()
      c.fillStyle = colour
      c.fill()
    }
    var eyeX = face ? 10 : 13
    var eyeY = face ? 19 : -14
    if (!face) {
      c.lineWidth = 6
      c.strokeStyle = INK
      line(c, [-10, 2, -13, -12])
      line(c, [10, 2, 13, -12])
    }
    for (var eye = -1; eye <= 1; eye += 2) {
      c.fillStyle = INK
      dot(c, eye * eyeX, eyeY, face ? 7 : 11)
      c.fillStyle = '#ffffff'
      dot(c, eye * eyeX, eyeY, face ? 5 : 8)
      c.fillStyle = INK
      dot(c, eye * eyeX, eyeY, face ? 2.6 : 4)
    }
    c.lineWidth = 3
    c.strokeStyle = INK
    c.beginPath()
    c.arc(0, 24, 7, 0.25, Math.PI - 0.25)
    c.stroke()
    if (face) c.drawImage(face, -27, -48, 54, 54)
  }

  // A token around 0, 0, 48 wide. The three differ in shape and not only in colour.
  function drawToken(c, kind) {
    c.lineCap = c.lineJoin = 'round'
    c.fillStyle = '#ffffff'
    dot(c, 0, 0, 27)
    c.fillStyle = INK
    dot(c, 0, 0, 24)
    c.fillStyle = ['#9ff3dc', '#ffd13b', '#ffffff'][kind]
    dot(c, 0, 0, 20)
    c.fillStyle = c.strokeStyle = INK
    if (kind === 0) { // A paint roller.
      c.lineWidth = 4
      line(c, [8, -9, 13, -9, 13, 0, 0, 1, 0, 5])
      c.fillRect(-12, -14, 21, 10)
      c.lineWidth = 7
      line(c, [0, 6, 0, 12])
    } else if (kind === 1) { // A flash.
      c.beginPath()
      c.moveTo(4, -16)
      c.lineTo(-10, 3)
      c.lineTo(-1, 3)
      c.lineTo(-4, 16)
      c.lineTo(10, -4)
      c.lineTo(1, -4)
      c.closePath()
      c.fill()
    } else { // A splash.
      blob(c, 0, 0, 9.5, 0.6)
      c.fill()
      dot(c, -12, -10, 3)
      dot(c, 13, -5, 2.6)
      dot(c, 8, 13, 3)
      dot(c, -11, 10, 2.2)
    }
  }

  // A wobbly circle: as big as the round one the server painted.
  function blob(c, x, y, radius, wobble) {
    var points = 18
    c.beginPath()
    for (var i = 0; i <= points; i++) {
      // Every other bend is outside, and the line runs through the middle between two bends.
      var bend = (i - 0.5) / points * Math.PI * 2
      var middle = i / points * Math.PI * 2
      var far = radius * (1 + (i % 2 ? wobble : -wobble)) * 1.02
      if (i === 0) c.moveTo(x + radius, y)
      else c.quadraticCurveTo(x + Math.cos(bend) * far, y + Math.sin(bend) * far, x + Math.cos(middle) * radius, y + Math.sin(middle) * radius)
    }
  }

  root.HafaSplashArt = { PAINTS: PAINTS, paintOf: paintOf, drawCrab: drawCrab }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  var CELL = 15
  var NEXT = [[0, 0.01], [1, 0], [0, 1], [1, 1], [-1, 1]]
  var SPRITE = 120
  var CRAB = 0.86 // How big a crab is in the picture, of its 100.
  var CRAB_FIELDS = 4
  var RUSH_SECONDS = 10
  var GOAL = 'Paint the most floor!'
  var FILL_MS = 3000
  var NAMES_MS = 2500
  var YOU_MS = 6000
  var BAR_HIGH = 56
  var SMALLEST_NAME = 1.3 // In vw, under a crab.

  var still, ctx, view, g, floor, paints, sprites, names, spritesKey, avatars, pictures, tokens
  var stage, cover, bar, clockEl, shoutEl, shares, shown, barKey
  var clock, startedAt, secondAt, second, effects, hops, coverKind, timers, demo

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    var top = ctx.el('div', 'splash-top')
    bar = newCanvas(1200, BAR_HIGH)
    bar.className = 'splash-bar'
    bar.setAttribute('aria-hidden', 'true')
    clockEl = ctx.el('div', 'splash-clock')
    top.appendChild(bar)
    top.appendChild(clockEl)
    to.appendChild(top)
    stage = ctx.el('div', 'splash-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'splash-cover')
    cover.hidden = true
    stage.appendChild(cover)
    floor = newCanvas(960, 540).getContext('2d')
    paints = PAINTS.map(function (_, slot) { return paintOf(floor, slot) })
    tokens = [0, 1, 2].map(function (kind) {
      var canvas = newCanvas(56, 56)
      var c = canvas.getContext('2d')
      c.translate(28, 28)
      drawToken(c, kind)
      return canvas
    })
    avatars = {} // By player, also of someone who left: their paint stays.
    pictures = {}
    sprites = []
    spritesKey = null
    timers = []
    demo = null
    coverKind = null
    shoutEl = null
    clearRound()
    g.drawImage(floor.canvas, 0, 0)
  }

  function unmount() {
    clearCover()
  }

  function clearRound() {
    clearFloor()
    clock = null
    startedAt = 0
    secondAt = 0
    effects = []
    hops = [] // When each crab last bumped into someone or took something.
    shares = []
    shown = []
    barKey = null
  }

  function clearFloor() {
    floor.fillStyle = FLOOR
    floor.fillRect(0, 0, 960, 540)
    // Tiles, very quiet: they show how much is still bare.
    floor.fillStyle = '#eddcb9'
    for (var x = 60; x < 960; x += 60) floor.fillRect(x - 1, 0, 2, 540)
    for (var y = 60; y < 540; y += 60) floor.fillRect(0, y - 1, 960, 2)
  }

  function playerOf(i) {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.crabs[i].id) return view.players[n]
    return null
  }

  // A computer crab has no player, and a name from the rules.
  function isRival(i) {
    return view.crabs[i].id === null
  }

  function nameOf(i) {
    if (isRival(i)) return view.crabs[i].name
    var player = playerOf(i)
    return player ? ctx.name(player) : '' // They left. Their paint stays.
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

  // Each crab with its animal, drawn once in two strides and copied from then on.
  function makeSprites() {
    var key = []
    var i
    for (i = 0; i < view.crabs.length; i++) {
      var player = playerOf(i)
      if (player) avatars[player.id] = player.avatar
      if (isRival(i)) avatars[keyOf(i)] = rivalAvatar(i)
      var avatar = avatarOf(i)
      if (avatar && !pictures[avatar]) loadFace(avatar)
      key.push(view.crabs[i].slot + avatar + (faceOf(avatar) ? 1 : 0) + nameOf(i))
    }
    if (key.join() === spritesKey) return
    spritesKey = key.join()
    sprites = []
    names = []
    for (i = 0; i < view.crabs.length; i++) {
      sprites.push([spriteOf(i, 1, SPRITE), spriteOf(i, -1, SPRITE)])
      names.push(wordsOf(shorten(nameOf(i)), 24, 220, 40))
      if (isRival(i)) names[i] = withTag(names[i])
      if (isMine(i)) names[i] = wordsOf('You', 48, 220, 64)
    }
    barKey = null
  }

  // Only on the page of somebody who plays from far away: the picture is theirs alone, and `you` is in it. A TV has none.
  function isMine(i) {
    return Boolean(view.you) && view.crabs[i].id === view.you.id
  }

  function withTag(name) {
    var canvas = newCanvas(220, 60)
    var c = canvas.getContext('2d')
    c.drawImage(name, 0, 0)
    c.drawImage(wordsOf('Computer', 18, 220, 30, '#ffd13b'), 0, 30)
    return canvas
  }

  function loadFace(avatar) {
    var img = ctx.art(avatar)
    pictures[avatar] = img
    img.onload = function () {
      if (!view) return
      makeSprites()
      if (cover.hidden) return
      var places = cover.querySelectorAll('.splash-crab')
      for (var i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-crab')))
    }
  }

  function faceOf(avatar) {
    var img = pictures[avatar]
    return img && img.complete && img.naturalWidth ? img : null
  }

  function avatarOf(i) {
    return avatars[keyOf(i)] || ''
  }

  function spriteOf(i, stride, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    c.translate(size / 2, size / 2)
    c.scale(size / SPRITE * CRAB, size / SPRITE * CRAB)
    drawCrab(c, view.crabs[i].slot, faceOf(avatarOf(i)), stride)
    return canvas
  }

  // --- Between the rounds ---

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
        clockEl.className = 'splash-clock'
        clockEl.textContent = ''
        shout('')
      }
    }
    if (view.step === 'ready') showReady()
    if (view.step === 'fill' || view.step === 'count') showBuckets()
    if (view.step === 'count' && (!before || before.stageNumber !== view.stageNumber)) ctx.sound('win')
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
    cover.className = 'splash-cover is-' + kind.split(' ')[0]
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(200, 200)
    canvas.className = 'splash-crab'
    canvas.setAttribute('data-crab', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!view.crabs[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 200, 200)
    c.drawImage(spriteOf(i, 0, 200), 0, 0)
  }

  function isWide(name) {
    return name.scrollWidth > name.clientWidth
  }

  // A whole name is always there, as in Canoe Race. One that's too wide is written a bit smaller, and if that isn't
  // enough, in its full size on two lines.
  function fitNames(row) {
    var all = row.querySelectorAll('.splash-name')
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

  // How to play, in one moving picture, and everyone's crab.
  function showReady() {
    var who = []
    for (var i = 0; i < view.crabs.length; i++) who.push(view.crabs[i].slot + nameOf(i))
    if (!openCover('ready ' + who.join())) return
    cover.appendChild(ctx.el('div', 'splash-goal', GOAL))
    var picture = newCanvas(860, 300)
    picture.className = 'splash-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Slide your thumb on the phone and your crab paints the same way')
    cover.appendChild(picture)
    var row = ctx.el('div', 'splash-crabs')
    for (i = 0; i < view.crabs.length; i++) {
      var card = ctx.el('div', 'splash-who')
      card.appendChild(portrait(i))
      card.appendChild(ctx.el('div', 'splash-name', nameOf(i)))
      if (isRival(i)) card.appendChild(ctx.el('div', 'splash-tag', 'Computer'))
      row.appendChild(card)
    }
    cover.appendChild(row)
    fitNames(row)
    playDemo(picture)
  }

  var WALK = [[0, 1, 0], [0.9, 0, 1], [1.5, -1, 0], [2.6, 0, -1], [3.2, 1, 0]] // [from second, x, y]
  var WALK_SECONDS = 3.8

  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var paint = paintOf(c, view.crabs[0].slot)
    var began = performance.now()
    var trail, x, y, seconds

    function again() {
      trail = [[430, 80]]
      x = 430
      y = 80
      seconds = 0
    }
    function walk(to) {
      while (seconds < to) {
        var way = WALK[0]
        for (var i = 0; i < WALK.length; i++) if (WALK[i][0] <= seconds) way = WALK[i]
        x += way[1] * 5.6
        y += way[2] * 4.6
        seconds += 1 / 60
        if (Math.abs(x - trail[trail.length - 1][0]) + Math.abs(y - trail[trail.length - 1][1]) > 6) trail.push([x, y])
      }
      for (var n = 0, now = WALK[0]; n < WALK.length; n++) if (WALK[n][0] <= seconds) now = WALK[n]
      return now
    }
    function box(left, top, width, height, round, colour) {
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
    function paintDemo(way) {
      c.clearRect(0, 0, 860, 300)
      // A phone and a thumb on it.
      box(40, 6, 176, 288, 26, '#ffffff')
      box(50, 16, 156, 268, 18, PAINTS[view.crabs[0].slot].deep)
      c.strokeStyle = 'rgba(255,255,255,0.55)'
      c.lineWidth = 5
      c.beginPath()
      c.arc(128, 160, 56, 0, Math.PI * 2)
      c.stroke()
      c.fillStyle = PAINTS[view.crabs[0].slot].colour
      dot(c, 128 + way[1] * 38, 160 + way[2] * 38, 30)
      c.save()
      c.translate(128 + way[1] * 38, 160 + way[2] * 38)
      c.rotate(-0.35)
      box(-19, -24, 38, 150, 19, INK)
      box(-15, -20, 30, 142, 15, '#f2c58d')
      box(-9, -15, 18, 22, 8, '#fff6e5')
      c.restore()
      // The floor it paints.
      box(300, 6, 530, 288, 22, FLOOR)
      c.save()
      c.clip()
      c.fillStyle = paint
      for (var i = 0; i < trail.length; i++) dot(c, trail[i][0], trail[i][1], 36)
      c.restore()
      c.save()
      c.translate(x, y)
      c.drawImage(sprites[0][Math.floor(seconds * 8) % 2], -62, -62, 124, 124)
      c.restore()
    }
    function run(at) {
      var to = (at - began) / 1000 % (WALK_SECONDS + 0.7)
      if (to < seconds) again()
      paintDemo(walk(Math.min(to, WALK_SECONDS)))
      demo = requestAnimationFrame(run)
    }
    again()
    if (still) paintDemo(walk(2.4))
    else demo = requestAnimationFrame(run)
  }

  // Every bucket fills at the same speed, so the one with the most floor is the last to stop.
  function showBuckets() {
    var i
    var here = []
    var most = 0
    for (i = 0; i < view.crabs.length; i++) {
      if (!nameOf(i)) continue // They left, so there's nobody to fill a bucket for.
      here.push(i)
      most = Math.max(most, view.shares[i])
    }
    if (openCover('buckets')) {
      var row = ctx.el('div', 'splash-buckets')
      for (i = 0; i < here.length; i++) row.appendChild(bucket(here[i], Math.max(1, most)))
      cover.appendChild(row)
      // Its place is kept while the buckets fill, so nothing moves when it comes.
      if (view.solo) cover.appendChild(ctx.el('div', 'splash-rounds', ' '))
      fitNames(row)
    }
    if (view.step !== 'count') return
    var rounds = cover.querySelector('.splash-rounds')
    if (rounds) rounds.textContent = view.against && soloName() ? soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1] : ' '
    var all = cover.querySelectorAll('.splash-bucket')
    var top = 0
    for (i = 0; i < view.players.length; i++) top = Math.max(top, view.players[i].score)
    for (var n = 0; n < all.length; n++) {
      i = Number(all[n].getAttribute('data-crab'))
      var player = playerOf(i)
      all[n].className = view.shares[i] === most && most > 0 ? 'splash-bucket is-first' : 'splash-bucket'
      if (!player) continue
      all[n].querySelector('.splash-points').textContent = '+' + view.points[player.id]
      if (view.round === 1) continue
      // Whoever wins the last round may not be the one who wins the game.
      var wins = view.double && !view.against && top > 0 && player.score === top
      var total = all[n].querySelector('.splash-total')
      total.textContent = wins ? 'Wins: ' + top : player.score + ' in all'
      total.className = wins ? 'splash-total is-top' : 'splash-total'
    }
  }

  function bucket(i, most) {
    var share = view.shares[i]
    var box = ctx.el('div', 'splash-bucket')
    box.setAttribute('data-crab', i)
    var number = ctx.el('div', 'splash-share', view.step === 'count' || still ? share + '%' : '0%')
    var pail = ctx.el('div', 'splash-pail')
    var paint = newCanvas(160, 460)
    var c = paint.getContext('2d')
    c.fillStyle = paintOf(c, view.crabs[i].slot)
    // The top of the paint is a wave.
    c.beginPath()
    c.moveTo(0, 14)
    c.bezierCurveTo(40, -8, 60, 30, 100, 12)
    c.bezierCurveTo(125, 0, 145, 6, 160, 14)
    c.lineTo(160, 460)
    c.lineTo(0, 460)
    c.fill()
    paint.className = 'splash-paint'
    var height = share === 0 ? 0 : 0.04 + share / most * 0.9
    var ms = view.step === 'count' || still ? 0 : Math.round(FILL_MS * share / most)
    paint.style.transform = 'translateY(100%)'
    pail.appendChild(paint)
    box.appendChild(number)
    box.appendChild(pail)
    box.appendChild(portrait(i))
    box.appendChild(ctx.el('div', 'splash-name', nameOf(i)))
    box.appendChild(ctx.el('div', isRival(i) ? 'splash-points splash-tag' : 'splash-points', isRival(i) ? 'Computer' : ''))
    box.appendChild(ctx.el('div', 'splash-total', ''))
    timers.push(setTimeout(function () {
      paint.style.transition = 'transform ' + ms + 'ms linear'
      paint.style.transform = 'translateY(' + (100 - height * 100) + '%)'
      if (ms > 0) countUp(number, share, ms, performance.now())
    }, 60))
    return box
  }

  function countUp(number, share, ms, from) {
    var now = Math.min(share, Math.floor((performance.now() - from) / ms * share))
    number.textContent = now + '%'
    if (now === share) ctx.sound('pop')
    else timers.push(setTimeout(function () { countUp(number, share, ms, from) }, 60))
  }

  // --- The live round ---

  // Also in the middle of a round, so only the floor starts again.
  function scene(all) {
    clearFloor()
    var wide = all.columns
    floor.lineWidth = 23
    floor.lineCap = 'round'
    // A thick line from each cell to its neighbours of the same paint, so slanted and round edges stay smooth.
    for (var i = 0; i < all.floor.length; i++) {
      var who = all.floor.charAt(i)
      if (who === '0') continue
      var x = i % wide
      var y = Math.floor(i / wide)
      floor.strokeStyle = paints[view.crabs[who - 1].slot]
      floor.beginPath()
      for (var n = 0; n < NEXT.length; n++) {
        var way = NEXT[n]
        if (n > 0 && (x + way[0] < 0 || x + way[0] >= wide || all.floor.charAt(i + way[1] * wide + way[0]) !== who)) continue
        floor.moveTo((x + 0.5) * CELL, (y + 0.5) * CELL)
        floor.lineTo((x + way[0] + 0.5) * CELL, (y + way[1] + 0.5) * CELL)
      }
      floor.stroke()
    }
  }

  function frame(numbers) {
    var i
    var circles = numbers[2]
    for (i = 0; i < circles.length; i += 4) {
      floor.fillStyle = paints[view.crabs[circles[i]].slot]
      if (circles[i + 3] > 70) {
        blob(floor, circles[i + 1], circles[i + 2], circles[i + 3], 0.16)
        floor.fill()
      } else dot(floor, circles[i + 1], circles[i + 2], circles[i + 3])
    }
    if (numbers[4].length > 0) shares = numbers[4]
    var events = numbers[5]
    for (i = 0; i < events.length; i += 2) {
      var at = events[i + 1] * CRAB_FIELDS
      hops[events[i + 1]] = performance.now()
      effects.push({ kind: events[i], slot: view.crabs[events[i + 1]].slot, x: numbers[1][at], y: numbers[1][at + 1], at: performance.now() })
      ctx.sound(['bump', 'good', 'good', 'splat'][events[i]])
    }
  }

  // The big words in the middle.
  function tellTime(next) {
    if (clock && clock[0] === next[0] && clock[1] === next[1]) return
    var before = clock
    clock = next
    var seconds = next[1]
    var rush = next[0] === 1 && seconds <= RUSH_SECONDS
    clockEl.textContent = next[0] === 1 ? seconds : ''
    clockEl.className = rush ? 'splash-clock is-rush' + (still ? '' : ' beat-' + seconds % 2) : 'splash-clock'
    if (next[0] === 0) {
      shout(String(seconds), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      shout('Stop!', 'is-word')
      ctx.sound('gold')
    } else if (before && before[0] === 0) {
      startedAt = performance.now()
      shout('Paint!', 'is-word is-short')
      ctx.sound('go')
    } else if (seconds === RUSH_SECONDS && before) {
      shout('Last 10 seconds!', 'is-word is-short is-high')
      ctx.sound('gold')
    } else if (seconds <= 5) {
      shout('')
      secondAt = performance.now()
      second = wordsOf(String(seconds), 380, 400, 400)
      ctx.sound('tick')
    } else if (rush) ctx.sound('tick')
  }

  // The last five are on the floor, under the crabs, so they hide nobody.
  function drawSecond(now) {
    if (clock[0] !== 1 || clock[1] > 5) return
    var size = (still ? 1 : 1 + 0.25 * Math.pow(1 - Math.min(1, (now - secondAt) / 300), 3)) * second.width
    g.globalAlpha = 0.6
    g.drawImage(second, 480 - size / 2, 270 - size / 2, size, size)
    g.globalAlpha = 1
  }

  // White words with a dark edge, on a canvas of their own: a TV is slow at writing.
  function wordsOf(text, high, width, height, colour) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = high < 50 ? 7 : 14
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2)
    c.fillStyle = colour || '#ffffff'
    c.fillText(text, width / 2, height / 2)
    return canvas
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'splash-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  function draw(from, to, mix) {
    var now = performance.now()
    tellTime(from[0])
    g.drawImage(floor.canvas, 0, 0)
    drawSecond(now)
    drawEffects(now)
    drawTokens(to[3], now)
    var order = []
    var i
    for (i = 0; i < view.crabs.length; i++) order.push(i)
    order.sort(function (a, b) { return isMine(a) - isMine(b) || to[1][a * CRAB_FIELDS + 1] - to[1][b * CRAB_FIELDS + 1] })
    var named = clock[0] === 0 || now - startedAt < NAMES_MS
    for (i = 0; i < order.length; i++) drawPlayer(order[i], from[1], to[1], mix, now, isMine(order[i]) ? clock[0] === 0 || now - startedAt < YOU_MS : named)
    if (clock[0] === 1 && clock[1] <= RUSH_SECONDS) {
      g.strokeStyle = 'rgba(255,209,59,' + (still ? 0.9 : 0.6 + 0.4 * Math.sin(now / 1000 * Math.PI * 4)).toFixed(2) + ')'
      g.lineWidth = 16
      g.strokeRect(0, 0, 960, 540)
    }
    drawBar()
  }

  // A crab can walk right up to the wall, and there all of it stays in the picture.
  function inside(at, size, edge) { return Math.max(edge, Math.min(size - edge, at)) }

  function drawPlayer(i, from, to, mix, now, named) {
    var at = i * CRAB_FIELDS
    var x = inside(from[at] + (to[at] - from[at]) * mix, 960, 50)
    var y = inside(from[at + 1] + (to[at + 1] - from[at + 1]) * mix, 540, 50)
    var state = to[at + 3]
    var moving = Math.abs(to[at] - from[at]) + Math.abs(to[at + 1] - from[at + 1]) > 1
    var waiting = clock[0] === 0
    if (isMine(i)) drawMyRing(x, y)
    if (state & 1) {
      g.strokeStyle = 'rgba(255,255,255,0.75)'
      g.lineWidth = 5
      g.beginPath()
      g.arc(x, y, 50, 0, Math.PI * 2)
      g.stroke()
    }
    if (state & 4) g.globalAlpha = 0.4
    var sprite = sprites[i][moving && !still && Math.floor(now / (state & 2 ? 60 : 110)) % 2 ? 1 : 0]
    var hop = waiting && to[at + 2] >= 0 && !still ? Math.abs(Math.sin(now / 90)) * 7 : 0
    // Wide and low for a moment, like jelly.
    var since = hops[i] ? (now - hops[i]) / 350 : 1
    var squash = since < 1 && !still ? Math.sin(since * Math.PI * 3) * (1 - since) * 0.28 : 0
    var wide = SPRITE * (1 + squash)
    var high = SPRITE * (1 - squash)
    g.drawImage(sprite, x - wide / 2, y + SPRITE / 2 - high - hop, wide, high)
    g.globalAlpha = 1
    if (state & 1) g.drawImage(tokens[0], x + 16, Math.max(0, y - 58), 34, 34)
    if (state & 2) g.drawImage(tokens[1], x - 50, Math.max(0, y - 58), 34, 34)
    if (to[at + 2] >= 0 && clock[0] < 2) drawArrow(x, y, to[at + 2] * Math.PI / 18)
    if (named && !(state & 4)) g.drawImage(names[i], x - 110, y > (isRival(i) ? 440 : 470) ? y - 46 - names[i].height : y + 42)
  }

  // White with a dark edge, so it's there on every paint, and wider than a shield's.
  function drawMyRing(x, y) {
    g.beginPath()
    g.arc(x, y, 62, 0, Math.PI * 2)
    g.lineWidth = 15
    g.strokeStyle = INK
    g.stroke()
    g.lineWidth = 8
    g.strokeStyle = '#ffffff'
    g.stroke()
  }

  // Which way this crab's thumb points, so everybody finds their own before it starts.
  function drawArrow(x, y, way) {
    g.save()
    g.translate(x, y)
    g.rotate(way)
    g.beginPath()
    g.moveTo(68, 0)
    g.lineTo(52, -11)
    g.lineTo(52, 11)
    g.closePath()
    g.lineJoin = 'round'
    g.lineWidth = 7
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = '#ffffff'
    g.fill()
    g.restore()
  }

  function shorten(name) {
    return name.length > 12 ? name.slice(0, 11) + '…' : name
  }

  function drawTokens(list, now) {
    for (var i = 0; i < list.length; i += 4) {
      var fall = Math.max(0, 1 - list[i + 3] / 16)
      var up = still ? 0 : fall * fall * 170 + (fall > 0 ? 0 : Math.abs(Math.sin(now / 260 + i)) * 6)
      g.fillStyle = 'rgba(26,35,50,0.3)'
      dot(g, list[i + 1], list[i + 2] + 16, 22 - fall * 10)
      g.drawImage(tokens[list[i]], list[i + 1] - 32, list[i + 2] - 32 - up, 64, 64)
    }
  }

  function drawEffects(now) {
    while (effects.length > 0 && now - effects[0].at > 450) effects.shift()
    for (var i = 0; i < effects.length; i++) {
      var effect = effects[i]
      var part = (now - effect.at) / 450
      var out = 1 - (1 - part) * (1 - part)
      g.globalAlpha = 1 - part
      if (effect.kind === 0) {
        g.strokeStyle = INK
        g.lineWidth = 5
        spokes(effect, 34 + out * 14, 44 + out * 22, 7)
      } else if (effect.kind === 3) {
        g.fillStyle = PAINTS[effect.slot].colour
        for (var n = 0; n < 9; n++) {
          var way = n / 9 * Math.PI * 2 + effect.x
          dot(g, effect.x + Math.cos(way) * (80 + out * 60), effect.y + Math.sin(way) * (80 + out * 60), 9 - n % 3 * 2)
        }
      } else {
        g.strokeStyle = '#ffffff'
        g.lineWidth = 7
        spokes(effect, 44 + out * 12, 58 + out * 26, 9)
      }
    }
    g.globalAlpha = 1
  }

  function spokes(effect, near, far, count) {
    for (var n = 0; n < count; n++) {
      var way = n / count * Math.PI * 2
      line(g, [effect.x + Math.cos(way) * near, effect.y + Math.sin(way) * near, effect.x + Math.cos(way) * far, effect.y + Math.sin(way) * far])
    }
  }

  // Who has how much floor, as one long strip. It hides for the last ten seconds.
  function drawBar() {
    var hidden = clock[0] === 2 || (clock[0] === 1 && clock[1] <= RUSH_SECONDS)
    var words = clock[0] !== 0 ? '' : view.double ? 'Last round: double points!' : GOAL
    var i
    var moved = false
    for (i = 0; i < shares.length; i++) {
      if (shown[i] === undefined) shown[i] = 0
      var off = shares[i] - shown[i]
      if (Math.abs(off) < 0.1) continue
      shown[i] = Math.abs(off) < 0.4 || still ? shares[i] : shown[i] + off * 0.15
      moved = true
    }
    var key = words + hidden
    if (barKey === key && !(moved && !hidden)) return
    barKey = key
    var wide = Math.round(BAR_HIGH * bar.clientWidth / Math.max(1, bar.clientHeight))
    if (bar.width !== wide && wide > 0) bar.width = wide
    var c = bar.getContext('2d')
    c.fillStyle = hidden || words ? INK : FLOOR
    c.fillRect(0, 0, wide, BAR_HIGH)
    if (hidden || words) {
      c.textBaseline = 'middle'
      c.textAlign = 'center'
      c.fillStyle = '#ffd13b'
      c.font = '800 36px "Helvetica Neue", Helvetica, Arial, sans-serif'
      c.fillText(words || '?    ?    ?    ?    ?', wide / 2, BAR_HIGH / 2 + 2)
      return
    }
    var x = 0
    for (i = 0; i < shown.length; i++) {
      var width = shown[i] * wide / 100
      c.fillStyle = paints[view.crabs[i].slot]
      c.fillRect(x, 0, width, BAR_HIGH)
      c.fillStyle = INK
      c.fillRect(x + width - 2, 0, 4, BAR_HIGH)
      var face = faceOf(avatarOf(i))
      var size = Math.min(48, width - 6)
      if (size > 16) {
        if (face) c.drawImage(face, x + (width - size) / 2, (BAR_HIGH - size) / 2, size, size)
        else c.drawImage(sprites[i][0], 12, 14, 96, 82, x + (width - size) / 2, (BAR_HIGH - size * 0.85) / 2, size, size * 0.85)
      }
      x += width
    }
  }

  root.HafaGames.add('splash', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
