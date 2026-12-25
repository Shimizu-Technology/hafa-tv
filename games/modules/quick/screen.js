/* Quick Hands on the TV (old-browser-safe ES5: var, function, no arrow functions or template strings).
 *
 * - Preloads upcoming jobs' art in `ready` and `reveal`, with clear stand-ins if a picture isn't ready.
 * - Shows a looping transform-only moving illustration for every one of the 22 jobs (still under reduced motion).
 * - Counts down the normal time (e.g. 5 s) cleanly while any Little player's extra time runs on quietly.
 * - Shows live "done" badges next to the picture AND ticks on the strip as players finish. */
(function () {
  'use strict'

  var SLOT_COLORS = ['#C72646', '#1294F0', '#B58E00', '#7149F5', '#007C70', '#F0489A', '#1FA65E', '#AD6306']
  var SLOT_PATTERNS = ['dots', 'waves', 'stripes', 'diamonds', 'chevrons', 'rings', 'grid', 'bars']
  var ARROWS = { up: '↑', down: '↓', left: '←', right: '→' }

  var root
  var ctx
  var drawn
  var strip
  var doneBox
  var prevDoneCount
  var ticker
  var clockEl
  var meterFill
  var lastBeep
  var artCache = {}

  function findPlayer(view, id) {
    for (var i = 0; i < view.players.length; i++) {
      if (view.players[i].id === id) return view.players[i]
    }
    return null
  }

  function fmtSec(ms) {
    return ms === null || ms === undefined ? '—' : (ms / 1000).toFixed(1) + ' s'
  }

  function prettyName(key) {
    return String(key || '').replace(/\.svg$/, '').replace(/-/g, ' ')
  }

  function preloadKeys(keys) {
    if (!keys || !keys.length || typeof Image === 'undefined') return
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i]
      if (!key || artCache[key]) continue
      try {
        var sample = ctx.art(key, '')
        if (!sample || !sample.src) continue
        var img = new Image()
        artCache[key] = { img: img, ok: false }
        ;(function (k, im) {
          im.onload = function () { artCache[k].ok = true }
          im.src = sample.src
          if (im.complete && im.naturalWidth > 0) artCache[k].ok = true
        }(key, img))
      } catch (_) {}
    }
  }

  // TV art element with a clean stand-in badge if the SVG is still arriving or unavailable.
  function makeArt(key, alt, className, standIn) {
    var box = ctx.el('span', 'quick-tv-art-box' + (className ? ' ' + className : ''))
    var fallback = ctx.el('span', 'quick-tv-art-fallback', standIn || prettyName(key))
    fallback.setAttribute('aria-hidden', 'true')
    var img = ctx.art(key, alt || '')
    img.className = 'quick-tv-art-img'
    var hit = artCache[key]
    var ready = Boolean((hit && hit.ok) || (img.complete && img.naturalWidth > 0) || typeof Image === 'undefined')
    if (ready) {
      box.className += ' is-loaded'
    } else {
      box.className += ' is-loading'
      img.addEventListener('load', function () {
        box.className = 'quick-tv-art-box' + (className ? ' ' + className : '') + ' is-loaded'
      })
      img.addEventListener('error', function () {
        box.className = 'quick-tv-art-box' + (className ? ' ' + className : '') + ' is-broken'
      })
    }
    box.appendChild(fallback)
    box.appendChild(img)
    return box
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

  // Bespoke looping transform-only moving illustration for each of the 22 challenges.
  // Every animation freezes cleanly to a clear still pose under prefers-reduced-motion.
  function buildVisual(ch) {
    var id = ch.id
    var stage = ctx.el('div', 'quick-tv-visual vis-' + id)

    if (id === 'odd-one') {
      var grid = ctx.el('div', 'quick-tv-mini-grid')
      for (var i = 0; i < 4; i++) {
        var cell = ctx.el('div', i === 1 ? 'quick-tv-mini-cell is-odd' : 'quick-tv-mini-cell')
        cell.appendChild(makeArt(i === 1 ? ch.art : (ch.other || ch.art), '', 'quick-tv-mini-art'))
        grid.appendChild(cell)
      }
      stage.appendChild(grid)
      return stage
    }

    if (id === 'swipe-fly') {
      stage.appendChild(makeArt(ch.other || 'mango', '', 'quick-tv-art-base'))
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-fly'))
      stage.appendChild(ctx.el('span', 'quick-tv-arrow is-swoosh', '→'))
      return stage
    }

    if (id === 'fill-coconut') {
      var cup = ctx.el('div', 'quick-tv-cup')
      cup.appendChild(ctx.el('div', 'quick-tv-cup-fill'))
      var band = ctx.el('div', 'quick-tv-cup-band')
      band.appendChild(ctx.el('span', 'quick-tv-cup-check', '✓'))
      cup.appendChild(band)
      cup.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-cup-art'))
      stage.appendChild(cup)
      return stage
    }

    if (id === 'pop-bubbles') {
      for (var b = 0; b < 3; b++) {
        var orb = ctx.el('div', 'quick-tv-bubble b-' + b)
        orb.appendChild(makeArt(ch.art, '', 'quick-tv-bubble-art'))
        stage.appendChild(orb)
      }
      return stage
    }

    if (id === 'connect-pair') {
      var pair = ctx.el('div', 'quick-tv-pair')
      pair.appendChild(makeArt(ch.art, '', 'quick-tv-pair-a'))
      pair.appendChild(ctx.el('span', 'quick-tv-pair-link', '—'))
      pair.appendChild(makeArt(ch.art, '', 'quick-tv-pair-b'))
      stage.appendChild(pair)
      return stage
    }

    if (id === 'wave-ring') {
      stage.appendChild(ctx.el('div', 'quick-tv-ring'))
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-glide'))
      return stage
    }

    if (id === 'put-hat') {
      // Neutral mystery head silhouette + dropping hat so TV never shows the wrong animal or leaks the target.
      var head = ctx.el('div', 'quick-tv-mystery-head', '?')
      stage.appendChild(head)
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-drop'))
      return stage
    }

    if (id === 'count-tap') {
      // Never show a countable row of 3 things (phone asks 2-5): show one icon + mystery "×?" badge.
      var cwrap = ctx.el('div', 'quick-tv-count-row')
      cwrap.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-count-hero'))
      cwrap.appendChild(ctx.el('span', 'quick-tv-count-q', '×?'))
      stage.appendChild(cwrap)
      return stage
    }

    if (id === 'follow-shell') {
      var srow = ctx.el('div', 'quick-tv-shell-row')
      var s0 = ctx.el('div', 'quick-tv-shell s-0')
      s0.appendChild(makeArt(ch.art, '', 'quick-tv-shell-art'))
      var s1 = ctx.el('div', 'quick-tv-shell s-1')
      s1.appendChild(makeArt(ch.other || 'star', '', 'quick-tv-shell-prize'))
      s1.appendChild(makeArt(ch.art, '', 'quick-tv-shell-art is-lift'))
      var s2 = ctx.el('div', 'quick-tv-shell s-2')
      s2.appendChild(makeArt(ch.art, '', 'quick-tv-shell-art'))
      srow.appendChild(s0)
      srow.appendChild(s1)
      srow.appendChild(s2)
      stage.appendChild(srow)
      return stage
    }

    if (id === 'drag-sea') {
      var isLeft = ch.dir === 'left'
      stage.className += isLeft ? ' is-sea-left' : ' is-sea-right'
      var sea = ctx.el('div', 'quick-tv-sea-band')
      sea.appendChild(ctx.el('span', 'quick-tv-sea-waves', '≈≈'))
      stage.appendChild(sea)
      stage.appendChild(makeArt(ch.art, ch.shout, isLeft ? 'quick-tv-art-sea-left' : 'quick-tv-art-sea-right'))
      stage.appendChild(ctx.el('span', 'quick-tv-arrow', isLeft ? '←' : '→'))
      return stage
    }

    if (id === 'dont-touch') {
      var btn = ctx.el('div', 'quick-tv-dont-circle')
      btn.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-dont-art'))
      stage.appendChild(btn)
      stage.appendChild(ctx.el('span', 'quick-tv-stop', 'NO!'))
      stage.appendChild(ctx.el('span', 'quick-tv-zzz', 'Zzz'))
      return stage
    }

    if (id === 'trace-path') {
      var pts = [[22, 72], [38, 28], [64, 72], [78, 28]]
      for (var p = 0; p < pts.length; p++) {
        var node = ctx.el('span', 'quick-tv-trace-node n-' + p, String(p + 1))
        node.style.left = pts[p][0] + '%'
        node.style.top = pts[p][1] + '%'
        stage.appendChild(node)
      }
      stage.appendChild(ctx.el('span', 'quick-tv-trace-runner'))
      return stage
    }

    if (id === 'size-order') {
      var zrow = ctx.el('div', 'quick-tv-size-row')
      zrow.appendChild(makeArt(ch.art, '', 'quick-tv-size-art z-0'))
      zrow.appendChild(makeArt(ch.art, '', 'quick-tv-size-art z-1'))
      zrow.appendChild(makeArt(ch.art, '', 'quick-tv-size-art z-2'))
      stage.appendChild(zrow)
      return stage
    }

    if (id === 'spot-missing') {
      var mrow = ctx.el('div', 'quick-tv-miss-row')
      mrow.appendChild(makeArt(ch.art, '', 'quick-tv-miss-art'))
      var vanish = ctx.el('div', 'quick-tv-miss-slot')
      vanish.appendChild(ctx.el('span', 'quick-tv-miss-q', '?'))
      vanish.appendChild(makeArt(ch.other || 'star', '', 'quick-tv-miss-fade'))
      mrow.appendChild(vanish)
      stage.appendChild(mrow)
      return stage
    }

    if (id === 'rhythm-copy') {
      var shapes = ['●', '▲', '■']
      var prow = ctx.el('div', 'quick-tv-pad-row')
      for (var d = 0; d < 3; d++) {
        prow.appendChild(ctx.el('span', 'quick-tv-pad p-' + d, shapes[d]))
      }
      stage.appendChild(prow)
      return stage
    }

    if (id === 'crack-coconut') {
      stage.appendChild(ctx.el('div', 'quick-tv-tap-ring'))
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-crack'))
      return stage
    }

    if (id === 'turn-upright') {
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-spin'))
      stage.appendChild(ctx.el('span', 'quick-tv-turn-cue', '↻'))
      return stage
    }

    if (id === 'swipe-direction') {
      var dir = ch.dir || 'right'
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-dir dir-' + dir))
      stage.appendChild(ctx.el('span', 'quick-tv-arrow dir-' + dir, ARROWS[dir] || '→'))
      return stage
    }

    if (id === 'clear-sand') {
      // Never reveal the hidden prize on the TV: show parting puffs over a mystery '?'.
      stage.appendChild(ctx.el('div', 'quick-tv-mystery-prize', '?'))
      stage.appendChild(ctx.el('span', 'quick-tv-puff-l' + (ch.cover === 'cloud' ? ' is-cloud' : '')))
      stage.appendChild(ctx.el('span', 'quick-tv-puff-r' + (ch.cover === 'cloud' ? ' is-cloud' : '')))
      return stage
    }

    if (id === 'match-shadow') {
      stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art-shadow', '?'))
      stage.appendChild(ctx.el('span', 'quick-tv-q', '?'))
      return stage
    }

    if (id === 'whack-crab') {
      var hrow = ctx.el('div', 'quick-tv-holes')
      for (var h = 0; h < 2; h++) {
        var burrow = ctx.el('div', 'quick-tv-hole')
        burrow.appendChild(makeArt(ch.art, '', 'quick-tv-mole m-' + h))
        burrow.appendChild(ctx.el('div', 'quick-tv-hole-lip'))
        hrow.appendChild(burrow)
      }
      stage.appendChild(hrow)
      return stage
    }

    if (id === 'switch-all') {
      var brow = ctx.el('div', 'quick-tv-bulb-row')
      for (var l = 0; l < 3; l++) {
        var bulb = ctx.el('div', 'quick-tv-bulb l-' + l)
        bulb.appendChild(makeArt(ch.art, '', 'quick-tv-bulb-art'))
        brow.appendChild(bulb)
      }
      stage.appendChild(brow)
      return stage
    }

    stage.appendChild(makeArt(ch.art, ch.shout, 'quick-tv-art'))
    return stage
  }

  function renderDoneRow(view) {
    if (!doneBox) return
    while (doneBox.firstChild) doneBox.removeChild(doneBox.firstChild)
    var done = view.done || []
    var total = view.players ? view.players.length : 0
    if (done.length > prevDoneCount && ctx.sound) ctx.sound('pop')
    prevDoneCount = done.length

    var label = ctx.el('span', done.length > 0 ? 'quick-tv-done-count is-lit' : 'quick-tv-done-count',
      done.length === 0 ? 'Go!' : done.length + ' / ' + total + ' done')
    doneBox.appendChild(label)

    for (var i = 0; i < done.length; i++) {
      var p = findPlayer(view, done[i])
      if (!p) continue
      var chip = ctx.el('span', 'quick-tv-done-chip')
      chip.appendChild(swatch(p.colorSlot))
      var av = ctx.art(p.avatar, '')
      av.className = 'quick-tv-done-av'
      chip.appendChild(av)
      chip.appendChild(ctx.el('span', 'quick-tv-done-check', '✓'))
      doneBox.appendChild(chip)
    }
  }

  function startClock(limitMs) {
    clearTimeout(ticker)
    lastBeep = null
    var startedAt = Date.now()
    var endsAt = startedAt + limitMs
    function tick() {
      var now = Date.now()
      var leftMs = endsAt - now
      if (leftMs < 0) leftMs = 0
      var leftSec = Math.ceil(leftMs / 1000)
      if (meterFill) {
        var share = limitMs > 0 ? leftMs / limitMs : 0
        meterFill.style.transform = 'scaleX(' + share.toFixed(4) + ')'
        meterFill.className = leftMs <= 1500 ? 'quick-tv-meter-fill is-urgent' : 'quick-tv-meter-fill'
      }
      if (clockEl) {
        clockEl.textContent = String(leftSec)
        clockEl.className = leftSec === 0 ? 'quick-tv-clock is-quiet'
          : leftSec <= 2 ? 'quick-tv-clock is-urgent'
          : 'quick-tv-clock'
      }
      if (leftSec <= 3 && leftSec > 0 && leftSec !== lastBeep) {
        lastBeep = leftSec
        if (ctx.sound) ctx.sound('tick')
      }
      if (leftMs > 0) ticker = setTimeout(tick, 50)
    }
    tick()
  }

  var draw = {
    ready: function (view) {
      preloadKeys(view.preload)
      var box = ctx.el('div', 'quick-tv-ready')
      box.appendChild(makeArt('icon.svg', 'Quick Hands', 'quick-tv-icon', '⏱'))
      box.appendChild(ctx.el('h1', 'quick-tv-title', 'Get ready!'))
      box.appendChild(ctx.el('p', 'quick-tv-sub', view.total + ' quick jobs · Look at your phone!'))
      if (view.rivals && view.rivals.length > 0) box.appendChild(rivalBadges(view.rivals))
      root.appendChild(box)
    },

    play: function (view) {
      if (ctx.sound) ctx.sound('go')
      var limitMs = view.showLimitMs || 5000
      var meter = ctx.el('div', 'quick-tv-meter')
      meterFill = ctx.el('div', 'quick-tv-meter-fill')
      meter.appendChild(meterFill)
      root.appendChild(meter)

      if (view.double) {
        root.appendChild(ctx.el('p', 'quick-tv-banner is-gold', 'LAST CHALLENGE · DOUBLE POINTS!'))
      }
      var hero = ctx.el('div', 'quick-tv-hero')
      hero.appendChild(buildVisual(view.challenge))
      var call = ctx.el('div', 'quick-tv-call')
      call.appendChild(ctx.el('h1', 'quick-tv-shout', view.challenge.shout))
      clockEl = ctx.el('div', 'quick-tv-clock', String(Math.ceil(limitMs / 1000)))
      call.appendChild(clockEl)
      doneBox = ctx.el('div', 'quick-tv-done-row')
      call.appendChild(doneBox)
      hero.appendChild(call)
      root.appendChild(hero)
      if (view.rivals && view.rivals.length > 0) root.appendChild(rivalBadges(view.rivals))
      startClock(limitMs)
    },

    reveal: function (view) {
      preloadKeys(view.preload)
      var rows = view.results || []
      var top = rows.length > 0 && rows[0].ok ? rows[0] : null
      var topPts = top ? top.pts : 0
      var topCount = 0
      var anyStreak = false
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].ok && top && rows[i].pts === topPts) topCount += 1
        if (rows[i].ok && rows[i].streak > 0 && rows[i].streak % 3 === 0) anyStreak = true
      }
      if (ctx.sound) {
        if (!top) ctx.sound('oops')
        else if (view.double || anyStreak) ctx.sound('gold')
        else ctx.sound('good')
      }

      var headline = 'Too fast for everyone!'
      if (top) {
        if (topCount > 1) {
          headline = 'Tie at the top!'
        } else {
          var who = top.rival ? top.name + ' (Computer)' : (findPlayer(view, top.id) ? ctx.name(findPlayer(view, top.id)) : 'Player')
          headline = view.challenge && view.challenge.id === 'dont-touch'
            ? who + ' kept hands off!'
            : who + ' did it in ' + fmtSec(top.ms) + '!'
        }
      }
      root.appendChild(ctx.el('h1', 'quick-tv-headline', headline))

      var board = ctx.el('div', rows.length > 5 ? 'quick-tv-board is-many' : 'quick-tv-board')
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r]
        var p = row.rival ? null : findPlayer(view, row.id)
        var isTop = row.ok && top && row.pts === topPts
        var card = ctx.el('div', row.ok ? (isTop ? 'quick-tv-row is-first' : 'quick-tv-row is-ok') : 'quick-tv-row is-miss')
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
          card.appendChild(ctx.el('span', 'quick-tv-streak', '★' + row.streak))
        }
        board.appendChild(card)
      }
      root.appendChild(board)

      if (view.against && view.against.length === 2) {
        root.appendChild(ctx.el('p', 'quick-tv-banner', 'Score: You ' + view.against[0] + ' · Computer ' + view.against[1]))
      }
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
      doneBox = null
      prevDoneCount = 0
      clockEl = null
      meterFill = null
      clearTimeout(ticker)
      while (root.firstChild) root.removeChild(root.firstChild)
      if (draw[view.phase]) draw[view.phase](view)
    }
    if (view.phase === 'play') renderDoneRow(view)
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
      doneBox = null
      prevDoneCount = 0
      clockEl = null
      meterFill = null
    },
    update: update,
    unmount: function () {
      clearTimeout(ticker)
      root = null
    }
  })
}())
