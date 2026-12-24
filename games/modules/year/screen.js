/* Guess the Year — TV panel. Old-browser-safe ES5: var and function only, no arrow functions or template strings. */
(function () {
  'use strict'

  var SLOT_COLORS = [
    '#C72646', '#1294F0', '#B58E00', '#7149F5',
    '#007C70', '#F0489A', '#1FA65E', '#AD6306'
  ]
  var SLOT_SHAPES = ['circle', 'square', 'diamond', 'pill', 'circle', 'square', 'diamond', 'pill']

  var root = null
  var ctx = null
  var drawnStage = null
  var parts = null
  var revealRaf = null
  var revealTimer = null

  function clearTimers() {
    if (revealRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(revealRaf)
      revealRaf = null
    }
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function reducedMotion() {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  function findPlayer(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return { player: players[i], index: i }
    }
    return null
  }

  function makePhotoImg(view, className) {
    var img = null
    if (typeof ctx.photo === 'function') {
      var res = ctx.photo(view.photoId, view.photoStep)
      if (typeof res === 'string') {
        img = document.createElement('img')
        img.src = res
      } else if (res && res.nodeType === 1) {
        img = res
      }
    }
    if (!img) {
      img = ctx.art('scenes/' + view.photoId + '.svg', 'Photo')
    }
    img.className = className
    img.alt = view.caption || 'Mystery photo'
    return img
  }

  function percentFor(year, minYear, span) {
    if (span <= 0) return 50
    var raw = ((year - minYear) / span) * 100
    if (raw < 4) return 4
    if (raw > 96) return 96
    return raw
  }

  function drawReady(view) {
    var stage = ctx.el('div', 'year-stage year-ready-stage')
    stage.appendChild(ctx.el('h1', 'year-headline', 'What year was this? Closest wins!'))

    var demo = ctx.el('div', 'year-demo')
    var card = ctx.el('div', 'year-demo-photo')
    card.appendChild(ctx.art('icon.svg', 'Guess the Year'))
    demo.appendChild(card)

    var track = ctx.el('div', 'year-demo-track')
    track.appendChild(ctx.el('div', 'year-demo-line'))
    var marker = ctx.el('div', 'year-demo-marker')
    marker.appendChild(ctx.art('pin.svg', ''))
    track.appendChild(marker)
    demo.appendChild(track)
    stage.appendChild(demo)

    var sub = String(view.totalPhotos) + ' photos · Dial the year on your phone'
    stage.appendChild(ctx.el('p', 'year-subline', sub))

    var stripWrap = ctx.el('div', 'year-strip-wrap')
    stripWrap.appendChild(ctx.strip({}))
    stage.appendChild(stripWrap)

    root.appendChild(stage)
    parts = { step: 'ready', stripWrap: stripWrap }
  }

  function drawGuess(view) {
    var stage = ctx.el('div', 'year-stage year-guess-stage')

    var header = ctx.el('div', 'year-header')
    var prompt = ctx.el('h1', 'year-prompt', 'What year was this?')
    var counter = ctx.el('div', 'year-counter', '')
    header.appendChild(prompt)
    header.appendChild(counter)
    stage.appendChild(header)

    var photoWrap = ctx.el('div', 'year-photo-wrap')
    var frame = ctx.el('div', 'year-photo-frame')
    frame.appendChild(makePhotoImg(view, 'year-photo-img'))
    photoWrap.appendChild(frame)
    stage.appendChild(photoWrap)

    var stripWrap = ctx.el('div', 'year-strip-wrap')
    stage.appendChild(stripWrap)

    root.appendChild(stage)
    parts = {
      step: 'guess',
      prompt: prompt,
      counter: counter,
      stripWrap: stripWrap
    }
  }

  function refreshGuess(view) {
    var doneCount = view.done ? view.done.length : 0
    var total = view.totalPlayers || (view.players ? view.players.length : 0)
    var urgent = typeof view.timeLeftMs === 'number' && view.timeLeftMs > 0 && view.timeLeftMs <= 5000
    parts.prompt.textContent = urgent ? 'Lock in now!' : 'What year was this?'
    parts.prompt.className = urgent ? 'year-prompt is-urgent' : 'year-prompt'
    parts.counter.textContent = total > 1
      ? String(doneCount) + ' of ' + String(total) + ' locked in'
      : (doneCount > 0 ? 'Locked in!' : 'Pick a year on your phone')
    clearNode(parts.stripWrap)
    parts.stripWrap.appendChild(ctx.strip({ done: view.done || [] }))
  }

  function buildTimeline(view) {
    var minYear = view.minYear
    var maxYear = view.minYear + view.span
    var span = view.span
    var wrap = ctx.el('div', 'year-timeline')
    var axis = ctx.el('div', 'year-axis')
    wrap.appendChild(axis)

    // Tick labels along the axis
    var tickStep = span > 45 ? 10 : 5
    var firstTick = Math.ceil(minYear / tickStep) * tickStep
    var tickYears = [minYear]
    for (var y = firstTick; y <= maxYear; y += tickStep) {
      if (y > minYear && y < maxYear) tickYears.push(y)
    }
    if (tickYears[tickYears.length - 1] !== maxYear) tickYears.push(maxYear)

    for (var t = 0; t < tickYears.length; t++) {
      var ty = tickYears[t]
      var tPct = percentFor(ty, minYear, span)
      var tickEl = ctx.el('div', 'year-axis-tick')
      tickEl.style.left = String(tPct) + '%'
      tickEl.appendChild(ctx.el('span', 'year-axis-mark'))
      tickEl.appendChild(ctx.el('span', 'year-axis-label', String(ty)))
      wrap.appendChild(tickEl)
    }

    // Place player markers with anti-overlap tiers (above and below the line)
    var guesses = (view.guesses || []).slice().sort(function (a, b) {
      return a.year - b.year
    })
    var tierLastPct = [-99, -99, -99, -99]
    var markerEls = []

    for (var i = 0; i < guesses.length; i++) {
      var g = guesses[i]
      var found = findPlayer(view.players || [], g.id)
      if (!found) continue
      var pct = percentFor(g.year, minYear, span)
      var tier = -1
      for (var k = 0; k < tierLastPct.length; k++) {
        if (pct - tierLastPct[k] >= 10) {
          tier = k
          break
        }
      }
      if (tier === -1) {
        tier = 0
        for (var m = 1; m < tierLastPct.length; m++) {
          if (tierLastPct[m] < tierLastPct[tier]) tier = m
        }
      }
      tierLastPct[tier] = pct

      var color = SLOT_COLORS[found.index % SLOT_COLORS.length]
      var shape = SLOT_SHAPES[found.index % SLOT_SHAPES.length]
      var cls = 'year-pin tier-' + String(tier) + ' shape-' + shape
      var pin = ctx.el('div', cls)
      pin.style.left = String(pct) + '%'

      var stem = ctx.el('div', 'year-pin-stem')
      stem.style.backgroundColor = color
      var card = ctx.el('div', 'year-pin-card')
      card.style.borderColor = color

      var avatarWrap = ctx.el('div', 'year-pin-avatar')
      avatarWrap.appendChild(ctx.art(found.player.avatar, ctx.name(found.player)))
      card.appendChild(avatarWrap)

      var meta = ctx.el('div', 'year-pin-meta')
      meta.appendChild(ctx.el('span', 'year-pin-yr', String(g.year)))
      if (g.points > 0) {
        meta.appendChild(ctx.el('span', 'year-pin-pts', '+' + String(g.points)))
      }
      card.appendChild(meta)

      pin.appendChild(stem)
      pin.appendChild(card)
      wrap.appendChild(pin)
      markerEls.push({ el: pin, closest: Boolean(g.closest) })
    }

    // True year pin that slides along the axis to the exact year
    var truePct = percentFor(view.year, minYear, span)
    var target = ctx.el('div', 'year-true-pin')
    target.style.left = String(truePct) + '%'
    if (!reducedMotion()) {
      var startShift = 50 - truePct
      target.style.transform = 'translateX(' + String(startShift) + 'vw)'
    }
    var flag = ctx.el('div', 'year-true-flag')
    flag.appendChild(ctx.art('pin.svg', ''))
    flag.appendChild(ctx.el('span', 'year-true-year', String(view.year)))
    target.appendChild(flag)
    target.appendChild(ctx.el('div', 'year-true-line'))
    wrap.appendChild(target)

    return { wrap: wrap, target: target, markerEls: markerEls }
  }

  function drawShow(view) {
    var stage = ctx.el('div', 'year-stage year-show-stage')

    var top = ctx.el('div', 'year-show-top')
    var thumbWrap = ctx.el('div', 'year-show-photo')
    thumbWrap.appendChild(makePhotoImg(view, 'year-show-img'))
    top.appendChild(thumbWrap)

    var info = ctx.el('div', 'year-show-info')
    info.appendChild(ctx.el('p', 'year-show-kicker', view.skipped ? 'Round skipped · True year' : 'The year was'))
    info.appendChild(ctx.el('h1', 'year-show-year', String(view.year)))
    if (view.caption) {
      info.appendChild(ctx.el('p', 'year-show-caption', view.caption))
    }
    var summary = ''
    if (view.skipped) {
      summary = 'No points this round'
    } else if (!view.guesses || view.guesses.length === 0) {
      summary = 'Nobody locked in a guess!'
    } else {
      var names = []
      var bestDiff = 999
      for (var i = 0; i < view.guesses.length; i++) {
        if (view.guesses[i].closest) {
          bestDiff = view.guesses[i].diff
          var p = findPlayer(view.players || [], view.guesses[i].id)
          if (p) names.push(ctx.name(p.player))
        }
      }
      if (names.length > 0) {
        summary = names.join(' & ') + (bestDiff === 0 ? ' nailed it!' : ' came closest!')
      }
    }
    if (summary) info.appendChild(ctx.el('p', 'year-show-winner', summary))
    top.appendChild(info)
    stage.appendChild(top)

    var timeline = buildTimeline(view)
    stage.appendChild(timeline.wrap)

    var stripWrap = ctx.el('div', 'year-strip-wrap')
    stripWrap.appendChild(ctx.strip({ points: view.points || {} }))
    stage.appendChild(stripWrap)

    root.appendChild(stage)
    parts = { step: 'show', stripWrap: stripWrap }

    // Slide the true year marker smoothly into place, then highlight closest players
    var settle = function () {
      timeline.target.style.transform = 'translateX(0)'
      for (var j = 0; j < timeline.markerEls.length; j++) {
        if (timeline.markerEls[j].closest) {
          timeline.markerEls[j].el.className += ' is-closest'
        }
      }
    }
    if (!reducedMotion() && typeof requestAnimationFrame === 'function') {
      revealRaf = requestAnimationFrame(function () {
        revealRaf = null
        timeline.target.style.transform = 'translateX(0)'
        revealTimer = setTimeout(function () {
          revealTimer = null
          for (var j = 0; j < timeline.markerEls.length; j++) {
            if (timeline.markerEls[j].closest) {
              timeline.markerEls[j].el.className += ' is-closest'
            }
          }
        }, 420)
      })
    } else {
      settle()
    }
  }

  function update(view) {
    if (view.stageNumber !== drawnStage) {
      clearTimers()
      clearNode(root)
      if (view.step === 'ready') drawReady(view)
      else if (view.step === 'guess') drawGuess(view)
      else drawShow(view)
      drawnStage = view.stageNumber
    }
    if (view.step === 'guess' && parts && parts.step === 'guess') {
      refreshGuess(view)
    } else if (view.step === 'show' && parts && parts.step === 'show') {
      clearNode(parts.stripWrap)
      parts.stripWrap.appendChild(ctx.strip({ points: view.points || {} }))
    }
  }

  HafaGames.add('year', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawnStage = null
      parts = null
    },
    update: update,
    unmount: function () {
      clearTimers()
      parts = null
      drawnStage = null
    }
  })
}())
