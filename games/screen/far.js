/* Guests from far away, on the TV: the big hello, where they are and what time it is there, and the waves. ES5, like
 * every script of the TV's page. When there's room for any of it, the server says (games/far/pauses.mjs).
 *
 * screen.js only asks for this file when the first guest is there. A name and a place are a stranger's text, so they
 * only ever become textContent.
 */
(function (root) {
  'use strict'

  var WAVE_MS = 2800 // The server lets three be there at a time, for 3 s each.
  var MOST_WAVES = 3
  var KINDS = ['wave', 'heart', 'laugh', 'star']

  function create(page) {
    var el = page.el
    var now = null // { waves, hello, guests: [{ id, place, time }] }, or null while nobody is there.
    var sky = el('div', 'far-sky')
    sky.setAttribute('aria-hidden', 'true')
    page.stageEl.appendChild(sky)
    var hello = null // { id, node }
    var waves = [] // { node, slot, timer }

    function guestOf(id) {
      var guests = (now && now.guests) || []
      for (var i = 0; i < guests.length; i++) if (guests[i].id === id) return guests[i]
      return null
    }

    function write(node, text) {
      if (node.textContent !== text) node.textContent = text
    }

    // --- Where they are, on their tile in the list of players. Only these words change with their clock. ---

    function writeTiles() {
      var tiles = page.tiles()
      for (var id in tiles) {
        if (!Object.prototype.hasOwnProperty.call(tiles, id)) continue
        var tile = tiles[id]
        var guest = guestOf(id)
        if (!guest || !guest.place) {
          if (tile.from) tile.from.line.parentNode.removeChild(tile.from.line)
          tile.from = null
          continue
        }
        if (!tile.from) {
          var line = el('div', 'tv-roster-from')
          tile.from = { line: line, place: el('bdi', 'tv-roster-place'), time: el('span', 'tv-roster-time') }
          line.appendChild(tile.from.place)
          line.appendChild(tile.from.time)
          tile.card.querySelector('.tv-roster-meta').appendChild(line)
        }
        write(tile.from.place, guest.place)
        tile.from.time.hidden = !guest.time
        write(tile.from.time, guest.time || '')
      }
    }

    // --- "Isa is here!" ---

    function dropHello() {
      if (hello) page.stageEl.removeChild(hello.node)
      hello = null
    }

    function showHello(id) {
      if (hello && hello.id === id) return
      dropHello()
      var player = id && page.player(id)
      if (!player) return
      var guest = guestOf(id)
      var node = el('div', 'far-hello')
      node.setAttribute('role', 'status')
      node.appendChild(page.art(player.avatar, 'far-hello-animal', ''))
      var words = el('div', 'far-hello-words')
      var title = el('div', 'far-hello-title')
      title.appendChild(el('bdi', 'far-hello-name', page.name(player)))
      title.appendChild(el('span', '', ' is here!'))
      words.appendChild(title)
      if (guest && guest.place) {
        var from = el('div', 'far-hello-place', 'from ')
        from.appendChild(el('bdi', '', guest.place))
        words.appendChild(from)
      }
      node.appendChild(words)
      page.stageEl.appendChild(node)
      hello = { id: id, node: node }
      page.sound('gold')
    }

    // --- Waves ---

    function dropWave(one) {
      clearTimeout(one.timer)
      waves.splice(waves.indexOf(one), 1)
      sky.removeChild(one.node)
    }

    // From that player's tile, or from the right edge where there's none.
    function startOf(id) {
      var tile = page.screenRoot.querySelector('[data-player-id="' + id + '"] img')
      var from = tile && tile.getBoundingClientRect()
      return from && from.width > 0 ? { x: from.left + from.width / 2, y: from.top + from.height / 2 } : { x: Infinity, y: Infinity }
    }

    function wave(data) {
      var player = data && KINDS.indexOf(data.what) !== -1 && page.player(data.id)
      if (!player || !now || !now.waves || waves.length >= MOST_WAVES || document.hidden) return
      var slots = waves.map(function (one) { return one.slot })
      var slot = 0
      while (slots.indexOf(slot) !== -1) slot++
      var node = el('div', 'far-wave-by' + (page.reducedMotion() ? ' is-still' : ''))
      node.appendChild(page.art(player.avatar, '', ''))
      var picture = el('img', 'far-wave-what')
      picture.src = '/far/' + data.what + '.svg'
      picture.alt = ''
      node.appendChild(picture)
      sky.appendChild(node)
      // Beside each other when they come from one place, and never over an edge.
      var room = sky.getBoundingClientRect()
      var width = node.offsetWidth
      var height = node.offsetHeight
      var edge = Math.round(room.width * 0.03)
      var start = startOf(player.id)
      var left = Math.min(room.width - edge - width - slot * (width + 8), start.x - width / 2 + slot * (width + 8))
      node.style.left = Math.round(Math.max(edge, left)) + 'px'
      node.style.top = Math.round(Math.max(room.height * 0.36, Math.min(room.height * 0.86 - height, start.y - height / 2))) + 'px'
      var one = { node: node, slot: slot, timer: null }
      one.timer = setTimeout(function () { dropWave(one) }, WAVE_MS)
      waves.push(one)
    }

    function guests(data) {
      now = data
      writeTiles()
      showHello(now ? now.hello : null)
      if (!now || !now.waves) while (waves.length > 0) dropWave(waves[0])
    }

    return { guests: guests, wave: wave, writeTiles: writeTiles }
  }

  root.HafaFar = { create: create }
}(typeof window !== 'undefined' ? window : this))
