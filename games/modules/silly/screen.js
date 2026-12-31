/* The fair booth and its tricks. All coordinates for a trick are in the same space as its picture. */
(function (root) {
  'use strict'

  var W = 640, H = 480
  var NIGHT = '#211e38', INK = '#24213a', GOLD = '#ffcb65', PAPER = '#fff0c9', PINK = '#f47c9a', MINT = '#8be7cf'
  var NAMES = ['Hat shop', 'Stretch glass', 'Wavy glass', 'Light paint', 'Echo booth', 'Underwater', 'Four of you', 'Parrot perch']
  var ASKS = [['Clap or wave', 'one hand works'], ['Raise a hand'], ['Sway a little'], ['Sweep your hands'],
    ['Wave and watch'], ['Lift a hand'], ['Strike a pose'], ['Hold one arm still']]
  var kit, art, wall, drawn, double, props, bird, surface, view
  var trick, active, heard, score, trails, poses, birds, ghostAt, missingAt
  var latest, waiting, queued, history, expiry, retry, hasPixels

  function clock() { return performance.now() }
  function limit(n, a, b) { return Math.max(a, Math.min(b, n)) }
  function oval(g, x, y, a, b, fill, edge) {
    art.oval(g, x, y, a, b)
    g.fillStyle = fill
    g.fill()
    if (edge) { g.strokeStyle = INK; g.lineWidth = edge; g.stroke() }
  }

  function cut(g, points, fill, edge) {
    art.shape(g, points)
    g.fillStyle = fill
    g.fill()
    if (edge) { g.strokeStyle = INK; g.lineWidth = edge; g.lineJoin = 'round'; g.stroke() }
  }

  function line(g, points, fill, thick) {
    g.beginPath()
    g.moveTo(points[0], points[1])
    for (var i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1])
    g.lineCap = g.lineJoin = 'round'
    g.strokeStyle = fill
    g.lineWidth = thick
    g.stroke()
  }

  function round(g, x, y, w, h, r, fill) {
    g.beginPath()
    g.moveTo(x + r, y)
    g.arcTo(x + w, y, x + w, y + h, r)
    g.arcTo(x + w, y + h, x, y + h, r)
    g.arcTo(x, y + h, x, y, r)
    g.arcTo(x, y, x + w, y, r)
    g.closePath()
    if (fill) { g.fillStyle = fill; g.fill() }
  }

  function star(g, x, y, r, fill) {
    cut(g, [x, y - r, x + r * 0.27, y - r * 0.24, x + r, y, x + r * 0.26, y + r * 0.25,
      x, y + r, x - r * 0.25, y + r * 0.22, x - r, y, x - r * 0.24, y - r * 0.24], fill)
  }

  // The large feed keeps a single decoded Image, except for the echo trick. An address names exactly one pose and JPEG.
  var KEEP_MS = 2000
  var LOST_LOOK_MS = 600
  var MOST_ECHOES = 24
  function close(entry) {
    if (!entry || !entry.image) return
    entry.image.onload = entry.image.onerror = null
    entry.image.removeAttribute('src')
    entry.image = null
  }

  function erasePicture() {
    if (hasPixels && surface) surface.clearRect(0, 0, 960, 540)
    hasPixels = false
  }

  function clearFilm() {
    clearTimeout(expiry)
    clearTimeout(retry)
    close(waiting)
    close(latest)
    history.forEach(close)
    waiting = latest = queued = expiry = retry = null
    history = []
    erasePicture()
  }

  function forgetTrick() {
    clearFilm()
    trails = [[], [], [], []]
    poses = []
    birds = []
    ghostAt = -Infinity
  }

  function expire(at) {
    while (history.length && history[0].until <= at) {
      var old = history.shift()
      if (latest === old) latest = null
      close(old)
    }
    if (latest && latest.until <= at) {
      close(latest)
      latest = null
    }
  }

  function keep(entry) {
    expire(clock())
    if (trick === 4) {
      if (history.length >= MOST_ECHOES) close(history.shift())
      history.push(entry)
    } else close(latest)
    latest = entry
    deadline()
  }

  function deadline() {
    clearTimeout(expiry)
    var first = history[0] || latest
    if (!first) return
    expiry = setTimeout(function () {
      expire(clock())
      if (!latest) erasePicture()
      deadline()
    }, Math.max(1, first.until - clock()))
  }

  function openNext() {
    if (waiting || !queued) return
    var mine = queued
    queued = null
    if (mine.until <= clock()) return
    waiting = mine
    var image = mine.image = document.createElement('img')
    function done(ok) {
      if (waiting !== mine) return
      clearTimeout(retry)
      waiting = retry = null
      if (ok && image.naturalWidth > 0 && mine.until > clock()) keep(mine)
      else close(mine)
      openNext()
    }
    image.onload = function () { done(true) }
    image.onerror = function () { done(false) }
    retry = setTimeout(function () { done(false) }, Math.min(650, mine.until - clock()))
    image.src = mine.src
    mine.src = null
  }

  function picture(data) {
    if (!data || !data.src) {
      clearFilm()
      return
    }
    if (document.hidden || !view || !view.camera || view.turning || view.step !== 'play' || !active || clock() - missingAt >= LOST_LOOK_MS || data.round !== view.stageNumber) return
    var at = clock() - data.age
    if (at + KEEP_MS <= clock()) return
    queued = { src: data.src, at: at, until: at + KEEP_MS, wide: data.wide, joints: data.joints }
    openNext()
  }

  function hidden() { if (document.hidden) clearFilm() }

  function booth(g) {
    var fade = g.createLinearGradient(0, 0, 960, 540)
    fade.addColorStop(0, '#302642')
    fade.addColorStop(0.55, NIGHT)
    fade.addColorStop(1, '#17464e')
    g.fillStyle = fade
    g.fillRect(0, 0, 960, 540)
    for (var i = 0; i < 25; i++) {
      var x = 21 + 39 * i
      line(g, [x - 100, 540, x + 50, 0], 'rgba(235,198,153,0.065)', 1)
      if (i < 24) oval(g, x + 10, 515, 2, 2, '#eb946b')
    }
    round(g, 684, 78, 250, 423, 27, '#342940')
    round(g, 691, 85, 236, 409, 22, '#24253c')
    line(g, [705, 405, 913, 405], '#514657', 2)
    for (i = 0; i < 7; i++) star(g, 712 + i * 33, 102, i % 2 ? 4 : 6, i % 2 ? PINK : GOLD)
  }

  function boothPicture() {
    return kit.drawn(W, H, function (g) {
      var fade = g.createLinearGradient(0, 0, 0, H)
      fade.addColorStop(0, '#5d4872')
      fade.addColorStop(0.72, '#383557')
      fade.addColorStop(1, '#305863')
      g.fillStyle = fade
      g.fillRect(0, 0, W, H)
      round(g, 126, 38, 388, 440, 192, '#4d4466')
      round(g, 148, 62, 344, 428, 160, '#45415e')
      for (var i = 0; i < 11; i++) {
        var x = 14 + i * 65
        g.fillStyle = '#32304d'
        g.fillRect(x, 0, 2, 380)
        if (i < 10) star(g, x + 42, 51 + (i * 91) % 281, 6 + i % 3 * 3, i % 3 ? '#b889a7' : '#ecb683')
      }
      g.fillStyle = '#2d4857'
      g.fillRect(0, 439, W, 41)
      line(g, [0, 440, W, 440], '#826c85', 3)
    })
  }

  function stool(g, points) {
    var a = points[7], b = points[8]
    if (!a || !b || points[11] || points[12]) return
    var x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2 + 58
    line(g, [x - 31, y, x - 45, y + 62], INK, 13)
    line(g, [x + 31, y, x + 45, y + 62], INK, 13)
    round(g, x - 57, y - 12, 114, 20, 8, '#df9a53')
  }

  function makeProps(i) {
    return kit.drawn(240, 190, function (g) {
      g.translate(120, 139)
      var pick = [PINK, '#ffaf5c', '#b48de9', MINT, '#ed7f60', '#82d0ed'][i]
      if (i === 0) {
        cut(g, [-70, -47, -55, -121, 43, -115, 59, -47], pick, 7)
        cut(g, [-63, -65, 57, -63, 59, -46, -70, -47], '#635189', 5)
        star(g, 5, -90, 18, PAPER)
      } else if (i === 1) {
        cut(g, [-66, -47, -77, -110, -34, -78, -4, -121, 29, -76, 75, -110, 64, -47], GOLD, 7)
        oval(g, -2, -74, 11, 13, PINK, 4)
      } else if (i === 2) {
        line(g, [-47, -66, -79, -107, -97, -89], INK, 23)
        line(g, [-47, -66, -79, -107, -97, -89], pick, 13)
        line(g, [40, -66, 70, -112, 98, -94], INK, 24)
        line(g, [40, -66, 70, -112, 98, -94], MINT, 14)
        oval(g, 0, -70, 63, 36, pick, 7)
        oval(g, -97, -87, 10, 10, GOLD, 4)
        oval(g, 98, -94, 10, 10, GOLD, 4)
      } else if (i === 3) {
        cut(g, [-63, -48, -55, -101, 48, -101, 63, -48], pick, 7)
        for (var k = 0; k < 5; k++) oval(g, 16 + Math.cos(k * 1.26) * 22, -75 + Math.sin(k * 1.26) * 22, 12, 12, PAPER, 3)
        oval(g, 16, -75, 10, 10, PINK, 3)
      } else if (i === 4) {
        oval(g, 0, -66, 66, 36, pick, 7)
        cut(g, [-5, -91, -1, -121, 13, -118, 11, -90], MINT, 5)
        cut(g, [11, -110, 32, -125, 51, -121, 34, -106], MINT, 5)
      } else {
        oval(g, 0, -62, 69, 38, pick, 7)
        cut(g, [-6, -99, 12, -118, 35, -100, 13, -86], PINK, 5)
      }
      oval(g, 0, -47, 85, 14, pick, 7)
      line(g, [-12, -2, 12, -2], INK, 8)
      if (i % 2) {
        oval(g, -40, -2, 27, 16, 'rgba(147,235,215,0.28)', 7)
        oval(g, 40, -2, 27, 16, 'rgba(147,235,215,0.28)', 7)
      } else {
        cut(g, [-68, -16, -15, -15, -18, 12, -58, 12], 'rgba(255,227,133,0.28)', 7)
        cut(g, [15, -15, 68, -16, 58, 12, 18, 12], 'rgba(255,227,133,0.28)', 7)
      }
      g.fillStyle = '#38243e'
      g.beginPath()
      g.moveTo(0, 21)
      g.bezierCurveTo(-18, 4, -22, 39, -48, 24)
      g.bezierCurveTo(-43, 47, -17, 44, 0, 34)
      g.bezierCurveTo(17, 44, 43, 47, 48, 24)
      g.bezierCurveTo(22, 39, 18, 4, 0, 21)
      g.fill()
    })
  }

  function parrotPicture() {
    return kit.drawn(160, 184, function (g) {
      g.translate(68, 108)
      cut(g, [-16, 5, -47, 59, -23, 74, 14, 16], '#537eab', 6)
      oval(g, 1, 0, 32, 40, '#59c9a4', 6)
      oval(g, -8, 6, 23, 26, '#538bad', 5)
      oval(g, 14, -31, 32, 32, '#6cdab4', 6)
      oval(g, 27, -34, 19, 17, PAPER, 0)
      oval(g, 31, -34, 5, 6, INK, 0)
      cut(g, [40, -37, 67, -29, 54, -9, 43, -14], GOLD, 5)
      cut(g, [-11, -49, -23, -78, 7, -65, 14, -57], PINK, 5)
      line(g, [-8, 35, -8, 44, 5, 44], GOLD, 6)
      line(g, [12, 35, 12, 45, 24, 45], GOLD, 6)
    })
  }

  function mount(tools) {
    kit = tools
    art = kit.art
    wall = kit.drawn(960, 540, booth)
    drawn = boothPicture()
    double = [kit.drawn(W, H, function () {}), kit.drawn(W, H, function () {})]
    props = NAMES.slice(0, 6).map(function (_, i) { return makeProps(i) })
    bird = parrotPicture()
    view = surface = latest = waiting = queued = null
    history = []
    heard = -1
    game.begin()
    document.addEventListener('visibilitychange', hidden)
    root.addEventListener('pagehide', clearFilm)
  }

  function unmount() {
    document.removeEventListener('visibilitychange', hidden)
    root.removeEventListener('pagehide', clearFilm)
    forgetTrick()
    kit = art = wall = drawn = double = props = bird = surface = view = null
  }

  function pointsOf(joints, raw) {
    var points = []
    for (var i = 0; i < 26; i += 2) {
      points.push(joints[i] >= 0 ? [(raw ? 100 - joints[i] : joints[i]) * W / 100, joints[i + 1] * H / 100] : null)
    }
    return points
  }

  function outline(people) {
    var anyHere = people.some(function (one) { return one.here })
    return people.map(function (one, i) {
      if (one.joints && one.here) return { slot: one.slot, points: pointsOf(one.joints, false) }
      if (anyHere) return { slot: one.slot, points: [] }
      var x = people.length === 1 ? 320 : 163 + 314 * i
      var p = art.standIn({ x: x * 1.35, y: 512, sits: view && view.sit })
      return { slot: one.slot, points: p.map(function (point) {
        return point && [point[0] / 1.35, point[1] * 0.84]
      }) }
    })
  }

  function playerImage(index, people) {
    var canvas = double[index], g = canvas.getContext('2d')
    g.drawImage(drawn, 0, 0)
    people.forEach(function (one) {
      var points = one.points, a = points[1], b = points[2]
      if (!a || !b) return
      // The same puppet art is used at any camera distance, with its limbs at the captured positions.
      var x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2
      var factor = limit(Math.abs(a[0] - b[0]) / 86, 0.46, 1.16)
      var local = points.map(function (point) { return point && [(point[0] - x) / factor, (point[1] - y) / factor] })
      g.save()
      g.translate(x, y)
      g.scale(factor, factor)
      stool(g, local)
      art.drawPuppet(g, one.slot, local)
      g.restore()
    })
    return { image: canvas, wide: 133, people: people, raw: false }
  }

  function onscreen(entry, players) {
    if (!entry) return null
    return {
      image: entry.image, wide: entry.wide, raw: true,
      people: players.map(function (one, i) {
        return { slot: one.slot, points: pointsOf(entry.joints.slice(i * 26, i * 26 + 26), true) }
      })
    }
  }

  function blit(g, src, x, y, w, h, tx, ty, tw, th) {
    var image = src.image
    var sx = image.width / W, sy = image.height / H
    if (src.raw) {
      g.save()
      g.translate(tx + tw, ty)
      g.scale(-1, 1)
      g.drawImage(image, (W - x - w) * sx, y * sy, w * sx, h * sy, 0, 0, tw, th)
      g.restore()
    } else g.drawImage(image, x * sx, y * sy, w * sx, h * sy, tx, ty, tw, th)
  }

  function all(g, src) { blit(g, src, 0, 0, W, H, 0, 0, W, H) }

  function costume(g, people, lanes, aspect) {
    people.forEach(function (one, i) {
      var p = one.points, nose = p[0], a = p[1], b = p[2]
      if (!nose || (!a && !b)) return
      var mid = ((a || b)[1] + (b || a)[1]) / 2
      var size = limit((mid - nose[1]) * 0.75, 14, 85) / 65
      g.save()
      g.translate(nose[0], nose[1] - 3)
      g.scale(aspect, 1)
      if (a && b) g.rotate(limit(Math.atan2(a[1] - b[1], Math.abs(a[0] - b[0]) / aspect), -0.4, 0.4))
      g.scale(size, size)
      g.drawImage(props[lanes[i] ? lanes[i][0] : i], -120, -139)
      g.restore()
    })
  }

  function stretch(g, src, lanes) {
    var left = 0
    var people = src.people
    people.forEach(function (one, i) {
      var p = one.points
      var next = people[i + 1]
      var edge = next ? limit(p[0] && next.points[0] ? (p[0][0] + next.points[0][0]) / 2 : W / 2, W * 0.32, W * 0.68) : W
      var width = edge - left
      var head = p[1] && p[2] ? limit((p[1][1] + p[2][1]) / 2 - 12, 105, 300) : 180
      var hip = p[7] && p[8] ? limit((p[7][1] + p[8][1]) / 2 + 18, head + 50, 399) : 340
      var high = lanes[i] ? lanes[i][1] / 100 : 0
      var grow = 30 + 58 * high
      var short = 33 + 27 * high
      var n = limit(p[0] ? p[0][0] : left + width / 2, left + width * 0.22, edge - width * 0.22)
      var zoom = 1.13 + 0.25 * high
      g.save()
      g.beginPath()
      g.rect(left, 0, width, H)
      g.clip()
      // The upper pane magnifies around the face. The three bands always cover the whole pane.
      blit(g, src, left, 0, width, head, n + (left - n) * zoom, 0, width * zoom, head + grow)
      blit(g, src, left, head, width, hip - head, left, head + grow, width, hip + short - head - grow)
      blit(g, src, left, hip, width, H - hip, left, hip + short, width, Math.max(1, H - hip - short))
      g.restore()
      left = edge
    })
  }

  function waves(g, src, lanes, t) {
    var wave = 9 + Math.max(lanes[0] ? lanes[0][1] : 0, lanes[1] ? lanes[1][1] : 0) * 0.29
    for (var y = 0; y < H; y += 12) {
      var x = Math.sin(y / 51 + t / 520) * wave
      var band = Math.min(13, H - y)
      blit(g, src, 0, y, W, band, x - wave, y, W + wave * 2, band)
    }
  }

  function paintLight(g, people, lanes, at) {
    var colours = [GOLD, PINK, MINT, '#a4baff']
    g.fillStyle = 'rgba(29,24,62,0.36)'
    g.fillRect(0, 0, W, H)
    people.forEach(function (one, i) {
      var p = one.points
      for (var hand = 0; hand < 2; hand++) {
        var path = trails[i * 2 + hand], next = p[5 + hand]
        if (!path) continue
        while (path.length && at - path[0][2] > 850) path.shift()
        var last = path[path.length - 1]
        if (next && (!last || (lanes[i] && lanes[i][1] >= 10 && at - last[2] >= 32 && Math.abs(next[0] - last[0]) + Math.abs(next[1] - last[1]) > 6))) {
          if (path.length >= 18) path.shift()
          path.push([next[0], next[1], at])
        }
        for (var j = 1; j < path.length; j++) {
          var a = path[j - 1], b = path[j]
          if (b[2] - a[2] > 180) continue
          g.globalAlpha = Math.max(0.08, 1 - (at - b[2]) / 900)
          line(g, [a[0], a[1], b[0], b[1]], colours[i * 2 + hand], 20)
          line(g, [a[0], a[1], b[0], b[1]], PAPER, 7)
        }
        g.globalAlpha = 1
        if (next) {
          oval(g, next[0], next[1], 11, 11, PAPER, 4)
          star(g, next[0] + (hand ? 17 : -17), next[1] - 15, 14, colours[i * 2 + hand])
        }
        if (kit.still) path.length = 0
      }
    })
  }

  function echo(g, src, older) {
    // Side by side gives the eye two clear faces, even against a busy room.
    g.fillStyle = '#353855'
    g.fillRect(0, 0, W, H)
    if (older) {
      g.globalAlpha = 0.78
      blit(g, older, 0, 0, W, H, 6, 100, 304, 258)
      g.globalAlpha = 1
    } else blit(g, src, 0, 0, W, H, 6, 100, 304, 258)
    blit(g, src, 0, 0, W, H, 330, 100, 304, 258)
    line(g, [279, 399, 369, 399], GOLD, 7)
    cut(g, [273, 399, 294, 385, 294, 413], GOLD)
    star(g, 162, 62, 13, PINK)
    star(g, 481, 62, 19, MINT)
  }

  function fish(g, x, y, d, fill) {
    g.save()
    g.translate(x, y)
    g.scale(d, 1)
    cut(g, [-19, 0, -46, -17, -44, 18], fill, 4)
    oval(g, 0, 0, 28, 16, fill, 4)
    cut(g, [-11, -12, -2, -26, 11, -14], GOLD, 3)
    oval(g, 13, -3, 4, 4, INK)
    g.restore()
  }

  function sea(g, people, t, lanes) {
    g.fillStyle = 'rgba(15,115,148,0.22)'
    g.fillRect(0, 0, W, H)
    var wiggle = Math.max(lanes[0] ? lanes[0][1] : 0, lanes[1] ? lanes[1][1] : 0) / 100
    for (var i = 0; i < 4; i++) {
      var x = ((t * 0.045 + 174 * i + Math.sin(t / 600) * wiggle * 18) % (W + 110)) - 55
      var y = i % 2 ? H - 65 + Math.sin(t / 850 + i) * 26 : 65 + Math.sin(t / 775 + i) * 28
      var near = people.some(function (one) {
        var face = one.points[0]
        return face && Math.abs(face[0] - x) < 66 && Math.abs(face[1] - y) < 67
      })
      if (!near) fish(g, x, y, i % 2 ? -1 : 1, [GOLD, MINT, PINK, '#a4baff'][i])
    }
    for (i = 0; i < 13; i++) {
      var bx = 18 + (i * 101) % 600
      var by = H - (i * 45 + t * 0.045 + Math.sin(t / 720) * wiggle * 14) % H
      if (people.some(function (one) {
        var face = one.points[0]
        return face && Math.abs(face[0] - bx) < 44 && Math.abs(face[1] - by) < 49
      })) continue
      oval(g, bx, by, 5 + i % 4 * 3, 5 + i % 4 * 3, 'rgba(192,253,251,0.25)')
    }
  }

  function twins(g, src) {
    for (var i = 0; i < 4; i++) {
      g.save()
      g.translate(i % 2 ? W : 0, i >= 2 ? H : 0)
      g.scale(i % 2 ? -0.5 : 0.5, i >= 2 ? -0.5 : 0.5)
      all(g, src)
      g.restore()
    }
    line(g, [W / 2, 0, W / 2, H], PINK, 6)
    line(g, [0, H / 2, W, H / 2], GOLD, 6)
    star(g, W / 2, H / 2, 25, INK)
    star(g, W / 2, H / 2, 16, PAPER)
  }

  function perch(g, people, lanes, t, aspect) {
    people.forEach(function (one, i) {
      var lane = lanes[i], p = one.points
      var hand = lane && lane[2], wrist = hand && p[4 + hand], elbow = hand && p[2 + hand]
      var side = i ? W - 61 : 61
      var onArm = wrist && (!p[0] || wrist[1] > p[0][1] + 12)
      var last = birds[i]
      var x = onArm ? wrist[0] * 0.72 + (elbow || wrist)[0] * 0.28 : side
      var y = onArm ? wrist[1] * 0.72 + (elbow || wrist)[1] * 0.28 - 2 : 416
      if (hand && !onArm && last && last.hand === hand) {
        x = last.x
        y = last.y
      }
      if (!hand) {
        line(g, [side - 44, 417, side + 37, 417], '#976354', 13)
        y += Math.sin(t / 450) * 3
      }
      if (!last) last = birds[i] = { x: x, y: y, hand: hand, fromX: x, fromY: y, moved: t - 380 }
      if (last.hand !== hand) {
        last.fromX = last.x
        last.fromY = last.y
        last.moved = t
        last.hand = hand
      }
      var flight = kit.still ? 1 : limit((t - last.moved) / 380, 0, 1)
      last.x = last.fromX + (x - last.fromX) * flight
      last.y = last.fromY + (y - last.fromY) * flight - Math.sin(flight * Math.PI) * 37
      g.save()
      g.translate(last.x, last.y)
      // Leave room for the beak and tail when both hands are near the frame of an upright phone.
      var size = limit((Math.min(last.x, W - last.x) - 4) / (88 * aspect), 0.36, 0.79)
      g.scale((i ? -size : size) * aspect, size)
      g.drawImage(bird, -73, -153)
      g.restore()
    })
  }

  function boxFor(wide) {
    var h = 407
    var w = Math.min(622, h * wide / 100)
    h = Math.min(h, w * 100 / wide)
    return [344 - w / 2, 287 - h / 2, w, h]
  }

  function playArt(g, src, older, info, at, t) {
    var fx = info[1], lanes = info[3]
    var box = boxFor(src.wide), x = box[0], y = box[1], w = box[2], h = box[3]
    round(g, x - 14, y - 14, w + 28, h + 28, 31, '#9f5271')
    round(g, x - 9, y - 9, w + 18, h + 18, 27, GOLD)
    g.save()
    round(g, x, y, w, h, 21)
    g.clip()
    g.translate(x, y)
    g.scale(w / W, h / H)
    var aspect = (h / H) / (w / W)
    if (fx === 1) stretch(g, src, lanes)
    else if (fx === 2) waves(g, src, lanes, t)
    else if (fx === 4) echo(g, src, older)
    else if (fx === 6) twins(g, src)
    else {
      all(g, src)
      if (fx === 0) costume(g, src.people, lanes, aspect)
      if (fx === 3) paintLight(g, src.people, lanes, at)
      if (fx === 5) sea(g, src.people, t, lanes)
      if (fx === 7) perch(g, src.people, lanes, t, aspect)
    }
    g.restore()
    for (var i = 0; i < 8; i++) {
      var cx = 716 + i * 27
      oval(g, cx, 134, 7, 7, i <= info[0] ? GOLD : '#554963')
      if (i === info[0]) oval(g, cx, 134, 3, 3, PAPER)
    }
    kit.fit(NAMES[fx], 809, 195, 42, 222, PAPER)
    kit.fit(ASKS[fx][0], 809, 264, 39, 215, MINT)
    if (ASKS[fx][1]) kit.fit(ASKS[fx][1], 809, 302, 26, 209, MINT)
    kit.write('Giggles', 809, 439, 25, PAPER)
    kit.fit(String(info[2]), 809, 472, 37, 134, GOLD)
  }

  function past(entries, at) {
    var best = null, distance = 250
    entries.forEach(function (one) {
      var off = Math.abs(one.at - at)
      if (off < distance) { distance = off; best = one }
    })
    return best
  }

  function back(g, at) {
    g.drawImage(wall, 0, 0)
    if (!at) return
    // A drawn curtain behind the shared results figures. No camera image is used in this screen.
    for (var i = 0; i < 12; i++) star(g, 512 + (i * 73) % 425, 72 + (i * 97) % 420, 6 + i % 4 * 3, i % 2 ? GOLD : MINT)
  }

  function draw(g, now) {
    surface = g
    g.drawImage(wall, 0, 0)
    var info = now.newest
    if (!info || info.length < 4) return
    var running = now.ms >= 0 && !now.isStill
    if (active !== running || trick !== info[1]) {
      forgetTrick()
      active = running
      trick = info[1]
      g.drawImage(wall, 0, 0)
    }
    if (now.people.some(function (one) { return one.here })) missingAt = Infinity
    else {
      if (missingAt === Infinity) missingAt = now.at
      if ((latest || waiting || queued) && now.at - missingAt >= LOST_LOOK_MS) {
        forgetTrick()
        g.drawImage(wall, 0, 0)
      }
    }
    if (!running) return // The shared countdown and pause have the booth to themselves.
    expire(now.at)
    var fresh = outline(now.people)
    var src = onscreen(latest, now.people) || playerImage(0, fresh)
    hasPixels = src.raw
    var older = null
    if (trick === 4) {
      if (src.raw) {
        var previous = past(history, latest.at - 1000)
        older = onscreen(previous, now.people)
      } else {
        if (now.at - ghostAt >= 84) {
          ghostAt = now.at
          poses.push({ at: now.at, people: fresh })
          if (poses.length > MOST_ECHOES) poses.shift()
        }
        var previousPose = past(poses, now.at - 1000)
        if (previousPose) older = playerImage(1, previousPose.people)
      }
    }
    playArt(g, src, older, info, now.at, kit.still ? 0 : now.ms)
  }

  function demo(g, ms, next) {
    g.drawImage(wall, 0, 0)
    var index = Math.floor(ms / 4200) % 3
    var fx = [0, 3, 7][index]
    var y = 165 - (1 + Math.sin(ms / 500)) * 62
    var points = art.standIn({ x: 320, y: 447, right: [423, y], left: fx === 7 ? [221, 208] : [265, y + 13] })
    var src = playerImage(0, [{ slot: next.slots[0], points: points }])
    playArt(g, src, null, [index, fx, 0, [[Math.floor(ms / 830) % 6, 30, 1]]], clock(), ms)
  }

  var game = {
    title: 'Try the silly tricks',
    mount: mount, unmount: unmount, back: back, draw: draw, demo: demo,
    begin: function () {
      trick = -1
      active = false
      missingAt = Infinity
      heard = -1
      score = 0
      forgetTrick()
    },
    frame: function (info) {
      if (info.length < 4) return
      if (heard !== info[0]) {
        if (heard >= 0) kit.sound('pop')
        heard = info[0]
      }
      if (info[2] > score && Math.floor(info[2] / 5) > Math.floor(score / 5)) kit.sound('good')
      score = info[2]
    }
  }

  // Reuse body setup, calibration, pauses and rest. This panel owns its feed from end to end.
  var panels = root.HafaGames
  var add = panels.add
  panels.add = function (id, panel) {
    var update = panel.update
    panel.update = function (next) {
      if (!view || view.stageNumber !== next.stageNumber || view.step !== next.step || (view.camera && !next.camera) || (next.turning && !view.turning)) {
        active = false
        forgetTrick()
      }
      view = next
      var shared = {}, key
      for (key in next) if (Object.prototype.hasOwnProperty.call(next, key)) shared[key] = next[key]
      if (next.step === 'play') shared.camera = false // Leave the large picture and its side card the whole stage.
      if (next.step === 'rest' && next.result) shared.result = { each: null } // One laugh meter for everybody.
      update(shared)
    }
    panel.mirror = picture
    add(id, panel)
  }
  try { root.HafaBody.add('silly', game) }
  finally { panels.add = add }
}(typeof window !== 'undefined' ? window : this))
