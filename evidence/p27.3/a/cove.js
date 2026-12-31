/* Paint the scenery once. Moving light and actors are drawn over the cached plates. */
(function (root) {
  'use strict'
  var B = root.Brush, P = B.path, O = B.oval, G = B.grad
  var W = 1280, H = 720

  function grain(g, x, y, w, h, rand) {
    var tile = B.layer(192, 192, function (b) {
      var pixels = b.createImageData(192, 192)
      for (var i = 0; i < pixels.data.length; i += 4) {
        var value = rand()
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value < 0.5 ? 23 : 255
        pixels.data[i + 3] = Math.round(rand() * 15)
      }
      b.putImageData(pixels, 0, 0)
    })
    g.fillStyle = g.createPattern(tile, 'repeat')
    g.fillRect(x, y, w, h)
  }

  function cloud(g, x, y, s, base, rim) {
    g.save()
    g.translate(x, y)
    g.scale(s, s)
    P(g, [[0, 10], [49, 4, 60, -4, 76, -8], [99, -22, 129, -4, 154, -5],
      [188, -5, 210, -25, 240, -21], [263, -20, 277, -8, 288, -5],
      [340, 0, 376, 9, 402, 12], [330, 24, 234, 18, 174, 18],
      [107, 17, 60, 20, 0, 10], []], base)
    P(g, [[33, 12], [102, 10, 129, 12, 166, 11], [239, 9, 262, 3, 309, 8],
      [310, 12, 351, 13], [252, 18, 190, 17, 149, 17], [81, 18, 33, 12], []], rim)
    g.restore()
  }

  function surf(g, shift, fill, ink) {
    g.save()
    g.translate(0, shift)
    P(g, [[0, 438], [142, 405, 307, 500, 464, 462], [627, 416, 784, 381, 922, 413],
      [1068, 447, 1145, 390, 1280, 415], [1280, 720], [0, 720], []], fill, ink, 3)
    g.restore()
  }

  function palm(g, x, y, s, flip, dark, light, bark) {
    g.save()
    g.translate(x, y)
    g.scale(flip * s, s)
    P(g, [[-12, 0], [-7, -122, 19, -222, 58, -324], [75, -330], [40, -208, 28, -96, 28, 6],
      [7, 11, -12, 0], []], bark, dark, 2)
    for (var j = 0; j < 10; j++) {
      var t = j / 11, h = -14 - j * 28
      var xx = -9 + 66 * t * t
      P(g, [[xx, h], [14 + xx, h + 10, 29 + xx - t * 12, h + 3]], null, dark, 2.2 - t)
      P(g, [[xx + 2, h - 1], [11 + xx, h + 4, 18 + xx, h + 3]], null, light, 0.8)
    }
    g.translate(64, -326)
    var fronds = [[-242, -52, -0.30], [-214, 54, -0.1], [-157, 115, 0.12], [-94, -147, 0.18],
      [77, -143, -0.15], [218, -67, -0.12], [204, 57, 0.03], [143, 99, 0.2]]
    fronds.forEach(function (frond, i) {
      var a = frond[0], b = frond[1], k = frond[2], high = 64 + Math.abs(a) * 0.16
      var blade = [[0, 0], [a * 0.26, b * 0.65 - high, a * 0.78, b * 0.78 - 46, a, b],
        [a * 0.82, b - 18, a * 0.68, b - 6, a * 0.58, b - 7],
        [a * 0.52, b + 1, a * 0.47, b - 15, a * 0.37, b - 9],
        [a * 0.2, b * 0.24 + k * 31, 0, 0], []]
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
    g.fillStyle = B.glow(g, 0, 18, 64, [[0, 'rgba(255,210,141,0.533)'], [1, 'rgba(255,194,107,0.000)']])
    g.fillRect(-64, -46, 128, 128)
    P(g, [[-17, 5], [-8, -2], [8, -2], [17, 5], []], '#403144', '#382839', 2)
    B.rect(g, -13, 6, 26, 29, 5, G(g, -13, 9, 11, 25,
      [[0, '#c87551'], [0.4, '#fff0b3'], [1, '#f4a659']]), '#63414c', 2)
    P(g, [[-4, 7], [-8, 20, -4, 35]], null, '#ad7054', 1.5)
    P(g, [[4, 7], [8, 20, 4, 35]], null, '#ad7054', 1.5)
    B.rect(g, -15, 34, 30, 5, 2, '#5e3f48')
    g.restore()
  }

  function ornaments(g, rand) {
    P(g, [[1000, 720], [1035, 664, 1133, 659, 1166, 624], [1228, 611, 1272, 643, 1280, 631],
      [1280, 720], []], '#412e3e')
    for (var i = 0; i < 34; i++) {
      var s = 0.5 + rand() * 0.7, x = 1000 + rand() * 320, y = 672 + rand() * 100
      var flip = i % 2 ? -1 : 1
      g.save()
      g.translate(x, y)
      g.rotate(flip * rand())
      g.scale(s * flip, s)
      P(g, [[0, 30], [-41, 12, -83, -35, -76, -73], [-49, -67, -33, -36, -24, -20],
        [-17, -49, -12, -6, 0, 30], []], i % 3 ? '#2e524f' : '#416a5c', '#293b44', 1.3)
      P(g, [[0, 30], [-49, -30, -76, -73]], null, '#749075', 1)
      g.restore()
    }
    B.flower(g, 1190, 645, 0.91, 0.21, '#e9837f')
    B.flower(g, 1242, 679, 1.45, 0.32, '#db6372')
    B.flower(g, 1128, 685, 0.57, -0.2, '#f19a85')
    B.flower(g, 43, 705, 1.03, -0.2, '#ac556b')
    B.flower(g, 105, 718, 0.72, 0.6, '#e6847d')
  }

  function plate(g) {
    var rand = B.random(263)
    g.fillStyle = G(g, 588, 0, 770, 380, [[0, '#503d64'], [0.44, '#bd716e'],
      [0.77, '#ef9e7d'], [1, '#ffce95']])
    g.fillRect(0, 0, W, H)
    g.fillStyle = B.glow(g, 936, 229, 335, [[0, 'rgba(255,233,163,0.816)'], [0.55, 'rgba(255,214,155,0.404)'], [1, 'rgba(255,196,150,0.000)']])
    g.fillRect(530, 0, 750, 430)
    cloud(g, 411, 144, 0.72, '#ec9d8a', '#f7b194')
    cloud(g, 711, 66, 1.08, '#9b686f', '#cd887b')
    cloud(g, 905, 170, 1.12, '#f7b18d', '#ffcf9d')
    cloud(g, 117, 225, 0.85, '#d98b7b', '#eda18a')
    cloud(g, 630, 245, 0.72, '#ffa88a', '#ffd9a4')
    O(g, 945, 220, 90, 90, G(g, 945, 130, 945, 310,
      [[0, '#ffe7aa'], [0.68, '#ffd28a'], [1, '#f1aa76']]))
    cloud(g, 838, 266, 0.48, '#f9b385', '#ffe2aa')
    cloud(g, 1012, 108, 0.63, '#ce8883', '#e4a394')
    P(g, [[0, 328], [85, 325, 132, 309, 186, 294], [222, 292, 245, 277, 267, 273],
      [306, 267, 340, 296, 384, 293], [456, 309, 484, 326, 583, 338], [0, 363], []], '#64526b')
    P(g, [[1061, 326], [1108, 321, 1161, 300, 1214, 285], [1248, 283, 1261, 285, 1280, 277],
      [1280, 346], [1061, 342], []], '#62576f')
    g.fillStyle = G(g, 0, 330, 0, 488, [[0, '#71596c'], [0.23, '#50747b'],
      [0.58, '#458a87'], [1, '#63a89a']])
    g.fillRect(0, 330, W, 206)
    for (var i = 0; i < 248; i++) {
      var y = 331 + rand() * 167, x = rand() * W, z = (y - 330) / 170
      var reflected = Math.abs(x - 945 + 13 * Math.sin(y)) < 72 + z * 85
      var length = 2 + rand() * (14 + 83 * z)
      var ink = reflected ? '#ffd99d' : (i % 3 ? '#a4c2a4' : '#3c6575')
      g.globalAlpha = (reflected ? 0.55 : 0.36) * (0.3 + rand() * 0.7)
      P(g, [[x, y], [x + length * 0.62, y - 0.8, x + length, y + 0.3]], null, ink, 0.7 + z * 2.2)
    }
    g.globalAlpha = 1
    surf(g, -16, '#ced8b1', '#d7dfb3')
    surf(g, -8, '#92b8a2', '#f0dcb0')
    surf(g, 0, G(g, 0, 414, 0, H, [[0, '#e5af83'], [0.52, '#bd7f69'], [1, '#78525f']]), '#f4cd9f')
    P(g, [[0, 456], [142, 419, 316, 511, 478, 467], [694, 398, 795, 397, 915, 428],
      [1086, 463, 1182, 394, 1280, 428]], null, '#f9d6a4', 1.8)
    for (i = 0; i < 170; i++) {
      x = rand() * W; y = 471 + rand() * 249
      var r = 0.65 + rand() * 3
      O(g, x, y, r * 1.9, r * 0.5, i % 3 ? 'rgba(233,187,149,0.333)' : 'rgba(113,70,86,0.416)')
    }
    palm(g, 1228, 490, 0.73, -1, '#3f5156', '#607667', '#ac7865')
    palm(g, 92, 571, 0.94, 1, '#36464f', '#507265', '#885e5e')
    palm(g, 56, 715, 1.64, 1, '#342d44', '#3c5a57', '#73535c')
    palm(g, 1385, 680, 1.32, -1, '#344951', '#4a6b5c', '#8c605c')
    for (var j = 0; j < 9; j++) {
      x = 425 + j * 87
      y = 419 + Math.sin(j * 1.42) * 20
      P(g, [[x, y], [x + 9, y - 3, x + 17, y - 1], [x + 32, y - 4, x + 54, y + 1]],
        null, 'rgba(255,230,181,.55)', 1.3)
    }
    ;[[715, 207, 1], [752, 183, 0.75], [780, 201, 0.5]].forEach(function (bird) {
      x = bird[0]; y = bird[1]; var s = bird[2]
      P(g, [[x - 15*s, y - 5*s], [x - 8*s, y - 8*s, x, y], [x + 5*s, y - 9*s, x + 13*s, y - 7*s]],
        null, '#77536a', 2.1 * s)
    })
    deck(g, rand)
    grain(g, 0, 0, W, H, rand)
  }

  function laneX(f, t) { return 831 - 394 * t + (204 + 890 * t) * f }
  function laneY(t) { return 389 + 331 * t }
  function edge(g, left, right, colour) {
    P(g, [[laneX(left, 0), 389], [laneX(right, 0), 389], [laneX(right, 1), 720],
      [laneX(left, 1), 720], []], colour)
  }

  function deck(g, rand) {
    var plank = G(g, 0, 389, 0, H, [[0, '#e9b079'], [0.34, '#eba76c'], [0.72, '#c87f53'], [1, '#95554c']])
    P(g, [[817, 399], [1056, 397], [1545, 720], [382, 720], []], 'rgba(66,54,71,0.502)')
    edge(g, -0.08, 1.086, '#65424c')
    edge(g, -0.054, 1.056, '#f0b17a')
    edge(g, -0.039, 1.035, '#7b554d')
    edge(g, -0.009, 1.009, '#ffc888')
    edge(g, 0.005, 0.995, plank)
    for (var i = 0; i < 13; i++) {
      var f = i / 13, k = f + 1 / 13
      if (i % 3) edge(g, f, k, i % 3 === 1 ? 'rgba(250,230,172,0.129)' : 'rgba(89,67,73,0.094)')
      if (i) P(g, [[laneX(f, 0), laneY(0)], [laneX(f, 1), laneY(1)]], null, 'rgba(135,83,69,0.533)', 1.25)
      for (var j = 0; j < 3; j++) {
        var t = (j + rand()) / 3
        P(g, [[laneX(f, t), laneY(t)], [laneX(k, t), laneY(t)]], null, 'rgba(105,73,80,0.384)', 0.9)
      }
    }
    for (i = 0; i < 290; i++) {
      f = 0.008 + rand() * 0.984
      var z = rand() * 0.99, len = rand() * (1 - z) * 0.12
      var x = laneX(f, z), y = laneY(z), side = (f - 0.5) * 0.009
      P(g, [[x, y], [laneX(f + side * 0.3, z + len * 0.5), laneY(z + len * 0.5),
        laneX(f, z + len), laneY(z + len)]], null, i % 4 ? 'rgba(147,80,75,0.271)' : 'rgba(255,228,176,0.439)', 0.35 + z * 1.1)
    }
    P(g, [[laneX(0.006, 0.72), laneY(0.72)], [laneX(0.993, 0.72), laneY(0.72)]], null, '#784b50', 3.1)
    P(g, [[laneX(0.006, 0.726), laneY(0.726)], [laneX(0.993, 0.726), laneY(0.726)]], null, '#ffe0a1', 1.2)
    for (i = -2; i <= 2; i++) {
      x = laneX(0.5 + i * 0.105, 0.42); y = laneY(0.42 + Math.abs(i) * 0.025)
      P(g, [[x, y - 8], [x + 5, y + 4], [x, y + 2], [x - 5, y + 4], []], '#865653')
    }
    // Back rail, lashings and runners. The light stays behind the pin deck.
    for (i = 0; i < 4; i++) {
      x = 808 + i * 86
      B.rect(g, x, 355, 11, 61 - i % 2 * 6, 4, '#784d4d', '#64454a', 1.5)
      B.rect(g, x + 1, 361, 3, 44, 1, '#cc8d64')
    }
    B.rect(g, 797, 358, 282, 14, 5, '#a16650', '#68434a', 2)
    P(g, [[804, 360], [1071, 360]], null, '#f2b883', 2)
    for (i = 0; i < 4; i++) {
      x = 813 + i * 86
      for (j = 0; j < 4; j++) P(g, [[x - 6 + j * 2.8, 357], [x + j * 2.8, 374]], null, '#e1b385', 1.7)
    }
    for (i = 0; i < 6; i++) {
      x = 450 + i * 58; y = 643 - i * 39
      P(g, [[x - 8, y + 15], [x + 12, y - 7], [x + 34, y - 4], [x + 19, y + 17], []], 'rgba(115,75,82,0.627)')
    }
    lantern(g, 808, 325, 0.66)
    lantern(g, 1066, 325, 0.66)
  }

  function vignette(g) {
    g.fillStyle = G(g, 0, 308, 820, 308, [[0, 'rgba(32,35,54,0.929)'], [0.62, 'rgba(35,35,55,0.57)'], [1, 'rgba(43,37,55,0.000)']])
    g.fillRect(0, 0, 950, H)
    g.fillStyle = G(g, 0, 590, 0, 720, [[0, 'rgba(40,38,58,0.000)'], [1, 'rgba(39,30,53,0.690)']])
    g.fillRect(0, 590, W, 130)
  }

  function resultLight(g) {
    g.fillStyle = 'rgba(39,30,57,0.733)'
    g.fillRect(0, 0, W, H)
    g.fillStyle = B.glow(g, 899, 406, 425, [[0, 'rgba(245,183,119,0.584)'], [0.42, 'rgba(185,116,118,0.529)'], [1, 'rgba(72,46,86,0.000)']])
    g.fillRect(370, 0, 910, H)
  }

  root.Cove = {
    plate: function () { return B.layer(W, H, plate) },
    front: function () {
      return B.layer(W, 178, function (g) { g.translate(0, -542); ornaments(g, B.random(46)) })
    },
    shade: vignette,
    results: resultLight
  }
}(window))
