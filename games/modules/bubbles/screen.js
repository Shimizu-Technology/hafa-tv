/* The TV's part of Bubble Pop: the lagoon from below, whoever stands there, large, and the bubbles around them. The rest
 * is games/body/screen.js, and what the numbers of `show` are stands over `show` in rules.mjs.
 */
(function (root) {
  'use strict'

  var kit, sea, pictures, known, bursts, popped
  var BUBBLE = 1
  var GOLDEN = 2
  var JELLY = 3
  var SIZE = 60 // How large a bubble's picture is drawn, from its middle to its edge.
  var BURST_MS = 520
  var TINTS = ['#bff3ff', '#ffc4dc', '#c9f7c5']

  // --- The pictures, drawn once ---

  function paintSea(c) {
    var ground = c.createLinearGradient(0, 0, 0, 540)
    ground.addColorStop(0, '#1fa5c4')
    ground.addColorStop(0.55, '#117c9c')
    ground.addColorStop(1, '#0d587a')
    c.fillStyle = ground
    c.fillRect(0, 0, 960, 540)
    // Light from above.
    c.fillStyle = 'rgba(255,255,255,0.07)'
    ;[[70, 60], [300, 90], [560, 60], [800, 110]].forEach(function (ray) {
      kit.art.shape(c, [ray[0], 0, ray[0] + ray[1], 0, ray[0] + ray[1] * 1.6 - 120, 470, ray[0] - 150, 470])
      c.fill()
    })
    // Hills of the reef, far away.
    c.fillStyle = '#0c4e70'
    c.beginPath()
    c.moveTo(0, 440)
    c.quadraticCurveTo(110, 350, 230, 450)
    c.quadraticCurveTo(400, 500, 560, 455)
    c.quadraticCurveTo(730, 380, 960, 430)
    c.lineTo(960, 540)
    c.lineTo(0, 540)
    c.fill()
    // The sand.
    c.beginPath()
    c.moveTo(0, 500)
    c.quadraticCurveTo(240, 474, 480, 494)
    c.quadraticCurveTo(720, 512, 960, 488)
    c.lineTo(960, 540)
    c.lineTo(0, 540)
    c.fillStyle = '#e2b372'
    c.fill()
    c.lineWidth = 6
    c.strokeStyle = kit.art.INK
    c.stroke()
    // Sea grass and coral, at the sides where nobody stands.
    ;[[36, 1], [64, 0.7], [906, 0.8], [934, 1.1]].forEach(function (blade, i) {
      kit.art.limb(c, blade[0], 512, blade[0] + (i % 2 ? 24 : -24), 470 - 30 * blade[1], blade[0] + (i % 2 ? -6 : 8), 512 - 120 * blade[1], 9, '#35b56e')
    })
    ;[[118, '#f4589f'], [846, '#ff9a6b']].forEach(function (coral) {
      kit.art.limb(c, coral[0], 514, coral[0], 480, coral[0] - 24, 462, 12, coral[1])
      kit.art.limb(c, coral[0], 514, coral[0] + 2, 470, coral[0] + 20, 444, 12, coral[1])
    })
  }

  function paintBubble(c, fill, isGolden) {
    c.translate(SIZE + 6, SIZE + 6)
    c.globalAlpha = isGolden ? 0.95 : 0.62
    kit.art.dot(c, 0, 0, SIZE - 3, fill)
    c.globalAlpha = 1
    c.lineWidth = 7
    c.strokeStyle = kit.art.INK
    c.stroke()
    c.lineWidth = 4
    c.strokeStyle = isGolden ? '#fff3b0' : '#ffffff'
    c.beginPath()
    c.arc(0, 0, SIZE - 9, 0, Math.PI * 2)
    c.stroke()
    // It shines at the top left.
    c.lineCap = 'round'
    c.lineWidth = 10
    c.strokeStyle = '#ffffff'
    c.beginPath()
    c.arc(0, 0, SIZE * 0.62, Math.PI * 1.08, Math.PI * 1.42)
    c.stroke()
    kit.art.dot(c, SIZE * 0.36, SIZE * 0.4, 6, '#ffffff')
    if (!isGolden) return
    var star = []
    for (var i = 0; i < 10; i++) star.push(Math.sin(i * Math.PI / 5) * (i % 2 ? 13 : 27), -Math.cos(i * Math.PI / 5) * (i % 2 ? 13 : 27))
    kit.art.shape(c, star)
    kit.art.inked(c, '#ffffff', 5)
  }

  // Round and friendly, and nothing like a bubble: legs, and the only purple thing here.
  function paintJelly(c) {
    c.translate(SIZE + 6, SIZE - 8)
    for (var i = -2; i < 3; i++) kit.art.limb(c, i * 16, 4, i * 16 + (i % 2 ? 12 : -12), 30, i * 17, 56, 5, '#cdbcff')
    c.beginPath()
    c.arc(0, 4, 45, Math.PI, 0)
    c.quadraticCurveTo(34, 20, 22, 9)
    c.quadraticCurveTo(11, 20, 0, 9)
    c.quadraticCurveTo(-11, 20, -22, 9)
    c.quadraticCurveTo(-34, 20, -45, 4)
    c.closePath()
    kit.art.inked(c, '#8560f7', 7)
    for (i = -1; i < 2; i += 2) {
      kit.art.dot(c, i * 15, -9, 8, '#ffffff')
      kit.art.dot(c, i * 15, -8, 4.5, kit.art.INK)
    }
  }

  function paintGlow(c) {
    var light = c.createRadialGradient(60, 60, 16, 60, 60, 60)
    light.addColorStop(0, 'rgba(205,188,255,0.95)')
    light.addColorStop(1, 'rgba(133,96,247,0)')
    c.fillStyle = light
    c.fillRect(0, 0, 120, 120)
  }

  function sprite(paint) {
    var size = SIZE * 2 + 12
    return kit.drawn(size * 1.5, size * 1.5, function (c) {
      c.scale(1.5, 1.5)
      paint(c)
    })
  }

  function mount(tools) {
    kit = tools
    sea = kit.drawn(1280, 720, function (c) {
      c.scale(4 / 3, 4 / 3)
      paintSea(c)
    })
    pictures = {
      bubbles: TINTS.map(function (tint) { return sprite(function (c) { paintBubble(c, tint, false) }) }),
      golden: sprite(function (c) { paintBubble(c, '#ffd13b', true) }),
      jelly: sprite(paintJelly),
      glow: kit.drawn(120, 120, paintGlow)
    }
    begin()
  }

  function begin() {
    known = {} // How large each bubble is, by its number.
    popped = {}
    bursts = [] // { x, y, r, kind, slot, at }
  }

  // --- What moves ---

  function back(g, at) {
    g.drawImage(sea, 0, 0, 960, 540)
    var time = kit.still ? 0 : at || 0
    g.fillStyle = 'rgba(255,255,255,0.35)'
    for (var i = 0; i < 9; i++) kit.art.dot(g, 45 + i * 109 + Math.sin(time / 900 + i) * 6, 500 - (time * (0.02 + i % 3 * 0.008) + i * 137) % 500, 3 + i % 3 * 1.5)
  }

  // A breathing edge, so that it looks soft.
  function drawBubble(g, n, kind, x, y, r, at) {
    var wobble = kit.still ? 0 : Math.sin(at / 210 + n) * 0.035
    var picture = kind === JELLY ? pictures.jelly : kind === GOLDEN ? pictures.golden : pictures.bubbles[n % TINTS.length]
    var wide = r * (SIZE + 6) / SIZE * (kind === JELLY ? 1.35 : 1)
    g.drawImage(picture, x - wide * (1 + wobble), y - wide * (1 - wobble), wide * 2 * (1 + wobble), wide * 2 * (1 - wobble))
  }

  // `t` goes from 0 to 1: a ring that opens, drops that fly, and what it counted.
  function drawBurst(g, burst, t) {
    var out = 1 - (1 - t) * (1 - t)
    var paint = kit.art.PAINTS[burst.slot % kit.art.PAINTS.length]
    var i, a, far
    g.save()
    g.globalAlpha = 1 - t * t
    if (!kit.still) {
      g.beginPath()
      g.arc(burst.x, burst.y, burst.r * (0.9 + out * 0.6), 0, Math.PI * 2)
      g.lineWidth = 12 * (1 - t) + 1
      g.strokeStyle = burst.kind === GOLDEN ? '#ffd13b' : '#ffffff'
      g.stroke()
      for (i = 0; i < 9; i++) {
        a = i * Math.PI * 2 / 9 + burst.r
        far = burst.r * (0.6 + out * (i % 2 ? 1.1 : 1.6))
        var size = (i % 2 ? 7 : 10) * (1 - t * 0.7)
        kit.art.dot(g, burst.x + Math.cos(a) * far, burst.y + Math.sin(a) * far + t * t * 26, size + 3, kit.art.INK)
        kit.art.dot(g, burst.x + Math.cos(a) * far, burst.y + Math.sin(a) * far + t * t * 26, size, i % 3 ? '#ffffff' : burst.kind === GOLDEN ? '#ffd13b' : paint.light)
      }
    }
    kit.write(burst.kind === GOLDEN ? '+3' : '+1', burst.x, burst.y - (kit.still ? 0 : out * 34), burst.kind === GOLDEN ? 64 : 44, burst.kind === GOLDEN ? '#ffd13b' : '#ffffff')
    g.restore()
  }

  // A hand that tingles pops nothing for a moment. It glows quietly, and nothing about it flashes.
  function drawTingle(g, hand, at) {
    var time = kit.still ? 0 : at / 260
    g.drawImage(pictures.glow, hand[0] - 62, hand[1] - 62, 124, 124)
    g.lineCap = 'round'
    g.lineWidth = 6
    g.strokeStyle = '#efe8ff'
    g.beginPath()
    for (var i = 0; i < 6; i++) {
      var a = i * Math.PI / 3 + Math.sin(time) * 0.25
      g.moveTo(hand[0] + Math.cos(a) * 34, hand[1] + Math.sin(a) * 34)
      g.lineTo(hand[0] + Math.cos(a) * 48, hand[1] + Math.sin(a) * 48)
    }
    g.stroke()
  }

  // The newest numbers: every pop once, with its sound, and every hand that begins to tingle.
  function frame(show) {
    var bubbles = show[2]
    var pops = show[3]
    var i
    for (i = 0; i < pops.length; i += 5) {
      if (popped[pops[i]]) continue
      popped[pops[i]] = true
      var r = known[pops[i]] || 40
      bursts.push({ x: pops[i + 2], y: pops[i + 3], r: r, kind: pops[i + 1], who: pops[i + 4], slot: 0, at: null })
      kit.sound(pops[i + 1] === GOLDEN ? 'gold' : r > 44 ? 'blop' : 'pop')
    }
    known = {}
    for (i = 0; i < bubbles.length; i += 5) known[bubbles[i]] = bubbles[i + 4]
    for (i = 0; i < show[1].length; i++) {
      if (show[1][i] && !popped['hand' + i]) kit.sound('tingle')
      popped['hand' + i] = show[1][i] === 1
    }
  }

  function draw(g, now) {
    var from = {}
    var i
    var show = now.newest
    back(g, now.at)
    for (i = 0; i < now.from[2].length; i += 5) from[now.from[2][i]] = i
    var bubbles = now.to[2]
    for (i = 0; i < bubbles.length; i += 5) {
      // What has popped already is gone, also when this picture is a little behind.
      if (popped[bubbles[i]]) continue
      var was = from[bubbles[i]]
      var x = was === undefined ? bubbles[i + 2] : kit.art.mix(now.from[2][was + 2], bubbles[i + 2], now.mix)
      var y = was === undefined ? bubbles[i + 3] : kit.art.mix(now.from[2][was + 3], bubbles[i + 3], now.mix)
      // It fades under the surface, the number or the small mirror. The same places as in rules.mjs.
      g.globalAlpha = kit.art.clamp((y - (x < 160 ? 130 : x > 730 ? 235 : 45)) / 45, 0, 1)
      drawBubble(g, bubbles[i], bubbles[i + 1], x, y, bubbles[i + 4], now.at)
    }
    g.globalAlpha = 1
    now.people.forEach(function (one, who) {
      if (!one.points) return
      var hands = [show[1][who * 2], show[1][who * 2 + 1]]
      hands.forEach(function (tingles, side) { if (tingles && one.points[5 + side]) drawTingle(g, one.points[5 + side], now.at) })
      kit.art.drawPuppet(g, one.slot, one.points, {
        face: hands[0] || hands[1] ? 'wow' : 'happy',
        hands: hands.map(function (tingles) { return tingles ? '#cdbcff' : null })
      })
    })
    bursts = bursts.filter(function (burst) {
      if (burst.at === null) {
        burst.at = now.at
        burst.slot = now.people[burst.who] ? now.people[burst.who].slot : 0
      }
      return now.at - burst.at < BURST_MS
    })
    bursts.forEach(function (burst) { drawBurst(g, burst, (now.at - burst.at) / BURST_MS) })
    kit.write(String(show[0][0]), 84, 62, 84, '#ffffff')
    if (now.people.length < 2) return
    now.people.forEach(function (one, who) {
      kit.write(String(show[0][1 + who]), who ? 900 : 60, 500, 56, kit.art.PAINTS[one.slot].light)
    })
  }

  // The first screen: a hand goes up, and a bubble pops.
  function demo(g, ms, view) {
    var turn = ms % 4400
    var isLeft = turn >= 2200
    var t = turn % 2200
    var side = isLeft ? -1 : 1
    var up = kit.art.clamp((t - 300) / 500, 0, 1) * (1 - kit.art.clamp((t - 1500) / 500, 0, 1))
    var hand = [480 + side * (74 + 90 * up), 327 - 125 * up]
    var x = 480 + side * 196
    var isGolden = isLeft
    back(g, ms)
    drawBubble(g, 1, BUBBLE, 170, 350 - (ms / 40) % 60, 50, ms)
    drawBubble(g, 2, BUBBLE, 800, 330 - (ms / 50) % 50, 42, ms)
    drawBubble(g, 3, JELLY, 820, 150, 36, ms)
    if (t < 760 || kit.still) drawBubble(g, isGolden ? 4 : 5, isGolden ? GOLDEN : BUBBLE, x, 200 + 40 * (1 - Math.min(1, t / 760)), 50, ms)
    kit.art.drawPuppet(g, view.slots[0], kit.art.standIn({ x: 480, y: 515, left: isLeft ? hand : null, right: isLeft ? null : hand }))
    if (t >= 760 && t < 760 + BURST_MS && !kit.still) drawBurst(g, { x: x, y: 200, r: 50, kind: isGolden ? GOLDEN : BUBBLE, slot: view.slots[0] }, (t - 760) / BURST_MS)
    kit.write('Pop the bubbles!', 480, 44, 56, '#ffffff')
  }

  root.HafaBody.add('bubbles', {
    title: 'Pop with your hands',
    mount: mount,
    unmount: function () { sea = pictures = null },
    begin: begin,
    back: back,
    demo: demo,
    frame: frame,
    draw: draw
  })
}(typeof window !== 'undefined' ? window : this))
