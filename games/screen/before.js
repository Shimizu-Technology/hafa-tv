// The screen before a game, on the TV: what it is, who plays and in which order, two things to choose at most, the camera,
// and Start. The room opens and closes it for every screen at once (who.mjs); this only shows it, and says what was
// pressed in signals. ES5, like every script of the TV's page.
(function (root) {
  'use strict'

  var CAMERA = {
    ready: ['The ', ' is the camera. Ready.'], on: ['The ', ' is the camera. Ready.'],
    asleep: ['Open Hafa TV on the ', '. It\u2019s the camera.'], tap: ['Tap the ', ' once. It\u2019s the camera.'],
    stuck: ['Look at the ', '. Its camera can\u2019t turn on yet.']
  }

  // Whoever played last time comes first, and a guest or a phone without a name from the list after the house.
  function everybody(view) {
    var seats = view.players || []
    var house = view.people || []
    function seatOf(person) {
      return seats.filter(function (seat) { return seat.person === person })[0] || null
    }
    var chips = house.filter(function (one) { return one.last }).concat(house.filter(function (one) { return !one.last }))
      .map(function (one) { return { key: one.person, person: one.person, seat: seatOf(one.person), who: one, last: Boolean(one.last) } })
    seats.forEach(function (seat) {
      var isListed = house.some(function (one) { return one.person === seat.person })
      if (!isListed) chips.push({ key: seat.id, person: seat.person || null, seat: seat, who: seat, last: false })
    })
    return chips
  }

  // Somebody else may have been their animal first.
  function faceOf(one) { return (one.seat || one.who).avatar }

  function listed(names) {
    if (names.length < 2) return names.join('')
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
  }

  var NUMBERS = { 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven' }

  // `tools` are the page's own: el, art, name, color, drawing, qr and updateQr, signal, start, notice.
  function create(tools) {
    var el = tools.el
    var shown = null
    var pressed = {} // What somebody pressed and the room hasn't answered yet, by chip.

    function button(className, key, text) {
      var node = el('button', className, text)
      node.type = 'button'
      node.setAttribute('data-focus-key', key)
      node.addEventListener('click', function () { tools.pressed(key) })
      return node
    }

    function mount(parent, before) {
      var layout = el('div', 'before-layout')
      var main = el('div', 'before-main')

      var about = el('section', 'before-about')
      var art = el('div', 'before-art')
      art.appendChild(tools.drawing(before.game, before.pictures))
      about.appendChild(art)
      about.appendChild(el('h1', 'before-title', before.title))
      about.appendChild(el('p', 'before-goal', before.goal))
      var camera = el('p', 'before-camera', '')
      about.appendChild(camera)
      main.appendChild(about)

      var who = el('section', 'before-who')
      who.appendChild(el('h2', 'before-ask', 'Who\u2019s playing?'))
      var chips = el('div', 'before-chips')
      who.appendChild(chips)
      var turns = el('div', 'before-turns')
      who.appendChild(turns)
      var join = el('div', 'before-join')
      var joinSay = el('p', 'before-join-say', '')
      var qr = tools.qr()
      join.appendChild(qr)
      join.appendChild(joinSay)
      who.appendChild(join)
      main.appendChild(who)
      layout.appendChild(main)

      var foot = el('div', 'before-foot')
      var choices = el('div', 'before-choices')
      foot.appendChild(choices)
      var go = el('div', 'before-go')
      var say = el('p', 'before-say', '')
      var start = button('tv-cta-btn tv-cta-primary before-start', 'before:start', 'Start')
      go.appendChild(say)
      go.appendChild(start)
      foot.appendChild(go)
      layout.appendChild(foot)
      parent.appendChild(layout)
      shown = {
        game: before.game, layout: layout, chips: chips, chipNodes: {}, chipsSig: '', turns: turns, turnsSig: '', join: join, joinSay: joinSay, qr: qr,
        camera: camera, choices: choices, choicesSig: '', choiceNodes: {}, say: say, start: start, rows: []
      }
    }

    function fillChips(view, before) {
      var list = everybody(view)
      var canAddGuest = (before.camera || (view.people || []).length > 0) && (view.players || []).length < view.seatsMax
      var sig = list.map(function (one) { return one.key + ':' + faceOf(one) }).join('|') + (canAddGuest ? '+' : '')
      if (shown.chipsSig !== sig) {
        shown.chipsSig = sig
        shown.chipNodes = {}
        while (shown.chips.firstChild) shown.chips.removeChild(shown.chips.firstChild)
        var count = list.length + (canAddGuest ? 1 : 0)
        shown.layout.className = 'before-layout' + (count > 9 ? ' is-many' : '') + (count > 15 ? ' is-most' : '') + (before.camera ? '' : ' is-phones')
        list.forEach(function (one) {
          // Somebody with a phone and no name from the list comes and goes with that phone.
          var node = one.person ? button('before-chip', 'who:' + one.person) : el('div', 'before-chip')
          node.appendChild(tools.art(faceOf(one), 'before-face', ''))
          var mark = el('span', 'before-in', '\u2713')
          mark.setAttribute('aria-hidden', 'true')
          node.appendChild(mark)
          var name = el('span', 'before-name', '')
          node.appendChild(name)
          shown.chipNodes[one.key] = { node: node, name: name }
          shown.chips.appendChild(node)
        })
        if (canAddGuest) shown.chips.appendChild(shown.guest = button('before-chip before-guest', 'who:guest', '+ Guest'))
      }
      var focusable = []
      list.forEach(function (one) {
        var ref = shown.chipNodes[one.key]
        var isIn = Boolean(one.seat)
        if (pressed[one.person] === isIn) delete pressed[one.person]
        var looksIn = Object.prototype.hasOwnProperty.call(pressed, one.person) ? pressed[one.person] : isIn
        var text = tools.name(one.who)
        ref.name.textContent = text
        ref.name.className = 'before-name' + (text.length > 8 ? ' is-long' : '')
        ref.node.className = 'before-chip' + (looksIn ? ' is-in' : '') + (one.seat && one.seat.away ? ' is-away' : '')
        ref.node.style.borderColor = looksIn ? tools.color(one.seat || one.who) : ''
        if (!one.person) return
        ref.node.setAttribute('aria-pressed', looksIn ? 'true' : 'false')
        ref.node.setAttribute('aria-label', text + (looksIn ? ', plays' : one.last ? ', played last time' : ''))
        focusable.push({ key: 'who:' + one.person, el: ref.node })
      })
      if (canAddGuest) focusable.push({ key: 'who:guest', el: shown.guest })
      return focusable
    }

    function fillTurns(view, before) {
      var groups = before.turns
      shown.turns.hidden = groups.length < 2
      var seats = {}
      view.players.forEach(function (seat) { seats[seat.id] = seat })
      var sig = groups.map(function (ids) {
        return ids.map(function (id) { return seats[id] ? id + tools.name(seats[id]) : '' }).join('+')
      }).join('|')
      if (shown.turnsSig === sig) return
      shown.turnsSig = sig
      while (shown.turns.firstChild) shown.turns.removeChild(shown.turns.firstChild)
      if (groups.length === 0) return
      var withNames = groups.length * groups[0].length <= 4
      groups.forEach(function (ids, i) {
        var turn = el('div', 'before-turn' + (i === 0 ? ' is-first' : ''))
        if (withNames || i < 2) turn.appendChild(el('span', 'before-turn-when', i === 0 ? 'First' : i === 1 ? 'Next' : 'Then'))
        ids.forEach(function (id) {
          if (!seats[id]) return
          turn.appendChild(tools.art(seats[id].avatar, 'before-turn-face', tools.name(seats[id])))
        })
        if (withNames) turn.appendChild(el('span', 'before-turn-names', listed(ids.map(function (id) { return tools.name(seats[id]) }))))
        shown.turns.appendChild(turn)
      })
    }

    // A game on the phones: who's in and has none is asked for one here, and just starting leaves them out.
    function fillJoin(view, before, game) {
      shown.join.hidden = before.camera
      if (before.camera) return
      tools.updateQr(shown.qr, view)
      var names = view.players.filter(function (seat) { return before.noPhone.indexOf(seat.id) >= 0 }).map(tools.name)
      var missing = game && game.why === 'players' ? Math.max(1, game.min - (view.players.length - names.length)) : 0
      shown.joinSay.textContent = names.length > 0
        ? (names.length > 3 ? names.length + ' people' : listed(names)) + (names.length === 1 ? ' needs a phone. Point its camera at the code.' : ' need a phone each. Point the cameras at the code.')
        : missing === 0 ? 'Another phone? Point its camera at the code.'
          : missing === game.min ? 'This one is played on phones. Point a phone\u2019s camera at the code.'
            : 'It needs ' + (missing === 1 ? 'one more phone. Point its camera at the code.' : missing + ' more phones. Point the cameras at the code.')
      shown.join.className = 'before-join' + (names.length > 0 || missing > 0 ? ' is-asking' : '')
    }

    function fillChoices(setup, before) {
      var options = setup.chosen === before.game
        ? before.choices.map(function (key) { return setup.options.filter(function (row) { return row.key === key })[0] }).filter(Boolean)
        : []
      var sig = before.game + '|' + options.map(function (row) { return row.key + '=' + row.values.length }).join('|')
      if (shown.choicesSig !== sig) {
        shown.choicesSig = sig
        shown.choiceNodes = {}
        while (shown.choices.firstChild) shown.choices.removeChild(shown.choices.firstChild)
        options.forEach(function (row) {
          var line = el('div', 'before-choice')
          line.appendChild(el('span', 'before-choice-label', row.key === 'people' ? 'Play' : row.label))
          row.values.forEach(function (one) {
            var key = 'set:' + row.key + ':' + one.value
            line.appendChild(shown.choiceNodes[key] = button('tv-set-opt', key, one.label))
          })
          shown.choices.appendChild(line)
        })
      }
      return options.map(function (row) {
        return row.values.map(function (one) {
          var key = 'set:' + row.key + ':' + one.value
          var node = shown.choiceNodes[key]
          node.className = 'tv-set-opt' + (row.value === one.value ? ' is-on' : '')
          node.setAttribute('aria-pressed', row.value === one.value ? 'true' : 'false')
          return { key: key, el: node }
        })
      })
    }

    function namesOf(view, ids) {
      return view.players.filter(function (seat) { return ids.indexOf(seat.id) >= 0 }).map(tools.name)
    }

    // More are in than the game has places for.
    function watching(view, before) {
      var names = namesOf(view, before.watch || [])
      return names.length === 0 ? '' : (NUMBERS[before.most] || before.most) + ' can play. ' + listed(names) + (names.length === 1 ? ' watches' : ' watch') + ' this one.'
    }

    // The ring's rows, from top to bottom. The names stand in lines of however many fit.
    function inLines(items) {
      var lines = []
      var top = null
      items.forEach(function (item) {
        var at = item.el.offsetTop
        if (top === null || Math.abs(at - top) > 4) { lines.push([]); top = at }
        lines[lines.length - 1].push(item)
      })
      return lines
    }

    return {
      // Returns the rows for the ring.
      render: function (parent, view, setup, state) {
        var before = view.before
        if (!shown || shown.game !== before.game || !parent.contains(shown.layout)) {
          while (parent.firstChild) parent.removeChild(parent.firstChild)
          pressed = {}
          mount(parent, before)
        }
        var game = setup.games.filter(function (one) { return one.id === before.game })[0]
        var who = fillChips(view, before)
        fillTurns(view, before)
        fillJoin(view, before, game)
        var words = before.camera && view.house ? CAMERA[view.house.doing] : null
        shown.camera.hidden = !words
        shown.camera.textContent = words ? words[0] + view.house.name + words[1] : ''
        shown.camera.className = 'before-camera' + (view.house && (view.house.doing === 'ready' || view.house.doing === 'on') ? '' : ' is-waiting')
        var choices = fillChoices(setup, before)
        var canStart = Boolean(game && game.ok) && setup.chosen === before.game
        shown.start.setAttribute('aria-disabled', !canStart || state.isStarting ? 'true' : 'false')
        // Whoever has no phone sits out, and Start says so.
        var without = before.camera || !canStart ? [] : namesOf(view, before.noPhone)
        shown.start.textContent = state.isStarting ? 'Starting\u2026' : without.length === 0 ? 'Start' : 'Start without ' + (without.length > 2 ? 'them' : listed(without))
        shown.canStart = canStart
        shown.missing = before.noPhone || []
        var words2 = state.notice || (canStart ? watching(view, before)
          : game && game.why === 'players' ? '' : tools.whyNot(game, setup)) // What's missing stands beside the code already.
        shown.say.textContent = words2
        shown.say.hidden = !words2
        // Start is beside the last line of them.
        var last = choices.pop() || []
        // While it can't start, the ring passes Start by: what's missing is said beside the code.
        if (canStart || state.isStarting || who.length + choices.length + last.length === 0) last = last.concat({ key: 'before:start', el: shown.start })
        shown.rows = inLines(who).concat(choices, last.length > 0 ? [last] : [])
        return shown.rows
      },
      canStart: function () { return Boolean(shown && shown.canStart) },
      // With nobody in, the first thing to do is to say who plays. A house that has written nobody down just starts. While
      // phones are missing there's nothing to start, and the ring is on the first who has none: out, or in with a phone.
      firstKey: function (view) {
        var somebody = (view.players || []).length > 0
        if (somebody && shown && !shown.canStart) {
          var seat = view.players.filter(function (one) { return one.person && shown.missing.indexOf(one.id) >= 0 })[0]
          if (seat) return 'who:' + seat.person
          somebody = false
        }
        var first = !somebody && shown && shown.rows.length > 1 ? shown.rows[0][0].key : ''
        if (shown && !shown.canStart) return first || shown.rows[0][0].key
        return first.indexOf('who:') === 0 && first !== 'who:guest' ? first : 'before:start'
      },
      press: function (key, view) {
        var parts = key.split(':')
        if (parts[0] === 'who') {
          if (parts[1] === 'guest') return tools.signal('Guest')
          var wasIn = (view.players || []).some(function (seat) { return seat.person === parts[1] })
          // Twice is back again, also before the room has answered.
          if (Object.prototype.hasOwnProperty.call(pressed, parts[1])) wasIn = pressed[parts[1]]
          if (!wasIn && view.players.length >= view.seatsMax) return tools.notice('Eight can play. Somebody has to sit out first.')
          pressed[parts[1]] = !wasIn
          tools.signal((wasIn ? 'Out ' : 'In ') + parts[1])
        } else if (parts[0] === 'set') {
          tools.set(parts[1], parts.slice(2).join(':'))
        } else {
          tools.start()
        }
      },
      // The room said no, or the packet never got there: what it says counts.
      forget: function () { pressed = {} }
    }
  }

  root.HafaBefore = { create: create, everybody: everybody, listed: listed }
}(typeof window !== 'undefined' ? window : this))
