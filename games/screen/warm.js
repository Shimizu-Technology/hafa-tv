// The warm look of the screens around a game: an evening on the beach, painted once behind them as one still picture, and
// the letters of the storybook games (games/storybook/, where the paint comes from). While `data-warm` is on the stage the
// scene is there and warm.css counts. ES5, like every script of the TV's page.
(function (root) {
  'use strict'

  var story = root.HafaStory
  var paint = story.paint
  var WIDE = 1280
  var HIGH = 720
  var SEA = 418 // Where the sky ends.
  var FACES = [
    ['Fraunces', 'normal', '900', 'fraunces-900.woff2'],
    ['Fraunces', 'italic', '800', 'fraunces-italic-800.woff2'],
    ['DM Sans', 'normal', '700', 'dm-sans-700.woff2']
  ]

  // --- The scene ---

  function sky(g) {
    g.fillStyle = paint.grad(g, 0, 0, 0, SEA, [[0, '#4b3560'], [0.3, '#8a5273'], [0.62, '#d9807a'], [0.86, '#f9b87c'], [1, '#ffdc98']])
    g.fillRect(0, 0, WIDE, SEA + 2)
    g.fillStyle = paint.glow(g, 842, 338, 430, [[0, 'rgba(255,240,178,0.95)'], [0.24, 'rgba(255,214,142,0.55)'], [1, 'rgba(255,190,120,0)']])
    g.fillRect(0, 0, WIDE, SEA + 2)
    paint.oval(g, 842, 338, 78, 78, '#fff0b9')
  }

  // Long and flat, as they lie in the evening: light from below.
  function cloud(g, x, y, wide, high, top, under) {
    paint.path(g, [[x, y], [x + wide * 0.1, y - high * 0.9, x + wide * 0.28, y - high * 0.7], [x + wide * 0.4, y - high * 1.7, x + wide * 0.58, y - high * 0.9],
      [x + wide * 0.76, y - high * 1.3, x + wide * 0.84, y - high * 0.45], [x + wide * 0.96, y - high * 0.5, x + wide, y], []], top)
    paint.path(g, [[x, y], [x + wide * 0.5, y - high * 0.42, x + wide, y], [x + wide * 0.5, y + high * 0.2, x, y], []], under)
  }

  function sea(g, rand) {
    g.fillStyle = paint.grad(g, 0, SEA, 0, 580, [[0, '#e9a886'], [0.18, '#8a8b94'], [0.5, '#4f7f8d'], [1, '#3f6a80']])
    g.fillRect(0, SEA, WIDE, 200)
    for (var i = 0; i < 46; i++) {
      var y = SEA + 4 + rand() * 120
      var near = (y - SEA) / 120
      var x = 842 + (rand() - 0.5) * (120 + near * 420)
      paint.oval(g, x, y, 12 + near * 34 * rand(), 1.3 + near * 1.6, 'rgba(255,232,176,' + (0.62 - near * 0.36) + ')')
    }
    // Two islands far out, with the light behind them.
    paint.path(g, [[1030, SEA + 1], [1076, SEA - 34, 1130, SEA - 30], [1180, SEA - 58, 1236, SEA - 24], [1266, SEA - 22, 1290, SEA + 1], []], '#a8667a')
    paint.path(g, [[430, SEA + 1], [486, SEA - 20, 540, SEA - 12], [590, SEA - 16, 620, SEA + 1], []], '#c07a7e')
  }

  function sand(g) {
    paint.path(g, [[0, 560], [300, 512, 640, 540], [980, 566, 1280, 522], [1280, 720], [0, 720], []], 'rgba(255,240,206,0.55)')
    g.beginPath()
    paint.path(g, [[0, 570], [300, 522, 640, 550], [980, 576, 1280, 532], [1280, 720], [0, 720], []],
      paint.grad(g, 0, 530, 0, 720, [[0, '#f1c48d'], [0.5, '#cf9678'], [1, '#9c6a70']]))
  }

  function frond(g, x, y, long, turn, colour, rib) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.scale(long / 100, long / 100)
    paint.path(g, [[0, 0], [30, -30, 100, 6], [84, 4, 82, 16], [72, 6, 66, 20], [56, 6, 48, 20], [40, 4, 32, 15], [22, 0, 0, 0], []], colour)
    paint.path(g, [[0, 0], [34, -18, 96, 6]], null, rib, 1.4)
    g.restore()
  }

  function palm(g, x, y, size, lean, colours) {
    g.save()
    g.translate(x, y)
    paint.path(g, [[-11, 430], [-4 + lean, 200, -7, 0], [7, 0], [14 + lean, 200, 17, 430], []], colours[2])
    var turns = [-2.75, -2.25, -1.55, -0.95, -0.35, 0.25, 2.85]
    for (var i = 0; i < turns.length; i++) frond(g, 0, 0, size * (0.86 + (i % 3) * 0.1), turns[i], colours[i % 2], colours[3])
    for (var n = 0; n < 3; n++) paint.oval(g, -9 + n * 10, 9 + (n % 2) * 5, 8, 9, '#6d4450', '#46313d', 1.5)
    g.restore()
  }

  function lanterns(g, from, to, sag, count) {
    paint.path(g, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + sag * 2, to[0], to[1]]], null, '#5d3c50', 2.5)
    var tints = ['#ffd68e', '#f0917c', '#c5e2cf', '#ffc873']
    for (var i = 1; i <= count; i++) {
      var t = i / (count + 1)
      var x = (1 - t) * (1 - t) * from[0] + 2 * t * (1 - t) * (from[0] + to[0]) / 2 + t * t * to[0]
      var y = (1 - t) * (1 - t) * from[1] + 2 * t * (1 - t) * ((from[1] + to[1]) / 2 + sag * 2) + t * t * to[1]
      g.fillStyle = paint.glow(g, x, y + 20, 46, [[0, 'rgba(255,226,160,0.62)'], [1, 'rgba(255,214,142,0)']])
      g.fillRect(x - 46, y - 26, 92, 92)
      paint.rect(g, x - 5, y + 2, 10, 5, 2, '#5d3c50')
      paint.oval(g, x, y + 20, 14, 15, tints[i % 4], '#5d3c50', 2)
      paint.path(g, [[x, y + 6], [x - 7, y + 20, x, y + 35]], null, 'rgba(93,60,80,0.35)', 1.4)
    }
  }

  function leaves(g, x, y, size, way) {
    var tones = ['#33564f', '#3f6a5b', '#4b7b65', '#3a6156', '#2f4f4b']
    for (var i = 0; i < 9; i++) {
      g.save()
      g.translate(x + way * i * size * 0.16, y + (i % 2) * size * 0.06)
      g.rotate((-0.72 + i * 0.17) * way)
      paint.path(g, [[0, 20], [-size * 0.2, -size * 0.36, 0, -size], [size * 0.2, -size * 0.36, 0, 20], []], tones[i % 5], '#2b4143', 1.6)
      paint.path(g, [[0, 10], [0, -size * 0.8]], null, 'rgba(197,226,207,0.34)', 1.6)
      g.restore()
    }
  }

  function scene(g) {
    var rand = paint.random(29)
    sky(g)
    cloud(g, 470, 196, 360, 24, 'rgba(146,88,116,0.62)', 'rgba(255,196,142,0.5)')
    cloud(g, 930, 150, 420, 30, 'rgba(132,80,112,0.6)', 'rgba(255,186,140,0.46)')
    cloud(g, 60, 128, 320, 22, 'rgba(98,62,98,0.6)', 'rgba(222,134,126,0.42)')
    cloud(g, 640, 286, 250, 12, 'rgba(226,132,120,0.5)', 'rgba(255,222,160,0.6)')
    cloud(g, 1010, 300, 250, 13, 'rgba(226,132,120,0.5)', 'rgba(255,222,160,0.6)')
    sea(g, rand)
    sand(g)
    lanterns(g, [-20, 64], [660, 18], 22, 7)
    lanterns(g, [660, 18], [1300, 78], 24, 6)
    palm(g, 1236, 196, 212, -26, ['#3c5f58', '#4a7566', '#7c5260', '#2f4c49'])
    palm(g, 20, 210, 236, 20, ['#33504f', '#3f655c', '#5d4054', '#2a4241'])
    leaves(g, 1290, 736, 156, -1)
    leaves(g, -14, 738, 132, 1)
    paint.flower(g, 1190, 676, 1.25, 0.3, '#ef8d84')
    paint.flower(g, 1246, 628, 0.95, 1.1, '#ffc3a0')
    paint.flower(g, 84, 690, 1, 0.7, '#f3a08a')
    // Where the words are it's evening already, and the light stays around the sun.
    g.fillStyle = paint.grad(g, 0, 0, WIDE, 0, [[0, 'rgba(47,36,56,0.84)'], [0.34, 'rgba(47,36,56,0.66)'], [0.66, 'rgba(47,36,56,0.3)'], [1, 'rgba(47,36,56,0.42)']])
    g.fillRect(0, 0, WIDE, HIGH)
    g.fillStyle = paint.grad(g, 0, 300, 0, HIGH, [[0, 'rgba(47,36,56,0)'], [0.3, 'rgba(47,36,56,0.42)'], [1, 'rgba(47,36,56,0.72)']])
    g.fillRect(0, 300, WIDE, HIGH - 300)
    paint.grain(g, 0, 0, WIDE, HIGH, rand, 13)
  }

  var world = null
  function show(stage, isOn) {
    if (!isOn) {
      stage.removeAttribute('data-warm')
      return
    }
    if (!world) {
      askForFonts()
      // As many dots as the TV shows, and never more than it has to paint in one go.
      var finer = Math.min(1.5, Math.max(1, (stage.clientWidth || WIDE) * Math.min(root.devicePixelRatio || 1, 1.5) / WIDE))
      world = paint.layer(WIDE, HIGH, scene, finer)
      world.className = 'warm-world'
      world.setAttribute('aria-hidden', 'true')
      stage.insertBefore(world, stage.firstChild)
    }
    stage.setAttribute('data-warm', '')
  }

  // --- Letters ---

  // By hand and not in a style, as in games/storybook/stage.js: the page's policy has no word about fonts. Without them
  // Georgia and Helvetica do it.
  var fontsAsked = false
  function askForFonts() {
    if (fontsAsked || typeof FontFace === 'undefined' || !document.fonts || !document.fonts.add) return
    fontsAsked = true
    FACES.forEach(function (face) {
      var ask = new XMLHttpRequest()
      ask.open('GET', '/screen/storybook/' + face[3])
      ask.responseType = 'arraybuffer'
      ask.onload = function () {
        if (ask.status !== 200 || !ask.response) return
        try {
          new FontFace(face[0], ask.response, { style: face[1], weight: face[2] }).load()
            .then(function (ready) { document.fonts.add(ready) }, function () {})
        } catch (_) { /* The letters every TV has stay. */ }
      }
      ask.send()
    })
  }

  // --- The camera, as a photo in a white frame: somebody drawn in lines, as the games show them ---

  function outline(g, isAwake) {
    g.strokeStyle = isAwake ? story.COLOURS.mint : '#8d7488'
    g.lineWidth = 6
    g.lineJoin = g.lineCap = 'round'
    var lines = [[[72, 62], [128, 62]], [[72, 62], [84, 108]], [[128, 62], [116, 108]], [[84, 108], [116, 108]], [[84, 108], [80, 146]], [[116, 108], [122, 146]]]
      .concat(isAwake ? [[[72, 62], [50, 44]], [[50, 44], [54, 18]], [[128, 62], [150, 44]], [[150, 44], [146, 18]]]
        : [[[72, 62], [62, 88]], [[62, 88], [66, 112]], [[128, 62], [138, 88]], [[138, 88], [134, 112]]])
    lines.forEach(function (line) { g.beginPath(); g.moveTo(line[0][0], line[0][1]); g.lineTo(line[1][0], line[1][1]); g.stroke() })
    g.beginPath()
    g.arc(100, 34, 15, 0, Math.PI * 2)
    g.stroke()
  }
  function person(isAwake) {
    var canvas = paint.layer(200, 156, function (g) { outline(g, isAwake) }, 1.5)
    canvas.className = 'warm-person'
    canvas.setAttribute('aria-hidden', 'true')
    return canvas
  }

  root.HafaWarm = { show: show, person: person }
}(typeof window !== 'undefined' ? window : this))
