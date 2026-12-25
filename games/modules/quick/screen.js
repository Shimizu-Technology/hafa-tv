/* Quick Hands on the TV (old-browser-safe ES5: var, function, no arrow functions or template strings).
 *
 * Calls each challenge big with a moving picture and 1-2 words, ticks off finishers on the strip,
 * and shows a crisp 2-second speed board after every job (with a small "Computer" tag on rivals). */
(function () {
  'use strict'

  var SLOT_COLORS = ['#C72646', '#1294F0', '#B58E00', '#7149F5', '#007C70', '#F0489A', '#1FA65E', '#AD6306']
  var SLOT_PATTERNS = ['dots', 'waves', 'stripes', 'diamonds', 'chevrons', 'rings', 'grid', 'bars']
  var ARROWS = { up: '↑', down: '↓', left: '←', right: '→' }

  var root
  var ctx
  var drawn
  var strip
  var ticker
  var clockEl
  var lastBeep

  function findPlayer(view, id) {
    for (var i = 0; i < view.players.length; i++) {
      if (view.players[i].id === id) return view.players[i]
    }
    return null
  }

  function fmtSec(ms) {
    return ms === null || ms === undefined ? '—' : (ms / 1000).toFixed(1) + ' s'
  }

  function swatch(slot) {
    var idx = ((slot || 0) % 8 + 8) % 8
    var dot = ctx.el('span', 'quick-tv-swatch pat-' + SLOT_PATTERNS[idx])
    dot.style.backgroundColor = SLOT_COLORS[idx]
    return dot
  }

  function rivalBadges(rivals) {
    var row = ctx.el('div', 'quick-tv-rivals')
    for (var i = 0; i < rivals.length; i++) {
      var r = rivals[i]
      var chip = ctx.el('div', 'quick-tv-rival')
      chip.appendChild(swatch(r.colorSlot))
      chip.appendChild(ctx.el('span', 'quick-tv-rival-name', r.name))
      chip.appendChild(ctx.el('span', 'quick-tv-bot-tag', 'Computer'))
      row.appendChild(chip)
    }
    return row
  }

  // Animated centerpiece picture for the TV callout, tailored to the challenge kind.
  function buildVisual(ch) {
    var stage = ctx.el('div', 'quick-tv-visual vis-' + ch.id)
    var main = ctx.art(ch.art, ch.shout)
    main.className = 'quick-tv-art'

    if (ch.id === 'dont-touch') {
      stage.appendChild(main)
      stage.appendChild(ctx.el('span', 'quick-tv-stop', 'NO!'))
      stage.appendChild(ctx.el('span', 'quick-tv-zzz', 'Zzz'))
      return stage
    }
    if (ch.id === 'swipe-direction') {
      stage.appendChild(main)
      stage.appendChild(ctx.el('span', 'quick-tv-arrow', ARROWS[ch.dir] || '→'))
      return stage
    }
    if (ch.id === 'drag-sea') {
      stage.appendChild(main)
      stage.appendChild(ctx.el('span', 'quick-tv-arrow', ch.dir === 'left' ? '←' : '→'))
      stage.appendChild(ctx.el('span', 'quick-tv-sea', '≈≈'))
      return stage
    }
    if (ch.id === 'pop-bubbles') {
      for (var b = 0; b < 3; b++) {
        var orb = ctx.el('div', 'quick-tv-bubble b-' + b)
        orb.appendChild(ctx.art(ch.art, ''))
        stage.appendChild(orb)
      }
      return stage
    }
    if (ch.id === 'wave-ring' || ch.id === 'stop-meter') {
      stage.appendChild(ctx.el('div', 'quick-tv-ring'))
      stage.appendChild(main)
      return stage
    }
    if (ch.id === 'match-shadow') {
      main.className = 'quick-tv-art is-shadow'
      stage.appendChild(main)
      stage.appendChild(ctx.el('span', 'quick-tv-q', '?'))
      return stage
    }
    if (ch.other) {
      var side = ctx.art(ch.other, '')
      side.className = 'quick-tv-art-side'
      stage.appendChild(side)
    }
    stage.appendChild(main)
    return stage
  }

  function startClock(endsAt) {
    clearTimeout(ticker)
    lastBeep = null
    function tick() {
      var left = Math.ceil((endsAt - Date.now()) / 1000)
      if (left < 0) left = 0
      if (clockEl) {
        clockEl.textContent = String(left)
        clockEl.className = left <= 2 ? 'quick-tv-clock is-urgent' : 'quick-tv-clock'
      }
      if (left <= 3 && left > 0 && left !== lastBeep) {
        lastBeep = left
        if (ctx.sound) ctx.sound('tick')
      }
      if (left > 0) ticker = setTimeout(tick, 100)
    }
    tick()
  }

  var draw = {
    ready: function (view) {
      var box = ctx.el('div', 'quick-tv-ready')
      var icon = ctx.art('icon.svg', 'Quick Hands')
      icon.className = 'quick-tv-icon'
      box.appendChild(icon)
      box.appendChild(ctx.el('h1', 'quick-tv-title', 'Get ready!'))
      box.appendChild(ctx.el('p', 'quick-tv-sub', view.total + ' quick jobs · Eyes up, thumbs ready!'))
      if (view.rivals && view.rivals.length > 0) box.appendChild(rivalBadges(view.rivals))
      root.appendChild(box)
    },

    play: function (view) {
      if (ctx.sound) ctx.sound('go')
      if (view.double) {
        root.appendChild(ctx.el('p', 'quick-tv-banner is-gold', 'LAST CHALLENGE · DOUBLE POINTS!'))
      }
      var hero = ctx.el('div', 'quick-tv-hero')
      hero.appendChild(buildVisual(view.challenge))
      var call = ctx.el('div', 'quick-tv-call')
      call.appendChild(ctx.el('h1', 'quick-tv-shout', view.challenge.shout))
      clockEl = ctx.el('div', 'quick-tv-clock', String(Math.ceil((view.durationMs || 5000) / 1000)))
      call.appendChild(clockEl)
      hero.appendChild(call)
      root.appendChild(hero)
      if (view.rivals && view.rivals.length > 0) root.appendChild(rivalBadges(view.rivals))
    },

    reveal: function (view) {
      var rows = view.results || []
      var fastest = null
      var anyStreak = false
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].ok && !fastest) fastest = rows[i]
        if (rows[i].ok && rows[i].streak > 0 && rows[i].streak % 3 === 0) anyStreak = true
      }
      if (ctx.sound) {
        if (!fastest) ctx.sound('oops')
        else if (view.double || anyStreak) ctx.sound('gold')
        else ctx.sound('good')
      }

      var headline = 'Too fast for everyone!'
      if (fastest) {
        var who = fastest.rival ? fastest.name + ' (Computer)' : (findPlayer(view, fastest.id) ? ctx.name(findPlayer(view, fastest.id)) : 'Player')
        headline = view.challenge && view.challenge.id === 'dont-touch'
          ? who + ' kept hands off!'
          : who + ' did it in ' + fmtSec(fastest.ms) + '!'
      }
      root.appendChild(ctx.el('h1', 'quick-tv-headline', headline))

      var board = ctx.el('div', rows.length > 5 ? 'quick-tv-board is-many' : 'quick-tv-board')
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r]
        var p = row.rival ? null : findPlayer(view, row.id)
        var card = ctx.el('div', row.ok ? (r === 0 ? 'quick-tv-row is-first' : 'quick-tv-row is-ok') : 'quick-tv-row is-miss')
        card.appendChild(swatch(row.colorSlot))
        if (p) {
          var av = ctx.art(p.avatar, '')
          av.className = 'quick-tv-avatar'
          card.appendChild(av)
        }
        var label = ctx.el('div', 'quick-tv-who')
        label.appendChild(ctx.el('span', 'quick-tv-name', row.rival ? row.name : (p ? ctx.name(p) : 'Player')))
        if (row.rival) label.appendChild(ctx.el('span', 'quick-tv-bot-tag', 'Computer'))
        card.appendChild(label)

        var timeText = !row.ok ? 'Missed' : (view.challenge && view.challenge.id === 'dont-touch' ? 'Safe' : fmtSec(row.ms))
        card.appendChild(ctx.el('span', 'quick-tv-time', timeText))
        card.appendChild(ctx.el('span', 'quick-tv-pts', row.pts > 0 ? '+' + row.pts : ''))
        if (row.ok && row.streak >= 3) {
          card.appendChild(ctx.el('span', 'quick-tv-streak', row.streak + '×'))
        }
        board.appendChild(card)
      }
      root.appendChild(board)

      if (view.nextDouble) {
        root.appendChild(ctx.el('p', 'quick-tv-banner is-gold', 'Next: the last challenge — DOUBLE POINTS!'))
      }
    }
  }

  function update(view) {
    if (!view || !root) return
    var key = String(view.stageNumber) + ':' + String(view.phase)
    if (key !== drawn) {
      drawn = key
      strip = null
      clockEl = null
      clearTimeout(ticker)
      while (root.firstChild) root.removeChild(root.firstChild)
      if (draw[view.phase]) draw[view.phase](view)
      if (view.phase === 'play' && view.timeLeftMs) {
        startClock(Date.now() + Math.min(view.timeLeftMs, view.durationMs || view.timeLeftMs))
      }
    }
    if (view.phase === 'play' || view.phase === 'reveal') {
      var fresh = ctx.strip({ done: view.done || [], points: view.gains || {} })
      if (strip) root.replaceChild(fresh, strip)
      else root.appendChild(fresh)
      strip = fresh
    }
  }

  HafaGames.add('quick', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawn = null
      strip = null
      clockEl = null
    },
    update: update,
    unmount: function () {
      clearTimeout(ticker)
      root = null
    }
  })
}())
