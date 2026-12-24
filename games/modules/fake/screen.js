/* The TV's part of Fake Answer. The TV's browser is old: var, function and no arrow functions.
 *
 * The whole game happens in one gap. The question has it, every answer drops into it, and a stamp says
 * what it was. A screen is drawn once and only its strip of players after that, so nothing hops twice. */
(function () {
  'use strict'
  var root
  var ctx
  var drawn
  var strip
  var stage
  var line // The one that turns into the last seconds.
  var ticker

  function find(view, id) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].id === id) return view.players[i]
    return null
  }

  // How big the letters can be. A long answer must fit where a short one looks good.
  function size(text) {
    var letters = text.length
    return letters <= 10 ? ' is-short' : letters <= 20 ? '' : ' is-long'
  }

  function later(node, step) {
    node.style.animationDelay = (step * 110) + 'ms'
    return node
  }

  // Nobody fell for it. Never the same words twice in a row, and never unkind.
  function niceTry(view, step) {
    var who = names(view, step.by)
    var lines = ['Nice try, ' + who + '!', 'What a story, ' + who + '!', who + ' made us smile', 'Too wild, ' + who + '!',
      'Good one, ' + who + '!', who + ' nearly had us']
    return lines[step.n % lines.length]
  }

  // The question with its gap: empty, or with an answer in it.
  function sentence(view, answer, stamp, isNew) {
    var parts = view.question.split('___')
    // Smaller while the answers are shown: a long one would push the faces off the screen.
    var box = ctx.el('h1', view.step ? 'fake-question is-shown' : 'fake-question')
    box.appendChild(document.createTextNode(parts[0]))
    var gap = ctx.el('span', answer ? 'fake-slip' + size(answer) : 'fake-gap', answer || '')
    if (!answer) {
      gap.setAttribute('role', 'img')
      gap.setAttribute('aria-label', 'blank')
    }
    if (stamp) {
      gap.className += isNew ? ' is-new' : ' is-stamped'
      gap.appendChild(ctx.el('span', stamp === 'REAL' ? 'fake-stamp is-real' : 'fake-stamp', stamp))
    }
    // What follows the gap without a space stays with it: a full stop never starts a line.
    var tail = parts[1].match(/^[^\s]*/)[0]
    var keep = ctx.el('span', 'fake-keep')
    keep.appendChild(gap)
    keep.appendChild(document.createTextNode(tail))
    box.appendChild(keep)
    box.appendChild(document.createTextNode(parts[1].slice(tail.length)))
    return box
  }

  function face(view, id, className, step) {
    var player = find(view, id)
    var box = later(ctx.el('div', 'fake-face' + (className ? ' ' + className : '')), step || 0)
    if (!player) return box
    box.appendChild(ctx.art(player.avatar))
    box.appendChild(ctx.el('span', 'fake-name', ctx.name(player)))
    return box
  }

  function faces(view, ids, className) {
    var row = ctx.el('div', 'fake-faces')
    for (var i = 0; i < ids.length; i++) row.appendChild(face(view, ids[i], className, i))
    return row
  }

  // `gone` is how many of them have left. They still count, and nobody says who they were.
  function names(view, ids, gone) {
    var list = []
    for (var i = 0; i < ids.length; i++) if (find(view, ids[i])) list.push(ctx.name(find(view, ids[i])))
    if (gone) list.push(gone > 1 ? gone + ' people who left' : list.length ? 'somebody who left' : 'Somebody who left')
    return list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]
  }

  function people(n) { return n === 1 ? '1 person' : n + ' people' }

  // The biggest faces that fit beside each other, in vw: 90 on a safe screen, 76.5 with the code to join on it.
  function isCrowded(writers, fooled) { return writers * 16.8 + fooled * 10.4 > 76 }

  var draw = {
    write: function (view) {
      line = ctx.el('p', view.double ? 'fake-line is-gold' : 'fake-line',
        view.double ? 'Last question: double points!' : 'Make up an answer. Fool everyone!')
      root.appendChild(line)
      var middle = ctx.el('div', 'fake-middle')
      middle.appendChild(sentence(view))
      root.appendChild(middle)
    },

    choose: function (view) {
      var top = ctx.el('div', 'fake-top')
      top.appendChild(sentence(view))
      root.appendChild(top)
      var n = view.cards.length
      var list = ctx.el('div', 'fake-cards ' + (n <= 4 ? 'is-two' : n <= 6 ? 'is-six' : 'is-nine'))
      // All in the size of the longest, so that none stands out.
      var longest = ''
      for (var c = 0; c < n; c++) if (!view.cards[c].hidden && view.cards[c].text.length > longest.length) longest = view.cards[c].text
      for (var i = 0; i < n; i++) {
        var card = view.cards[i]
        var slip = later(ctx.el('div', card.hidden ? 'fake-card is-hidden' : 'fake-card' + size(longest)), i)
        // The phones have the same numbers, for whoever can't read the words yet.
        slip.appendChild(ctx.el('span', 'fake-number', String(i + 1)))
        slip.appendChild(ctx.el('span', 'fake-text', card.hidden ? 'Taken away' : card.text))
        list.appendChild(slip)
      }
      root.appendChild(list)
      line = ctx.el('p', 'fake-line', 'One of these is real. Which one?')
      root.appendChild(line)
    },

    show: function (view) {
      var step = view.step
      var fell = step.fell.length + (step.gone || 0)
      var middle = ctx.el('div', 'fake-middle')
      if (step.beat === 'drum') middle.className += ' is-drum'
      var below = ctx.el('div', step.beat === 'real' ? 'fake-below is-real' : 'fake-below')
      middle.appendChild(sentence(view, step.text, step.beat === 'writer' ? 'FAKE' : step.beat === 'real' ? 'REAL' : '', fell === 0 || step.beat === 'real'))
      if (step.beat === 'fell') {
        below.appendChild(ctx.el('p', 'fake-line is-big', (fell > 3 ? people(fell) : names(view, step.fell, step.gone)) +
          (fell === 1 ? ' believes it…' : ' believe it…')))
        below.appendChild(faces(view, step.fell))
      } else if (step.beat === 'writer') {
        if (fell === 0) below.className += ' is-quiet'
        var words = step.ours ? 'We made that one up!'
          : step.by.length === 0 ? 'Written by somebody who has left'
          : fell === 0 ? niceTry(view, step)
          : names(view, step.by) + ' fooled ' + people(fell) + '!'
        below.appendChild(ctx.el('p', 'fake-line is-big', words))
        var row = faces(view, step.by, 'is-writer')
        if (fell > 0) {
          for (var w = 0; w < row.childNodes.length; w++) {
            row.childNodes[w].insertBefore(ctx.el('span', 'fake-gain', '+' + fell * (view.double ? 2 : 1)), row.childNodes[w].firstChild)
          }
        }
        if (isCrowded(step.ours ? 1 : step.by.length, step.fell.length)) row.className += ' is-crowded'
        for (var i = 0; i < step.fell.length && !step.ours; i++) row.appendChild(face(view, step.fell[i], 'is-fooled', i + 2))
        if (step.ours) {
          var us = ctx.el('div', 'fake-face is-writer')
          us.appendChild(ctx.art('icon.svg'))
          row.appendChild(us)
          for (var j = 0; j < step.fell.length; j++) row.appendChild(face(view, step.fell[j], 'is-fooled', j + 2))
        }
        below.appendChild(row)
      } else if (step.beat === 'drum') {
        below.appendChild(ctx.el('p', 'fake-line is-drum', 'And the real answer is…'))
      } else {
        below.appendChild(ctx.el('p', 'fake-line is-big', !step.counts ? 'No points this time'
          : fell === 0 ? 'Nobody found it!' : (fell > 3 ? people(fell) : names(view, step.fell, step.gone)) + ' found it!'))
        if (step.fell.length > 0) below.appendChild(faces(view, step.fell))
      }
      root.appendChild(middle)
      root.appendChild(below)
    },

    board: function (view) {
      var players = view.players.slice().sort(function (a, b) { return b.score - a.score })
      var best = players.length > 0 ? players[0].score : 0
      var first = []
      for (var i = 0; i < players.length; i++) if (players[i].score === best) first.push(players[i].id)
      root.appendChild(ctx.el('p', 'fake-line is-big', best === 0 ? 'Nobody has a point yet'
        : first.length > 3 ? 'It’s very close!' : names(view, first) + (first.length === 1 ? ' is ahead!' : ' are ahead!')))
      var chart = ctx.el('div', 'fake-board')
      for (var p = 0; p < players.length; p++) {
        var player = players[p]
        var column = ctx.el('div', 'fake-column')
        var gain = view.gains[player.id] || 0
        column.appendChild(ctx.el('span', 'fake-gain', gain > 0 ? '+' + gain : ''))
        column.appendChild(ctx.art(player.avatar))
        var bar = later(ctx.el('div', 'fake-bar'), p)
        bar.style.height = (5.5 + (best > 0 ? player.score / best : 0) * 24) + 'vh'
        bar.appendChild(ctx.el('span', 'fake-score', String(player.score)))
        column.appendChild(bar)
        column.appendChild(ctx.el('span', 'fake-name', ctx.name(player)))
        chart.appendChild(column)
      }
      root.appendChild(chart)
      root.appendChild(ctx.el('p', view.nextDouble ? 'fake-line is-gold' : 'fake-line',
        view.nextDouble ? 'Next: the last question. Double points!' : 'Next question coming up'))
    }
  }

  // Everything the screen is drawn from, but who's done and who's here.
  function keyOf(view) {
    return JSON.stringify([view.stageNumber, view.phase, view.cards, view.step])
  }

  // The last ten seconds, in the place of the line that says what to do.
  function lastSeconds(endsAt) {
    var left = Math.ceil((endsAt - Date.now()) / 1000)
    if (left <= 10) {
      line.className = 'fake-line is-gold'
      line.textContent = left > 0 ? 'Hurry! ' + left : 'Time’s up!'
    }
    if (left > 0) ticker = setTimeout(function () { lastSeconds(endsAt) }, 100)
  }

  function update(view) {
    var key = keyOf(view)
    if (key !== drawn) {
      drawn = key
      strip = null
      clearTimeout(ticker)
      // When a card is taken away the others stay where they are and don't drop in again.
      root.classList.toggle('is-still', view.phase === 'choose' && stage === view.stageNumber)
      stage = view.stageNumber
      while (root.firstChild) root.removeChild(root.firstChild)
      draw[view.phase](view)
    }
    // While the answers are shown there is one thing to look at, and the strip comes back with the points.
    if (view.phase === 'board' || (view.step && view.step.beat !== 'real')) return
    var fresh = ctx.strip({ done: view.done || [], points: (view.step && view.step.gains) || {} })
    if (strip) root.replaceChild(fresh, strip)
    else root.appendChild(fresh)
    strip = fresh
    clearTimeout(ticker)
    if (view.durationMs) lastSeconds(Date.now() + view.timeLeftMs)
  }

  HafaGames.add('fake', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawn = null
      strip = null
      stage = null
    },
    update: update,
    unmount: function () { clearTimeout(ticker) }
  })
}())
