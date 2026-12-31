/* The storybook look: paint, paper, ink and light. Written for an old browser. README.md in this folder has the rules.
 *
 * Every size is in units of a picture of 1280 by 720. What stands still is painted once into a layer(), and what moves is
 * mostly pictures of such layers: a frame has room for 1,500 calls on the canvas in all.
 */
(function (root) {
  'use strict'

  var INK = '#46313d'
  var COLOURS = {
    ink: INK, night: '#2f2438', plum: '#4a3350', cream: '#fff2d1', gold: '#ffd68e', mint: '#c5e2cf', coral: '#f0917c', shade: 'rgba(69,36,48,0.28)'
  }

  // [x, y] is a line, [a, b, x, y] and [a, b, c, d, x, y] are curves, and [] closes it.
  function path(g, points, fill, ink, width) {
    g.beginPath()
    for (var i = 0; i < points.length; i++) {
      var p = points[i]
      if (!p.length) g.closePath()
      else if (!i) g.moveTo(p[0], p[1])
      else if (p.length === 2) g.lineTo(p[0], p[1])
      else if (p.length === 4) g.quadraticCurveTo(p[0], p[1], p[2], p[3])
      else g.bezierCurveTo(p[0], p[1], p[2], p[3], p[4], p[5])
    }
    if (fill) { g.fillStyle = fill; g.fill() }
    if (ink) { g.strokeStyle = ink; g.lineWidth = width || 1; g.stroke() }
  }

  // An old browser may have no `ellipse`.
  function oval(g, x, y, w, h, fill, ink, width) {
    var a = w * 0.5523
    var b = h * 0.5523
    path(g, [[x + w, y], [x + w, y + b, x + a, y + h, x, y + h], [x - a, y + h, x - w, y + b, x - w, y],
      [x - w, y - b, x - a, y - h, x, y - h], [x + a, y - h, x + w, y - b, x + w, y], []], fill, ink, width)
  }

  function rect(g, x, y, w, h, r, fill, ink, width) {
    path(g, [[x + r, y], [x + w - r, y], [x + w, y, x + w, y + r], [x + w, y + h - r], [x + w, y + h, x + w - r, y + h],
      [x + r, y + h], [x, y + h, x, y + h - r], [x, y + r], [x, y, x + r, y], []], fill, ink, width)
  }

  function stopped(fill, stops) {
    stops.forEach(function (stop) { fill.addColorStop(stop[0], stop[1]) })
    return fill
  }
  function grad(g, x, y, a, b, stops) { return stopped(g.createLinearGradient(x, y, a, b), stops) }
  function glow(g, x, y, radius, stops) { return stopped(g.createRadialGradient(x, y, 0, x, y, radius), stops) }

  // A picture of its own, painted once. `finer` is how many of its pixels go on one unit.
  function layer(wide, high, paint, finer) {
    var by = finer || 1
    var canvas = document.createElement('canvas')
    canvas.width = Math.ceil(wide * by)
    canvas.height = Math.ceil(high * by)
    var g = canvas.getContext('2d')
    g.lineJoin = g.lineCap = 'round'
    if (by !== 1) g.scale(by, by)
    paint(g)
    return canvas
  }

  // The same picture every time: what's scattered is scattered alike on every evening.
  function random(seed) {
    return function () {
      seed = (1664525 * seed + 1013904223) >>> 0
      return seed / 4294967296
    }
  }

  // The grain of the paper, over what's painted already.
  function grain(g, x, y, wide, high, rand, strength) {
    var tile = layer(192, 192, function (c) {
      var pixels = c.createImageData(192, 192)
      if (!pixels || !pixels.data) return
      for (var i = 0; i < pixels.data.length; i += 4) {
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = rand() < 0.5 ? 23 : 255
        pixels.data[i + 3] = Math.round(rand() * (strength || 15))
      }
      c.putImageData(pixels, 0, 0)
    })
    g.fillStyle = g.createPattern(tile, 'repeat')
    g.fillRect(x, y, wide, high)
  }

  function star(g, x, y, size, colour) {
    var a = size * 0.21
    var b = size * 0.73
    path(g, [[x, y - size], [x + a, y - a], [x + b, y], [x + a, y + a], [x, y + size], [x - a, y + a], [x - b, y], [x - a, y - a], []], colour)
  }

  function flower(g, x, y, size, turn, tint) {
    g.save()
    g.translate(x, y)
    g.rotate(turn)
    g.scale(size, size)
    for (var i = 0; i < 5; i++) {
      path(g, [[0, 1], [-13, -5, -18, -10, -12, -17], [-9, -22, -1, -19, 1, -16], [7, -22, 14, -19, 16, -14], [18, -8, 8, -1, 0, 1], []], tint, '#733c4c', 1)
      path(g, [[0, -1], [-5, -10, -9, -12]], null, '#ffe0ae', 0.8)
      g.rotate(Math.PI * 0.4)
    }
    oval(g, 0, 0, 5, 4, '#ab4f44')
    path(g, [[0, 1], [6, -6, 13, -9]], null, '#ffd586', 1.8)
    oval(g, 13, -9, 2.4, 2, '#ffe6a4')
    g.restore()
  }

  // Two twigs that stand over a title, 338 by 91 with the middle at 169, 45.
  function laurels(g) {
    g.translate(169, 45)
    for (var sign = -1; sign <= 1; sign += 2) {
      g.save()
      g.scale(sign, 1)
      path(g, [[5, 14], [77, 18, 136, 13, 164, -15]], null, '#dcad78', 2)
      for (var i = 0; i < 7; i++) {
        var x = 55 + i * 15
        var y = 13 - i * i * 0.55
        path(g, [[x, y], [x + 6, y - 20, x + 16, y - 17], [x + 16, y - 2, x, y], []], i % 2 ? '#dbac79' : '#c99a78')
        path(g, [[x + 4, y + 1], [x + 15, y + 20, x + 27, y + 15], [x + 20, y + 4, x + 4, y + 1], []], i % 2 ? '#b58370' : '#c18c6b')
      }
      g.restore()
    }
  }

  function clamp(value, low, high) { return Math.max(low, Math.min(high, value)) }
  function mix(a, b, t) { return a + (b - a) * t }
  function ease(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t) }
  function out(t) { return 1 - Math.pow(1 - clamp(t, 0, 1), 3) }
  // A little too far and back: for what lands or pops up.
  function pop(t) { t = clamp(t, 0, 1) - 1; return t * t * (2.6 * t + 1.6) + 1 }
  function step(t, from, to) { return ease((t - from) / (to - from)) }

  root.HafaStory = {
    COLOURS: COLOURS,
    paint: { path: path, oval: oval, rect: rect, grad: grad, glow: glow, layer: layer, random: random, grain: grain, star: star, flower: flower, laurels: laurels },
    math: { clamp: clamp, mix: mix, ease: ease, out: out, pop: pop, step: step }
  }
}(typeof window !== 'undefined' ? window : this))
