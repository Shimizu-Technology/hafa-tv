/* The TV's part of Eel Feast, in the style an old TV browser reads. It also draws the eels for the phone:
 * phone.js loads this file too and uses only HafaEelsArt.
 *
 * The server sends where each head is and how long its eel is. The bodies are drawn here, along the way the heads
 * came. What stands still is on canvases of its own: the lagoon, the food, and everybody's points.
 * A TV that can't keep up gets eels without glow and swaying: see `plain`.
 */
(function (root) {
  'use strict'

  // --- Pictures: eels ---

  var INK = '#04111c'
  // The shared player colours (games/look), and a lighter one that shines in dark water. Each has its own pattern.
  var COLOURS = [
    { name: 'coral with dots', colour: '#e8405f', light: '#ff9aab', deep: '#5c0f1d', shape: 'dots' },
    { name: 'sky blue with waves', colour: '#1294f0', light: '#8fd4ff', deep: '#06385a', shape: 'waves' },
    { name: 'gold with stripes', colour: '#d6a800', light: '#ffe27a', deep: '#4a3a00', shape: 'stripes' },
    { name: 'purple with diamonds', colour: '#8562ff', light: '#c9b8ff', deep: '#2a1a66', shape: 'diamonds' },
    { name: 'teal with zigzags', colour: '#00a08f', light: '#7ff0e0', deep: '#003a36', shape: 'zigzags' },
    { name: 'pink with rings', colour: '#f0489a', light: '#ffb0d6', deep: '#5e1440', shape: 'rings' },
    { name: 'green with checks', colour: '#2bbd6e', light: '#a4f5c5', deep: '#0c4527', shape: 'checks' },
    { name: 'brown with bars', colour: '#c57a1c', light: '#ffc98a', deep: '#4a2a02', shape: 'bars' }
  ]
  var GAP = 8 // Pixels from one point of a drawn body to the next.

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

  // Evenly spaced points along a way, from the head to the tail: [x, y, across x, across y] each.
  // `way` is x, y, x, y... with the head first. `sway` swings the body a little.
  function bodyOf(way, long, time, sway) {
    var out = []
    var left = 0 // To the next point.
    var far = 0
    for (var i = 0; i + 3 < way.length && far <= long; i += 2) {
      var dx = way[i + 2] - way[i]
      var dy = way[i + 3] - way[i + 1]
      var part = Math.sqrt(dx * dx + dy * dy)
      if (part < 0.01) continue
      dx /= part
      dy /= part
      while (left <= part && far <= long) {
        var swing = sway ? Math.sin(far / 19 - time / 110) * sway * Math.min(1, far / 70) : 0
        out.push([way[i] + dx * left - dy * swing, way[i + 1] + dy * left + dx * swing, -dy, dx])
        left += GAP
        far += GAP
      }
      left -= part
    }
    return out
  }

  function trace(c, body, from, to) {
    c.beginPath()
    c.moveTo(body[from][0], body[from][1])
    for (var i = from + 1; i <= to; i++) c.lineTo(body[i][0], body[i][1])
  }

  // One thick line, and a tail that gets thin.
  function strokeBody(c, body, wide, more, style) {
    var last = body.length - 1
    var tail = Math.min(10, last - 1)
    var from = Math.max(1, last - tail)
    c.strokeStyle = c.fillStyle = style
    c.lineCap = c.lineJoin = 'round'
    c.lineWidth = wide * 2 + more
    trace(c, body, 0, from)
    c.stroke()
    if (tail < 1) return
    c.beginPath()
    for (var side = 1; side >= -1; side -= 2) {
      for (var n = 0; n <= tail; n++) {
        var b = body[from + (side > 0 ? n : tail - n)]
        var part = (side > 0 ? n : tail - n) / tail
        var half = wide * (1 - part * part * 0.92) + more / 2
        if (side > 0 && n === 0) c.moveTo(b[0] + b[2] * half, b[1] + b[3] * half)
        else c.lineTo(b[0] + b[2] * half * side, b[1] + b[3] * half * side)
      }
    }
    c.fill()
  }

  // The pattern goes along with the body, all in one stroke or fill.
  function drawMarks(c, body, wide, look) {
    var shape = look.shape
    var last = body.length - 4
    var i, b, side
    c.strokeStyle = c.fillStyle = look.light
    c.lineCap = 'butt'
    c.lineJoin = 'miter'
    c.beginPath()
    function to(k, across, start) {
      var p = body[k]
      if (start) c.moveTo(p[0] + p[2] * across, p[1] + p[3] * across)
      else c.lineTo(p[0] + p[2] * across, p[1] + p[3] * across)
    }
    if (shape === 'dots' || shape === 'rings') {
      var r = wide * (shape === 'dots' ? 0.42 : 0.48)
      for (i = 3; i < last; i += 3) {
        b = body[i]
        c.moveTo(b[0] + r, b[1])
        c.arc(b[0], b[1], r, 0, Math.PI * 2)
      }
      if (shape === 'dots') c.fill()
      else { c.lineWidth = 2.6; c.stroke() }
      return
    }
    if (shape === 'diamonds') {
      for (i = 3; i + 1 < last; i += 3) {
        to(i - 1, 0, true)
        to(i, wide * 0.62)
        to(i + 1, 0)
        to(i, -wide * 0.62)
      }
      c.fill()
      return
    }
    if (shape === 'checks') {
      for (i = 3; i + 1 < last; i += 1) {
        side = i % 2 ? 1 : -1
        to(i, 0, true)
        to(i, side * wide * 0.8)
        to(i + 1, side * wide * 0.8)
        to(i + 1, 0)
      }
      c.fill()
      return
    }
    if (shape === 'waves') { // One soft line from side to side.
      for (i = 2; i < last; i++) to(i, Math.sin(i * 0.8) * wide * 0.5, i === 2)
      c.lineJoin = 'round'
      c.lineWidth = 3.4
      c.stroke()
      return
    }
    if (shape === 'zigzags') {
      for (i = 2; i < last; i += 1) to(i, (i % 4 < 2 ? 1 : -1) * wide * 0.62 * (i % 2 ? 1 : 0), i === 2)
      c.lineWidth = 3.2
      c.stroke()
      return
    }
    for (i = 3; i + 1 < last; i += 3) { // Stripes lean, bars don't.
      to(i, wide * 0.85, true)
      to(shape === 'stripes' ? i + 1 : i, -wide * 0.85)
    }
    c.lineWidth = shape === 'stripes' ? 3.4 : 6
    c.stroke()
  }

  // `eel`: { way, long, wide, slot, look: where it looks or null, face: a picture or null, glow, crown, plain, still, time }
  function drawEel(c, eel) {
    var look = COLOURS[eel.slot]
    var wide = eel.wide
    var body = bodyOf(eel.way, eel.long, eel.time, eel.plain || eel.still ? 0 : 2.2)
    if (body.length < 2) body = [[eel.way[0], eel.way[1], 0, 1], [eel.way[0] - 0.1, eel.way[1], 0, 1]]
    var glows = eel.glow || eel.crown
    if (!eel.plain || glows) {
      c.globalAlpha = eel.glow ? 0.34 : eel.crown ? 0.3 : 0.17
      // One stroke, because two on top of each other would show.
      c.strokeStyle = eel.glow ? '#ffffff' : eel.crown ? '#ffd13b' : look.light
      c.lineCap = c.lineJoin = 'round'
      c.lineWidth = wide * 2 + (eel.glow ? 24 : 16)
      trace(c, body, 0, Math.max(1, body.length - 6))
      c.stroke()
      c.globalAlpha = 1
    }
    strokeBody(c, body, wide, 5, INK)
    strokeBody(c, body, wide, 0, look.colour)
    drawMarks(c, body, wide, look)
    var x = body[0][0]
    var y = body[0][1]
    var way = Math.atan2(body[0][2], -body[0][3]) // The body goes the other way from here.
    drawHead(c, x, y, way, wide * 1.3 + 1, look, eel.look)
    if (eel.face) {
      var seat = body[Math.min(body.length - 1, Math.round((wide * 1.3 + 13) / GAP))]
      var size = wide * 2 + 15
      c.drawImage(eel.face, seat[0] - size / 2, seat[1] - size / 2 - 3, size, size)
    }
    if (eel.crown) drawCrown(c, x, y - wide * 1.3 - 5, wide)
  }

  function drawHead(c, x, y, way, r, look, eyes) {
    c.save()
    c.translate(x, y)
    c.rotate(way)
    c.beginPath()
    c.moveTo(-r * 0.9, -r * 0.72)
    c.bezierCurveTo(-r * 0.2, -r * 1.12, r * 1.5, -r * 1.1, r * 1.5, 0)
    c.bezierCurveTo(r * 1.5, r * 1.1, -r * 0.2, r * 1.12, -r * 0.9, r * 0.72)
    c.closePath()
    c.lineJoin = 'round'
    c.lineWidth = 5
    c.strokeStyle = INK
    c.stroke()
    c.fillStyle = look.colour
    c.fill()
    c.fillStyle = '#ffffff'
    c.beginPath()
    c.arc(r * 0.42, -r * 0.58, r * 0.42, 0, Math.PI * 2)
    c.moveTo(r * 0.84, r * 0.58)
    c.arc(r * 0.42, r * 0.58, r * 0.42, 0, Math.PI * 2)
    c.fill()
    // The eyes go where the thumb points.
    var turn = eyes === null || eyes === undefined ? 0 : eyes - way
    var ex = r * 0.42 + Math.cos(turn) * r * 0.16
    var ey = Math.sin(turn) * r * 0.16
    c.fillStyle = INK
    c.beginPath()
    c.arc(ex, ey - r * 0.58, r * 0.23, 0, Math.PI * 2)
    c.moveTo(ex + r * 0.23, ey + r * 0.58)
    c.arc(ex, ey + r * 0.58, r * 0.23, 0, Math.PI * 2)
    c.fill()
    c.restore()
  }

  function drawCrown(c, x, y, wide) {
    var w = wide * 1.25
    c.beginPath()
    c.moveTo(x - w, y)
    c.lineTo(x - w * 1.15, y - w * 1.25)
    c.lineTo(x - w * 0.5, y - w * 0.65)
    c.lineTo(x, y - w * 1.55)
    c.lineTo(x + w * 0.5, y - w * 0.65)
    c.lineTo(x + w * 1.15, y - w * 1.25)
    c.lineTo(x + w, y)
    c.closePath()
    c.lineJoin = 'round'
    c.lineWidth = 5
    c.strokeStyle = INK
    c.stroke()
    c.fillStyle = '#ffd13b'
    c.fill()
  }

  root.HafaEelsArt = { COLOURS: COLOURS, drawEel: drawEel }
  if (!root.HafaGames) return // This is a phone.

  // --- The TV ---

  // The same as in lagoon.mjs and rules.mjs.
  var LAGOON = { x: 480, y: 246, halfWide: 462, halfHigh: 236, round: 150 }
  var OUT = 1
  var GONE = 2
  var GLOW = 4
  var DASH = 8
  var CROWN = 16
  var FIELDS = 6

  var GOAL = 'Eat, grow, and don\'t bump an eel!'
  var FONT = 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
  var CHIPS = 488 // Everybody's points start this far down.
  var BURST_MS = 380
  var WORD_MS = 1100
  var NAMES_MS = 1500
  var POP_MS = 260
  var FALL_MS = 700
  var EATEN_MS = 130
  var SLOW_MS = 38 // Painting takes longer than this on average: plain eels.

  var ctx, still, g, stage, cover, coverKey, shoutEl, demo, repaint, view
  var ground, foodLayer, chips, chipsKey, dots, faces, small, tags, gotcha
  var eels, food, moving, eaten, bursts, words, clock, playedAt, backAt, popAt, plain, pace, paintedAt

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    stage = ctx.el('div', 'eels-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'eels-cover')
    cover.hidden = true
    stage.appendChild(cover)
    ground = null
    foodLayer = newCanvas(960, 540).getContext('2d')
    chips = newCanvas(960, 540 - CHIPS).getContext('2d')
    dots = {}
    faces = {}
    small = {}
    tags = []
    view = null
    coverKey = null
    shoutEl = null
    demo = null
    repaint = null
    plain = false
    pace = 16
    paintedAt = 0
    gotcha = wordsOf('Gotcha!', 24, 130, 36, '#ffd13b')
    clearRound()
  }

  function unmount() {
    closeCover()
  }

  function clearRound() {
    eels = [] // { way: [x, y, ...] with the head first, on }
    food = {} // id -> [x, y, kind]
    moving = {} // id -> when it came. Until it lies still it's drawn anew every time.
    eaten = [] // { x, y, kind, by, at }
    bursts = []
    words = []
    clock = null
    playedAt = 0
    backAt = []
    popAt = 0
    chipsKey = null
    foodLayer.clearRect(0, 0, 960, 540)
  }

  // --- Who is who ---

  function playerOf(i) {
    var eel = view.eels[i]
    if (!eel) return null // They came just now, and this is still the old view.
    if (eel.id === null) return eel
    for (var n = 0; n < view.players.length; n++) if (view.players[n].id === eel.id) return view.players[n]
    return null // They left.
  }

  function nameOf(i) {
    var player = playerOf(i)
    return !player ? '' : view.eels[i].id === null ? player.name : ctx.name(player)
  }

  // Everybody's animal, small, on a canvas: an old TV is slow at drawing an SVG again and again.
  function faceOf(i) {
    var player = playerOf(i)
    if (!player) return null
    var key = view.eels[i].id === null ? 'robot' : player.avatar
    if (small[key]) return small[key]
    if (!faces[key]) {
      faces[key] = ctx.art(key)
      faces[key].onload = function () {
        small[key] = newCanvas(96, 96)
        small[key].getContext('2d').drawImage(faces[key], 0, 0, 96, 96)
        chipsKey = null
        if (repaint) repaint()
      }
    }
    if (faces[key].complete && faces[key].naturalWidth) faces[key].onload()
    return small[key] || null
  }

  // Words on a canvas of their own: a TV is slow at writing.
  function wordsOf(text, high, width, height, colour) {
    var canvas = newCanvas(width, height)
    var c = canvas.getContext('2d')
    c.font = '900 ' + high + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.lineWidth = 6
    c.strokeStyle = INK
    c.strokeText(text, width / 2, height / 2, width - 6)
    c.fillStyle = colour
    c.fillText(text, width / 2, height / 2, width - 6)
    return canvas
  }

  function tagOf(i) {
    var name = nameOf(i)
    var key = name + view.eels[i].slot
    if (!tags[i] || tags[i].key !== key) tags[i] = { key: key, picture: name ? wordsOf(name, 21, 150, 32, '#ffffff') : null }
    return tags[i].picture
  }

  // --- What stands still ---

  function round(c, x, y, width, height, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arcTo(x + width, y, x + width, y + height, r)
    c.arcTo(x + width, y + height, x, y + height, r)
    c.arcTo(x, y + height, x, y, r)
    c.arcTo(x, y, x + width, y, r)
    c.closePath()
  }

  function shore(c, more) {
    round(c, LAGOON.x - LAGOON.halfWide - more, LAGOON.y - LAGOON.halfHigh - more,
      (LAGOON.halfWide + more) * 2, (LAGOON.halfHigh + more) * 2, LAGOON.round + more)
  }

  function makeGround() {
    ground = newCanvas(960, 540)
    var c = ground.getContext('2d')
    c.fillStyle = '#0a1512'
    c.fillRect(0, 0, 960, 540)
    shore(c, 9)
    c.fillStyle = '#6f6248'
    c.fill()
    shore(c, 4)
    c.fillStyle = '#3f7f86'
    c.fill()
    shore(c, 0)
    var water = c.createRadialGradient(LAGOON.x, LAGOON.y, 40, LAGOON.x, LAGOON.y, 520)
    water.addColorStop(0, '#0d3350')
    water.addColorStop(0.6, '#0a2239')
    water.addColorStop(1, '#0b2c3d')
    c.fillStyle = water
    c.fill()
    c.save()
    shore(c, 0)
    c.clip()
    // Sea grass and stones far below, hardly there, and the moon on the water.
    c.strokeStyle = 'rgba(90,190,180,0.10)'
    c.lineWidth = 5
    c.lineCap = 'round'
    for (var i = 0; i < 34; i++) {
      var x = (i * 173) % 920 + 20
      var y = (i * 97) % 440 + 50
      c.beginPath()
      c.moveTo(x, y)
      c.quadraticCurveTo(x + 10, y - 14, x + (i % 2 ? 4 : 16), y - 30)
      c.moveTo(x + 8, y)
      c.quadraticCurveTo(x + 6, y - 10, x + 20, y - 20)
      c.stroke()
    }
    c.fillStyle = 'rgba(214,236,255,0.09)'
    var shine = [[0, 0, 74, 8], [-16, 15, 52, 6], [14, 29, 60, 6], [-4, 43, 34, 5]]
    for (i = 0; i < shine.length; i++) {
      round(c, 716 + shine[i][0] - shine[i][2], 84 + shine[i][1], shine[i][2] * 2, shine[i][3], shine[i][3] / 2)
      c.fill()
    }
    c.restore()
    // Palm leaves in the corners.
    var corners = [[0, 0, 0.75], [960, 482, 3.95], [0, 482, -0.8]]
    for (i = 0; i < corners.length; i++) {
      for (var n = -2; n <= 2; n++) {
        c.save()
        c.translate(corners[i][0], corners[i][1])
        c.rotate(corners[i][2] + n * 0.42)
        c.fillStyle = n % 2 ? '#1c4a35' : '#25603f'
        c.beginPath()
        c.moveTo(0, 0)
        c.quadraticCurveTo(26, -11, 56 - Math.abs(n) * 5, 0)
        c.quadraticCurveTo(26, 9, 0, 0)
        c.fill()
        c.restore()
      }
    }
    c.fillStyle = '#07111a'
    c.fillRect(0, CHIPS - 1, 960, 541 - CHIPS)
  }

  // Under the lagoon: everybody's animal, points and colour. The crown is by whoever has the most.
  function drawChips(numbers) {
    var here = []
    var key = String(view.stageNumber)
    var i
    for (i = 0; i < view.eels.length; i++) {
      if (!playerOf(i) || i * FIELDS >= numbers.length) continue
      if (view.eels[i].id === null && numbers[i * FIELDS + 4] & GONE) continue // It made room for a person.
      here.push(i)
      key += '|' + i + ',' + nameOf(i) + ',' + numbers[i * FIELDS + 5] + ',' + (numbers[i * FIELDS + 4] & OUT)
    }
    if (key === chipsKey) return
    chipsKey = key
    chips.clearRect(0, 0, 960, 540 - CHIPS)
    var total = function (n) { return numbers[n * FIELDS + 5] + (view.before[n] || 0) }
    var most = 0
    for (i = 0; i < here.length; i++) most = Math.max(most, total(here[i]))
    var wide = Math.min(150, 952 / Math.max(1, here.length))
    var from = 480 - wide * here.length / 2
    for (var k = 0; k < here.length; k++) {
      i = here[k]
      var x = from + k * wide + 2
      var look = COLOURS[view.eels[i].slot]
      var first = total(i) === most && most > 10
      chips.globalAlpha = numbers[i * FIELDS + 4] & OUT ? 0.5 : 1
      chips.fillStyle = first ? '#3a3210' : '#10283a'
      round(chips, x, 2, wide - 4, 46, 12)
      chips.fill()
      chips.fillStyle = look.colour
      round(chips, x, 2, 9, 46, 4)
      chips.fill()
      var face = faceOf(i)
      if (face) chips.drawImage(face, x + 11, 6, 38, 38)
      chips.textAlign = 'left'
      chips.textBaseline = 'middle'
      chips.fillStyle = first ? '#ffd13b' : '#ffffff'
      chips.font = '900 25' + FONT
      chips.fillText(String(total(i)), x + 53, 17)
      chips.fillStyle = '#cfe3f0'
      chips.font = '700 14' + FONT
      chips.fillText(nameOf(i), x + 53, 38, wide - 62)
      chips.globalAlpha = 1
    }
  }

  // --- Food ---

  // Plankton is a small light, and gold in the last part. What came from an eel has its colour, and is bigger.
  function dotOf(kind) {
    if (dots[kind]) return dots[kind]
    var plankton = kind <= 0
    var big = Math.floor(kind / 20)
    var slot = plankton ? 0 : (view.eels[kind % 20 - 1] || view.eels[0]).slot
    var r = plankton ? 3.6 - kind * 1.2 : 5 + big * 1.6
    var canvas = newCanvas(36, 36)
    var c = canvas.getContext('2d')
    var halo = c.createRadialGradient(18, 18, 1, 18, 18, r + 9)
    halo.addColorStop(0, plankton ? 'rgba(214,236,255,0.55)' : 'rgba(255,255,255,0.65)')
    halo.addColorStop(1, 'rgba(170,220,255,0)')
    c.fillStyle = halo
    dot(c, 18, 18, r + 9)
    c.fillStyle = plankton ? (kind ? '#ffe27a' : '#eef8ff') : COLOURS[slot].light
    dot(c, 18, 18, r)
    if (!plankton) {
      c.fillStyle = '#ffffff'
      dot(c, 18 - r * 0.25, 18 - r * 0.25, r * 0.45)
    }
    return dots[kind] = canvas
  }

  function lay(id) {
    foodLayer.drawImage(dotOf(food[id][2]), food[id][0] - 18, food[id][1] - 18)
  }

  // Takes one away, and draws again what lay under its light.
  function take(id) {
    var one = food[id]
    delete food[id]
    if (moving[id]) {
      delete moving[id]
      return
    }
    foodLayer.save()
    foodLayer.beginPath()
    foodLayer.rect(one[0] - 18, one[1] - 18, 36, 36)
    foodLayer.clip()
    foodLayer.clearRect(one[0] - 18, one[1] - 18, 36, 36)
    for (var other in food) {
      if (!moving[other] && Math.abs(food[other][0] - one[0]) < 36 && Math.abs(food[other][1] - one[1]) < 36) lay(other)
    }
    foodLayer.restore()
  }

  function drawFood(now, to, from, mix) {
    g.drawImage(foodLayer.canvas, 0, 0)
    for (var id in moving) {
      var one = food[id]
      var falls = one[2] === -1
      var part = (now - moving[id]) / (falls ? FALL_MS : POP_MS)
      if (part >= 1 || still) {
        delete moving[id]
        lay(id)
        if (part >= 1) continue
      }
      var size = falls ? 1 : 0.3 + 0.7 * Math.sin(Math.min(1, part) * Math.PI * 0.62) / 0.93
      var x = one[0]
      var y = one[1]
      if (falls) { // From the rim to its place, fast at first.
        var left = (1 - part) * (1 - part)
        var out = Math.atan2((y - LAGOON.y) * 2, x - LAGOON.x)
        x += Math.cos(out) * left * 150
        y += Math.sin(out) * left * 110
      }
      g.drawImage(dotOf(one[2]), x - 18 * size, y - 18 * size, 36 * size, 36 * size)
    }
    // What was just eaten goes into the mouth.
    var kept = []
    for (var i = 0; i < eaten.length; i++) {
      var bite = eaten[i]
      var gone = (now - bite.at) / EATEN_MS
      if (gone >= 1 || still || to[bite.by * FIELDS + 4] & OUT) continue
      kept.push(bite)
      var mouth = headAt(bite.by, from, to, mix)
      g.drawImage(dotOf(bite.kind), bite.x + (mouth[0] - bite.x) * gone - 18, bite.y + (mouth[1] - bite.y) * gone - 18)
    }
    eaten = kept
  }

  // --- The live round ---

  // Also in the middle of a round. Everything else is in every frame.
  function scene(all) {
    food = {}
    moving = {}
    eaten = []
    foodLayer.clearRect(0, 0, 960, 540)
    for (var i = 0; i < all.food.length; i += 4) {
      food[all.food[i]] = [all.food[i + 1], all.food[i + 2], all.food[i + 3]]
      lay(all.food[i])
    }
    for (i = 0; i < all.ways.length; i++) {
      var way = []
      for (var k = all.ways[i].length - 2; k >= 0; k -= 2) way.push(all.ways[i][k], all.ways[i][k + 1])
      eels[i] = { way: way, on: way.length > 0 }
    }
  }

  function addHead(eel, x, y) {
    var way = eel.way
    if (way.length && Math.abs(way[0] - x) + Math.abs(way[1] - y) > 90) eel.way = way = [] // Back in another place.
    if (way.length && way[0] === x && way[1] === y) return
    way.unshift(x, y)
  }

  function frame(numbers) {
    var now = performance.now()
    var list = numbers[1]
    var i
    for (i = 0; i < numbers[2].length; i += 4) {
      var id = numbers[2][i]
      if (food[id]) continue // The scene had it.
      food[id] = [numbers[2][i + 1], numbers[2][i + 2], numbers[2][i + 3]]
      moving[id] = now
    }
    for (i = 0; i < numbers[3].length; i += 2) {
      var one = food[numbers[3][i]]
      if (!one) continue
      var by = numbers[3][i + 1]
      eaten.push({ x: one[0], y: one[1], kind: one[2], by: by, at: now })
      if (eaten.length > 40) eaten.shift()
      // Only what somebody left behind makes a sound. Eight eels eat plankton all the time.
      if (one[2] > 20 && now - popAt > 110) {
        popAt = now
        ctx.sound('pop')
      }
      take(numbers[3][i])
    }
    for (i = 0; i < numbers[4].length; i += 3) happened(numbers[4][i], numbers[4][i + 1], numbers[4][i + 2], list, now)
    for (i = 0; i < list.length / FIELDS; i++) {
      if (!eels[i]) eels[i] = { way: [], on: false }
      var eel = eels[i]
      eel.on = !(list[i * FIELDS + 4] & (OUT | GONE))
      if (!eel.on) {
        eel.way = []
        continue
      }
      var between = numbers[5][i] || []
      for (var k = 0; k < between.length; k += 2) addHead(eel, between[k], between[k + 1])
      addHead(eel, list[i * FIELDS], list[i * FIELDS + 1])
      trim(eel.way, list[i * FIELDS + 2] + 40)
    }
  }

  // What's behind the tail isn't needed any more.
  function trim(way, long) {
    var far = 0
    for (var i = 0; i + 3 < way.length; i += 2) {
      far += Math.sqrt(Math.pow(way[i + 2] - way[i], 2) + Math.pow(way[i + 3] - way[i + 1], 2))
      if (far > long) {
        way.length = i + 4
        return
      }
    }
  }

  // Events are EVENTS in rules.mjs: burst, back, dash, small.
  function happened(kind, i, by, list, now) {
    if (kind === 0) {
      var eel = eels[i]
      if (eel && eel.way.length > 3) bursts.push({ way: eel.way, wide: wideOf(eel.long || 100), long: eel.long || 100, slot: view.eels[i] ? view.eels[i].slot : 0, at: now })
      if (bursts.length > 6) bursts.shift()
      if (by !== -1) words.push({ by: by, at: now })
      ctx.sound('splat')
      if (eel && eel.crowned) ctx.sound('fall')
    }
    if (kind === 1) {
      backAt[i] = now
      ctx.sound('good')
    }
    if (kind === 2) ctx.sound('dash')
    if (kind === 3) ctx.sound('bump')
  }

  // As thick as it is long: the same as in lagoon.mjs, by the length in the picture.
  function wideOf(long) {
    return 7.5 + Math.min(5.5, Math.max(0, long - 48) / 90)
  }

  function headAt(i, from, to, mix) {
    var at = i * FIELDS
    var x = to[at]
    var y = to[at + 1]
    if (at + 1 < from.length && !(from[at + 4] & OUT) && Math.abs(from[at] - x) + Math.abs(from[at + 1] - y) < 90) {
      x = from[at] + (x - from[at]) * mix
      y = from[at + 1] + (y - from[at + 1]) * mix
    }
    return [x, y]
  }

  function draw(from, to, mix) {
    var now = performance.now()
    if (paintedAt && now - paintedAt < 500) pace += (now - paintedAt - pace) * 0.02
    paintedAt = now
    if (pace > SLOW_MS) plain = true
    if (!ground) makeGround()
    tellTime(to[0], now)
    drawChips(to[1])
    g.drawImage(ground, 0, 0)
    g.drawImage(chips.canvas, 0, CHIPS)
    drawFood(now, to[1], from[1], mix)
    drawBursts(now)
    var i
    var order = []
    for (i = 0; i < to[1].length / FIELDS; i++) if (view.eels[i] && eels[i]) order.push(i)
    order.sort(function (a, b) { return to[1][b * FIELDS + 2] - to[1][a * FIELDS + 2] }) // Short ones on top.
    for (i = 0; i < order.length; i++) drawPlayer(order[i], from[1], to[1], mix, now)
    drawWords(from[1], to[1], mix, now)
    if (clock && clock[0] > 0) drawClock()
  }

  function drawPlayer(i, from, to, mix, now) {
    var at = i * FIELDS
    var state = to[at + 4]
    var eel = eels[i]
    if (state & GONE) return
    if (state & OUT) {
      if (to[at] >= 0) drawPlace(i, to[at], to[at + 1], now)
      return
    }
    var head = headAt(i, from, to, mix)
    var was = at < from.length && !(from[at + 4] & OUT) ? from[at + 2] : 0
    eel.long = was + (to[at + 2] - was) * mix
    eel.crowned = (state & CROWN) !== 0
    var glow = (state & GLOW) !== 0 && clock[0] === 1
    if (state & DASH) drawBubbles(eel.way, now)
    drawEel(g, {
      way: head.concat(eel.way), long: Math.max(6, eel.long), wide: wideOf(eel.long), slot: view.eels[i].slot,
      look: to[at + 3] < 0 ? null : to[at + 3] * Math.PI / 18, face: faceOf(i),
      glow: glow && (still || now % 400 < 260), crown: eel.crowned, plain: plain, still: still, time: now + i * 370
    })
    if (clock[0] === 0) drawArrow(head, to[at + 3])
  }

  // In the countdown an eel stays where it is, and its arrow shows whose thumb it is.
  function drawArrow(head, look) {
    if (look < 0) return
    var way = look * Math.PI / 18
    g.beginPath()
    g.moveTo(head[0] + Math.cos(way) * 48, head[1] + Math.sin(way) * 48)
    g.lineTo(head[0] + Math.cos(way - 0.4) * 28, head[1] + Math.sin(way - 0.4) * 28)
    g.lineTo(head[0] + Math.cos(way + 0.4) * 28, head[1] + Math.sin(way + 0.4) * 28)
    g.closePath()
    g.lineJoin = 'round'
    g.lineWidth = 6
    g.strokeStyle = INK
    g.stroke()
    g.fillStyle = '#ffffff'
    g.fill()
  }

  // Where somebody comes back in a moment.
  function drawPlace(i, x, y, now) {
    var look = COLOURS[view.eels[i].slot]
    var size = still ? 24 : 24 + Math.sin(now / 90) * 4
    g.strokeStyle = look.light
    g.lineWidth = 4
    g.beginPath()
    g.arc(x, y, size, 0, Math.PI * 2)
    g.stroke()
    var face = faceOf(i)
    if (face) g.drawImage(face, x - 17, y - 17, 34, 34)
  }

  function drawBubbles(way, now) {
    if (still || way.length < 12) return
    g.fillStyle = 'rgba(214,244,255,0.7)'
    g.beginPath()
    for (var n = 0; n < 5; n++) {
      var k = Math.min(way.length - 2, (4 + n * 5) * 2)
      var side = (n % 2 ? 1 : -1) * (17 + (now / 22 + n * 7) % 12)
      var x = way[k] + side * 0.7
      var y = way[k + 1] - Math.abs(side) * 0.6
      g.moveTo(x + 3, y)
      g.arc(x, y, 2 + n % 3, 0, Math.PI * 2)
    }
    g.fill()
  }

  // The body lights up and is gone, and the food comes out of it.
  function drawBursts(now) {
    var kept = []
    for (var i = 0; i < bursts.length; i++) {
      var burst = bursts[i]
      var part = (now - burst.at) / BURST_MS
      if (part >= 1) continue
      kept.push(burst)
      var body = bodyOf(burst.way, burst.long, 0, 0)
      if (body.length < 2) continue
      g.globalAlpha = (1 - part) * 0.8
      strokeBody(g, body, burst.wide * (still ? 1 : 1 + part * 0.7), 4, part < 0.35 ? '#ffffff' : COLOURS[burst.slot].light)
      g.globalAlpha = 1
    }
    bursts = kept
  }

  function drawWords(from, to, mix, now) {
    var i
    for (i = 0; i < view.eels.length; i++) {
      if (i * FIELDS >= to.length || to[i * FIELDS + 4] & (OUT | GONE)) continue
      if (clock[0] !== 0 && now - playedAt > NAMES_MS && !(backAt[i] && now - backAt[i] < NAMES_MS)) continue
      var tag = tagOf(i)
      if (!tag) continue
      var head = headAt(i, from, to, mix)
      g.drawImage(tag, Math.max(4, Math.min(806, head[0] - 75)), head[1] > 420 ? head[1] - 62 : head[1] + 22)
    }
    var kept = []
    for (i = 0; i < words.length; i++) {
      var word = words[i]
      var part = (now - word.at) / WORD_MS
      if (part >= 1 || to[word.by * FIELDS + 4] & OUT) continue
      kept.push(word)
      var by = headAt(word.by, from, to, mix)
      g.globalAlpha = part < 0.7 ? 1 : (1 - part) / 0.3
      g.drawImage(gotcha, Math.max(4, Math.min(826, by[0] - 65)), Math.max(2, by[1] - 66 - (still ? 0 : part * 16)))
      g.globalAlpha = 1
    }
    words = kept
  }

  function drawClock() {
    var last = clock[1] <= 5
    g.font = '900 ' + (last ? 40 : 30) + FONT
    g.textAlign = 'right'
    g.textBaseline = 'middle'
    g.fillStyle = clock[2] ? '#ffd13b' : '#ffffff'
    g.fillText(last ? String(clock[1]) : Math.floor(clock[1] / 60) + ':' + ('0' + clock[1] % 60).slice(-2), 952, 26)
  }

  function tellTime(next, now) {
    var before = clock
    clock = next
    if (before && before[0] === next[0] && before[1] === next[1] && before[2] === next[2]) return
    if (next[0] === 0) {
      if (before && before[1] === next[1]) return
      shout(String(next[1]), 'is-count')
      ctx.sound('tick')
    } else if (next[0] === 2) {
      if (before && before[0] === 2) return
      shout('Time!', 'is-word')
      ctx.sound('gold')
    } else if (before && before[0] === 0) {
      playedAt = now
      shout('Eat!', 'is-word is-short')
      ctx.sound('go')
    } else if (before && next[2] && !before[2]) {
      shout('More food!', 'is-word is-short is-top')
      ctx.sound('splash')
    } else if (next[1] <= 5) ctx.sound('tick')
  }

  function shout(text, kind) {
    if (shoutEl) stage.removeChild(shoutEl)
    shoutEl = null
    if (!text) return
    shoutEl = ctx.el('div', 'eels-shout ' + kind, text)
    stage.appendChild(shoutEl)
  }

  // --- Between the rounds ---

  function update(next) {
    var before = view
    view = next
    if (!before || before.stageNumber !== view.stageNumber) {
      shout('')
      dots = {} // Another eel may have that number now.
      if (view.step === 'play') {
        clearRound()
        closeCover()
      }
    }
    for (var i = 0; i < view.eels.length; i++) faceOf(i)
    if (view.step === 'ready') showReady()
    if (view.step === 'wait') showWait()
    if (view.step === 'count') showCount()
  }

  function people() {
    var key = ''
    for (var i = 0; i < view.eels.length; i++) key += view.eels[i].slot + nameOf(i) + ';'
    return key
  }

  function closeCover() {
    if (demo) cancelAnimationFrame(demo)
    demo = null
    repaint = null
    cover.hidden = true
    cover.textContent = ''
    coverKey = null
  }

  // The same cover stays up until somebody else is on it.
  function openCover(kind, key) {
    if (coverKey === kind + key) return false
    closeCover()
    coverKey = kind + key
    cover.className = 'eels-cover is-' + kind
    cover.hidden = false
    return true
  }

  // Paints now, whenever a picture comes, and 60 times a second as long as `moves` says so.
  function play(paint, moves) {
    var began = performance.now()
    repaint = function () { paint(still ? Infinity : performance.now() - began) }
    function run() {
      demo = null
      var t = performance.now() - began
      paint(t)
      if (moves(t)) demo = requestAnimationFrame(run)
    }
    if (still) repaint()
    else run()
  }

  function showReady() {
    if (!openCover('ready', people())) return
    cover.appendChild(ctx.el('div', 'eels-goal', GOAL))
    var picture = newCanvas(860, 250)
    picture.className = 'eels-demo'
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Your thumb points and the eel swims there. It eats and grows. An eel that bumps into another one bursts into food.')
    cover.appendChild(picture)
    var row = newCanvas(940, 130)
    row.className = 'eels-row'
    row.setAttribute('role', 'img')
    var here = everyone()
    row.setAttribute('aria-label', here.map(nameOf).join(', '))
    cover.appendChild(row)
    play(function (t) {
      paintDemo(picture.getContext('2d'), t === Infinity ? 2300 : t % 5200)
      paintRow(row.getContext('2d'), here, t === Infinity ? 0 : t)
    }, function () { return true })
  }

  function everyone() {
    var here = []
    for (var i = 0; i < view.eels.length; i++) if (playerOf(i)) here.push(i)
    return here
  }

  // A straight eel with a little swing, its head at the right.
  function straight(x, y, long, time) {
    var way = []
    for (var far = 0; far <= long + 20; far += 10) way.push(x - far, y + (still ? 0 : Math.sin(far / 26 - time / 170) * Math.min(5, far / 9)))
    return way
  }

  function paintRow(c, here, time) {
    c.clearRect(0, 0, 940, 130)
    var wide = Math.min(180, 940 / Math.max(1, here.length))
    var from = 470 - wide * here.length / 2
    for (var k = 0; k < here.length; k++) {
      var i = here[k]
      var x = from + (k + 0.5) * wide
      drawEel(c, { way: straight(x + 20, 42, 62, time + k * 300), long: 62, wide: 12, slot: view.eels[i].slot, look: null, face: faceOf(i), still: true, time: time })
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = '#ffffff'
      c.font = '800 20' + FONT
      c.fillText(nameOf(i), x, 88, wide - 8)
      if (view.eels[i].id !== null) continue
      c.fillStyle = '#8fd4ff'
      c.font = '700 16' + FONT
      c.fillText('Computer', x, 111, wide - 8)
    }
  }

  // How to play in one moving picture: a thumb points, the eel eats and grows, and somebody bumps into it.
  function paintDemo(c, t) {
    var mine = COLOURS[view.eels[0].slot]
    var part = t / 5200
    c.clearRect(0, 0, 860, 250)
    // A phone and a thumb that goes round.
    var way = pathWay(part)
    c.fillStyle = '#ffffff'
    round(c, 34, 4, 170, 242, 24)
    c.fill()
    c.fillStyle = mine.deep
    round(c, 43, 13, 152, 224, 16)
    c.fill()
    c.fillStyle = '#ffd13b'
    round(c, 54, 184, 130, 44, 14)
    c.fill()
    c.fillStyle = INK
    c.font = '900 24' + FONT
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('Dash!', 119, 207)
    c.strokeStyle = 'rgba(255,255,255,0.55)'
    c.lineWidth = 5
    c.beginPath()
    c.arc(119, 98, 50, 0, Math.PI * 2)
    c.stroke()
    c.fillStyle = '#f2c58d'
    c.strokeStyle = INK
    c.lineWidth = 5
    c.beginPath()
    c.arc(119 + Math.cos(way) * 34, 98 + Math.sin(way) * 34, 24, 0, Math.PI * 2)
    c.fill()
    c.stroke()
    // The lagoon beside it.
    c.save()
    round(c, 244, 4, 582, 242, 40)
    c.fillStyle = '#0a2a43'
    c.fill()
    c.clip()
    var x = pathX(part)
    var i
    for (i = 0; i < 7; i++) {
      var fx = 380 + i * 48
      if (fx > x + 10) c.drawImage(dotOf(0), fx - 18, pathY((fx - 270) / 560) - 18)
    }
    var long = 90 + Math.max(0, Math.min(7, (x - 380) / 48)) * 24
    var body = []
    for (var far = 0; far < long + 30; far += 6) {
      var back = x - far * 0.93
      body.push(back, pathY((back - 270) / 560))
    }
    var other = view.eels.length > 1 ? view.eels[1].slot : (view.eels[0].slot + 1) % 8
    var hit = 3300 // The other one swims up into it.
    if (t < hit) {
      var up = 330 - (t - 1500) / (hit - 1500) * 178
      if (t > 1500) {
        var them = []
        for (far = 0; far < 120; far += 8) them.push(600, up + far)
        drawEel(c, { way: them, long: 80, wide: 11, slot: other, look: -Math.PI / 2, face: null, time: t, still: still })
      }
    }
    drawEel(c, { way: body, long: long, wide: 12, slot: view.eels[0].slot, look: way, face: faceOf(0), time: t, still: true })
    if (t >= hit) {
      var out = Math.min(1, (t - hit) / 350)
      for (i = 0; i < 7; i++) {
        var turn = i / 7 * Math.PI * 2
        c.drawImage(dotOf(0), 600 + Math.cos(turn) * out * 46 - 18, 196 + Math.sin(turn) * out * 30 - 18)
      }
    }
    c.restore()
  }
  function pathX(part) { return 330 + Math.min(1, part * 1.12) * 460 }
  function pathY(part) { return 122 + Math.sin(part * 9) * 34 }
  function pathWay(part) { return Math.atan2(Math.cos((pathX(part) - 270) / 560 * 9) * 34 * 9 / 560, 1) }

  function showWait() {
    if (!openCover('wait', people())) return
    cover.appendChild(ctx.el('div', 'eels-goal', 'Waiting for a player'))
    var row = newCanvas(940, 130)
    row.className = 'eels-row'
    cover.appendChild(row)
    play(function (t) {
      paintRow(row.getContext('2d'), everyone().filter(function (i) { return view.eels[i].id !== null }), t === Infinity ? 0 : t)
    }, function () { return true })
  }

  // How long everybody got, as eels that grow one beside the other, and their points.
  function showCount() {
    if (!openCover('count', view.stageNumber + people())) return
    var here = everyone().sort(function (a, b) { return view.result[b].points - view.result[a].points || a - b })
    var top = here.length ? view.result[here[0]].points : 0
    var firsts = here.filter(function (i) { return view.result[i].points === top })
    var title = firsts.length === 1 ? nameOf(firsts[0]) + ' ate the most!' : 'Level at the top!'
    cover.appendChild(ctx.el('div', 'eels-goal', title))
    var high = Math.min(94, 440 / Math.max(1, here.length))
    var table = newCanvas(940, 450)
    table.className = 'eels-table'
    table.setAttribute('role', 'img')
    table.setAttribute('aria-label', here.map(function (i) { return nameOf(i) + ', ' + view.result[i].points + ' points' }).join('. '))
    cover.appendChild(table)
    var longest = 1
    for (var i = 0; i < here.length; i++) longest = Math.max(longest, view.result[here[i]].longest)
    ctx.sound('win')
    play(function (t) { paintTable(table.getContext('2d'), here, high, longest, t) }, function () { return true })
  }

  function paintTable(c, here, high, longest, t) {
    var grown = Math.min(1, t / 1600)
    grown = 1 - (1 - grown) * (1 - grown)
    c.clearRect(0, 0, 940, 450)
    c.textBaseline = 'middle'
    var from = (450 - high * here.length) / 2
    var wide = Math.min(15, high * 0.2)
    for (var k = 0; k < here.length; k++) {
      var i = here[k]
      var result = view.result[i]
      var computer = view.eels[i].id === null
      var y = from + (k + 0.5) * high
      c.fillStyle = k === 0 ? 'rgba(255,209,59,0.16)' : 'rgba(255,255,255,0.06)'
      round(c, 0, y - high / 2 + 2, 940, high - 4, 14)
      c.fill()
      c.textAlign = 'left'
      c.fillStyle = '#ffffff'
      c.font = '800 23' + FONT
      c.fillText(nameOf(i), 16, y - (computer ? 9 : 0), 150)
      if (computer) {
        c.fillStyle = '#8fd4ff'
        c.font = '700 15' + FONT
        c.fillText('Computer', 16, y + 13)
      }
      var long = 40 + result.longest / longest * 330
      var now = 40 + (long - 40) * grown
      drawEel(c, { way: straight(196 + now, y, now, t === Infinity ? 0 : t + k * 200), long: now, wide: wide, slot: view.eels[i].slot, look: null, face: faceOf(i), crown: k === 0 && grown === 1, still: true, time: 0 })
      c.textAlign = 'left'
      c.fillStyle = '#cfe3f0'
      c.font = '700 18' + FONT
      if (grown === 1) c.fillText('grew to ' + result.longest + (result.caught > 0 ? ', caught ' + result.caught : ''), 196 + now + wide * 1.3 + 14, y)
      c.textAlign = 'right'
      c.fillStyle = k === 0 ? '#ffd13b' : '#ffffff'
      c.font = '900 38' + FONT
      c.fillText(String(Math.round(result.points * grown)), 922, y + 1)
    }
  }

  root.HafaGames.add('eels', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: unmount })
}(window))
