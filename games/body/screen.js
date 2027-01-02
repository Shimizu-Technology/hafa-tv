/* The TV's part that every body game shares, written for an old browser. A game's own screen.js comes after this file, in
 * the same request, and calls HafaBody.add(id, game): games/modules/README.md, "Body games", says what's in `game`.
 * games/body/body.mjs says what the numbers of a frame are.
 *
 * Whoever stands there is always painted from the newest frame that has come, so their hands never wait.
 */
(function (root) {
  'use strict'

  var art = root.HafaBodyArt
  var INK = art.INK
  var newCanvas = art.newCanvas
  var mix = art.mix
  var clamp = art.clamp
  var dot = art.dot
  var shape = art.shape
  var inked = art.inked

  var WIDTH = 960
  var HEIGHT = 540
  var MIDDLE = 480
  var STEP_MS = 1000 / 30
  var CENTRES = { 1: [480], 2: [270, 690] } // Where each one's middle is on the stage. The same as in people.mjs.
  var SHOULDERS_Y = 205

  var game, ctx, view, g, still, pictures, wordCache, stage, cover, coverKey, loop, demoFrom, kit
  var people // What a game gets for each place, painted a little smoother than the numbers are.
  var glass // The mirror: how wide the picture is, and when its last joints came.
  var film // The picture in it, when the phone sends one.
  var video // The same game as the Mac draws it, or null: stage/show-tv.js.
  var tags // Who plays: each one's animal, and the plates with their names.
  var told // What has been said already, so a scene never says it twice.
  var drew = null // The last frame on the stage, to paint it once more.
  var look = null // What a game with a look of its own paints in place of this file: games/storybook/stage.js.
  var largeAt = -Infinity // When the mirror was last large, or beside the words.
  var nobodySince // When it began to say that it sees nobody, or null.
  var NOBODY_LONG = 2500 // It says so once it's been so for half a second: 3 s in all.

  function now() { return performance.now() }
  function sound(name) { ctx.sound(name) }

  function drawn(width, height, paint) {
    var canvas = newCanvas(width, height)
    paint(canvas.getContext('2d'))
    return canvas
  }

  // What the camera page says about itself, beside the checks: a tick, or not quite.
  function buildCheck(good) {
    return drawn(44, 44, function (c) {
      dot(c, 22, 22, 21, good ? MINT : AMBER)
      c.strokeStyle = c.fillStyle = '#08261f'
      c.lineCap = c.lineJoin = 'round'
      c.lineWidth = 6
      c.beginPath()
      if (good) {
        c.moveTo(12, 23)
        c.lineTo(19, 30)
        c.lineTo(32, 14)
      } else {
        c.moveTo(22, 11)
        c.lineTo(22, 23)
      }
      c.stroke()
      if (!good) dot(c, 22, 32, 3.6)
    })
  }

  // Big words with an outline, drawn once each.
  function words(text, size, fill) {
    var key = text + size + fill
    if (!wordCache[key]) {
      forgetWords()
      var font = '900 ' + size + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
      var probe = g
      probe.save()
      probe.font = font
      var wide = probe.measureText(text).width
      probe.restore()
      wordCache[key] = drawn(wide + size * 0.5, size * 1.5, function (c) {
        c.font = font
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.lineJoin = 'round'
        c.lineWidth = size * 0.24
        c.strokeStyle = INK
        c.strokeText(text, (wide + size * 0.5) / 2, size * 0.75)
        c.fillStyle = fill
        c.fillText(text, (wide + size * 0.5) / 2, size * 0.75)
      })
    }
    return wordCache[key]
  }

  // Something was on the stage that may not be seen any more, such as a photo that's hidden now. The stage and every word
  // written so far are emptied at once, and not when the next frame comes. What may still be seen is there again with the
  // same go, painted from the last frame, so it never blinks.
  function forgetAll() {
    Object.keys(wordCache).forEach(function (key) { wordCache[key].width = wordCache[key].height = 0 })
    wordCache = {}
    g.clearRect(0, 0, WIDTH, HEIGHT)
    game.back(g, 0)
    if (drew && drew.stage === view.stageNumber) draw(drew.from, drew.to, drew.mixed, drew.newest)
  }

  // A number that changes is a new picture each time. Only the last ones are kept: what's still in use comes again.
  var MOST_WORDS = 80
  function forgetWords() {
    if (Object.keys(wordCache).length >= MOST_WORDS) wordCache = {}
  }

  function write(text, x, y, size, fill, align, grow) {
    if (look) return look.write(g, text, x, y, size, fill, align, grow)
    var picture = words(text, size, fill || '#ffffff')
    var by = grow || 1
    var wide = picture.width * by
    var high = picture.height * by
    g.drawImage(picture, align === 'left' ? x - size * 0.25 * by : x - wide / 2, y - high / 2, wide, high)
  }

  // The same, but never wider than `room`.
  function fit(text, x, y, size, room, fill, align) {
    if (look) return look.write(g, text, x, y, size, fill, align, 1, room)
    write(text, x, y, size, fill, align, Math.min(1, room / words(text, size, fill || '#ffffff').width))
  }

  // --- The mirror: what the camera sees, the way a mirror shows it ---

  var MINT = '#6fffd0'
  var AMBER = '#ffb84d'
  var RED = '#ff7a6b'
  var TO_THE_MIDDLE = 3
  var NOBODY = 4
  var DARK = 5
  var SLOW = 9
  var TURNED = 10
  var SWITCHING = 11 // Only here: the phone goes from one camera to the other, and says nothing for a few seconds.
  // Between which joints there's a line: nose, shoulders, elbows, hands, hips, knees, feet.
  var BONES = [1, 2, 1, 3, 3, 5, 2, 4, 4, 6, 1, 7, 2, 8, 7, 8, 7, 9, 9, 11, 8, 10, 10, 12]
  // Where somebody could stand, while nobody does.
  var NOBODY_YET = [50, 20, 41, 33, 59, 33, 36, 45, 64, 45, 35, 57, 65, 57, 44, 58, 56, 58, 44, 75, 56, 75, 44, 91, 56, 91]

  // The most room there is for an upright picture and for a lying one. `large` is the first thing they see, `beside` is
  // next to the words while everything stands still, and `corner` is where no game puts anything.
  var PLACES = {
    large: { upright: [60, 40, 345, 460], lying: [40, 97, 460, 345] },
    beside: { upright: [56, 112, 240, 320], lying: [48, 152, 320, 240] },
    corner: { upright: [812, 16, 132, 176], lying: [792, 16, 152, 114] }
  }
  var IN_THE_PICTURE = { upright: [800, 16, 144, 192], lying: [734, 16, 210, 158] } // Beside what the Mac paints: drawHello().

  // The picture comes by itself, beside the frames. Two images take turns, and there's one request at a time: while
  // one is on its way only the newest address is kept, so a slow TV gets fewer and never falls behind.
  var FILM_QUIET = 1500 // Older than this, and it's the quiet ground again.
  var FILM_LOST = 3000
  var painted = null // Where the last picture is on the canvas.
  var turnedAt = -Infinity
  var turnedFrom = -Infinity

  function newFilm() {
    return { images: [document.createElement('img'), document.createElement('img')], next: 0, want: null, loading: false, askedAt: -Infinity, shown: null, at: 0, timer: null, end: null }
  }

  function dropFilm() {
    if (film) {
      clearTimeout(film.timer)
      clearTimeout(film.end)
      film.images.forEach(function (image) {
        image.onload = image.onerror = null
        image.removeAttribute('src')
      })
    }
    film = null
  }

  function mirror(said) {
    if (!film) return
    if (said && said.src) {
      film.want = said.src
      loadFilm()
      return
    }
    dropFilm()
    film = newFilm()
    // Where nothing paints just now, it would stay on the glass.
    if (painted && loop === null) {
      g.fillStyle = '#13242f'
      g.fillRect(painted[0], painted[1], painted[2], painted[3])
    }
    painted = null
    filmChanged()
  }

  function loadFilm() {
    var mine = film
    if (!mine.want || mine.timer !== null || (mine.loading && now() - mine.askedAt < FILM_LOST)) return
    var wait = mine.askedAt + (told === 'play' ? 150 : 100) - now()
    if (wait > 1) {
      mine.timer = setTimeout(function () {
        mine.timer = null
        if (film === mine) loadFilm()
      }, wait)
      return
    }
    var image = mine.images[mine.next]
    function done(isThere) {
      if (film !== mine) return
      mine.loading = false
      if (isThere) {
        mine.shown = image
        mine.next = 1 - mine.next
        mine.at = now()
        clearTimeout(mine.end)
        mine.end = setTimeout(filmChanged, FILM_QUIET + 50)
        filmChanged()
      }
      loadFilm()
    }
    image.onload = function () { done(image.naturalWidth > 0) } // An old TV may call a broken one loaded.
    image.onerror = function () { done(false) }
    mine.loading = true
    mine.askedAt = now()
    image.src = mine.want
    mine.want = null
  }

  function pictureNow() { return film && film.shown && now() - film.at <= FILM_QUIET ? film.shown : null }

  // As in a mirror, like the outline over it.
  function drawPicture(c, picture, x, y, wide, high) {
    c.save()
    c.translate(x + wide, y)
    c.scale(-1, 1)
    c.drawImage(picture, 0, 0, wide, high)
    c.restore()
  }

  // Before the first round nothing paints by itself.
  function filmChanged() {
    if (view && view.step === 'camera') showSetUp()
  }

  function boxOf(place) {
    var most = (place === 'hello' ? IN_THE_PICTURE : PLACES[place])[glass.wide > 100 ? 'lying' : 'upright']
    var wide = Math.min(most[2], most[3] * glass.wide / 100)
    var high = wide * 100 / glass.wide
    // In the corner it stays at the edge and the top, and everywhere else in the middle of its place.
    return place === 'corner'
      ? [most[0] + most[2] - wide, most[1], wide, high]
      : [most[0] + (most[2] - wide) / 2, most[1] + (most[3] - high) / 2, wide, high]
  }

  function rounded(c, x, y, wide, high, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arc(x + wide - r, y + r, r, -Math.PI / 2, 0)
    c.arc(x + wide - r, y + high - r, r, 0, Math.PI / 2)
    c.arc(x + r, y + high - r, r, Math.PI / 2, Math.PI)
    c.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5)
    c.closePath()
  }

  // --- Whoever stands there ---

  function newPeople() {
    return [0, 1].map(function (i) {
      return { i: i, slot: 0, here: false, sign: 0, side: 0, crouch: 0, jumps: 0, moved: 0, joints: null, points: null, size: null, at: -Infinity }
    })
  }

  // The joints are whole numbers, and without a moment of smoothing they'd tremble. But a hand is never painted further
  // than BEHIND from where the game's rules have it, in pixels of the stage: what one sees is what touches.
  var BEHIND = 5
  function smooth(before, next, passed, size) {
    if (!before || passed > 400) return next.slice()
    var high = size ? size[0] : 8 // Pixels for 1 %.
    var wide = high * glass.wide / 100
    var calm = next.slice()
    for (var i = 0; i < next.length; i += 2) {
      if (next[i] < 0 || before[i] < 0) continue
      var x = before[i] - next[i]
      var y = before[i + 1] - next[i + 1]
      var far = Math.sqrt(x * x * wide * wide + y * y * high * high)
      var keep = Math.min(Math.exp(-passed / 45), far > 0 ? BEHIND / far : 1)
      calm[i] += x * keep
      calm[i + 1] += y * keep
    }
    return calm
  }

  // The places and the mirror of the newest frame. A place without joints for a moment keeps the ones it had.
  function follow(f, at) {
    var places = f[2]
    var mirror = f[3]
    var passed = at - glass.at
    if (mirror.length > 0) {
      glass.wide = mirror[0]
      glass.at = at
    }
    glass.isThere = mirror.length > 0
    people.forEach(function (one, i) {
      var place = places[i]
      if (!place) {
        one.here = false
        one.joints = one.points = null
        return
      }
      one.slot = view.slots[i] % art.PAINTS.length
      one.here = place[0] === 1
      one.sign = place[1]
      one.side = place[2]
      one.crouch = place[3]
      one.jumps = place[4]
      one.moved = place[5]
      one.size = place.length > 6 ? place.slice(6) : null
      var joints = mirror[i + 1]
      if (joints && joints.length > 0) {
        one.joints = smooth(one.joints, joints, passed, one.size)
        one.at = at
      } else if (at - one.at > 400) one.joints = null
      one.points = one.joints && one.size ? onStage(one, CENTRES[places.length][i]) : null
    })
  }

  // The same as `onStage` in people.mjs, so what they touch here is what the game says they touch.
  function onStage(one, centre) {
    var points = []
    for (var i = 0; i < one.joints.length; i += 2) {
      points.push(one.joints[i] < 0 ? null
        : [centre + (one.joints[i] - one.size[1]) * glass.wide / 100 * one.size[0], SHOULDERS_Y + (one.joints[i + 1] - one.size[2]) * one.size[0]])
    }
    return points
  }

  function playing() { return people.slice(0, view.people) }

  function lines(joints, box, width, colour, dots) {
    var i, a, b
    function x(n) { return box[0] + joints[n * 2] * box[2] / 100 }
    function y(n) { return box[1] + joints[n * 2 + 1] * box[3] / 100 }
    function isSeen(n) { return joints[n * 2] >= 0 }
    g.lineCap = g.lineJoin = 'round'
    g.lineWidth = width
    g.strokeStyle = colour
    g.beginPath()
    for (i = 0; i < BONES.length; i += 2) {
      a = BONES[i]
      b = BONES[i + 1]
      if (!isSeen(a) || !isSeen(b)) continue
      g.moveTo(x(a), y(a))
      g.lineTo(x(b), y(b))
    }
    g.stroke()
    if (isSeen(0)) {
      // The size of a head goes by the way from the nose to the shoulders, which stays when somebody turns.
      var neck = isSeen(1) && isSeen(2) ? (y(1) + y(2)) / 2 - y(0) : isSeen(1) ? y(1) - y(0) : isSeen(2) ? y(2) - y(0) : 0
      g.beginPath()
      g.arc(x(0), y(0), clamp(neck * 0.62, box[3] * 0.025, box[3] * 0.2), 0, Math.PI * 2)
      g.stroke()
    }
    if (!dots) return
    g.fillStyle = '#ffffff'
    g.beginPath()
    for (i = 1; i < joints.length / 2; i++) {
      if (!isSeen(i)) continue
      g.moveTo(x(i) + width * 0.8, y(i))
      g.arc(x(i), y(i), width * 0.8, 0, Math.PI * 2)
    }
    g.fill()
  }

  function noWaves(x, y, r) {
    g.strokeStyle = RED
    g.lineCap = 'round'
    g.lineWidth = r * 0.19
    for (var i = 1; i < 3; i++) {
      g.beginPath()
      g.arc(x, y + r * 0.6, r * i * 0.62, -Math.PI * 0.76, -Math.PI * 0.24)
      g.stroke()
    }
    g.beginPath()
    g.moveTo(x - r * 0.85, y + r * 0.85)
    g.lineTo(x + r * 0.85, y - r * 0.85)
    g.stroke()
    dot(g, x, y + r * 0.6, r * 0.15, RED)
  }

  function lamp(x, y, r) {
    dot(g, x, y - r * 0.25, r * 0.52, AMBER)
    g.fillRect(x - r * 0.24, y + r * 0.1, r * 0.48, r * 0.4)
    g.fillStyle = '#8fa3b0'
    g.fillRect(x - r * 0.24, y + r * 0.56, r * 0.48, r * 0.22)
    g.strokeStyle = AMBER
    g.lineCap = 'round'
    g.lineWidth = r * 0.11
    g.beginPath()
    for (var i = 0; i < 5; i++) {
      var a = Math.PI * (1 + i / 4)
      g.moveTo(x + Math.cos(a) * r * 0.74, y - r * 0.25 + Math.sin(a) * r * 0.74)
      g.lineTo(x + Math.cos(a) * r, y - r * 0.25 + Math.sin(a) * r)
    }
    g.stroke()
  }

  // Green, amber or red, and never the colour alone: there are always words beside it or under it.
  function toneOf(sign) { return sign === 0 || sign === 6 ? MINT : sign === NOBODY || sign === SLOW ? RED : AMBER }

  // Where to stand: a quiet mark on the floor of the picture, for each of them.
  function drawMarks(box, unit) {
    if (view.sit) return
    playing().forEach(function (one, i) {
      var x = box[0] + box[2] * (view.people === 1 ? 0.5 : 0.25 + 0.5 * i)
      var y = box[1] + box[3] * 0.93
      art.oval(g, x, y, box[2] * (view.people === 1 ? 0.13 : 0.1), box[3] * 0.032)
      g.lineWidth = Math.max(2, 5 * unit)
      g.strokeStyle = view.people === 1 ? 'rgba(255,255,255,0.75)' : art.PAINTS[view.slots[i] % art.PAINTS.length].light
      g.stroke()
    })
  }

  // `sign` is what it says about the picture. Returns where the mirror is.
  function drawMirror(sign, place) {
    var picture = pictureNow()
    // The numbers have the exact shape. Without any, the picture is upright or lying like the one it was made from.
    if (picture && !glass.isThere && (picture.width > picture.height) !== (glass.wide > 100)) glass.wide = picture.width > picture.height ? 133 : 75
    var box = boxOf(place)
    var x = box[0]
    var y = box[1]
    var wide = box[2]
    var high = box[3]
    var unit = Math.min(wide, high) / 345 // 1 when it's large.
    var line = Math.max(2.5, 6 * unit)
    var there = playing().filter(function (one) { return one.joints })
    if (place !== 'corner') largeAt = now()
    if (look) look.mat(g, box, place)
    g.save()
    rounded(g, x, y, wide, high, 6 + 10 * unit)
    g.fillStyle = look ? look.dark : '#13242f'
    g.fill()
    g.clip()
    painted = picture ? box : null
    if (picture) drawPicture(g, picture, x, y, wide, high)
    if (place !== 'corner') drawMarks(box, unit)
    there.forEach(function (one) { lines(one.joints, box, line, view.people === 1 ? MINT : art.PAINTS[one.slot].light, true) })
    if (there.length > 0 || picture) { /* It shows best itself what's wrong. */ }
    else if (sign === SLOW) noWaves(x + wide / 2, y + high * 0.48, wide * 0.24)
    else if (sign === DARK) lamp(x + wide / 2, y + high / 2, wide * 0.26)
    else lines(view.sit ? NOBODY_YET.slice(0, 18).concat([-1, -1, -1, -1, -1, -1, -1, -1]) : NOBODY_YET, box, line, 'rgba(143,163,176,0.4)', false)
    // The edge where something is missing glows.
    if (sign === 7) g.drawImage(pictures.glow, x, y + high * 0.76, wide, high * 0.24)
    if (sign === 8) {
      g.translate(x, y + high * 0.24)
      g.scale(1, -1)
      g.drawImage(pictures.glow, 0, 0, wide, high * 0.24)
    }
    g.restore()
    rounded(g, x, y, wide, high, 6 + 10 * unit)
    g.lineWidth = Math.max(3.5, 7 * unit)
    g.strokeStyle = !glass.isThere && sign === 0 ? '#5b7a88' : toneOf(sign)
    g.stroke()
    return box
  }

  // --- The words for a sign ---

  var SHORT = { 1: 'Step back', 2: 'Come nearer', 3: 'To the middle', 4: 'Can\u2019t see you', 5: 'Too dark', 7: 'Step back', 8: 'Step back', 9: 'Slow phone', 10: 'Face the phone', 11: 'One moment' }
  // Big, and small under it. A list is one thing to say in two big lines.
  var ASKS = {
    1: ['Step back', 'You\u2019re too near'],
    2: ['Come nearer', 'You\u2019re very small', 'in the picture'],
    3: ['To the middle'],
    4: ['I can\u2019t see you', 'Is the phone looking', 'into the room?'],
    5: ['Too dark', 'Turn on a light'],
    6: ['There you are!'],
    7: ['Step back', 'I can\u2019t see your feet'],
    8: ['Step back', 'I can\u2019t see your head'],
    9: ['The phone is slow', 'Turn on its Wi-Fi,', 'the one at home'],
    10: [['Turn to face', 'the phone']],
    11: [['Switching', 'cameras'], 'One moment']
  }
  // Still nobody after 3 s: then it's where they stand, or the light. Evening light blurs whoever moves in it.
  var LIGHT = ['More light in front', 'of you helps.']
  var STILL_NOBODY = [ASKS[4][0], 'Stand where the whole', 'of you is in the picture.'].concat(LIGHT)
  var SITTING_STILL_NOBODY = [ASKS[4][0], 'Your arms and head have', 'to be in the picture.'].concat(LIGHT)
  var SITTING = { 1: 'Move back', 7: 'Move back', 8: 'Move back' } // For somebody on a chair too.

  // The one thing to say about all of them. One of two who can play is enough to play, so the other's absence is no news.
  function signOf(besideTheMiddle) {
    var signs = playing().map(function (one) { return one.sign === TO_THE_MIDDLE && besideTheMiddle ? 0 : one.sign })
    var fine = signs.indexOf(0) >= 0
    var wrong = signs.filter(function (sign) { return sign !== 0 && !(fine && sign === NOBODY) })
    return wrong.length > 0 ? wrong[0] : 0
  }

  function asksFor(sign) {
    if (sign === NOBODY && nobodySince !== null && now() - nobodySince >= NOBODY_LONG) return view.sit ? SITTING_STILL_NOBODY : STILL_NOBODY
    return ASKS[sign] || ASKS[SLOW]
  }

  // The words, from `x` to the edge, in the middle of `y`. Without an `x` they stand in the middle of the picture.
  function writeAsk(sign, x, y, size) {
    var ask = asksFor(sign)
    var big = [].concat((view.sit && SITTING[sign]) || ask[0])
    var align = x === null ? null : 'left'
    var room = WIDTH - 24 - (x || 24)
    var top = y - (ask.length - 1) * size * 0.3 - (big.length - 1) * size * 0.5
    var color = toneOf(sign) === MINT ? MINT : toneOf(sign) === RED ? '#ff9c8f' : '#ffd23f'
    big.forEach(function (words, n) { fit(words, x || MIDDLE, top + n * size, size, room, color, align) })
    top += (big.length - 1) * size
    for (var i = 1; i < ask.length; i++) fit(ask[i], x || MIDDLE, top + size * 0.42 + i * size * 0.56, size * 0.5, room, '#ffffff', align)
  }

  // While the cameras are switched it's neither the line nor whoever plays.
  function trueSign(sign) {
    var isSo = view.turning ? now() - turnedFrom < 20000 : now() - turnedAt < 2500 // Its first word comes a little after.
    return isSo && (sign === NOBODY || sign === SLOW) ? SWITCHING : sign
  }

  // Which way the middle is, for whoever is furthest from it.
  function wayBack() {
    var most = playing().reduce(function (far, one) { return one.sign === TO_THE_MIDDLE && Math.abs(one.side) > Math.abs(far) ? one.side : far }, 0)
    return most > 0 ? -1 : 1
  }

  function drawArrow(x, y, size, way) {
    var t = still ? 0 : Math.sin(now() / 160) * 8
    g.save()
    g.translate(x + way * t, y)
    g.scale(way * size, size)
    shape(g, [-60, -20, 10, -20, 10, -52, 66, 0, 10, 52, 10, 20, -60, 20])
    inked(g, '#ffd13b', 8)
    g.restore()
  }

  // The small mirror, and its line: that the camera is on, or the short warning. Nothing of a game goes there.
  function drawCorner(sign) {
    if (!view.camera) return
    sign = trueSign(sign)
    if (look) { // After the large one has gone.
      if (now() - largeAt < 1500) g.globalAlpha = look.comes()
      if (g.globalAlpha === 0) { g.globalAlpha = 1; return }
    }
    var box = drawMirror(sign, 'corner')
    var text = (view.sit && SITTING[sign]) || SHORT[sign] || 'Camera on'
    if (look) {
      look.label(g, box, text, sign ? toneOf(sign) : null)
      g.globalAlpha = 1
      return
    }
    var wide = Math.max(132, Math.round(box[2]))
    var key = 'label' + text + toneOf(sign) + wide
    if (!wordCache[key]) {
      forgetWords()
      wordCache[key] = drawn(wide * 2, 56, function (c) {
        c.scale(2, 2)
        c.fillStyle = 'rgba(8,19,28,0.86)'
        rounded(c, 0, 0, wide, 28, 9)
        c.fill()
        var font = 19
        var room = sign ? wide - 10 : wide - 32
        do c.font = '700 ' + font + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
        while (c.measureText(text).width > room && --font > 12)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillStyle = sign ? toneOf(sign) : '#ffffff'
        c.fillText(text, wide / 2 + (sign ? 0 : 8), 15)
        if (!sign) dot(c, wide / 2 - 51, 14, 5.5, MINT)
      })
    }
    g.drawImage(wordCache[key], box[0] + box[2] - wide, box[1] + box[3] + 3, wide, 28)
  }

  // Everything stands still, and the mirror is larger, beside the words.
  function drawStop(sign) {
    sign = trueSign(sign)
    if (look) {
      look.veil(g)
      g.globalAlpha = look.comes()
    } else {
      g.fillStyle = 'rgba(8,19,28,0.8)'
      g.fillRect(0, 92, WIDTH, 360)
    }
    if (!view.camera) {
      writeAsk(sign, null, 272, 84)
      g.globalAlpha = 1
      return
    }
    var box = drawMirror(sign, 'beside')
    writeAsk(sign, box[0] + box[2] + 44, 272, 80)
    g.globalAlpha = 1
  }

  function bubble(x, y, paint) {
    g.save()
    g.translate(x, y)
    g.beginPath()
    g.arc(0, 0, 92, 0, Math.PI * 2)
    g.fillStyle = '#fffdf3'
    g.fill()
    g.lineWidth = 9
    g.strokeStyle = '#ffd13b'
    g.stroke()
    paint(g)
    g.restore()
  }

  // A small beast shows what to do, for whoever can't read.
  function showAsk(c, sign, at) {
    var t = still ? 0.5 : (at % 1600) / 1600
    var go = t < 0.7 ? t / 0.7 : 1
    var ease = go * go * (3 - 2 * go)
    c.save()
    if (sign === 1 || sign === 7 || sign === 8) { c.translate(0, mix(78, 44, ease)); c.scale(mix(0.72, 0.4, ease), mix(0.72, 0.4, ease)) }
    else if (sign === 2) { c.translate(0, mix(36, 74, ease)); c.scale(mix(0.34, 0.68, ease), mix(0.34, 0.68, ease)) }
    else { c.translate(0, 62); c.scale(0.5, 0.5) }
    // Turned away, and then facing whoever looks.
    var away = sign === TURNED && !still && t < 0.4
    art.drawBuddy(c, view.slots[0], { face: away ? 'back' : 'happy', sits: view.sit, stride: sign !== TURNED && !view.sit && t < 0.7 && !still ? at / 90 : null })
    c.restore()
  }

  // Who plays now (`up`) or after them (`next`), when the house said who plays. Otherwise nobody has a name here.
  function namesOf(ids) {
    var names = (ids || []).map(function (id) {
      var player = (view.players || []).filter(function (one) { return one.id === id })[0]
      return player ? ctx.name(player) : ''
    }).filter(Boolean)
    return names.length === 2 ? names[0] + ' and ' + names[1] : names[0] || ''
  }

  // Whoever plays has their animal and name at their own side, so that nobody has to look for it in the line at the top.
  // Painted once for each, and again when their picture is there.
  // Under their feet, or where a game says: `names` has the middle of each one's plate, for one and for two.
  var TAG_HIGH = 40
  var TAG_WIDE = 240
  function tagOf(id) {
    var player = (view.players || []).filter(function (one) { return one.id === id })[0]
    if (!player) return null
    var face = tags.faces[player.avatar] || (tags.faces[player.avatar] = ctx.art(player.avatar, ''))
    var isThere = face.complete && face.naturalWidth > 0
    var name = ctx.name(player)
    var key = [id, name, player.avatar, player.colorSlot, isThere].join()
    if (!tags.drawn[key]) {
      if (Object.keys(tags.drawn).length > 24) tags.drawn = {}
      var font = '800 25px "Helvetica Neue", Helvetica, Arial, sans-serif'
      g.save()
      g.font = font
      var wide = Math.ceil(g.measureText(name).width) + 64
      g.restore()
      tags.drawn[key] = drawn(wide, TAG_HIGH, function (c) {
        c.fillStyle = art.PAINTS[(player.colorSlot || 0) % art.PAINTS.length].colour
        rounded(c, 0, 0, wide, TAG_HIGH, 20)
        c.fill()
        c.fillStyle = 'rgba(8,19,28,0.94)'
        rounded(c, 3, 3, wide - 6, TAG_HIGH - 6, 17)
        c.fill()
        if (isThere) c.drawImage(face, 9, 4, 32, 32)
        c.font = font
        c.textBaseline = 'middle'
        c.fillStyle = '#ffffff'
        c.fillText(name, 47, TAG_HIGH / 2 + 1)
      })
    }
    return tags.drawn[key]
  }

  function drawTags() {
    if (look) return
    ;(view.up || []).slice(0, view.people).forEach(function (id, i) {
      var tag = tagOf(id)
      if (!tag) return
      var wide = Math.min(TAG_WIDE, tag.width / tag.height * TAG_HIGH)
      var at = game.names ? game.names[view.people][i] : [CENTRES[view.people][i], HEIGHT - TAG_HIGH / 2 - 4]
      g.drawImage(tag, clamp(at[0] - wide / 2, 8, WIDTH - 8 - wide), at[1] - TAG_HIGH / 2, wide, TAG_HIGH)
    })
  }

  // --- Finding the place: themselves, large, and one thing to do, or that all is well ---

  function drawMeet(f, at) {
    g.clearRect(0, 0, WIDTH, HEIGHT) // The page behind it is dark and quiet.
    if (isPainted()) return drawHello(f)
    if (look) {
      game.back(g, at)
      look.veil(g)
      g.globalAlpha = look.comes()
    }
    sayMeet(f, at)
    g.globalAlpha = 1
  }

  function sayMeet(f, at) {
    var head = f[1]
    var hello = head[0] === 1
    var sign = trueSign(hello && signOf(true) === 0 ? 0 : signOf(false))
    var box = drawMirror(sign, 'large')
    var x = box[0] + box[2] + 48
    var room = WIDTH - 24 - x
    if (sign) {
      var shows = [1, 2, 7, 8, TURNED].indexOf(sign) >= 0 // For these the little one can show what to do.
      writeAsk(sign, x, shows || sign === TO_THE_MIDDLE ? 170 : 262, 72)
      if (sign === TO_THE_MIDDLE) drawArrow(x + 110, 330, 1.5, wayBack())
      if (shows) bubble(x + 96, 384, function (c) { showAsk(c, sign, at) })
      return
    }
    // Not a word from the phone yet.
    if (!hello && !glass.isThere) return fit('One moment', x, 262, 64, room, '#ffffff', 'left')
    var here = playing().filter(function (one) { return one.here })
    if (view.people === 2 && here.length === 1 && !hello) {
      fit('I see one!', x, 170, 76, room, '#ffffff', 'left')
      fit('And the second?', x, 262, 52, room, '#ffd23f', 'left')
      fit('Side by side, please', x, 322, 36, room, '#ffffff', 'left')
      return
    }
    var who = namesOf(view.up)
    var isOne = view.people === 1 && who
    fit(view.people === 2 && here.length > 1 ? 'I see you both!' : isOne ? 'I see you, ' + who + '!' : 'I see you!', x, 112, 76, room, '#ffffff', 'left')
    var checks = [
      ['', view.sit ? 'Your arms and head' : 'Your whole body'],
      ['', 'Enough light'],
      [head[2] && now() - turnedAt > 3500 ? 'Slow connection' : '', 'Good connection']
    ]
    for (var i = 0; i < checks.length; i++) {
      g.drawImage(checks[i][0] ? pictures.notQuite : pictures.good, x + 2, 200 + i * 70, 44, 44)
      fit(checks[i][0] || checks[i][1], x + 64, 222 + i * 70, 36, room - 64, '#ffffff', 'left')
    }
    if (hello) fit('Starting\u2026', x, 452, 40, room, '#ffd23f', 'left')
    else if (view.people === 2 && who && view.up.length === 2) fit(namesOf([view.up[0]]) + ' left, ' + namesOf([view.up[1]]) + ' right', x, 452, 40, room, '#ffd23f', 'left')
  }

  // The same over what the Mac paints, where a place waits for them already. So there's only what helps them into it: a small
  // mirror, one line in place of the painter's own sign, and what's fine so far.
  var HELLO = {
    1: 'Step back a little', 2: 'Come a little nearer', 3: 'To the middle', 4: 'I can\u2019t see you', 5: 'Turn on a light', 6: 'There you are!',
    7: 'Step back a little', 8: 'Step back a little', 9: 'The phone is slow', 10: 'Turn to face the phone', 11: 'One moment'
  }
  function drawHello(f) {
    var head = f[1]
    var hello = head[0] === 1
    var sign = trueSign(hello && signOf(true) === 0 ? 0 : signOf(false))
    var seen = playing().filter(function (one) { return one.here }).length
    var line = HELLO[sign]
    if (sign && view.sit && SITTING[sign]) line = 'Move back a little'
    if (sign === NOBODY && !(nobodySince !== null && now() - nobodySince >= NOBODY_LONG)) line = 'Step into your spot'
    if (!sign) line = !hello && !glass.isThere ? 'One moment' : view.people === 1 ? 'I see you!' : seen > 1 ? 'I see you both!' : hello ? 'I see you!' : 'And the second?'
    if (!game.isMirror) drawMirror(sign, 'hello') // The painter of some games shows them where they stand.
    rounded(g, 50, 344, 440, 136, 22)
    g.fillStyle = '#25163a' // The painter's sign is right under it.
    g.fill()
    fit(line, 74, seen || sign !== NOBODY ? 389 : 412, 46, sign === TO_THE_MIDDLE ? 300 : 392, sign ? (toneOf(sign) === RED ? '#ffb3a8' : '#ffd23f') : '#ffffff', 'left')
    if (sign === TO_THE_MIDDLE) drawArrow(430, 389, 0.6, wayBack())
    if (!glass.isThere || (!seen && sign === NOBODY)) return
    var isSlow = sign === SLOW || (head[2] && now() - turnedAt > 3500)
    var ticks = [[sign === 0, view.sit ? 'Upper body' : 'Whole body', 74], [sign !== DARK, 'Light', 226], [!isSlow, 'Connection', 322]]
    ticks.forEach(function (one) {
      g.drawImage(one[0] ? pictures.good : pictures.notQuite, one[2], 432, 28, 28)
      fit(one[1], one[2] + 36, 447, 21, 120, '#ffffff', 'left')
    })
  }

  // --- The round ---

  function drawTime(share) {
    g.lineCap = 'round'
    g.lineWidth = 22
    g.strokeStyle = INK
    g.beginPath()
    g.moveTo(330, 34)
    g.lineTo(630, 34)
    g.stroke()
    g.lineWidth = 12
    g.strokeStyle = 'rgba(255,255,255,0.35)'
    g.stroke()
    if (share <= 0) return
    g.strokeStyle = share < 0.17 ? '#ffb84d' : '#ffffff'
    g.beginPath()
    g.moveTo(330, 34)
    g.lineTo(330 + 300 * share, 34)
    g.stroke()
  }

  function drawPlay(from, to, mixed, newest, at) {
    var head = newest[1]
    var clock = from[0] === 2 ? mix(from[1][0], to[1][0], mixed) : to[1][0]
    game.draw(g, {
      from: from[0] === 2 ? from[4] : to[4], to: to[4], mix: mixed, newest: newest[4],
      ms: clock * STEP_MS, left: (head[2] - clock) * STEP_MS, at: at, people: playing(), view: view, isStill: head[1] !== 0
    })
    drawTags()
    if (!game.hideTime) drawTime(1 - Math.max(0, clock) / head[2])
    if (head[1]) return drawStop(head[1])
    // Stepping aside is part of a game. Before it begins, it's still time to say so.
    drawCorner(signOf(clock >= 0))
    if (clock >= 0) return
    if (look) g.globalAlpha = look.comes()
    sayBefore(clock)
    g.globalAlpha = 1
  }

  function sayBefore(clock) {
    if (clock <= -90 && signOf(false) === TO_THE_MIDDLE) {
      if (look) return look.before(g, 'To the middle', function (x, y) { drawArrow(x, y, 1.2, wayBack()) })
      write('To the middle', MIDDLE, 130, 84, '#ffd23f')
      drawArrow(MIDDLE, 230, 1.2, wayBack())
      return
    }
    var n = Math.ceil(-clock / 30)
    var t = 1 - (-clock / 30 - (n - 1))
    if (look) return look.before(g, 'Get ready', null, String(n), still ? 1 : t)
    write(String(n), MIDDLE, 350, 150, '#ffd13b', null, still ? 1 : 1 + 0.35 * Math.max(0, 1 - t * 5))
  }

  // --- A rest ---

  function drawBoard() {
    var each = view.people === 2 ? view.result.each : null
    g.drawImage(pictures.board, 34, 22)
    write(String(view.score), 264, 104, 140, '#ffffff')
    write(view.unit[view.score === 1 ? 0 : 1], 264, 186, 38, '#ffffff')
    if (view.line) fit(view.line, 264, 234, 42, 430, '#ffd13b')
    var who = namesOf(view.up)
    if (each && who) {
      each.forEach(function (n, i) {
        fit(namesOf([view.up[i]]), 156 + i * 216, 272, 30, 200, art.PAINTS[view.slots[i] % art.PAINTS.length].light)
        write(String(n), 156 + i * 216, 308, 36, '#ffffff')
      })
    } else if (who) {
      fit(who, 264, 290, 40, 400, '#5ff0c5')
    } else if (each) {
      each.forEach(function (n, i) {
        dot(g, 164 + i * 170, 294, 22, INK)
        dot(g, 164 + i * 170, 294, 17, art.PAINTS[view.slots[i] % art.PAINTS.length].colour)
        write(String(n), 194 + i * 170, 294, 38, '#ffffff', 'left')
      })
    } else if (view.best > view.score) write('Best ' + view.best, 264, 290, 34, '#ffffff')
  }

  function drawRest(f, at) {
    var head = f[1]
    game.back(g, at)
    if (game.rest) {
      game.rest(g, view, at)
      drawCorner(signOf(false))
      return
    }
    playing().forEach(function (one, i) {
      g.save()
      var size = view.people === 1 ? 0.85 : 0.6
      g.translate(view.people === 1 ? 660 : 620 + 210 * i, HEIGHT)
      g.scale(size, size)
      g.translate(-CENTRES[view.people][i], -HEIGHT)
      if (one.points) art.drawPuppet(g, one.slot, one.points)
      else if (view.people === 1) {
        g.translate(MIDDLE, HEIGHT - 40)
        g.scale(1.5, 1.5)
        art.drawBuddy(g, one.slot, { face: 'happy', left: 0.2, right: 0.2 })
      }
      g.restore()
    })
    if (view.score !== null) drawBoard() // After a skipped round there's nothing to say.
    var off = signOf(false)
    var next = namesOf(view.next)
    if (head[2] > 0) {
      if (next) fit('Next: ' + next, 264, 424, 50, 440, '#ffd13b')
      else write(view.last ? 'What a team!' : 'Catch your breath', 264, 424, 44, '#ffffff')
      ring(264, 486, 24, 1 - head[2] / view.breath)
    } else if (view.lost) {
      write('The camera is away', 264, 412, 48, '#ffffff')
      write('Look at your phones', 264, 470, 40, '#5ff0c5')
    } else if (view.camera && off === TO_THE_MIDDLE) {
      write('To the middle', 290, 412, 48, '#ffd23f')
      drawArrow(290, 480, 0.7, wayBack())
    } else if (view.camera) {
      bubble(116, 430, function (c) {
        var up = still ? 1 : clamp(1.3 * Math.sin(at / 420) + 0.5, 0, 1)
        c.translate(0, 72)
        c.scale(0.52, 0.52)
        art.drawBuddy(c, view.slots[0], { face: 'happy', left: up, right: up, sits: view.sit })
      })
      if (head[1] > 0) ring(116, 430, 92, head[1] / 30)
      if (next) fit(next + ':', 364, 406, 48, 310, '#ffd13b')
      else write('Both arms up', 364, 406, 44, '#ffffff')
      write(next ? 'both arms up' : 'to go again', 364, 456, 44, '#ffffff')
    } else {
      write('Go again?', 264, 412, 56, '#ffffff')
      write('Tap your phone', 264, 470, 40, '#5ff0c5')
    }
    drawCorner(off)
  }

  function ring(x, y, r, share) {
    g.lineCap = 'round'
    g.lineWidth = 15
    g.strokeStyle = INK
    g.beginPath()
    g.arc(x, y, r, 0, Math.PI * 2)
    g.stroke()
    g.lineWidth = 9
    g.strokeStyle = '#5ff0c5'
    g.beginPath()
    g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(share, 0.001, 1))
    g.stroke()
  }

  // --- The shell's part ---

  function draw(from, to, mixed, newest) {
    drew = { stage: view.stageNumber, from: from, to: to, mixed: mixed, newest: newest }
    var at = now()
    var fresh = newest || to
    if (game.ownsPlay && game.ownsPlay() && (to[0] === 2 || to[0] === 3)) {
      if (to[0] === 3) game.drawRest(at, fresh[0] === 3 ? fresh[1] : to[1])
      else {
        var clock = from[0] === 2 ? mix(from[1][0], to[1][0], mixed) : to[1][0]
        game.draw(g, {
          from: from[0] === 2 ? from[4] : to[4], to: to[4], mix: mixed, newest: fresh[4],
          ms: clock * STEP_MS, at: at, view: view, isStill: fresh[1][1] !== 0, sign: fresh[1][1], waitCount: fresh[1][4] || 0
        })
      }
      return
    }
    follow(fresh, at)
    if (to[0] >= 2 && video && video.isShown()) return // It lies over this canvas, and a TV that painted both had too little left for the video.
    if (to[0] === 1) drawMeet(fresh, at)
    if (to[0] === 2) drawPlay(from, to, mixed, fresh, at)
    if (to[0] === 3) {
      drawRest(fresh, at)
      if (game.drawRest) game.drawRest(at)
    }
  }

  function scene() {
    told = drew = null
    if (game.begin) game.begin()
  }

  // What has changed since the last frame makes the sounds. The same numbers twice say nothing twice.
  function frame(f) {
    if (game.ownsPlay && game.ownsPlay() && (f[0] === 2 || f[0] === 3)) return
    var head = f[1]
    var signs = f[2].slice(0, view.people).map(function (place) { return place[1] })
    if (!signs.every(function (sign) { return sign === NOBODY })) nobodySince = null
    else if (nobodySince === null) nobodySince = now()
    var next
    if (f[0] === 1) next = head[0] === 1 ? 'hello' : 'sign' + signs.join('-')
    if (f[0] === 2) next = head[1] ? 'still' : head[0] < 0 ? 'count' + Math.ceil(-head[0] / 30) : 'play'
    if (f[0] === 3) next = head[2] > 0 ? 'breath' : 'ready'
    if (next !== told) {
      if (/^count/.test(next)) sound('tick')
      if (next === 'play' && told === 'count1') sound('go')
      if (next === 'hello') sound('good')
      if (next === 'still' || (/^sign/.test(next) && /[1-9]/.test(next))) sound('where')
      if (next === 'breath' && told === null && view.score !== null) sound('win')
      if (next === 'ready' && !view.last) sound('pop')
      told = next
    }
    if (f[0] === 2 && game.frame) game.frame(f[4], { ms: head[0] * STEP_MS, isStill: head[1] !== 0 })
  }

  // --- Before anybody plays: what it is, and then how to set up the camera ---

  function runDemo() {
    var at = now()
    game.demo(g, still ? 0 : at - demoFrom, view)
    loop = requestAnimationFrame(runDemo)
  }

  function stopDemo() {
    if (loop !== null) cancelAnimationFrame(loop)
    loop = null
  }

  function drawDevice(c, x, y, wide, high, screen) {
    var lies = wide > high
    c.fillStyle = INK
    c.lineJoin = 'round'
    c.lineWidth = 12
    c.strokeStyle = INK
    c.strokeRect(x - wide / 2, y - high / 2, wide, high)
    c.fillRect(x - wide / 2, y - high / 2, wide, high)
    c.fillStyle = screen
    if (lies) c.fillRect(x - wide / 2 + 11, y - high / 2 + 3, wide - 22, high - 6)
    else c.fillRect(x - wide / 2 + 3, y - high / 2 + 11, wide - 6, high - 22)
    dot(c, lies ? x - wide / 2 + 3 : x, lies ? y : y - high / 2 + 3, 3.5, '#ffffff')
  }

  function cameraSign(c, x, y, size) {
    c.fillStyle = INK
    c.fillRect(x - size, y - size * 0.6, size * 1.4, size * 1.2)
    shape(c, [x + size * 0.45, y - size * 0.15, x + size, y - size * 0.55, x + size, y + size * 0.55, x + size * 0.45, y + size * 0.15])
    c.fill()
  }

  function drawTelevision(c) {
    c.fillStyle = INK
    c.fillRect(48, 14, 264, 150)
    c.save()
    c.beginPath()
    c.rect(57, 23, 246, 132)
    c.clip()
    c.translate(57, 23)
    c.scale(246 / WIDTH, 246 / WIDTH)
    game.back(c, 0)
    c.restore()
    c.save()
    c.translate(180, 150)
    c.scale(0.4, 0.4)
    art.drawBuddy(c, view.slots[0], { face: 'back', left: 0.75, right: 0.75 })
    c.restore()
  }

  var CARDS = [
    [function () { return 'Pick a phone or iPad' }, function (c) {
      drawDevice(c, 232, 118, 132, 176, '#7dffd2')
      cameraSign(c, 232, 118, 32)
      drawDevice(c, 104, 138, 78, 146, '#ffd13b')
      cameraSign(c, 104, 130, 21)
    }],
    [function () { return 'Lay it on its side under the TV, screen facing you' }, function (c) {
      drawTelevision(c)
      c.fillStyle = '#b56a34'
      c.fillRect(20, 226, 320, 14)
      // It leans on something, and its screen looks at whoever looks at this.
      shape(c, [160, 226, 214, 226, 200, 190])
      c.fillStyle = '#8a4b22'
      c.fill()
      drawDevice(c, 180, 201, 78, 42, '#7dffd2')
      cameraSign(c, 180, 201, 12)
      c.lineWidth = 5
      c.lineCap = 'round'
      c.strokeStyle = '#ff5a5a'
      c.beginPath()
      c.moveTo(120, 201)
      c.lineTo(102, 203)
      c.moveTo(240, 201)
      c.lineTo(258, 203)
      c.moveTo(126, 180)
      c.lineTo(112, 172)
      c.moveTo(234, 180)
      c.lineTo(248, 172)
      c.stroke()
    }],
    [function () { return view.people === 2 ? 'Step back, side by side' : view.sit ? 'Step back, or sit on a chair' : 'Step back' }, function (c) {
      c.fillStyle = '#e2b372'
      c.fillRect(0, 214, 360, 26)
      // From the side: the device's eye sees all of whoever stands there.
      shape(c, [52, 176, 348, 6, 348, 222])
      c.fillStyle = 'rgba(125,255,210,0.75)'
      c.fill()
      c.save()
      c.translate(44, 184)
      c.rotate(-0.14)
      c.fillStyle = INK
      c.fillRect(-7, -24, 14, 50)
      c.restore()
      var both = view.people === 2
      for (var i = 0; i < (both ? 2 : 1); i++) {
        c.save()
        c.translate(both ? 212 + i * 90 : 262, 212)
        c.scale(both ? 0.56 : 0.72, both ? 0.56 : 0.72)
        art.drawBuddy(c, view.slots[i], { face: 'happy', left: 0.95, right: 0.2, sits: view.sit && !both })
        c.restore()
      }
      if (both) return
      shape(c, [92, 156, 150, 156, 150, 136, 192, 170, 150, 204, 150, 184, 92, 184])
      inked(c, '#ffd13b', 8)
    }]
  ]

  var reel // Where the picture is drawn while the camera is getting ready.
  var waiting = null // A game with a look of its own has its place behind the words, meanwhile.
  function runWaiting() {
    game.back(g, now())
    look.veil(g)
    waiting = requestAnimationFrame(runWaiting)
  }
  function stopWaiting() {
    if (waiting !== null) cancelAnimationFrame(waiting)
    waiting = null
  }

  function showHouse(picture) {
    var key = ctx.house.keyOf(view, picture)
    if (coverKey !== key) {
      coverKey = key
      while (cover.firstChild) cover.removeChild(cover.firstChild)
      cover.className = 'body-cover'
      reel = ctx.house.fill(cover, view, picture, { el: ctx.el, drawn: drawn })
    }
    if (picture) drawPicture(reel, picture, 0, 0, reel.canvas.width, reel.canvas.height)
  }

  function showSetUp() {
    // Who is setting it up sees at once what the camera sees, also while it's still getting ready.
    var picture = view.soon ? pictureNow() : null
    // The house has its camera, and everybody knows how it stands there.
    if (ctx.house && ctx.house.waits(view)) return showHouse(picture)
    // A phone or iPad becomes the camera with this. Once there is one, there's nothing to scan any more.
    var code = view.soon || view.house ? null : (ctx.cameraCode && ctx.cameraCode()) || (ctx.joinCode && ctx.joinCode())
    var lying = picture && picture.width > picture.height
    var key = [view.slots, view.people, view.soon, view.off, code && (code.key || code.letters), Boolean(picture), lying].join()
    if (coverKey === key) {
      if (picture) drawPicture(reel, picture, 0, 0, reel.canvas.width, reel.canvas.height)
      return
    }
    coverKey = key
    while (cover.firstChild) cover.removeChild(cover.firstChild)
    cover.className = 'body-cover' + (view.soon ? ' is-soon' : code ? ' has-code' : '') + (picture ? ' has-film' : '')
    var title = ctx.el('div', 'body-title', view.soon ? 'Getting the camera ready' : view.off ? 'The camera is off' : game.title || 'Play with your whole body')
    if (view.soon) {
      for (var d = 0; d < 3; d++) title.appendChild(ctx.el('span', 'body-dot', '.'))
    }
    cover.appendChild(title)
    var row = ctx.el('div', 'body-cards')
    reel = null
    if (picture) {
      var frame = ctx.el('div', 'body-film' + (lying ? ' is-lying' : ''))
      frame.appendChild(drawn(picture.width, picture.height, function (c) { reel = c }))
      drawPicture(reel, picture, 0, 0, picture.width, picture.height)
      row.appendChild(frame)
    }
    // The device is chosen now, and still in their hand.
    for (var i = picture ? 1 : 0; i < CARDS.length; i++) {
      var card = ctx.el('div', 'body-card' + (view.soon && i > 0 ? ' is-now' : ''))
      var drawing = drawn(720, 480, function (c) {
        c.scale(2, 2)
        CARDS[i][1](c)
      })
      drawing.className = 'body-picture'
      drawing.setAttribute('aria-hidden', 'true')
      card.appendChild(drawing)
      var line = ctx.el('div', 'body-line')
      if (!picture) line.appendChild(ctx.el('span', 'body-number', String(i + 1)))
      line.appendChild(ctx.el('span', 'body-words', CARDS[i][0]()))
      card.appendChild(line)
      row.appendChild(card)
    }
    if (code) {
      var join = ctx.el('div', 'body-card body-code')
      join.appendChild(ctx.el('div', 'body-ask', code.key ? 'With that phone or iPad' : 'Another phone or iPad?'))
      join.appendChild(ctx.el('div', 'body-scan', 'Scan this'))
      join.appendChild(code.picture)
      var letters = ctx.el('div', 'body-ask', code.key ? 'Hafa TV remembers it' : 'or type ')
      if (!code.key) letters.appendChild(ctx.el('span', 'body-letters', code.letters))
      join.appendChild(letters)
      row.appendChild(join)
    }
    cover.appendChild(row)
    // While somebody is setting it up, a thumb has to wait. The line keeps its place.
    cover.appendChild(ctx.el('div', 'body-or', view.soon ? '\u00a0' : view.thumb ? 'or play with your thumb' : 'This game needs a camera. The picture stays at home.'))
  }

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    wordCache = {}
    loop = null
    coverKey = null
    view = null
    stage = ctx.el('div', 'body-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    look = game.look || null
    if (look) {
      MINT = look.good
      AMBER = look.almost
      RED = look.wrong
      PLACES = { large: look.large, beside: look.beside, corner: look.corner }
      look.open(g, ctx)
    }
    cover = ctx.el('div', 'body-cover')
    cover.hidden = true
    stage.appendChild(cover)
    pictures = {
      good: buildCheck(true), notQuite: buildCheck(false),
      glow: drawn(8, 64, function (c) {
        var light = c.createLinearGradient(0, 0, 0, 64)
        light.addColorStop(0, 'rgba(255,184,77,0)')
        light.addColorStop(1, 'rgba(255,184,77,0.95)')
        c.fillStyle = light
        c.fillRect(0, 0, 8, 64)
      }),
      board: drawn(460, 310, function (c) {
        c.fillStyle = 'rgba(8,19,28,0.8)'
        rounded(c, 0, 0, 460, 310, 28)
        c.fill()
      })
    }
    people = newPeople()
    glass = { wide: 133, at: -Infinity, isThere: false }
    film = newFilm()
    tags = { faces: {}, drawn: {} }
    painted = null
    turnedAt = -Infinity
    nobodySince = null
    // A game that the Mac can draw says how its own canvas goes away: away(yes). With still(view), the address of a picture, it's
    // the Mac's from its title on, and that picture is there until the video is.
    video = game.away && ctx.video ? ctx.video(stage, onVideo) : null
    kit = { art: art, still: still, sound: sound, name: ctx.name, write: write, fit: fit, drawn: drawn, stage: stage, went: ctx.went,
      isDrawn: isDrawn } // Whether the Mac draws it for this TV, or may still.
    if (game.mount) game.mount(kit)
    scene()
    game.back(g, 0)
  }

  function isDrawn() { return Boolean(video && !video.isOff()) }

  // Whether what's on belongs in the Mac's picture, or in the still of it, in place of this page's own: all that comes before a run.
  function isPainted() { return Boolean(isDrawn() && game.still && (view.step === 'ready' || view.step === 'camera' || view.step === 'meet')) }

  // The video is on the screen, or the canvas is back.
  function onVideo() {
    if (!view) return
    if (video.isOff()) { // No Mac draws for this TV: everything is this page's own, from the title on.
      video.cover(null)
      stage.className = 'body-stage'
      if (view.step === 'ready' && loop === null) runDemo()
    }
    game.away(isPainted() || video.isShown())
    if (!video.isShown() && !game.ownsPlay && drew && drew.stage === view.stageNumber) draw(drew.from, drew.to, drew.mixed, drew.newest) // What's on it is from before the video.
    showCanvas()
  }

  function showCanvas() {
    var isBehind = !cover.hidden && Boolean(look) && game.isWhole(view)
    var isSeen = isPainted() ? view.step === 'meet' : (cover.hidden || isBehind) && !(video && video.isShown())
    g.canvas.style.visibility = isSeen ? '' : 'hidden'
    return isBehind
  }

  // Which round the video is for. It stays from one to the next, until something comes that isn't in it.
  function tellVideo(isNew) {
    var isOurs = isPainted()
    stage.className = 'body-stage' + (isOurs ? ' is-painted' : '')
    video.cover(isOurs ? game.still(view) : null)
    if (isOurs) video.wait(view.stageNumber)
    else if (view.step === 'play') { if (isNew) video.take(view.stageNumber) }
    else if (view.step === 'rest') { if (isNew) video.follow(view.stageNumber) }
    else video.leave()
    game.away(isOurs || video.isShown())
  }

  function update(next) {
    if (next.turning && !(view && view.turning)) turnedFrom = now()
    if (next.turning || (view && view.turning)) turnedAt = now()
    var was = view && view.step
    var isNew = !view || view.stageNumber !== next.stageNumber
    view = next
    stage.setAttribute('aria-label', namesOf(view.up) ? 'Plays now: ' + namesOf(view.up) : '')
    art.warm(view.slots[0])
    if (view.people > 1) requestAnimationFrame(warmSecond) // In a picture of its own, or this one would take too long.
    if (game.view && game.view(view)) forgetAll()
    cover.hidden = view.step !== 'camera'
    if (video) tellVideo(isNew)
    if (view.step === 'meet' && isNew) g.clearRect(0, 0, WIDTH, HEIGHT) // What was there may not lie over the Mac's picture.
    if (!showCanvas()) stopWaiting()
    else if (waiting === null) runWaiting()
    if (view.step === 'camera') showSetUp()
    else {
      coverKey = reel = null
      while (cover.firstChild) cover.removeChild(cover.firstChild)
    }
    if (view.step !== 'ready') stopDemo()
    else if (was !== 'ready') {
      demoFrom = now()
      if (isPainted()) game.demo(g, 0, view) // Nobody sees it. But then it has what it needs, if it must draw the run after all.
      else runDemo()
    }
  }

  function warmSecond() { if (view && view.people > 1) art.warm(view.slots[1]) }

  function unmount() {
    stopDemo()
    stopWaiting()
    if (video) video.close()
    dropFilm() // Nothing of the family's picture stays behind.
    if (game.unmount) game.unmount()
    art.forget()
    view = g = reel = cover = stage = ctx = video = glass = people = kit = drew = null
    pictures = wordCache = tags = null
  }

  root.HafaBody = {
    add: function (id, theirs) {
      game = theirs
      root.HafaGames.add(id, {
        mount: mount, update: update, scene: scene, frame: frame, draw: draw, mirror: mirror, unmount: unmount,
        // The page gives a game with a look of its own the whole screen, but not while a camera is being chosen.
        isWhole: theirs.isWhole, results: theirs.results, intent: theirs.intent,
        glass: function () { return video ? video.glass() : null },
        namesUp: !theirs.look && !theirs.ownsPlay // Who plays is in the picture, and the page needn't say it.
      })
    }
  }
}(typeof window !== 'undefined' ? window : this))
