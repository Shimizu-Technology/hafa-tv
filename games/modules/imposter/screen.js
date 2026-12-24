/* The TV's part of Imposter. The TV's browser is old: var, function and no arrow functions.
 *
 * `draws` run once for each stage and `refresh` with every view, so nothing starts moving again
 * because somebody tapped. One thing to look at, and few words: the people do the talking. */
(function () {
  'use strict'
  var root
  var ctx
  var view
  var drawnStage
  var drawnFor
  var parts
  var timer = null

  function add(to, element, className, text) {
    var node = ctx.el(element, className, text)
    to.appendChild(node)
    return node
  }

  function empty(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function playerOf(id) {
    for (var i = 0; i < view.players.length; i++) if (view.players[i].id === id) return view.players[i]
    return null
  }

  function nameOf(id) {
    var player = playerOf(id)
    return player ? ctx.name(player) : 'Someone'
  }

  function face(to, className, id, masked) {
    var wrap = add(to, 'div', 'imp-face ' + className)
    var player = playerOf(id)
    if (player) wrap.appendChild(ctx.art(player.avatar))
    if (masked) {
      var mask = ctx.art('mask.svg')
      mask.className += ' imp-mask'
      wrap.appendChild(mask)
    }
    return wrap
  }

  function setClass(node, name, on) {
    var base = node.className.replace(' ' + name, '')
    node.className = on ? base + ' ' + name : base
  }

  function has(list, id) {
    return list.indexOf(id) !== -1
  }

  /* A long name gets smaller letters, so it stays whole. */
  function fit(node) {
    for (var size = 1.9; size > 1.25 && node.scrollWidth > node.clientWidth; size -= 0.1) node.style.fontSize = size + 'vw'
  }

  /* Everyone as a big animal with a name, for the vote and the count. */
  function crowd(to, ids) {
    var box = add(to, 'div', 'imp-crowd is-of-' + ids.length + (ids.length > 4 ? ' is-many' : ''))
    var cards = {}
    for (var i = 0; i < ids.length; i++) {
      var card = add(box, 'div', 'imp-person')
      face(card, 'is-person', ids[i], false)
      fit(add(card, 'div', 'imp-name', nameOf(ids[i])))
      cards[ids[i]] = card
    }
    return cards
  }

  function wordFrom(to) {
    var from = add(to, 'div', 'imp-from')
    add(from, 'span', 'imp-from-label', 'The word is from')
    add(from, 'span', 'imp-from-group', view.group)
  }

  var draws = {
    /* Four phones light up: three have the word and one hasn't. */
    look: function (box) {
      add(box, 'h1', 'imp-title', view.first ? 'One of you doesn\u2019t know the word.' : 'A new word! Look at your phone.')
      var phones = add(box, 'div', 'imp-phones')
      for (var i = 0; i < 4; i++) {
        var phone = add(phones, 'div', 'imp-phone is-' + (i + 1))
        add(phone, 'span', i === 2 ? 'imp-lit is-odd' : 'imp-lit', i === 2 ? '?' : '\u2713')
      }
      wordFrom(box)
      parts.strip = add(root, 'div', 'imp-strip')
    },

    clue: function (box) {
      wordFrom(box)
      face(box, 'is-big is-in', view.at, false)
      add(box, 'h1', 'imp-title', nameOf(view.at) + (view.lap > 1 ? ', one more clue!' : ', give a one-word clue!'))
      var row = add(root, 'div', 'imp-order')
      var at = view.ids.indexOf(view.at)
      for (var i = 0; i < view.ids.length; i++) {
        var item = add(row, 'div', 'imp-turn' + (i === at ? ' is-at' : i < at ? ' is-done' : ''))
        face(item, 'is-small', view.ids[i], false)
        if (view.laps > 1) {
          var said = view.lap - 1 + (i < at ? 1 : 0)
          var dots = add(item, 'div', 'imp-dots')
          for (var lap = 0; lap < view.laps; lap++) add(dots, 'span', lap < said ? 'imp-dot is-on' : 'imp-dot')
        }
      }
    },

    talk: function (box) {
      wordFrom(box)
      add(box, 'h1', 'imp-title', 'Talk! Who doesn\u2019t know the word?')
      parts.ask = add(box, 'div', 'imp-ask')
      parts.shown = -1
      parts.count = add(root, 'div', 'imp-count')
      timer = setInterval(tick, 250)
    },

    vote: function (box) {
      add(box, 'h1', 'imp-title', 'Who is the imposter? Vote!')
      parts.cards = crowd(box, view.ids)
      for (var id in parts.cards) add(parts.cards[id], 'div', 'imp-voted', '\u2713')
      parts.count = add(root, 'div', 'imp-count')
      timer = setInterval(tick, 250)
    },

    count: function (box) {
      add(box, 'h1', 'imp-title is-late', mostVotes())
      var ids = []
      for (var i = 0; i < view.votes.length; i++) ids.push(view.votes[i].id)
      var cards = crowd(box, ids)
      for (var j = 0; j < view.votes.length; j++) {
        var vote = view.votes[j]
        var pips = add(cards[vote.id], 'div', 'imp-pips')
        for (var n = 0; n < vote.n; n++) add(pips, 'span', 'imp-pip is-' + (n + 1))
        if (vote.id === view.accused) setClass(cards[vote.id], 'is-accused', true)
      }
    },

    reveal: function (box) {
      add(box, 'p', 'imp-first', view.caught ? 'You chose ' + nameOf(view.accused) + '\u2026'
        : view.accused ? 'It isn\u2019t ' + nameOf(view.accused) + '!' : 'Nobody was caught\u2026')
      var second = add(box, 'div', 'imp-second')
      face(second, 'is-big', view.imposter, true)
      add(second, 'h1', 'imp-title is-gold', view.caught ? nameOf(view.imposter) + ' is the imposter!' : 'It was ' + nameOf(view.imposter) + '!')
    },

    guess: function (box) {
      var line = add(box, 'div', 'imp-line')
      face(line, 'is-middle', view.imposter, true)
      add(line, 'h1', 'imp-title', nameOf(view.imposter) + ', which word was it?')
      var words = add(box, 'div', view.words.length > 8 ? 'imp-words' : 'imp-words is-short')
      for (var i = 0; i < view.words.length; i++) add(words, 'div', 'imp-word', view.words[i])
      add(box, 'p', 'imp-sub', 'Everyone else: don\u2019t say it!')
    },

    result: function (box) {
      add(box, 'p', 'imp-sub', 'The word was')
      add(box, 'h1', 'imp-big', view.word)
      add(box, 'p', 'imp-why', why())
      add(root, 'div', 'imp-strip').appendChild(ctx.strip({ points: view.gained }))
    },

    dropped: function (box) {
      add(box, 'h1', 'imp-title', view.why === 'imposter' ? 'The imposter had to go.' : 'Not enough players for this word.')
      add(box, 'p', 'imp-sub', 'The word was ' + view.word + '. No points.')
    },

    wait: function (box) {
      add(box, 'h1', 'imp-title', 'Waiting for ' + view.missing + ' more')
      add(box, 'p', 'imp-sub', 'Imposter needs 3 players.')
      parts.strip = add(root, 'div', 'imp-strip')
    }
  }

  function mostVotes() {
    var any = false
    for (var i = 0; i < view.votes.length; i++) if (view.votes[i].n > 0) any = true
    if (view.accused) return 'Most votes: ' + nameOf(view.accused)
    if (!view.level) return 'The one with the most votes has left.'
    return any ? 'It\u2019s a tie!' : 'Nobody voted!'
  }

  function why() {
    /* The imposter may have left by now. */
    if (!view.imposter) return view.caught ? 'You caught the imposter!' : 'The imposter got away!'
    var who = nameOf(view.imposter)
    if (!view.caught) return who + ' got away!'
    if (view.named === view.word) return 'You caught ' + who + ', but ' + who + ' named it!'
    return view.named ? 'You caught ' + who + '. The guess was ' + view.named + '.' : 'You caught ' + who + '!'
  }

  /* Who's ready or has voted, and the last seconds out loud. */
  function tick() {
    var left = parts.until - new Date().getTime()
    var seconds = Math.max(1, Math.ceil(left / 1000))
    var talking = view.stage === 'talk'
    var last = left <= (talking ? 10000 : 5000)
    var text = talking ? view.ready + ' of ' + view.need + ' ready to vote' : view.done.length + ' of ' + view.ids.length + ' voted'
    if (last) text = (talking ? 'Vote in ' : 'Last chance: ') + seconds
    if (parts.count.textContent !== text) parts.count.textContent = text
    setClass(parts.count, 'is-last', last)
    if (talking) ask(left)
  }

  /* One question after another, each for the same time. */
  function ask(left) {
    if (!view.lines.length) return
    var share = 1 - Math.max(0, Math.min(1, left / view.durationMs))
    var turn = Math.min(view.lines.length - 1, Math.floor(share * view.lines.length))
    var line = view.lines[turn]
    if (line.id + line.text === parts.shown) return
    parts.shown = line.id + line.text
    empty(parts.ask)
    var bubble = add(parts.ask, 'div', 'imp-bubble is-in')
    face(bubble, 'is-middle', line.id, false)
    add(bubble, 'p', 'imp-question', nameOf(line.id) + ', ' + line.text)
  }

  function refresh() {
    if (view.stage === 'look' || view.stage === 'wait') {
      empty(parts.strip)
      parts.strip.appendChild(ctx.strip({ done: view.done || [] }))
    }
    parts.until = new Date().getTime() + view.timeLeftMs
    if (view.stage === 'talk') tick()
    if (view.stage === 'vote') {
      tick()
      for (var id in parts.cards) setClass(parts.cards[id], 'has-voted', has(view.done, id))
    }
  }

  function stop() {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  HafaGames.add('imposter', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawnStage = null
    },
    update: function (next) {
      view = next
      /* Somebody who left is taken off the screen, too. */
      var who = (view.ids || []).join()
      if (view.stageNumber !== drawnStage || who !== drawnFor) {
        stop()
        empty(root)
        parts = {}
        draws[view.stage](add(root, 'div', 'imp-stage is-' + view.stage))
      }
      drawnStage = view.stageNumber
      drawnFor = who
      refresh()
    },
    unmount: stop
  })
}())
