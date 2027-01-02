// The screen before a game, on the TV: what it is, who plays and in which order, two things to choose at most, the camera,
// and Start. The room opens and closes it for every screen at once (who.mjs); this only shows it, and says what was
// pressed in signals. ES5, like every script of the TV's page.
(function (root) {
  'use strict'

  // Under the camera's picture, and the line for whoever has to do something with it first.
  var CAMERA = {
    ready: ['Camera ready'], on: ['Camera ready'],
    asleep: ['Camera asleep', 'Open Hafa TV on the ', '. It\u2019s the camera.'], tap: ['Camera waits', 'Tap the ', ' once. It\u2019s the camera.'],
    stuck: ['Camera is stuck', 'Look at the ', '. Its camera can\u2019t turn on yet.']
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

  // Nobody is in yet, and these played last time: Start offers them, and only its press puts them in.
  function lastOnes(view) {
    return (view.players || []).length > 0 ? [] : (view.people || []).filter(function (one) { return one.last })
  }

  // `tools` are the page's own: el, art, icon, name, color, qr and updateQr, signal, start, notice, warm.
  function create(tools) {
    var el = tools.el
    var shown = null
    var pressed = {} // What somebody pressed and the room hasn't answered yet, by chip.

    // Somebody was pressed already, and only the answer isn't here: then it's them who play, and not the ones of last time.
    function offered(view) {
      return isAnybodyPressed() ? [] : lastOnes(view)
    }
    function isAnybodyPressed() {
      return Object.keys(pressed).some(function (key) { return pressed[key] })
    }

    function button(className, key, text) {
      var node = el('button', className, text)
      node.type = 'button'
      node.setAttribute('data-focus-key', key)
      node.addEventListener('click', function () { tools.pressed(key) })
      return node
    }

    function mount(parent, before) {
      var layout = el('div', 'before-layout')

      var head = el('header', 'before-head')
      var picture = el('div', 'before-picture')
      picture.appendChild(tools.icon({ id: before.game, icon: before.icon }, 'before-icon'))
      head.appendChild(picture)
      var words = el('div', 'before-words')
      words.appendChild(el('h1', 'warm-title before-title' + (before.title.length > 15 ? ' is-longest' : before.title.length > 11 ? ' is-long' : ''), before.title))
      words.appendChild(el('p', 'before-goal', before.goal))
      head.appendChild(words)
      // The camera, or the code for a phone: whichever this game is played with.
      var camera = el('div', 'before-camera')
      head.appendChild(camera)
      var join = el('div', 'before-join')
      var qr = tools.qr()
      join.appendChild(qr)
      // The address, for a phone whose camera doesn't do it: with the words, not under the code.
      var address = qr.querySelector('.room-address')
      address.hidden = before.camera
      words.appendChild(address)
      head.appendChild(join)
      layout.appendChild(head)

      layout.appendChild(el('h2', 'warm-title before-ask', 'Who\u2019s playing?'))
      var chips = el('div', 'before-chips')
      layout.appendChild(chips)
      var order = el('div', 'before-order')
      var turns = el('div', 'before-turns')
      var watch = el('p', 'before-watch', '')
      order.appendChild(turns)
      order.appendChild(watch)
      layout.appendChild(order)
      var tell = el('p', 'before-tell')
      var joinSay = el('span', 'before-join-say', '')
      tell.appendChild(joinSay)
      layout.appendChild(tell)

      var foot = el('div', 'before-foot')
      var choices = el('div', 'before-choices')
      foot.appendChild(choices)
      var say = el('p', 'before-say', '')
      foot.appendChild(say)
      var start = button('tv-cta-btn tv-cta-primary before-start', 'before:start', '')
      var startWord = el('span', 'before-start-word', 'Start')
      var startWho = el('span', 'before-start-who', '')
      start.appendChild(startWord)
      start.appendChild(startWho)
      foot.appendChild(start)
      layout.appendChild(foot)
      parent.appendChild(layout)
      shown = {
        game: before.game, layout: layout, chips: chips, chipNodes: {}, chipsSig: '', turns: turns, turnsSig: '', watch: watch, join: join, tell: tell, joinSay: joinSay, qr: qr,
        camera: camera, cameraSig: '', choices: choices, choicesSig: '', choiceNodes: {}, say: say, start: start, startWord: startWord, startWho: startWho, rows: []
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
        shown.layout.className = 'before-layout' + (count > 7 ? ' is-many' : '') + (count > 14 ? ' is-most' : '') + (before.camera ? '' : ' is-phones')
        list.forEach(function (one) {
          // Somebody with a phone and no name from the list comes and goes with that phone.
          var node = one.person ? button('before-chip', 'who:' + one.person) : el('div', 'before-chip')
          var disc = el('span', 'before-disc')
          disc.appendChild(tools.art(faceOf(one), 'before-face', ''))
          node.appendChild(disc)
          ;['before-in', 'before-needs'].forEach(function (what) {
            var mark = el('span', what, what === 'before-in' ? '\u2713' : '')
            mark.setAttribute('aria-hidden', 'true')
            node.appendChild(mark)
          })
          var name = el('span', 'before-name', '')
          node.appendChild(name)
          shown.chipNodes[one.key] = { node: node, name: name, disc: disc }
          shown.chips.appendChild(node)
        })
        if (canAddGuest) {
          shown.guest = button('before-chip before-guest', 'who:guest', '')
          shown.guest.appendChild(el('span', 'before-disc', '+'))
          shown.guest.appendChild(el('span', 'before-name', 'Guest'))
          shown.guest.setAttribute('aria-label', 'One more guest')
          shown.chips.appendChild(shown.guest)
        }
      }
      var focusable = []
      if ((view.players || []).length > 0) delete pressed.guest
      var isNobodyIn = (view.players || []).length === 0 && !isAnybodyPressed()
      shown.layout.className = shown.layout.className.replace(' is-open', '') + (isNobodyIn ? ' is-open' : '')
      list.forEach(function (one) {
        var ref = shown.chipNodes[one.key]
        var isIn = Boolean(one.seat)
        if (pressed[one.person] === isIn) delete pressed[one.person]
        var looksIn = Object.prototype.hasOwnProperty.call(pressed, one.person) ? pressed[one.person] : isIn
        var text = tools.name(one.who)
        ref.name.textContent = text
        ref.name.className = 'before-name' + (text.length > 8 ? ' is-long' : '')
        var needsPhone = looksIn && one.seat && !before.camera && before.noPhone.indexOf(one.seat.id) >= 0
        ref.node.className = 'before-chip' + (looksIn ? ' is-in' : isNobodyIn && one.last ? ' is-last' : '') + (one.seat && one.seat.away ? ' is-away' : '') + (needsPhone ? ' is-asked' : '')
        ref.disc.style.borderColor = looksIn ? tools.color(one.seat || one.who) : ''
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
      shown.tell.hidden = before.camera
      if (before.camera) return
      tools.updateQr(shown.qr, view)
      var names = view.players.filter(function (seat) { return before.noPhone.indexOf(seat.id) >= 0 }).map(tools.name)
      var missing = game && game.why === 'players' ? Math.max(1, game.min - (view.players.length - names.length)) : 0
      shown.joinSay.textContent = names.length > 0
        ? (names.length > 3 ? names.length + ' people' : listed(names)) + (names.length === 1 ? ' needs a phone. Point its camera at the code.' : ' need a phone each. Point the cameras at the code.')
        : missing === 0 ? 'Another phone? Point its camera at the code.'
          : missing === game.min ? 'This one is played on phones. Point a phone\u2019s camera at the code.'
            : 'It needs ' + (missing === 1 ? 'one more phone. Point its camera at the code.' : missing + ' more phones. Point the cameras at the code.')
      shown.tell.className = 'before-tell' + (names.length > 0 || missing > 0 ? ' is-asking' : '')
    }

    function fillCamera(view, before) {
      var words = before.camera && view.house ? CAMERA[view.house.doing] : null
      shown.camera.hidden = !words
      if (!words) return ''
      var isAwake = words.length === 1
      if (shown.cameraSig !== view.house.doing) {
        shown.cameraSig = view.house.doing
        shown.camera.className = 'before-camera' + (isAwake ? '' : ' is-waiting')
        while (shown.camera.firstChild) shown.camera.removeChild(shown.camera.firstChild)
        shown.camera.appendChild(tools.warm.person(isAwake))
        shown.camera.appendChild(el('p', 'before-camera-say', words[0]))
      }
      return isAwake ? '' : words[1] + view.house.name + words[2]
    }

    // Beside Start there's room for eight. A long row, as the one of levels, keeps its first one, the chosen one and the last
    // ones. All of them are in the settings.
    function roomFor(row) {
      var last = row.values.length - 7
      if (last < 2) return row.values
      var chosen = row.values.map(function (one) { return one.value }).indexOf(row.value)
      if (chosen > 0 && chosen < last) last++
      return row.values.filter(function (one, i) { return i === 0 || i === chosen || i >= last })
    }

    function fillChoices(setup, before) {
      var options = setup.chosen === before.game
        ? before.choices.map(function (key) { return setup.options.filter(function (row) { return row.key === key })[0] }).filter(Boolean)
          .map(function (row) { return { key: row.key, label: row.label, value: row.value, values: roomFor(row) } })
        : []
      var sig = before.game + '|' + options.map(function (row) { return row.key + '=' + row.values.map(function (one) { return one.value }).join() }).join('|')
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
        shown.watch.textContent = watching(view, before)
        fillJoin(view, before, game)
        var cameraSays = fillCamera(view, before)
        var choices = fillChoices(setup, before)
        var canStart = Boolean(game && game.ok) && setup.chosen === before.game
        // Nobody is in, and one press takes those of last time. On the phones they're asked for one then.
        var again = state.isStarting ? [] : offered(view)
        // Whoever has no phone sits out, and Start says so.
        var without = before.camera || !canStart ? [] : namesOf(view, before.noPhone)
        shown.startWord.textContent = state.isStarting ? 'Starting\u2026' : again.length > 0 && !canStart ? 'Same again' : 'Start'
        shown.startWho.textContent = again.length > 0 ? 'with ' + (again.length > 3 ? 'the ' + again.length + ' of last time' : listed(again.map(tools.name)))
          : without.length === 0 || state.isStarting ? '' : 'without ' + (without.length > 2 ? 'them' : listed(without))
        shown.startWho.hidden = !shown.startWho.textContent
        shown.start.setAttribute('aria-label', (shown.startWord.textContent + ' ' + shown.startWho.textContent).trim())
        shown.isReady = canStart
        canStart = canStart || again.length > 0 || (isAnybodyPressed() && (view.players || []).length === 0)
        shown.start.setAttribute('aria-disabled', !canStart || state.isStarting ? 'true' : 'false')
        shown.canStart = canStart
        shown.missing = before.noPhone || []
        var words = state.notice || cameraSays || (canStart ? ''
          : game && game.why === 'players' ? '' : tools.whyNot(game, setup)) // What's missing stands beside the code already.
        shown.say.textContent = words
        shown.say.hidden = !words
        // Start is beside the last line of them.
        var last = choices.pop() || []
        // While it can't start, the ring passes Start by: what's missing is said beside the code.
        if (canStart || state.isStarting || who.length + choices.length + last.length === 0) last = last.concat({ key: 'before:start', el: shown.start })
        shown.rows = inLines(who).concat(choices, last.length > 0 ? [last] : [])
        return shown.rows
      },
      canStart: function () { return Boolean(shown && shown.canStart) },
      // With nobody in, the first thing to do is to say who plays, or to take the ones of last time. A house that has
      // written nobody down just starts. While phones are missing there's nothing to start, and the ring is on the first
      // who has none: out, or in with a phone.
      firstKey: function (view) {
        var somebody = (view.players || []).length > 0 || offered(view).length > 0 || isAnybodyPressed()
        if (somebody && shown && !shown.canStart) {
          var seat = (view.players || []).filter(function (one) { return one.person && shown.missing.indexOf(one.id) >= 0 })[0]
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
          if (parts[1] === 'guest') {
            if ((view.players || []).length === 0) pressed.guest = true
            return tools.signal('Guest')
          }
          var wasIn = (view.players || []).some(function (seat) { return seat.person === parts[1] })
          // Twice is back again, also before the room has answered.
          if (Object.prototype.hasOwnProperty.call(pressed, parts[1])) wasIn = pressed[parts[1]]
          if (!wasIn && view.players.length >= view.seatsMax) return tools.notice('Eight can play. Somebody has to sit out first.')
          pressed[parts[1]] = !wasIn
          tools.signal((wasIn ? 'Out ' : 'In ') + parts[1])
        } else if (parts[0] === 'set') {
          tools.set(parts[1], parts.slice(2).join(':'))
        } else {
          var waits = isAnybodyPressed()
          var again = offered(view)
          again.forEach(function (one) {
            pressed[one.person] = true
            tools.signal('In ' + one.person)
          })
          if (shown.isReady || (again.length === 0 && !waits)) tools.start()
        }
      },
      // The room said no, or the packet never got there: what it says counts.
      forget: function () { pressed = {} }
    }
  }

  root.HafaBefore = { create: create, everybody: everybody, listed: listed }
}(typeof window !== 'undefined' ? window : this))
