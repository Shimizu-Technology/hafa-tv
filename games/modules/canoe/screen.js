/* The TV's part of Canoe Race, in the style an old TV browser reads.
 *
 * What moves in one picture: the water and sand (one tile, drawn twice), the reefs in sight (at most 6), the waves (at
 * most 4, on wild water 7), and for each canoe itself and its wake. Everything is drawn once when the race begins and
 * only copied after that. EXTRAS is the one number for a slow TV: spray, wind, bumps and paddling are left out below it.
 */
(function (root) {
  'use strict'

  var EXTRAS = 1 // From 0 to 1.

  var INK = '#1a2332'
  var WATER = '#58c6dc'
  var SAND = '#f7e3b5'
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
  var WIDE = 960
  var HIGH = 540
  var SHORE = 70 // The water ends here, on both sides. So do rules.mjs.
  var TILE = 1080
  var CANOE = 104 // How big a canoe's drawing is in the picture.
  var SPRITE = 132
  var FACE = 52
  var CANOE_FIELDS = 5
  var WAVE_FIELDS = 4
  var WAVE_SIZE = 200
  var WAVE_STEPS = 270
  var ON = { wave: 1, scrape: 2, gone: 4, tow: 8, wind: 16 }
  var EVENTS = { bump: 0, scrape: 1, wave: 2, finish: 3 }
  var PACK_TOP = 340 // Where the first canoe is, up from the bottom. The finish stops there too.
  var NAMES_MS = 900 // After the start. Then the canoes are too close together for names.
  var SMALLEST_NAME = 1.35 // In vw, under a canoe.
  var STROKE_MS = 360
  var BAR_HIGH = 56
  var GOAL = 'Steer round the reef. Ride the waves!'
  var PLACES = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th']

  var still, ctx, view, g, art, tile, line, wake, swell, badges
  var avatars, faces, sprites, names, spritesKey
  var stage, cover, coverKind, bar, barAt, barWords, shoutEl, demo, stillDemo
  var course, reefs, clock, startedAt, effects, shaken, first, near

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

  function stroke(c, points) {
    c.beginPath()
    c.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.stroke()
  }

  // The same numbers every time for the same n, for things that only have to look uneven.
  function uneven(n) {
    var value = Math.sin(n * 127.1 + 11.7) * 43758.5453
    return value - Math.floor(value)
  }

  function loaded(img) {
    return Boolean(img && img.complete && img.naturalWidth)
  }

  function mount(to, tools) {
    ctx = tools
    still = tools.reducedMotion
    bar = newCanvas(1200, BAR_HIGH)
    bar.className = 'canoe-bar'
    bar.setAttribute('aria-hidden', 'true')
    to.appendChild(bar)
    stage = ctx.el('div', 'canoe-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'canoe-cover')
    cover.hidden = true
    stage.appendChild(cover)
    coverKind = null
    shoutEl = null
    demo = null
    avatars = {} // By player, also of someone who left.
    faces = {}
    sprites = []
    spritesKey = null
    art = {}
    swell = null
    var files = ['paddle', 'coral-a', 'coral-b', 'coral-c', 'wave', 'palm', 'parasol']
    for (var i = 0; i < files.length; i++) loadArt(files[i])
    line = makeLine()
    wake = makeWake()
    badges = PLACES.map(function (_, n) { return makeBadge(n + 1) })
    clearRace()
    makeTile()
    g.drawImage(tile, 0, 0)
  }

  function loadArt(name) {
    art[name] = ctx.art(name + '.svg')
    art[name].onload = function () {
      if (name === 'wave') makeSwell()
      if (!view) return
      if (name === 'palm' || name === 'parasol') makeTile()
      if (name.indexOf('coral') === 0 && course) makeReefs()
      if (name === 'paddle' || name.indexOf('canoe') === 0) {
        spritesKey = null
        makeSprites()
      }
      if (stillDemo) stillDemo()
    }
  }

  function unmount() {
    clearCover()
    view = null
  }

  function clearRace() {
    course = null
    clock = null
    startedAt = 0
    effects = []
    shaken = [] // When each canoe last touched something.
    first = -1
    near = false // The finish isn't far: it's said once.
    reefs = []
    barAt = null
    barWords = null
  }

  // --- What's drawn once ---

  // Water between two beaches. It fits onto itself, so one picture is the whole channel.
  function makeTile() {
    tile = newCanvas(WIDE, TILE + 2) // The two more lie over the next one, so there's no line between them.
    var c = tile.getContext('2d')
    var i
    c.fillStyle = WATER
    c.fillRect(0, 0, WIDE, TILE + 2)
    c.lineCap = 'round'
    c.lineWidth = 5
    for (i = 0; i < 34; i++) {
      var x = 130 + uneven(i) * 680
      var y = (i + 0.5) / 34 * TILE
      var long = 16 + uneven(i + 50) * 22
      c.strokeStyle = i % 3 === 0 ? '#a6e6ef' : '#79d5e5'
      c.beginPath()
      c.moveTo(x, y)
      c.quadraticCurveTo(x + long / 2, y - 9, x + long, y)
      c.quadraticCurveTo(x + long * 1.5, y + 9, x + long * 2, y)
      c.stroke()
    }
    var layers = [[34, '#a6e6ef'], [20, '#ffffff'], [10, '#e3c98d'], [2, SAND]]
    for (var side = 0; side < 2; side++) {
      for (var n = 0; n < layers.length; n++) {
        c.fillStyle = layers[n][1]
        c.beginPath()
        c.moveTo(side * WIDE, 0)
        for (y = 0; y <= TILE + 12; y += 12) {
          var turn = y / TILE * Math.PI * 2
          var edge = SHORE - 22 + layers[n][0] + Math.sin(turn * 4 + side) * 6 + Math.sin(turn * 9) * 3
          c.lineTo(side ? WIDE - edge : edge, y)
        }
        c.lineTo(side * WIDE, TILE + 12)
        c.fill()
      }
    }
    // Palms and parasols, all of them inside the tile.
    var things = [[26, 120, 'palm', 116], [30, 420, 'parasol', 62], [20, 640, 'palm', 104], [24, 930, 'palm', 124],
      [936, 250, 'palm', 120], [932, 540, 'palm', 106], [928, 760, 'parasol', 62], [940, 960, 'palm', 116]]
    for (i = 0; i < things.length; i++) {
      var thing = things[i]
      if (!loaded(art[thing[2]])) continue
      var size = thing[3]
      c.fillStyle = 'rgba(26,35,50,0.16)'
      dot(c, thing[0] + 8, thing[1] + 10, size * 0.4)
      c.drawImage(art[thing[2]], thing[0] - size / 2, thing[1] - size / 2, size, size)
    }
  }

  // Chequers across the water, for the start and the finish.
  function makeLine() {
    var canvas = newCanvas(WIDE - SHORE * 2, 36)
    var c = canvas.getContext('2d')
    c.fillStyle = '#ffffff'
    c.fillRect(0, 0, canvas.width, 36)
    c.fillStyle = INK
    for (var x = 0; x * 20 < canvas.width; x++) c.fillRect(x * 20, x % 2 ? 6 : 18, 20, 12)
    c.fillRect(0, 0, canvas.width, 6)
    c.fillRect(0, 30, canvas.width, 6)
    return canvas
  }

  // Two lines of foam that get wider and fainter.
  function makeWake() {
    var canvas = newCanvas(90, 110)
    var c = canvas.getContext('2d')
    for (var i = 0; i < 12; i++) {
      c.strokeStyle = 'rgba(255,255,255,' + (0.8 * (1 - i / 12)).toFixed(2) + ')'
      c.lineWidth = 5 + i * 0.4
      stroke(c, [36 - i * 2, 4 + i * 8, 34 - i * 2, 12 + i * 8])
      stroke(c, [54 + i * 2, 4 + i * 8, 56 + i * 2, 12 + i * 8])
    }
    return canvas
  }

  function makeSwell() {
    swell = newCanvas(WAVE_SIZE, WAVE_SIZE)
    swell.getContext('2d').drawImage(art.wave, 0, 0, WAVE_SIZE, WAVE_SIZE)
  }

  function makeBadge(place) {
    var canvas = newCanvas(60, 60)
    var c = canvas.getContext('2d')
    c.fillStyle = INK
    dot(c, 30, 30, 29)
    c.fillStyle = ['#ffd13b', '#dfe7ee', '#f2a35e'][place - 1] || '#ffffff'
    dot(c, 30, 30, 24)
    c.fillStyle = INK
    c.font = '900 36' + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(String(place), 30, 32)
    return canvas
  }

  // A rock with an uneven edge, as long as the reef. It hardly leaves the shape that canoes slide off.
  function rock(c, half, r, seed) {
    var points = []
    var turns = 9
    var along = Math.ceil(half * 2 / 34)
    var i
    for (i = 0; i <= turns; i++) points.push([half, 0, i / turns * Math.PI - Math.PI / 2])
    for (i = 1; i < along; i++) points.push([half - half * 2 * i / along, 0, Math.PI / 2])
    for (i = 0; i <= turns; i++) points.push([-half, 0, i / turns * Math.PI + Math.PI / 2])
    for (i = 1; i < along; i++) points.push([-half + half * 2 * i / along, 0, -Math.PI / 2])
    points = points.map(function (point, n) {
      var far = r * (0.95 + uneven(seed + n * 3) * 0.12)
      return [point[0] + Math.cos(point[2]) * far, Math.sin(point[2]) * far]
    })
    c.beginPath()
    for (i = 0; i <= points.length; i++) {
      var here = points[i % points.length]
      var after = points[(i + 1) % points.length]
      var middle = [(here[0] + after[0]) / 2, (here[1] + after[1]) / 2]
      if (i === 0) c.moveTo(middle[0], middle[1])
      else c.quadraticCurveTo(here[0], here[1], middle[0], middle[1])
    }
    c.closePath()
  }

  // Each reef is a rock in white water with corals on it, on a canvas of its own.
  function makeReefs() {
    reefs = []
    for (var i = 0; i < course.reefs.length; i += 4) {
      var half = course.reefs[i + 2]
      var r = course.reefs[i + 3]
      var canvas = newCanvas(Math.round((half + r + 20) * 2), Math.round((r + 20) * 2))
      var c = canvas.getContext('2d')
      c.translate(canvas.width / 2, canvas.height / 2)
      c.lineJoin = 'round'
      rock(c, half, r, i)
      c.strokeStyle = '#a6e6ef'
      c.lineWidth = 34
      c.stroke()
      c.strokeStyle = '#ffffff'
      c.lineWidth = 20
      c.stroke()
      c.strokeStyle = INK
      c.lineWidth = 8
      c.stroke()
      c.fillStyle = '#54687e'
      c.fill()
      c.save()
      c.translate(-2, -4)
      rock(c, half, r * 0.76, i + 5)
      c.fillStyle = '#8da0b5'
      c.fill()
      c.restore()
      var corals = half < 15 ? 1 : Math.max(2, Math.round(half * 2 / 74) + 1)
      for (var n = 0; n < corals; n++) {
        var img = art[['coral-a', 'coral-b', 'coral-c'][(i / 4 + n) % 3]]
        if (!loaded(img)) continue
        var size = r * (corals === 1 ? 1.35 : 0.95 + uneven(i + n) * 0.5)
        c.save()
        c.translate(corals === 1 ? 0 : -half + half * 2 * n / (corals - 1), (uneven(i * 3 + n) - 0.5) * r * 0.5)
        c.rotate((uneven(i * 5 + n) - 0.5) * 2)
        c.drawImage(img, -size / 2, -size / 2, size, size)
        c.restore()
      }
      reefs.push({ x: course.reefs[i], d: course.reefs[i + 1], canvas: canvas })
    }
  }

  function playerOf(i) {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.canoes[i].id) return view.players[n]
    return null
  }

  // A computer canoe has no player, and a name from the rules.
  function isRival(i) {
    return view.canoes[i].id === null
  }

  function nameOf(i) {
    if (isRival(i)) return view.canoes[i].name
    var player = playerOf(i)
    return player ? ctx.name(player) : '' // They left.
  }

  // The name beside the races won, or nothing: whoever played alone against the computer can have left since.
  function soloName() {
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === view.solo) return ctx.name(view.players[n])
    return ''
  }

  function keyOf(i) {
    return isRival(i) ? 'rival' + view.canoes[i].slot : view.canoes[i].id
  }

  // It gets an animal nobody has, and keeps it while that's so.
  function rivalAvatar(i) {
    var taken = {}
    var n
    for (n = 0; n < view.players.length; n++) taken[view.players[n].avatar] = true
    for (n = 0; n < view.canoes.length; n++) if (n !== i && isRival(n)) taken[avatars[keyOf(n)]] = true
    if (avatars[keyOf(i)] && !taken[avatars[keyOf(i)]]) return avatars[keyOf(i)]
    for (n = 1; n < 12; n++) if (!taken[animal(n)]) break
    return animal(n)
  }

  function animal(n) {
    return 'avatar-' + (n < 10 ? '0' : '') + n
  }

  // Each canoe with its animal, once with the paddle on the left and once on the right.
  function makeSprites() {
    var key = []
    var i
    for (i = 0; i < view.canoes.length; i++) {
      var player = playerOf(i)
      if (player) avatars[player.id] = player.avatar
      if (isRival(i)) avatars[keyOf(i)] = rivalAvatar(i)
      var avatar = avatars[keyOf(i)] || ''
      if (avatar && !faces[avatar]) loadFace(avatar)
      var hull = 'canoe-' + (view.canoes[i].slot + 1)
      if (!art[hull]) loadArt(hull)
      key.push(hull + loaded(art[hull]) + avatar + loaded(faces[avatar]) + nameOf(i))
    }
    if (key.join() === spritesKey) return
    spritesKey = key.join()
    sprites = []
    names = []
    for (i = 0; i < view.canoes.length; i++) {
      sprites.push([spriteOf(i, 1, SPRITE), spriteOf(i, -1, SPRITE)])
      names.push(wordsOf(shorten(nameOf(i)), 24, 220, 40))
      if (isRival(i)) names[i] = withTag(names[i])
    }
    barAt = null
    var places = cover.querySelectorAll('.canoe-boat')
    for (i = 0; i < places.length; i++) drawPortrait(places[i], Number(places[i].getAttribute('data-canoe')))
  }

  function withTag(name) {
    var canvas = newCanvas(220, 60)
    var c = canvas.getContext('2d')
    c.drawImage(name, 0, 0)
    c.drawImage(wordsOf('Computer', 18, 220, 30, '#ffd13b'), 0, 30)
    return canvas
  }

  function loadFace(avatar) {
    faces[avatar] = ctx.art(avatar)
    faces[avatar].onload = function () {
      if (!view) return
      makeSprites()
      if (stillDemo) stillDemo()
    }
  }

  function faceOf(i) {
    var img = faces[avatars[keyOf(i)]]
    return loaded(img) ? img : null
  }

  // `side` is where the paddle is: 1 left, -1 right, 0 without one.
  function spriteOf(i, side, size) {
    var canvas = newCanvas(size, size)
    var c = canvas.getContext('2d')
    var half = CANOE / 2
    c.translate(size / 2, size / 2)
    c.scale(size / SPRITE, size / SPRITE)
    var hull = art['canoe-' + (view.canoes[i].slot + 1)]
    if (loaded(hull)) c.drawImage(hull, -half, -half, CANOE, CANOE)
    var face = faceOf(i)
    if (face) c.drawImage(face, -FACE / 2, -FACE / 2 - 1, FACE, FACE)
    if (side !== 0 && loaded(art.paddle)) {
      c.scale(side, 1)
      c.drawImage(art.paddle, -58, -26, 84, 84)
    }
    return canvas
  }

  // White words with a dark edge, on a canvas of their own: a TV is slow at writing.
  function wordsOf(text, high, width, height, colour) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 7
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2, width - 14)
    c.fillStyle = colour || '#ffffff'
    c.fillText(text, width / 2, height / 2, width - 14)
    return canvas
  }

  function shorten(name) {
    return name.length > 12 ? name.slice(0, 11) + '…' : name
  }

  // --- Between the races ---

  function update(next) {
    var before = view
    view = next
    makeSprites()
    if (!before || before.stageNumber !== view.stageNumber) {
      shout('')
      if (view.step === 'race') {
        clearRace()
        clearCover()
      }
    }
    if (view.step === 'ready') showReady()
    if (view.step === 'places') showPlaces(!before || before.stageNumber !== view.stageNumber)
    var panel = stage.parentNode
    panel.className = panel.className.replace(/ is-\w+/g, '') + ' is-' + view.step
  }

  function clearCover() {
    if (demo) cancelAnimationFrame(demo)
    demo = null
    stillDemo = null
    cover.hidden = true
    cover.textContent = ''
    coverKind = null
  }

  function openCover(kind) {
    if (coverKind === kind) return false
    clearCover()
    coverKind = kind
    cover.className = 'canoe-cover is-' + kind.split(' ')[0]
    cover.hidden = false
    return true
  }

  function portrait(i) {
    var canvas = newCanvas(240, 240)
    canvas.className = 'canoe-boat'
    canvas.setAttribute('data-canoe', i)
    drawPortrait(canvas, i)
    return canvas
  }

  function drawPortrait(canvas, i) {
    if (!view.canoes[i]) return
    var c = canvas.getContext('2d')
    c.clearRect(0, 0, 240, 240)
    c.drawImage(spriteOf(i, 0, 300), -30, -30)
  }

  function isWide(name) {
    return name.scrollWidth > name.clientWidth
  }

  // A whole name is always there. One that's too wide is written a bit smaller, and if that isn't enough, in its
  // full size on two lines.
  function fitNames(row) {
    var all = row.querySelectorAll('.canoe-name')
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

  // How to play, in one moving picture, and everyone's canoe with a tick once they're ready.
  function showReady() {
    var who = []
    var i
    for (i = 0; i < view.canoes.length; i++) who.push(view.canoes[i].slot + nameOf(i))
    if (openCover('ready ' + who.join())) {
      cover.appendChild(ctx.el('div', 'canoe-goal', GOAL))
      var picture = newCanvas(860, 300)
      picture.className = 'canoe-demo'
      picture.setAttribute('role', 'img')
      picture.setAttribute('aria-label', 'Slide your thumb on the phone and your canoe goes to the same side')
      cover.appendChild(picture)
      var row = ctx.el('div', 'canoe-row')
      for (i = 0; i < view.canoes.length; i++) {
        var card = ctx.el('div', 'canoe-who')
        card.appendChild(portrait(i))
        card.appendChild(ctx.el('div', 'canoe-name', nameOf(i)))
        if (isRival(i)) card.appendChild(ctx.el('div', 'canoe-tag', 'Computer'))
        row.appendChild(card)
      }
      cover.appendChild(row)
      fitNames(row)
      playDemo(picture)
    }
    var cards = cover.querySelectorAll('.canoe-who')
    for (i = 0; i < cards.length; i++) {
      var done = view.ready.indexOf(view.canoes[i].id) !== -1
      cards[i].className = done ? 'canoe-who is-ready' : 'canoe-who'
    }
  }

  // Where the thumb is, from -1 to 1, at each second: round the reef, and onto the wave.
  var DEMO = [[0, -0.55], [0.7, -0.55], [1.5, 0.62], [2.9, 0.62], [3.6, 0.1], [5.6, 0.1]]
  var DEMO_SECONDS = 5.8

  function demoAt(seconds) {
    for (var i = 1; i < DEMO.length; i++) {
      if (seconds > DEMO[i][0]) continue
      var part = (seconds - DEMO[i - 1][0]) / (DEMO[i][0] - DEMO[i - 1][0])
      return DEMO[i - 1][1] + (DEMO[i][1] - DEMO[i - 1][1]) * part * part * (3 - 2 * part)
    }
    return DEMO[DEMO.length - 1][1]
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

  function playDemo(canvas) {
    var c = canvas.getContext('2d')
    var began = performance.now()

    function paintDemo(seconds) {
      var thumb = demoAt(seconds)
      var lag = demoAt(Math.max(0, seconds - 0.18))
      var nose = (thumb - lag) * 1.1
      c.clearRect(0, 0, 860, 300)
      // The phone, with a thumb that slides on it.
      box(c, 40, 6, 190, 288, 26, '#ffffff')
      box(c, 50, 16, 170, 268, 18, WATER)
      c.fillStyle = SAND
      c.fillRect(50, 40, 22, 220)
      c.fillRect(198, 40, 22, 220)
      c.lineCap = 'round'
      c.strokeStyle = 'rgba(255,255,255,0.8)'
      c.lineWidth = 10
      stroke(c, [90, 176, 180, 176])
      c.save()
      c.translate(135 + thumb * 58, 176)
      c.fillStyle = '#ffffff'
      dot(c, 0, 0, 27)
      c.rotate(-0.3)
      box(c, -19, -16, 38, 150, 19, INK)
      box(c, -15, -12, 30, 142, 15, '#f2c58d')
      box(c, -9, -7, 18, 22, 8, '#fff6e5')
      c.restore()
      // The water, with the canoe on the same side.
      c.save()
      box(c, 300, 6, 530, 288, 22, WATER)
      c.clip()
      var shift = seconds * 120 % TILE
      c.drawImage(tile, 300, shift, 530, TILE)
      c.drawImage(tile, 300, shift - TILE, 530, TILE + 2)
      var reefY = -140 + seconds * 150
      c.fillStyle = '#ffffff'
      dot(c, 460, reefY, 58)
      c.fillStyle = INK
      dot(c, 460, reefY, 50)
      c.fillStyle = '#8da0b5'
      dot(c, 460, reefY, 44)
      if (loaded(art['coral-a'])) c.drawImage(art['coral-a'], 424, reefY - 36, 72, 72)
      var riding = Math.max(0, seconds - 3.7)
      var up = Math.min(1, riding / 1.6) * 90
      if (swell) c.drawImage(swell, 490, 326 - Math.min(1, Math.max(0, seconds - 2.3) / 1.4) * 120 - up)
      c.translate(565 + lag * 150, 190 - up)
      c.rotate(nose)
      c.drawImage(wake, -45, 34)
      if (sprites[0]) c.drawImage(sprites[0][still ? 0 : Math.floor(seconds * 1000 / STROKE_MS) % 2], -SPRITE / 2, -SPRITE / 2)
      c.restore()
    }
    function run(at) {
      paintDemo(Math.max(0, at - began) / 1000 % DEMO_SECONDS) // The first picture's time can be before `began`.
      demo = requestAnimationFrame(run)
    }
    if (still) {
      stillDemo = function () { paintDemo(1.9) } // Again for every drawing that comes in.
      stillDemo()
    } else demo = requestAnimationFrame(run)
  }

  // Everyone in the order they came in, the first on the left.
  function showPlaces(fresh) {
    var i
    var order = []
    for (i = 0; i < view.canoes.length; i++) if (nameOf(i)) order.push(i)
    order.sort(function (a, b) { return view.places[a] - view.places[b] || a - b })
    if (!openCover('places ' + order.join())) return
    var winners = order.filter(function (n) { return view.places[n] === 1 })
    var title = winners.length > 1 ? 'Side by side!' : view.close ? 'So close! ' : ''
    if (winners.length === 1) title += nameOf(winners[0]) + ' wins!'
    cover.appendChild(ctx.el('div', 'canoe-goal', title || 'Over the line!'))
    var row = ctx.el('div', order.length > 4 ? 'canoe-row' : 'canoe-row is-few')
    var most = 0
    for (i = 0; i < view.players.length; i++) most = Math.max(most, view.players[i].score)
    for (i = 0; i < order.length; i++) {
      var n = order[i]
      var player = playerOf(n)
      var card = ctx.el('div', view.places[n] === 1 ? 'canoe-who is-first' : 'canoe-who')
      card.appendChild(ctx.el('div', 'canoe-place', PLACES[view.places[n] - 1]))
      card.appendChild(portrait(n))
      card.appendChild(ctx.el('div', 'canoe-name', nameOf(n)))
      card.appendChild(ctx.el('div', isRival(n) ? 'canoe-points canoe-tag' : 'canoe-points',
        player ? '+' + view.points[player.id] : isRival(n) ? 'Computer' : ''))
      var total = ctx.el('div', 'canoe-total', player && view.race > 1 && !view.against ? player.score + ' in all' : '')
      if (player && view.race > 1 && !view.against && player.score === most) total.className += ' is-most' // A star: who leads the game.
      card.appendChild(total)
      row.appendChild(card)
    }
    cover.appendChild(row)
    fitNames(row)
    if (view.against && soloName()) cover.appendChild(ctx.el('div', 'canoe-races', soloName() + ' ' + view.against[0] + ' \u00b7 Computer ' + view.against[1]))
    if (view.doubleNext) cover.appendChild(ctx.el('div', 'canoe-next', 'Next: the last race. Double points!'))
    if (fresh) ctx.sound('win')
  }

  // --- The race ---

  // It also comes in the middle of a race, after a crowded moment. Then the reefs are the ones already here.
  function scene(all) {
    if (JSON.stringify(all) === JSON.stringify(course)) return
    clearRace()
    course = all
    makeReefs()
  }

  function frame(numbers) {
    var events = numbers[4]
    for (var i = 0; i < events.length; i += 2) {
      var who = events[i + 1]
      var at = who * CANOE_FIELDS
      var kind = events[i]
      if (kind === EVENTS.finish) {
        ctx.sound(numbers[2][at + 4] === 1 ? 'gold' : 'good')
        continue
      }
      if (kind !== EVENTS.wave) shaken[who] = performance.now()
      if (EXTRAS >= 0.5) effects.push({ kind: kind, x: numbers[2][at], d: numbers[1] + numbers[2][at + 1], at: performance.now() })
      ctx.sound(['bump', 'oops', 'splash'][kind])
    }
  }

  function tellTime(next) {
    if (clock && clock[0] === next[0] && clock[1] === next[1]) return
    var before = clock
    clock = next
    if (next[0] === 0) {
      shout(String(next[1]), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 1 && before && before[0] === 0) {
      startedAt = performance.now()
      shout('Paddle!', 'is-word is-short')
      ctx.sound('go')
    } else shout('')
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'canoe-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  function between(from, to, mix) {
    return from + (to - from) * mix
  }

  function draw(from, to, mix) {
    var now = performance.now()
    var cam = between(from[1], to[1], mix)
    var i
    tellTime(from[0])
    var shift = (cam % TILE + TILE) % TILE
    if (shift < HIGH) g.drawImage(tile, 0, shift)
    g.drawImage(tile, 0, shift - TILE)
    drawLine(0, cam)
    if (course) drawLine(course.length, cam)
    drawWaves(from[3], to[3], mix, now)
    for (i = 0; i < reefs.length; i++) {
      var reef = reefs[i]
      var y = HIGH - (reef.d - cam)
      if (y > -100 && y < HIGH + 100) g.drawImage(reef.canvas, Math.round(reef.x - reef.canvas.width / 2), y - reef.canvas.height / 2)
    }
    // The last one first, so whoever is ahead is on top.
    var order = []
    for (i = 0; i < view.canoes.length; i++) order.push(i)
    order.sort(function (a, b) { return to[2][a * CANOE_FIELDS + 1] - to[2][b * CANOE_FIELDS + 1] })
    lead(to[2], order)
    for (i = 0; i < order.length; i++) drawCanoe(order[i], from[2], to[2], mix, now)
    if (clock[0] === 0 || now - startedAt < NAMES_MS) drawNames(to[2], order)
    drawEffects(cam, now)
    drawBadges(from[2], to[2], mix)
    drawBar(cam)
    if (!near && clock[0] === 1 && course && cam + PACK_TOP > course.length * 0.8) {
      near = true
      shout('Nearly there!', 'is-word is-short')
      ctx.sound('tick')
    }
  }

  function drawLine(d, cam) {
    var y = HIGH - (d - cam)
    if (y > -20 && y < HIGH + 20) g.drawImage(line, SHORE, y - 18)
  }

  // A wave comes and goes between two frames, so they're found by their number.
  function drawWaves(from, to, mix, now) {
    if (!swell) return
    for (var i = 0; i < to.length; i += WAVE_FIELDS) {
      var old = i
      for (var n = 0; n < from.length; n += WAVE_FIELDS) if (from[n] === to[i]) old = n
      var list = from[old] === to[i] ? from : to
      var x = between(list[old + 1], to[i + 1], mix)
      var up = between(list[old + 2], to[i + 2], mix)
      var age = to[i + 3]
      var bob = still ? 0 : Math.sin(now / 240 + to[i]) * 3
      g.globalAlpha = Math.max(0, Math.min(1, age / 12, (WAVE_STEPS - age) / 20))
      g.drawImage(swell, x - WAVE_SIZE / 2, HIGH - up - WAVE_SIZE * 0.3 + bob)
    }
    g.globalAlpha = 1
  }

  // The star changes hands only when somebody is clearly ahead, so it never flickers between two. Once a canoe is first
  // over the line, that's who led.
  function lead(list, order) {
    var i
    if (first !== -1 && list[first * CANOE_FIELDS + 4] === 1) return
    for (i = 0; i < order.length; i++) {
      if (list[order[i] * CANOE_FIELDS + 4] !== 1) continue
      first = order[i]
      return
    }
    var best = order[order.length - 1]
    if (first === -1 || list[first * CANOE_FIELDS + 3] & ON.gone ||
        list[best * CANOE_FIELDS + 1] - list[first * CANOE_FIELDS + 1] > 14) first = best
  }

  // Somebody back from away comes in from below, and doesn't fly through the picture.
  function heightOf(at, from, to, mix) {
    return HIGH - (Math.abs(to[at + 1] - from[at + 1]) > 60 ? to[at + 1] : between(from[at + 1], to[at + 1], mix))
  }

  function drawCanoe(i, from, to, mix, now) {
    var at = i * CANOE_FIELDS
    var x = between(from[at], to[at], mix)
    var y = heightOf(at, from, to, mix)
    var state = to[at + 3]
    var place = to[at + 4]
    if (y > HIGH + 70) return
    var racing = clock[0] === 1 && place === 0 && !(state & ON.gone)
    var since = shaken[i] ? (now - shaken[i]) / 300 : 1
    var shake = since < 1 && !still && EXTRAS > 0 ? Math.sin(since * Math.PI * 5) * (1 - since) * 5 : 0
    var stroke = racing && !still && EXTRAS > 0 && !(state & ON.wave) ? Math.floor(now / STROKE_MS + i * 0.37) % 2 : 0
    if (state & ON.gone) g.globalAlpha = 0.45
    g.save()
    g.translate(x + shake, y)
    g.rotate(between(from[at + 2], to[at + 2], mix) * Math.PI / 36)
    if (racing) {
      if (EXTRAS > 0 && state & (ON.tow | ON.wind)) drawWind(now + i * 200)
      g.drawImage(wake, -45, 34)
      if (EXTRAS >= 0.5 && state & ON.wave) drawSpray(now)
    }
    g.drawImage(sprites[i][stroke], -SPRITE / 2, -SPRITE / 2)
    g.restore()
    g.globalAlpha = 1
    if (racing && i === first && view.canoes.length > 1) star(x, y - 66, 15)
  }

  // Over everything else, and the best place on top.
  function drawBadges(from, to, mix) {
    for (var place = badges.length; place > 0; place--) {
      for (var at = 0; at < to.length; at += CANOE_FIELDS) {
        if (to[at + 4] !== place) continue
        g.drawImage(badges[place - 1], between(from[at], to[at], mix) - 24, heightOf(at, from, to, mix) - 92, 48, 48)
      }
    }
  }

  // On one line under the last canoe, and with many of them every other name is a line lower.
  function drawNames(list, order) {
    order.sort(function (a, b) { return list[a * CANOE_FIELDS] - list[b * CANOE_FIELDS] })
    var i
    var low = HIGH
    for (i = 0; i < order.length; i++) if (!(list[order[i] * CANOE_FIELDS + 3] & ON.gone)) low = Math.min(low, list[order[i] * CANOE_FIELDS + 1])
    for (i = 0; i < order.length; i++) {
      var at = order[i] * CANOE_FIELDS
      if (list[at + 3] & ON.gone) continue
      g.drawImage(names[order[i]], Math.max(0, Math.min(WIDE - 220, list[at] - 110)), Math.min(HIGH - 68, HIGH - low + 48) + (i % 2 && order.length > 4 ? 28 : 0))
    }
  }

  function drawWind(now) {
    var part = still ? 0.5 : now % 500 / 500
    g.strokeStyle = 'rgba(255,255,255,' + (0.8 - part * 0.5).toFixed(2) + ')'
    g.lineWidth = 4
    g.lineCap = 'round'
    for (var n = -1; n <= 1; n += 2) stroke(g, [n * 34, 78 - part * 60, n * 34, 100 - part * 60])
  }

  function drawSpray(now) {
    g.fillStyle = '#ffffff'
    for (var n = 0; n < 6; n++) {
      var part = still ? 0.4 : (now / 420 + n / 6) % 1
      dot(g, (n % 2 ? 1 : -1) * (22 + part * 26), 30 - part * 34 + n * 3, 6 * (1 - part))
    }
  }

  function star(x, y, size) {
    g.beginPath()
    for (var n = 0; n < 10; n++) {
      var way = n * Math.PI / 5 - Math.PI / 2
      var far = n % 2 ? size * 0.5 : size
      if (n === 0) g.moveTo(x + Math.cos(way) * far, y + Math.sin(way) * far)
      else g.lineTo(x + Math.cos(way) * far, y + Math.sin(way) * far)
    }
    g.closePath()
    g.lineJoin = 'round'
    g.lineWidth = 7
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = '#ffd13b'
    g.fill()
  }

  function drawEffects(cam, now) {
    while (effects.length > 0 && now - effects[0].at > 450) effects.shift()
    for (var i = 0; i < effects.length; i++) {
      var effect = effects[i]
      var part = (now - effect.at) / 450
      var out = 1 - (1 - part) * (1 - part)
      var y = HIGH - (effect.d - cam)
      g.globalAlpha = 1 - part
      g.fillStyle = effect.kind === EVENTS.scrape ? '#ffd13b' : '#ffffff'
      for (var n = 0; n < 7; n++) {
        var way = n / 7 * Math.PI * 2 + effect.x
        dot(g, effect.x + Math.cos(way) * (34 + out * 30), y + Math.sin(way) * (34 + out * 30), 7 - n % 3 * 1.5)
      }
    }
    g.globalAlpha = 1
  }

  // The whole channel as one strip: who leads, and how far it is to the flag.
  function drawBar(cam) {
    var words = clock[0] !== 0 ? '' : view.double ? 'Last race: double points!' : GOAL
    var wide = Math.round(BAR_HIGH * bar.clientWidth / Math.max(1, bar.clientHeight)) || bar.width
    var end = course ? course.length - PACK_TOP : 1
    var at = Math.round(40 + (wide - 110) * Math.max(0, Math.min(1, (cam + PACK_TOP) / (end + PACK_TOP))))
    if (words === barWords && (words || at + first / 10 === barAt) && bar.width === wide) return
    barWords = words
    barAt = at + first / 10
    if (bar.width !== wide) bar.width = wide
    var c = bar.getContext('2d')
    c.fillStyle = words ? INK : WATER
    c.fillRect(0, 0, wide, BAR_HIGH)
    if (words) {
      c.textBaseline = 'middle'
      c.textAlign = 'center'
      c.fillStyle = '#ffd13b'
      c.font = '800 36' + FONT
      c.fillText(words, wide / 2, BAR_HIGH / 2 + 2)
      return
    }
    c.fillStyle = '#ffffff'
    c.fillRect(0, BAR_HIGH / 2 - 4, at, 8)
    c.fillStyle = INK
    c.fillRect(wide - 46, 6, 6, BAR_HIGH - 12)
    for (var n = 0; n < 8; n++) {
      c.fillStyle = (n + Math.floor(n / 4)) % 2 ? '#ffffff' : INK
      c.fillRect(wide - 40 + n % 4 * 8, 8 + Math.floor(n / 4) * 11, 8, 11)
    }
    var face = faceOf(first)
    if (face) c.drawImage(face, at - 25, 3, 50, 50)
    else if (sprites[first]) c.drawImage(sprites[first][0], at - 33, -5, 66, 66)
  }

  root.HafaGames.add('canoe', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
