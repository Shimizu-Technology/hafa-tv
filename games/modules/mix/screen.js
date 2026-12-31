/* Party Mix on a beach stage. The card gives the cue and the lanes show what
 * happens. The upper right belongs to the live picture on every screen. */
(function (root) {
  'use strict'
  var kit, art, heard
  var INK = '#102d38', DEEP = '#0b2530', CREAM = '#fff1cb'
  var GOLD = '#ffcd78', MINT = '#91e1bc', CORAL = '#ff9479'
  // The wire order and the crab’s wake time are in moves.mjs.
  var CUE = ['Duck!', 'Freeze!', 'Pop!', 'Catch!', 'Save!', 'Dodge!', 'Flap!', 'Wipe!', 'Clap!', 'Star!', 'Hold!', 'Swing!', 'Wave!', 'Lean!']
  var SHEET = ['#b8decf', '#f6c98c', '#b7e4eb', '#ffd391', '#c4dda8', '#ffb7a2', '#bcded0',
    '#b8d8eb', '#f0c0a2', '#fadd97', '#b8e5cd', '#f1c8a2', '#b5dce9', '#bddcc7']
  var HIT_WORD = ['Feather hat!', 'Nice statue!', 'Bubble beard!', 'Mango hug!', 'Puffer ball!', 'X went swimming!',
    'Chick lift!', 'Clean snout!', 'Bug pancake!', 'Star shades!', 'Crab cork!', 'Shell strike!', 'Captain waves!', 'Dry ride!']
  var MISS_WORD = ['Gull scarf!', 'Crab saw!', 'Bubble escape!', 'Mango splat!', 'Ball bath!', 'X gets dizzy!',
    'Chicken nap!', 'Fog moustache!', 'Bug gets away!', 'Sleepy star!', 'Crab shower!', 'Coconut nap!', 'Boat snores!', 'Wet captain!']
  var CHIME = ['dash', 'freeze', 'pop', 'blop', 'keeperSmack', 'splash', 'hop', 'squirt', 'smack', 'gold', 'knock', 'bump', 'where', 'splash']
  var OOPS = ['fall', 'laugh', 'tingle', 'splat', 'splash', 'bonk', 'snore', 'dash', 'tingle', 'snore', 'squirt', 'knock', 'snore', 'fall']

  function bound(n) { return Math.max(0, Math.min(1, n)) }
  function ease(n) { n = bound(n); return n * n * (3 - 2 * n) }
  function rect(g, x, y, w, h, color) { g.fillStyle = color; g.fillRect(x, y, w, h) }
  function oval(g, x, y, w, h, color, edge) {
    art.oval(g, x, y, w, h)
    g.fillStyle = color; g.fill()
    if (edge) { g.strokeStyle = INK; g.lineWidth = edge; g.stroke() }
  }
  function dot(g, x, y, r, color) { art.dot(g, x, y, r, color) }
  function shape(g, pts, color, edge) {
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1])
    for (var i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1])
    g.closePath(); g.fillStyle = color; g.fill()
    if (edge) { g.strokeStyle = INK; g.lineWidth = edge; g.lineJoin = 'round'; g.stroke() }
  }
  function line(g, ps, color, w) {
    g.beginPath(); g.moveTo(ps[0], ps[1])
    for (var i = 2; i < ps.length; i += 2) g.lineTo(ps[i], ps[i + 1])
    g.lineCap = g.lineJoin = 'round'; g.strokeStyle = color; g.lineWidth = w; g.stroke()
  }
  function box(g, x, y, w, h, r, color) {
    g.beginPath(); g.moveTo(x + r, y)
    g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r)
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r)
    g.closePath(); g.fillStyle = color; g.fill()
  }
  function eyes(g, x, y, closed) {
    if (closed) { line(g, [x - 13, y, x - 5, y, x + 5, y - 1, x + 13, y - 1], INK, 3); return }
    dot(g, x - 8, y, 2.6, INK); dot(g, x + 8, y, 2.6, INK)
  }
  function arrow(g, x, y, angle, scale) {
    g.save(); g.translate(x, y); g.rotate(angle); g.scale(scale, scale)
    line(g, [-19, 0, 15, 0, 4, -11, 15, 0, 4, 11], INK, 5); g.restore()
  }
  function star(g, x, y, r, color) {
    var pts = []
    for (var i = 0; i < 10; i++) {
      var a = (i / 5 - 0.5) * Math.PI, s = i % 2 === 0 ? r : r * 0.49
      pts.push([x + s * Math.cos(a), y + s * Math.sin(a)])
    }
    shape(g, pts, color, 2.8)
  }
  function drops(g, x, y, color) {
    for (var i = -1; i <= 1; i++) {
      line(g, [x + i * 11, y - 7, x + i * 22, y - 13 - (1 - Math.abs(i)) * 9], color, 4)
    }
  }

  function coconut(g, x, y, r, cracked, face) {
    g.save(); g.translate(x, y); g.scale(r / 20, r / 20)
    oval(g, 0, 0, 21, 18, cracked ? '#a87360' : '#d58b55', 2.7)
    if (cracked) {
      shape(g, [[-19, 2], [-8, -4], [-3, 3], [6, -5], [18, -1], [8, 1], [0, 8], [-8, 1]], CREAM, 1.5)
    } else {
      line(g, [-16, 6, -9, 11, 1, 13, 10, 9], '#a25f41', 2.3)
      if (face) { eyes(g, 0, -4, false); line(g, [-4, 3, 0, 6, 4, 3], INK, 2) }
      else { dot(g, 8, -6, 2.3, INK); dot(g, 14, -2, 1.8, INK) }
    }
    g.restore()
  }

  // Each toy is drawn as a small illustration, with a different punchline
  // on either outcome. The same little puppet and toy appear on the cue card.
  var toys = [
    function gull(g, mood) {
      shape(g, [[-38, 6], [-29, -11], [-12, -9], [0, 2], [29, -12], [41, -5], [17, 15], [-7, 13]], CREAM, 3)
      dot(g, 13, 1, 3, INK); shape(g, [[28, 3], [43, 7], [31, 13]], GOLD, 2)
      if (mood === 1) shape(g, [[-22, -3], [-12, -31], [4, -21], [-6, 4]], '#fff', 2.4)
      if (mood === 2) line(g, [-20, 17, -27, 33, 11, 28, 22, 36], CORAL, 7)
    },
    function crab(g, mood, p) {
      line(g, [-18, 6, -31, 14, -34, 28, -22, 18, -11, 16], INK, 4)
      line(g, [18, 6, 31, 14, 34, 28, 22, 18, 11, 16], INK, 4)
      oval(g, 0, 6, 30, 20, CORAL, 3)
      shape(g, [[-20, 4], [-39, -5], [-43, -21], [-34, -22], [-33, -11], [-24, -14], [-19, -8]], CORAL, 2.5)
      shape(g, [[20, 4], [39, -5], [43, -21], [34, -22], [33, -11], [24, -14], [19, -8]], CORAL, 2.5)
      if (mood === 1) { oval(g, 1, -18, 18, 5, GOLD, 2); eyes(g, 0, 3, true) }
      else if (mood === 2 || p > 0.42) {
        oval(g, -10, -8, 8, 11, CREAM, 2); oval(g, 10, -8, 8, 11, CREAM, 2)
        eyes(g, 0, -6, false)
        if (mood === 2) oval(g, 0, 12, 9, 6, INK)
      } else eyes(g, 0, 3, true)
    },
    function bubbles(g, mood, p, count) {
      for (var i = 0; i < 3; i++) {
        var x = [11, -13, 10][i], y = 24 - i * 26
        if (mood === 1 || i < count) {
          dot(g, x - 10, y + 3, 6, '#a4e8df'); dot(g, x + 9, y + 5, 8, '#f6ffec'); dot(g, x, y - 4, 9, '#d5f6e3')
        } else {
          if (mood === 2) { x += i * 9 - 10; y -= 13 }
          oval(g, x, y, 15, 15, '#a0e4ea', 2.6); line(g, [x - 7, y - 2, x - 4, y - 7, x, y - 8], CREAM, 2.7)
        }
      }
      if (mood === 1) eyes(g, 1, -16, false)
    },
    function mango(g, mood) {
      if (mood === 2) {
        shape(g, [[-44, 15], [-26, 5], [-20, -15], [-6, -7], [14, -27], [19, -7], [41, -12], [27, 4], [39, 16], [15, 11], [-4, 24], [-12, 12]], GOLD, 3)
        drops(g, -11, -10, CORAL); eyes(g, 6, 7, false); return
      }
      oval(g, 1, 3, 26, 34, GOLD, 3)
      shape(g, [[-1, -28], [12, -45], [33, -38], [16, -27]], MINT, 2.5)
      eyes(g, 0, 3, false)
      if (mood === 1) line(g, [-30, 14, -18, 26, 1, 22, 18, 27, 32, 11], CORAL, 10)
      else line(g, [-6, 15, 0, 18, 7, 14], INK, 2.5)
    },
    function ball(g, mood) {
      if (mood === 2) { oval(g, 0, 24, 43, 7, '#87dde8', 2); drops(g, 0, 20, '#3692ab') }
      if (mood === 1) {
        for (var i = 0; i < 8; i++) { var a = i / 4 * Math.PI; line(g, [20 * Math.cos(a), 20 * Math.sin(a), 36 * Math.cos(a), 36 * Math.sin(a)], INK, 7) }
      }
      oval(g, 0, 0, mood === 1 ? 30 : 23, mood === 1 ? 30 : 23, CREAM, 3)
      shape(g, [[-7, -12], [9, -10], [13, 4], [1, 13], [-11, 4]], '#799ea7', 2)
      if (mood === 1) eyes(g, 1, 1, false)
    },
    function crossed(g, mood) {
      if (mood === 1) oval(g, 0, 22, 40, 9, '#89dce6', 2)
      var x = mood === 2 ? 12 : 0
      line(g, [x - 20, -21, x + 20, 19], INK, 18)
      line(g, [x + 20, -21, x - 20, 19], INK, 18)
      line(g, [x - 20, -21, x + 20, 19], CORAL, 10)
      line(g, [x + 20, -21, x - 20, 19], CORAL, 10)
      if (mood === 2) { star(g, -26, -24, 11, GOLD); star(g, 37, -33, 9, GOLD) }
      if (mood === 1) drops(g, 0, 21, '#498e9b')
    },
    function chick(g, mood) {
      oval(g, 0, 8, 22, 24, GOLD, 3)
      oval(g, -21, 2, mood === 1 ? 22 : 12, 10, '#f5a85a', 2.6)
      oval(g, 21, 2, mood === 1 ? 22 : 12, 10, '#f5a85a', 2.6)
      oval(g, 1, -17, 17, 15, GOLD, 3)
      triangleBeak(g, 5, -12)
      if (mood === 1) { line(g, [-11, 41, -11, 36, 12, 37, 12, 41], INK, 3); drops(g, 0, 40, '#44939b') }
      if (mood === 2) { oval(g, 0, 24, 33, 10, '#cf805f', 3); eyes(g, 0, -19, true) }
    },
    function windowToy(g, mood) {
      box(g, -33, -36, 66, 69, 9, INK)
      box(g, -28, -31, 56, 59, 6, mood === 1 ? '#8cd0df' : '#e4eeee')
      if (mood === 1) {
        oval(g, 0, 9, 21, 14, CORAL, 2); oval(g, -6, 10, 2, 4, INK); oval(g, 6, 10, 2, 4, INK)
        line(g, [11, -23, 21, -25], CREAM, 3)
      } else if (mood === 2) {
        shape(g, [[-25, 2], [-14, 4], [0, -3], [14, 4], [25, 2], [17, 16], [0, 10], [-16, 16]], INK)
        eyes(g, 0, -12, false)
      } else { line(g, [-20, -15, -9, -20, 2, -17], '#97bdc5', 4); line(g, [-17, 8, 16, 6], '#97bdc5', 4) }
    },
    function bug(g, mood) {
      oval(g, 0, mood === 1 ? 13 : 7, mood === 1 ? 28 : 14, mood === 1 ? 7 : 23, '#896b9f', 3)
      oval(g, -17, -5, 15, 7, CREAM, 2); oval(g, 17, -5, 15, 7, CREAM, 2)
      dot(g, 0, -11, 9, CORAL); eyes(g, 0, -11, false)
      if (mood === 1) line(g, [-23, 28, 23, 28], GOLD, 7)
      else if (mood === 2) { line(g, [-40, 14, -28, 8], INK, 3); line(g, [-39, 24, -23, 19], INK, 3) }
      else line(g, [4, -15, 22, -26], INK, 3)
    },
    function starToy(g, mood) {
      star(g, 0, 0, 40, GOLD)
      if (mood === 1) {
        box(g, -20, -8, 18, 11, 4, INK); box(g, 2, -8, 18, 11, 4, INK); line(g, [-6, -6, 6, -6], INK, 3)
      } else eyes(g, 0, -4, mood === 2)
      if (mood === 2) { line(g, [-29, 18, 23, 24], '#c98075', 7); oval(g, 0, 11, 3, 4, INK) }
      if (mood === 1) line(g, [-8, 9, -2, 13, 8, 8], INK, 3)
    },
    function pipe(g, mood) {
      box(g, -21, -27, 42, 53, 5, INK)
      box(g, -16, -22, 32, 42, 3, '#cb805b')
      oval(g, 0, 2, 18, 13, '#75949f', 3)
      if (mood === 1) {
        oval(g, 0, 5, 22, 15, CORAL, 3); eyes(g, 0, 1, false)
        line(g, [-16, 16, -31, 24, -37, 18], CORAL, 5); line(g, [16, 16, 29, 24, 35, 18], CORAL, 5)
      } else {
        drops(g, 0, 9, '#67cfe5'); line(g, [-11, 15, -19, 24, -23, 34, 21, 34, 14, 24, 8, 16], '#6ed9ed', mood === 2 ? 9 : 4)
      }
    },
    function swingToy(g, mood) {
      coconut(g, mood === 1 ? -19 : 0, mood === 2 ? 13 : 4, 21, false, true)
      if (mood === 1) {
        shape(g, [[13, 28], [9, -8], [17, -15], [24, -10], [28, 26]], CREAM, 2.5)
        shape(g, [[31, 27], [29, -18], [39, -25], [43, -18], [42, 29]], GOLD, 2.5)
        drops(g, 24, -12, '#a15c4b')
      } else if (mood === 2) oval(g, 0, 30, 34, 6, '#ab755a', 2)
      else line(g, [24, -12, 33, -2, 33, 9], INK, 3)
    },
    function boat(g, mood) {
      shape(g, [[-39, 12], [40, 10], [27, 29], [-27, 29]], CORAL, 3)
      line(g, [0, 10, 0, -34], INK, 3)
      shape(g, [[-3, 7], [-4, -29], [-34, 5]], CREAM, 2.6)
      shape(g, [[4, 6], [4, -24], [27, 5]], GOLD, 2.6)
      if (mood === 1) { oval(g, 27, -5, 8, 9, CREAM, 2); line(g, [28, -8, 35, -16, 35, -22], INK, 3) }
      if (mood === 2) line(g, [4, -35, 14, -35, 4, -42, 14, -42], INK, 2.5)
    },
    function canoe(g, mood) {
      g.save(); g.rotate(mood === 2 ? 0.43 : mood === 1 ? -0.12 : 0)
      shape(g, [[-43, 6], [-21, 13], [21, 13], [43, 6], [24, 27], [-24, 27]], '#d48359', 3)
      line(g, [3, 25, 15, -20], INK, 4)
      oval(g, 4, 20, 8, 11, GOLD, 2)
      oval(g, -5, -1, 12, 14, MINT, 3); eyes(g, -6, -6, false)
      g.restore()
      if (mood === 2) drops(g, 22, 23, '#4198b6')
      if (mood === 1) line(g, [-33, 34, -7, 32, 23, 34], '#3197ae', 3)
    }
  ]
  function triangleBeak(g, x, y) { shape(g, [[x - 3, y - 3], [x + 14, y], [x - 3, y + 4]], CORAL, 2); dot(g, x - 6, y - 8, 2.3, INK) }

  function toy(g, n, x, y, scale, mood, p, count) {
    g.save(); g.translate(x, y); g.scale(scale, scale)
    toys[n](g, mood, p, count)
    g.restore()
  }

  function back(g) {
    rect(g, 0, 0, 960, 540, DEEP)
    oval(g, 741, 57, 37, 37, '#e7be83')
    shape(g, [[0, 197], [180, 122], [297, 178], [433, 114], [559, 165], [632, 144], [807, 196], [960, 158], [960, 411], [0, 411]], '#144351')
    shape(g, [[0, 218], [140, 248], [320, 219], [570, 245], [693, 218], [890, 239], [960, 214], [960, 452], [0, 452]], '#23575e')
    shape(g, [[0, 386], [127, 405], [356, 374], [527, 405], [750, 383], [960, 411], [960, 452], [0, 452]], '#2b6267')
    // A palm hanging over the empty shore, below the camera window.
    line(g, [875, 438, 891, 384, 887, 322], '#153940', 13)
    shape(g, [[887, 322], [848, 308], [825, 327], [836, 298], [871, 296], [887, 315], [914, 293],
      [941, 304], [949, 326], [916, 311], [894, 325], [926, 334], [936, 359], [914, 347], [885, 331],
      [865, 352], [840, 363], [854, 337]], '#153940')
    rect(g, 0, 436, 960, 104, '#153940')
    line(g, [24, 445, 936, 445], '#52827a', 2)
  }

  // One large drawing per word, with generous gestures and no leg movement.
  function model(g, kind, x, y, way, p, slot) {
    var l = [-49, 131], r = [42, 130], down = 0, over = 0
    if (kind === 0) down = 30 * p
    if (kind === 1) { l = [-57, 77 - 48 * p]; r = [61, 32 + 41 * p] }
    if (kind === 2) r = [48, 113 - 114 * p]
    if (kind === 3) r = [53 - 24 * p, 133 - 42 * p]
    if (kind === 4) r = [35 + 42 * p, 133 - 60 * p]
    if (kind === 5 || kind === 13) over = way * p * 34
    if (kind === 6) { l = [-65, 103 - 91 * p]; r = [66, 101 - 87 * p] }
    if (kind === 7) r = [18 + 69 * p, 67]
    if (kind === 8) { l = [-53 + 47 * p, 97]; r = [52 - 46 * p, 99] }
    if (kind === 9) r = [40 + 28 * p, 124 - 130 * p]
    if (kind === 10) r = [57, 123 - 53 * p]
    if (kind === 11) r = [47 - 13 * p, 150 - 75 * p]
    if (kind === 12) r = [51 + 32 * p, 23]
    var points = [[over, 23 + down], [-23 + over, 52 + down], [23 + over, 52 + down],
      [(l[0] - 25 + over) / 2, (l[1] + 62 + down) / 2], [(r[0] + 25 + over) / 2, (r[1] + 62 + down) / 2],
      [l[0] + over, l[1] + down], [r[0] + over, r[1] + down], [-16, 117], [16, 117], [-24, 146], [24, 146], [-29, 175], [29, 175]]
    g.save(); g.translate(x, y); g.scale(0.6, 0.6)
    points = points.map(function (p) { return [p[0] * 1.67, p[1] * 1.67] })
    art.drawPuppet(g, slot, points, { face: 'happy' })
    g.restore()
    if (kind === 0) arrow(g, x - 64, y + 57, Math.PI / 2, 0.8)
    if (kind === 5 || kind === 13) arrow(g, x + way * 62, y + 40, way < 0 ? Math.PI : 0, 0.8)
    if (kind === 2 || kind === 9 || kind === 11) arrow(g, x + 77, y + 111, -Math.PI / 2, 0.75)
    if (kind === 7 || kind === 12 || kind === 4) arrow(g, x + 57, y + (kind === 12 ? 49 : 88), 0, 0.75)
  }

  function laneCard(g, n, phase, since, way, outcome, slot, ms, still) {
    var word = n === 1 && since < 2750 ? 'Move!' : CUE[n]
    var motion = still ? 1 : (1 - Math.cos(since / 760 * 2 * Math.PI)) / 2
    var telling = phase === 2 && outcome !== 3
    if (n === 1 && since >= 2750) motion = 0.5
    if (n === 10 || n === 2 || n === 3 || n === 4 || n === 11) motion = still ? 1 : ease((since % 1500) / 690)
    box(g, 25, 82, 222, 344, 17, DEEP)
    box(g, 24, 77, 220, 343, 16, SHEET[n])
    g.save(); g.font = '900 49px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillStyle = INK; g.fillText(word, 134, 125, 201); g.restore()
    line(g, [45, 157, 222, 157], '#52777c', 1.6)
    model(g, n, 121, 186, way, motion, slot)
    if (n !== 0) oval(g, 195, 357, 37, 35, 'rgba(255,255,255,0.38)')
    toy(g, n, n === 0 ? 177 : 195, n === 0 ? 183 : 355, n === 0 ? 0.64 : 0.78, telling ? outcome : 0, since / 6500, 0)
    if (telling) {
      box(g, 32, 389, 203, 25, 8, INK)
      kit.fit(outcome === 1 ? HIT_WORD[n] : MISS_WORD[n], 133, 409, 19, 188, CREAM)
    }
    var share = phase === 0 ? bound(since / 1000) : phase === 1 ? bound(ms) : 1
    rect(g, 35, 427, 198, 4, '#456a6a')
    rect(g, 35, 427, 198 * share, 4, phase === 0 ? GOLD : MINT)
  }

  function seated(g, p) {
    var a = p[7] || p[8]
    var b = p[1] || p[2]
    if (!a || !b) return
    var lx = p[7] && p[8] ? (p[7][0] + p[8][0]) / 2 : a[0]
    var y = a[1] + 16
    var thighA = p[9] && p[9][1] - a[1], thighB = p[10] && p[10][1] - a[1]
    if (Math.max(thighA || 0, thighB || 0) > (a[1] - b[1]) * 0.52) return
    line(g, [lx - 34, y, lx - 38, y + 88, lx - 31, y + 91], '#2b2526', 9)
    line(g, [lx + 34, y, lx + 38, y + 88, lx + 31, y + 91], '#2b2526', 9)
    box(g, lx - 47, y - 8, 94, 17, 5, '#d5a773')
    box(g, lx - 42, y - 65, 84, 27, 9, '#8ab5ae')
  }

  function target(g, n, x, since, p, way, mood, count, still, reaction) {
    var motion = still ? 0.5 : ease(p)
    var float = still ? 0 : Math.sin(since / 420) * 7
    var y = [166, 385, 211, 295, 264, 188, 159, 213, 177, 160, 238, 365, 348, 379][n]
    var dx = [0, 72, 76, 74, 80, 0, 74, 80, 78, 74, 79, 65, 69, 34][n] * way
    if (n === 0) dx = way * (60 - motion * 114)
    if (n === 3) y -= (1 - motion) * 118
    if (n === 4) y -= (1 - motion) * 32
    if (n === 5) dx = -way * motion * 24
    if (n === 6 && mood === 1) y -= 25
    if (n === 8) y += motion * 46
    if (n === 11 && mood === 1) dx += way * 14
    if (n === 12 && mood === 1) dx += way * 12
    if (n === 13) dx = 0
    if (mood === 3) return
    // Keep the joke outside the player's head area, even for small bends.
    if (n === 0 || n === 5 || n === 6 || n === 8 || n === 9) y = Math.min(170, y)
    var jump = !still && reaction >= 0 && reaction < 0.62 ? Math.sin(bound(reaction / 0.62) * Math.PI) : 0
    y -= jump * (mood === 1 ? 23 : 12)
    var big = mood === 0 && (n === 0 || n === 3 || n === 4 || n === 5) ? 0.93 + motion * 0.36 : 1.13
    toy(g, n, x + dx, y + float, big + jump * 0.15, mood, p, count)
    if (mood === 1) drops(g, x + dx, y - 25, MINT)
    if (mood === 2) drops(g, x + dx, y - 25, CORAL)
  }

  function stage(g, now, data, since) {
    var n = data[0], people = now.people, two = people.length === 2
    var p = bound((since - 1000) / (data[4] - 2500))
    var middle = two ? [385, 640] : [520]
    var width = two ? 233 : 467
    for (var i = 0; i < people.length; i++) {
      var x = middle[i], one = people[i], way = two ? (i === 0 ? -1 : 1) : data[7]
      var lane = data[8][i] || [0, 0, -1]
      var mood = lane[0]
      var reaction = mood === 1 ? (since - lane[2]) / 1000 : (since - data[4] + 850) / 1000
      var points = one.points
      box(g, x - width / 2, 119, width, 299, 15, '#214a51')
      line(g, [x - width / 2 + 13, 405, x + width / 2 - 13, 405], '#5b8a85', 2)
      oval(g, x, 402, 73, 11, INK)
      if (data[1] === 0) {
        // The cue retains the same word and figure while live bodies become visible.
        toy(g, n, x + way * 76, 176, 1.02, 0, p, 0)
      } else {
        target(g, n, x, since, p, way, mood, lane[1], now.isStill || kit.still, reaction)
      }
      if (n === 5 || n === 13) {
        g.save(); g.translate(x + way * 88, 221)
        line(g, [-13 * way, 0, 13 * way, 0, 4 * way, -8, 13 * way, 0, 4 * way, 8], MINT, 5)
        g.restore()
      }
      if (points && one.here) {
        var at = two ? (i === 0 ? 270 : 690) : 480
        g.save()
        // Clip each puppet to its own lane. The camera corner is outside both.
        var extra = two ? 20 : 0
        g.beginPath(); g.rect(x - width / 2 - (i === 0 ? extra : 0), 109, width + extra, 313); g.clip()
        var floor = Math.max(points[11] ? points[11][1] : 479, points[12] ? points[12][1] : 479)
        var scale = Math.min(0.64, 180 / Math.max(200, floor - 205))
        g.translate(x - at * scale, 222 - 205 * scale); g.scale(scale, scale)
        seated(g, points)
        art.drawPuppet(g, one.slot, points, { face: mood === 2 ? 'wow' : 'happy' })
        g.restore()
      }
      if (mood === 1 || mood === 2) {
        var stamp = mood === 1 ? MINT : CORAL
        box(g, x - 15, 389, 30, 29, 7, stamp)
        if (mood === 1) line(g, [x - 7, 402, x - 2, 407, x + 7, 397], INK, 3.2)
        else line(g, [x - 7, 402, x - 2, 397, x + 1, 407, x + 7, 401], INK, 3.2)
      }
    }
  }

  function footer(g, data) {
    for (var i = 0; i < 5; i++) coconut(g, 51 + 43 * i, 482, 16, i >= data[5], false)
    star(g, 694, 482, 16, GOLD)
    kit.write(String(data[6]), 727, 487, 35, CREAM)
    for (i = 0; i < 10; i++) {
      var mark = data[9][i], x = 304 + 34 * i
      box(g, x, 468, 26, 29, 5, mark === 1 ? MINT : mark === 2 ? CORAL : mark === 3 ? '#8ca8a5' : i === data[2] ? GOLD : '#2d565f')
      if (mark === 1) line(g, [x + 6, 482, x + 11, 487, x + 19, 478], INK, 2.5)
      if (mark === 2) line(g, [x + 6, 482, x + 11, 477, x + 14, 487, x + 20, 481], INK, 2.5)
      if (mark === 3) line(g, [x + 7, 483, x + 19, 483], INK, 2.5)
    }
  }

  function parade(g, data, since, still) {
    var p = still ? 1 : ease(since / 2600)
    var x = 384 + p * 112, y = 335
    box(g, 83, 101, 681, 319, 22, '#215057')
    kit.fit(data[5] === 0 ? 'Coconut snacks!' : 'Coconut parade!', 424, 178, 56, 620, CREAM)
    box(g, x - 174, y - 37, 348, 61, 13, '#b46a4a')
    line(g, [x - 169, y - 33, x + 169, y - 33], GOLD, 5)
    oval(g, x - 118, y + 25, 21, 23, INK); oval(g, x + 118, y + 25, 21, 23, INK)
    dot(g, x - 118, y + 25, 7, GOLD); dot(g, x + 118, y + 25, 7, GOLD)
    for (var j = 0; j < 5; j++) {
      var bob = still ? 0 : Math.sin(since / 260 + j * 0.8) * 7
      coconut(g, x - 132 + j * 66, y - 54 + bob, 25, j >= data[5], true)
    }
    line(g, [x + 146, y - 38, x + 146, y - 140], CREAM, 4)
    shape(g, [[x + 147, y - 140], [x + 192, y - 129], [x + 147, y - 116]], CORAL, 2)
  }

  function rest(g, view) {
    var score = view.score
    if (score !== null && view.result) {
      var shells = view.result.shells
      box(g, 71, 90, 686, 329, 21, '#215057')
      star(g, 367, 187, 29, GOLD)
      kit.write(String(score), 450, 190, 94, CREAM)
      kit.fit(view.line, 414, 253, 39, 630, CREAM)
      for (var i = 0; i < 5; i++) coconut(g, 287 + i * 64, 326, 24, i >= shells, true)
    }
    kit.fit(view.last ? 'What a team!' : view.lost ? 'Look at your phones' : 'Tap Play again on a phone',
      413, 466, 34, 690, CREAM)
  }

  root.HafaBody.add('mix', {
    title: 'Party Mix',
    mount: function (tools) { kit = tools; art = tools.art },
    unmount: function () { kit = art = heard = null },
    begin: function () { heard = null },
    back: back,
    rest: rest,
    demo: function (g, ms, view) {
      back(g)
      var cards = [2, 0, 12]
      for (var i = 0; i < 3; i++) {
        g.save(); g.translate(86 + i * 290, 96); g.scale(0.83, 0.83)
        laneCard(g, cards[i], 0, kit.still ? 700 : ms % 3000, -1, 0, view.slots[i % view.slots.length], 0, kit.still)
        g.restore()
      }
      for (i = 0; i < 5; i++) coconut(g, 366 + i * 56, 480, 20, false, true)
    },
    frame: function (data, time) {
      if (!data || data.length < 10 || time.ms < 0 || time.isStill) return
      var n = data[0], phase = data[1], turn = data[2], ms = time.ms - data[3]
      var wake = n === 1 && phase !== 3 && ms >= 2750
      var hits = data[8].filter(function (lane) { return lane[0] === 1 }).length
      var mood = data[9][turn]
      if (heard) {
        if (heard.phase !== 3 && phase === 3) kit.sound('mixCart')
        else if (heard.turn !== turn) kit.sound('mixCue')
        else if (!heard.wake && wake) kit.sound('freeze')
        else if (hits > heard.hits) kit.sound(CHIME[n])
        if (heard.turn === turn && heard.mood === 0 && mood === 2) {
          kit.sound(OOPS[n]); kit.sound('mixCrack')
        }
      }
      heard = { turn: turn, phase: phase, wake: wake, hits: hits, mood: mood }
    },
    draw: function (g, now) {
      var data = now.newest
      if (!data || data.length < 10) return
      back(g)
      var since = Math.max(0, now.ms - data[3])
      footer(g, data)
      if (data[1] === 3) { parade(g, data, since, (now.isStill || kit.still)); return }
      laneCard(g, data[0], data[1], since, now.people.length === 2 ? -1 : data[7],
        data[9][data[2]], now.view.slots[0], 1 - (since - 1000) / (data[4] - 1000), (now.isStill || kit.still))
      stage(g, now, data, since)
    }
  })
}(typeof window !== 'undefined' ? window : this))
