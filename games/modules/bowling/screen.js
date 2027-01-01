/* Coconut Bowling on the TV, in the storybook look (games/storybook/README.md). The cove, the lane and what's on it, and its
 * moments. Everything is in units of 1280 by 720. The numbers of a frame are in `show` of rules.mjs.
 */
(function (root) {
  'use strict'

  var story = root.HafaStory
  var B = story.paint
  var P = B.path
  var O = B.oval
  var G = B.grad
  var clamp = story.math.clamp
  var mix = story.math.mix
  var ease = story.math.ease
  var out = story.math.out
  var pop = story.math.pop
  var step = story.math.step
  var C = story.COLOURS
  var W = 1280
  var H = 720
  var INK = '#6b4246'

  var NEXT = 0, SETTLE = 1, AIM = 2, ROLL = 3, REACT = 4, FINISH = 5
  var STRIKE = 1, SPARE = 2, GUTTER = 3, MISS = 4
  var ALL = 1023

  var kit
  var art // What stands still, painted once.

  // --- The lane: x is across it and z along it, as in lane.mjs ---

  var HALF = 1.86
  function laneX(f, t) { return 831 - 394 * t + (204 + 890 * t) * f }
  function laneY(t) { return 389 + 331 * t }
  function far(z) { return 0.2715 * Math.exp(-z / 3) + 0.4485 - 0.042 * z }
  // Where that is on the screen, and how large things are there.
  function project(x, z) {
    var t = far(z)
    return [laneX(0.5 + x / (2 * HALF), t), laneY(t), 0.62 + 0.62 * t, t]
  }

  // --- The cove ---

  function cloud(g, x, y, s, base, rim) {
    g.save()
    g.translate(x, y)
    g.scale(s, s)
    P(g, [[0, 10], [49, 4, 60, -4, 76, -8], [99, -22, 129, -4, 154, -5], [188, -5, 210, -25, 240, -21], [263, -20, 277, -8, 288, -5],
      [340, 0, 376, 9, 402, 12], [330, 24, 234, 18, 174, 18], [107, 17, 60, 20, 0, 10], []], base)
    P(g, [[33, 12], [102, 10, 129, 12, 166, 11], [239, 9, 262, 3, 309, 8], [310, 12, 351, 13], [252, 18, 190, 17, 149, 17], [81, 18, 33, 12], []], rim)
    g.restore()
  }

  function surf(g, shift, fill, ink) {
    g.save()
    g.translate(0, shift)
    P(g, [[0, 438], [142, 405, 307, 500, 464, 462], [627, 416, 784, 381, 922, 413], [1068, 447, 1145, 390, 1280, 415], [1280, 720], [0, 720], []], fill, ink, 3)
    g.restore()
  }

  function palm(g, x, y, s, flip, dark, light, bark) {
    g.save()
    g.translate(x, y)
    g.scale(flip * s, s)
    P(g, [[-12, 0], [-7, -122, 19, -222, 58, -324], [75, -330], [40, -208, 28, -96, 28, 6], [7, 11, -12, 0], []], bark, dark, 2)
    for (var j = 0; j < 10; j++) {
      var t = j / 11
      var h = -14 - j * 28
      var xx = -9 + 66 * t * t
      P(g, [[xx, h], [14 + xx, h + 10, 29 + xx - t * 12, h + 3]], null, dark, 2.2 - t)
      P(g, [[xx + 2, h - 1], [11 + xx, h + 4, 18 + xx, h + 3]], null, light, 0.8)
    }
    g.translate(64, -326)
    ;[[-242, -52, -0.30], [-214, 54, -0.1], [-157, 115, 0.12], [-94, -147, 0.18], [77, -143, -0.15], [218, -67, -0.12], [204, 57, 0.03], [143, 99, 0.2]].forEach(function (frond, i) {
      var a = frond[0], b = frond[1], k = frond[2], high = 64 + Math.abs(a) * 0.16
      var blade = [[0, 0], [a * 0.26, b * 0.65 - high, a * 0.78, b * 0.78 - 46, a, b], [a * 0.82, b - 18, a * 0.68, b - 6, a * 0.58, b - 7],
        [a * 0.52, b + 1, a * 0.47, b - 15, a * 0.37, b - 9], [a * 0.2, b * 0.24 + k * 31, 0, 0], []]
      P(g, blade, i % 3 ? light : dark, dark, 1.25)
      g.save()
      P(g, blade)
      g.clip()
      P(g, [[0, 0], [a * 0.39, b * 0.55 - high * 0.58, a * 0.77, b - 29, a, b]], null, dark, 1.3)
      for (var n = 1; n < 6; n++) {
        var q = n / 7
        var yy = b * q - Math.sin(q * Math.PI) * high * 0.46
        P(g, [[a * q, yy], [a * (q + 0.04), yy + 12, a * (q + 0.07), yy + 20]], null, dark, 0.85)
      }
      g.restore()
    })
    O(g, -10, 12, 15, 20, bark, dark, 2.5)
    O(g, 11, 10, 16, 12, bark, dark, 2.5)
    P(g, [[2, 4], [13, -1, 21, 7]], null, light, 2)
    g.restore()
  }

  function lantern(g, x, y, size) {
    g.save()
    g.translate(x, y)
    g.scale(size, size)
    g.fillStyle = B.glow(g, 0, 18, 78, [[0, 'rgba(255,218,150,0.7)'], [1, 'rgba(255,194,107,0)']])
    g.fillRect(-78, -60, 156, 156)
    P(g, [[-17, 5], [-8, -2], [8, -2], [17, 5], []], '#403144', '#382839', 2)
    B.rect(g, -13, 6, 26, 29, 5, G(g, -13, 9, 11, 25, [[0, '#d98a5b'], [0.4, '#fff6c8'], [1, '#ffbf6e']]), '#63414c', 2)
    P(g, [[-4, 7], [-8, 20, -4, 35]], null, '#ad7054', 1.5)
    P(g, [[4, 7], [8, 20, 4, 35]], null, '#ad7054', 1.5)
    B.rect(g, -15, 34, 30, 5, 2, '#5e3f48')
    g.restore()
  }

  function cove(g) {
    var rand = B.random(263)
    g.fillStyle = G(g, 588, 0, 770, 380, [[0, '#5d4674'], [0.4, '#c97a76'], [0.74, '#f7ab84'], [1, '#ffd7a0']])
    g.fillRect(0, 0, W, H)
    g.fillStyle = B.glow(g, 936, 229, 390, [[0, 'rgba(255,238,176,0.9)'], [0.5, 'rgba(255,218,158,0.46)'], [1, 'rgba(255,196,150,0)']])
    g.fillRect(480, 0, 800, 480)
    cloud(g, 411, 144, 0.72, '#f0a48e', '#fbbb9c')
    cloud(g, 711, 66, 1.08, '#a87179', '#d99384')
    cloud(g, 905, 170, 1.12, '#fbbb95', '#ffd6a6')
    cloud(g, 117, 225, 0.85, '#de9382', '#f1a991')
    cloud(g, 630, 245, 0.72, '#ffb091', '#ffdfab')
    O(g, 945, 220, 90, 90, G(g, 945, 130, 945, 310, [[0, '#fff0bd'], [0.68, '#ffdc98'], [1, '#f8b680']]))
    cloud(g, 838, 266, 0.48, '#fbbd8d', '#ffe8b2')
    cloud(g, 1012, 108, 0.63, '#d7918a', '#ebac9b')
    P(g, [[0, 328], [85, 325, 132, 309, 186, 294], [222, 292, 245, 277, 267, 273], [306, 267, 340, 296, 384, 293], [456, 309, 484, 326, 583, 338], [0, 363], []], '#6f5a78')
    P(g, [[1061, 326], [1108, 321, 1161, 300, 1214, 285], [1248, 283, 1261, 285, 1280, 277], [1280, 346], [1061, 342], []], '#6c5f7c')
    g.fillStyle = G(g, 0, 330, 0, 488, [[0, '#7d6276'], [0.2, '#567f88'], [0.58, '#4b9793'], [1, '#6fb8a7']])
    g.fillRect(0, 330, W, 206)
    for (var i = 0; i < 248; i++) {
      var y = 331 + rand() * 167, x = rand() * W, z = (y - 330) / 170
      var isSun = Math.abs(x - 945 + 13 * Math.sin(y)) < 72 + z * 85
      var long = 2 + rand() * (14 + 83 * z)
      g.globalAlpha = (isSun ? 0.7 : 0.36) * (0.3 + rand() * 0.7)
      P(g, [[x, y], [x + long * 0.62, y - 0.8, x + long, y + 0.3]], null, isSun ? '#ffe3ac' : i % 3 ? '#b2d0b0' : '#457181', 0.7 + z * 2.2)
    }
    g.globalAlpha = 1
    surf(g, -16, '#ced8b1', '#d7dfb3')
    surf(g, -8, '#92b8a2', '#f0dcb0')
    surf(g, 0, G(g, 0, 414, 0, H, [[0, '#f2c092'], [0.52, '#cf9174'], [1, '#8d6069']]), '#ffdcab')
    P(g, [[0, 456], [142, 419, 316, 511, 478, 467], [694, 398, 795, 397, 915, 428], [1086, 463, 1182, 394, 1280, 428]], null, '#ffe1b3', 1.8)
    for (i = 0; i < 170; i++) {
      x = rand() * W
      y = 471 + rand() * 249
      var r = 0.65 + rand() * 3
      O(g, x, y, r * 1.9, r * 0.5, i % 3 ? 'rgba(244,205,164,0.34)' : 'rgba(113,70,86,0.38)')
    }
    palm(g, 1228, 490, 0.73, -1, '#3f5a5a', '#6a8470', '#b98370')
    palm(g, 92, 571, 0.94, 1, '#3a4d57', '#57796b', '#946665')
    palm(g, 56, 715, 1.64, 1, '#3a344d', '#456561', '#7f5d66')
    palm(g, 1385, 680, 1.32, -1, '#385058', '#507262', '#966664')
    for (var j = 0; j < 9; j++) {
      x = 425 + j * 87
      y = 419 + Math.sin(j * 1.42) * 20
      P(g, [[x, y], [x + 9, y - 3, x + 17, y - 1], [x + 32, y - 4, x + 54, y + 1]], null, 'rgba(255,236,192,.6)', 1.3)
    }
    deck(g, rand)
    B.grain(g, 0, 0, W, H, rand)
  }

  function edge(g, left, right, colour) {
    P(g, [[laneX(left, 0), 389], [laneX(right, 0), 389], [laneX(right, 1), H], [laneX(left, 1), H], []], colour)
  }

  function deck(g, rand) {
    P(g, [[796, 399], [1080, 397], [1600, H], [330, H], []], 'rgba(66,54,71,0.45)')
    // Two gutters between the rails and the boards.
    edge(g, -0.125, 1.125, '#65424c')
    edge(g, -0.108, 1.108, '#f7bd86')
    edge(g, -0.09, 1.09, '#9a644f')
    edge(g, -0.082, 1.082, G(g, 0, 389, 0, H, [[0, '#7c5450'], [1, '#573a48']]))
    edge(g, -0.03, 1.03, '#6a4549')
    edge(g, -0.012, 1.012, '#ffd99b')
    edge(g, 0.003, 0.997, G(g, 0, 389, 0, H, [[0, '#ffd195'], [0.34, '#fbc081'], [0.72, '#e09a65'], [1, '#b06d57']]))
    for (var i = 0; i < 13; i++) {
      var f = i / 13, k = f + 1 / 13
      if (i % 3) edge(g, f, k, i % 3 === 1 ? 'rgba(255,240,190,0.15)' : 'rgba(89,67,73,0.075)')
      if (i) P(g, [[laneX(f, 0), laneY(0)], [laneX(f, 1), laneY(1)]], null, 'rgba(150,92,72,0.5)', 1.25)
      for (var j = 0; j < 3; j++) {
        var t = (j + rand()) / 3
        P(g, [[laneX(f, t), laneY(t)], [laneX(k, t), laneY(t)]], null, 'rgba(120,80,80,0.34)', 0.9)
      }
    }
    for (i = 0; i < 290; i++) {
      f = 0.008 + rand() * 0.984
      var z = rand() * 0.99, len = rand() * (1 - z) * 0.12
      var side = (f - 0.5) * 0.009
      P(g, [[laneX(f, z), laneY(z)], [laneX(f + side * 0.3, z + len * 0.5), laneY(z + len * 0.5), laneX(f, z + len), laneY(z + len)]],
        null, i % 4 ? 'rgba(160,92,78,0.24)' : 'rgba(255,238,192,0.5)', 0.35 + z * 1.1)
    }
    // The last light lies along the middle of the boards, from the sun to the feet.
    g.save()
    P(g, [[laneX(0.003, 0), 389], [laneX(0.997, 0), 389], [laneX(0.997, 1), H], [laneX(0.003, 1), H], []])
    g.clip()
    g.fillStyle = B.glow(g, 936, 398, 330, [[0, 'rgba(255,246,206,0.62)'], [0.45, 'rgba(255,230,170,0.26)'], [1, 'rgba(255,220,160,0)']])
    g.fillRect(500, 380, 780, 340)
    g.restore()
    P(g, [[laneX(0.006, 0.72), laneY(0.72)], [laneX(0.993, 0.72), laneY(0.72)]], null, '#7d4c50', 4)
    P(g, [[laneX(0.006, 0.728), laneY(0.728)], [laneX(0.993, 0.728), laneY(0.728)]], null, '#ffe9b4', 1.6)
    for (i = -2; i <= 2; i++) {
      var mark = project(i * 0.4, 2.7 - Math.abs(i) * 0.3)
      P(g, [[mark[0], mark[1] - 11], [mark[0] + 7, mark[1] + 5], [mark[0], mark[1] + 2], [mark[0] - 7, mark[1] + 5], []], '#94595a')
    }
    // The rail behind the pins, with its lashings. The light stays behind the pins.
    for (i = 0; i < 4; i++) {
      var x = 794 + i * 95
      B.rect(g, x, 346, 12, 64 - i % 2 * 6, 4, '#7d5050', '#64454a', 1.5)
      B.rect(g, x + 1, 352, 3, 46, 1, '#d6976a')
    }
    B.rect(g, 780, 350, 316, 14, 5, '#a96b52', '#68434a', 2)
    P(g, [[787, 352], [1088, 352]], null, '#f8c08a', 2)
    for (i = 0; i < 4; i++) {
      x = 800 + i * 95
      for (j = 0; j < 4; j++) P(g, [[x - 6 + j * 2.8, 349], [x + j * 2.8, 366]], null, '#ecc08f', 1.7)
    }
    lantern(g, 796, 316, 0.74)
    lantern(g, 1080, 316, 0.74)
  }

  // Over the left, where the words are, and along the bottom. The lane keeps its light.
  function dusk(g) {
    g.fillStyle = G(g, 0, 300, 690, 330, [[0, 'rgba(43,34,62,0.9)'], [0.55, 'rgba(46,36,64,0.66)'], [1, 'rgba(46,36,64,0)']])
    g.fillRect(0, 0, 700, H)
    g.fillStyle = G(g, 0, 640, 0, H, [[0, 'rgba(43,34,58,0)'], [1, 'rgba(43,34,58,0.5)']])
    g.fillRect(0, 640, W, 80)
  }

  function evening(g) {
    g.fillStyle = 'rgba(52,38,70,0.6)'
    g.fillRect(0, 0, W, H)
    g.fillStyle = B.glow(g, 800, 430, 560, [[0, 'rgba(255,200,136,0.62)'], [0.45, 'rgba(214,138,120,0.42)'], [1, 'rgba(72,46,86,0)']])
    g.fillRect(200, 0, W - 200, H)
    g.fillStyle = G(g, 0, 600, 0, H, [[0, 'rgba(43,34,58,0)'], [1, 'rgba(43,34,58,0.7)']])
    g.fillRect(0, 600, W, 120)
  }

  // The plants in front, in a picture of their own: 440 by 190.
  function plants(g) {
    var rand = B.random(46)
    g.translate(-860, -530)
    P(g, [[1000, 720], [1035, 664, 1133, 659, 1166, 624], [1228, 611, 1272, 643, 1300, 631], [1300, 720], []], '#412e3e')
    for (var i = 0; i < 34; i++) {
      var s = 0.5 + rand() * 0.7, x = 1000 + rand() * 320, y = 672 + rand() * 100
      var flip = i % 2 ? -1 : 1
      g.save()
      g.translate(x, y)
      g.rotate(flip * rand())
      g.scale(s * flip, s)
      P(g, [[0, 30], [-41, 12, -83, -35, -76, -73], [-49, -67, -33, -36, -24, -20], [-17, -49, -12, -6, 0, 30], []], i % 3 ? '#325a55' : '#487565', '#293b44', 1.3)
      P(g, [[0, 30], [-49, -30, -76, -73]], null, '#82a083', 1)
      g.restore()
    }
    B.flower(g, 1190, 645, 0.91, 0.21, '#f08d85')
    B.flower(g, 1242, 679, 1.45, 0.32, '#e66c79')
    B.flower(g, 1128, 685, 0.57, -0.2, '#f9a48c')
  }

  // --- What's on the lane ---

  function pinArt(g) { // 68 by 114, standing at 34, 109
    g.translate(34, 108)
    var line = [[-17, -4], [-30, -16, -19, -37, -11, -52], [-1, -69, -10, -86, -10, -98], [-9, -108, 9, -110, 11, -99], [13, -87, 6, -73, 13, -54],
      [19, -39, 31, -19, 19, -6], [12, 2, -10, 2, -17, -4], []]
    P(g, line, G(g, -21, -60, 32, -51, [[0, '#d9a488'], [0.22, '#fffde2'], [0.6, '#fff0c4'], [1, '#cf9079']]), INK, 3.4)
    g.save()
    P(g, line)
    g.clip()
    P(g, [[-12, -85], [3, -80, 13, -86], [12, -74], [3, -70, -12, -75], []], '#b84757')
    P(g, [[-12, -69], [3, -64, 13, -70], [15, -65], [3, -59, -12, -64], []], '#df6d63')
    P(g, [[2, -39], [5, -30], [12, -27], [6, -24], [2, -16], [-1, -24], [-8, -27], [-1, -30], []], '#d16f54')
    P(g, [[-13, -34], [-19, -22, -15, -15]], null, '#fffdf0', 3.8)
    for (var i = 0; i < 4; i++) P(g, [[-16 + i * 8, -9], [-13 + i * 8, -17]], null, 'rgba(154,102,89,0.4)', 1.2)
    g.restore()
    O(g, 1, -97, 5, 2.8, '#fff0bd')
  }

  function coconutArt(g) { // 106 by 106
    g.translate(53, 53)
    var rand = B.random(230)
    O(g, 0, 0, 49, 48, B.glow(g, -13, -20, 72, [[0, '#f6c08a'], [0.41, '#cc8354'], [0.8, '#8a544c'], [1, '#5f3d47']]), '#532f3a', 5)
    g.save()
    g.beginPath()
    g.arc(0, 0, 46, 0, Math.PI * 2)
    g.clip()
    for (var i = 0; i < 60; i++) {
      var x = rand() * 110 - 55, y = rand() * 110 - 55
      P(g, [[x - 9, y + 13], [x + 2, y + 7, x + 9 + rand() * 11, y - 8]], null, i % 3 ? 'rgba(94,53,74,0.44)' : 'rgba(255,234,184,0.55)', 0.75 + rand() * 1.5)
    }
    g.restore()
    P(g, [[-37, -15], [-31, -34, -16, -42, -2, -43]], null, '#ffe7b0', 3.4)
    O(g, 12, -6, 7, 6, '#4b2d38', '#e6a573', 1.5)
    O(g, 26, -1, 5.6, 5.2, '#4b2d38', '#bf7f5d', 1.5)
    O(g, 17, 10, 6.4, 5.6, '#53343d', '#bf7f5d', 1.5)
  }

  function octopusArt(g, cheer) { // 122 by 122
    g.translate(61, 59)
    var skin = G(g, -38, -35, 38, 29, [[0, '#ffc0aa'], [0.43, '#e58991'], [1, '#b06481']])
    var ink = C.ink
    for (var i = 0; i < 8; i++) {
      var way = i > 3 ? 1 : -1, j = i % 4, x = way * (23 + j * 8)
      var y = cheer && j > 1 ? -25 - j * 4 : 19 + j * 3
      P(g, [[way * 12, 6], [way * 24, 15, x, y + 15, x, y], [x + way * 7, y - 15, x + way * 16, y - 7, x + way * 14, y + 3],
        [x + way * 13, y + 16, way * 29, y + 28, way * 10, 19], []], skin, ink, 2.4)
      O(g, x + way * 5, y + 5, 2, 2, '#ffe0c0')
    }
    P(g, [[-35, 0], [-43, -16, -27, -45, -2, -47], [24, -48, 40, -25, 38, -3], [35, 19, 13, 21, -5, 24], [-20, 23, -32, 14, -35, 0], []], skin, ink, 3)
    P(g, [[-32, -17], [-30, -27, -18, -40, -8, -41]], null, '#ffdcc2', 2.5)
    if (cheer) {
      P(g, [[-21, -7], [-14, -17, -7, -9]], null, ink, 3.2)
      P(g, [[7, -9], [14, -17, 21, -7]], null, ink, 3.2)
      O(g, 0, 5, 7, 8, ink)
      O(g, 0, 9, 3.5, 2.2, '#ffa2a0')
    } else {
      O(g, -13, -8, 4.4, 6.8, ink)
      O(g, 13, -8, 4.4, 6.8, ink)
      O(g, -11.6, -10.6, 1.5, 1.8, '#fff6e4')
      O(g, 14.4, -10.6, 1.5, 1.8, '#fff6e4')
      P(g, [[-7, 4], [-1, 11, 6, 4]], null, ink, 2.8)
    }
    O(g, -25, 0, 5, 3, '#f2a297')
    O(g, 25, 0, 5, 3, '#f2a297')
  }

  function medalArt(g) { // 76 by 70
    g.translate(38, 35)
    O(g, 0, 0, 29, 28, '#b47153', '#ffe0a4', 2.8)
    O(g, 0, 0, 24, 23, G(g, -19, -18, 12, 25, [[0, '#fff0bb'], [0.5, '#f6c27a'], [1, '#cf8a5e']]))
    P(g, [[-12, -11], [-15, 2, -9, 10, 0, 10], [9, 10, 15, 2, 12, -11], []], '#8c5148')
    P(g, [[-10, -8], [-20, -9, -19, 3, -11, 5]], null, '#8c5148', 2.6)
    P(g, [[10, -8], [20, -9, 19, 3, 11, 5]], null, '#8c5148', 2.6)
    P(g, [[0, 7], [0, 16], [-7, 16], [7, 16]], null, '#8c5148', 3)
    B.star(g, 0, -3, 6, '#ffeab4')
  }

  var CLOSE = 1.7 // How near the camera goes to the pins, and where to.
  var CLOSE_X = -766
  var CLOSE_Y = -262

  function build() {
    if (art) return
    var place = B.layer(W, H, cove)
    var near = B.layer(W, H, function (g) {
      g.save()
      g.translate(CLOSE_X, CLOSE_Y)
      g.scale(CLOSE, CLOSE)
      cove(g)
      g.restore()
      dusk(g)
    })
    art = {
      cove: place, near: near,
      play: B.layer(W, H, function (g) { g.drawImage(place, 0, 0); dusk(g) }),
      dusk: B.layer(W / 2, H / 2, function (g) { g.scale(0.5, 0.5); dusk(g) }),
      end: B.layer(W, H, function (g) { g.drawImage(place, 0, 0); evening(g) }),
      plants: B.layer(440, 190, plants),
      pin: B.layer(68, 114, pinArt, 1.6), ball: B.layer(106, 106, coconutArt), medal: B.layer(76, 70, medalArt, 1.4),
      octopus: [B.layer(122, 122, function (g) { octopusArt(g, false) }, 1.4), B.layer(122, 122, function (g) { octopusArt(g, true) }, 1.4)],
      twigs: B.layer(338, 91, B.laurels),
      shadow: B.layer(128, 32, function (g) {
        g.scale(1, 0.25)
        g.fillStyle = B.glow(g, 64, 64, 64, [[0, 'rgba(62,30,44,0.62)'], [0.6, 'rgba(62,30,44,0.4)'], [1, 'rgba(62,30,44,0)']])
        g.fillRect(0, 0, 128, 128)
      }),
      dust: B.layer(192, 192, function (g) {
        g.fillStyle = B.glow(g, 96, 96, 96, [[0, '#ffe7b0'], [0.24, 'rgba(255,214,146,0.5)'], [1, 'rgba(255,198,115,0)']])
        g.fillRect(0, 0, 192, 192)
      })
    }
    var rand = B.random(37)
    art.flecks = []
    for (var i = 0; i < 47; i++) art.flecks.push([rand(), rand(), rand(), rand(), rand()])
  }

  function shadow(g, x, y, wide, high) { g.drawImage(art.shadow, x - wide, y - high, wide * 2, high * 2) }

  // --- What moves in the scenery. The first things to go on a slow TV ---

  function alive(g, at) {
    if (kit.still || kit.light() >= 3) return
    var t = at / 1000
    // The lanterns' flames, never both alike.
    g.globalAlpha = 0.3 + 0.16 * Math.sin(t * 5.1) + 0.1 * Math.sin(t * 11.7)
    g.drawImage(art.dust, 740, 272, 112, 112)
    g.globalAlpha = 0.3 + 0.16 * Math.sin(t * 4.3 + 2) + 0.1 * Math.sin(t * 12.9)
    g.drawImage(art.dust, 1024, 272, 112, 112)
    // The edge of the water comes and goes on the sand.
    g.globalAlpha = 0.4
    var up = Math.sin(t * 0.9) * 4
    P(g, [[-20, 440 + up], [142, 412 + up, 307, 506 + up, 464, 466 + up], [565, 437 + up * 0.8, 664, 412 + up * 0.4, 742, 404]], null, '#fff0cf', 2.4)
    // Three birds.
    g.globalAlpha = 0.8
    for (var i = 0; i < 3; i++) {
      var x = (t * 13 + 330 + i * 47) % 900 + 260
      var y = 176 + i * 15 - i * i * 6 + Math.sin(t * 0.7 + i) * 7
      var s = 1 - i * 0.2
      var flap = 5 + 4 * Math.sin(t * 6 + i * 2)
      P(g, [[x - 15 * s, y - flap * s], [x - 8 * s, y - 8 * s, x, y], [x + 5 * s, y - 9 * s, x + 13 * s, y - (flap + 1) * s]], null, '#77536a', 2.3 * s)
    }
    g.globalAlpha = 1
    if (kit.light() >= 1) return
    g.globalAlpha = 0.6
    for (i = 1; i < 10; i++) {
      var wave = (t * 0.57 + i * 2.94) % 8
      var f = Math.sin(wave * 0.39)
      g.fillStyle = i % 2 ? '#fff6c9' : '#ffcf9e'
      g.fillRect(930 + Math.sin(i * 5) * 95 + wave * 3, 334 + i * 1.6, (6 + i * 2.5) * f, 0.9 + f)
    }
    g.globalAlpha = 1
  }

  // The nearest things: plants that sway, and warm specks in the air.
  function front(g, at, sink) {
    var t = kit.still || kit.light() >= 3 ? 0 : at / 1000
    g.save()
    g.translate(1280, 720 + (sink || 0))
    g.rotate(Math.sin(t * 0.8) * 0.012)
    g.drawImage(art.plants, -420, -190, 440, 190)
    g.restore()
    if (kit.still || kit.light() >= 1) return
    for (var i = 0; i < 24; i++) {
      var p = art.flecks[i]
      var x = p[0] * W + Math.sin(t + p[1] * 8) * 10
      var y = 90 + p[1] * 555 - Math.sin(t * 0.5 + p[0] * 7) * 9
      g.globalAlpha = 0.2 + p[3] * 0.4
      g.fillStyle = '#fff0bc'
      g.fillRect(x, y, 1.6 + p[4] * 1.6, 1.6 + p[4] * 1.6)
    }
    g.globalAlpha = 1
  }

  function octopus(g, at, isGlad) {
    var hop = kit.still ? 0 : isGlad ? Math.abs(Math.sin(at / 130)) * 15 : Math.sin(at / 520) * 1.6 + 1.6
    shadow(g, 1148, 474, 42 - hop, 8)
    g.drawImage(art.octopus[isGlad ? 1 : 0], 1102, 397 - hop, 92, 92)
  }

  function coconut(g, x, y, r, spin) {
    g.save()
    g.translate(x, y)
    g.rotate(kit.still ? 0 : spin)
    g.drawImage(art.ball, -r, -r, r * 2, r * 2)
    g.restore()
  }

  function pinAt(g, x, y, size, turn, squash) {
    g.save()
    g.translate(x, y)
    if (turn) g.rotate(turn)
    g.scale(size, size * squash)
    g.drawImage(art.pin, -34, -109, 68, 114)
    g.restore()
  }

  // --- Who bowls: each their own animal, by the colour of their seat ---

  var known = {} // The seats of whoever has been in this game, for when they leave.
  function bowlers(view) {
    var players = view.players || []
    var ids = view.roster || []
    var taken = {}
    var all = ids.map(function (id, i) {
      var player = null
      for (var n = 0; id && n < players.length; n++) if (players[n].id === id) player = players[n]
      if (player && player.colorSlot >= 0) known[id] = player.colorSlot % 8
      var slot = id && known[id] !== undefined ? known[id] : null
      if (slot !== null) taken[slot] = true
      return {
        slot: slot, isAway: Boolean(id) && !player,
        name: player && kit.name(player) || view.names && view.names[id] || 'Player ' + (i + 1)
      }
    })
    all.forEach(function (one) {
      for (var n = 0; one.slot === null && n < 8; n++) if (!taken[n]) { one.slot = n; taken[n] = true }
      if (one.slot === null) one.slot = 0
    })
    return all
  }

  // --- The scorecard ---

  function marksOf(code) {
    var number = Math.floor(code / 1000), rolls = []
    for (var i = 0; number > 0 && i < 3; i++) {
      var n = number % 13
      rolls.push(n === 12 ? 'X' : n === 11 ? '/' : n === 1 ? '\u2013' : String(n - 1))
      number = Math.floor(number / 13)
    }
    return rolls
  }

  function turnOf(name) { return name + (/s$/i.test(name) ? '\u2019' : '\u2019s') + ' turn' }

  // Everything on the left that says whose turn it is. It's painted when it changes, and else it's one picture.
  var CARD_W = 460
  var CARD_H = 560
  function drawCard(g, said) {
    var words = kit.words
    words(g, said.frame, 2, 34, 28, { colour: C.gold, room: 430 })
    words(g, said.title, 0, 100, 64, { style: 'display', room: 440 })
    words(g, said.ask, 2, 154, 38, { colour: C.mint, room: 440 })
    var top = 182
    var many = said.cells.length
    var wide = 420 / many
    said.cells.forEach(function (cell, i) {
      var x = i * wide
      var isNow = cell.isNow
      B.rect(g, x + 2, top, wide - 8, 86, 12, isNow ? '#ffd68e' : '#fff2d1', '#46313d', 2.4)
      P(g, [[x + 12, top + 43], [x + wide - 18, top + 43]], null, 'rgba(70,49,61,0.35)', 1.6)
      var room = (wide - 14) / Math.max(2, cell.marks.length)
      cell.marks.forEach(function (mark, j) {
        words(g, mark, x + wide / 2 - 2 + (j - (cell.marks.length - 1) / 2) * room, top + 34, 32, { align: 'center', colour: mark === 'X' || mark === '/' ? '#b23a4b' : '#46313d' })
      })
      if (cell.total) words(g, cell.total, x + wide / 2 - 2, top + 76, 31, { align: 'center', colour: '#46313d', room: wide - 14 })
    })
    top += 110
    var high = Math.min(60, (said.later ? 218 : 252) / said.rows.length)
    said.rows.forEach(function (row, i) {
      var y = top + i * high
      if (row.isNow) B.rect(g, -8, y, 436, high - 3, 14, 'rgba(255,236,196,0.2)')
      g.globalAlpha = row.isAway ? 0.5 : 1
      if (said.hasHeads) story.figure(row.slot).head(g, 24, y + high * 0.52, Math.min(44, high))
      words(g, row.name, 60, y + high * 0.5 + 12, 34, { room: 260, colour: row.isNow ? C.gold : C.cream })
      words(g, row.score, 414, y + high * 0.5 + 14, 40, { style: 'display', align: 'right', colour: row.isNow ? C.gold : C.cream })
      g.globalAlpha = 1
    })
    if (said.later) words(g, said.later, 2, top + said.rows.length * high + 28, 28, { colour: C.mint, room: 430 })
  }

  var card = null
  function column(g, said, alpha) {
    var key = JSON.stringify(said) + story.lettersReady()
    if (!card || card.key !== key) {
      if (!card) card = { canvas: B.layer(CARD_W, CARD_H, function () {}) }
      card.key = key
      var c = card.canvas.getContext('2d')
      c.clearRect(0, 0, CARD_W, CARD_H)
      c.save()
      c.translate(10, 0)
      drawCard(c, said)
      c.restore()
    }
    g.globalAlpha = alpha
    g.drawImage(card.canvas, 54, 38)
    g.globalAlpha = 1
  }

  // Whoever came in after the first roll.
  function laterOnes(view) {
    var names = (view.later || []).map(function (id) {
      return (view.players || []).filter(function (one) { return one.id === id }).map(kit.name)[0]
    }).filter(Boolean)
    return names.length === 0 ? '' : names.length > 2 ? names.length + ' more bowl in the next game' : names.join(' and ') + (names.length === 1 ? ' bowls' : ' bowl') + ' in the next game'
  }

  function sayCard(view, values, all, row) {
    var phase = values[0], frameNo = values[2], d = values[3], cards = values[6]
    var num = d[10]
    var name = all[row].name
    var mine = cards[row]
    var rolls = marksOf(mine[frameNo] || 0).length
    var ask = phase === FINISH ? 'Now the scores' : phase === NEXT ? (d[6] ? 'Hold still for 3 seconds' : 'Step up and raise a hand')
      : d[6] === 2 && phase !== ROLL ? 'Arm down, then swing forward'
        : phase === SETTLE ? 'Hands down, hold still' : phase === AIM ? 'Lean to aim, then swing!' : phase === ROLL ? 'There it goes!' : ' '
    var from = clamp(frameNo - 2, 0, Math.max(0, num - 5))
    return {
      hasHeads: story.warmFigures(),
      frame: phase === FINISH ? 'LAST FRAME' : (frameNo + 1 === num ? 'LAST FRAME' : 'FRAME ' + (frameNo + 1) + ' OF ' + num) + (phase !== NEXT && phase < REACT ? '  \u00b7  ROLL ' + (rolls + 1) : ''),
      title: phase === FINISH ? 'That\u2019s it!' : turnOf(name),
      ask: ask,
      later: laterOnes(view),
      cells: [0, 1, 2, 3, 4].slice(0, num).map(function (i) {
        var code = mine[from + i] || 0
        return { isNow: from + i === frameNo, marks: marksOf(code), total: code % 1000 ? String(code % 1000 - 1) : '' }
      }),
      rows: all.map(function (one, i) {
        return { slot: one.slot, name: one.name, score: String(values[8][i]), isNow: i === row && phase !== FINISH, isAway: one.isAway }
      })
    }
  }

  // --- Big words on the left, while the camera is at the pins ---

  function shout(g, main, sub, age, style) {
    var t = kit.still ? 1 : clamp(age / 260, 0, 1)
    g.save()
    // It comes when the words before it have gone, and goes while the camera leaves the pins.
    g.globalAlpha = clamp(t * 1.6, 0, 1) * (kit.still ? 1 : play.phase === ROLL ? 1 - play.here : clamp((play.close - 0.35) / 0.3, 0, 1))
    g.translate(80, 330)
    var s = kit.still ? 1 : 0.72 + 0.28 * pop(t)
    g.scale(s, s)
    if (style !== 'plain') g.drawImage(art.twigs, -4, -176, 170, 46)
    kit.words(g, main, -4, 0, style === 'plain' ? 104 : 142, { style: style === 'plain' ? 'display' : 'italic', colour: style === 'plain' ? C.cream : C.gold, room: 478 })
    if (sub) kit.words(g, sub, 4, style === 'plain' ? 68 : 78, 40, { room: 520 })
    g.restore()
  }

  // A row of paper bits and stars that fly from the pins.
  function burst(g, age, x, y, wide, count) {
    if (kit.still || age < 0 || age > 1900) return
    var t = age / 1000
    var many = kit.light() >= 2 ? count / 2 : count
    g.globalAlpha = clamp(1 - (t - 0.05) / 0.55, 0, 1) * 0.8
    if (t < 0.6) g.drawImage(art.dust, x - wide * (0.55 + t * 0.6), y - wide * (0.36 + t * 0.4), wide * (1.1 + t * 1.2), wide * (0.6 + t * 0.9))
    for (var i = 0; i < many; i++) {
      var p = art.flecks[i % 47]
      var angle = -0.2 - p[0] * Math.PI * 0.85
      var spread = Math.min(1, t * 2.2) * wide * (0.2 + p[1])
      var px = x + Math.cos(angle) * spread
      var py = y + Math.sin(angle) * spread + t * t * 120
      g.globalAlpha = clamp(1 - t / (0.95 + p[2] * 0.9), 0, 1)
      if (i % 5 === 0) B.star(g, px, py, 7 + p[1] * 12, C.cream)
      else {
        g.save()
        g.translate(px, py)
        g.rotate(i + t * 6)
        g.fillStyle = [C.cream, '#f59c88', '#ffe0a2', '#bfe6d2'][i % 4]
        g.fillRect(-4, -2, p[1] * 11 + 5, 3 + p[2] * 3)
        g.restore()
      }
    }
    g.globalAlpha = 1
  }

  // Only for a strike: paper shot up from both sides of the lane, turning over and over on its way down.
  function paper(g, age) {
    if (kit.still || age < 60 || age > 3400) return
    var many = kit.light() >= 2 ? 18 : 36
    for (var i = 0; i < many; i++) {
      var p = art.flecks[(i * 5 + 3) % 47]
      var t = (age - 60 - p[4] * 140) / 1000
      if (t <= 0) continue
      var way = i % 2 ? -1 : 1
      // Up fast, and from its highest place slowly down.
      var top = 0.42 + p[3] * 0.2
      var y = t < top ? mix(500, 50 + p[0] * 250, out(t / top)) : 50 + p[0] * 250 + (t - top) * (95 + p[1] * 75) + (t - top) * (t - top) * 22
      var x = (way > 0 ? 560 : 1130) + way * out(t / 0.9) * (40 + p[1] * 420) + Math.sin(t * 2.6 + i) * 22
      g.save()
      g.globalAlpha = clamp((3.34 - t) / 0.7, 0, 1)
      g.translate(x, y)
      g.rotate(Math.sin(t * 2.1 + i * 1.7) * 0.9 + i)
      g.scale(1, Math.max(0.16, Math.abs(Math.cos(t * (4 + p[2] * 3) + i))))
      g.fillStyle = PAPER[i % PAPER.length]
      g.fillRect(-9 - p[2] * 4, -6.5, 18 + p[2] * 8, 13)
      g.restore()
    }
    g.globalAlpha = 1
  }
  var PAPER = ['#f2705f', C.gold, C.mint, C.cream, '#f7a3b4', '#5bb0c9']

  // --- The game as it goes ---

  var play // What this page remembers between two pictures. The numbers of the game are in every frame.
  function anew() {
    play = {
      close: 0, here: 1, tookAt: null, before: null, who: story.follower(), row: null, since: 0, hand: null, launch: null, fell: [], rack: 0, rackAt: -1e9,
      downAt: null, side: 1, gave: null, ghost: null, savedAt: 0, saidAt: -1e9, phase: null
    }
  }

  function isSplit(mask) {
    if (mask & 1) return false
    // Which stand beside or right behind each other.
    var near = [[1, 2], [0, 2, 3, 4], [0, 1, 4, 5], [1, 4, 6, 7], [1, 2, 3, 5, 7, 8], [2, 4, 8, 9], [3, 7], [3, 4, 6, 8], [4, 5, 7, 9], [5, 8]]
    var left = []
    for (var i = 0; i < 10; i++) if (mask & (1 << i)) left.push(i)
    if (left.length < 2) return false
    var found = [left[0]]
    for (var n = 0; n < found.length; n++) near[found[n]].forEach(function (j) { if (left.indexOf(j) >= 0 && found.indexOf(j) < 0) found.push(j) })
    return found.length < left.length
  }

  // Which of the ten each four numbers are: only those of this rack are sent.
  function pinsOf(flat, mask) {
    var list = []
    for (var i = 0, n = 0; i < 10; i++) if (mask & (1 << i)) list.push({ i: i, at: 4 * n++ })
    return list.filter(function (pin) { return pin.at + 3 < flat.length })
  }

  // Each falls to its own side of the lane, so ten of them fan out and don't lie in one heap.
  var FALLS = [1, -1, 1, -1, -1, 1, -1, -1, 1, 1]
  // A pin that's hit flies, turns over and lies down. Where it stands and lies is the game's.
  function drawPin(g, i, x, z, tilt, at, strikeAge, gone) {
    var p = project(x, z)
    var way = FALLS[i]
    if (tilt <= 0) {
      play.fell[i] = null
      var drop = kit.still ? 1 : clamp((at - play.rackAt - i * 34) / 330, 0, 1)
      if (drop <= 0) return
      var lift = (1 - drop) * (1 - drop) * 150
      shadow(g, p[0] + 5, p[1], 25 * drop, 7 * drop)
      pinAt(g, p[0], p[1] - lift, p[2] * 1.02, 0, drop < 1 ? 1 : 1 + 0.07 * Math.max(0, 1 - (at - play.rackAt - i * 34 - 330) / 140) * -1)
      return
    }
    if (gone >= 1) return
    if (!play.fell[i]) play.fell[i] = tilt > 0.9 ? at - 5000 : at
    var r = art.flecks[i + 3]
    var age = (at - play.fell[i]) / 1000
    var long = 0.62 + r[0] * 0.3
    var u = kit.still ? 1 : clamp(age / long, 0, 1)
    var high = (42 + r[1] * 56) * (way > 0 ? 0.8 : 1) * (1 + 0.65 * ease(strikeAge / 220))
    var air = 4 * high * u * (1 - u)
    if (u >= 1 && age < long + 0.24 && !kit.still) {
      var b = (age - long) / 0.24
      air = 4 * 11 * b * (1 - b)
    }
    var px = clamp(p[0] + way * (10 + 46 * r[2]) * out(u), 838, 1012)
    var turn = way * (1.5 + (r[3] > 0.35 ? Math.PI * 2 : 0)) * (u < 1 ? out(u * 0.92) / out(0.92) : 1)
    g.globalAlpha = 1 - gone
    shadow(g, px + 4, p[1], 26 + 12 * (1 - air / 220), 7)
    pinAt(g, px, p[1] - air - 6 * u, p[2] * 1.02, turn, 1)
    g.globalAlpha = 1
  }

  function aimDots(g, aim, at) {
    var x = aim / 100
    var t = kit.still ? 0 : at / 260
    for (var i = 1; i < 9; i++) {
      var z = i * 0.92
      var p = project(x * (0.42 + 0.48 * z / 8.4), z)
      var isLit = Math.floor(t) % 8 === 8 - i
      O(g, p[0], p[1], (isLit ? 13 : 10) * p[2], (isLit ? 6 : 4.6) * p[2], isLit ? '#ffffff' : '#fff6cf', '#a4604f', 2)
    }
    var tip = project(x * 0.9, 7.9)
    P(g, [[tip[0], tip[1] - 17], [tip[0] + 17, tip[1] + 5], [tip[0], tip[1] - 1], [tip[0] - 17, tip[1] + 5], []], '#ffe08f', '#8c4a45', 2.6)
  }

  // For somebody who has waited for a while: a small one shows how.
  function coach(g, slot, sits, at) {
    var x = 1120, y = 566
    B.rect(g, x - 98, y - 160, 196, 224, 26, 'rgba(255,242,209,0.96)', C.ink, 3)
    var t = kit.still ? 0.8 : at % 2300 / 2300
    var poses = story.poses
    var base = sits ? poses.sit : poses.stand
    var back = sits ? withArm(poses.sit, [88, -138], [98, -92]) : withArm(poses.stand, [84, -134], [92, -86])
    var up = withArm(sits ? poses.sit : poses.stand, [92, -196], [72, -236])
    var pose = t < 0.25 ? story.between(base, back, ease(t * 4)) : t < 0.42 ? story.between(back, up, out((t - 0.25) / 0.17)) : t < 0.7 ? up : story.between(up, base, ease((t - 0.7) / 0.3))
    g.save()
    g.translate(x - 6, y + 44)
    g.scale(0.62, 0.62)
    story.figure(slot).draw(g, pose, { face: 'smile', seat: sits, front: 1 })
    g.restore()
    P(g, [[x + 78, y - 34], [x + 98, y - 74, x + 78, y - 118]], null, '#c4574f', 6)
    P(g, [[x + 64, y - 108], [x + 74, y - 128], [x + 92, y - 113], []], '#c4574f', '#c4574f', 3)
  }
  function withArm(pose, elbow, palm) {
    var p = pose.slice()
    p[4] = elbow
    p[6] = palm
    return p
  }

  var STAND_X = 660
  var STAND_Y = 648
  var STAND = 1.14

  // Whoever is in front of the camera, and where their throwing hand is. Null when nobody is there.
  function bowler(g, one, slot, d, at, enter, alpha, face) {
    var person = one && one.here ? one.points : null
    var pose = play.who.see(person, at, person && one.size && one.size[0])
    if (!kit.still) alpha *= play.who.here
    if (!pose || alpha <= 0) return null
    // It stays in the hand that threw last until the other one swings. Both arms move in a swing, and the higher one is it.
    if (d[11] >= 0 && d[11] !== play.side && pose[5 + d[11]][1] < pose[6 - d[11]][1] - 14) { play.side = d[11]; play.gave = at }
    var hand = play.side
    var x = STAND_X - 90 * (1 - enter)
    var size = STAND
    // A throw goes through the whole body. The arms stay the player's own.
    var lunge = play.launch && !kit.still ? lungeAt(at - play.launch.at) : 0
    if (lunge > 0 && !play.who.sits) pose = lunged(pose, lunge)
    if (enter > 0 && enter < 1 && play.phase < ROLL && !play.who.sits) pose = walking(pose, at, 1 - enter)
    // Half there, it's one picture that's half there. Painted part by part, its bones would show.
    var to = alpha < 1 ? ghost() : g
    shadow(to, x + 8, STAND_Y + 2, 108 * size, 17)
    if (kit.light() < 2) shadow(to, x + 10, STAND_Y + 1, 66 * size, 9)
    to.save()
    to.translate(x, STAND_Y)
    to.scale(size, size)
    story.figure(slot).draw(to, pose, { face: face, at: kit.still ? 0 : at, seat: play.who.sits, look: play.who.look, front: hand })
    to.restore()
    if (to !== g) {
      g.globalAlpha = alpha
      g.drawImage(to.canvas, 0, 0, W, H)
      g.globalAlpha = 1
    }
    var in1 = held(pose, hand)
    if (play.gave && at - play.gave < 160) {
      var in0 = held(pose, 1 - hand)
      var t = ease((at - play.gave) / 160)
      in1 = [mix(in0[0], in1[0], t), mix(in0[1], in1[1], t)]
    }
    return [x + in1[0] * size, STAND_Y + in1[1] * size, alpha]
  }
  function ghost() {
    if (!play.ghost) play.ghost = B.layer(W, H, function () {}).getContext('2d')
    play.ghost.clearRect(0, 0, W, H)
    return play.ghost
  }
  function held(pose, hand) {
    var palm = pose[5 + hand]
    var elbow = pose[3 + hand]
    var angle = Math.atan2(palm[1] - elbow[1], palm[0] - elbow[0])
    return [palm[0] + Math.cos(angle) * 20, palm[1] + Math.sin(angle) * 20]
  }
  function lungeAt(ms) { return ms < 420 ? ease(ms / 150) : 1 - ease((ms - 420) / 520) }
  // Towards the lane, whichever arm it was. That arm goes on in the way it was thrown, and the other one stays theirs.
  function lunged(pose, much) {
    var to = story.poses.fling
    var over = [mix(pose[1][0], to[1][0], much) - pose[1][0], mix(pose[1][1], to[1][1], much) - pose[1][1]]
    return pose.map(function (p, i) {
      if (i >= 3 && i <= 6) {
        var free = [p[0] + over[0], p[1] + over[1]]
        var by = i % 2 === (play.side ? 0 : 1) ? much * 0.85 : much * 0.3
        return [mix(free[0], to[i][0], by), mix(free[1], to[i][1], by)]
      }
      return [mix(p[0], to[i][0], much), mix(p[1], to[i][1], much)]
    })
  }
  // Steps for the way up to the line. The camera's feet are wherever the player waits.
  function walking(pose, at, much) {
    var a = Math.sin(at / 78)
    var strong = Math.min(1, much * 3)
    var bob = -Math.abs(a) * 5 * strong
    return pose.map(function (p, i) {
      if (i < 9) return [p[0] + 5 * strong, p[1] + bob]
      var lift = Math.max(0, i % 2 ? a : -a) * strong
      return i < 11 ? [p[0] + lift * 12, p[1] - lift * 10] : [p[0] + lift * 14, p[1] - lift * 20]
    })
  }

  function scene(g, close, at) {
    if (close <= 0) g.drawImage(art.play, 0, 0, W, H)
    else if (close >= 1) g.drawImage(art.near, 0, 0, W, H)
    else {
      g.drawImage(art.cove, CLOSE_X * close, CLOSE_Y * close, W * (1 + (CLOSE - 1) * close), H * (1 + (CLOSE - 1) * close))
      g.drawImage(art.dusk, 0, 0, W, H)
    }
  }

  function draw(g, now) {
    var values = now.newest, phase = values[0], row = values[1], d = values[3], cards = values[6]
    var at = now.at
    if (!d || !cards || !cards[row]) { scene(g, 0, at); alive(g, at); front(g, at); return }
    if (!play) anew()
    if (phase === FINISH && cards[play.row]) row = play.row // Whoever rolled last stays there for the end.
    var all = bowlers(now.view)
    var dt = clamp(at - (play.before === null ? at : play.before), 0, 100)
    play.before = at
    var from = now.from.length ? now.from : values
    var to = now.to[0] === phase && now.to[3][3] === d[3] ? now.to : values
    var same = !kit.still && from[3] && from[3][3] === d[3] && from[0] >= ROLL === to[0] >= ROLL
    var share = same ? now.mix : 1
    var tick = from[0] === phase && same ? mix(from[3][0], to[3][0], share) : to[3][0]
    var cue = d[2]
    var isStrike = phase === REACT && cue === STRIKE

    if (play.phase !== phase || play.row !== row) {
      if (play.row !== row) {
        if (play.row !== null) kit.change()
        play.since = at
        play.who.forget()
      }
      if (phase === ROLL) play.launch = { at: at, from: play.hand }
      if (phase !== ROLL && phase !== REACT) { play.launch = null; play.downAt = null }
      if (phase === REACT) play.saidAt = at
      play.phase = phase
      play.row = row
    }
    // A full rack after a smaller one comes down onto the lane.
    var mask = to[3][4]
    var standing = phase < ROLL ? mask : 0
    if (phase < ROLL && standing !== play.rack) {
      if (standing === ALL && play.rack !== 0) play.rackAt = at
      if (play.rack === 0) play.rackAt = at - 5000
      play.rack = standing
    }

    // All that stood are down, and it was the first of its rack: that's a strike before the game has said so.
    var marks = marksOf(cards[row][values[2]] || 0)
    var last = marks[marks.length - 1]
    var isFresh = mask === ALL && (marks.length === 0 || last === 'X' || last === '/')
    if (phase === ROLL && d[7] === 10 && isFresh && play.downAt === null) { play.downAt = at; kit.sound('strike') }
    if (isStrike && play.downAt === null) play.downAt = at
    var strikeAge = play.downAt === null ? -1 : at - play.downAt

    var ball = to[4]
    var bx = 0, bz = 0
    if (ball.length) {
      var was = same && from[4] && from[4].length ? from[4] : ball
      bx = mix(was[0], ball[0], share) / 100
      bz = mix(was[1], ball[1], share) / 100
    }
    var aim = 0
    if (phase === ROLL && bz > 4.6) aim = 1
    if (phase === REACT && (isStrike ? tick < 48 : tick < 27)) aim = 1
    if (kit.still) play.close = 0
    else {
      play.close += (aim - play.close) * (1 - Math.exp(-dt / (aim ? 150 : 190)))
      if (Math.abs(aim - play.close) < 0.004) play.close = aim
    }
    var close = play.close
    var shake = kit.still || strikeAge < 0 || strikeAge > 260 ? 0 : Math.sin(strikeAge * 0.075) * (1 - strikeAge / 260) * 5

    scene(g, close, at)
    g.save()
    g.translate(CLOSE_X * close, CLOSE_Y * close + shake)
    g.scale(1 + (CLOSE - 1) * close, 1 + (CLOSE - 1) * close)
    alive(g, at)
    if (strikeAge >= 0 && strikeAge < 500 && !kit.still) {
      var ring = out(strikeAge / 460)
      g.globalAlpha = 0.8 * (1 - strikeAge / 500)
      O(g, 938, 420, 50 + ring * 210, 12 + ring * 46, null, '#fff3c4', 3)
      O(g, 938, 420, 30 + ring * 140, 8 + ring * 31, null, '#ffcf94', 2)
      g.globalAlpha = 1
    }
    octopus(g, at, isStrike || strikeAge > 200 || phase === REACT && cue === SPARE)

    var gone = phase === FINISH ? 1 : phase === REACT && !kit.still ? clamp((tick - (isStrike ? 54 : cue === SPARE ? 46 : 38)) / 9, 0, 1) : 0
    var list = pinsOf(to[5], mask).map(function (pin) {
      var a = pin.at
      var p = to[5].slice(a, a + 4)
      if (same && from[5] && from[5].length === to[5].length) p = p.map(function (v, j) { return mix(from[5][a + j], v, share) })
      return { z: p[1] / 100, draw: function () { drawPin(g, pin.i, p[0] / 100, p[1] / 100, p[2] / 100, at, strikeAge, gone) } }
    })
    if (ball.length && phase === ROLL && bz < 11.3) list.push({ z: bz, draw: function () { rolling(g, bx, bz, ball[2], at) } })
    list.sort(function (a, b) { return b.z - a.z })
    list.forEach(function (one) { one.draw() })
    if (phase === AIM && !now.isStill) aimDots(g, d[5], at)

    var face = isStrike || phase === REACT && cue === SPARE || phase === FINISH ? 'cheer' : phase === REACT && (cue === GUTTER || cue === MISS) ? 'oh' : phase === AIM || phase === ROLL ? 'focus' : 'smile'
    g.restore()

    // Whoever bowls steps up, throws, and makes room for the pins: where they stand, and before the camera moves much, or they
    // would go through their own scorecard. The words beside them come and go at the same time.
    var isSaved = phase === ROLL && Boolean(d[8] && ball[2])
    if (kit.still) play.here = 1
    else play.here = clamp(play.here + (aim || isSaved || phase === ROLL && bz > 3.4 || close > 0.22 ? -dt / 130 : dt / 260), 0, 1)
    var enter = kit.still ? 1 : out((at - play.since) / 620)
    // One after the other: two animals that melt into each other are neither.
    var arrives = enter < 1 ? clamp(enter * 1.7 - 0.2, 0, 1) * kit.comes() : 1
    var hand = bowler(g, now.people[0], all[row].slot, d, at, enter, play.here * arrives, face)
    if (hand && phase < ROLL) {
      play.hand = hand
      if (phase === NEXT) play.tookAt = null
      else {
        if (play.tookAt === null) play.tookAt = at
        g.globalAlpha = hand[2]
        coconut(g, hand[0], hand[1], 31 * (kit.still ? 1 : out((at - play.tookAt) / 200)), Math.sin(at / 700) * 0.2 - 0.4)
        g.globalAlpha = 1
      }
    }

    if (isSaved) {
      if (!play.savedAt) play.savedAt = at
      splash(g, d[8], at)
    }
    if (strikeAge >= 0) { burst(g, strikeAge, 830, 430, 330, 47); paper(g, strikeAge) }
    else if (phase === REACT && cue === SPARE) burst(g, at - play.saidAt, 830, 430, 250, 30)

    front(g, at, 70 * close)
    if (now.ms < 0) return
    if (now.isStill) return // The camera has something to say, in the middle of the picture.
    if (!isSaved) play.savedAt = 0
    var isNear = close > 0.35 || kit.still
    var isCalled = isSaved || isNear && (strikeAge >= 0 || phase === REACT) || strikeAge >= 0 && phase === ROLL
    var words = play.here * kit.comes()
    if (!isCalled && words > 0 && !(phase === REACT && at - play.saidAt < 700)) column(g, sayCard(now.view, values, all, row), words)
    if (d[6] === 2 && (phase === SETTLE || phase === AIM)) coach(g, all[row].slot, play.who.sits, at)
    if (!isCalled) return
    if (isSaved) shout(g, 'Back in!', 'What a bounce', at - play.savedAt)
    else if (strikeAge >= 0) shout(g, 'Strike!', 'All ten pins', strikeAge)
    else call(g, cue, d[1], pinsOf(to[5], mask), to[5], marks, at - play.saidAt)
  }

  function call(g, cue, count, pins, flat, marks, age) {
    var left = 0
    pins.forEach(function (pin) { if (flat[pin.at + 2] === 0) left |= 1 << pin.i })
    if (cue === SPARE) shout(g, 'Spare!', 'All of them, in two', age)
    else if (cue === GUTTER) shout(g, 'Gutter!', 'The next one will roll', age, 'plain')
    else if (cue === MISS) shout(g, 'So close!', (left & (left - 1)) ? 'They\u2019re still standing' : 'It\u2019s still standing', age, 'plain')
    else if (cue !== STRIKE) {
      var first = marks.length === 1 && isSplit(left)
      shout(g, count === 1 ? '1 pin' : count + ' pins', first ? 'A split! Two in one?' : left && marks.length === 1 ? 'One more roll' : 'Nice rolling', age, 'plain')
    }
  }

  function rolling(g, x, z, way, at) {
    var p = project(x, z)
    var inGutter = way === 1 || way === -1
    var r = (15 + 27 * p[3]) * (inGutter ? 0.86 : 1)
    var y = p[1] - r * (inGutter ? 0.55 : 0.92)
    var px = p[0]
    var fly = play.launch && play.launch.from && !kit.still ? clamp((at - play.launch.at) / 330, 0, 1) : 1
    shadow(g, px + 5, p[1] + 1, r * 1.15 * (0.5 + fly / 2), r * 0.3)
    if (fly < 1) {
      var t = ease(fly)
      px = mix(play.launch.from[0], px, t)
      y = mix(play.launch.from[1], y, t * t) - 26 * Math.sin(fly * Math.PI)
      r = mix(31, r, t)
    }
    coconut(g, px, y, r, z * 3.1)
  }

  function splash(g, side, at) {
    if (kit.still) return
    var x = side > 0 ? 1060 : 610
    var t = (at - (play.savedAt || at)) / 1000
    if (t > 0.9) return
    for (var i = 0; i < 9; i++) {
      var p = art.flecks[i]
      g.globalAlpha = clamp(1 - t / 0.9, 0, 1)
      O(g, x + (p[0] - 0.5) * 190 * t * 1.6, 430 - 210 * t * (0.6 + p[1]) + 330 * t * t, 4 + p[2] * 5, 4 + p[2] * 5, i % 2 ? '#ffe3ac' : '#f6b98a')
    }
    g.globalAlpha = 1
  }

  // --- The first thing they see ---

  var TITLE = [['Coconut', 'display', 131, 283, C.cream], ['Bowling', 'italic', 148, 420, C.gold]]

  function letters(g, text, style, size, x, y, colour, at, from) {
    var probe = { style: style, colour: colour }
    for (var i = 0; i < text.length; i++) {
      var t = kit.still ? 1 : clamp((at - from - i * 42) / 420, 0, 1)
      if (t <= 0) continue
      var dy = kit.still ? 0 : (1 - pop(t)) * 70 + Math.sin(at / 560 + i * 0.55) * 3.2
      g.globalAlpha = clamp(t * 2.4, 0, 1)
      kit.words(g, text.charAt(i), x + story.widthTo(g, text, i, size, style), y + dy, size, probe)
    }
    g.globalAlpha = 1
  }

  function demo(g, ms, view) {
    var at = kit.still ? 1500 : ms
    var all = bowlers(view)
    if (at < 60 || !play) anew()
    g.drawImage(art.play, 0, 0, W, H)
    alive(g, at)
    // The pins hop into their places while the letters land.
    for (var r = 3; r >= 0; r--) {
      for (var c = 0; c <= r; c++) {
        var i = r * (r + 1) / 2 + c
        var p = project((c - r / 2) * 0.76, 8.4 + r * 0.67)
        var t = kit.still ? 1 : clamp((at - 260 - i * 45) / 380, 0, 1)
        if (t <= 0) continue
        shadow(g, p[0] + 5, p[1], 25 * t, 7 * t)
        pinAt(g, p[0], p[1] - (1 - pop(t)) * 90, p[2] * 1.02, 0, 1)
      }
    }
    octopus(g, at, at % 5200 > 3900)

    // The first bowler throws a coconut from hand to hand and can't wait.
    var poses = story.poses
    var beat = at % 2600 / 2600
    var up = Math.sin(clamp((beat - 0.2) / 0.42, 0, 1) * Math.PI)
    var dip = Math.sin(clamp((beat - 0.02) / 0.24, 0, 1) * Math.PI)
    var pose = story.between(poses.lean, poses.hold, 0.35 + 0.3 * Math.sin(at / 640))
    if (kit.still) up = dip = 0
    pose = pose.map(function (q, n) { return [q[0], q[1] + (n < 9 ? dip * 7 : 0)] })
    var palm = [-92, -126 + dip * 20 - up * 16]
    pose[3] = [-76, -138 + dip * 10]
    pose[5] = palm
    var wave = Math.sin(at / 170) * 14
    pose[4] = [98, -178]
    pose[6] = [122 + (kit.still ? 0 : wave), -226]
    var x = 918 + 40 * (kit.still ? 0 : 1 - out(at / 520)) * 5
    var size = 1.34
    shadow(g, x + 10, 648, 128, 19)
    g.save()
    g.translate(x, 646)
    g.scale(size, size)
    story.figure(all.length ? all[0].slot : view.slots[0]).draw(g, pose, { face: up > 0.4 ? 'cheer' : 'smile', at: kit.still ? 0 : at, look: -0.5 + up * 0.3, front: 0 })
    g.restore()
    coconut(g, x + (palm[0] - 2) * size, 646 + (palm[1] - 30) * size - up * 128, 40, at / 420)

    front(g, at)
    var show = kit.still ? 1 : clamp(at / 300, 0, 1)
    g.globalAlpha = show
    g.drawImage(art.twigs, 72, 112, 176, 47)
    B.star(g, 160, 138, 13 + (kit.still ? 0 : Math.sin(at / 300) * 2), C.gold)
    g.globalAlpha = 1
    TITLE.forEach(function (line, n) { letters(g, line[0], line[1], line[2], n ? 74 : 72, line[3], line[4], at, n * 170) })
    var under = kit.still ? 1 : ease((at - 520) / 420)
    if (under > 0) {
      g.globalAlpha = under
      P(g, [[86, 466], [86 + 110 * under, 471, 86 + 240 * under, 470, 86 + 366 * under, 465]], null, '#eab27d', 2.4)
      B.star(g, 86 + 384 * under, 465, 9, C.gold)
      kit.words(g, 'Swing an arm to roll', 84, 522, 42, { colour: C.mint })
      kit.words(g, 'Press OK to start now', 84, 576, 30, { room: 400 })
      g.globalAlpha = 1
    }
  }

  // --- The end, with everybody on the lane ---

  function drum(g, x, y, wide, high, isFirst) {
    var body = isFirst ? '#d9925f' : '#a08593'
    shadow(g, x + 5, y + high + 10, wide * 0.66, 17)
    P(g, [[x - wide / 2, y], [x + wide / 2, y], [x + wide * 0.49, y + high], [x + wide * 0.28, y + high + 12, x - wide * 0.25, y + high + 13, x - wide * 0.49, y + high], []],
      G(g, x - wide / 2, y, x + wide / 2, y + high, [[0, body], [0.43, body], [1, isFirst ? '#a5614e' : '#6f5a72']]), '#603f4c', 3)
    O(g, x, y, wide / 2, 14, isFirst ? '#ffd09a' : '#d9b6ba', '#603f4c', 3)
  }

  function scoresOf(list) { return list.map(function (one) { return one.score }).sort(function (a, b) { return a - b }).join() }

  // Best first. The last view of the game knows it all. Without one, on a page that came later, the line of the results does.
  function endOf(view, last) {
    var from = last && last.result ? last : view.result ? view : null
    var said = String(view.moment && view.moment.text || '').split(/\s+\u00b7\s+/).map(function (part) {
      var found = /^(.*) (\d+)$/.exec(part)
      return found && { name: found[1], score: Number(found[2]), slot: null }
    }).filter(Boolean)
    var list
    // Skipped before anybody rolled, there are no scores yet.
    if (from) {
      list = bowlers(from).map(function (one, i) { return { name: one.name, slot: one.slot, score: from.result.scores && from.result.scores[i] || 0 } })
      // The last rolls can have been missed.
      if (said.length && scoresOf(list) !== scoresOf(said)) from = null
    }
    if (!from) {
      var taken = {}
      list = said
      // Two can have the same name, so each place is for one of them, and their points say whose it is.
      ;(view.standings || []).forEach(function (seat) {
        if (!(seat.colorSlot >= 0)) return
        var theirs = list.filter(function (one) { return one.slot === null && one.name === kit.name(seat) })
        var same = theirs.filter(function (one) { return one.score === parseInt(seat.note, 10) })
        var one = same[0] || (typeof seat.note === 'string' ? null : theirs[0])
        if (one) taken[one.slot = seat.colorSlot % 8] = true
      })
      list.forEach(function (one) {
        for (var n = 0; one.slot === null && n < 8; n++) if (!taken[n]) { one.slot = n; taken[n] = true }
      })
    }
    list = list.map(function (one, i) { one.n = i; return one }).sort(function (a, b) { return b.score - a.score || a.n - b.n }).slice(0, 6)
    return list
  }

  // For one to six of them: where they stand (from four on the first one, and how far apart), how large, and their drums.
  var ROOMS = [null, [800], [694, 898], [574, 746, 916], [180, 236], [158, 207], [154, 192]]
  var SIZES = [0, 1.12, 0.97, 0.78, 0.76, 0.66, 0.64]
  var WIDTHS = [0, 250, 196, 162, 216, 192, 180]

  var end = null // The drums and names, painted once for each result.
  function results(g, view, at, last) {
    // What stood there before the page had its buttons goes on, and doesn't come a second time.
    ending(g, view, at + (last ? restFor : 0), endOf(view, last), view.moment ? view.moment.title : null, view.endMessage || '', true, last && last.result || view.result)
  }

  function ending(g, view, at, list, title, note, hasButtons, result) {
    var many = list.length
    var best = many ? list[0].score : 0
    var tie = many > 1 && list[1].score === best
    // All of them can have rolled to the end and hit nothing. A page that came later only has the title to go by.
    var none = !best && (result ? !result.rolls : title === 'See you at the lane!')
    var isDone = !result || result.done !== false
    if (!title) title = none ? 'See you at the lane!' : !isDone ? 'Score so far' : tie ? 'Tie for first!' : list[0].name + ' wins!'
    var isWin = / wins!$/.test(title)
    var isWide = many > 3
    // Up to three stand beside the title, and more have the whole width under it.
    var places = list.map(function (one, i) {
      var isFirst = one.score === best && !none
      var rank = 0
      while (list[rank].score !== one.score) rank++
      var x = many < 4 ? ROOMS[many][i] : ROOMS[many][0] + ROOMS[many][1] * i
      var y = (many === 1 ? 462 : 450) + Math.min(rank, 4) * (isWide ? 10 : 14)
      return { one: one, isFirst: isFirst, x: x, size: SIZES[many], wide: WIDTHS[many], y: y }
    })
    var bottom = 588 // Over the page's line at the bottom left.
    var key = JSON.stringify([list, title, note, isDone]) + story.lettersReady() + kit.still
    if (!end || end.key !== key) {
      if (!end) end = { canvas: B.layer(W, H, function () {}) }
      end.key = key
      var c = end.canvas.getContext('2d')
      c.clearRect(0, 0, W, H)
      places.forEach(function (p) {
        drum(c, p.x, p.y, p.wide, bottom - p.y, p.isFirst)
        var ink = p.isFirst ? '#3b2530' : C.cream
        kit.words(c, p.one.name, p.x, p.y + 44, 30, { align: 'center', colour: ink, room: p.wide - 16 })
        kit.words(c, p.one.score, p.x, bottom - 10, Math.min(60, bottom - p.y - 52), { style: 'display', align: 'center', colour: ink, room: p.wide - 16 })
      })
    }

    g.drawImage(art.end, 0, 0, W, H)
    var t = kit.still ? 9000 : Math.max(0, at - 340) // When what was there has gone.
    if (!kit.still && kit.light() < 1) {
      for (var i = 0; i < 16; i++) {
        var f = art.flecks[i]
        g.globalAlpha = 0.45 + 0.45 * Math.sin(t / 420 + i * 1.7)
        B.star(g, 470 + f[0] * 560, 70 + f[1] * 380, 3 + f[2] * 7, i % 2 ? C.gold : C.mint)
      }
      g.globalAlpha = 1
    }
    var rise = kit.still ? 1 : out(t / 620)
    g.globalAlpha = rise
    g.drawImage(end.canvas, 0, 40 * (1 - rise), W, H)
    g.globalAlpha = 1
    places.forEach(function (p, i) {
      var come = kit.still ? 1 : clamp((t - 180 - i * 110) / 420, 0, 1)
      if (come <= 0) return
      var beat = t / 1000 * (p.isFirst ? 2.1 : 1.5) + i * 0.9
      var hop = kit.still || none ? 0 : p.isFirst ? Math.max(0, Math.sin(beat * Math.PI)) * 15 : 0
      var poses = story.poses
      var swing = kit.still ? 0.5 : 0.5 + 0.5 * Math.sin(beat * Math.PI)
      var pose = p.isFirst ? story.between(poses.stand, poses.cheer, 0.8 + 0.2 * swing)
        : i % 3 === 1 ? story.between(poses.stand, i % 2 ? poses.lean : story.swapped(poses.lean), 0.35 + 0.4 * swing)
          : story.between(poses.clap, clapped(poses.clap), swing)
      g.save()
      g.globalAlpha = clamp(come * 2, 0, 1)
      g.translate(p.x + 4, p.y - 4 - (1 - pop(come)) * 60 - hop)
      g.scale(p.size, p.size)
      story.figure(p.one.slot).draw(g, pose, { face: p.isFirst ? 'cheer' : 'smile', at: kit.still ? 0 : t + i * 400 })
      g.restore()
      if (p.isFirst && isDone && many > 1) {
        var high = p.y - 62 - 352 * p.size - (kit.still ? 0 : Math.sin(t / 380) * 4)
        g.drawImage(art.medal, p.x - 38, Math.max(isWide ? 150 : 34, high), 76, 70)
      }
    })
    front(g, t, hasButtons ? 60 : 20)

    var said = kit.still ? 1 : ease((t - 120) / 420)
    g.save()
    g.globalAlpha = said
    g.translate(0, 26 * (1 - said))
    if (isWide) {
      kit.words(g, title, 66, 128, 92, { style: 'italic', colour: C.gold, room: hasButtons ? 900 : 760 })
      if (note) kit.words(g, note, 70, 176, 30, { room: 880 })
    } else {
      g.drawImage(art.twigs, 62, 84, 176, 47)
      if (isWin && many === 1) {
        kit.words(g, 'Well bowled,', 64, 226, 74, { style: 'display' })
        kit.words(g, list[0].name + '!', 66, 330, 108, { style: 'italic', colour: C.gold, room: 520 })
      } else if (isWin) {
        kit.words(g, title.replace(/ wins!$/, ''), 64, 232, 92, { style: 'display', room: many === 3 ? 440 : 520 })
        kit.words(g, 'wins!', 66, 344, 118, { style: 'italic', colour: C.gold })
      } else {
        var cut = title.lastIndexOf(' ', Math.ceil(title.length * 0.62))
        kit.words(g, title.slice(0, cut), 64, 232, 88, { style: 'display', room: many === 3 ? 440 : 520 })
        kit.words(g, title.slice(cut + 1), 66, 336, 104, { style: 'italic', colour: C.gold, room: many === 3 ? 440 : 520 })
      }
      kit.words(g, note || (none ? 'Nobody has rolled yet' : isDone ? 'Bowling complete' : 'The card is saved'), 70, 412, 38, { colour: C.mint, room: 440 })
    }
    g.restore()
  }
  function clapped(pose) {
    var p = pose.slice()
    p[5] = [pose[5][0] - 26, pose[5][1] + 4]
    p[6] = [pose[6][0] + 26, pose[6][1] + 4]
    return p
  }

  var restFrom = null
  var restFor = 0
  function rest(g, view, at) {
    if (restFrom === null) restFrom = at
    restFor = at - restFrom
    ending(g, view, restFor, endOf(view, null), null, view.lost ? 'The camera is away. Look at your phones.' : '', false, view.result)
  }

  // --- What's heard ---

  var before = null
  function frame(values) {
    var d = values[3]
    if (!d) return
    var phase = values[0]
    restFrom = null
    restFor = 0
    if (before) {
      if (phase !== before[0]) {
        if (phase === NEXT) kit.sound('turn')
        if (phase === AIM) kit.sound('aim')
        if (phase === ROLL) kit.sound('throw')
        if (phase === REACT && d[2] === SPARE) kit.sound('spare')
        if (phase === REACT && (d[2] === GUTTER || d[2] === MISS)) kit.sound('gutter')
      }
      if (phase === ROLL && d[8] && !before[2]) kit.sound('splash')
      if (phase === ROLL && d[7] > before[1]) kit.sound(before[1] === 0 ? 'crash' : 'pin')
    }
    kit.calm(phase === NEXT || phase === SETTLE || phase === AIM)
    before = [phase, d[7], d[8]]
  }

  story.add('bowling', {
    title: 'Coconut Bowling',
    tune: { file: 'tune.mp3', from: 1, long: 38.4 },
    // Where each begins and how long it lasts, as games/try/tune.mjs says it, how loud, and the TV's own for when it can't be.
    sounds: {
      file: 'sounds.mp3',
      clips: {
        turn: [0.19, 1.21, 0.6, 'go'], aim: [1.65, 0.65, 0.35, 'tick'], throw: [2.55, 1.85, 0.7, 'dash'], pin: [4.65, 0.26, 0.5, 'knock'],
        crash: [5.16, 1.21, 0.75, 'bonk'], strike: [6.62, 2.11, 0.9, 'win'], spare: [8.98, 1.95, 0.8, 'gold'],
        gutter: [11.18, 0.75, 0.65, 'oops'], splash: [12.18, 0.47, 0.65, 'splash']
      }
    },
    mount: function (tools) {
      kit = tools
      build()
      card = end = null
      restFrom = null
    },
    begin: function () { before = null; play = null; restFrom = null; restFor = 0 },
    view: function (view) {
      var all = bowlers(view)
      all.forEach(function (one) { story.figure(one.slot) })
      return false
    },
    back: function (g, at) { g.drawImage(art.play, 0, 0, W, H) },
    demo: demo, draw: draw, frame: frame, rest: rest, results: results,
    unmount: function () { play = null }
  })
}(typeof window !== 'undefined' ? window : this))
