/* Party Mix. Every cue gets a little world of its own. The upper right belongs to the camera. */
(function (root) {
  'use strict'
  var kit, art, heard
  var INK = '#102d38', DEEP = '#0b2530', CREAM = '#fff1cb'
  var GOLD = '#ffcd78', MINT = '#91e1bc', CORAL = '#ff9479'
  // The wire order and the crab’s wake time are in moves.mjs.
  var CUE = ['Duck!', 'Freeze!', 'Pop!', 'Catch!', 'Save!', 'Dodge!', 'Flap!', 'Wipe!', 'Clap!', 'Star!', 'Hold!', 'Swing!', 'Wave!', 'Lean!']
  var HIT_WORD = ['Feather hat!', 'Nice statue!', 'Bubble beard!', 'Mango hug!', 'Puffer ball!', 'X went swimming!',
    'Chick lift!', 'Clean snout!', 'Bug pancake!', 'Star shades!', 'Crab cork!', 'Shell strike!', 'Captain waves!', 'Dry ride!']
  var MISS_WORD = ['Gull scarf!', 'Crab saw!', 'Bubble escape!', 'Mango splat!', 'Ball bath!', 'X gets dizzy!',
    'Chicken nap!', 'Fog moustache!', 'Bug gets away!', 'Sleepy star!', 'Crab shower!', 'Coconut nap!', 'Boat snores!', 'Wet captain!']
  var CHIME = ['dash', 'freeze', 'pop', 'blop', 'keeperSmack', 'splash', 'hop', 'squirt', 'smack', 'gold', 'knock', 'bump', 'where', 'splash']
  var OOPS = ['fall', 'laugh', 'tingle', 'splat', 'splash', 'bonk', 'snore', 'dash', 'tingle', 'snore', 'squirt', 'knock', 'snore', 'fall']
  var CALL = ['branch', 'snore', 'pop', 'blop', 'keeperKick', 'side', 'hop', 'dash', 'knock', 'gold', 'squirt', 'tug', 'where', 'splash']
  var DEMO = 0, REACT = 2, PARADE = 3, RALLY = 4, BOSS = 5
  var WORD = 820, WAKE = 2750, BOSS_AT = 75000, PARADE_AT = 86000
  var SKIES = [
    ['#7BD9F2','#C8F3F2','#249DAD','#FFD48A'], ['#6155A2','#BA89C4','#6559A0','#E29B80'],
    ['#46C6E4','#9BF2E5','#45BAC0','#B2ECD6'], ['#FFE096','#FFD49D','#77B685','#F3BE6E'],
    ['#6FCCEB','#D7F6EB','#42A8B2','#EFC77F'], ['#F59DAC','#FFD3B6','#72579C','#D28DAD'],
    ['#A5DFEF','#F5E6AA','#8DBB88','#F5C773'], ['#C8E5E8','#F0FFF5','#7EBBC5','#D0E9E7'],
    ['#343567','#685790','#454779','#8981AD'], ['#FFAB74','#FFE59B','#D96A87','#F7B596'],
    ['#72D7CD','#C0EBD5','#B1815D','#D9A675'], ['#FFC38D','#FFE1A3','#CD7D69','#EDB27B'],
    ['#91D9EA','#FFD3A8','#36A2B4','#B5DCCD'], ['#93D9E9','#D2EDB5','#3B9FAD','#86BF83']
  ]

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
      if (face) eyes(g, 0, -8, true)
    } else {
      line(g, [-16, 6, -9, 11, 1, 13, 10, 9], '#a25f41', 2.3)
      if (face) { eyes(g, 0, -4, false); oval(g, 0, 5, 5, 4, INK) }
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
    function bubbles(g, mood, p, count, golden) {
      for (var i = 0; i < 3; i++) {
        var x = [11, -13, 10][i], y = 24 - i * 26
        if (mood === 1 || i < count) {
          dot(g, x - 10, y + 3, 6, '#a4e8df'); dot(g, x + 9, y + 5, 8, '#f6ffec'); dot(g, x, y - 4, 9, '#d5f6e3')
        } else {
          if (mood === 2) { x += i * 9 - 10; y -= 13 }
          oval(g, x, y, 15, 15, golden ? '#ffcf70' : '#a0e4ea', 2.6); line(g, [x - 7, y - 2, x - 4, y - 7, x, y - 8], CREAM, 2.7)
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

  function toy(g, n, x, y, scale, mood, p, count, variant) {
    g.save(); g.translate(x, y); g.scale(scale, scale)
    toys[n](g, mood, p, count, variant)
    g.restore()
  }

  function cloud(g, x, y, s) {
    oval(g, x - 24 * s, y + 3 * s, 29 * s, 12 * s, '#f4ffed')
    oval(g, x, y - 7 * s, 28 * s, 19 * s, '#f4ffed')
    oval(g, x + 24 * s, y + 4 * s, 30 * s, 12 * s, '#f4ffed')
  }

  function palm(g, x, y, size, way, color) {
    g.save(); g.translate(x, y); g.scale(size * way, size)
    line(g, [0, 0, 13, -66, 5, -134], color, 14)
    shape(g, [[5,-134],[-58,-133],[-87,-101],[-69,-148],[-33,-160],[5,-146],[46,-170],[83,-162],[105,-130],
      [65,-142],[22,-139],[58,-114],[63,-88],[22,-110],[5,-133],[-23,-109],[-48,-92],[-33,-126]], color)
    g.restore()
  }

  function water(g, y, color) {
    for (var i = 0; i < 5; i++) {
      var x = 68 + 193 * i
      line(g, [x - 47, y + i % 2 * 17, x - 22, y + i % 2 * 17 - 4, x + 12, y + i % 2 * 17, x + 43, y + i % 2 * 17 - 3], color, 6)
    }
  }

  function stripes(g, top, color) {
    for (var i = 0; i < 8; i++) {
      var x = 120 * i
      shape(g, [[x,top],[x + 62,top],[x + 123,540],[x + 7,540]], color)
    }
  }

  function scenery(g, n, variant) {
    var c = SKIES[n]
    rect(g, 0, 0, 960, 540, c[0])
    rect(g, 0, 140, 960, 400, c[1])
    if (n === 7 || n === 10) {
      var grout = n === 7 ? '#aad7db' : '#97674b'
      rect(g, 0, n === 7 ? 110 : 150, 960, 390, c[2])
      for (var row = 0; row < 4; row++) {
        var top = 142 + row * 85
        line(g, [0, top, 961, top], grout, 4)
        for (var x = -30 + row % 2 * 48; x < 960; x += 155) line(g, [x, top, x, top + 85], grout, 3)
      }
      if (n === 7) {
        box(g, 96, 130, 770, 315, 32, '#548c9b')
        box(g, 108, 140, 746, 293, 25, '#c4ede9')
        line(g, [482, 144, 482, 427], '#9acbd0', 6)
        if (variant) line(g, [143, 217, 325, 174, 418, 180], '#eafeed', 20)
        else line(g, [154, 198, 276, 165, 363, 164], '#eafeed', 20)
        rect(g, 0, 454, 960, 86, c[3])
      } else {
        line(g, [0, 155, 960, 155], '#81573d', 22)
        for (var j = 0; j < 3; j++) {
          oval(g, 140 + j * 337, 216, 49, 45, '#b1734e', 4)
          oval(g, 140 + j * 337, 216, 34, 31, '#62c9d9', 3)
          line(g, [123 + j * 337, 209, 142 + j * 337, 200], CREAM, 4)
        }
        rect(g, 0, 465, 960, 75, c[3])
      }
      return
    }
    if (n === 8 || n === 9 || n === 5) {
      var floor = n === 8 ? 440 : 413
      rect(g, 0, floor, 960, 540 - floor, c[2])
      if (n === 8) {
        oval(g, 706, 130, 70, 70, '#ffe7b2')
        oval(g, 735, 107, 56, 56, c[1])
        shape(g, [[46,437],[98,191],[480,97],[861,191],[918,437]], 'rgba(205,222,247,0.21)', 3)
        line(g, [98,191,480,130,861,191], '#a99cc9', 6)
        for (var k = 1; k < 8; k++) line(g, [95 + k * 94, 200, 49 + k * 108, 436], '#9388b3', 2)
        for (k = 0; k < 6; k++) star(g, 126 + 126 * k, 166 + 40 * (k % 2), 5, '#ffe4c7')
      } else {
        shape(g, [[0,133],[189,135],[156,347],[0,438]], c[3])
        shape(g, [[960,133],[772,135],[803,347],[960,438]], c[3])
        shape(g, [[238,440],[392,141],[501,141],[678,440]], 'rgba(255,236,169,0.45)')
        oval(g, 481, 515, 440, 95, c[3])
        stripes(g, 466, 'rgba(255,243,207,0.27)')
        if (n === 5) {
          for (var s = 0; s < 4; s++) line(g, [77 + 268 * s, 277, 102 + 268 * s, 251], '#a96795', 11)
        } else {
          star(g, 109, 247, 42, GOLD); star(g, 843, 247, 42, GOLD)
        }
      }
      return
    }
    oval(g, n === 11 ? 481 : 706, n === 11 ? 219 : 133, n === 11 ? 106 : 59, n === 11 ? 106 : 59,
      n === 1 ? '#ffd3a1' : '#fff1a1')
    if (n !== 1 && n !== 11) { cloud(g, 135, 155, 1.28); cloud(g, 407, 146, 0.93) }
    shape(g, [[0,296],[158,212],[285,271],[427,234],[539,278],[744,235],[960,280],[960,540],[0,540]], c[2])
    if (n === 2 || n === 12 || n === 13 || n === 1) {
      rect(g, 0, 301, 960, 239, c[2])
      water(g, 335, 'rgba(238,255,228,0.6)'); water(g, 402, 'rgba(238,255,228,0.39)')
      shape(g, [[0,462],[149,414],[363,429],[541,507],[732,460],[960,425],[960,540],[0,540]], c[3])
      if (n === 2) {
        shape(g, [[0,445],[81,379],[111,431],[178,400],[220,469],[0,501]], '#6fb6a0')
        shape(g, [[960,437],[879,371],[839,425],[792,401],[731,488],[960,508]], '#74b9a6')
      }
      if (n === 12) {
        rect(g, 0, 429, 960, 111, '#cd955f')
        for (var w = 0; w < 5; w++) line(g, [0, 441 + w * 23, 960, 441 + w * 23], '#a97557', 2)
      }
    } else {
      shape(g, [[0,409],[174,387],[401,420],[609,367],[817,401],[960,373],[960,540],[0,540]], c[3])
      if (n === 3 || n === 6) {
        palm(g, 72, 454, 1.54, 1, '#569774'); palm(g, 887, 464, 1.4, -1, '#569774')
        if (n === 3) {
          oval(g, 89, 258, 55, 39, '#6fa77d')
          oval(g, 869, 250, 62, 46, '#6fa77d')
          for (var m = 0; m < 5; m++) oval(g, 53 + m * 20, 242 + (m % 2) * 31, 9, 12, GOLD)
        } else {
          shape(g, [[281,446],[356,376],[398,426],[521,395],[635,455]], '#eca978')
          line(g, [109,454,248,438,369,449], CREAM, 8)
        }
      }
      if (n === 4) {
        var goal = '#e9f2d4'
        for (var net = 0; net < 9; net++) line(g, [179 + net * 76, 252, 161 + net * 80, 471], 'rgba(255,253,221,0.54)', 2)
        for (net = 0; net < 6; net++) line(g, [174, 261 + net * 40, 792, 261 + net * 40], 'rgba(255,253,221,0.54)', 2)
        line(g, [164,472,179,247,781,247,797,472], INK, 14)
        line(g, [164,472,179,247,781,247,797,472], goal, 8)
        line(g, [0,492,960,492], CREAM, 6)
      }
      if (n === 11) stripes(g, 415, 'rgba(255,239,190,0.35)')
      if (n === 0) {
        shape(g, [[0,305],[170,262],[322,300],[508,263],[666,305],[960,277],[960,405],[0,405]], '#82d7d5')
        line(g, [18, 450, 218, 432, 491, 452, 760, 424, 933, 441], '#ffeab0', 13)
      }
    }
  }

  // The same pose principles as the camera figures, drawn as a large,
  // uncluttered silhouette while the word is being read.
  function model(g, n, x, y, way, motion, slot, size) {
    var l = [-52, 127], r = [46, 132], down = 0, across = 0
    if (n === 0) down = 31 * motion
    if (n === 1) { l = [-66, 77 - 52 * motion]; r = [64, 29 + 48 * motion] }
    if (n === 2) r = [51, 125 - 136 * motion]
    if (n === 3) r = [57 - 33 * motion, 132 - 51 * motion]
    if (n === 4) r = [42 + 48 * motion, 130 - 64 * motion]
    if (n === 5 || n === 13) across = way * motion * 34
    if (n === 6) { l = [-65, 112 - 124 * motion]; r = [63, 114 - 125 * motion] }
    if (n === 7) r = [9 + 76 * motion, 68]
    if (n === 8) { l = [-57 + 54 * motion, 99]; r = [56 - 54 * motion, 99] }
    if (n === 9) r = [43 + 44 * motion, 124 - 161 * motion]
    if (n === 10) r = [56 + 24 * motion, 126 - 55 * motion]
    if (n === 11) r = [59 - 28 * motion, 152 - 86 * motion]
    if (n === 12) r = [39 + 42 * motion, 29 - 9 * motion]
    var p = [[across, 20 + down], [-26 + across, 54 + down], [26 + across, 54 + down],
      [(l[0] - 28) / 2 + across, (l[1] + 69) / 2 + down], [(r[0] + 28) / 2 + across, (r[1] + 69) / 2 + down],
      [l[0] + across, l[1] + down], [r[0] + across, r[1] + down],
      [-20, 122], [20, 122], [-26, 160], [26, 160], [-28, 187], [28, 187]]
    g.save(); g.translate(x, y); g.scale(size * 0.6, size * 0.6)
    p = p.map(function (point) { return [point[0] * 1.67, point[1] * 1.67] })
    art.drawPuppet(g, slot, p)
    g.restore()
  }

  function stool(g, p) {
    var hip = p[7] || p[8], shoulder = p[1] || p[2]
    if (!hip || !shoulder) return
    var knee = Math.max(p[9] ? p[9][1] : hip[1], p[10] ? p[10][1] : hip[1])
    if ((knee - hip[1]) > (hip[1] - shoulder[1]) * 0.52) return
    var x = p[7] && p[8] ? (p[7][0] + p[8][0]) / 2 : hip[0]
    var y = hip[1] + 16
    line(g, [x - 37, y, x - 42, y + 98, x - 33, y + 101], '#533d46', 12)
    line(g, [x + 37, y, x + 42, y + 98, x + 33, y + 101], '#533d46', 12)
    line(g, [x - 36, y + 62, x + 36, y + 62], '#765144', 8)
    oval(g, x, y, 52, 12, '#f5c482', 4)
  }

  function location(one, i, two) {
    var p = one.points
    var base = two ? (i === 0 ? 270 : 690) : 480
    var x = two ? (i === 0 ? 280 : 665) : 485
    var y = two ? 269 : 249
    var floor = p ? Math.max(p[11] ? p[11][1] : 510, p[12] ? p[12][1] : 510) : 510
    var scale = Math.min(two ? 0.81 : 0.96, (505 - y) / Math.max(245, floor - 205))
    var head = p && p[0]
    var hands = p ? [p[5], p[6]].filter(Boolean) : []
    return {
      x: x, y: y, base: base, scale: scale, p: p, foot: Math.min(509, y + (floor - 205) * scale),
      face: head ? [x + (head[0] - base) * scale, y + (head[1] - 205) * scale] : [x, y - 56],
      hands: hands.map(function (hand) { return [x + (hand[0] - base) * scale, y + (hand[1] - 205) * scale] })
    }
  }

  function prop(g, n, loc, way, p, elapsed, lane, variant, still, engaged) {
    var mood = lane[0], progress = lane[1]
    if (mood === 3) return
    var calm = still ? 0 : Math.sin(elapsed / 140)
    var approach = still ? 0.81 : ease(p)
    var dx = way * (175 - 63 * approach)
    var y = [145, 438, 294, 180, 310, 232, 280, 271, 228, 245, 272, 430, 430, 443][n]
    var size = 1.55 + approach * 1.07
    if (n === 0) {
      dx = way * (176 - 245 * approach); y = Math.max(140, loc.face[1] - (1 - approach) * 93 - 34)
      if (variant) toy(g, n, loc.x + dx + way * 155, y - 33, 1.28, 0, p, 0)
    }
    if (n === 1 && variant && elapsed > 1620 && elapsed < 2240) y -= 14 * calm
    if (n === 3) {
      y += 176 * approach
      if (variant && p < 0.34) y += Math.sin(p / 0.34 * Math.PI) * 52
    }
    if (n === 4) y += (variant ? 45 : -48) * (1 - approach)
    if (n === 5) { dx *= approach * -0.47; if (variant) y += 30 - 78 * approach }
    if (n === 6) {
      y -= approxLift(loc, way) * 0.23 + (mood === 1 ? 44 : 0)
      if (variant && mood === 0) oval(g, loc.x + dx + way * 28, y + 64, 20, 29, '#fff0cc', 3)
    }
    if (n === 8) { y += 104 * approach; if (variant) dx += way * calm * 24 }
    if (n === 9) {
      y -= approxLift(loc, way) * 0.28
      if (variant) { star(g, loc.x + dx - 37, y - 61, 13, CREAM); star(g, loc.x + dx + 40, y + 44, 11, GOLD) }
    }
    if (n === 10 && variant) {
      for (var spray = 0; spray < 3; spray++) {
        var reach = still ? 13 : 13 + 12 * Math.sin(elapsed / 280 + spray)
        line(g, [loc.x + dx + spray * 14 - 12, y + 15, loc.x + dx + spray * 20 - 16, y + 35 + reach], '#e0fcff', 5)
      }
    }
    if (n === 11 && variant && !mood) {
      oval(g, loc.x + dx + way * 41, y + 16, 23, 11, '#b6745e', 3)
      line(g, [loc.x + dx + way * 38, y + 11, loc.x + dx + way * 44, y - 14], CREAM, 6)
    }
    if (n === 12) dx += (variant ? -1 : 1) * calm * 10
    if (n === 13) { dx *= 0.74; y += variant ? calm * 9 : -calm * 5 }
    if (n === 4 || n === 7 || n === 10 || n === 3) {
      for (var h = 0; h < loc.hands.length; h++) {
        var hand = loc.hands[h], gap = hand[0] - (loc.x + dx)
        if (Math.abs(gap) < 115 && (hand[0] - loc.x) * way > 25 && hand[1] < loc.y + 80) {
          dx += gap * 0.38 * approach
          y += (hand[1] - y) * 0.24 * approach
        }
      }
    }
    var bounce = mood === 1 && !still ? Math.sin(Math.min(1, Math.max(0, elapsed - lane[2]) / 540) * Math.PI) : 0
    if (mood === 1 && n === 2) {
      var foam = variant ? '#ffe18e' : '#cdf9ea'
      for (var b = -2; b <= 2; b++) {
        dot(g, loc.face[0] + b * 13, loc.face[1] + 32 + (2 - Math.abs(b)) * 13 - bounce * 7, 14, b % 2 ? '#fff8e0' : foam)
      }
      return
    }
    if (mood === 1 && n === 0) {
      dx = loc.face[0] - loc.x + way * 15
      y = loc.face[1] - 65
      size = 1.46
    }
    if (mood === 2 && (n === 3 || n === 4)) y += 61
    if (engaged && !mood) {
      var wave = still ? 0.5 : 1 - bound((elapsed - lane[2]) / 530)
      oval(g, loc.x + dx, y, 62 + 13 * (1 - wave), 54 + 12 * (1 - wave), 'rgba(255,250,217,0.46)')
      size += wave * 0.19
    }
    var tx = loc.x + dx
    // Keep the flying things under the camera inset on the far right.
    if (tx > 754 && y < 232) y = 232
    toy(g, n, tx, y - bounce * 38, size * (1 + bounce * 0.23), mood,
      n === 1 ? (elapsed >= WAKE || variant && elapsed >= 1740 && elapsed <= 2030 ? 0.8 : 0.17) : p, progress, variant)
    if (mood === 1 && n !== 2) drops(g, tx, y - 44, '#ffffff')
    if (mood === 2) drops(g, tx, y - 50, '#ed6846')
  }

  function approxLift(loc, way) {
    var height = 0
    for (var i = 0; i < loc.hands.length; i++) {
      var hand = loc.hands[i]
      if ((hand[0] - loc.x) * way > 0) height = Math.max(height, loc.y - hand[1])
    }
    return height
  }

  function people(g, now, data, elapsed, still, warmup) {
    var list = now.people, two = list.length === 2, n = data[0]
    var progress = bound((elapsed - WORD) / Math.max(2100, (data[15] || data[4]) - WORD))
    if (data[1] === BOSS) progress = bound(elapsed / Math.max(1750, data[4]))
    for (var i = 0; i < list.length; i++) {
      var one = list[i], loc = location(one, i, two)
      var way = two ? i === 0 ? -1 : 1 : data[7]
      var lane = data[8][i] || [0, 0, -1]
      var engaged = lane[0] === 1 && data[1] !== BOSS && data[1] !== REACT && elapsed < data[15]
      if (engaged) lane = [0, lane[1], lane[2]]
      g.save()
      g.beginPath(); g.rect(two && i > 0 ? 480 : 0, 92, two ? 480 : 960, 448); g.clip()
      oval(g, loc.x, loc.foot - 5, 98 * loc.scale, 14, 'rgba(37,63,71,0.32)')
      if (!warmup && (n !== 0 && n !== 2 || lane[0] !== 1)) prop(g, n, loc, way, progress, elapsed, lane, data[10], still, engaged)
      if (loc.p && one.here) {
        g.save(); g.translate(loc.x - loc.base * loc.scale, loc.y - 205 * loc.scale); g.scale(loc.scale, loc.scale)
        stool(g, loc.p)
        art.drawPuppet(g, one.slot, loc.p, { face: !warmup && lane[0] === 2 ? 'wow' : 'happy' })
        g.restore()
      }
      if (!warmup && (n === 0 || n === 2) && lane[0] === 1) prop(g, n, loc, way, progress, elapsed, lane, data[10], still, engaged)
      if (!warmup && (n === 5 || n === 13)) {
        var ax = Math.max(70, Math.min(890, loc.x + way * 144))
        oval(g, ax, 340, 27, 25, CREAM, 3)
        arrow(g, ax, 340, way > 0 ? 0 : Math.PI, 0.9)
      }
      g.restore()
    }
  }

  function crowd(g, y, elapsed, energy) {
    for (var i = 0; i < 9; i++) {
      var x = 36 + i * 112
      var bob = energy * Math.abs(Math.sin(elapsed / 265 + 0.42 * i))
      oval(g, x, y + i % 2 * 18 - bob, 29, 27, i % 2 ? '#c75d78' : '#70568e')
      eyes(g, x, y - 4 + i % 2 * 18 - bob, false)
    }
  }

  function burst(g, x, y, color, time, still) {
    var p = still ? 0.7 : ease(time)
    for (var n = 0; n < 8; n++) {
      var a = Math.PI * n / 4
      var dx = Math.cos(a), dy = Math.sin(a)
      line(g, [x + (18 + 32 * p) * dx, y + (18 + 32 * p) * dy, x + (27 + 53 * p) * dx, y + (27 + 53 * p) * dy], color, 5)
      dot(g, x + (38 + 61 * p) * dx, y + (38 + 61 * p) * dy, 4.2, color)
    }
  }

  function finale(g, data, ms, still) {
    scenery(g, 9, 1)
    crowd(g, 516, ms, still ? 0 : 17)
    var p = still ? 0.56 : bound(ms / 4000)
    var x = -212 + 1345 * p
    burst(g, 216, 244, '#fff6bc', ms / 2700, still)
    burst(g, 747, 277, '#fff2d8', ms / 3200, still)
    kit.fit(data[5] ? 'Coconut parade!' : 'Coconut snacks!', 462, 165, 59, 650, CREAM)
    box(g, x - 191, 365, 382, 78, 16, '#bf674f')
    line(g, [x - 182, 374, x + 182, 374], GOLD, 10)
    oval(g, x - 124, 446, 31, 32, INK); oval(g, x + 124, 446, 31, 32, INK)
    dot(g, x - 124, 446, 12, GOLD); dot(g, x + 124, 446, 12, GOLD)
    for (var i = 0; i < Math.max(1, data[5]); i++) {
      var bob = still ? 0 : -Math.abs(Math.sin(ms / 175 + i * 0.8)) * 24
      coconut(g, x + (i - (data[5] - 1) / 2) * 68, 342 + bob, 27, data[5] === 0, true)
    }
    line(g, [x + 165, 366, x + 165, 244], CREAM, 7)
    shape(g, [[x + 165,244],[x + 236,268],[x + 165,291]], '#f16982', 4)
  }

  function hud(g, data, ms, still) {
    box(g, 19, 17, 300, 64, 31, DEEP)
    var crackedAt = data[11]
    for (var i = 0; i < 5; i++) {
      var t = ms - crackedAt
      var shake = data[9] === 2 && i === data[5] && t < 410 && !still ? 5 * Math.sin(t / 26) : 0
      coconut(g, 50 + 46 * i + shake, 49, 19, i >= data[5], true)
    }
    kit.write(String(data[6]), 279, 50, 36, CREAM)
  }

  function blackboard(g, data, word, elapsed, view, still) {
    var n = data[0], way = view.people === 2 ? -1 : data[7]
    var span = data[1] === BOSS ? 560 : WORD
    var progress = bound(elapsed / span)
    var shrink = still || data[1] === BOSS ? 0 : ease((progress - 0.83) / 0.17)
    var x = 67 + 143 * shrink, y = 137 - 48 * shrink
    var width = 701 - 289 * shrink
    var height = 282 - 206 * shrink
    if (data[1] === BOSS) { x = 157; y = 119; width = 640; height = 218 }
    box(g, x + 5, y + 10, width, height, 24, INK)
    box(g, x, y, width, height, 24, '#fff1cc')
    var pulse = still || (n === 1 && elapsed >= WAKE) ? 0.92 : ease(progress * 1.8)
    var size = data[1] === BOSS ? 0.87 : 1.11 - shrink * 0.67
    var lineY = y + height * 0.51
    g.save()
    g.font = '900 ' + Math.round((data[1] === BOSS ? 76 : 104) - 55 * shrink) + 'px sans-serif'
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = INK
    var paired = view.people === 2 && (n === 5 || n === 13)
    g.fillText(word, x + width * (paired ? 0.28 : 0.37), lineY, width * (paired ? 0.50 : 0.65))
    g.restore()
    var figure = x + width * 0.80
    if (paired) {
      // Each leans to their own side, so the card shows both.
      for (var i = 0; i < 2; i++) {
        var side = i === 0 ? -1 : 1, spot = x + width * 0.76 + side * width * 0.103
        model(g, n, spot, lineY - 72 * size, side, pulse, view.slots[i], size * 0.8)
        arrow(g, spot, y + 24 * size, side > 0 ? 0 : Math.PI, size * 0.92)
      }
      return
    }
    model(g, n, figure, lineY - 90 * size, way, pulse, view.slots[0], size)
    if (data[1] !== BOSS && (n === 0 || n === 2 || n === 7 || n === 13)) {
      arrow(g, figure - 82 * size, lineY + 41 * size, n === 0 ? Math.PI / 2 : n === 2 ? -Math.PI / 2 : way === 1 ? 0 : Math.PI, size * 0.75)
    }
  }

  function upperWord(g, word) {
    box(g, 375, 22, 214, 57, 26, DEEP)
    kit.fit(word, 482, 50, 38, 192, CREAM)
  }

  function wipe(g, ms, from) {
    if (ms >= 165 || ms < 0 || from <= 0) return
    var width = 960 * (1 - ease(ms / 165))
    shape(g, [[0,0],[width,0],[Math.max(0,width - 102),540],[0,540]], '#fff0bd')
    if (width > 25) shape(g, [[0,0],[width - 24,0],[Math.max(0,width - 126),540],[0,540]], '#ed916e')
  }

  function back(g) { scenery(g, 12, 0) }

  function rest(g, view) {
    box(g, 73, 97, 693, 314, 34, DEEP)
    if (view.score !== null && view.result) {
      kit.write(String(view.score), 420, 191, 97, GOLD)
      kit.fit(view.line, 421, 259, 44, 630, CREAM)
      for (var i = 0; i < 5; i++) coconut(g, 284 + i * 68, 333, 25, i >= view.result.shells, true)
    }
    box(g, 191, 447, 552, 65, 27, DEEP)
    kit.fit(view.last ? 'What a team!' : view.lost ? 'Look at your phones' : 'Tap Play again on a phone',
      466, 479, 36, 520, CREAM)
  }

  function go(g, now) {
    var data = now.newest
    if (!data || data.length < 15) return
    var n = data[0], phase = data[1], elapsed = Math.max(0, now.ms - data[3])
    var still = now.isStill || kit.still
    if (now.ms < 0) { scenery(g, n, data[10]); hud(g, data, now.ms, still); return }
    if (phase === PARADE) {
      finale(g, data, elapsed, still); hud(g, data, now.ms, still); return
    }
    var boss = phase === BOSS || phase === RALLY
    scenery(g, boss ? 9 : n, data[10])
    if (boss) {
      var energy = now.people.reduce(function (sum, one) { return sum + one.moved }, 0)
      crowd(g, 517, elapsed, still ? 0 : 13 + Math.min(23, energy * 0.14))
    }
    if (phase !== DEMO) people(g, now, data, elapsed, still, phase === RALLY)
    var word = n === 1 && elapsed < WAKE ? 'Move!' : CUE[n]
    if (phase === RALLY) {
      upperWord(g, 'Boss!')
      var rising = Math.floor(bound(elapsed / Math.max(1, BOSS_AT - data[3])) * 4)
      for (var i = 0; i < 4; i++) {
        var bob = still ? 0 : Math.abs(Math.sin(elapsed / 210 - i * 0.45)) * 10
        var x = 378 + i * 68, y = 395 - bob
        oval(g, x, y, 31, 31, i <= rising ? GOLD : CREAM, 4)
        if (data[13][i]) toy(g, data[13][i][0], x, y, 0.54, 0, 0, 0)
      }
    } else if ((phase === DEMO || phase === BOSS && elapsed < 560) || n === 1 && elapsed >= WAKE && elapsed < WAKE + 590) {
      var displayTime = n === 1 && elapsed >= WAKE ? elapsed - WAKE : elapsed
      blackboard(g, data, word, displayTime, now.view, still)
    } else upperWord(g, word)

    if (phase === BOSS) {
      for (var j = 0; j < 4; j++) {
        var beat = data[13][j], fill = beat && beat[1] === 1 ? MINT : beat && beat[1] === 2 ? CORAL : CREAM
        oval(g, 427 + j * 36, 505, 12, 12, fill, 3)
      }
    }
    if (phase === REACT && data[9] !== 3) {
      var reaction = Math.max(0, now.ms - data[11])
      var grow = still ? 1 : 0.94 + 0.14 * Math.sin(Math.min(1, reaction / 310) * Math.PI)
      var phrase = data[9] === 1 ? HIT_WORD[n] : MISS_WORD[n]
      if (n === 2 && data[10] && data[9] === 1) phrase = 'Golden beard! +3'
      g.save(); g.translate(477, 478); g.scale(grow, grow)
      kit.fit(phrase, 0, 0, 64, 809, data[9] === 1 ? CREAM : '#ffcf96')
      g.restore()
    }
    var faster = (now.ms >= 24000 && now.ms < 25050) || (now.ms >= 49000 && now.ms < 50050)
    if (faster) {
      box(g, 603, 22, 176, 54, 26, DEEP)
      kit.fit('Faster!', 691, 50, 37, 154, GOLD)
    }
    if (!still && phase === DEMO) wipe(g, elapsed, data[2])
    hud(g, data, now.ms, still)
  }

  root.HafaBody.add('mix', {
    title: 'Party Mix',
    hideTime: true,
    mount: function (tools) { kit = tools; art = kit.art },
    unmount: function () { kit = art = heard = null },
    begin: function () { heard = null },
    back: back,
    rest: rest,
    demo: function (g, ms, view) {
      var n = [2, 0, 12][Math.floor(ms / 2000) % 3]
      scenery(g, n, 0)
      blackboard(g, [n, DEMO, 0, 0, 5000, 5, 0, -1], CUE[n], kit.still ? 630 : Math.min(630, ms % 2000), view, kit.still)
      hud(g, [n, DEMO, 0, 0, 5000, 5, 0], ms, kit.still)
    },
    frame: function (data, time) {
      if (!data || data.length < 15 || time.ms < 0 || time.isStill) return
      var n = data[0], phase = data[1], elapsed = time.ms - data[3]
      var step = data[12], speed = step === 0 ? 594 : step === 1 ? 474 : 372
      var offset = step === 0 ? 0 : step === 1 ? 24000 : 49000
      var beat = phase === BOSS ? Math.floor((time.ms - BOSS_AT) / 655) : Math.floor((time.ms - offset) / speed)
      var hits = data[8].filter(function (lane) { return lane[0] === 1 }).length
      var wake = n === 1 && elapsed >= WAKE
      if (heard) {
        if (phase === PARADE && heard.phase !== PARADE) { kit.sound('mixCart'); kit.sound('keeperCrowd') }
        if (phase === RALLY && heard.phase !== RALLY || phase === BOSS && heard.phase !== RALLY && heard.phase !== BOSS) {
          kit.sound('keeperCrowd')
        }
        if (data[2] !== heard.serial && phase !== PARADE) { kit.sound('mixCue'); kit.sound(CALL[n]) }
        else if (!heard.wake && wake && phase !== PARADE) kit.sound('freeze')
        else if (hits > heard.hits && phase !== PARADE) kit.sound(CHIME[n])
        if (data[9] === 2 && heard.outcome !== 2 && phase !== PARADE) { kit.sound(OOPS[n]); kit.sound('mixCrack') }
        if (step !== heard.speed) kit.sound('mixRush')
        if (beat !== heard.beat) kit.sound(beat % 2 === 0 ? 'mixDrum' : 'mixStick')
      } else if (data[2] === 0 && elapsed < 120) {
        kit.sound('mixCue'); kit.sound(CALL[n])
      }
      heard = { serial: data[2], phase: phase, wake: wake, outcome: data[9], hits: hits, speed: step, beat: beat }
    },
    draw: go
  })
}(typeof window !== 'undefined' ? window : this))
