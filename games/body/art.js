/* The pictures every body game shares: the beast that shows what to do, and the same one with the arms and legs of whoever
 * stands in front of the TV. Written for an old browser, and the phones load it too (as body-art.js). The beast is Pier Run's.
 */
(function (root) {
  'use strict'

  var INK = '#1a2332'
  // The room's eight colours, in the order of games/look/palette.mjs.
  var PAINTS = [
    { name: 'coral', colour: '#e8455f', light: '#ff9fae', deep: '#8f1a32' },
    { name: 'sky', colour: '#2a9df4', light: '#a4d8ff', deep: '#0b4f86' },
    { name: 'marigold', colour: '#f2b91d', light: '#ffe79a', deep: '#8a6400' },
    { name: 'orchid', colour: '#8560f7', light: '#cdbcff', deep: '#3d1f9c' },
    { name: 'lagoon', colour: '#10a595', light: '#8fe8dc', deep: '#04564e' },
    { name: 'hibiscus', colour: '#f4589f', light: '#ffb9d8', deep: '#9c1c5c' },
    { name: 'palm', colour: '#35b56e', light: '#a9ebc5', deep: '#0f5f35' },
    { name: 'sunset', colour: '#e98122', light: '#ffc893', deep: '#8a4304' }
  ]

  function newCanvas(width, height) {
    var canvas = document.createElement('canvas')
    canvas.width = Math.ceil(width)
    canvas.height = Math.ceil(height)
    return canvas
  }
  function mix(a, b, t) { return a + (b - a) * t }
  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)) }
  function dot(c, x, y, r, fill) {
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    if (fill) c.fillStyle = fill
    c.fill()
  }
  // An old browser may have no `ellipse`.
  function oval(c, x, y, rx, ry, turn) {
    c.save()
    c.translate(x, y)
    if (turn) c.rotate(turn)
    c.scale(rx, ry)
    c.beginPath()
    c.arc(0, 0, 1, 0, Math.PI * 2)
    c.restore()
  }
  function shape(c, points) {
    c.beginPath()
    c.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
    c.closePath()
  }
  function inked(c, fill, width) {
    c.lineJoin = c.lineCap = 'round'
    c.fillStyle = fill
    c.fill()
    c.lineWidth = width
    c.strokeStyle = INK
    c.stroke()
  }

  // --- The beast of the island games: chunky, in shorts, 220 high, feet at 0, 0 ---

  var HEAD = 1.6 // The parts are drawn this much bigger, for the close-ups.

  function flower(c, x, y, r, petals, heart) {
    c.fillStyle = petals
    for (var i = 0; i < 5; i++) {
      var a = i * Math.PI * 2 / 5 - Math.PI / 2
      dot(c, x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.5)
    }
    dot(c, x, y, r * 0.3, heart)
  }

  // face: 'back', 'happy', 'dizzy' or 'wow'.
  function headSprite(paint, face) {
    var canvas = newCanvas(160 * HEAD, 150 * HEAD)
    var c = canvas.getContext('2d')
    var back = face === 'back'
    c.scale(HEAD, HEAD)
    c.translate(80, 84)
    for (var side = -1; side <= 1; side += 2) {
      c.beginPath()
      c.arc(side * 41, -38, 20, 0, Math.PI * 2)
      inked(c, paint.colour, 6)
      dot(c, side * 41, -38, 10, back ? paint.deep : paint.light)
    }
    oval(c, 0, 0, 58, 50)
    inked(c, paint.colour, 7)
    // Light from above.
    c.save()
    oval(c, 0, 0, 54, 46)
    c.clip()
    c.globalAlpha = 0.55
    oval(c, -12, -34, 40, 17, -0.15)
    c.fillStyle = paint.light
    c.fill()
    c.globalAlpha = 0.28
    oval(c, 0, 52, 62, 22)
    c.fillStyle = paint.deep
    c.fill()
    c.restore()
    // A tuft that stands up.
    c.beginPath()
    c.moveTo(-15, -46)
    c.quadraticCurveTo(-22, -66, -4, -72)
    c.quadraticCurveTo(-7, -62, 3, -58)
    c.quadraticCurveTo(4, -72, 20, -73)
    c.quadraticCurveTo(11, -62, 15, -47)
    c.closePath()
    inked(c, paint.deep, 5)

    if (back) {
      // Hair down to the neck, so that it's plainly the back of a head and nobody looks for a face.
      c.save()
      oval(c, 0, 0, 55, 47)
      c.clip()
      c.beginPath()
      c.moveTo(-60, -60)
      c.lineTo(-60, 2)
      c.quadraticCurveTo(-50, 22, -38, 10)
      c.quadraticCurveTo(-34, 34, -18, 20)
      c.quadraticCurveTo(-8, 42, 4, 22)
      c.quadraticCurveTo(18, 36, 24, 16)
      c.quadraticCurveTo(40, 26, 42, 6)
      c.quadraticCurveTo(54, 14, 60, -4)
      c.lineTo(60, -60)
      c.closePath()
      c.fillStyle = paint.deep
      c.fill()
      c.globalAlpha = 0.35
      oval(c, -14, -28, 30, 10, -0.2)
      c.fillStyle = paint.light
      c.fill()
      c.restore()
    } else {
      oval(c, 0, 17, 34, 24)
      c.fillStyle = '#fff3dd'
      c.fill()
      c.globalAlpha = 0.75
      dot(c, -41, 13, 9, '#ff8fa0')
      dot(c, 41, 13, 9, '#ff8fa0')
      c.globalAlpha = 1
      for (side = -1; side <= 1; side += 2) {
        oval(c, side * 21, -10, face === 'wow' ? 16 : 14, face === 'wow' ? 19 : 17)
        inked(c, '#ffffff', 5)
        if (face === 'dizzy') {
          c.lineWidth = 5
          c.beginPath()
          c.moveTo(side * 21 - 6, -17)
          c.lineTo(side * 21 + 6, -4)
          c.moveTo(side * 21 + 6, -17)
          c.lineTo(side * 21 - 6, -4)
          c.stroke()
        } else {
          dot(c, side * 20, face === 'wow' ? -10 : -8, 8.5, INK)
          dot(c, side * 20 + 3, -13, 3.4, '#ffffff')
        }
      }
      oval(c, 0, 8, 8, 6)
      c.fillStyle = INK
      c.fill()
      if (face === 'happy') {
        c.beginPath()
        c.moveTo(-17, 18)
        c.quadraticCurveTo(0, 23, 17, 18)
        c.quadraticCurveTo(14, 38, 0, 38)
        c.quadraticCurveTo(-14, 38, -17, 18)
        c.closePath()
        inked(c, '#8c1c30', 4.5)
        oval(c, 0, 33, 8, 4)
        c.fillStyle = '#ff8fa0'
        c.fill()
      } else if (face === 'wow') {
        oval(c, 0, 27, 9, 11)
        inked(c, '#8c1c30', 4.5)
      } else {
        c.lineWidth = 5
        c.beginPath()
        c.moveTo(-15, 27)
        c.quadraticCurveTo(-8, 19, 0, 27)
        c.quadraticCurveTo(8, 35, 15, 27)
        c.stroke()
      }
    }
    // A flower behind the ear, the same from both sides.
    c.save()
    c.translate(49, -25)
    dot(c, 0, 0, 18, INK)
    flower(c, 0, 0, 19, '#ffffff', '#ffd13b')
    c.restore()
    return canvas
  }

  function bodyPath(c) {
    c.beginPath()
    c.moveTo(-26, 0)
    c.bezierCurveTo(-46, 18, -52, 56, -42, 78)
    c.quadraticCurveTo(-34, 92, 0, 92)
    c.quadraticCurveTo(34, 92, 42, 78)
    c.bezierCurveTo(52, 56, 46, 18, 26, 0)
    c.closePath()
  }

  function bodySprite(paint, back) {
    var canvas = newCanvas(120 * HEAD, 112 * HEAD)
    var c = canvas.getContext('2d')
    c.scale(HEAD, HEAD)
    c.translate(60, 10)
    bodyPath(c)
    inked(c, paint.colour, 7)
    c.save()
    bodyPath(c)
    c.clip()
    if (!back) {
      oval(c, 0, 40, 26, 32)
      c.fillStyle = '#fff3dd'
      c.fill()
    } else {
      c.globalAlpha = 0.3
      oval(c, -22, 26, 16, 30, 0.2)
      c.fillStyle = '#ffffff'
      c.fill()
      c.globalAlpha = 1
    }
    // Swim shorts.
    c.fillStyle = paint.deep
    c.fillRect(-60, 57, 120, 50)
    c.fillStyle = '#ffffff'
    c.fillRect(-60, 53, 120, 7)
    flower(c, -28, 76, 13, paint.light, '#ffffff')
    flower(c, 29, 74, 13, paint.light, '#ffffff')
    if (!back) flower(c, 0, 82, 10, paint.light, '#ffffff')
    c.restore()
    bodyPath(c)
    c.lineWidth = 7
    c.strokeStyle = INK
    c.stroke()
    if (back) {
      c.beginPath()
      c.arc(0, 66, 14, 0, Math.PI * 2)
      inked(c, paint.light, 6)
    }
    return canvas
  }

  // The garland around the neck.
  function leiSprite() {
    var canvas = newCanvas(96 * HEAD, 44 * HEAD)
    var c = canvas.getContext('2d')
    c.scale(HEAD, HEAD)
    c.translate(48, 10)
    var colours = ['#ffd13b', '#ffffff', '#ff6f91', '#ffffff', '#ffd13b', '#ffffff', '#ff6f91']
    var at = []
    for (var i = 0; i < 7; i++) {
      var a = Math.PI * (0.06 + 0.88 * i / 6)
      at.push([Math.cos(a) * 34, Math.sin(a) * 18])
      dot(c, at[i][0], at[i][1], 11, INK)
    }
    for (i = 0; i < 7; i++) flower(c, at[i][0], at[i][1], 11, colours[i], i % 2 ? '#ffd13b' : '#ffffff')
    return canvas
  }

  var buddies = {}
  function buddyOf(slot) {
    var key = slot % PAINTS.length
    if (!buddies[key]) {
      var paint = PAINTS[key]
      buddies[key] = {
        paint: paint,
        heads: { back: headSprite(paint, 'back'), happy: headSprite(paint, 'happy'), dizzy: headSprite(paint, 'dizzy'), wow: headSprite(paint, 'wow') },
        back: bodySprite(paint, true), front: bodySprite(paint, false), lei: leiSprite()
      }
    }
    return buddies[key]
  }

  function limb(c, x1, y1, bendX, bendY, x2, y2, width, colour) {
    c.lineCap = c.lineJoin = 'round'
    c.beginPath()
    c.moveTo(x1, y1)
    c.quadraticCurveTo(bendX, bendY, x2, y2)
    c.lineWidth = width + 10
    c.strokeStyle = INK
    c.stroke()
    c.lineWidth = width
    c.strokeStyle = colour
    c.stroke()
  }

  function drawStool(c) {
    for (var side = -1; side <= 1; side += 2) limb(c, side * 42, -30, side * 46, -16, side * 50, -4, 8, '#b56a34')
    c.beginPath()
    c.moveTo(-54, -34)
    c.lineTo(54, -34)
    c.lineWidth = 26
    c.strokeStyle = INK
    c.stroke()
    c.lineWidth = 15
    c.strokeStyle = '#e2b372'
    c.stroke()
  }

  // pose: { duck 0 to 1, lean -1 to 1, left and right 0 (hanging) to 1 (up), stride: an angle or null, air: true in a
  //         jump, face, nod, sits: true on a stool, where `duck` is a bow }. `left` is the arm on the left of the screen, whichever way it looks.
  function drawBuddy(c, slot, pose) {
    var buddy = buddyOf(slot)
    var paint = buddy.paint
    var back = pose.face === 'back'
    var duck = clamp(pose.duck || 0, 0, 1)
    var hip = pose.sits ? -52 : mix(-52, -26, duck)
    var neck = mix(-122, pose.sits ? -94 : -72, duck)
    var headY = mix(-160, pose.sits ? -112 : -96, duck)
    if (pose.sits && !back) drawStool(c)
    var side, up, lift

    for (side = -1; side <= 1; side += 2) {
      up = pose.stride === null || pose.stride === undefined ? 0 : Math.max(0, Math.sin(pose.stride + (side > 0 ? 0 : Math.PI)))
      lift = pose.air ? 16 + (side > 0 ? 10 : 0) : up * 30
      var footX = side * (22 + duck * 16 + (pose.air ? 8 : 0))
      limb(c, side * 18, hip, side * (26 + duck * 26), (hip - lift) / 2, footX, -lift - 9, 20, paint.colour)
      oval(c, footX + side * 4, -lift - 7, 21, lift > 12 && back ? 15 : 12, side * 0.12)
      inked(c, paint.deep, 6)
      if (lift > 12 && back) {
        oval(c, footX + side * 4, -lift - 6, 11, 7, side * 0.12)
        c.fillStyle = paint.light
        c.fill()
      }
    }

    if (pose.sits && back) drawStool(c)

    c.save()
    c.translate(0, hip)
    c.rotate((pose.lean || 0) * 0.5)
    c.translate(0, -hip)
    for (side = -1; side <= 1; side += 2) {
      var raise = clamp(side < 0 ? pose.left || 0 : pose.right || 0, 0, 1.05)
      var swing = pose.stride === null || pose.stride === undefined ? 0 : Math.sin(pose.stride + (side > 0 ? Math.PI : 0)) * Math.max(0, 1 - raise * 4)
      var angle = 0.42 + raise * 2.4
      var long = 58 + raise * 72 - (pose.sits ? duck * 26 : 0) // Bowing, the hands are on the knees.
      var fromX = side * 32
      var fromY = neck + 17
      var handX = fromX + side * Math.sin(angle) * long
      var handY = fromY + Math.cos(angle) * long - Math.max(0, swing) * 34
      var out = 14 * (1 - raise)
      limb(c, fromX, fromY, (fromX + handX) / 2 + side * (out + 4), (fromY + handY) / 2 + 4, handX, handY, 19, paint.colour)
      c.beginPath()
      c.arc(handX, handY, 15, 0, Math.PI * 2)
      inked(c, paint.light, 6)
    }
    var tall = (hip - neck + 22) / 92
    c.drawImage(back ? buddy.back : buddy.front, -60 * (1 + duck * 0.12), neck - 10 * tall, 120 * (1 + duck * 0.12), 112 * tall)
    c.drawImage(buddy.lei, -48, neck - 12, 96, 44)
    c.translate(0, headY)
    c.rotate((pose.nod || 0) - (pose.lean || 0) * 0.18)
    c.drawImage(buddy.heads[pose.face || 'back'], -80, -84, 160, 150)
    c.restore()
  }

  // --- The same beast, moved by thirteen joints ---

  // points: [x, y] or null for each joint, in their order in games/body/people.mjs. Whatever isn't seen isn't drawn, so
  // somebody behind a table has no legs. look: { face, hands: a colour for each, or none }.
  function drawPuppet(c, slot, points, look) {
    var buddy = buddyOf(slot)
    var paint = buddy.paint
    var how = look || {}
    var a = points[1]
    var b = points[2]
    if (!a || !b) return
    var left = points[7] || [a[0] * 0.8 + b[0] * 0.2, a[1] + 118]
    var right = points[8] || [b[0] * 0.8 + a[0] * 0.2, b[1] + 118]
    var side, i
    for (side = 0; side < 2; side++) {
      var hip = side ? right : left
      var knee = points[9 + side]
      var foot = points[11 + side]
      if (!points[7 + side] || !knee) continue
      limb(c, hip[0], hip[1], (hip[0] + knee[0]) / 2, (hip[1] + knee[1]) / 2, knee[0], knee[1], 26, paint.colour)
      if (!foot) continue
      limb(c, knee[0], knee[1], (knee[0] + foot[0]) / 2, (knee[1] + foot[1]) / 2, foot[0], foot[1], 22, paint.colour)
      oval(c, foot[0] + (side ? 5 : -5), foot[1] + 5, 24, 14)
      inked(c, paint.deep, 6)
    }
    var middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    var low = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2]
    var tall = Math.max(40, Math.sqrt(Math.pow(low[0] - middle[0], 2) + Math.pow(low[1] - middle[1], 2)))
    var turn = Math.atan2(middle[0] - low[0], low[1] - middle[1])
    c.save()
    c.translate(middle[0], middle[1])
    c.rotate(turn)
    c.drawImage(buddy.front, -78, -26, 156, (tall + 44) * 112 / 92)
    c.drawImage(buddy.lei, -60, -24, 120, 55)
    c.restore()
    var nose = points[0] || [middle[0] + (middle[0] - low[0]) * 0.55, middle[1] - 68]
    c.save()
    // Never so near that it hides the garland, and never off its neck.
    c.translate(nose[0], clamp(nose[1], middle[1] - 110, middle[1] - 46))
    c.rotate(turn * 0.6)
    c.drawImage(buddy.heads[how.face || 'happy'], -72, -78, 144, 135)
    c.restore()
    for (side = 0; side < 2; side++) {
      var from = points[1 + side]
      var bend = points[3 + side]
      var hand = points[5 + side]
      if (!bend && !hand) continue
      var to = hand || bend
      var at = bend && hand ? bend : [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
      c.lineCap = c.lineJoin = 'round'
      for (i = 0; i < 2; i++) {
        c.beginPath()
        c.moveTo(from[0], from[1])
        c.lineTo(at[0], at[1])
        c.lineTo(to[0], to[1])
        c.lineWidth = i ? 22 : 32
        c.strokeStyle = i ? paint.colour : INK
        c.stroke()
      }
      if (!hand) continue
      c.beginPath()
      c.arc(hand[0], hand[1], 21, 0, Math.PI * 2)
      inked(c, (how.hands && how.hands[side]) || paint.light, 6)
    }
  }

  // Joints that nobody sent, for a game's first screen: somebody 480 high whose feet are at `y`, looking at the room.
  // how: { x, y, left and right: where that hand is, or nothing for one that hangs, duck: 0 to 1, sits: true for no legs }
  function standIn(how) {
    var x = how.x
    var y = how.y || 515
    var down = (how.duck || 0) * 90
    function arm(side, hand) {
      var from = [x + side * 46, y - 310 + down]
      var to = hand || [x + side * 74, y - 188 + down]
      return [from, hand ? [(from[0] + to[0]) / 2 + side * 16, (from[1] + to[1]) / 2 + 18] : [x + side * 70, y - 248 + down], to]
    }
    var a = arm(-1, how.left)
    var b = arm(1, how.right)
    var legs = how.sits ? [null, null, null, null] : [[x - 38 - down * 0.4, y - 92 + down * 0.4], [x + 38 + down * 0.4, y - 92 + down * 0.4], [x - 36, y], [x + 36, y]]
    return [[x, y - 372 + down], a[0], b[0], a[1], b[1], a[2], b[2], [x - 26, y - 185 + down], [x + 26, y - 185 + down]].concat(legs)
  }

  root.HafaBodyArt = {
    INK: INK, PAINTS: PAINTS, newCanvas: newCanvas, mix: mix, clamp: clamp, dot: dot, oval: oval, shape: shape, inked: inked, limb: limb,
    drawBuddy: drawBuddy, drawPuppet: drawPuppet, standIn: standIn,
    warm: buddyOf, // Draws the parts of one ahead of time, so the first picture with it isn't a slow one.
    forget: function () { buddies = {} }
  }
}(typeof window !== 'undefined' ? window : this))
