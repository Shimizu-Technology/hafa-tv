// The screen after a game, on the TV: who won, on the steps or in a list, what everybody did, tonight's medals, and the
// ways on. screen.js has the buttons and says who won. A game with a look of its own paints its end itself, and this one
// is under it, for whoever has the page read to them. ES5, like every script of the TV's page.
(function (root) {
  'use strict'

  var STEPS = 3

  // Somebody on every step and nobody who'd have to stand beside one: then there are steps. Otherwise it's a list.
  function stepsFor(standings, hasPlaces) {
    if (!hasPlaces) return 0
    var high = standings.filter(function (entry) { return entry.place && entry.place <= STEPS }).length
    return high <= STEPS ? high : 0
  }

  // What they did: "35 bubbles" when the game said so, and the points when it said something else or nothing.
  function deedOf(entry) {
    var note = typeof entry.note === 'string' ? entry.note : ''
    var hasScore = entry.score !== null && entry.score !== undefined
    var isSaid = hasScore && note.indexOf(entry.score + ' ') === 0
    return { note: note, score: hasScore && !isSaid ? String(entry.score || 0) : '' }
  }

  // `tools` are the page's own: el, art, name, color, qr, updateQr and joinWords.
  function create(tools) {
    var el = tools.el

    // The number large and its word small: both stay one text.
    function say(node, text) {
      if (node.textContent === text) return
      while (node.firstChild) node.removeChild(node.firstChild)
      var parts = /^(\d[\d.,]*)( .+)$/.exec(text)
      if (parts) node.appendChild(el('span', 'standing-number', parts[1]))
      node.appendChild(el('span', '', parts ? parts[2] : text))
    }

    function makeRow() {
      var row = el('div', 'standing-row')
      var disc = el('span', 'standing-disc')
      var who = el('div', 'standing-who')
      var deed = el('div', 'standing-deed')
      var ref = {
        row: row, disc: disc, deed: deed, avatar: '', art: null, name: el('div', 'standing-name', ''), place: el('span', 'standing-place', ''),
        note: el('div', 'standing-note', ''), score: el('div', 'standing-score', '')
      }
      disc.appendChild(ref.place)
      deed.appendChild(ref.note)
      deed.appendChild(ref.score)
      who.appendChild(ref.name)
      who.appendChild(deed)
      row.appendChild(disc)
      row.appendChild(who)
      return ref
    }

    // In place, so that nothing blinks when somebody comes in or changes their name.
    function syncStandings(shell, standings, steps, hasPoints, noPlaces) {
      var listClass = 'standings-list' + (steps > 0 ? ' has-steps' : '') + (steps === 0 && standings.length > 4 ? ' is-two-col' : '') + (hasPoints ? '' : ' is-no-points')
      if (shell.list.className !== listClass) shell.list.className = listClass
      shell.steps.hidden = steps === 0
      shell.rest.hidden = standings.length === steps
      Object.keys(shell.rows).forEach(function (id) {
        if (standings.some(function (entry) { return entry.id === id })) return
        var gone = shell.rows[id].row
        if (gone.parentNode) gone.parentNode.removeChild(gone)
        delete shell.rows[id]
      })
      standings.forEach(function (entry, i) {
        var ref = shell.rows[entry.id] || (shell.rows[entry.id] = makeRow())
        var color = tools.color(entry)
        var name = tools.name(entry)
        var deed = deedOf(entry)
        var isFirst = hasPoints && !noPlaces && entry.place === 1
        ref.row.className = 'standing-row' + (isFirst ? ' is-first' : '') + (i < steps ? ' is-step is-step-' + Math.min(entry.place, STEPS) : '') + (name.length > 9 ? ' is-long' : '')
        ref.row.setAttribute('data-player-id', entry.id)
        ref.row.setAttribute('data-color-slot', String(color.slot))
        ref.disc.style.borderColor = color.hex
        if (ref.avatar !== entry.avatar) {
          ref.avatar = entry.avatar
          if (ref.art) ref.disc.removeChild(ref.art)
          ref.art = tools.art(entry.avatar, 'standing-avatar', '')
          ref.disc.insertBefore(ref.art, ref.place)
        }
        if (ref.name.textContent !== name) ref.name.textContent = name
        // Only the first place has a number. How high the others stand says enough, and nobody is called the last.
        ref.place.textContent = isFirst ? '1' : ''
        ref.place.hidden = !isFirst
        say(ref.note, deed.note)
        ref.note.hidden = !deed.note
        ref.score.textContent = deed.score
        ref.deed.className = 'standing-deed' + (deed.note && deed.score ? ' has-both' : '')
        ref.score.hidden = !deed.score
        var home = i < steps ? shell.steps : shell.rest
        var at = home.children[i < steps ? i : i - steps] || null
        if (at !== ref.row) home.insertBefore(ref.row, at)
        // Twelve wide letters are wider than the step: then they're on two lines.
        if (i < steps && ref.name.scrollWidth > ref.name.clientWidth) ref.row.className += ' is-wide'
      })
    }

    function syncNewcomers(shell, newcomers) {
      shell.newcomers.hidden = newcomers.length === 0
      var sig = newcomers.map(function (one) { return [one.id, one.avatar, tools.name(one), one.away].join(':') }).join('|')
      if (shell.newcomersSig === sig) return
      shell.newcomersSig = sig
      while (shell.newcomersRow.firstChild) shell.newcomersRow.removeChild(shell.newcomersRow.firstChild)
      newcomers.forEach(function (one) {
        var chip = el('div', one.away ? 'newcomer-chip is-away' : 'newcomer-chip')
        chip.appendChild(tools.art(one.avatar, 'newcomer-avatar', ''))
        chip.appendChild(el('span', 'newcomer-name', tools.name(one)))
        shell.newcomersRow.appendChild(chip)
      })
    }

    // How many games each of the house has won tonight. Whoever has none isn't in it.
    function syncMedals(shell, medals) {
      shell.medals.hidden = medals.length === 0
      var sig = medals.map(function (one) { return [one.person, one.name, one.avatar, one.won].join(':') }).join('|')
      if (shell.medalsSig === sig) return
      shell.medalsSig = sig
      while (shell.medals.childNodes.length > 1) shell.medals.removeChild(shell.medals.lastChild)
      shell.medals.className = 'results-medals' + (medals.length > 5 ? ' is-many' : '')
      medals.forEach(function (one) {
        var node = el('div', 'results-medal')
        node.setAttribute('aria-label', tools.name(one) + ', ' + one.won + (one.won === 1 ? ' medal' : ' medals'))
        var disc = el('span', 'results-medal-disc')
        disc.style.borderColor = tools.color(one).hex
        disc.appendChild(tools.art(one.avatar, 'results-medal-face', ''))
        node.appendChild(disc)
        node.appendChild(el('span', 'results-medal-name', tools.name(one)))
        node.appendChild(el('span', 'results-medal-won', String(one.won)))
        shell.medals.appendChild(node)
      })
    }

    function syncWinner(shell, win, isOnSteps) {
      var winners = win.winners.slice(0, 4) // A whole team
      var sig = winners.map(function (one) { return one.id + ':' + one.avatar }).join('|')
      if (shell.winnersSig !== sig) {
        shell.winnersSig = sig
        while (shell.winners.firstChild) shell.winners.removeChild(shell.winners.firstChild)
        winners.forEach(function (one) {
          var disc = el('span', 'results-winner-disc')
          disc.style.borderColor = tools.color(one).hex
          disc.appendChild(tools.art(one.avatar, 'results-moment-avatar', tools.name(one)))
          shell.winners.appendChild(disc)
        })
      }
      shell.winners.hidden = winners.length === 0 || isOnSteps // There they're large already.
      if (shell.title.textContent !== win.title) shell.title.textContent = win.title
      shell.title.className = 'warm-title results-winner-title' + (win.title.length > 36 ? ' is-longest' : win.title.length > 18 ? ' is-long' : '')
      if (shell.reason.textContent !== win.reason) shell.reason.textContent = win.reason
      shell.reason.hidden = !win.reason
    }

    return {
      // `actions` are the page's buttons.
      mount: function (parent, actions) {
        while (parent.firstChild) parent.removeChild(parent.firstChild)
        var shell = {
          layout: el('div', 'results-layout'), main: el('section', 'results-main'), winners: el('div', 'results-winner-avatars'), winnersSig: '',
          title: el('h1', 'warm-title results-winner-title', 'Results'), reason: el('p', 'results-winner-reason', ''), note: el('p', 'results-note', ''),
          list: el('div', 'standings-list'), steps: el('div', 'standings-steps'), rest: el('div', 'standings-rest'), rows: {},
          newcomers: el('div', 'results-newcomers'), newcomersRow: el('div', 'results-newcomers-row'), newcomersSig: '',
          medals: el('div', 'results-medals'), medalsSig: '', qr: tools.qr()
        }
        var bar = el('div', 'results-winner-bar')
        var copy = el('div', 'results-winner-copy')
        copy.appendChild(shell.title)
        copy.appendChild(shell.reason)
        copy.appendChild(shell.note)
        bar.appendChild(shell.winners)
        bar.appendChild(copy)
        shell.list.appendChild(shell.steps)
        shell.list.appendChild(shell.rest)
        shell.newcomers.appendChild(el('div', 'results-newcomers-title', 'In for the next game'))
        shell.newcomers.appendChild(shell.newcomersRow)
        shell.medals.appendChild(el('span', 'results-medals-title', 'Tonight'))
        ;[bar, shell.list, shell.newcomers, shell.medals, actions].forEach(function (part) { shell.main.appendChild(part) })
        shell.layout.appendChild(shell.main)
        shell.layout.appendChild(shell.qr)
        parent.appendChild(shell.layout)
        return shell
      },
      // `win` is who won and why, and `state` what only the page knows: hasPoints, newcomers and hidesCode.
      sync: function (shell, view, win, state) {
        var standings = view.standings || []
        shell.main.setAttribute('aria-label', state.hasPoints ? 'Final scores' : 'Results')
        shell.qr.hidden = state.hidesCode
        if (!state.hidesCode) tools.updateQr(shell.qr, view)
        shell.layout.className = 'results-layout' + (state.hidesCode ? ' is-full' : '') + (win.hideList ? ' is-one-line' : '')
        var note = win.hideList ? '' : view.endMessage || ''
        if (shell.note.textContent !== note) shell.note.textContent = note
        shell.note.hidden = !note
        shell.list.hidden = Boolean(win.hideList)
        var steps = win.hideList ? 0 : stepsFor(standings, state.hasPoints && !win.noPlaces)
        syncStandings(shell, standings, steps, state.hasPoints, Boolean(win.noPlaces))
        syncWinner(shell, win, steps > 0)
        syncNewcomers(shell, state.newcomers)
        // One line for the two of them: whoever just came in is the news.
        syncMedals(shell, state.newcomers.length > 0 ? [] : view.medals || [])
      }
    }
  }

  root.HafaAfter = { create: create, stepsFor: stepsFor }
}(typeof window !== 'undefined' ? window : this))
