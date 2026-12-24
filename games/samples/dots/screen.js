/* The TV's part of Dots. `scene`, `frame` and `draw` paint the live round: see games/live/tv.js. */
(function () {
  'use strict'
  var CELL = 20
  var FALLBACK_COLOURS = ['#C72646', '#1294F0', '#B58E00', '#7149F5', '#007C70', '#F0489A', '#1FA65E', '#D96B00']
  var ctx
  var g // the picture
  var floor // the painted floor, on a canvas of its own, so a frame only paints what's new
  var words
  var numbers
  var faces
  var seatColours
  var view
  var step
  var seconds
  var lastNumbers

  function paletteHex(slot) {
    var list = window.HafaGameScreen && window.HafaGameScreen.PLAYER_COLORS
    if (list && list[slot] && list[slot].hex) return list[slot].hex
    return FALLBACK_COLOURS[slot] || FALLBACK_COLOURS[0]
  }

  function colourForWho(who) {
    if (seatColours && seatColours[who - 1]) return seatColours[who - 1]
    return paletteHex(who - 1)
  }

  // The same cells as `paint` in rules.mjs. A radius of 0 is one cell.
  function patch(column, row, radius, who) {
    floor.fillStyle = colourForWho(who)
    for (var r = -radius; r <= radius; r++) {
      var half = Math.floor(Math.sqrt((radius + 0.5) * (radius + 0.5) - r * r))
      floor.fillRect((column - half) * CELL, (row + r) * CELL, (half * 2 + 1) * CELL, CELL)
    }
  }

  function clearFloor() {
    floor.fillStyle = '#10293b'
    floor.fillRect(0, 0, 960, 540)
  }

  function mount(root, tools) {
    ctx = tools
    var line = ctx.el('div', 'dots-line')
    words = ctx.el('span', '')
    numbers = ctx.el('span', '')
    line.appendChild(words)
    line.appendChild(numbers)
    root.appendChild(line)
    g = ctx.canvas(root)
    var canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 540
    floor = canvas.getContext('2d')
    clearFloor()
    g.drawImage(floor.canvas, 0, 0)
    faces = {}
    seatColours = []
    step = null
    seconds = null
    lastNumbers = 0
  }

  function update(next) {
    view = next
    var byId = {}
    for (var i = 0; i < view.players.length; i++) {
      var player = view.players[i]
      byId[player.id] = player
      if (!faces[player.id]) faces[player.id] = ctx.art(player.avatar)
    }
    seatColours = []
    if (view.who) {
      for (var w = 0; w < view.who.length; w++) {
        var p = byId[view.who[w]]
        var slot = p && typeof p.colorSlot === 'number' ? p.colorSlot : w
        seatColours.push(paletteHex(slot))
      }
    }
    if (view.step === 'ready') words.textContent = 'Get ready! Paint the floor with your thumb.'
    if (view.step === 'play' && step !== 'play') ctx.sound('go')
    step = view.step
  }

  function scene(all) {
    clearFloor()
    for (var i = 0; i < all.floor.length; i++) {
      var who = Number(all.floor.charAt(i))
      if (who > 0) patch(i % all.columns, Math.floor(i / all.columns), 0, who)
    }
  }

  function frame(numbersNow) {
    var patches = numbersNow[2]
    for (var i = 0; i < patches.length; i += 4) {
      patch(patches[i], patches[i + 1], patches[i + 2], patches[i + 3])
      if (patches[i + 2] > 1) ctx.sound('splat')
    }
    if (numbersNow[0] !== seconds) {
      seconds = numbersNow[0]
      words.textContent = seconds + ' seconds left'
      if (seconds <= 3) ctx.sound('tick')
    }
  }

  function draw(from, to, mix) {
    g.drawImage(floor.canvas, 0, 0)
    for (var i = 0; i < view.who.length; i++) {
      var x = from[1][i * 3] + (to[1][i * 3] - from[1][i * 3]) * mix
      var y = from[1][i * 3 + 1] + (to[1][i * 3 + 1] - from[1][i * 3 + 1]) * mix
      // The ring shows a thumb that's down, so a film of a phone and the TV shows the whole delay.
      g.beginPath()
      g.arc(x, y, 26, 0, Math.PI * 2)
      g.fillStyle = to[1][i * 3 + 2] ? '#ffffff' : '#1a2332'
      g.fill()
      g.beginPath()
      g.arc(x, y, 20, 0, Math.PI * 2)
      g.fillStyle = colourForWho(i + 1)
      g.fill()
      var face = faces[view.who[i]]
      if (face && face.complete && face.naturalWidth) g.drawImage(face, x - 16, y - 16, 32, 32)
    }
    if (view.numbers && performance.now() - lastNumbers > 500) {
      lastNumbers = performance.now()
      var stats = ctx.stats()
      numbers.textContent = stats.fps + ' pictures a second, slowest ' + stats.worst + ' ms, ' + stats.behind + ' ms behind'
    }
  }

  HafaGames.add('dots', { mount: mount, update: update, scene: scene, frame: frame, draw: draw, unmount: function () {} })
}())
