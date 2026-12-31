(function (root) {
  'use strict'
  var B = root.Brush, P = B.path, O = B.oval, R = B.rect, G = B.grad
  var Puppet = root.Puppet, pose = Puppet.poses
  var cream = '#fff2d1', gold = '#ffd68e', mint = '#c5e2cf', shade = '#31283a'
  var W = 1280, H = 720
  var duration = 10, release = 4.32, hit = 5.52, awards = 7.06
  var canvas = document.getElementById('stage')
  var g = canvas.getContext('2d', { alpha: false })
  var world, front, dusk, evening, amber, lilac, pin, ball, dust, flecks, laurels, medal, mascot

  function clamp(x) { return Math.min(Math.max(x, 0), 1) }
  function mix(a, b, f) { return a + (b - a) * f }
  function ease(t) { t = clamp(t); return t * t * (3 - 2 * t) }
  function out(t) { return 1 - Math.pow(1 - clamp(t), 3) }
  function step(t, a, b) { return ease((t - a) / (b - a)) }

  function word(text, x, y, size, style, color, align, spacing) {
    g.font = (style === 'italic' ? 'italic 800 ' : style === 'display' ? '900 ' : '700 ') + size + 'px ' +
      (style === 'label' ? '"DM Sans", sans-serif' : 'Fraunces, Georgia, serif')
    g.fillStyle = color
    g.textBaseline = 'alphabetic'
    g.textAlign = align || 'left'
    if (!spacing) { g.fillText(text, x, y); return }
    if (align === 'center') x -= (g.measureText(text).width + spacing * (text.length - 1)) / 2
    g.textAlign = 'left'
    for (var i = 0; i < text.length; i++) {
      g.fillText(text[i], x, y)
      x += g.measureText(text[i]).width + spacing
    }
  }

  function star(g, x, y, size, color) {
    P(g, [[x, y - size], [x + size * 0.21, y - size * 0.21], [x + size * 0.73, y],
      [x + size * 0.21, y + size * 0.21], [x, y + size], [x - size * 0.21, y + size * 0.21],
      [x - size * 0.73, y], [x - size * 0.21, y - size * 0.21], []], color)
  }

  function pinArt(c) {
    c.translate(34, 108)
    var ink = '#6b4246'
    var p = [[-17, -4], [-30, -16, -19, -37, -11, -52], [-1, -69, -10, -86, -10, -98],
      [-9, -108, 9, -110, 11, -99], [13, -87, 6, -73, 13, -54],
      [19, -39, 31, -19, 19, -6], [12, 2, -10, 2, -17, -4], []]
    P(c, p, G(c, -21, -60, 32, -51, [[0, '#c18d7b'], [0.24, '#fffbd2'], [0.56, '#ffe6ad'], [1, '#bd816e']]), ink, 2.8)
    c.save()
    P(c, p)
    c.clip()
    P(c, [[-12, -85], [3, -80, 13, -86], [12, -74], [3, -70, -12, -75], []], '#a64b57')
    P(c, [[-12, -69], [3, -64, 13, -70], [15, -65], [3, -59, -12, -64], []], '#ce675f')
    P(c, [[2, -39], [5, -30], [12, -27], [6, -24], [2, -16], [-1, -24],
      [-8, -27], [-1, -30], []], '#c76b53')
    P(c, [[-13, -34], [-19, -22, -15, -15]], null, '#fff8de', 3.4)
    for (var i = 0; i < 4; i++) {
      P(c, [[-16 + i * 8, -9], [-13 + i * 8, -17]], null, 'rgba(154,102,89,0.435)', 1.2)
    }
    c.restore()
    O(c, 1, -97, 5, 2.8, '#ffe7ac')
  }

  function ballArt(c) {
    c.translate(53, 53)
    var rng = B.random(230)
    var fill = B.glow(c, -13, -20, 72, [[0, '#e8ad78'], [0.41, '#be784f'],
      [0.8, '#80504d'], [1, '#593b46']])
    O(c, 0, 0, 49, 48, fill, '#603b43', 3.5)
    c.save()
    c.beginPath()
    c.arc(0, 0, 46, 0, Math.PI * 2)
    c.clip()
    for (var i = 0; i < 60; i++) {
      var x = rng() * 110 - 55, y = rng() * 110 - 55
      P(c, [[x - 9, y + 13], [x + 2, y + 7, x + 9 + rng() * 11, y - 8]], null,
        i % 3 ? 'rgba(94,53,74,0.467)' : 'rgba(255,228,171,0.467)', 0.75 + rng() * 1.5)
    }
    c.restore()
    P(c, [[-36, -17], [-30, -34, -16, -41, -2, -42]], null, '#ffda9c', 2.1)
    O(c, 12, -6, 6.6, 5.7, '#593740', '#de996a', 1.3)
    O(c, 26, -1, 5.2, 4.8, '#593740', '#b57658', 1.3)
    O(c, 17, 10, 6, 5.2, '#613b42', '#b57658', 1.3)
  }

  function trophy(c) {
    c.translate(38, 35)
    O(c, 0, 0, 29, 28, '#b47153', '#ffd489', 2.6)
    O(c, 0, 0, 24, 23, G(c, -19, -18, 12, 25, [[0, '#ffe5a0'], [0.5, '#eab36a'], [1, '#c27c55']]))
    P(c, [[-12, -11], [-15, 2, -9, 10, 0, 10], [9, 10, 15, 2, 12, -11], []], '#8c5148')
    P(c, [[-10, -8], [-20, -9, -19, 3, -11, 5]], null, '#8c5148', 2.3)
    P(c, [[10, -8], [20, -9, 19, 3, 11, 5]], null, '#8c5148', 2.3)
    P(c, [[0, 7], [0, 16], [-7, 16], [7, 16]], null, '#8c5148', 2.8)
    star(c, 0, -3, 6, '#ffe4a4')
  }

  function makeLaurels(c) {
    c.translate(169, 45)
    for (var sign = -1; sign <= 1; sign += 2) {
      c.save()
      c.scale(sign, 1)
      P(c, [[5, 14], [77, 18, 136, 13, 164, -15]], null, '#dcad78', 1.6)
      for (var i = 0; i < 7; i++) {
        var x = 55 + i * 15, y = 13 - i * i * 0.55
        P(c, [[x, y], [x + 6, y - 20, x + 16, y - 17], [x + 16, y - 2, x, y], []],
          i % 2 ? '#dbac79' : '#bb8d70')
        P(c, [[x + 4, y + 1], [x + 15, y + 20, x + 27, y + 15], [x + 20, y + 4, x + 4, y + 1], []],
          i % 2 ? '#a17064' : '#c18c6b')
      }
      c.restore()
    }
  }

  function mascotArt(c, cheer) {
    c.translate(61, 59)
    var skin = G(c, -38, -35, 38, 29, [[0, '#f6af9c'], [0.43, '#d97e86'], [1, '#a35d79']])
    var ink = '#584255'
    for (var i = 0; i < 8; i++) {
      var dir = i > 3 ? 1 : -1, j = i % 4, x = dir * (23 + j * 8)
      var y = cheer && j === 3 ? -37 : 19 + j * 3
      P(c, [[dir * 12, 6], [dir * 24, 15, x, y + 15, x, y],
        [x + dir * 7, y - 15, x + dir * 16, y - 7, x + dir * 14, y + 3],
        [x + dir * 13, y + 16, dir * 29, y + 28, dir * 10, 19], []], skin, ink, 2.1)
      O(c, x + dir * 5, y + 5, 2, 2, '#ffd1aa')
    }
    P(c, [[-35, 0], [-43, -16, -27, -45, -2, -47], [24, -48, 40, -25, 38, -3],
      [35, 19, 13, 21, -5, 24], [-20, 23, -32, 14, -35, 0], []], skin, ink, 2.7)
    P(c, [[-32, -17], [-30, -27, -18, -40, -8, -41]], null, '#ffccae', 2.5)
    if (cheer) {
      P(c, [[-21, -7], [-14, -17, -7, -9]], null, ink, 2.8)
      P(c, [[7, -9], [14, -17, 21, -7]], null, ink, 2.8)
      O(c, 0, 5, 7, 8, ink)
      O(c, 0, 9, 3.5, 2.2, '#ffa2a0')
    } else {
      O(c, -13, -8, 3.8, 6.2, ink)
      O(c, 13, -8, 3.8, 6.2, ink)
      P(c, [[-7, 4], [-1, 11, 6, 4]], null, ink, 2.5)
    }
    O(c, -25, 0, 5, 3, '#ec9c92')
    O(c, 25, 0, 5, 3, '#ec9c92')
  }

  function reaction(t) {
    var age = Math.max(0, t - hit)
    var hop = Math.max(0, Math.sin(age * 10) * (18 - 12 * age))
    O(g, 1074, 492, 34, 7, 'rgba(75,43,55,.29)')
    g.drawImage(mascot[age > 0 ? 1 : 0], 1036, 429 - hop, 79, 79)
  }

  function init() {
    world = root.Cove.plate()
    front = root.Cove.front()
    dusk = B.layer(W, H, function (c) { c.drawImage(world, 0, 0); root.Cove.shade(c) })
    evening = B.layer(W, H, function (c) { c.drawImage(dusk, 0, 0); root.Cove.results(c) })
    amber = Puppet.skin(Puppet.amber, false)
    lilac = Puppet.skin(Puppet.lilac, true)
    pin = B.layer(68, 114, pinArt)
    mascot = [B.layer(122, 122, function (c) { mascotArt(c, false) }),
      B.layer(122, 122, function (c) { mascotArt(c, true) })]
    ball = B.layer(106, 106, ballArt)
    laurels = B.layer(338, 91, makeLaurels)
    medal = B.layer(76, 70, trophy)
    dust = B.layer(192, 192, function (c) {
      c.fillStyle = B.glow(c, 96, 96, 96, [[0, '#ffdd9b'], [0.24, 'rgba(248,196,124,0.400)'], [1, 'rgba(255,198,115,0.000)']])
      c.fillRect(0, 0, 192, 192)
    })
    var rng = B.random(37)
    flecks = []
    for (var i = 0; i < 47; i++) flecks.push([rng(), rng(), rng(), rng(), rng()])
  }

  function drift(t, faint) {
    for (var i = 0; i < 26; i++) {
      var p = flecks[i]
      var x = p[0] * W + Math.sin(t + p[1] * 8) * 10
      var y = 90 + p[1] * 555 - Math.sin(t * 0.5 + p[0] * 7) * 9
      g.globalAlpha = faint * (0.33 + p[3] * 0.5)
      if (p[2] > 0.74) star(g, x, y, 2.4 + 3 * p[4], '#ffe9b5')
      else {
        g.fillStyle = '#fff0bc'
        g.fillRect(x, y, 1.3 + p[4], 1.2 + p[4])
      }
    }
    g.globalAlpha = 1
  }

  function surfGlints(t) {
    g.globalAlpha = 0.48
    for (var i = 1; i < 10; i++) {
      var wave = (t * 0.57 + i * 2.94) % 8, f = Math.sin(wave * 0.39)
      var x = 930 + Math.sin(i * 5) * 95 + wave * 3, y = 336 + i * 4.2
      g.fillStyle = i % 2 ? '#fff0b7' : '#f6bd8c'
      g.fillRect(x, y, (6 + i * 2.5) * f, 0.9 + f)
    }
    g.globalAlpha = 1
  }

  function atPin(row, i) {
    return [934 + (i - row / 2) * (27 - row * 2.1), 424 - row * 11, 0.51 - row * 0.031]
  }

  var flights = [
    [-125, 30, 460, -6.9], [137, 53, 415, 6.1], [-221, -36, 561, -7.8],
    [228, 0, 576, 8.8], [-288, -3, 445, -5.1], [77, -41, 595, 5.3],
    [294, -17, 440, 5.1], [-53, -56, 601, -4.1], [-175, -70, 508, 3.2], [174, -67, 498, -4.5]
  ]

  function pins(t) {
    var age = t - hit
    for (var row = 3; row >= 0; row--) {
      for (var i = 0; i <= row; i++) {
        var p = atPin(row, i), flight = flights[row * (row + 1) / 2 + i]
        var air = Math.max(0, age - row * 0.028 - i * 0.008)
        var z = Math.min(0.76, air)
        var x = p[0] + flight[0] * Math.min(z, 0.56)
        var base = p[1] + flight[1] * z
        var lift = Math.max(0, z * flight[2] - z * z * 750)
        var turn = (p[0] - 931) * 0.001 + z * flight[3]
        O(g, x + 3, base, 13 + 24 * z, 3.4, 'rgba(86,47,51,.34)')
        g.save()
        g.translate(x, base - lift)
        g.rotate(turn)
        g.scale(p[2], p[2] * (1 + Math.min(0.27, z * 0.55)))
        g.drawImage(pin, -34, -109)
        g.restore()
      }
    }
  }

  function coconut(x, y, r, spin, ground) {
    if (ground !== null) O(g, x + 4, ground, r * 0.87, r * 0.24, 'rgba(80,42,51,.37)')
    g.save()
    g.translate(x, y)
    g.rotate(spin)
    g.drawImage(ball, -r, -r, r * 2, r * 2)
    g.restore()
  }

  function ballPath(f) {
    // The ground shadow is on the lane. The coconut converges on the head pin.
    var ground = mix(581, 420, f)
    var lift = 121 * Math.pow(1 - clamp(f / 0.25), 2)
    var r = mix(23, 11, f)
    return [mix(788, 932, f), ground - lift - r * step(f, 0, 0.20), r, ground + 1]
  }

  function bolter(x, y, s, points, skin, face, time, seat) {
    O(g, x + 5, y + 4, s * 88, s * 16, 'rgba(69,36,48,.23)')
    O(g, x + 8, y + 3, s * 64, s * 8, 'rgba(49,32,43,.31)')
    g.save()
    g.translate(x, y)
    g.scale(s, s)
    Puppet.draw(g, skin, points, face, time, seat)
    g.restore()
  }

  function title(f) {
    g.save()
    g.globalAlpha = f
    g.translate(80 - 35 * (1 - f), 0)
    g.drawImage(laurels, -7, 116, 161, 44)
    star(g, 74, 141, 12, gold)
    word('Coconut', -6, 283, 131, 'display', cream)
    word('Bowling', -4, 420, 148, 'italic', gold)
    P(g, [[8, 463], [111, 468, 245, 467, 371, 462]], null, '#dda775', 1.5)
    star(g, 391, 462, 7, gold)
    word('Swing an arm to roll', 4, 514, 28, 'label', mint)
    g.restore()
  }

  function score(t, f) {
    if (f <= 0) return
    g.save()
    g.globalAlpha = f
    g.translate(0, 13 * (1 - f))
    var heading = t < release ? 'Pip’s turn' : 'Good roll!'
    word('FRAME 5 OF 5', 84, 91, 20, 'label', gold, 'left', 2.5)
    word(heading, 81, 159, 61, 'display', cream)
    if (t < release) word('Lean to aim. Then swing!', 84, 205, 26, 'label', mint)
    P(g, [[84, 245], [302, 245]], null, 'rgba(248,216,168,.43)', 1)
    word('Pip', 84, 290, 27, 'label', cream)
    word('104', 295, 290, 26, 'label', gold, 'right')
    P(g, [[84, 310], [302, 310]], null, 'rgba(248,216,168,.24)', 1)
    word('Wren', 84, 350, 27, 'label', cream)
    word('86', 295, 350, 26, 'label', mint, 'right')
    g.restore()
  }

  function aim(t, f) {
    if (!f) return
    g.save()
    g.globalAlpha = 0.62 * f
    for (var i = 0; i < 7; i++) {
      var at = ballPath(0.24 + i * 0.098)
      var lift = 14 + i * 1.5
      O(g, at[0] + 16 * (1 - i / 6), at[3] + lift * 0.19, 5.8 - i * 0.65, 2.1 - i * 0.19,
        (i + Math.floor(t * 4)) % 3 ? '#fff3b7' : '#985756')
    }
    g.restore()
  }

  function throwPose(t) {
    if (t < 3.56) return Puppet.between(pose.stand, pose.hold, step(t, 2.58, 3.56))
    if (t < 4.01) return Puppet.between(pose.hold, pose.wind, step(t, 3.56, 4.01))
    if (t < release) return Puppet.between(pose.wind, pose.throw, out((t - 4.01) / (release - 4.01)))
    return Puppet.between(pose.throw, pose.recover, step(t, 4.64, 5.45))
  }

  function strike(t) {
    var age = t - hit
    if (age < 0 || t >= awards + 0.3) return
    var fade = 1 - step(t, 6.64, awards + 0.30), lift = out(age / 0.33)
    var ring = out(age / 0.42)
    g.save()
    g.globalAlpha = (1 - step(age, 0.08, 0.47)) * 0.78
    O(g, 882, 420, 55 + ring * 175, 10 + ring * 40, null, '#ffeab4', 2.0)
    O(g, 882, 420, 32 + ring * 120, 8 + ring * 28, null, '#f7b978', 1.2)
    g.restore()
    g.save()
    g.globalAlpha = (1 - step(age, 0.04, 0.58)) * 0.78
    g.drawImage(dust, 751 - age * 190, 365 - age * 140, 260 + age * 330, 131 + age * 252)
    flecks.forEach(function (p, i) {
      var angle = -0.2 - p[0] * Math.PI * 0.85
      var spread = Math.min(1, age * 2) * (50 + p[1] * 255)
      var x = 882 + Math.cos(angle) * spread
      var y = 430 + Math.sin(angle) * spread + age * age * 77
      g.globalAlpha = (1 - clamp(age / (0.8 + p[2]))) * 0.86
      if (i % 5 === 0) star(g, x, y, 5 + p[1] * 10, cream)
      else {
        g.save()
        g.translate(x, y)
        g.rotate(i + age * 6)
        g.fillStyle = [cream, '#ed917e', '#ffe0a2', mint][i % 4]
        g.fillRect(-3, -1, p[1] * 11 + 3, 2 + p[2] * 2)
        g.restore()
      }
    })
    g.restore()
    g.save()
    g.translate(82, 0)
    g.globalAlpha = fade * lift
    g.drawImage(laurels, -4, 128, 148, 40)
    word('Strike!', -4, 305 + 15 * (1 - lift), 132, 'italic', gold)
    word('All ten pins', 4, 365, 29, 'label', cream)
    g.restore()
  }

  function pedestal(x, y, width, height, warm) {
    var c = warm ? '#c4815f' : '#867580', lip = warm ? '#e9b987' : '#cda2a0'
    O(g, x + 5, y + height + 12, width * 0.62, 24, 'rgba(43,27,46,.35)')
    P(g, [[x - width * 0.5, y], [x + width * 0.5, y], [x + width * 0.49, y + height],
      [x + width * 0.28, y + height + 12, x - width * 0.25, y + height + 15, x - width * 0.49, y + height], []],
    G(g, x - width * 0.5, y, x + width * 0.5, y + height,
      [[0, c], [0.43, c], [1, '#6f484f']]), '#603f4c', 2.7)
    O(g, x, y, width * 0.5, 14, lip, '#633f4d', 2.7)
    O(g, x, y, width * 0.44, 9.3, null, 'rgba(255,226,180,.54)', 1.2)
    for (var i = 0; i < 15; i++) {
      var k = (-0.44 + i * 0.061) * width
      P(g, [[x + k, y + 15], [x + k + 1.5, y + height - 1]], null,
        i % 2 ? 'rgba(89,61,78,0.200)' : 'rgba(255,225,166,0.314)', i % 4 === 0 ? 1.8 : 0.8)
    }
  }

  function stageResults(t, f) {
    g.save()
    g.globalAlpha = f
    var settle = out((t - awards) / 0.68)
    var up = 30 * (1 - settle)
    var x1 = 768, x2 = 1034, y1 = 493 + up, y2 = 516 + up
    for (var i = 0; i < 14; i++) {
      var p = flecks[i]
      star(g, 619 + p[0] * 554, 107 + p[1] * 374, 2 + p[2] * 6, i % 2 ? gold : mint)
    }
    g.save()
    g.translate(82, up)
    g.globalAlpha = step(t, awards + 0.21, awards + 0.82)
    word('BOWLING COMPLETE', 1, 170, 20, 'label', mint, 'left', 3.2)
    word('Pip wins!', -5, 288, 101, 'italic', gold)
    g.drawImage(laurels, -1, 311, 225, 61)
    word('Final scores', 0, 411, 27, 'label', cream)
    g.restore()
    pedestal(x1, y1, 226, 116, true)
    pedestal(x2, y2, 207, 94, false)
    bolter(x1 + 14, y1 - 9, 0.97, Puppet.between(pose.stand, pose.arms, settle),
      amber, 'cheer', t, false)
    bolter(x2 + 12, y2 - 8, 0.88, Puppet.between(pose.stand, pose.lean, settle * 0.8),
      lilac, 'smile', t, false)
    g.drawImage(medal, x1 - 32, y1 - 394, 64, 59)
    word('Pip', x1, y1 + 47, 25, 'label', '#332635', 'center')
    word('124', x1, y1 + 100, 59, 'display', '#302536', 'center')
    word('Wren', x2, y2 + 38, 23, 'label', cream, 'center')
    word('86', x2, y2 + 81, 43, 'display', cream, 'center')
    g.restore()
  }

  function sampledThrow(t, hz) {
    if (!hz) return throwPose(t)
    var at = Math.floor(t * hz) / hz
    return Puppet.between(throwPose(at), throwPose(at + 1 / hz), (t - at) * hz)
  }

  function render(t, reduced, hz) {
    var opening = 1 - step(t, 2.48, 3.24)
    var push = step(t, 4.69, 5.49)
    var ending = step(t, awards, awards + 0.84)
    if (reduced) {
      if (t < 2.85) { t = 1; opening = 1 }
      else if (t < hit) { t = 4.34; opening = 0 }
      else if (t < awards) { t = 6.25; opening = 0; push = 1 }
      else { t = 9.5; opening = 0; push = 1; ending = 1 }
    }
    g.globalAlpha = 1
    g.lineJoin = g.lineCap = 'round'
    var zoom = 1 + push * (1 - ending) * 0.80
    var dx = -push * (1 - ending) * 795, dy = -push * (1 - ending) * 318
    if (t < hit + 0.2 && t >= hit && !reduced) dy += Math.sin((t - hit) * 75) * (1 - (t - hit) / 0.2) * 3.5
    if (!push && !ending) {
      g.drawImage(dusk, 0, 0)
      surfGlints(t)
    } else if (ending < 1) {
      g.drawImage(world, dx, dy, W * zoom, H * zoom)
      root.Cove.shade(g)
    } else g.drawImage(evening, 0, 0)
    g.save()
    g.translate(dx, dy)
    g.scale(zoom, zoom)
    if (ending < 1) {
      g.globalAlpha = 1 - ending
      pins(t)
      g.globalAlpha = 1
    }
    if (t > 2.48 && ending < 1) {
      g.globalAlpha = (1 - opening) * (1 - ending)
      reaction(t)
      g.globalAlpha = 1
    }
    var p = sampledThrow(t, hz || 30)
    var size = mix(1.30, 0.91, 1 - opening)
    var x = mix(925, 652, 1 - opening), y = mix(636, 601, 1 - opening)
    var hero = opening ? Puppet.between(p, pose.lean, opening) : p
    if (t < 5.15) {
      if (t > release) g.globalAlpha = 1 - step(t, 4.88, 5.15)
      bolter(x, y, size, hero, amber, opening > 0.3 ? 'smile' : 'focus', t, false)
      if (t <= release) {
        coconut(x + hero[5][0] * size - 15 * opening + 15 * (1 - opening),
          y + hero[5][1] * size + 3, 23 + 13 * opening, t * 0.08 - 0.6, null)
      }
      g.globalAlpha = 1
    }
    aim(t, (1 - opening) * (1 - step(t, 4.14, release)))
    if (t > release && t < hit + 0.27) {
      var roll = clamp((t - release) / (hit - release))
      var pos = ballPath(roll)
      var after = Math.max(0, t - hit)
      g.globalAlpha = 1 - clamp(after / 0.27)
      coconut(pos[0] + after * 110, pos[1] - after * 85, pos[2], 17 * roll, pos[3])
      g.globalAlpha = 1
    }
    g.restore()
    if (t < hit) score(t, step(t, 2.98, 3.36) * (1 - step(t, hit - 0.20, hit)))
    if (opening) title(opening)
    strike(t)
    if (ending > 0 && ending < 1) {
      g.globalAlpha = ending
      g.drawImage(evening, 0, 0)
      g.globalAlpha = 1
    }
    if (ending) stageResults(t, ending)
    g.drawImage(front, 0, 542 + 41 * ending)
    drift(t, opening > 0.1 ? 0.52 : 0.34)
  }

  function poses() {
    g.globalAlpha = 1
    g.lineJoin = g.lineCap = 'round'
    g.fillStyle = G(g, 0, 0, 0, H, [[0, '#3f3046'], [0.4, '#624250'], [1, '#864d55']])
    g.fillRect(0, 0, W, H)
    root.Cove.results(g)
    word('Pip in motion', 78, 158, 70, 'display', cream)
    P(g, [[82, 218], [1197, 218]], null, '#ac7a73', 1)
    var picks = ['arms', 'throw', 'lean', 'sit', 'duck']
    var names = ['Arms up', 'Throw', 'Lean', 'Sit', 'Duck']
    var shifts = [0, -8, -7, 0, 0]
    for (var i = 0; i < picks.length; i++) {
      var x = 187 + i * 221
      g.drawImage(dust, x - 110, 295, 220, 251)
      P(g, [[x - 94, 583], [x + 94, 583]], null, '#ac7a73', 1)
      bolter(x + shifts[i], 554, 0.72, pose[picks[i]], amber,
        ['cheer', 'focus', 'smile', 'smile', 'focus'][i], 0, i === 3)
      word(names[i], x, 628, 31, 'display', cream, 'center')
    }
  }

  init()
  root.BowlingTrial = { render: render, poses: poses, duration: duration,
    stills: { title: 1.5, throw: 4.40, strike: 5.80, results: 9.4 } }
}(window))
