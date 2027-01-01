/* The TV's part of Foggy Photo: the window with the fog on it, the cloths, the two names under it, and all the photos at the
 * end. Where there's fog and which name was right is in rules.mjs and glass.mjs, and the rest in games/body/screen.js.
 * Written for an old browser.
 *
 * The photos are the family's own. Only the one the view names is ever loaded, from the address in the view. What's kept of
 * it for the row at the end is a small picture in this page's memory, for as long as the view still has it in `photos`, and
 * nothing of it stays once the round is over. */
(function (root) {
  'use strict'

  // As in rules.mjs and glass.mjs.
  var WIPES = 0
  var ASKS = 1
  var SHOWS = 2
  var ROW = 3
  var WIDE = 600
  var HIGH = 380
  var COLUMNS = 30
  var ROWS = 19
  var CELL = 20
  var STRETCH = { 1: 2.15, 2: 1.15 }
  var MIDDLES = { 1: [300], 2: [150, 450] }
  var HALVES = { 1: [[0, 600]], 2: [[0, 315], [285, 600]] }
  var TOP = -128
  var LOW = 104
  // Which number of `show` is what.
  var PHASE = 0
  var PART = 1
  var SINCE = 2
  var STARS = 3
  var SCORE = 4
  var METER = 5
  var ANSWER = 6
  var RIGHT = 7
  var KNOWN = 8
  var DOODLE = 9
  var PLACES = 10
  var GLASS = 11

  var CENTRES = { 1: [480], 2: [270, 690] }
  var MIDDLE = 480
  var PANE = { x: 480, top: 66, wide: 576, high: 378 } // The most there is for the glass.
  var SHAPES = [0.68, 2.3] // Narrower or wider photos get a soft edge.
  var FINE = 2 // The fog is drawn half as large, and the mask of it has twice as many cells as there are.
  var MINT = '#6fffd0'
  var GOLD = '#ffd13b'
  var ASK = { person: 'Who is it?', place: 'Where is it?', event: 'What is it?' }
  var TRIES = 12
  var AGAIN_MS = 500

  var kit, art, pictures, view, told
  var shot // The photo of now, ready to be painted: { serial, sharp, fog, wide, high }, or null.
  var kept // Small ones for the end, by `serial`.
  var loading // { src, serial, image, tries, timer, parts, made }, until the photo is ready.
             // `parts` is what's still to do for it, and `made` the pictures there are so far.
  var pane // How large the glass is now.
  var fog // Levels of the cells, and the canvases they're painted with.
  var drops, cloths, squeaked, last, rowAt

  // --- The photos ---

  function stopLoading() {
    if (!loading) return
    clearTimeout(loading.timer)
    loading.made.forEach(empty)
    if (loading.image) {
      loading.image.onload = loading.image.onerror = null
      loading.image.removeAttribute('src')
    }
    loading = null
  }

  // A canvas without a size keeps nothing.
  function empty(canvas) { if (canvas) canvas.width = canvas.height = 0 }

  function dropShot() {
    if (shot) [shot.sharp, shot.fog].forEach(empty)
    shot = null
    var c = fog && fog.layer.getContext('2d')
    if (c) c.clearRect(0, 0, WIDE / FINE, HIGH / FINE)
  }

  function dropSmall(serial) {
    empty(kept[serial])
    delete kept[serial]
    if (pictures.row[serial]) empty(pictures.row[serial].picture)
    delete pictures.row[serial]
  }

  function serialsOf(one) {
    var list = one.step === 'play' ? (one.photos || []).map(function (photo) { return photo.serial }) : []
    if (one.step === 'play' && one.photo) list.push(one.serial)
    return list
  }

  // Returns whether something that was here isn't any more. Then games/body/screen.js empties the stage and its words too, at
  // once: the next picture may be long in coming, or never come.
  function look(next) {
    var may = serialsOf(next)
    var lost = serialsOf(view).filter(function (serial) { return may.indexOf(serial) < 0 })
    view = next
    // While they find their place nothing else is painted here yet.
    if (view.step === 'meet') view.slots.slice(0, view.people).forEach(clothOf)
    lost.forEach(dropSmall)
    Object.keys(kept).forEach(function (serial) { if (may.indexOf(Number(serial)) < 0) dropSmall(serial) })
    var isPlayed = view.step === 'play' && view.photo
    if (shot && !(isPlayed && shot.serial === view.serial)) dropShot()
    if (loading && !(isPlayed && loading.src === view.photo.src && loading.serial === view.serial)) stopLoading()
    if (isPlayed && !loading && !(shot && shot.serial === view.serial)) load(loading = { src: view.photo.src, serial: view.serial, image: null, tries: 0, timer: null, parts: null, made: [] })
    return lost.length > 0
  }

  function load(mine) {
    var image = document.createElement('img')
    mine.image = image
    image.onload = function () {
      if (mine !== loading || !(image.naturalWidth > 0)) return
      image.onload = image.onerror = null
      // The first part unpacks it, which takes longest: between two pictures of the stage, and not in one.
      var ready = function () {
        if (mine !== loading) return
        mine.parts = partsOf(image, mine)
        mine.parts.shift()()
      }
      // Where the browser can, it unpacks the picture beside everything else.
      if (image.decode) image.decode().then(ready, ready)
      else ready()
    }
    image.onerror = function () {
      if (mine !== loading || ++mine.tries > TRIES) return
      mine.timer = setTimeout(function () { if (mine === loading) load(mine) }, AGAIN_MS)
    }
    image.src = mine.src
  }

  // One part of the photo's pictures each time the stage is painted, so none of them comes late.
  function prepare() {
    if (!loading || !loading.parts) return
    loading.parts.shift()()
    if (loading.parts.length > 0) return
    loading.image.removeAttribute('src') // The large one isn't needed any more.
    loading = null
  }

  // All of it, never cut off. A very narrow or a very wide one has its own colours, blurred, beside it.
  function partsOf(image, mine) {
    var shape = image.naturalWidth / image.naturalHeight
    var as = art.clamp(shape, SHAPES[0], SHAPES[1])
    var by = Math.min(PANE.wide / as, PANE.high)
    var wide = Math.round(by * as)
    var high = Math.round(by)
    var w = Math.min(wide, Math.round(high * shape))
    var h = Math.min(high, Math.round(wide / shape))
    var clear, sharp, tiny
    function made(wide, high, paint) {
      var canvas = kit.drawn(wide, high, paint)
      mine.made.push(canvas)
      return canvas
    }
    return [
      function () { clear = made(w, h, function (c) { c.drawImage(image, 0, 0, w, h) }) },
      function () {
        tiny = made(9, 7, function (c) { c.drawImage(clear, 0, 0, 9, 7) })
        sharp = made(wide, high, function (c) {
          c.imageSmoothingEnabled = true
          if (w < wide || h < high) c.drawImage(tiny, 0, 0, 9, 7, 0, 0, wide, high)
          c.drawImage(clear, Math.round((wide - w) / 2), Math.round((high - h) / 2))
        })
        empty(clear)
      },
      function () { kept[mine.serial] = kit.drawn(wide * 0.5, high * 0.5, function (c) { c.drawImage(sharp, 0, 0, wide * 0.5, high * 0.5) }) },
      function () {
        shot = { serial: mine.serial, sharp: sharp, fog: fogPicture(tiny), wide: wide, high: high }
        empty(tiny)
      }
    ]
  }

  // --- The fog ---

  // What fogged glass looks like from inside: hardly any colour of what's behind it, light, and thousands of tiny drops.
  function fogPicture(tiny) {
    return kit.drawn(WIDE / FINE, HIGH / FINE, function (c) {
      var wide = WIDE / FINE
      var high = HIGH / FINE
      c.fillStyle = '#c3d6de'
      c.fillRect(0, 0, wide, high)
      if (tiny) {
        c.imageSmoothingEnabled = true
        c.globalAlpha = 0.5
        c.drawImage(tiny, 0, 0, 9, 7, 0, 0, wide, high)
        c.globalAlpha = 1
      }
      var light = c.createLinearGradient(0, 0, 0, high)
      light.addColorStop(0, 'rgba(240,248,251,0.72)')
      light.addColorStop(1, 'rgba(206,224,232,0.62)')
      c.fillStyle = light
      c.fillRect(0, 0, wide, high)
      c.drawImage(pictures.dew, 0, 0)
    })
  }

  function newFog() {
    var levels = []
    for (var i = 0; i < COLUMNS * ROWS; i++) levels.push(1)
    var layer = kit.drawn(WIDE / FINE, HIGH / FINE, function () {})
    var mask = kit.drawn(COLUMNS * 2, ROWS * 2, function () {})
    var rim = kit.drawn(COLUMNS * 2, ROWS * 2, function () {})
    var c = mask.getContext('2d')
    return { levels: levels, soft: levels.slice(), layer: layer, mask: mask, rim: rim, data: c.createImageData(COLUMNS * 2, ROWS * 2), edge: c.createImageData(COLUMNS * 2, ROWS * 2), isNew: true }
  }

  function fillFog() {
    for (var i = 0; i < fog.levels.length; i++) fog.levels[i] = 1
    fog.isNew = true
    drops = []
  }

  function isClear(bits, column, row) { return Math.floor(bits[column] / Math.pow(2, row)) % 2 === 1 }

  // Towards what the numbers say: quickly clear, and slowly foggy again. `sweep`: how far a wiper has come, 0 to 1.
  function moveFog(bits, passed, sweep) {
    var changed = fog.isNew
    var fresh = []
    for (var column = 0; column < COLUMNS; column++) {
      for (var row = 0; row < ROWS; row++) {
        var n = row * COLUMNS + column
        var level = fog.levels[n]
        var goal = isClear(bits, column, row) || (column + 0.5) / COLUMNS < sweep ? 0 : 1
        if (level === goal) continue
        if (goal === 0 && level === 1) fresh.push(n)
        fog.levels[n] = goal ? Math.min(1, level + passed / 1500) : Math.max(0, level - passed / 80)
        changed = true
      }
    }
    if (changed) paintMask()
    fog.isNew = false
    return fresh
  }

  function level(column, row) { return fog.soft[art.clamp(row, 0, ROWS - 1) * COLUMNS + art.clamp(column, 0, COLUMNS - 1)] }

  // Each cell with some of the eight around it, or one would see stairs where a cloth went across.
  function soften() {
    var from = fog.levels
    for (var row = 0; row < ROWS; row++) {
      var up = Math.max(0, row - 1) * COLUMNS
      var on = row * COLUMNS
      var down = Math.min(ROWS - 1, row + 1) * COLUMNS
      for (var column = 0; column < COLUMNS; column++) {
        var a = Math.max(0, column - 1)
        var b = Math.min(COLUMNS - 1, column + 1)
        fog.soft[on + column] = (from[up + a] + from[up + b] + from[down + a] + from[down + b] +
          2 * (from[up + column] + from[down + column] + from[on + a] + from[on + b]) + 4 * from[on + column]) / 16
      }
    }
  }

  function paintMask() {
    var data = fog.data && fog.data.data
    if (!data) return
    var edge = fog.edge.data
    soften()
    for (var y = 0; y < ROWS * 2; y++) {
      for (var x = 0; x < COLUMNS * 2; x++) {
        // Between four cells, and then a little steeper: a soft edge, and no squares.
        var u = x / 2 - 0.25
        var v = y / 2 - 0.25
        var a = Math.floor(u)
        var b = Math.floor(v)
        var value = art.mix(art.mix(level(a, b), level(a + 1, b), u - a), art.mix(level(a, b + 1), level(a + 1, b + 1), u - a), v - b)
        var t = art.clamp((value - 0.2) / 0.6, 0, 1)
        var soft = t * t * (3 - 2 * t)
        var n = (y * COLUMNS * 2 + x) * 4
        data[n] = data[n + 1] = data[n + 2] = 255
        data[n + 3] = Math.round(soft * 255)
        // Where the cloth has pushed the water together it's lighter.
        edge[n] = edge[n + 1] = edge[n + 2] = 255
        edge[n + 3] = Math.round(Math.max(0, 1 - Math.abs(soft - 0.55) * 2.6) * 150)
      }
    }
    fog.mask.getContext('2d').putImageData(fog.data, 0, 0)
    fog.rim.getContext('2d').putImageData(fog.edge, 0, 0)
  }

  // On its own layer: the fog, what a finger has drawn into it, and where drops ran down.
  function paintFog(ms, doodle) {
    var c = fog.layer.getContext('2d')
    var wide = WIDE / FINE
    var high = HIGH / FINE
    c.save()
    c.imageSmoothingEnabled = true
    c.globalCompositeOperation = 'source-over'
    c.clearRect(0, 0, wide, high)
    c.drawImage(fog.mask, 0, 0, COLUMNS * 2, ROWS * 2, 0, 0, wide, high)
    c.globalCompositeOperation = 'source-in'
    c.drawImage(shot ? shot.fog : pictures.plain, 0, 0)
    c.globalCompositeOperation = 'destination-out'
    c.lineCap = c.lineJoin = 'round'
    drops.forEach(function (one) {
      c.globalAlpha = 0.75 * art.clamp((4200 - one.age) / 1200, 0, 1)
      c.lineWidth = one.size * 0.55
      c.beginPath()
      c.moveTo(one.x / FINE, one.from / FINE)
      c.lineTo((one.x + one.bend) / FINE, one.y / FINE)
      c.stroke()
    })
    var tip = null
    if (doodle >= 0 && ms < 5200) {
      c.globalAlpha = 0.85 * art.clamp((5200 - ms) / 2200, 0, 1)
      c.lineWidth = 9
      tip = drawDoodle(c, DOODLES[doodle % DOODLES.length], kit.still ? 1 : art.clamp((ms - 200) / 1150, 0, 1))
    }
    c.globalCompositeOperation = 'source-over'
    c.globalAlpha = 1
    c.drawImage(fog.rim, 0, 0, COLUMNS * 2, ROWS * 2, 0, 0, wide, high)
    c.restore()
    return tip
  }

  // --- A finger draws ---

  function arc(x, y, rx, ry, from, to) {
    var list = []
    for (var i = 0; i <= 18; i++) {
      var a = from + (to - from) * i / 18
      list.push(x + Math.cos(a) * rx, y + Math.sin(a) * ry)
    }
    return list
  }
  var TURN = Math.PI * 2
  // On the glass of 600 by 380, a list of lines each.
  var DOODLES = [
    [arc(300, 185, 96, 96, -1.5, TURN - 1.5), [266, 156, 266, 176], [334, 156, 334, 176], arc(300, 196, 48, 40, Math.PI - 0.2, 0.2)], // A smile.
    [[300, 280, 236, 210, 212, 160, 222, 122, 254, 104, 284, 116, 300, 146, 316, 116, 346, 104, 378, 122, 388, 160, 364, 210, 300, 280]], // A heart.
    [arc(280, 190, 100, 54, 0.45, TURN - 0.45), [370, 166, 426, 128, 426, 252, 370, 214], [226, 172, 227, 174]], // A fish.
    [arc(300, 190, 54, 54, 0, TURN), [300, 108, 300, 82], [300, 272, 300, 298], [218, 190, 192, 190], [382, 190, 408, 190], [242, 132, 224, 114], [358, 132, 376, 114], [242, 248, 224, 266], [358, 248, 376, 266]] // The sun.
  ]

  // So much of it, and where the finger is then, or null when it's done.
  function drawDoodle(c, list, share) {
    var all = 0
    list.forEach(function (line) { all += line.length / 2 })
    var left = all * share
    var tip = null
    c.beginPath()
    list.forEach(function (line) {
      if (left <= 0) return
      var count = Math.min(line.length / 2, Math.ceil(left))
      c.moveTo(line[0] / FINE, line[1] / FINE)
      for (var i = 1; i < count; i++) c.lineTo(line[i * 2] / FINE, line[i * 2 + 1] / FINE)
      tip = [line[count * 2 - 2], line[count * 2 - 1]]
      left -= count
    })
    c.stroke()
    return share < 1 ? tip : null
  }

  // --- Drops ---

  function moveDrops(fresh, passed) {
    if (kit.still) return
    // Where a lot has been wiped at once, some of the water runs down.
    if (fresh.length >= 3 && drops.length < 12 && Math.random() < 0.4) {
      var n = fresh[Math.floor(Math.random() * fresh.length)]
      var x = (n % COLUMNS + Math.random()) * CELL
      var y = (Math.floor(n / COLUMNS) + 1) * CELL
      drops.push({ x: x, y: y, from: y, bend: (Math.random() - 0.5) * 16, size: 7 + Math.random() * 6, age: 0, fast: 40 + Math.random() * 130, waits: Math.random() * 500 })
    }
    drops = drops.filter(function (one) {
      one.age += passed
      one.waits -= passed
      // They stop and go, as drops do.
      if (one.waits < 0 && one.y < HIGH - 4) {
        one.y = Math.min(HIGH - 4, one.y + one.fast * passed / 1000)
        if (one.waits < -500) { one.waits = 100 + Math.random() * 500; one.fast = 50 + Math.random() * 190 }
      }
      return one.age < 4200
    })
  }

  // --- Drawn once, ahead of time ---

  function star(c, x, y, r, fill, edge) {
    var points = []
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + i * Math.PI / 5
      points.push(x + Math.cos(a) * r * (i % 2 ? 0.5 : 1), y + Math.sin(a) * r * (i % 2 ? 0.5 : 1))
    }
    art.shape(c, points)
    art.inked(c, fill, edge)
  }

  function clothPicture(paint) {
    return kit.drawn(220, 200, function (c) {
      c.scale(2, 2)
      c.translate(55, 50)
      // The rag, crumpled, with a light hem.
      c.beginPath()
      c.moveTo(-42, -26)
      c.quadraticCurveTo(-18, -40, 2, -32)
      c.quadraticCurveTo(26, -42, 42, -24)
      c.quadraticCurveTo(50, 0, 40, 26)
      c.quadraticCurveTo(18, 40, -2, 32)
      c.quadraticCurveTo(-28, 42, -44, 24)
      c.quadraticCurveTo(-52, 0, -42, -26)
      c.closePath()
      art.inked(c, '#fff8e6', 6)
      c.save()
      c.clip()
      c.fillStyle = paint.light
      for (var i = -2; i < 3; i++) c.fillRect(-60, i * 17 - 4, 120, 7)
      c.fillStyle = 'rgba(26,35,50,0.12)'
      art.oval(c, 4, 34, 52, 16)
      c.fill()
      c.restore()
      // The hand on it.
      for (i = 0; i < 4; i++) {
        art.oval(c, -17 + i * 11, -17, 7, 13)
        art.inked(c, paint.colour, 4.5)
      }
      art.oval(c, 0, 3, 24, 20)
      art.inked(c, paint.colour, 4.5)
      art.oval(c, 25, 4, 7, 12, -0.7)
      art.inked(c, paint.colour, 4.5)
      art.oval(c, -5, -3, 12, 7, -0.3)
      c.globalAlpha = 0.6
      c.fillStyle = paint.light
      c.fill()
    })
  }

  // Hundreds of drops, light and dark, put into one picture by hand: drawn one by one they'd take a slow TV a long time.
  function dewPicture() {
    var wide = WIDE / FINE
    var high = HIGH / FINE
    return kit.drawn(wide, high, function (c) {
      var all = c.createImageData(wide, high)
      var data = all.data
      for (var i = 0; data && i < 620; i++) {
        var x = Math.random() * wide
        var y = Math.random() * high
        var r = 0.35 + Math.random() * Math.random() * 1.3
        var colour = i % 3 ? [255, 255, 255, 0.5] : [70, 104, 120, 0.2]
        for (var row = Math.max(0, Math.floor(y - r - 1)); row < Math.min(high, y + r + 1); row++) {
          for (var column = Math.max(0, Math.floor(x - r - 1)); column < Math.min(wide, x + r + 1); column++) {
            // How much of this pixel the drop covers, and it goes over what's there.
            var over = colour[3] * art.clamp(r + 0.5 - Math.sqrt(Math.pow(column + 0.5 - x, 2) + Math.pow(row + 0.5 - y, 2)), 0, 1)
            if (over === 0) continue
            var n = (row * wide + column) * 4
            var under = data[n + 3] / 255 * (1 - over)
            for (var k = 0; k < 3; k++) data[n + k] = Math.round((colour[k] * over + data[n + k] * under) / (over + under))
            data[n + 3] = Math.round((over + under) * 255)
          }
        }
      }
      c.putImageData(all, 0, 0)
    })
  }

  function geckoPicture(step) {
    return kit.drawn(240, 130, function (c) {
      c.scale(2, 2)
      c.translate(60, 32)
      c.lineCap = c.lineJoin = 'round'
      for (var pass = 0; pass < 2; pass++) {
        c.strokeStyle = pass ? '#5cbf3a' : art.INK
        c.lineWidth = pass ? 6 : 12
        c.beginPath()
        c.moveTo(-14, 0)
        c.quadraticCurveTo(-34, step ? -12 : 12, -50, step ? 4 : -4)
        for (var side = -1; side <= 1; side += 2) {
          var way = side * (step ? 1 : -1) * 7
          c.moveTo(-10, side * 5)
          c.lineTo(-14 + way, side * 20)
          c.moveTo(18, side * 5)
          c.lineTo(20 - way, side * 20)
        }
        c.stroke()
      }
      art.oval(c, 4, 0, 24, 11)
      art.inked(c, '#5cbf3a', 5)
      art.oval(c, 36, 0, 16, 12)
      art.inked(c, '#5cbf3a', 5)
      for (side = -1; side <= 1; side += 2) {
        art.dot(c, 40, side * 9, 6, art.INK)
        art.dot(c, 40, side * 9, 4, '#ffffff')
        art.dot(c, 41, side * 9, 2, art.INK)
      }
      for (var i = 0; i < 4; i++) art.dot(c, -10 + i * 9, i % 2 ? 3 : -3, 2.6, '#c0f0a2')
    })
  }

  function wiperPicture() {
    return kit.drawn(60, 400, function (c) {
      c.fillStyle = art.INK
      c.fillRect(8, 0, 44, 400)
      c.fillStyle = '#ff7f2a'
      c.fillRect(14, 6, 18, 388)
      c.fillStyle = '#3c4a5c'
      c.fillRect(34, 6, 12, 388)
      c.fillStyle = 'rgba(255,255,255,0.5)'
      c.fillRect(17, 6, 4, 388)
    })
  }

  function plankPicture(fill, deep) {
    return kit.drawn(700, 170, function (c) {
      c.scale(2, 2)
      art.shape(c, [8, 12, 90, 7, 240, 11, 342, 7, 345, 74, 250, 78, 100, 74, 6, 78])
      art.inked(c, fill, 7)
      c.save()
      c.clip()
      c.strokeStyle = deep
      c.lineWidth = 2.5
      c.beginPath()
      for (var i = 0; i < 4; i++) {
        c.moveTo(0, 22 + i * 16)
        c.bezierCurveTo(110, 14 + i * 16, 230, 32 + i * 15, 350, 20 + i * 16)
      }
      c.stroke()
      c.restore()
      for (i = 0; i < 2; i++) art.dot(c, i ? 330 : 20, 20, 4, art.INK)
    })
  }

  function dropPicture() {
    return kit.drawn(28, 36, function (c) {
      c.beginPath()
      c.moveTo(14, 2)
      c.quadraticCurveTo(26, 18, 24, 24)
      c.quadraticCurveTo(20, 34, 14, 34)
      c.quadraticCurveTo(8, 34, 4, 24)
      c.quadraticCurveTo(2, 18, 14, 2)
      c.closePath()
      c.fillStyle = 'rgba(214,240,250,0.9)'
      c.fill()
      c.lineWidth = 2
      c.strokeStyle = 'rgba(40,80,100,0.65)'
      c.stroke()
      art.dot(c, 10, 22, 3.4, '#ffffff')
    })
  }

  // The room in the evening: warm boards, a lamp's light, and the sill with a plant and a cup.
  function wallPicture() {
    return kit.drawn(960, 540, function (c) {
      var wall = c.createLinearGradient(0, 0, 0, 540)
      wall.addColorStop(0, '#2b5a63')
      wall.addColorStop(1, '#1d3f4b')
      c.fillStyle = wall
      c.fillRect(0, 0, 960, 540)
      for (var i = 0; i < 14; i++) {
        c.fillStyle = i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)'
        c.fillRect(i * 72, 0, 36, 540)
      }
      for (i = 0; i < 42; i++) {
        var x = 18 + (i % 14) * 72
        var y = 60 + Math.floor(i / 14) * 170 + (i % 2) * 85
        c.fillStyle = 'rgba(143,232,220,0.1)'
        for (var k = 0; k < 5; k++) art.dot(c, x + Math.cos(k * 1.257) * 9, y + Math.sin(k * 1.257) * 9, 6)
      }
      var light = c.createRadialGradient(480, 230, 120, 480, 230, 560)
      light.addColorStop(0, 'rgba(255,214,140,0.34)')
      light.addColorStop(1, 'rgba(255,214,140,0)')
      c.fillStyle = light
      c.fillRect(0, 0, 960, 540)
    })
  }

  // For the first screen: somebody to find out about.
  function sunPicture() {
    return kit.drawn(PANE.wide, PANE.high, function (c) {
      var sky = c.createLinearGradient(0, 0, 0, 378)
      sky.addColorStop(0, '#59c3ea')
      sky.addColorStop(1, '#c9f3ee')
      c.fillStyle = sky
      c.fillRect(0, 0, 576, 378)
      c.fillStyle = '#2aa6b8'
      c.fillRect(0, 290, 576, 88)
      for (var i = 0; i < 12; i++) {
        c.save()
        c.translate(288, 176)
        c.rotate(i * Math.PI / 6)
        art.shape(c, [-20, -112, 0, -160, 20, -112])
        art.inked(c, '#ffb02e', 6)
        c.restore()
      }
      c.beginPath()
      c.arc(288, 176, 104, 0, TURN)
      art.inked(c, GOLD, 8)
      for (var side = -1; side <= 1; side += 2) {
        art.oval(c, 288 + side * 36, 156, 13, 18)
        c.fillStyle = art.INK
        c.fill()
        art.dot(c, 292 + side * 36, 149, 5, '#ffffff')
        art.dot(c, 288 + side * 66, 192, 14, '#ff9a5a')
      }
      c.lineWidth = 9
      c.lineCap = 'round'
      c.strokeStyle = art.INK
      c.beginPath()
      c.arc(288, 180, 44, 0.35, Math.PI - 0.35)
      c.stroke()
    })
  }

  // --- The window ---

  function movePane(passed) {
    var wide = shot ? shot.wide : pane.wide
    var high = shot ? shot.high : pane.high
    var t = kit.still ? 1 : 1 - Math.exp(-passed / 70)
    pane.wide = Math.abs(wide - pane.wide) < 1 ? wide : pane.wide + (wide - pane.wide) * t
    pane.high = Math.abs(high - pane.high) < 1 ? high : pane.high + (high - pane.high) * t
  }
  function left() { return PANE.x - pane.wide / 2 }
  function top() { return PANE.top + (PANE.high - pane.high) / 2 }
  function screenX(x) { return left() + x / WIDE * pane.wide }
  function screenY(y) { return top() + y / HIGH * pane.high }

  function drawFrame(g) {
    var x = left()
    var y = top()
    var w = pane.wide
    var h = pane.high
    g.lineJoin = 'round'
    g.lineWidth = 30
    g.strokeStyle = art.INK
    g.strokeRect(x - 7, y - 7, w + 14, h + 14)
    g.lineWidth = 19
    g.strokeStyle = '#c98246'
    g.strokeRect(x - 7, y - 7, w + 14, h + 14)
    g.lineWidth = 4
    g.strokeStyle = '#eab57c'
    g.strokeRect(x - 11, y - 11, w + 22, h + 22)
    // The sill.
    g.fillStyle = art.INK
    g.fillRect(x - 38, y + h + 10, w + 76, 18)
    g.fillStyle = '#eab57c'
    g.fillRect(x - 34, y + h + 13, w + 68, 11)
  }

  // --- Whoever stands there ---

  function between(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }
  function far(a, b) { return Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2)) }

  // The same as `handOf` and `onGlass` in glass.mjs: what one sees is what wipes.
  function handOf(points, side, torso) {
    var shoulder = points[1 + side]
    var elbow = points[3 + side]
    var hand = points[5 + side]
    if (hand && (elbow ? far(hand, elbow) <= torso * 1.05 : shoulder && far(hand, shoulder) <= torso * 1.7)) return hand
    if (!elbow || !shoulder || far(elbow, shoulder) > torso * 1.05) return null
    return [elbow[0] * 1.9 - shoulder[0] * 0.9, elbow[1] * 1.9 - shoulder[1] * 0.9]
  }

  function onGlass(at, points, torso, centre, people, i) {
    var shoulders = between(points[1], points[2])
    var by = 125 / torso
    var half = HALVES[people][i]
    var x = MIDDLES[people][i] + art.clamp(shoulders[0] - centre, -130, 130) + (at[0] - shoulders[0]) * by * STRETCH[people]
    var y = ((at[1] - shoulders[1]) * by - TOP) / (LOW - TOP) * HIGH
    return [art.clamp(x, half[0], half[1]), art.clamp(y, 0, HIGH)]
  }

  function handsOf(one, i, people, place) {
    var torso = place && place[0]
    var hasAll = place && place[2]
    if (!one.points || !one.points[1] || !one.points[2]) return [null, null]
    return [0, 1].map(function (side) {
      var at = handOf(one.points, side, torso || 125)
      return at && onGlass(at, one.points, torso || 125, CENTRES[people][i], hasAll ? 1 : people, hasAll ? 0 : i)
    })
  }

  // The cloths, large and in their colour, tilted by how they move.
  function drawCloths(g, now, show) {
    now.people.forEach(function (one, i) {
      if (!one.here && !one.points) return
      handsOf(one, i, now.people.length, show[PLACES][i]).forEach(function (at, side) {
        var n = i * 2 + side
        if (!at) { cloths[n] = null; return }
        var was = cloths[n] || { x: at[0], y: at[1], turn: 0 }
        var dx = at[0] - was.x
        var dy = at[1] - was.y
        cloths[n] = { x: at[0], y: at[1], turn: was.turn * 0.85 + art.clamp(dx * 0.02, -0.5, 0.5) * 0.15 }
        squeak(n, at, dx, dy)
        drawCloth(g, one.slot, screenX(at[0]), screenY(at[1]), side, cloths[n].turn)
      })
    })
  }

  function clothOf(slot) {
    var n = slot % art.PAINTS.length
    return pictures.cloths[n] || (pictures.cloths[n] = clothPicture(art.PAINTS[n]))
  }

  function drawCloth(g, slot, x, y, side, turn) {
    var picture = clothOf(slot)
    g.save()
    g.translate(x, y)
    g.rotate((side ? 0.12 : -0.12) + turn * 3)
    if (!side) g.scale(-1, 1)
    g.drawImage(picture, -50, -46, 100, 91)
    g.restore()
  }

  // Wet glass squeaks: once in so many pixels, and higher on the way up.
  function squeak(n, at, dx, dy) {
    var one = squeaked[n] || (squeaked[n] = { way: 0, at: -Infinity })
    one.way += Math.sqrt(dx * dx + dy * dy)
    var time = performance.now()
    if (one.way < 150 || time - one.at < 230) return
    if (one.quiet) return
    one.way = 0
    one.at = time
    kit.sound(dy < 0 ? 'squeak' : 'squeal')
  }

  // Small, under the window, and it goes with them: to one name or the other.
  function drawFigure(g, one, i, people, x, size, face, hop) {
    if (!one.points || !one.points[1]) return
    var sits = !one.points[9] && !one.points[10] && !one.points[11] && !one.points[12]
    var hips = one.points[7] && one.points[8] ? between(one.points[7], one.points[8]) : null
    g.save()
    g.translate(x + one.side * 0.42, 537 - (hop || 0))
    g.scale(size, size)
    g.translate(-CENTRES[people][i] - one.side * 0.6, -524)
    if (sits && hips) {
      // Down on a stool, and not with nothing under them.
      var seat = Math.max(hips[1], 300) + 20
      g.translate(0, 455 - seat)
      ;[-1, 1].forEach(function (way) { art.limb(g, hips[0] + way * 34, seat + 8, hips[0] + way * 38, seat + 34, hips[0] + way * 42, seat + 58, 12, '#b56a34') })
      art.oval(g, hips[0], seat, 58, 16)
      art.inked(g, '#e2b372', 9)
    }
    art.drawPuppet(g, one.slot, one.points, { face: face })
    g.restore()
  }

  function figures(now, show) {
    var count = now.people.length
    return now.people.map(function (one, i) { return { one: one, i: i, x: count === 1 ? MIDDLE : MIDDLE - 46 + i * 92, size: count === 1 ? 0.3 : 0.27, aim: show[PLACES][i] ? show[PLACES][i][1] : 0 } })
  }

  // --- The two names ---

  function smooth(t) { t = art.clamp(t, 0, 1); return t * t * (3 - 2 * t) }
  function bounce(t) { t = art.clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3) * Math.cos(t * 7) }

  // In one line, or in two or three when it's long.
  function linesOf(text, most) {
    var words = text.split(' ')
    var count = Math.min(words.length, Math.ceil(text.length / most), 3)
    if (count < 2) return [text]
    var lines = []
    var goal = text.length / count
    words.forEach(function (word) {
      var line = lines[lines.length - 1]
      if (line !== undefined && (line.length + word.length / 2 < goal || lines.length === count)) lines[lines.length - 1] = line + ' ' + word
      else lines.push(word)
    })
    return lines
  }
  function writeName(text, x, y, size, room, high, fill, most) {
    var lines = linesOf(text, most)
    var each = Math.min(size, high / lines.length)
    lines.forEach(function (line, n) { kit.fit(line, x, y + (n - (lines.length - 1) / 2) * each * 0.98, Math.round(each), room, fill) })
  }

  function drawArrow(g, x, y, way, size, fill) {
    g.save()
    g.translate(x, y)
    g.scale(way * size, size)
    art.shape(g, [-18, -9, 2, -9, 2, -24, 26, 0, 2, 24, 2, 9, -18, 9])
    art.inked(g, fill, 6)
    g.restore()
  }

  var SIGN = { wide: 350, high: 85, y: 455 }
  function drawSign(g, side, x, y, share, wide, isLit) {
    var way = side ? 1 : -1
    g.save()
    g.translate(x, y)
    if (wide !== 1) g.scale(wide, 1)
    g.drawImage(pictures.planks[isLit ? 2 : side], -175, 0, SIGN.wide, SIGN.high)
    if (share > 0) {
      // It fills up from the middle of the screen outward.
      g.save()
      art.shape(g, [-167, 12, 170, 9, 170, 73, -169, 76])
      g.clip()
      g.fillStyle = 'rgba(64,220,170,0.92)'
      var long = 340 * share
      g.fillRect(way < 0 ? 170 - long : -170, 0, long, SIGN.high)
      g.restore()
    }
    g.restore()
  }

  function drawSigns(g, now, show) {
    var ms = now.ms - show[SINCE] * 10
    var names = view.choices
    for (var side = 0; side < 2; side++) {
      var way = side ? 1 : -1
      var come = kit.still ? 1 : bounce(ms / 520 - side * 0.15)
      var share = art.clamp(way * show[METER] / 100, 0, 1)
      var x = MIDDLE + way * (298)
      var y = SIGN.y + (1 - come) * 130 + (share > 0 && !kit.still ? Math.sin(now.at / 40) * 1.5 * share : 0)
      drawSign(g, side, x, y, share, 1, false)
      drawArrow(g, x + way * 142, y + 43, way, share > 0 ? 1.1 : 0.9 + (kit.still ? 0 : 0.08 * Math.sin(now.at / 180)), share > 0 ? MINT : '#ffffff')
      writeName(names[side], x - way * 20, y + 43, 46, 252, 74, '#ffffff', 13)
    }
  }

  // The right name comes to the middle, and the other one falls down.
  function drawAnswer(g, now, show) {
    var ms = now.ms - show[SINCE] * 10
    var right = show[RIGHT]
    var names = view.choices
    var t = kit.still ? 1 : smooth(ms / 420)
    var other = 1 - right
    if (!kit.still && ms < 700) {
      g.save()
      g.translate(MIDDLE + (other ? 298 : -298), SIGN.y + ms * ms / 1500)
      g.rotate((other ? 1 : -1) * ms / 1500)
      drawSign(g, other, 0, 0, 0, 1, false)
      g.restore()
    }
    var x = MIDDLE + (right ? 298 : -298) * (1 - t)
    var beat = kit.still ? 1 : 1 + 0.1 * Math.max(0, 1 - Math.abs(ms - 480) / 160)
    drawSign(g, right, x, SIGN.y, 0, (1 + 0.72 * t) * beat, show[ANSWER] === right)
    writeName(names[right], x, SIGN.y + 43, art.mix(46, 66, t) * beat, art.mix(252, 550, t), 74, '#ffffff', t < 0.5 ? 13 : 24)
  }

  // --- Beside the window ---

  function drawScore(g, show, ms) {
    var isGood = show[PHASE] === SHOWS && show[ANSWER] === show[RIGHT]
    var fly = isGood && !kit.still ? art.clamp((ms - 500) / 600, 0, 1) : 1
    var score = show[SCORE] - (isGood && fly < 1 ? show[STARS] : 0)
    var beat = isGood && fly === 1 && !kit.still ? 1 + 0.3 * Math.max(0, 1 - (ms - 1100) / 220) : 1
    g.drawImage(pictures.star, 46 - 32 * beat, 50 - 32 * beat, 64 * beat, 64 * beat)
    kit.write(String(score), 88, 50, 56, '#ffffff', 'left')
    if (show[PHASE] === ROW) return
    // What this photo is worth: one after the other goes out as more is wiped.
    for (var i = 0; i < 5; i++) {
      var x = 24 + i * 31
      var y = 122
      var isOn = i < show[STARS] && (show[PHASE] !== SHOWS || isGood)
      if (isGood && isOn) {
        var t = smooth(fly * 1.4 - i * 0.08)
        if (t >= 1) isOn = false
        else { x = art.mix(x, 46, t); y = art.mix(y, 50, t) - Math.sin(t * Math.PI) * 30 }
      }
      g.drawImage(isOn ? pictures.star : pictures.hole, x - 16, y - 16, 32, 32)
    }
  }

  // How many there are and how they went: a star for one they knew, a smile for one they didn't.
  function drawSoFar(g, show, at) {
    var total = view.total || 6
    var done = view.photos || []
    for (var i = 0; i < total; i++) {
      var x = 813 + (i % 3) * 54
      var y = 264 + Math.floor(i / 3) * 48
      var isNow = i === show[PART]
      var known = i < done.length ? done[i].known : isNow && show[PHASE] === SHOWS ? show[ANSWER] === show[RIGHT] : null
      var grow = isNow && !kit.still ? 1 + 0.05 * Math.sin(at / 260) : 1
      g.drawImage(known === null ? (isNow ? pictures.panes[1] : pictures.panes[0]) : known ? pictures.panes[2] : pictures.panes[3], x - 26 * grow, y - 21 * grow, 52 * grow, 42 * grow)
    }
  }

  function smallPane(kind) {
    return kit.drawn(128, 104, function (c) {
      c.scale(2, 2)
      c.fillStyle = art.INK
      c.fillRect(2, 2, 60, 48)
      c.fillStyle = kind === 1 ? '#ffffff' : '#c98246'
      c.fillRect(5, 5, 54, 42)
      c.fillStyle = kind === 0 ? '#7f9aa6' : kind === 1 ? '#cfe2ea' : kind === 2 ? '#1c8f7c' : '#5a7683'
      c.fillRect(10, 10, 44, 32)
      if (kind === 2) star(c, 32, 27, 15, GOLD, 4)
      if (kind !== 3) return
      c.strokeStyle = '#ffffff'
      c.lineWidth = 4
      c.lineCap = 'round'
      c.beginPath()
      c.arc(32, 24, 10, 0.3, Math.PI - 0.3)
      c.moveTo(26, 19)
      c.lineTo(26, 20)
      c.moveTo(38, 19)
      c.lineTo(38, 20)
      c.stroke()
    })
  }

  // The first two times a small one shows what to do.
  function drawHint(g, now, show) {
    var asks = show[PHASE] === ASKS
    if (show[PART] > 1 || show[PHASE] === SHOWS) return
    var t = now.at / (asks ? 520 : 260)
    var way = kit.still ? -1 : Math.sin(t)
    g.save()
    g.translate(92, 262)
    g.beginPath()
    g.arc(0, 0, 72, 0, TURN)
    g.fillStyle = '#fffdf3'
    g.fill()
    g.lineWidth = 8
    g.strokeStyle = GOLD
    g.stroke()
    g.translate(0, 58)
    g.scale(0.52, 0.52)
    if (asks) art.drawBuddy(g, now.people[0].slot, { face: 'happy', lean: way * 0.9, left: 0.1, right: 0.1, sits: view.sit })
    else art.drawBuddy(g, now.people[0].slot, { face: 'back', left: 0.55 + 0.4 * way, right: 0.55 - 0.4 * way })
    g.restore()
    kit.write(asks ? 'Lean!' : 'Wipe!', 92, 366, 50, '#ffffff')
  }

  function drawWord(g, show, ms) {
    var grow = kit.still ? 1 : 1 + 0.5 * Math.max(0, 1 - ms / 150)
    if (show[ANSWER] < 0) return
    if (show[ANSWER] === show[RIGHT]) {
      kit.write('Yes!', 92, 232, 70, MINT, null, grow)
      kit.write('+' + show[STARS], 78, 306, 62, GOLD, null, grow)
      g.drawImage(pictures.star, 112, 282, 46, 46)
    } else kit.write('Nearly!', 92, 262, 44, '#ffb84d', null, grow)
  }

  // --- The round ---

  function drawGecko(g, show, now, ms) {
    if (kit.still || show[PART] % 2 === 0 || show[PHASE] === SHOWS) return
    var t = (now.ms - (show[PHASE] === WIPES ? show[SINCE] * 10 : told ? told.began : 0) - 900) / 2100
    if (t < 0 || t > 1) return
    // It stops once and looks.
    var along = t < 0.4 ? t / 0.4 * 0.5 : t < 0.6 ? 0.5 : 0.5 + (t - 0.6) / 0.4 * 0.5
    var x = left() - 70 + along * (pane.wide + 140)
    var isStill = t >= 0.4 && t < 0.6
    g.save()
    g.translate(x, top() + 34 + Math.sin(along * 9) * 8)
    g.drawImage(pictures.gecko[isStill ? 0 : Math.floor(now.at / 80) % 2], -60, -32, 120, 65)
    g.restore()
  }

  function drawGlass(g, now, show, passed) {
    var ms = now.ms - show[SINCE] * 10
    var shows = show[PHASE] === SHOWS
    var sweep = shows ? (kit.still ? 1.1 : (ms - 60) / 520) : 0
    movePane(passed)
    var fresh = moveFog(show[GLASS], passed, sweep)
    if (!shows) moveDrops(fresh, passed)
    else if (sweep >= 1) drops = []
    var age = now.ms - (told ? told.began : now.ms)
    var tip = paintFog(age, shows ? -1 : show[DOODLE])
    var x = left()
    var y = top()
    if (shot) g.drawImage(shot.sharp, x, y, pane.wide, pane.high)
    else {
      g.fillStyle = '#3f6878'
      g.fillRect(x, y, pane.wide, pane.high)
    }
    g.save()
    g.beginPath()
    g.rect(x, y, pane.wide, pane.high)
    g.clip()
    g.drawImage(fog.layer, x, y, pane.wide, pane.high)
    drops.forEach(function (one) {
      if (one.y >= HIGH - 5) return
      g.drawImage(pictures.drop, screenX(one.x + one.bend) - one.size * 0.75, screenY(one.y) - one.size, one.size * 1.5, one.size * 2)
    })
    if (tip) g.drawImage(pictures.finger, screenX(tip[0]) - 14, screenY(tip[1]) - 12, 100, 120)
    drawGecko(g, show, now, age)
    if (shows && sweep > 0 && sweep < 1.1 && !kit.still) g.drawImage(pictures.wiper, x + sweep * pane.wide - 26, y - 6, 48, pane.high + 12)
    g.restore()
    drawFrame(g)
  }

  // A hand with one finger out, from below. Its tip is at 14, 12.
  function fingerPicture() {
    return kit.drawn(200, 240, function (c) {
      c.scale(2, 2)
      c.lineCap = c.lineJoin = 'round'
      for (var pass = 0; pass < 2; pass++) {
        c.strokeStyle = c.fillStyle = pass ? '#ffd9b0' : art.INK
        c.lineWidth = pass ? 13 : 22
        c.beginPath()
        c.moveTo(14, 14)
        c.lineTo(36, 46)
        c.moveTo(30, 62)
        c.lineTo(44, 78)
        c.stroke()
        art.oval(c, 52, 58, pass ? 20 : 24.5, pass ? 17 : 21.5, 0.5)
        c.fill()
        c.strokeStyle = pass ? '#ff7f2a' : art.INK
        c.lineWidth = pass ? 26 : 35
        c.beginPath()
        c.moveTo(68, 82)
        c.lineTo(84, 114)
        c.stroke()
      }
      c.strokeStyle = 'rgba(26,35,50,0.5)'
      c.lineWidth = 3
      for (var i = 0; i < 3; i++) {
        c.beginPath()
        c.moveTo(48 + i * 8, 44 + i * 5)
        c.lineTo(43 + i * 8, 54 + i * 5)
        c.stroke()
      }
    })
  }

  // All of them at the end, clear, on two strings.
  function drawRow(g, now, show) {
    var list = view.photos || []
    var ms = now.at - rowAt
    var top3 = Math.ceil(list.length / 2)
    var rows = list.length <= 3 ? [list.length] : [top3, list.length - top3]
    rows.forEach(function (count, row) {
      var y = rows.length === 1 ? 170 : row ? 296 : 66
      for (var pass = 0; pass < 2; pass++) {
        g.lineWidth = pass ? 3 : 7
        g.strokeStyle = pass ? '#ffffff' : art.INK
        g.beginPath()
        g.moveTo(-10, y - 6)
        g.quadraticCurveTo(400, y + 18, rows.length === 1 ? 970 : 778, y - 6)
        g.stroke()
      }
    })
    list.forEach(function (photo, n) {
      var row = rows.length > 1 && n >= top3 ? 1 : 0
      var inRow = row ? n - top3 : n
      var x = (row ? 150 : 138) + inRow * 254 + (rows.length === 1 ? 88 : 0)
      var y = rows.length === 1 ? 170 : row ? 296 : 66
      var age = ms - n * 260
      if (age < 0 && !kit.still) return
      var drop = kit.still ? 1 : smooth(age / 240)
      var picture = polaroid(photo)
      g.save()
      g.translate(x, y + 6)
      g.rotate((n * 37 % 7 - 3) * 0.011 + (kit.still ? 0 : Math.sin(now.at / 800 + n) * 0.02 + Math.max(0, 1 - age / 800) * Math.sin(age / 90) * 0.12))
      g.globalAlpha = drop
      g.drawImage(picture, -122, -(1 - drop) * 50, 244, 218)
      g.globalAlpha = 1
      g.fillStyle = art.INK
      g.fillRect(-7, -12, 14, 28)
      g.fillStyle = GOLD
      g.fillRect(-4, -9, 8, 22)
      if (photo.known) g.drawImage(pictures.star, 84, 122, 46, 46)
      g.restore()
    })
    kit.write(String(show[SCORE]), 872, 268, 84, '#ffffff')
    g.drawImage(pictures.star, 836, 152, 72, 72)
    now.people.forEach(function (one, i) {
      drawFigure(g, one, i, now.people.length, now.people.length === 1 ? 880 : 842 + i * 80, now.people.length === 1 ? 0.36 : 0.28, 'happy', 0)
    })
  }

  // One this page never had, because the TV came later, is a clear window with its name.
  function polaroid(photo) {
    var small = kept[photo.serial]
    var made = pictures.row[photo.serial]
    if (made && made.name === photo.name && made.small === small) return made.picture
    made = pictures.row[photo.serial] = { name: photo.name, small: small, picture: kit.drawn(488, 436, function (c) {
      c.scale(2, 2)
      c.fillStyle = art.INK
      c.fillRect(0, 0, 244, 218)
      c.fillStyle = '#ffffff'
      c.fillRect(5, 5, 234, 208)
      c.fillStyle = small ? '#e9eef0' : '#9ad3ec'
      c.fillRect(13, 13, 218, 150)
      if (small) {
        var by = Math.min(218 / small.width, 150 / small.height)
        c.drawImage(small, 122 - small.width * by / 2, 88 - small.height * by / 2, small.width * by, small.height * by)
      } else art.dot(c, 122, 88, 34, '#fff0a4')
      c.fillStyle = art.INK
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      var lines = linesOf(photo.name, 20)
      var size = Math.min(30, 44 / lines.length)
      lines.forEach(function (line, n) {
        var font = size
        do c.font = '800 ' + font + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
        while (c.measureText(line).width > 222 && --font > 9)
        c.fillText(line, 122, 188 + (n - (lines.length - 1) / 2) * size)
      })
    }) }
    return made.picture
  }

  function draw(g, now) {
    var show = now.newest
    var passed = last === null ? 16 : art.clamp(now.at - last, 0, 100)
    last = now.at
    prepare()
    g.drawImage(pictures.wall, 0, 0)
    if (show[PHASE] === ROW) return drawRow(g, now, show)
    var ms = now.ms - show[SINCE] * 10
    var shows = show[PHASE] === SHOWS
    drawGlass(g, now, show, passed)
    if (!shows) drawCloths(g, now, show)
    if (!shows && show[PHASE] !== WIPES && view.choices) drawSigns(g, now, show)
    if (show[PHASE] === WIPES) kit.write(ASK[view.kind] || ASK.person, 200, 498, 50, GOLD)
    var isGood = shows && show[ANSWER] === show[RIGHT]
    var aside = shows ? (kit.still ? 1 : smooth(ms / 380)) : 0
    figures(now, show).forEach(function (one) {
      var way = one.i ? 1 : -1
      var hop = isGood && !kit.still ? Math.abs(Math.sin(ms / 130)) * 26 : 0
      drawFigure(g, one.one, one.i, now.people.length, art.mix(one.x, MIDDLE + way * 394, aside), art.mix(one.size, 0.36, aside), isGood ? 'happy' : shows && show[ANSWER] >= 0 ? 'wow' : 'happy', hop)
    })
    if (shows && show[RIGHT] >= 0 && view.choices) drawAnswer(g, now, show)
    drawScore(g, show, ms)
    if (shows) drawWord(g, show, ms)
    else drawHint(g, now, show)
    drawSoFar(g, show, now.at)
  }

  // --- What happens once ---

  function frame(show, how) {
    var phase = show[PHASE]
    var ms = how.ms - show[SINCE] * 10
    if (!told) {
      // Another photo, or a TV that came in the middle of one.
      told = { phase: null, began: phase === WIPES ? show[SINCE] * 10 : how.ms - 5200, meter: 0 }
      last = null
      cloths = []
      if (phase === WIPES && ms < 500) fillFog()
      if (phase === ROW) { rowAt = performance.now(); pictures.row = {} }
    }
    var step = Math.floor(Math.abs(show[METER]) / 34)
    if (phase === ASKS && step > told.meter) kit.sound('tick')
    told.meter = step
    if (phase === told.phase) return
    told.phase = phase
    if (ms > 900) return // An old story.
    if (phase === WIPES) kit.sound('finger')
    if (phase === ASKS) kit.sound('pop')
    if (phase === ROW) kit.sound('win')
    if (phase !== SHOWS) return
    kit.sound('wiper')
    if (show[ANSWER] === show[RIGHT]) kit.sound(show[STARS] === 5 ? 'win' : 'gold')
    else if (show[ANSWER] >= 0) kit.sound('laugh')
  }

  // --- Behind everything, and the first picture ---

  function back(g) { g.drawImage(pictures.back, 0, 0) }

  function backPicture() {
    return kit.drawn(960, 540, function (c) {
      c.drawImage(pictures.wall, 0, 0)
      c.drawImage(pictures.plain, PANE.x - 288, PANE.top, PANE.wide, PANE.high)
      c.save()
      c.translate(PANE.x - 288 + 130, PANE.top)
      c.globalAlpha = 0.6
      c.strokeStyle = '#4f7f92'
      c.lineCap = c.lineJoin = 'round'
      c.lineWidth = 16
      c.scale(FINE, FINE)
      c.lineWidth = 9
      drawDoodle(c, DOODLES[0], 1)
      c.restore()
      pane = { wide: PANE.wide, high: PANE.high }
      drawFrame(c)
    })
  }

  var DEMO_MS = 7200
  var demoBits, demoTurn, demoLast
  function demo(g, ms, first) {
    var t = kit.still ? 3300 : ms % DEMO_MS
    var turn = Math.floor(ms / DEMO_MS)
    if (demoTurn !== turn || !demoBits) {
      demoTurn = turn
      demoBits = []
      for (var i = 0; i < COLUMNS; i++) demoBits.push(0)
      fillFog()
      if (kit.still) for (i = 6; i < 25; i++) demoBits[i] = Math.pow(2, 17) - 16
    }
    var passed = kit.still ? 1000 : art.clamp(ms - (demoLast || 0), 0, 100)
    demoLast = ms
    view = first
    pane = { wide: PANE.wide, high: PANE.high }
    var asks = t > 3000
    var shows = t > 5200
    var a = t / 210
    // Two cloths, each its own way.
    var spots = [[210 + Math.sin(a) * 120, 60 + t / 3000 * 220], [390 - Math.sin(a * 0.9) * 120, 80 + t / 3000 * 210]]
    if (!asks) spots.forEach(function (at) { clearAround(demoBits, at, 46) })
    var fresh = moveFog(demoBits, passed, shows ? (kit.still ? 0 : (t - 5200) / 520) : 0)
    if (shows) drops = []
    else moveDrops(fresh, passed)
    shot = null
    g.drawImage(pictures.wall, 0, 0)
    g.drawImage(pictures.sun, left(), top(), pane.wide, pane.high)
    paintFog(9999, -1)
    g.save()
    g.beginPath()
    g.rect(left(), top(), pane.wide, pane.high)
    g.clip()
    g.drawImage(fog.layer, left(), top(), pane.wide, pane.high)
    drops.forEach(function (one) { g.drawImage(pictures.drop, screenX(one.x + one.bend) - one.size * 0.75, screenY(one.y) - one.size, one.size * 1.5, one.size * 2) })
    if (shows && !kit.still && t < 5760) g.drawImage(pictures.wiper, left() + (t - 5200) / 520 * pane.wide - 26, top() - 6, 48, pane.high + 12)
    g.restore()
    drawFrame(g)
    var slot = first.slots[0]
    var lean = asks && !shows ? smooth((t - 3600) / 300) : 0
    if (asks) {
      var now = { ms: t, at: ms, people: [] }
      var show = [ASKS, 0, 300, 5, 0, art.clamp((t - 3900) / 10, 0, 100), 1, 1]
      view = { choices: ['The moon', 'The sun'] }
      if (shows) { show[SINCE] = 520; drawAnswer(g, now, show) } else drawSigns(g, now, show)
    } else spots.forEach(function (at, side) { drawCloth(g, slot, screenX(at[0]), screenY(at[1]), side, 0) })
    g.save()
    g.translate(shows ? 86 : MIDDLE + lean * 40, 536)
    g.scale(0.58, 0.58)
    art.drawBuddy(g, slot, { face: asks ? 'happy' : 'back', lean: lean, left: asks ? (shows ? 1 : 0.1) : 0.6 + 0.35 * Math.sin(a), right: asks ? (shows ? 1 : 0.1) : 0.6 - 0.35 * Math.sin(a) })
    g.restore()
    kit.write(asks ? 'Lean to the name!' : 'Wipe the window!', MIDDLE, 34, 50, '#ffffff')
    view = first
  }

  function clearAround(bits, at, wide) {
    for (var column = 0; column < COLUMNS; column++) {
      for (var row = 0; row < ROWS; row++) {
        if (!isClear(bits, column, row) && far([(column + 0.5) * CELL, (row + 0.5) * CELL], at) <= wide) bits[column] += Math.pow(2, row)
      }
    }
  }

  root.HafaBody.add('foggy', {
    title: 'Wipe the foggy window',
    names: { 1: [[105, 180]], 2: [[105, 180], [865, 385]] }, // Beside the window: the two names to choose stand under it.
    mount: function (tools) {
      kit = tools
      art = kit.art
      view = {}
      shot = loading = told = last = null
      kept = {}
      drops = []
      cloths = []
      squeaked = []
      rowAt = 0
      demoBits = demoTurn = demoLast = null
      pane = { wide: PANE.wide, high: PANE.high }
      pictures = { cloths: [], row: {}, dew: dewPicture() }
      pictures.plain = fogPicture(null)
      pictures.wall = wallPicture()
      pictures.back = backPicture()
      pictures.sun = sunPicture()
      pictures.star = kit.drawn(128, 128, function (c) { star(c, 64, 67, 52, GOLD, 11) })
      pictures.hole = kit.drawn(128, 128, function (c) { star(c, 64, 67, 50, '#24505b', 9) })
      pictures.planks = [plankPicture('#b5542e', '#8d3b1c'), plankPicture('#2f76b8', '#1e5a92'), plankPicture('#15866f', '#0b6654')]
      pictures.panes = [0, 1, 2, 3].map(smallPane)
      pictures.drop = dropPicture()
      pictures.gecko = [geckoPicture(0), geckoPicture(1)]
      pictures.wiper = wiperPicture()
      pictures.finger = fingerPicture()
      fog = newFog()
    },
    unmount: function () {
      stopLoading()
      dropShot()
      Object.keys(kept).forEach(dropSmall)
      kit = art = pictures = view = told = kept = pane = fog = drops = cloths = squeaked = demoBits = null
    },
    view: look,
    begin: function () { told = null },
    back: back,
    demo: demo,
    frame: frame,
    draw: draw
  })
}(typeof window !== 'undefined' ? window : this))
