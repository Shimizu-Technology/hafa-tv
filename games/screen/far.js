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
  var RISE = 0.18 // Of the screen's height, as in far-wave-up in screen.css.
  var GAP = 8
  var TIGHTEST = 4 // far-fit-1 to far-fit-4 in screen.css.
  var KINDS = ['wave', 'heart', 'laugh', 'star']

  function create(page) {
    var el = page.el
    var now = null // { waves, hello, guests: [{ id, place, time }] }, or null while nobody is there.
    var sky = el('div', 'far-sky')
    sky.setAttribute('aria-hidden', 'true')
    page.stageEl.appendChild(sky)
    var hello = null // { id, node }
    var waves = [] // { node, left, top, timer }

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
      }
      fitTiles(tiles)
    }

    // How much room there is depends on the page, the address and how many are in. So it's measured: each step takes a
    // little more away until every tile is there whole. From six players on it's one line each in any case.
    function fitTiles(tiles) {
      var layout = page.screenRoot.querySelector('.tv-lobby-layout')
      if (!layout) return
      var plain = layout.className.replace(/ far-fit-\d/g, '')
      var guests = (now && now.guests) || []
      var least = guests.length > 0 && / is-(crowded|full)/.test(plain) ? 1 : 0
      for (var step = 0, classes = plain; step <= TIGHTEST; step++) {
        if (step > 0) classes += ' far-fit-' + step
        if (step < least) continue
        layout.className = classes
        for (var i = 0; i < guests.length; i++) {
          var from = tiles[guests[i].id] && tiles[guests[i].id].from
          var time = guests[i].time || ''
          if (from) write(from.time, step > 0 ? time.replace(/^([A-Z][a-z]{2})[a-z]+ /, '$1 ') : time)
        }
        var last = layout.querySelector('.tv-roster-grid').lastChild
        if (guests.length === 0 || !last || last.getBoundingClientRect().bottom <= layout.querySelector('.tv-lobby-roster').getBoundingClientRect().bottom - 3) return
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
      // Over the results it's a low one, so that who won and why stay to be seen. A line alone has no list under it to cover.
      var ended = page.screenRoot.querySelector('.results-layout')
      var node = el('div', 'far-hello' + (ended ? ' is-low' : '') + (ended && ended.classList.contains('is-one-line') ? ' is-over' : ''))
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

    // At that player's animal, or low at the right edge where the TV shows none.
    function startOf(id) {
      var tile = page.screenRoot.querySelector('[data-player-id="' + id + '"] img')
      var from = tile && tile.getBoundingClientRect()
      return from && from.width > 0 ? { x: from.left + from.width / 2, y: from.top + from.height / 2 } : { x: Infinity, y: page.stageEl.getBoundingClientRect().height * 0.8 }
    }

    // Over their own animal, or as near to it as there's room between the edges. `reach` is how tall one is and how far it
    // rises: two that never get to one height may stand over each other.
    function besideOthers(own, top, width, reach, least, most) {
      var near = waves.filter(function (one) { return Math.abs(one.top - top) < reach })
      var home = Math.max(least, Math.min(most, own))
      var places = near.reduce(function (all, one) { return all.concat(one.left - width - GAP, one.left + width + GAP) }, [home])
        .filter(function (left) {
          return left >= least && left <= most && near.every(function (one) { return Math.abs(one.left - left) >= width + GAP })
        })
      places.sort(function (a, b) { return Math.abs(a - home) - Math.abs(b - home) })
      return places.length > 0 ? places[0] : home
    }

    function wave(data) {
      var player = data && KINDS.indexOf(data.what) !== -1 && page.player(data.id)
      if (!player || !now || !now.waves || waves.length >= MOST_WAVES || document.hidden) return
      var still = page.reducedMotion()
      var node = el('div', 'far-wave-by' + (still ? ' is-still' : ''))
      node.appendChild(page.art(player.avatar, '', ''))
      var picture = el('img', 'far-wave-what')
      picture.src = '/far/' + data.what + '.svg'
      picture.alt = ''
      node.appendChild(picture)
      sky.appendChild(node)
      var room = sky.getBoundingClientRect()
      var width = node.offsetWidth
      var height = node.offsetHeight
      var edge = Math.round(room.width * 0.03)
      var start = startOf(player.id)
      var top = Math.round(Math.max(room.height * 0.2, Math.min(room.height * 0.97 - height, start.y - height / 2)))
      var left = besideOthers(Math.round(start.x - width / 2), top, width, height + (still ? 0 : room.height * RISE), edge, room.width - edge - width)
      node.style.left = left + 'px'
      node.style.top = top + 'px'
      var one = { node: node, left: left, top: top, timer: null }
      one.timer = setTimeout(function () { dropWave(one) }, WAVE_MS)
      waves.push(one)
    }

    function guests(data) {
      now = data
      writeTiles()
      showHello(now ? now.hello : null)
      if (!now || !now.waves) while (waves.length > 0) dropWave(waves[0])
    }

    return { guests: guests, wave: wave, players: function () { writeTiles(); showHello(now ? now.hello : null) } }
  }

  root.HafaFar = { create: create }
}(typeof window !== 'undefined' ? window : this))
