/* Small ES5 ink and paint primitives. All sizes are canvas units. */
(function (root) {
  'use strict'
  function path(g, points, fill, ink, width) {
    g.beginPath()
    for (var i = 0; i < points.length; i++) {
      var p = points[i]
      if (!p.length) g.closePath()
      else if (!i) g.moveTo(p[0], p[1])
      else if (p.length === 2) g.lineTo(p[0], p[1])
      else if (p.length === 4) g.quadraticCurveTo.apply(g, p)
      else g.bezierCurveTo.apply(g, p)
    }
    if (fill) { g.fillStyle = fill; g.fill() }
    if (ink) { g.strokeStyle = ink; g.lineWidth = width || 1; g.stroke() }
  }

  function oval(g, x, y, w, h, fill, ink, width) {
    var a = w * 0.5523, b = h * 0.5523
    path(g, [[x + w, y], [x + w, y + b, x + a, y + h, x, y + h],
      [x - a, y + h, x - w, y + b, x - w, y], [x - w, y - b, x - a, y - h, x, y - h],
      [x + a, y - h, x + w, y - b, x + w, y], []], fill, ink, width)
  }

  function rect(g, x, y, w, h, r, fill, ink, width) {
    path(g, [[x + r, y], [x + w - r, y], [x + w, y, x + w, y + r],
      [x + w, y + h - r], [x + w, y + h, x + w - r, y + h], [x + r, y + h],
      [x, y + h, x, y + h - r], [x, y + r], [x, y, x + r, y], []], fill, ink, width)
  }

  function grad(g, x, y, a, b, stops) {
    var f = g.createLinearGradient(x, y, a, b)
    stops.forEach(function (stop) { f.addColorStop(stop[0], stop[1]) })
    return f
  }

  function glow(g, x, y, radius, stops) {
    var f = g.createRadialGradient(x, y, 0, x, y, radius)
    stops.forEach(function (stop) { f.addColorStop(stop[0], stop[1]) })
    return f
  }

  function layer(w, h, paint) {
    var c = document.createElement('canvas')
    c.width = w
    c.height = h
    var g = c.getContext('2d')
    g.lineJoin = g.lineCap = 'round'
    paint(g)
    return c
  }

  function random(seed) {
    return function () {
      seed = (1664525 * seed + 1013904223) >>> 0
      return seed / 4294967296
    }
  }

  function flower(g, x, y, s, turn, tint) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.scale(s, s)
    for (var i = 0; i < 5; i++) {
      path(g, [[0, 1], [-13, -5, -18, -10, -12, -17], [-9, -22, -1, -19, 1, -16],
        [7, -22, 14, -19, 16, -14], [18, -8, 8, -1, 0, 1], []], tint, '#733c4c', 1)
      path(g, [[0, -1], [-5, -10, -9, -12]], null, '#ffe0ae', 0.8)
      g.rotate(Math.PI * 0.4)
    }
    oval(g, 0, 0, 5, 4, '#ab4f44')
    path(g, [[0, 1], [6, -6, 13, -9]], null, '#ffd586', 1.8)
    oval(g, 13, -9, 2.4, 2, '#ffe6a4')
    g.restore()
  }

  root.Brush = { path: path, oval: oval, rect: rect, grad: grad, glow: glow, layer: layer,
    random: random, flower: flower }
}(window))
