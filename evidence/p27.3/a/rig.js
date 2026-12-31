/* Thirteen joints in games/body/people.mjs order, in already mirrored stage units.
   Cached face and clothes, continuous curved outlines through elbows and knees. */
(function (root) {
  'use strict'
  var B = root.Brush, P = B.path, O = B.oval, G = B.grad
  var ink = '#46313d', dark = '#392939'
  var amber = { fur: '#e8965d', shade: '#b95f50', light: '#ffcb8d', muzzle: '#ffe4b5',
    shirt: '#397b73', shirtShade: '#245257', print: '#f9ca91', shorts: '#463b57' }
  var lilac = { fur: '#caa4b0', shade: '#977186', light: '#f9cacc', muzzle: '#ffe8cc',
    shirt: '#9d526d', shirtShade: '#633954', print: '#ffcb92', shorts: '#4b4968' }

  function fur(g, x, y, a, b, paint) {
    return G(g, x, y, a, b, [[0, paint.light], [0.43, paint.fur], [1, paint.shade]])
  }

  function head(g, paint, face, rabbit) {
    g.translate(87, 104)
    if (rabbit) {
      P(g, [[-37, -38], [-58, -69, -71, -108, -48, -103],
        [-35, -105, -20, -79, -20, -48], []], fur(g, -57, -94, -20, -55, paint), ink, 3)
      P(g, [[10, -43], [5, -81, 12, -116, 34, -103],
        [49, -93, 34, -62, 33, -36], []], fur(g, 14, -94, 39, -71, paint), ink, 3)
      P(g, [[-44, -53], [-61, -82, -57, -94, -51, -93], [-43, -88, -36, -74, -37, -49], []], '#a56a80')
      P(g, [[19, -51], [19, -79, 24, -93, 30, -92], [38, -94, 26, -56, 19, -51], []], '#a56a80')
    } else {
      P(g, [[-52, -17], [-64, -42, -64, -77, -51, -75],
        [-37, -71, -19, -51, -15, -39], []], fur(g, -56, -74, -27, -32, paint), ink, 3)
      P(g, [[13, -43], [27, -61, 52, -80, 57, -68],
        [64, -53, 54, -27, 47, -20], []], fur(g, 32, -61, 61, -32, paint), ink, 3)
      P(g, [[-50, -38], [-57, -50, -57, -65, -51, -64], [-43, -62, -34, -49, -34, -46], []], '#bf6b6f')
      P(g, [[32, -46], [46, -61, 52, -63, 53, -56], [55, -50, 48, -41, 48, -37], []], '#bf6b6f')
    }
    P(g, [[-56, -27], [-48, -47, -25, -56, -9, -52], [-7, -59, 2, -64, 11, -62],
      [7, -57, 13, -55, 18, -55], [39, -56, 63, -36, 63, -11], [68, 4, 64, 25, 49, 38],
      [38, 53, 8, 57, -16, 52], [-43, 49, -66, 33, -65, 9], [-70, -4, -60, -16, -56, -27], []],
    fur(g, -49, -65, 43, 50, paint), ink, 3.2)
    P(g, [[-54, -29], [-40, -45, -24, -49, -15, -47]], null, paint.light, 2.8)
    for (var i = 0; i < 3; i++) {
      if (rabbit) break
      var x = -12 + i * 11, y = -49 + Math.abs(i - 1) * 3
      P(g, [[x - 3, y], [x, y + 16, x + 4, y + 20], [x + 6, y + 14, x + 6, y], []], '#a8554d')
    }
    P(g, [[-57, 14], [-43, 8, -29, 9, -14, 17], [-2, 24, 12, 10, 24, 11],
      [42, 8, 53, 9, 57, 20], [50, 44, 21, 51, 1, 51],
      [-23, 53, -54, 40, -57, 14], []], paint.muzzle)
    O(g, -44, 21, 11, 5, '#df8879')
    O(g, 40, 21, 10, 5, '#df8879')
    for (i = 0; i < 3; i++) {
      O(g, -51 + i * 5, 14 + i % 2 * 4, 1.25, 1.2, '#a96a61')
      O(g, 49 - i * 5, 14 + i % 2 * 4, 1.25, 1.2, '#a96a61')
    }
    if (face === 'cheer') {
      P(g, [[-36, 5], [-27, -14, -18, -1]], null, dark, 3.7)
      P(g, [[16, -1], [25, -14, 33, 3]], null, dark, 3.7)
    } else {
      O(g, -25, 0, 7.8, face === 'focus' ? 10 : 12, dark)
      O(g, 23, 0, 7.8, face === 'focus' ? 10 : 12, dark)
      O(g, -22, -4, 2.5, 2.6, '#fff6d8')
      O(g, 25, -4, 2.5, 2.6, '#fff6d8')
      P(g, [[-34, -21], [-26, face === 'focus' ? -19 : -27, -19, -20]], null, '#85454e', 3)
      P(g, [[17, -20], [25, face === 'focus' ? -19 : -27, 31, -21]], null, '#85454e', 3)
    }
    P(g, [[-8, 14], [-6, 10, 8, 9, 9, 13], [9, 17, 2, 21, 1, 21],
      [-4, 20, -8, 17, -8, 14], []], '#6f3a50')
    if (face === 'focus') {
      P(g, [[0, 21], [0, 29], [-8, 32, -14, 26]], null, ink, 2)
      P(g, [[0, 29], [7, 32, 12, 27]], null, ink, 2)
    } else {
      P(g, [[-16, 25], [0, 34, 17, 23], [16, 42, 7, 47, 0, 46],
        [-8, 46, -15, 41, -16, 25], []], dark)
      P(g, [[-9, 39], [0, 35, 10, 39], [3, 49, -5, 45, -9, 39], []], '#ea8c86')
    }
    if (!rabbit) {
      P(g, [[-51, 24], [-65, 20, -74, 20]], null, '#7f5054', 1.5)
      P(g, [[-52, 29], [-67, 30, -74, 34]], null, '#7f5054', 1.5)
      P(g, [[47, 24], [59, 20, 70, 19]], null, '#7f5054', 1.5)
      P(g, [[48, 29], [65, 28, 69, 31]], null, '#7f5054', 1.5)
    }
    B.flower(g, 46, -40, 0.68, 0.32, rabbit ? '#ecb673' : '#ef807e')
  }

  function jacket(g, paint) {
    g.translate(92, 17)
    P(g, [[-62, 80], [-54, 117, -44, 135, -21, 133], [-8, 130, -3, 125, 0, 123],
      [10, 137, 37, 135, 47, 127], [59, 118, 61, 102, 62, 85], []], paint.shorts, ink, 3.4)
    P(g, [[-52, 97], [-46, 113, -43, 118], [-20, 121, 0, 116]], null, '#7d6280', 2.3)
    var outline = [[-28, -6], [-44, -8, -72, -1, -81, 19], [-89, 38, -68, 45, -58, 44],
      [-61, 57, -65, 76, -63, 95], [-34, 109, 47, 107, 62, 94], [61, 75, 54, 57, 56, 45],
      [67, 44, 80, 34, 78, 21], [70, 0, 46, -8, 27, -6], [6, 11, -11, 11, -28, -6], []]
    P(g, outline, G(g, -50, -20, 62, 104,
      [[0, paint.shirt], [0.54, paint.shirt], [1, paint.shirtShade]]), ink, 3.4)
    g.save()
    P(g, outline)
    g.clip()
    for (var i = 0; i < 24; i++) {
      var x = -82 + (i % 6) * 30 + Math.floor(i / 6) % 2 * 14
      var y = 13 + Math.floor(i / 6) * 28
      g.save()
      g.translate(x, y)
      g.rotate(i * 1.52)
      g.globalAlpha = 0.69
      P(g, [[-6, 10], [3, -3, 5, -10], [-4, -8, -9, -3, -4, 0], [7, 1, 8, 5, -6, 10], []], paint.print)
      O(g, 7, -1, 1.7, 1.7, paint.print)
      g.restore()
    }
    g.restore()
    P(g, [[-26, -5], [-11, 2, 0, 12], [-17, 29], [-34, 14], [-26, -5], []], '#f0ba88', ink, 1.8)
    P(g, [[26, -5], [13, 3, 0, 12], [20, 27], [38, 12], [26, -5], []], '#e4a475', ink, 1.8)
    P(g, [[0, 15], [-3, 70, 1, 100]], null, ink, 2.3)
    O(g, 5, 37, 2.3, 2.3, '#ffdc9d')
    O(g, 5, 58, 2.3, 2.3, '#ffdc9d')
    O(g, 5, 79, 2.3, 2.3, '#ffdc9d')
    P(g, [[23, 52], [47, 48], [45, 69], [33, 76, 24, 70], []], paint.shirt, ink, 1.6)
    P(g, [[-70, 16], [-78, 21, -82, 30]], null, '#efc59a', 1.2)
  }

  function skin(paint, rabbit) {
    var faces = {}
    ;['focus', 'smile', 'cheer'].forEach(function (face) {
      faces[face] = B.layer(174, 166, function (g) { head(g, paint, face, rabbit) })
    })
    return { paint: paint, rabbit: rabbit, faces: faces,
      jacket: B.layer(183, 155, function (g) { jacket(g, paint) }) }
  }

  function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }
  function normal(a, b) {
    var x = b[0] - a[0], y = b[1] - a[1], len = Math.sqrt(x * x + y * y) || 1
    return [-y / len, x / len]
  }
  function off(a, n, r) { return [a[0] + n[0] * r, a[1] + n[1] * r] }
  function curve(a, b) { return [a[0], a[1], b[0], b[1]] }
  function limb(g, a, b, c, wa, wb, wc, paint, light) {
    if (!a || !b && !c) return
    c = c || b
    b = b || mid(a, c)
    var n1 = normal(a, b), n2 = normal(b, c)
    var nx = n1[0] + n2[0], ny = n1[1] + n2[1]
    var d = Math.sqrt(nx * nx + ny * ny)
    var n = d > 0.22 ? [nx / d, ny / d] : n1
    var ar = off(a, n1, wa), br = off(b, n, wb), cr = off(c, n2, wc)
    var al = off(a, n1, -wa), bl = off(b, n, -wb), cl = off(c, n2, -wc)
    P(g, [ar, curve(br, mid(br, cr)), cr, curve(c, cl), mid(bl, cl), curve(bl, al), []],
      light ? fur(g, ar[0] - 14, a[1] - 14, al[0] + 12, c[1] + 20, paint) : fur(g, ar[0] - 21, a[1] - 30, al[0] + 16, c[1] + 10, paint), ink, 2.5)
    if (light) P(g, [off(a, n1, wa * -0.5), curve(off(b, n, wb * -0.52), off(mid(b, c), n2, wc * -0.22))],
      null, paint.light, 1.8)
  }

  function paw(g, a, b, paint, isFoot, side) {
    if (!b) return
    g.save()
    g.translate(b[0], b[1])
    if (isFoot) g.rotate(side * 0.13)
    else if (a) g.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI * 0.5)
    var span = isFoot ? 23 : 16
    P(g, [[-span, 5], [-span - 1, -6, -10, -12, -2, -11],
      [7, -13, span, -6, span, 5], [span + 1, 15, -span - 1, 15, -span, 5], []],
    fur(g, -12, -14, 17, 17, paint), ink, 2.6)
    P(g, [[-6, 10], [-6, 6, -7, 4]], null, paint.shade, 1.6)
    P(g, [[4, 10], [5, 7, 4, 5]], null, paint.shade, 1.6)
    g.restore()
  }

  function tail(g, a, t, rabbit, paint) {
    g.save()
    g.translate(a[0], a[1])
    g.rotate(Math.sin(t * 4) * 0.1)
    if (rabbit) {
      O(g, -63, -1, 23, 18, paint.light, ink, 2.7)
    } else {
      P(g, [[-39, 5], [-112, 49, -156, -12, -126, -51], [-111, -64, -98, -48, -107, -36],
        [-132, 2, -74, 5, -47, -18], []], fur(g, -124, -54, -43, 25, paint), ink, 3)
      P(g, [[-130, -43], [-122, -40, -111, -31], [-108, -36], [-121, -49, -126, -50], []], '#a65a53')
      P(g, [[-137, -22], [-125, -23, -116, -13], [-114, -6], [-125, -12, -139, -10], []], '#a65a53')
      P(g, [[-132, -1], [-121, -2, -113, -6], [-108, -3], [-118, 5, -127, 8], []], '#a65a53')
    }
    g.restore()
  }

  function stool(g, x, y, h) {
    var low = y + h
    P(g, [[x - 29, y], [x - 47, low], [x - 61, low], [x - 46, y], []], '#a86f53', ink, 3)
    P(g, [[x + 29, y], [x + 47, low], [x + 60, low], [x + 46, y], []], '#845750', ink, 3)
    P(g, [[x - 42, low - 39], [x + 42, low - 43]], null, ink, 7)
    P(g, [[x - 42, low - 41], [x + 42, low - 45]], null, '#bb825a', 4)
    O(g, x, y + 4, 56, 13, '#a86f53', ink, 2.6)
    O(g, x, y, 56, 10, '#e7b278', ink, 2.2)
  }

  function draw(g, skin, p, face, t, seat) {
    if (!p[1] || !p[2]) return
    var s = mid(p[1], p[2]), h = p[7] && p[8] ? mid(p[7], p[8]) : [s[0], s[1] + 88]
    var turn = Math.atan2(s[0] - h[0], h[1] - s[1])
    var span = Math.max(0.64, Math.min(1.2, Math.abs(p[2][0] - p[1][0]) / 105))
    var tall = Math.max(0.62, Math.min(1.17, Math.sqrt(Math.pow(s[0] - h[0], 2) + Math.pow(s[1] - h[1], 2)) / 89))
    var paint = skin.paint
    tail(g, h, t, skin.rabbit, paint)
    if (seat) stool(g, h[0] - 9, h[1] + 26, 78)
    for (var i = 0; i < 2; i++) {
      if (!p[7 + i] || !p[9 + i]) continue
      limb(g, p[7 + i], p[9 + i], p[11 + i], 16, 13, 9, paint, i === 0)
      paw(g, p[9 + i], p[11 + i], paint, true, i ? 1 : -1)
    }
    // One arm goes behind the sleeve, one in front. Arm ends retain the exact tracked wrist.
    limb(g, p[2], p[4], p[6], 16, 13, 9, paint, false)
    paw(g, p[4], p[6], paint, false, 1)
    g.save()
    g.translate(s[0], s[1])
    g.rotate(turn)
    g.scale(span, tall)
    g.drawImage(skin.jacket, -92, -17)
    g.restore()
    var start = [p[1][0] - 8 * Math.cos(turn), p[1][1] + 13]
    limb(g, start, p[3], p[5], 15, 13, 9, paint, true)
    paw(g, p[3], p[5], paint, false, -1)
    var nose = p[0] || [s[0] + 37 * Math.sin(turn), s[1] - 54]
    g.save()
    g.translate(nose[0], nose[1])
    g.rotate(turn * 0.7)
    g.drawImage(skin.faces[face], -87, -104)
    g.restore()
  }

  // Front-facing fixtures, from nose to ankle. The draw function has no reference to these.
  var poses = {
    stand: [[0,-238],[-52,-181],[52,-181],[-78,-133],[78,-132],[-86,-96],[91,-89],
      [-28,-94],[27,-94],[-33,-51],[41,-51],[-38,-13],[48,-13]],
    hold: [[1,-239],[-49,-182],[48,-183],[-74,-132],[70,-135],[-56,-111],[85,-104],
      [-26,-93],[27,-93],[-35,-52],[45,-52],[-43,-13],[52,-13]],
    wind: [[-23,-221],[-74,-169],[25,-172],[-115,-129],[53,-145],[-179,-138],[81,-157],
      [-25,-84],[28,-86],[-59,-55],[48,-47],[-66,-13],[66,-13]],
    throw: [[62,-216],[21,-161],[58,-173],[75,-126],[-14,-157],[133,-158],[-82,-145],
      [-33,-86],[20,-89],[-62,-42],[65,-50],[-103,-13],[97,-13]],
    recover: [[23,-228],[-34,-173],[65,-179],[-59,-123],[88,-139],[-60,-95],[104,-88],
      [-29,-94],[25,-95],[-48,-48],[50,-52],[-63,-13],[68,-13]],
    arms: [[0,-242],[-52,-187],[52,-187],[-76,-232],[83,-229],[-91,-277],[99,-271],
      [-27,-94],[27,-94],[-33,-51],[41,-51],[-38,-13],[48,-13]],
    lean: [[47,-231],[-17,-178],[79,-191],[-55,-151],[115,-161],[-84,-160],[135,-137],
      [-35,-94],[21,-96],[-45,-52],[36,-53],[-64,-13],[58,-13]],
    sit: [[4,-200],[-47,-149],[50,-150],[-72,-115],[78,-127],[-50,-101],[92,-132],
      [-26,-97],[24,-94],[-48,-58],[51,-61],[-52,-13],[54,-13]],
    duck: [[6,-155],[-46,-113],[50,-117],[-76,-83],[81,-86],[-67,-57],[72,-59],
      [-28,-58],[28,-60],[-72,-43],[72,-44],[-73,-13],[74,-13]]
  }

  function between(a, b, f) {
    return a.map(function (p, i) {
      return [p[0] + (b[i][0] - p[0]) * f, p[1] + (b[i][1] - p[1]) * f]
    })
  }

  root.Puppet = { skin: skin, draw: draw, poses: poses, between: between, amber: amber, lilac: lilac }
}(window))
