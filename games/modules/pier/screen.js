/* The TV's part of Pier Run, written for an old browser. rules.mjs says what the numbers of a frame are.
 *
 * It paints with parts drawn ahead of time (sprites) and a few lines for the arms and legs. The pier is drawn between
 * two frames, and whoever runs from the newest one that has come, so the figure never waits.
 * phone.js loads this file too, for HafaPierArt: the same figure in the same colour.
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

  // --- Whoever runs: a chunky little beast in shorts, 220 high, feet at 0, 0 ---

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

  // --- The signs. The same three on the TV and on the phone's buttons ---

  // to: 'up', 'down', 'right', 'left'.
  var SIGNS = { up: '#ffd13b', down: '#ff8a3d', right: '#5ff0c5', left: '#5ff0c5' }
  function drawSign(c, to, r) {
    var turn = { up: 0, right: Math.PI / 2, down: Math.PI, left: -Math.PI / 2 }[to]
    c.save()
    c.beginPath()
    c.arc(0, 0, r, 0, Math.PI * 2)
    c.fillStyle = SIGNS[to]
    c.fill()
    c.lineWidth = r * 0.17
    c.strokeStyle = '#ffffff'
    c.stroke()
    c.beginPath()
    c.arc(0, 0, r * 1.12, 0, Math.PI * 2)
    c.lineWidth = r * 0.12
    c.strokeStyle = INK
    c.stroke()
    c.rotate(turn)
    c.scale(r / 50, r / 50)
    shape(c, [0, -34, 32, 2, 13, 2, 13, 31, -13, 31, -13, 2, -32, 2])
    c.lineJoin = 'round'
    c.lineWidth = 7
    c.strokeStyle = INK
    c.stroke()
    c.fillStyle = INK
    c.fill()
    c.restore()
  }

  root.HafaPierArt = { PAINTS: PAINTS, drawBuddy: drawBuddy, drawSign: drawSign }
  if (!root.HafaGames) return // Loaded by phone.js, for the figure alone.

  // --- The TV panel ---

  var WIDTH = 960
  var HEIGHT = 540
  var STEP_MS = 1000 / 30
  var HORIZON = 112
  var PLANE = 462 // Where the feet are, and how far it's down there: scale 1.
  var MIDDLE = 480
  var HALF = 285 // Half the pier.
  var LANE = 152 // A whole step to the side.
  var FAR = 2.6 // Where an obstacle comes into sight: a good quarter of its size.
  var JUMP_MS = 650
  var JUMP_HIGH = 112
  var TUMBLE_MS = 1150
  var LOG = 1
  var BRANCH = 2
  var BARREL = 3
  var CLEARED = 1 // An obstacle's states, as in rules.mjs.
  var HIT = 2
  var LET_GO = 3
  var COUNTED = 4
  var CREDITED = 5
  var LEAVE_MS = 300 // How long it takes to go away.
  var SLOWS = 0.65 // From here on one that isn't decided yet comes slower and slower,
  var SHORT_OF = 0.07 // and never as near as this. The figure is at 0.
  var WAITS = 0.04 // One that's decided waits here until the figure is out of its way,
  var PASSED = -0.28 // which it stays until it's here.
  var HURRY = 1.7 // How much faster it goes when it's late.

  var ghost, ctx, view, g, still, sky, pictures, wordCache, stage, cover, coverKey, loop, slot
  var shown // The figure as it's painted: it follows the newest numbers within a few hundredths of a second.
  var aside // The newest number for how far they are from the middle, in % of a torso. To their right is plus, and to the right on the TV.
  var seen // What has been told already: jumps, obstacles, hits. So a scene never tells it twice.
  var isOther // The next scene is of another round. One of the same, after a gap in the line, keeps all of the above.
  var effects, lastAt
  var nobodySince // When it began to say that it sees nobody, or null.
  var NOBODY_LONG = 2500 // It says so once it's been so for half a second: 3 s in all.
  var glass // The mirror: how wide the picture was, and the outline as it's painted.
  var film // The picture in it, when the phone sends one.

  function now() { return performance.now() }
  function sound(name) { ctx.sound(name) }

  function drawn(width, height, paint) {
    var canvas = newCanvas(width, height)
    paint(canvas.getContext('2d'))
    return canvas
  }

  function scaleAt(z) { return 1 / (1 + z) }
  function downAt(s) { return HORIZON + (PLANE - HORIZON) * s }

  // --- What never moves ---

  function buildSky() {
    return drawn(WIDTH, HEIGHT, function (c) {
      var i, x, y
      var air = c.createLinearGradient(0, 0, 0, HORIZON)
      air.addColorStop(0, '#4db8ff')
      air.addColorStop(1, '#d3f4ff')
      c.fillStyle = air
      c.fillRect(0, 0, WIDTH, HORIZON)
      var sea = c.createLinearGradient(0, HORIZON, 0, HEIGHT)
      sea.addColorStop(0, '#7fe3e6')
      sea.addColorStop(0.12, '#35c9d6')
      sea.addColorStop(0.5, '#14a9c9')
      sea.addColorStop(1, '#0b86b4')
      c.fillStyle = sea
      c.fillRect(0, HORIZON, WIDTH, HEIGHT)
      // Sandbanks shining through.
      c.fillStyle = '#ffffff'
      var banks = [[120, 172, 150, 9], [850, 190, 190, 12], [60, 268, 190, 20], [900, 320, 170, 24]]
      c.globalAlpha = 0.16
      for (i = 0; i < banks.length; i++) {
        oval(c, banks[i][0], banks[i][1], banks[i][2], banks[i][3])
        c.fill()
      }
      c.globalAlpha = 0.9
      var clouds = [[250, 48, 1], [330, 88, 0.55], [700, 60, 0.85], [600, 92, 0.45], [900, 92, 0.6], [40, 96, 0.6]]
      for (i = 0; i < clouds.length; i++) {
        x = clouds[i][0]
        y = clouds[i][1]
        var r = 20 * clouds[i][2]
        dot(c, x - r * 1.5, y, r * 0.8)
        dot(c, x - r * 0.4, y - r * 0.6, r * 1.1)
        dot(c, x + r, y - r * 0.2, r * 0.95)
        dot(c, x + r * 1.9, y + r * 0.1, r * 0.65)
        c.fillRect(x - r * 1.6, y - r * 0.1, r * 3.6, r * 0.9)
      }
      c.globalAlpha = 1
      // Two green islands far out, one on each side: the end of the pier stays free.
      island(c, 130, 1)
      island(c, 838, 0.8)
      c.fillStyle = 'rgba(255,255,255,0.55)'
      c.fillRect(0, HORIZON - 1, WIDTH, 2)
    })
  }

  function island(c, x, size) {
    c.fillStyle = '#5cc08a'
    c.beginPath()
    c.moveTo(x - 110 * size, HORIZON)
    c.quadraticCurveTo(x - 70 * size, HORIZON - 34 * size, x - 20 * size, HORIZON - 30 * size)
    c.quadraticCurveTo(x + 20 * size, HORIZON - 56 * size, x + 60 * size, HORIZON - 22 * size)
    c.quadraticCurveTo(x + 90 * size, HORIZON - 14 * size, x + 120 * size, HORIZON)
    c.fill()
    c.fillStyle = '#f6e2b3'
    c.fillRect(x - 112 * size, HORIZON - 3, 234 * size, 4)
  }

  // --- What comes: shape, height and colour each say the same thing ---

  function buildLog() {
    return drawn(660, 150, function (c) {
      c.lineJoin = c.lineCap = 'round'
      // White around it, so it stands off the planks.
      c.strokeStyle = '#ffffff'
      c.lineWidth = 106
      c.beginPath()
      c.moveTo(72, 88)
      c.lineTo(588, 88)
      c.stroke()
      c.strokeStyle = INK
      c.lineWidth = 96
      c.stroke()
      c.strokeStyle = '#8a4b22'
      c.lineWidth = 82
      c.stroke()
      c.strokeStyle = '#b56a34'
      c.lineWidth = 44
      c.beginPath()
      c.moveTo(74, 74)
      c.lineTo(586, 74)
      c.stroke()
      c.strokeStyle = '#6a3514'
      c.lineWidth = 6
      var marks = [[150, 96, 90], [300, 84, 60], [390, 106, 110], [220, 114, 70], [500, 88, 50]]
      for (var i = 0; i < marks.length; i++) {
        c.beginPath()
        c.moveTo(marks[i][0], marks[i][1])
        c.quadraticCurveTo(marks[i][0] + marks[i][2] / 2, marks[i][1] - 9, marks[i][0] + marks[i][2], marks[i][1])
        c.stroke()
      }
      for (var side = -1; side <= 1; side += 2) {
        oval(c, 330 + side * 262, 88, 26, 43)
        inked(c, '#f3cf98', 7)
        c.strokeStyle = '#b56a34'
        c.lineWidth = 5
        oval(c, 330 + side * 262, 88, 13, 23)
        c.stroke()
      }
      // A stump of a twig with two leaves.
      c.strokeStyle = INK
      c.lineWidth = 22
      c.beginPath()
      c.moveTo(450, 50)
      c.lineTo(468, 26)
      c.stroke()
      c.strokeStyle = '#8a4b22'
      c.lineWidth = 11
      c.stroke()
      oval(c, 490, 18, 22, 10, -0.3)
      inked(c, '#5cd07f', 5)
    })
  }

  function buildBranch() {
    return drawn(720, 330, function (c) {
      var side, i
      c.lineCap = c.lineJoin = 'round'
      for (side = -1; side <= 1; side += 2) {
        var x = 360 + side * 306
        c.beginPath()
        c.moveTo(x, 322)
        c.lineTo(x - side * 6, 34)
        c.strokeStyle = INK
        c.lineWidth = 36
        c.stroke()
        c.strokeStyle = '#e9c46a'
        c.lineWidth = 23
        c.stroke()
        c.strokeStyle = '#a97a22'
        c.lineWidth = 5
        for (i = 0; i < 4; i++) {
          c.beginPath()
          c.moveTo(x - 11, 90 + i * 62)
          c.lineTo(x + 11, 90 + i * 62)
          c.stroke()
        }
      }
      // The leaves, from behind to the front.
      for (var row = 0; row < 2; row++) {
        for (i = 0; i <= 17; i++) {
          var t = i / 17
          var at = 62 + 596 * t
          var top = 46 + Math.sin(t * Math.PI) * 26 + row * 6
          var long = (row ? 62 : 76) - Math.abs(t - 0.5) * 24 // A standing head is in them, and a ducking one fits under them.
          var slant = (t - 0.5) * 44 + (row ? 10 : -8)
          c.beginPath()
          c.moveTo(at - 17, top)
          c.quadraticCurveTo(at - 14 + slant * 0.6, top + long * 0.6, at + slant, top + long)
          c.quadraticCurveTo(at + 18 + slant * 0.6, top + long * 0.5, at + 17, top)
          c.closePath()
          inked(c, row ? '#35b96a' : '#1c8a4c', 5)
        }
      }
      c.beginPath()
      c.moveTo(46, 42)
      c.quadraticCurveTo(360, 98, 674, 42)
      c.strokeStyle = INK
      c.lineWidth = 27
      c.stroke()
      c.strokeStyle = '#8edb6b'
      c.lineWidth = 15
      c.stroke()
      dot(c, 338, 84, 25, INK)
      dot(c, 388, 86, 25, INK)
      dot(c, 338, 84, 19, '#a8643a')
      dot(c, 388, 86, 19, '#8f5230')
      dot(c, 332, 77, 5, '#e0a779')
      dot(c, 382, 79, 5, '#d09666')
    })
  }

  function buildBarrel() {
    return drawn(270, 260, function (c) {
      function body() {
        c.beginPath()
        c.moveTo(48, 40)
        c.quadraticCurveTo(6, 136, 48, 236)
        c.quadraticCurveTo(135, 262, 222, 236)
        c.quadraticCurveTo(264, 136, 222, 40)
        c.closePath()
      }
      c.lineJoin = 'round'
      body()
      c.strokeStyle = '#ffffff'
      c.lineWidth = 20
      c.stroke()
      body()
      c.fillStyle = '#ee4b4b'
      c.fill()
      c.save()
      body()
      c.clip()
      c.fillStyle = '#ffffff'
      c.fillRect(0, 104, 270, 66)
      c.globalAlpha = 0.18
      c.fillStyle = INK
      c.fillRect(186, 0, 90, 260)
      c.globalAlpha = 0.35
      c.fillStyle = '#ffffff'
      c.fillRect(44, 0, 22, 260)
      c.globalAlpha = 1
      c.strokeStyle = INK
      c.lineWidth = 7
      for (var i = 0; i < 2; i++) {
        c.beginPath()
        c.moveTo(0, 96 + i * 82)
        c.quadraticCurveTo(135, 122 + i * 82, 270, 96 + i * 82)
        c.stroke()
      }
      c.restore()
      body()
      c.strokeStyle = INK
      c.lineWidth = 10
      c.stroke()
      oval(c, 135, 40, 87, 25)
      inked(c, '#8c2a2a', 9)
      oval(c, 135, 45, 66, 15)
      c.fillStyle = '#5d1717'
      c.fill()
    })
  }

  function buildFinish() {
    return drawn(720, 420, function (c) {
      c.lineCap = c.lineJoin = 'round'
      for (var side = -1; side <= 1; side += 2) {
        c.beginPath()
        c.moveTo(360 + side * 306, 410)
        c.lineTo(360 + side * 306, 60)
        c.strokeStyle = INK
        c.lineWidth = 44
        c.stroke()
        c.strokeStyle = '#ffffff'
        c.lineWidth = 30
        c.stroke()
        c.strokeStyle = '#ff6f91'
        c.lineWidth = 30
        c.lineCap = 'butt'
        for (var i = 0; i < 4; i++) {
          c.beginPath()
          c.moveTo(360 + side * 306, 390 - i * 90)
          c.lineTo(360 + side * 306, 348 - i * 90)
          c.stroke()
        }
        c.lineCap = 'round'
      }
      var x, y
      c.fillStyle = INK
      c.fillRect(48, 26, 624, 104)
      for (x = 0; x < 19; x++) {
        for (y = 0; y < 3; y++) {
          c.fillStyle = (x + y) % 2 ? '#1a2332' : '#ffffff'
          c.fillRect(56 + x * 32, 34 + y * 29.4, 32, 29.4)
        }
      }
    })
  }

  function buildStar(size) {
    return drawn(size, size, function (c) {
      var points = []
      for (var i = 0; i < 10; i++) {
        var a = i * Math.PI / 5 - Math.PI / 2
        var r = size * (i % 2 ? 0.2 : 0.4)
        points.push(size / 2 + Math.cos(a) * r, size * 0.53 + Math.sin(a) * r)
      }
      shape(c, points)
      c.lineJoin = 'round'
      c.strokeStyle = INK
      c.lineWidth = size * 0.17
      c.stroke()
      c.strokeStyle = c.fillStyle = '#ffd13b'
      c.lineWidth = size * 0.06
      c.stroke()
      c.fill()
    })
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

  function write(text, x, y, size, fill, align, grow) {
    var picture = words(text, size, fill || '#ffffff')
    var by = grow || 1
    var wide = picture.width * by
    var high = picture.height * by
    g.drawImage(picture, align === 'left' ? x - size * 0.25 * by : x - wide / 2, y - high / 2, wide, high)
  }

  // The same, but never wider than `room`.
  function fit(text, x, y, size, room, fill, align) {
    write(text, x, y, size, fill, align, Math.min(1, room / words(text, size, fill || '#ffffff').width))
  }

  // --- The pier ---

  var PLANK = 0.13
  function drawPier(way) {
    var end = 9
    var sFar = scaleAt(end)
    var near = -0.2
    var sNear = scaleAt(near)
    // Its shadow on the water, and the side of it.
    shape(g, [MIDDLE - HALF * sFar, downAt(sFar), MIDDLE + HALF * sFar, downAt(sFar), MIDDLE + (HALF + 46) * sNear, downAt(sNear) + 60, MIDDLE - (HALF + 46) * sNear, downAt(sNear) + 60])
    g.fillStyle = 'rgba(6,66,98,0.42)'
    g.fill()
    shape(g, [MIDDLE - HALF * sFar, downAt(sFar), MIDDLE + HALF * sFar, downAt(sFar), MIDDLE + HALF * sNear, downAt(sNear), MIDDLE - HALF * sNear, downAt(sNear)])
    g.fillStyle = '#efc88d'
    g.fill()
    // Every other plank darker, and it's moving. Far away they'd only flicker, so there they stop.
    var first = Math.floor((near + way) / PLANK)
    g.fillStyle = '#e2b372'
    for (var i = first; i < first + 26; i++) {
      if (i % 2) continue
      var z1 = Math.max(near, i * PLANK - way)
      var s1 = scaleAt(z1)
      var s2 = scaleAt((i + 1) * PLANK - way)
      shape(g, [MIDDLE - HALF * s1, downAt(s1), MIDDLE + HALF * s1, downAt(s1), MIDDLE + HALF * s2, downAt(s2), MIDDLE - HALF * s2, downAt(s2)])
      g.fill()
    }
    g.lineWidth = 5
    g.strokeStyle = '#a86a2c'
    g.beginPath()
    g.moveTo(MIDDLE - HALF * sFar, downAt(sFar))
    g.lineTo(MIDDLE - HALF * sNear, downAt(sNear))
    g.moveTo(MIDDLE + HALF * sFar, downAt(sFar))
    g.lineTo(MIDDLE + HALF * sNear, downAt(sNear))
    g.stroke()
  }

  // Posts with a rope on both sides, and light on the water: what makes it fast.
  var POSTS = 0.62
  function drawPosts(way) {
    var first = Math.floor((-0.12 + way) / POSTS) + 1
    var last = first + 7
    var ropes = []
    for (var i = last; i >= first; i--) {
      var s = scaleAt(i * POSTS - way)
      var y = downAt(s)
      ropes.push(s, y)
      for (var side = -1; side <= 1; side += 2) {
        var x = MIDDLE + side * (HALF + 14) * s
        g.fillStyle = INK
        g.fillRect(x - 15 * s, y - 84 * s, 30 * s, 100 * s)
        g.fillStyle = '#fff6e3'
        g.fillRect(x - 9 * s, y - 78 * s, 18 * s, 90 * s)
        g.fillStyle = '#ff6f91'
        g.fillRect(x - 9 * s, y - 78 * s, 18 * s, 22 * s)
      }
    }
    g.lineWidth = 4
    g.strokeStyle = '#fff6e3'
    g.beginPath()
    for (side = -1; side <= 1; side += 2) {
      for (i = 0; i < ropes.length - 2; i += 2) {
        var s1 = ropes[i]
        var s2 = ropes[i + 2]
        g.moveTo(MIDDLE + side * (HALF + 14) * s1, ropes[i + 1] - 62 * s1)
        g.quadraticCurveTo(MIDDLE + side * (HALF + 14) * (s1 + s2) / 2, (ropes[i + 1] - 34 * s1 + ropes[i + 3] - 34 * s2) / 2, MIDDLE + side * (HALF + 14) * s2, ropes[i + 3] - 62 * s2)
      }
    }
    g.stroke()
  }

  function drawWater(way) {
    g.strokeStyle = 'rgba(255,255,255,0.6)'
    g.lineCap = 'round'
    for (var i = 0; i < 18; i++) {
      var z = ((i * 0.37 - way * 0.9) % 4 + 4) % 4 - 0.1
      var s = scaleAt(z)
      var side = i % 2 ? 1 : -1
      var x = MIDDLE + side * (HALF + 90 + (i * 137) % 420) * s
      var y = downAt(s) + 34 * s
      g.lineWidth = Math.max(1.5, 6 * s)
      g.beginPath()
      g.moveTo(x - 30 * s, y)
      g.quadraticCurveTo(x, y - 9 * s, x + 30 * s, y)
      g.stroke()
    }
  }

  // Company in the water, on both sides: something to run past while nothing is on its way. A dolphin leaps when it's near.
  var FRIENDS = ['turtle', 'boat', 'dolphin', 'palm', 'turtle', 'dolphin', 'boat']
  var FRIEND_EVERY = 0.95
  function drawFriends(way) {
    var first = Math.floor((way - 0.3) / FRIEND_EVERY) + 1
    for (var i = first + 4; i >= first; i--) {
      var z = i * FRIEND_EVERY - way
      var s = scaleAt(z)
      if (s > 1.35) continue
      var side = i % 2 ? 1 : -1
      var name = FRIENDS[((i % FRIENDS.length) + FRIENDS.length) % FRIENDS.length]
      var picture = pictures[name]
      var x = MIDDLE + side * (HALF + 200 + (i * 71) % 90) * s
      var y = downAt(s) + 20 * s
      var up = name === 'dolphin' ? clamp(1 - Math.abs(z - 0.75) / 0.6, 0, 1) : 0
      if (name === 'dolphin') {
        if (up === 0) continue
        y -= Math.sin(up * Math.PI / 2) * 110 * s
      }
      g.save()
      g.translate(x, y)
      if (side > 0 && name !== 'palm') g.scale(-1, 1)
      if (name === 'dolphin') g.rotate(clamp((0.75 - z) * 0.9, -0.5, 0.5))
      g.drawImage(picture, -picture.width / 2 * s, -picture.height * 0.82 * s, picture.width * s, picture.height * s)
      g.restore()
    }
  }

  function buildFriends() {
    pictures.turtle = drawn(170, 110, function (c) {
      oval(c, 85, 92, 74, 12)
      c.fillStyle = 'rgba(255,255,255,0.5)'
      c.fill()
      oval(c, 34, 82, 24, 11, 0.5)
      inked(c, '#8edb6b', 6)
      oval(c, 122, 84, 26, 11, -0.4)
      inked(c, '#8edb6b', 6)
      oval(c, 146, 58, 19, 17)
      inked(c, '#8edb6b', 6)
      dot(c, 151, 54, 4, INK)
      c.beginPath()
      c.moveTo(26, 78)
      c.quadraticCurveTo(38, 16, 82, 16)
      c.quadraticCurveTo(124, 18, 132, 78)
      c.closePath()
      inked(c, '#2f9e63', 7)
      dot(c, 62, 52, 10, '#79c98f')
      dot(c, 94, 42, 10, '#79c98f')
      dot(c, 100, 66, 8, '#79c98f')
    })
    pictures.boat = drawn(190, 230, function (c) {
      c.lineJoin = 'round'
      c.strokeStyle = INK
      c.lineWidth = 9
      c.beginPath()
      c.moveTo(92, 176)
      c.lineTo(92, 14)
      c.stroke()
      shape(c, [100, 20, 172, 148, 100, 148])
      inked(c, '#fffdf3', 7)
      shape(c, [84, 46, 84, 148, 30, 148])
      inked(c, '#ffb648', 7)
      c.beginPath()
      c.moveTo(14, 168)
      c.lineTo(178, 168)
      c.quadraticCurveTo(160, 208, 128, 208)
      c.lineTo(56, 208)
      c.quadraticCurveTo(28, 204, 14, 168)
      c.closePath()
      inked(c, '#8560f7', 8)
    })
    pictures.dolphin = drawn(190, 120, function (c) {
      shape(c, [18, 84, 2, 58, 34, 66])
      inked(c, '#3f7fb5', 7)
      c.beginPath()
      c.moveTo(22, 80)
      c.quadraticCurveTo(70, 8, 138, 34)
      c.quadraticCurveTo(156, 42, 184, 58)
      c.quadraticCurveTo(160, 72, 134, 70)
      c.quadraticCurveTo(80, 62, 22, 80)
      c.closePath()
      inked(c, '#5aa9e0', 7)
      shape(c, [82, 26, 88, 2, 112, 26])
      inked(c, '#3f7fb5', 6)
      dot(c, 142, 50, 5, INK)
    })
    pictures.palm = drawn(230, 260, function (c) {
      oval(c, 115, 222, 100, 26)
      inked(c, '#f3d9a0', 7)
      c.lineCap = 'round'
      c.strokeStyle = INK
      c.lineWidth = 28
      c.beginPath()
      c.moveTo(112, 214)
      c.quadraticCurveTo(104, 140, 126, 84)
      c.stroke()
      c.strokeStyle = '#a8643a'
      c.lineWidth = 15
      c.stroke()
      for (var i = 0; i < 6; i++) {
        c.save()
        c.translate(126, 80)
        c.rotate(-2.75 + i * 0.52)
        c.beginPath()
        c.moveTo(0, 0)
        c.quadraticCurveTo(50, -34, 94, 14)
        c.quadraticCurveTo(48, 0, 0, 0)
        c.closePath()
        inked(c, i % 2 ? '#35b96a' : '#1c8a4c', 6)
        c.restore()
      }
    })
  }

  // --- Obstacles ---

  // Not decided yet: on the screen it keeps its speed for as long as the news of a move mostly takes, and then it comes
  // slower and slower, but it never stands and never touches.
  function shortOf(z) {
    if (z >= SLOWS) return z
    var from = scaleAt(SLOWS)
    var room = scaleAt(SHORT_OF) - from
    var x = from * from * (SLOWS - z) / room
    return 1 / (from + room * x / Math.pow(1 + x * x * x * x, 0.25)) - 1
  }

  // Is the figure out of the way?
  function isReady(kind, block) {
    if (kind === LOG) return shown.high > 0.85
    if (kind === BRANCH) return shown.high === 0 && shown.duck > 0.93
    return -block * shown.side > 0.75
  }

  // Where an obstacle is on the TV. Only what's decided passes the figure or bumps it, and what passes waits until the
  // figure is out of the way. `far` is where it would be if everything were known at once.
  // `thing` is its six numbers in the frame of step `tick`.
  function move(thing, far, speed, tick, at) {
    var kind = thing[1]
    var block = thing[2]
    var state = thing[4]
    var it = seen.things[thing[0]]
    var isNew = !it
    if (isNew) it = seen.things[thing[0]] = { z: far, fast: speed / STEP_MS, at: at, tick: tick, age: 0, left: null, hit: false, free: false }
    // It was over before this page saw it, or while the line was gone.
    var isOver = isNew ? state === HIT || far <= 0 : tick - it.tick > 8 && tick - Math.max(thing[3], thing[5]) > 10
    it.tick = tick
    if (state !== 0 && isOver) {
      it.z = PASSED
      it.hit = true
    }
    if (isNew && (state === LET_GO || state === CREDITED)) it.left = at - LEAVE_MS
    var ms = clamp(at - it.at, 0, 100)
    it.at = at
    // From over somebody who's up in the next jump already it lifts too.
    if (state === LET_GO || state === CREDITED || (state === COUNTED && it.free) || it.left !== null) {
      if (it.left === null) it.left = at - (it.z === PASSED ? LEAVE_MS : 0)
      return it
    }
    // Whether a duck was one is only known a little after the branch is here.
    if (state === 0 || (state === CLEARED && kind === BRANCH)) {
      it.z = shortOf(far)
      it.fast = speed / STEP_MS
      return it
    }
    var isLate = it.z > far + 0.01 || it.z <= 0
    var goal = speed / STEP_MS * (state === HIT ? 2.5 : isLate ? HURRY : 1)
    it.fast += (goal - it.fast) * (1 - Math.exp(-ms / 50))
    var z = Math.max(it.z - it.fast * ms, far > 0 && state !== HIT ? far : PASSED)
    if (state !== HIT && z < 0.3 && !isReady(kind, block)) z = Math.max(z, Math.min(it.z, WAITS + (it.z - WAITS) * Math.exp(-ms / 130)))
    it.z = z
    if (state === HIT && z <= 0 && !it.hit) {
      it.hit = true
      seen.hitAt = at
      seen.hit = kind
      shown.jump = null
      shown.high = 0
      sound('bonk')
    }
    return it
  }

  // While everything stands still, what was near goes back. It slides there, and nobody sees it jump.
  function slideTo(n, due, at) {
    var was = seen.due[n]
    if (was === undefined) was = seen.due[n] = { due: due, at: at }
    was.due += (due - was.due) * (1 - Math.exp(-Math.max(0, at - was.at) / 160))
    was.at = at
    if (Math.abs(due - was.due) < 0.5) was.due = due
    return was.due
  }

  // leaves: from 0 to 1 while it goes away again. A log rolls back, a branch lifts, a barrel rolls off the pier.
  function drawThing(kind, block, z, age, leaves) {
    if (leaves >= 1) return
    var gone = still ? 0 : leaves * leaves
    if (kind === LOG) z += gone * 2
    var s = scaleAt(z)
    var y = downAt(s)
    var pop = still ? 1 : age < 9 ? 0.4 + 0.6 * Math.sin(age / 9 * Math.PI * 0.62) / Math.sin(Math.PI * 0.62) : 1
    var fade = z < -0.12 ? clamp(1 - (-0.12 - z) / 0.16, 0, 1) : 1
    if (fade <= 0) return
    var by = s * pop
    g.globalAlpha = fade * (still ? 1 - leaves : clamp((1 - leaves) * 3, 0, 1))
    var x = MIDDLE
    if (kind === BRANCH) {
      y -= gone * 420
      if (z < 0) y += z * 190 - z * z * 300 // Whoever ran under it is under it to the end.
    }
    if (kind === LOG && z < 0) y -= z * 260 // And whoever is over it, over it.
    if (kind === LOG) g.drawImage(pictures.log, x - 330 * by, y - 126 * by, 660 * by, 150 * by)
    if (kind === BRANCH) g.drawImage(pictures.branch, x - 360 * by, y - 316 * by, 720 * by, 330 * by)
    if (kind === BARREL) {
      g.save()
      g.translate(x + block * (158 + gone * 420) * s, y - 120 * by + gone * 60)
      g.rotate(block * gone * 2.6)
      g.drawImage(pictures.barrel, -152 * by, -146 * by, 304 * by, 292 * by)
      g.restore()
    }
    if (z > 0 && !leaves) {
      var r = Math.max(25, 46 * s) * pop
      g.save()
      if (kind === LOG) g.translate(x, y - 116 * by - r)
      if (kind === BRANCH) g.translate(x, y - 316 * by - r * 0.4)
      if (kind === BARREL) g.translate(x - block * 150 * s, y - 96 * s - r)
      drawSign(g, kind === LOG ? 'up' : kind === BRANCH ? 'down' : block > 0 ? 'left' : 'right', r)
      g.restore()
    }
    g.globalAlpha = 1
  }

  // The planks light up where it's good to be, all the way from the barrel to the feet, with arrows that run ahead.
  function drawFree(block, z, at) {
    var end = Math.max(0, z)
    var s1 = scaleAt(end)
    var s2 = scaleAt(-0.2)
    var way = -block
    g.globalAlpha = still ? 0.85 : 0.82 + 0.1 * Math.sin(at / 260)
    shape(g, [MIDDLE + way * 10 * s1, downAt(s1), MIDDLE + way * (HALF - 6) * s1, downAt(s1), MIDDLE + way * (HALF - 6) * s2, downAt(s2), MIDDLE + way * 10 * s2, downAt(s2)])
    g.fillStyle = '#7dffd2'
    g.fill()
    g.globalAlpha = 1
    g.lineWidth = 7
    g.strokeStyle = '#ffffff'
    g.stroke()
    g.fillStyle = '#ffffff'
    for (var i = 0; i < 6; i++) {
      var from = i * 0.32 + (still ? 0 : (at / 1400 % 1) * 0.32) - 0.12
      if (from + 0.2 > end) break
      var a = scaleAt(from)
      var b = scaleAt(from + 0.09)
      var c = scaleAt(from + 0.16)
      var x = way * (HALF / 2 + 2)
      shape(g, [MIDDLE + (x - 62) * a, downAt(a), MIDDLE + x * b, downAt(b), MIDDLE + (x + 62) * a, downAt(a),
        MIDDLE + (x + 62) * b, downAt(b), MIDDLE + x * c, downAt(c), MIDDLE + (x - 62) * b, downAt(b)])
      g.fill()
    }
  }

  // --- The figure ---

  function restPose() { return { side: 0, duck: 0, lean: 0, left: 0, right: 0, high: 0, there: 1, jump: null } }

  var AIR = 7 // jumpAge: over this it isn't a jump that has just begun.
  // hold: what was done in time, for as long as it takes to pass: { jump, duck, side }. The figure does it to the end,
  // also when whoever stands there is on their feet again. Only a jump ends a duck at once.
  function follow(body, at, hold) {
    var ms = lastAt === null ? 1000 : Math.min(100, at - lastAt)
    var quick = lastAt === null ? 1 : 1 - Math.exp(-ms / 34)
    var side = clamp(body[0] / 60, -1, 1)
    hold = hold || {}
    var isJump = seen.jumps !== null && seen.jumps !== body[5] && body[6] <= AIR
    seen.jumps = body[5]
    if (isJump && hold.duck) {
      hold.duck.free = true
      hold.duck = null
    }
    if (hold.side) side = hold.side * Math.max(0.85, side * hold.side)
    // Only a duck that counts gets the head under the branch. Half down it's still in the way.
    var duck = hold.duck || body[1] >= 60 ? 1 : clamp((body[1] - 12) / 48, 0, 1) * 0.45
    aside = body[0]
    shown.side += (side - shown.side) * quick
    shown.duck += (duck - shown.duck) * quick
    shown.lean += (body[2] / 100 - shown.lean) * quick
    shown.left += (body[3] / 100 - shown.left) * quick
    shown.right += (body[4] / 100 - shown.right) * quick
    shown.there += ((body[7] ? 1 : 0) - shown.there) * quick * 0.4
    // How far they are in a jump, from 0 to 1.
    if (shown.jump !== null) {
      // At the top it goes on slower and slower until what they jumped over is gone.
      if (hold.jump && shown.jump >= 0.4) shown.jump += Math.max(0, 0.6 - shown.jump) * (1 - Math.exp(-ms / 300))
      else shown.jump += ms / JUMP_MS * (hold.duck ? 2 : hold.jump && hold.jump < 0.25 ? 1.6 : 1)
      if (shown.jump >= 1) shown.jump = null
    }
    if (isJump || (hold.jump && !hold.duck && shown.jump === null && hold.jump < 0.35)) {
      if (shown.jump === null) shown.jump = 0
      else if (shown.jump > 0.5) shown.jump = 1 - shown.jump // Up again from where they are.
      seen.hitAt = null // Up again already.
      effects.push({ kind: 'puff', at: at, x: shown.side })
      sound('hop')
    }
    shown.high = shown.jump === null ? 0 : 4 * shown.jump * (1 - shown.jump)
    lastAt = at
  }

  function drawShadow(x, y, size) {
    var s = size * (1 - shown.high * 0.4)
    oval(g, x, y, 66 * s, 15 * s)
    g.fillStyle = 'rgba(60,34,8,0.34)'
    g.fill()
  }

  function drawMe(options) {
    var size = options.size
    var up = shown.high
    var pose = {
      duck: up > 0 ? 0 : shown.duck,
      lean: shown.lean,
      left: shown.left,
      right: shown.right,
      stride: up > 0 || options.stride === undefined ? null : options.stride,
      air: up > 0,
      face: options.face || 'back',
      nod: options.nod || 0
    }
    if (options.cheer) pose.left = pose.right = 0.95
    if (up > 0) pose.left = pose.right = Math.max(0.66, pose.left, pose.right)
    var y = options.y - up * JUMP_HIGH * size
    drawShadow(options.x, options.y + 2, size)
    // Half there: painted whole beside the picture first, or one would look through it at its own bones.
    if (options.there !== undefined && options.there < 0.97) {
      var c = ghost.getContext('2d')
      c.clearRect(0, 0, ghost.width, ghost.height)
      c.save()
      c.translate(ghost.width / 2, ghost.height - 24)
      c.scale(size, size)
      drawBuddy(c, slot, pose)
      c.restore()
      g.globalAlpha = options.there
      g.drawImage(ghost, options.x - ghost.width / 2, y - ghost.height + 24)
      g.globalAlpha = 1
      return
    }
    g.save()
    g.translate(options.x, y)
    g.scale(size, size)
    if (options.turn) {
      g.translate(0, -90)
      g.rotate(options.turn)
      g.translate(0, 90)
    }
    if (up > 0) g.scale(1 - 0.06 * up, 1 + 0.08 * up)
    drawBuddy(g, slot, pose)
    g.restore()
  }

  // Each kind has its own accident. t from 0 to 1.
  function drawHit(kind, t, x, stride) {
    var ms = t * TUMBLE_MS
    var dizzy = { x: x, y: PLANE, size: 1, face: 'dizzy' }
    if (kind === LOG) {
      // Head over heels, sits there, and up again.
      var roll = clamp(ms / 560, 0, 1)
      if (!still) {
        dizzy.turn = roll * Math.PI * 2
        dizzy.y = PLANE - Math.sin(roll * Math.PI) * 46
      }
      dizzy.duck = ms < 900 ? 0.9 : 0
      drawMe(dizzy)
    } else if (kind === BRANCH) {
      dizzy.duck = ms < 240 ? 0.7 : 0.15
      dizzy.nod = still ? 0 : Math.sin(ms / 70) * 0.12
      dizzy.stride = stride
      drawMe(dizzy)
      var drop = clamp((ms - 850) / 300, 0, 1)
      g.save()
      g.translate(x + drop * 120, PLANE - 190 + drop * drop * 190)
      g.rotate(drop * 1.6 + (still ? 0 : Math.sin(ms / 70) * 0.1))
      g.drawImage(pictures.wig, -100, -62, 200, 130)
      g.restore()
    } else {
      // Runs on inside the barrel, only the head and the feet look out. Then it goes pop.
      var wobble = still ? 0 : Math.sin(ms / 60) * 0.09
      if (ms < 880) {
        dizzy.face = 'wow'
        dizzy.nod = -wobble
        dizzy.stride = stride
        drawMe(dizzy)
        g.save()
        g.translate(x, PLANE - 6)
        g.rotate(wobble)
        g.drawImage(pictures.worn, -88, -132, 176, 126)
        g.restore()
      } else {
        dizzy.face = 'happy'
        drawMe(dizzy)
        var fly = (ms - 880) / 270
        g.globalAlpha = clamp(1 - fly, 0, 1)
        for (var side = -1; side <= 1; side += 2) {
          g.save()
          g.translate(x + side * (50 + fly * 150), PLANE - 70 - Math.sin(fly * 2.4) * 80)
          g.rotate(side * fly * 2)
          g.drawImage(pictures.worn, side < 0 ? 0 : 135, 0, 135, 194, -40, -60, 80, 120)
          g.restore()
        }
        g.globalAlpha = 1
      }
    }
    if (ms < 950) {
      for (var i = 0; i < 3; i++) {
        var a = i * Math.PI * 2 / 3 + (still ? 0 : ms / 190)
        g.drawImage(pictures.smallStar, x + Math.cos(a + 0.5) * 86 - 19, PLANE - (kind === LOG ? 160 : 244) + Math.sin(a + 0.5) * 20 - 19, 38, 38)
      }
    }
  }

  function drawEffects(at) {
    for (var i = effects.length - 1; i >= 0; i--) {
      var it = effects[i]
      var t = (at - it.at) / (it.kind === 'star' ? 620 : it.kind === 'row' ? 1300 : 380)
      if (t >= 1) { effects.splice(i, 1); continue }
      if (it.kind === 'puff') {
        if (still) continue
        g.globalAlpha = 0.85 * (1 - t)
        for (var side = -1; side <= 1; side += 2) {
          dot(g, MIDDLE + it.x * LANE + side * (30 + t * 62), PLANE - 4 - t * 16, 17 * (1 - t * 0.5), '#ffffff')
          dot(g, MIDDLE + it.x * LANE + side * (16 + t * 34), PLANE + 2 - t * 8, 11 * (1 - t * 0.5), '#ffffff')
        }
        g.globalAlpha = 1
      } else if (it.kind === 'row') {
        g.globalAlpha = clamp((1 - t) * 4, 0, 1)
        write(it.n + ' in a row!', 196, 132, 54, '#ffd13b', null, still ? 1 : 1 + 0.3 * Math.max(0, 1 - t * 8))
        g.globalAlpha = 1
      } else {
        // The star goes to where they're counted.
        var ease = still ? 1 : t * t * (3 - 2 * t)
        var size = 66 - 14 * ease
        g.drawImage(pictures.star, mix(MIDDLE + it.x * LANE, 62, ease) - size / 2, mix(PLANE - 250, 50, ease) - size / 2, size, size)
      }
    }
  }

  // --- The run ---

  function drawRun(from, to, mixed, newest, at) {
    var head = to[1]
    var clock = mix(from[1][0], head[0], mixed)
    var speed = FAR / view.sight
    var way = clock * speed
    var body = newest[2]
    var fresh = newest[1]
    var things = to[3]
    var i
    g.drawImage(sky, 0, 0)
    drawWater(way)
    drawFriends(way)
    drawPier(way)

    var list = []
    var hold = { jump: 0, duck: null, side: 0 }
    for (i = 0; i < things.length; i += 6) {
      var kind = things[i + 1]
      var state = things[i + 4]
      var due = slideTo(things[i], things[i + 3], at)
      var far = (due - clock) * speed
      var placed = move(things.slice(i, i + 6), far, speed, head[0], at)
      placed.age = Math.max(placed.age, view.sight - (due - clock)) // What goes back stays in sight.
      var leaves = placed.left === null ? 0 : clamp((at - placed.left) / LEAVE_MS, 0, 1)
      list.push({ n: things[i], kind: kind, block: things[i + 2], state: state, z: placed.z, far: far, age: placed.age, placed: placed, leaves: leaves })
      if ((state !== CLEARED && state !== COUNTED) || placed.left !== null || placed.z <= PASSED) continue
      if (kind === LOG) hold.jump = Math.max(placed.z, 0.001)
      if (kind === BRANCH && !placed.free) hold.duck = placed
      if (kind === BARREL) hold.side = -things[i + 2]
    }
    follow(body, at, hold)
    list.sort(function (a, b) { return b.z - a.z })
    for (i = 0; i < list.length; i++) if (list[i].kind === BARREL && list[i].z >= 0 && list[i].state !== HIT && !list[i].leaves) drawFree(list[i].block, list[i].z, at)
    drawPosts(way)
    var goal = (view.goal - clock) * speed
    if (goal > 0 && goal < FAR * 1.4) drawGoal(goal)
    // What goes away does so behind the figure, also a branch that has just been let go by a jump.
    for (i = 0; i < list.length; i++) list[i].isBehind = list[i].z > 0 || list[i].placed.left !== null || list[i].placed.free
    for (i = 0; i < list.length; i++) if (list[i].isBehind) drawThing(list[i].kind, list[i].block, list[i].z, list[i].age, list[i].leaves)

    var x = MIDDLE + shown.side * LANE
    var stride = clock * 0.5
    var hurt = seen.hitAt === null ? 1 : (at - seen.hitAt) / TUMBLE_MS
    if (hurt < 1 && shown.high === 0) drawHit(seen.hit, hurt, x, stride)
    else if (fresh[1]) drawMe({ x: x, y: PLANE, size: 1, face: 'happy', there: 0.35 + 0.65 * shown.there })
    else if (goal < 0) drawMe({ x: x, y: PLANE, size: 1, stride: stride, face: 'happy', cheer: true })
    else drawMe({ x: x, y: PLANE, size: 1, stride: stride, there: 0.5 + 0.5 * shown.there })

    for (i = 0; i < list.length; i++) if (!list[i].isBehind && list[i].state !== HIT) drawThing(list[i].kind, list[i].block, list[i].z, list[i].age, 0)
    if (goal <= 0) {
      drawGoal(goal)
      drawConfetti((clock - view.goal) / 60)
    }
    drawEffects(at)
    if (demo) return
    if (nameOf(view.up)) fit(nameOf(view.up), x, 518, 34, 260, '#ffffff') // It runs along with them.
    if (fresh[8]) drawPractice(list, fresh[8])
    else drawTop(clock, fresh)
    if (fresh[1]) { /* One thing to read at a time. */ }
    else if (clock < 0) drawCount(clock)
    else if (clock < 24) write('Go!', MIDDLE, 156, 120, '#ffd13b')
    var mirror = newest[4] || []
    if (fresh[1]) drawStop(fresh[1], mirror, at)
    else drawCorner(mirror, fresh[7], at, clock < 0)
  }

  // The first ones don't count yet. So there's no number, but what to do, and that this is for practice.
  var PARTS = { 1: 2, 2: 3, 3: 4 } // Which of the MOVES an obstacle asks for.
  function drawPractice(list, until) {
    g.drawImage(pictures.practice, 22, 18)
    var next = null
    // The word for one that has passed makes room for the next one soon.
    for (var i = 0; i < list.length; i++) if (list[i].n <= until && list[i].state !== LET_GO && (list[i].z > PASSED || list[i].far > -0.6)) next = list[i]
    if (!next) return
    var isDone = next.state === COUNTED || next.state === CREDITED
    fit(isDone ? 'Yes!' : moveWords(PARTS[next.kind]), 494, 56, 84, 540, isDone ? '#5ff0c5' : '#ffffff')
  }

  function drawGoal(z) {
    var s = scaleAt(z)
    if (s > 1.5 || s <= 0) return
    g.globalAlpha = z < 0 ? clamp(1 + z / 0.3, 0, 1) : 1
    g.drawImage(pictures.goal, MIDDLE - 360 * s, downAt(s) - 410 * s, 720 * s, 420 * s)
    g.globalAlpha = 1
  }

  var PAPER = ['#ff6f91', '#ffd13b', '#7dffd2', '#8560f7', '#ffffff']
  function drawConfetti(t) {
    if (still || t >= 1) return
    for (var i = 0; i < 34; i++) {
      var x = (i * 173 % 97) / 97 * WIDTH + Math.sin(t * 5 + i) * 26
      var y = -40 + t * (380 + (i * 61) % 260) + (i * 37) % 90 - 60
      g.fillStyle = PAPER[i % PAPER.length]
      g.fillRect(x, y, 14, 6 + 9 * Math.abs(Math.sin(t * 9 + i)))
    }
  }

  // How many so far, and how far it still is.
  function drawTop(clock, head) {
    g.drawImage(pictures.star, 26, 14, 72, 72)
    write(String(head[2]), 104, 52, 60, '#ffffff', 'left')
    var x = 330
    var wide = 300
    var done = clamp(clock / view.goal, 0, 1)
    g.lineCap = 'round'
    g.lineWidth = 20
    g.strokeStyle = INK
    g.beginPath()
    g.moveTo(x, 44)
    g.lineTo(x + wide, 44)
    g.stroke()
    g.lineWidth = 10
    g.strokeStyle = '#ffffff'
    g.stroke()
    if (done > 0) {
      g.strokeStyle = PAINTS[slot].colour
      g.beginPath()
      g.moveTo(x, 44)
      g.lineTo(x + wide * done, 44)
      g.stroke()
    }
    g.drawImage(pictures.flag, x + wide - 8, 4, 48, 52)
    g.drawImage(buddyOf(slot).heads.happy, x + wide * done - 32, 13, 64, 60)
  }

  function drawCount(clock) {
    var n = Math.ceil(-clock / 30)
    var t = 1 - (-clock / 30 - (n - 1))
    write(String(n), MIDDLE, 156, 128, '#ffd13b', null, still ? 1 : 1 + 0.35 * Math.max(0, 1 - t * 5))
  }

  // --- The mirror: what the camera sees, the way a mirror shows it ---

  var MINT = '#6fffd0'
  var AMBER = '#ffb84d'
  var RED = '#ff7a6b'
  var SLOW = 9
  var SWITCHING = 11 // Only here: the phone goes from one camera to the other, and says nothing for a few seconds.
  var TURNED = 10
  var EDGE = 12
  // Between which joints there's a line. Their order is in rules.mjs: nose, shoulders, elbows, wrists, hips, knees, ankles.
  var BONES = [1, 2, 1, 3, 3, 5, 2, 4, 4, 6, 1, 7, 2, 8, 7, 8, 7, 9, 9, 11, 8, 10, 10, 12]
  // Where somebody could stand, while nobody does.
  var NOBODY_YET = [50, 20, 59, 33, 41, 33, 64, 45, 36, 45, 65, 57, 35, 57, 56, 58, 44, 58, 56, 75, 44, 75, 56, 91, 44, 91]

  // The most room there is for an upright picture and for a lying one. `large` is the first thing they see, `beside` is
  // next to the words while everything stands still, and `corner` is above the water, where nothing ever comes.
  var PLACES = {
    large: { upright: [60, 40, 345, 460], lying: [40, 97, 460, 345] },
    beside: { upright: [56, 112, 240, 320], lying: [48, 152, 320, 240] },
    corner: { upright: [812, 16, 132, 176], lying: [792, 16, 152, 114] }
  }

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
    var wait = mine.askedAt + (seen.told === 'run' ? 150 : 100) - now()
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

  function newGlass() { return { wide: 75, at: -Infinity, joints: null, middle: null, floor: 93 } }

  function boxOf(place) {
    var most = PLACES[place][glass.wide > 100 ? 'lying' : 'upright']
    var wide = Math.min(most[2], most[3] * glass.wide / 100)
    var high = wide * 100 / glass.wide
    // In the corner it stays at the edge and the top, and everywhere else in the middle of its place.
    return place === 'corner'
      ? [most[0] + most[2] - wide, most[1], wide, high]
      : [most[0] + (most[2] - wide) / 2, most[1] + (most[3] - high) / 2, wide, high]
  }

  // The joints are whole numbers, and without a moment of smoothing they'd tremble.
  function takeOutline(mirror, at) {
    var passed = at - glass.at
    var before = passed > 400 ? null : glass.joints
    if (mirror.length > 0) glass.wide = mirror[0]
    glass.joints = mirror.length > 1 ? [] : null
    for (var i = 1; i < mirror.length; i += 2) {
      if (mirror[i] < 0) {
        glass.joints.push(-1, -1)
        continue
      }
      var quick = before && before[i - 1] >= 0 ? 1 - Math.exp(-passed / 45) : 1
      var x = 100 - mirror[i] // As in a mirror: who steps to their right sees themselves go the same way.
      var y = mirror[i + 1]
      glass.joints.push(quick < 1 ? mix(before[i - 1], x, quick) : x, quick < 1 ? mix(before[i], y, quick) : y)
    }
    glass.at = at
    findMiddle(1 - Math.exp(-Math.min(400, passed) / 600))
  }

  // Where the middle is, on the floor under whoever stands there. It's the middle of the picture. Somebody who sits has
  // theirs where they sat when the game said hello, and that's as far from their shoulders as the camera says.
  function findMiddle(quick) {
    var j = glass.joints
    var feet = j && Math.max(j[23], j[25])
    if (feet > 0) glass.floor = mix(glass.floor, clamp(feet, 50, 95), quick)
    if (!sitting()) glass.middle = 50
    else if (j && j[2] >= 0 && j[4] >= 0 && Math.abs(aside) < 100) {
      var middle = (j[2] + j[4]) / 2 - aside / 100 * 1.15 * Math.abs(j[2] - j[4])
      glass.middle = glass.middle === null ? middle : mix(glass.middle, middle, quick)
    }
  }

  // Quiet: a ring on the floor and a little light over it. Marigold when they should come back to it.
  function drawMiddle(box, isAsked) {
    if (glass.middle === null) return
    var x = box[0] + box[2] * clamp(glass.middle, 0, 100) / 100
    var y = box[1] + box[3] * (sitting() ? 93 : glass.floor) / 100
    var r = box[3] * 0.13
    g.fillStyle = isAsked ? 'rgba(255,210,63,0.3)' : 'rgba(255,255,255,0.13)'
    g.fillRect(x - r, box[1], r * 2, y - box[1])
    oval(g, x, y, r, r * 0.3)
    g.fill()
    g.lineWidth = Math.max(2, box[3] * 0.012)
    g.strokeStyle = isAsked ? '#ffd23f' : 'rgba(255,255,255,0.85)'
    g.stroke()
  }

  // Which way the middle is on the TV, for somebody who's asked to go there. The mirror and the figure go the same way
  // as they do, so whoever is too far to the right on the TV goes to the left there.
  function wayBack() { return Math.abs(aside) > 5 ? (aside > 0 ? 'left' : 'right') : null }

  function rounded(c, x, y, wide, high, r) {
    c.beginPath()
    c.moveTo(x + r, y)
    c.arc(x + wide - r, y + r, r, -Math.PI / 2, 0)
    c.arc(x + wide - r, y + high - r, r, 0, Math.PI / 2)
    c.arc(x + r, y + high - r, r, Math.PI / 2, Math.PI)
    c.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5)
    c.closePath()
  }

  function outline(joints, box, width, colour, dots) {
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
  function toneOf(sign) { return sign === 0 || sign === 6 ? MINT : sign === 4 || sign === SLOW ? RED : AMBER }

  // `sign` is what it says about the picture. `marks` when it shows the middle too. Returns where the mirror is.
  function drawMirror(mirror, sign, place, at, marks) {
    takeOutline(mirror, at)
    var picture = pictureNow()
    // The numbers have the exact shape. Without any, the picture is upright or lying like the one it was made from.
    if (picture && mirror.length === 0 && (picture.width > picture.height) !== (glass.wide > 100)) glass.wide = picture.width > picture.height ? 133 : 75
    var box = boxOf(place)
    var x = box[0]
    var y = box[1]
    var wide = box[2]
    var high = box[3]
    var unit = Math.min(wide, high) / 345 // 1 when it's large.
    var line = Math.max(2.5, 6 * unit)
    g.save()
    rounded(g, x, y, wide, high, 6 + 10 * unit)
    g.fillStyle = '#13242f'
    g.fill()
    g.clip()
    painted = picture ? box : null
    if (picture) drawPicture(g, picture, x, y, wide, high)
    if (marks) drawMiddle(box, sign === 3)
    if (glass.joints) outline(glass.joints, box, line, MINT, true)
    else if (picture) { /* It shows best itself what's wrong. */ }
    else if (sign === SLOW) noWaves(x + wide / 2, y + high * 0.48, wide * 0.24)
    else if (sign === 5) lamp(x + wide / 2, y + high / 2, wide * 0.26)
    else outline(sitting() ? NOBODY_YET.slice(0, 18).concat([-1, -1, -1, -1, -1, -1, -1, -1]) : NOBODY_YET, box, line, 'rgba(143,163,176,0.4)', false)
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
    g.strokeStyle = mirror.length === 0 && sign === 0 ? '#5b7a88' : toneOf(sign)
    g.stroke()
    return box
  }

  var SHORT = { 1: 'Step back', 2: 'Come nearer', 3: 'To the middle', 4: 'Can\u2019t see you', 5: 'Too dark', 7: 'Step back', 8: 'Step back', 9: 'Slow phone', 10: 'Face the phone', 11: 'One moment' }

  // The small one, and its line: that the camera is on, or the short warning.
  function drawCorner(mirror, sign, at, marks) {
    if (!view.camera) return
    sign = trueSign(sign)
    var box = drawMirror(mirror, sign, 'corner', at, marks)
    if (sign === EDGE) sign = 0 // Its frame says enough: in a run nobody is sent anywhere.
    var way = sign === 3 ? wayBack() : null
    var text = (sitting() && ARMS_SHORT[sign]) || SHORT[sign] || 'Camera on'
    var wide = Math.max(132, Math.round(box[2]))
    var key = 'label' + text + toneOf(sign) + wide + way
    if (!wordCache[key]) {
      wordCache[key] = drawn(wide * 2, 56, function (c) {
        c.scale(2, 2)
        c.fillStyle = 'rgba(8,19,28,0.86)'
        rounded(c, 0, 0, wide, 28, 9)
        c.fill()
        var font = 19
        var room = way ? wide - 34 : sign ? wide - 10 : wide - 32
        var to = way === 'left' ? -1 : 1
        do c.font = '700 ' + font + 'px "Helvetica Neue", Helvetica, Arial, sans-serif'
        while (c.measureText(text).width > room && --font > 12)
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillStyle = sign ? toneOf(sign) : '#ffffff'
        c.fillText(text, wide / 2 + (way ? -to * 9 : sign ? 0 : 8), 15)
        if (way) {
          shape(c, [wide / 2 + to * (wide / 2 - 6), 14, wide / 2 + to * (wide / 2 - 18), 6, wide / 2 + to * (wide / 2 - 18), 22])
          c.fill()
        }
        if (!sign) dot(c, wide / 2 - 51, 14, 5.5, MINT)
      })
    }
    g.drawImage(wordCache[key], box[0] + box[2] - wide, box[1] + box[3] + 3, wide, 28)
  }

  // --- One big thing to do at a time ---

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
  var ARMS_STILL_NOBODY = [ASKS[4][0], 'Your arms and head have', 'to be in the picture.'].concat(LIGHT)
  var ARMS_SHORT = { 1: 'Move back', 7: 'Move back', 8: 'Move back' }

  // "Arms and leaning": whoever plays sits, or stands without a jump. So the TV shows and says it that way.
  function sitting() { return view.moves === 'arms' }

  function asksFor(sign) {
    if (sign === 4 && nobodySince !== null && now() - nobodySince >= NOBODY_LONG) return sitting() ? ARMS_STILL_NOBODY : STILL_NOBODY
    return ASKS[sign] || ASKS[SLOW]
  }

  // The words, from `x` to the edge, in the middle of `y`. Without an `x` they stand in the middle of the picture.
  function writeAsk(sign, x, y, size) {
    var ask = asksFor(sign)
    var big = [].concat((sitting() && ARMS_SHORT[sign]) || ask[0])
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
    return isSo && (sign === 4 || sign === SLOW) ? SWITCHING : sign
  }

  // Everything stands still, and the mirror is larger, beside the words.
  function drawStop(sign, mirror, at) {
    sign = trueSign(sign)
    g.fillStyle = 'rgba(8,19,28,0.8)'
    g.fillRect(0, 92, WIDTH, 360)
    if (!view.camera) return writeAsk(sign, null, 272, 84)
    var box = drawMirror(mirror, sign, 'beside', at, sign === 3)
    var x = box[0] + box[2] + 44
    writeAsk(sign, x, sign === 3 ? 212 : 272, 80)
    if (sign === 3) drawWay(x + 150, 340, 62, at)
  }

  // The arrow to the middle, and it goes there a little itself.
  function drawWay(x, y, r, at) {
    var way = wayBack()
    if (!way) return
    g.save()
    g.translate(x + (still ? 0 : (way === 'left' ? -1 : 1) * r * 0.3 * Math.sin(at / 260)), y)
    drawSign(g, way, r)
    g.restore()
  }

  function bubble(paint, x, y) {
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

  // The same figure, small, shows what to do, for whoever can't read.
  function showAsk(c, sign, at) {
    var t = still ? 0.5 : (at % 1600) / 1600
    var go = t < 0.7 ? t / 0.7 : 1
    var ease = go * go * (3 - 2 * go)
    c.save()
    if (sign === 1 || sign === 7 || sign === 8) { c.translate(0, mix(78, 44, ease)); c.scale(mix(0.72, 0.4, ease), mix(0.72, 0.4, ease)) }
    else if (sign === 2) { c.translate(0, mix(36, 74, ease)); c.scale(mix(0.34, 0.68, ease), mix(0.34, 0.68, ease)) }
    else { c.translate(sign === TURNED ? 0 : mix(wayBack() === 'left' ? 44 : -44, 0, ease), 62); c.scale(0.5, 0.5) }
    // Turned away, and then facing whoever looks.
    var away = sign === TURNED && !still && t < 0.4
    drawBuddy(c, slot, { face: away ? 'back' : 'happy', sits: sitting(), stride: sign !== TURNED && !sitting() && t < 0.7 && !still ? at / 90 : null })
    c.restore()
  }

  function showMove(c, part, at) {
    var t = still ? 0.45 : (at % 1500) / 1500
    var pose = { face: 'back', stride: null, sits: sitting() }
    var x = 0
    var y = 70
    if (pose.sits && part === 2) pose.left = pose.right = clamp(1.4 * Math.sin(t * Math.PI), 0, 1)
    else if (part === 2) {
      var up = t > 0.2 && t < 0.65 ? 4 * ((t - 0.2) / 0.45) * (1 - (t - 0.2) / 0.45) : 0
      pose.air = up > 0
      pose.duck = t < 0.2 ? t * 2 : 0
      pose.left = pose.right = up > 0 ? 0.7 : 0
      y -= up * 44
    } else if (part === 3) pose.duck = t < 0.15 ? t / 0.15 : t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.15)
    else if (pose.sits) {
      pose.lean = Math.sin(t * Math.PI * 2)
      pose.left = pose.right = 0.12
    } else x = Math.sin(t * Math.PI * 2) * 42
    c.save()
    c.translate(x, y)
    c.scale(0.56, 0.56)
    drawBuddy(c, slot, pose)
    c.restore()
  }

  // --- Getting to know each other ---

  var MOVES = { 2: 'Jump!', 3: 'Duck!', 4: 'Step to the side!' }
  var ARMS_MOVES = { 2: 'Both arms up!', 3: 'Bow down!', 4: 'Lean to the side!' }
  function moveWords(part) { return (sitting() ? ARMS_MOVES : MOVES)[part] }

  // The first thing they see: themselves, large, and one thing to do, or that all is well.
  function drawPlace(head, mirror, at) {
    var sign = trueSign(head[3])
    g.clearRect(0, 0, WIDTH, HEIGHT) // The page behind it is dark and quiet.
    var box = drawMirror(mirror, sign, 'large', at, true)
    var x = box[0] + box[2] + 48
    var room = WIDTH - 24 - x
    if (sign) {
      var shows = [1, 2, 3, 7, 8, TURNED].indexOf(sign) >= 0 // For these the little one can show what to do.
      writeAsk(sign, x, shows ? 170 : 262, 72)
      if (shows) bubble(function (c) { showAsk(c, sign, at) }, x + 96, 384)
      if (sign === 3) drawWay(x + 280, 384, 56, at)
      return
    }
    // Not a word from the phone yet.
    if (head[0] === 0 && mirror.length === 0) return fit('One moment', x, 262, 64, room, '#ffffff', 'left')
    fit(nameOf(view.up) ? 'I see you, ' + nameOf(view.up) + '!' : 'I see you!', x, 112, 76, room, '#ffffff', 'left')
    // Each of them is only ticked when it's so. Feet behind a table don't hold anybody up, but they aren't seen either.
    var checks = [
      [[2, 3, 7, 8].indexOf(head[4]) >= 0 ? ASKS[head[4]][1] || ASKS[head[4]][0] : '', sitting() ? 'Your arms and head' : 'Your whole body'],
      ['', 'Enough light'],
      [head[5] && now() - turnedAt > 3500 ? 'Slow connection' : '', 'Good connection']
    ]
    for (var i = 0; i < checks.length; i++) {
      g.drawImage(checks[i][0] ? pictures.notQuite : pictures.good, x + 2, 200 + i * 70, 44, 44)
      fit(checks[i][0] || checks[i][1], x + 64, 222 + i * 70, 36, room - 64, '#ffffff', 'left')
    }
    if (head[0] === 1) fit('Starting\u2026', x, 452, 40, room, '#ffd23f', 'left')
  }

  function drawMeet(from, to, mixed, newest, at) {
    var head = newest[1]
    var part = head[0]
    var mirror = newest[4] || []
    var size = 1.25
    follow(newest[2], at)
    if (part < 2) return drawPlace(head, mirror, at)
    g.drawImage(sky, 0, 0)
    drawPier(0)
    drawPosts(0.3)
    if (part === 4 && !head[2]) {
      drawFree(1, 1.2, at)
      drawFree(-1, 1.2, at)
    }
    var x = MIDDLE + shown.side * LANE // So far, and no hand ever gets behind the mirror.
    var there = head[3] === 0 || newest[2][7]
    drawMe({ x: x, y: 508, size: size, face: 'back', there: there ? 0.3 + 0.7 * shown.there : 0.3 })
    drawEffects(at)
    if (head[3]) return drawStop(head[3], mirror, at)
    if (head[2]) {
      write('Yes!', 210, 116, 132, '#5ff0c5', null, still ? 1 : 1 + 0.3 * Math.max(0, 1 - head[2] / 5))
    } else {
      bubble(function (c) { showMove(c, part, at) }, 118, 132)
      g.save()
      g.translate(212, 60)
      drawSign(g, part === 2 ? 'up' : part === 3 ? 'down' : 'right', 34)
      g.restore()
      var words = moveWords(part)
      fit(words, 512, 92, 108, 520, '#ffffff') // Between the bubble and the mirror.
    }
    for (var i = 2; i <= 4; i++) {
      var on = i < part || (i === part && head[2])
      dot(g, 878, 216 + i * 46, 18, INK)
      dot(g, 878, 216 + i * 46, 13, on ? '#5ff0c5' : i === part ? '#ffffff' : '#6d8291')
    }
    drawCorner(mirror, head[4], at, true)
  }

  // Who runs now (`up`) or after them (`next`), when the house said who plays.
  function nameOf(ids) {
    var player = (view.players || []).filter(function (one) { return ids && one.id === ids[0] })[0]
    return player ? ctx.name(player) : ''
  }

  // --- A rest ---

  function drawRest(from, to, mixed, newest, at) {
    var head = newest[1]
    follow(newest[2], at)
    g.drawImage(sky, 0, 0)
    drawPier(0)
    drawPosts(0.3)
    g.drawImage(pictures.board, 34, 22)
    write(view.cleared === null ? '\u2013' : String(view.cleared), 300, 118, 150, '#ffffff')
    g.drawImage(pictures.star, 78, 66, 110, 110)
    if (view.line) write(view.line, 262, 226, view.line.length > 16 ? 38 : 46, '#ffd13b')
    var ran = nameOf(view.up)
    var next = nameOf(view.next)
    if (ran) fit(ran, 262, 286, 40, 400, '#5ff0c5')
    else if (view.best > view.cleared) write('Best run ' + view.best, 262, 286, 34, '#ffffff')
    var x = 648 + shown.side * 34 // Beside the board, and with both arms up still clear of the mirror.
    drawMe({ x: x, y: 500, size: 1.3, face: 'happy', there: newest[2][7] ? 1 : 0.4 })
    drawEffects(at)
    // The last rest leads to no other run, and whoever has both arms up is already on the way to the next one.
    var isAside = view.camera && head[3] === 3 && !view.last && head[1] === 0
    if (head[2] > 0) ring(262, 486, 24, 1 - head[2] / view.breath)
    if (isAside) {
      drawWay(76, 420, 44, at)
      write('To the middle', 306, 420, 50, '#ffd23f')
    } else if (head[2] > 0) {
      if (next) fit('Next: ' + next, 262, 424, 50, 440, '#ffd13b')
      else write(view.last ? 'What a pier party!' : 'Catch your breath', 262, 424, 44, '#ffffff')
    } else if (view.lost) {
      write('The camera is away', 262, 412, 44, '#ffffff')
      write('Look at your phones', 262, 470, 40, '#5ff0c5')
    } else if (view.camera) {
      bubble(function (c) {
        var up = still ? 1 : clamp(1.3 * Math.sin(at / 420) + 0.5, 0, 1)
        c.save()
        c.translate(0, 72)
        c.scale(0.52, 0.52)
        drawBuddy(c, slot, { face: 'happy', left: up, right: up, sits: sitting() })
        c.restore()
      }, 116, 430)
      if (head[1] > 0) ring(116, 430, 92, head[1] / 30)
      if (next) fit(next + ':', 364, 406, 48, 310, '#ffd13b')
      else write('Both arms up', 364, 406, 44, '#ffffff')
      write(next ? 'both arms up' : 'to run again', 364, 456, 44, '#ffffff')
    } else {
      write('Run again?', 262, 412, 56, '#ffffff')
      write('Tap your phone', 262, 470, 40, '#5ff0c5')
    }
    drawCorner(newest[4] || [], head[3], at, !view.last)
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

  function draw(from, to, mixed, newest) {
    var at = now()
    var fresh = newest || to
    if (to[0] === 1) drawMeet(from, to, mixed, fresh, at)
    if (to[0] === 2) drawRun(from, to, mixed, fresh, at)
    if (to[0] === 3) drawRest(from, to, mixed, fresh, at)
  }

  function scene() { if (isOther) reset() }

  function reset() {
    isOther = false
    shown = restPose()
    seen = { jumps: null, hit: 0, hitAt: null, states: {}, things: {}, due: {}, told: null, tick: null, clock: null }
    effects = []
    lastAt = null
  }

  // What has changed since the last frame makes the sounds. The same numbers twice say nothing twice.
  function frame(f) {
    var head = f[1]
    var calm = head[f[0] === 1 ? 4 : f[0] === 2 ? 7 : 3]
    if (calm !== 4) nobodySince = null
    else if (nobodySince === null) nobodySince = now()
    var told
    if (f[0] === 2) {
      if (seen.clock !== null && head[0] < seen.clock) reset() // It never goes back within a run.
      seen.clock = head[0]
    }
    if (f[0] === 1) told = head[3] ? 'sign' + head[3] : head[2] ? 'yes' + head[0] : 'part' + head[0]
    if (f[0] === 2) {
      told = head[1] ? 'still' : head[0] < 0 ? 'count' + Math.ceil(-head[0] / 30) : head[0] < view.goal ? 'run' : 'goal'
      var things = f[3]
      for (var i = 0; i < things.length; i += 6) {
        var n = things[i]
        // A page that has just opened has nothing to say about what was over before.
        var isDone = things[i + 4] === COUNTED || things[i + 4] === CREDITED
        if (seen.told === null && (isDone || things[i + 4] === LET_GO)) seen.states[n] = 'done'
        if (seen.states[n] === undefined) {
          seen.states[n] = 'coming'
          sound(['', 'log', 'branch', 'side'][things[i + 1]])
        }
        if (seen.states[n] === 'coming' && isDone) {
          seen.states[n] = 'done'
          var counts = n > (head[8] || 0) // The first ones are for practice: praise, and no star.
          if (counts) effects.push({ kind: 'star', at: now(), x: shown.side })
          var row = counts && head[3] > 0 && head[3] % 5 === 0
          if (row) effects.push({ kind: 'row', at: now(), n: head[3] })
          sound(row ? 'gold' : 'good')
        }
      }
    }
    if (f[0] === 3) told = head[2] > 0 ? 'breath' : 'ready'
    if (told !== seen.told) {
      // The 3-2-1 may have waited for them within one number.
      if (/^count/.test(told) && told !== seen.tick) {
        seen.tick = told
        sound('tick')
      }
      if (told === 'run' && seen.told === 'count1') sound('go')
      if (/^yes/.test(told) || told === 'part1') sound('good')
      if (/^part[234]/.test(told)) sound(['log', 'branch', 'side'][head[0] - 2])
      if (/^(sign|still)/.test(told)) sound('where')
      if (told === 'goal') sound('win')
      if (told === 'ready' && !view.last) sound('pop')
      seen.told = told
    }
  }

  function buildPictures() {
    pictures = {
      log: buildLog(), branch: buildBranch(), barrel: buildBarrel(), goal: buildFinish(),
      star: buildStar(96), smallStar: buildStar(40),
      good: buildCheck(true), notQuite: buildCheck(false)
    }
    buildFriends()
    pictures.practice = drawn(186, 66, function (c) {
      rounded(c, 5, 5, 176, 56, 28)
      inked(c, '#ffd13b', 6)
      c.font = '900 34px "Helvetica Neue", Helvetica, Arial, sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillStyle = INK
      c.fillText('Practice', 93, 35)
    })
    // What's left of the branch, on somebody's head.
    pictures.wig = drawn(200, 130, function (c) {
      for (var i = 0; i < 9; i++) {
        var t = i / 8 - 0.5
        c.save()
        c.translate(100 + t * 70, 34 + Math.abs(t) * 22)
        c.rotate(-t * 1.9)
        c.beginPath()
        c.moveTo(-14, 0)
        c.quadraticCurveTo(-15, 44, 0, 74 - Math.abs(t) * 10)
        c.quadraticCurveTo(15, 44, 14, 0)
        c.closePath()
        inked(c, i % 2 ? '#1c8a4c' : '#35b96a', 5)
        c.restore()
      }
      oval(c, 100, 32, 46, 18)
      inked(c, '#8edb6b', 6)
      dot(c, 92, 18, 17, INK)
      dot(c, 92, 18, 12, '#a8643a')
      dot(c, 88, 14, 3.5, '#e0a779')
    })
    pictures.glow = drawn(8, 64, function (c) {
      var light = c.createLinearGradient(0, 0, 0, 64)
      light.addColorStop(0, 'rgba(255,184,77,0)')
      light.addColorStop(1, 'rgba(255,184,77,0.95)')
      c.fillStyle = light
      c.fillRect(0, 0, 8, 64)
    })
    pictures.worn = drawn(270, 194, function (c) { c.drawImage(pictures.barrel, 0, 66, 270, 194, 0, 0, 270, 194) })
    pictures.flag = drawn(48, 52, function (c) {
      c.strokeStyle = INK
      c.lineWidth = 7
      c.lineCap = c.lineJoin = 'round'
      c.beginPath()
      c.moveTo(8, 48)
      c.lineTo(8, 6)
      c.stroke()
      shape(c, [8, 6, 42, 15, 8, 26])
      inked(c, '#ff6f91', 5)
    })
    pictures.board = drawn(460, 310, function (c) {
      c.fillStyle = 'rgba(8,19,28,0.8)'
      c.beginPath()
      c.moveTo(28, 0)
      c.arc(432, 28, 28, -Math.PI / 2, 0)
      c.arc(432, 282, 28, 0, Math.PI / 2)
      c.arc(28, 282, 28, Math.PI / 2, Math.PI)
      c.arc(28, 28, 28, Math.PI, Math.PI * 1.5)
      c.fill()
    })
  }

  // --- Before anybody runs: the three moves, and then how to set up the camera ---

  // A small run that plays by itself, in the game's own picture.
  var demo = null
  var DEMO_LONG = 300
  var DEMO = [[LOG, 0, 78, 2], [BRANCH, 0, 158, 3], [BARREL, 1, 238, 4]] // Kind, side, when, and which of the MOVES.
  function drawDemo() {
    var at = now()
    var clock = ((at - demo.from) / STEP_MS) % DEMO_LONG
    if (still) clock = DEMO[Math.floor(clock / 100)][2] - 6 // One picture for each move.
    if (clock < demo.clock) {
      reset()
      demo.from = at - clock * STEP_MS
    }
    demo.clock = clock
    var body = [0, 0, 0, 0, 0, clock > 66 ? 1 : 0, clock > 66 && clock < 74 ? 0 : 99, 1]
    if (clock > 138 && clock < 172) body[1] = 100
    if (clock > 205 && clock < 254) body = [-100, 0, -22, 25, 25, body[5], 99, 1]
    if (still && clock < 80) shown.jump = 0.5
    var things = []
    var part = null
    for (var i = 0; i < DEMO.length; i++) {
      var due = DEMO[i][2]
      if (due - clock <= view.sight && clock < due + 40) things.push(i + 1, DEMO[i][0], DEMO[i][1], due, COUNTED, due - 10)
      if (due - clock < 62 && due - clock > -20) part = DEMO[i][3]
    }
    var f = [2, [clock, 0, 0, 0, 0, 0, 0, 0], body, things, []]
    drawRun(f, f, 0, f, at)
    if (part === null) return
    var word = moveWords(part)
    write(word, MIDDLE, 66, word.length > 8 ? 78 : 104, '#ffffff')
    // The figure on the pier does what it always does. This is what makes it.
    if (sitting()) bubble(function (c) { showMove(c, part, at) }, 118, 132)
  }

  function runDemo() {
    loop = null
    if (!demo) return
    drawDemo()
    loop = requestAnimationFrame(runDemo)
  }

  function startDemo() {
    if (demo) return
    reset()
    demo = { from: now(), clock: 0 }
    runDemo()
  }

  function stopDemo() {
    demo = null
    if (loop !== null) cancelAnimationFrame(loop)
    loop = null
  }

  function drawDevice(c, x, y, wide, high, screen) {
    c.fillStyle = INK
    c.fillRect(x - wide / 2, y - high / 2, wide, high)
    c.lineJoin = 'round'
    c.lineWidth = 12
    c.strokeStyle = INK
    c.strokeRect(x - wide / 2, y - high / 2, wide, high)
    c.fillStyle = screen
    c.fillRect(x - wide / 2 + 3, y - high / 2 + 11, wide - 6, high - 22)
    dot(c, x, y - high / 2 + 3, 3.5, '#ffffff')
  }

  // Somewhere else they'd stand it up, and then the picture is too narrow for a step to the side.
  function drawLying(c, x, y, wide, high, screen) {
    c.save()
    c.translate(x, y)
    c.rotate(-Math.PI / 2)
    drawDevice(c, 0, 0, high, wide, screen)
    c.restore()
  }

  function cameraSign(c, x, y, size) {
    c.fillStyle = INK
    c.fillRect(x - size, y - size * 0.6, size * 1.4, size * 1.2)
    shape(c, [x + size * 0.45, y - size * 0.15, x + size, y - size * 0.55, x + size, y + size * 0.55, x + size * 0.45, y + size * 0.15])
    c.fill()
  }

  var CARDS = [
    ['Pick a phone or iPad', function (c) {
      drawLying(c, 238, 92, 176, 132, '#7dffd2')
      cameraSign(c, 238, 92, 32)
      drawLying(c, 104, 176, 146, 78, '#ffd13b')
      cameraSign(c, 104, 176, 21)
    }],
    ['Lay it on its side under the TV, screen facing you', function (c) {
      c.fillStyle = INK
      c.fillRect(48, 14, 264, 150)
      c.drawImage(sky, 0, 0, WIDTH, HEIGHT, 57, 23, 246, 132)
      shape(c, [168, 45, 192, 45, 250, 155, 110, 155])
      c.fillStyle = '#efc88d'
      c.fill()
      c.save()
      c.translate(180, 148)
      c.scale(0.4, 0.4)
      drawBuddy(c, slot, { face: 'back', left: 0.75, right: 0.75 })
      c.restore()
      c.fillStyle = '#b56a34'
      c.fillRect(20, 226, 320, 14)
      // It leans on something, and its screen looks at whoever looks at this.
      shape(c, [140, 226, 220, 226, 210, 178, 150, 178])
      c.fillStyle = '#8a4b22'
      c.fill()
      drawLying(c, 180, 200, 72, 40, '#7dffd2')
      c.lineWidth = 5
      c.lineCap = 'round'
      c.strokeStyle = '#ff5a5a'
      c.beginPath()
      c.moveTo(126, 202)
      c.lineTo(110, 205)
      c.moveTo(234, 202)
      c.lineTo(250, 205)
      c.moveTo(130, 178)
      c.lineTo(117, 169)
      c.moveTo(230, 178)
      c.lineTo(243, 169)
      c.stroke()
    }],
    [function () { return sitting() ? 'Sit down in front of it' : 'Step back' }, function (c) {
      c.fillStyle = '#e2b372'
      c.fillRect(0, 214, 360, 26)
      // From the side: the device's eye sees all of whoever stands there.
      shape(c, [52, 176, 336, 6, 336, 222])
      c.fillStyle = 'rgba(125,255,210,0.75)'
      c.fill()
      c.save()
      c.translate(44, 180)
      c.rotate(-0.14)
      c.fillStyle = INK
      c.fillRect(-8, -26, 16, 60)
      c.restore()
      c.save()
      c.translate(262, 212)
      c.scale(0.72, 0.72)
      drawBuddy(c, slot, { face: 'happy', left: 0.95, right: 0.2, sits: sitting() })
      c.restore()
      shape(c, [92, 156, 150, 156, 150, 136, 192, 170, 150, 204, 150, 184, 92, 184])
      inked(c, '#ffd13b', 8)
    }]
  ]

  var reel // Where the picture is drawn while the camera is getting ready.
  function showHouse(picture) {
    var key = ctx.house.keyOf(view, picture)
    if (coverKey !== key) {
      coverKey = key
      while (cover.firstChild) cover.removeChild(cover.firstChild)
      cover.className = 'pier-cover'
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
    var key = [slot, view.soon, view.off, view.moves, code && (code.key || code.letters), Boolean(picture), lying].join()
    if (coverKey === key) {
      if (picture) drawPicture(reel, picture, 0, 0, reel.canvas.width, reel.canvas.height)
      return
    }
    coverKey = key
    while (cover.firstChild) cover.removeChild(cover.firstChild)
    cover.className = 'pier-cover' + (view.soon ? ' is-soon' : code ? ' has-code' : '') + (picture ? ' has-film' : '')
    var title = ctx.el('div', 'pier-title', view.soon ? 'Getting the camera ready' : view.off ? 'The camera is off' : sitting() ? 'Play from your chair' : 'Play with your whole body')
    if (view.soon) {
      for (var d = 0; d < 3; d++) title.appendChild(ctx.el('span', 'pier-dot', '.'))
    }
    cover.appendChild(title)
    var row = ctx.el('div', 'pier-cards')
    reel = null
    if (picture) {
      var frame = ctx.el('div', 'pier-film' + (lying ? ' is-lying' : ''))
      frame.appendChild(drawn(picture.width, picture.height, function (c) { reel = c }))
      drawPicture(reel, picture, 0, 0, picture.width, picture.height)
      row.appendChild(frame)
    }
    // The device is chosen now, and still in their hand.
    for (var i = picture ? 1 : 0; i < CARDS.length; i++) {
      var card = ctx.el('div', 'pier-card' + (view.soon && i > 0 ? ' is-now' : ''))
      var drawing = drawn(720, 480, function (c) {
        c.scale(2, 2)
        CARDS[i][1](c)
      })
      drawing.className = 'pier-picture'
      drawing.setAttribute('aria-hidden', 'true')
      card.appendChild(drawing)
      var line = ctx.el('div', 'pier-line')
      if (!picture) line.appendChild(ctx.el('span', 'pier-number', String(i + 1)))
      line.appendChild(ctx.el('span', 'pier-words', typeof CARDS[i][0] === 'string' ? CARDS[i][0] : CARDS[i][0]()))
      card.appendChild(line)
      row.appendChild(card)
    }
    if (code) {
      var join = ctx.el('div', 'pier-card pier-code')
      join.appendChild(ctx.el('div', 'pier-ask', code.key ? 'With that phone or iPad' : 'Another phone or iPad?'))
      join.appendChild(ctx.el('div', 'pier-scan', 'Scan this'))
      join.appendChild(code.picture)
      var letters = ctx.el('div', 'pier-ask', code.key ? 'Hafa TV remembers it' : 'or type ')
      if (!code.key) letters.appendChild(ctx.el('span', 'pier-letters', code.letters))
      join.appendChild(letters)
      row.appendChild(join)
    }
    cover.appendChild(row)
    // While somebody is setting it up, a thumb has to wait. The line keeps its place.
    cover.appendChild(ctx.el('div', 'pier-or', view.soon ? '\u00a0' : 'or play with your thumb'))
  }

  function mount(to, tools) {
    ctx = tools
    still = ctx.reducedMotion
    wordCache = {}
    loop = null
    demo = null
    coverKey = null
    stage = ctx.el('div', 'pier-stage')
    to.appendChild(stage)
    g = ctx.canvas(stage)
    cover = ctx.el('div', 'pier-cover')
    cover.hidden = true
    stage.appendChild(cover)
    sky = buildSky()
    ghost = newCanvas(460, 430)
    buildPictures()
    slot = 0
    view = null
    glass = newGlass()
    aside = 0
    film = newFilm()
    painted = null
    turnedAt = -Infinity
    nobodySince = null
    reset()
    g.drawImage(sky, 0, 0)
  }

  function update(next) {
    if (next.turning && !(view && view.turning)) turnedFrom = now()
    if (next.turning || (view && view.turning)) turnedAt = now()
    if (!view || next.step !== view.step || next.run !== view.run) isOther = true
    view = next
    slot = next.slot % PAINTS.length
    cover.hidden = view.step !== 'camera'
    g.canvas.style.visibility = cover.hidden ? '' : 'hidden'
    if (view.step === 'camera') showSetUp()
    else {
      coverKey = reel = null
      while (cover.firstChild) cover.removeChild(cover.firstChild)
    }
    if (view.step === 'ready') startDemo()
    else stopDemo()
  }

  function unmount() {
    stopDemo()
    dropFilm() // Nothing of the family's picture stays behind.
    view = g = reel = cover = stage = ctx = sky = ghost = glass = null
    pictures = wordCache = null
    buddies = {}
  }

  root.HafaGames.add('pier', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, mirror: mirror, unmount: unmount, namesUp: true })
}(typeof window !== 'undefined' ? window : this))
