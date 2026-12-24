/* Guess the Year — TV panel. Old-browser-safe ES5: var and function only, no arrow functions or template strings. */
(function () {
  'use strict'

  var SLOT_COLORS = [
    '#C72646', '#1294F0', '#B58E00', '#7149F5',
    '#007C70', '#F0489A', '#1FA65E', '#AD6306'
  ]
  var SLOT_SHAPES = ['circle', 'square', 'diamond', 'pill', 'circle', 'square', 'diamond', 'pill']
  var URGENT_WINDOW_MS = 5000

  var root = null
  var ctx = null
  var drawnStage = null
  var parts = null
  var revealRaf = null
  var revealTimer = null
  var urgentTimer = null

  function clearTimers() {
    if (revealRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(revealRaf)
      revealRaf = null
    }
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
    if (urgentTimer !== null) {
      clearTimeout(urgentTimer)
      urgentTimer = null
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

  // Scales years linearly into [4, 96]% instead of clamping, so adjacent years never stack on one spot.
  function percentFor(year, minYear, span) {
    if (span <= 0) return 50
    var ratio = (year - minYear) / span
    if (ratio < 0) ratio = 0
    if (ratio > 1) ratio = 1
    return 4 + ratio * 92
  }

  function setUrgentPrompt(isUrgent) {
    if (!parts || parts.step !== 'guess') return
    parts.prompt.textContent = isUrgent ? 'Lock in now!' : 'What year was this?'
    parts.prompt.className = isUrgent ? 'year-prompt is-urgent' : 'year-prompt'
  }

  function syncUrgentTimer(timeLeftMs) {
    if (urgentTimer !== null) {
      clearTimeout(urgentTimer)
      urgentTimer = null
    }
    if (typeof timeLeftMs !== 'number' || timeLeftMs <= 0) {
      setUrgentPrompt(false)
      return
    }
    var untilUrgent = timeLeftMs - URGENT_WINDOW_MS
    if (untilUrgent <= 0) {
      setUrgentPrompt(true)
    } else {
      setUrgentPrompt(false)
      urgentTimer = setTimeout(function () {
        urgentTimer = null
        setUrgentPrompt(true)
      }, untilUrgent)
    }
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
    var demoYears = ['1995', '2005', '2015', '2025']
    for (var d = 0; d < demoYears.length; d++) {
      var dt = ctx.el('div', 'year-demo-tick')
      dt.style.left = String(8 + d * 28) + '%'
      dt.appendChild(ctx.el('span', 'year-demo-mark'))
      dt.appendChild(ctx.el('span', 'year-demo-yr', demoYears[d]))
      track.appendChild(dt)
    }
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
    syncUrgentTimer(view.timeLeftMs)
    parts.counter.textContent = total > 1
      ? String(doneCount) + ' of ' + String(total) + ' locked in'
      : (doneCount > 0 ? 'Locked in!' : 'Pick a year on your phone')
    clearNode(parts.stripWrap)
    parts.stripWrap.appendChild(ctx.strip({ done: view.done || [] }))
  }

  function groupGuessesByYear(guesses, players) {
    var sorted = (guesses || []).slice().sort(function (a, b) {
      return a.year - b.year
    })
    var groups = []
    for (var i = 0; i < sorted.length; i++) {
      var g = sorted[i]
      var found = findPlayer(players || [], g.id)
      if (!found) continue
      var item = {
        id: g.id,
        year: g.year,
        points: g.points,
        closest: Boolean(g.closest),
        player: found.player,
        index: found.index
      }
      var last = groups.length > 0 ? groups[groups.length - 1] : null
      if (last && last.year === g.year) {
        last.items.push(item)
        if (item.closest) last.closest = true
      } else {
        groups.push({ year: g.year, closest: item.closest, items: [item] })
      }
    }
    return groups
  }

  // Frames the reveal timeline around the guesses and true year so clustered guesses spread out cleanly.
  function axisBounds(view) {
    var fullMin = view.minYear
    var fullMax = view.minYear + view.span
    var guesses = view.guesses || []
    if (guesses.length === 0) return { minYear: fullMin, maxYear: fullMax, span: Math.max(1, fullMax - fullMin) }
    var lo = view.year
    var hi = view.year
    for (var i = 0; i < guesses.length; i++) {
      if (guesses[i].year < lo) lo = guesses[i].year
      if (guesses[i].year > hi) hi = guesses[i].year
    }
    var pad = Math.max(3, Math.ceil((hi - lo) * 0.25))
    var start = Math.max(fullMin, Math.floor((lo - pad) / 5) * 5)
    var end = Math.min(fullMax, Math.ceil((hi + pad) / 5) * 5)
    if (end - start < 10) {
      var need = 10 - (end - start)
      var leftAdd = Math.floor(need / 2)
      start = Math.max(fullMin, start - leftAdd)
      end = Math.min(fullMax, start + 10)
      if (end - start < 10) start = Math.max(fullMin, end - 10)
    }
    return { minYear: start, maxYear: end, span: Math.max(1, end - start) }
  }

  function buildTimeline(view) {
    var bounds = axisBounds(view)
    var minYear = bounds.minYear
    var maxYear = bounds.maxYear
    var span = bounds.span
    var wrap = ctx.el('div', 'year-timeline')
    var axis = ctx.el('div', 'year-axis')
    wrap.appendChild(axis)

    // Tick labels along the axis; drop interior ticks too close to either end so labels never overlap
    var tickStep = span > 45 ? 10 : (span <= 15 ? 5 : 5)
    var firstTick = Math.ceil(minYear / tickStep) * tickStep
    var tickYears = [minYear]
    for (var y = firstTick; y <= maxYear; y += tickStep) {
      if (y > minYear && y < maxYear) {
        var pctCheck = percentFor(y, minYear, span)
        if (pctCheck >= 11 && pctCheck <= 89) tickYears.push(y)
      }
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

    // Group equal guesses and place across up to 6 non-overlapping tiers (3 above, 3 below)
    var groups = groupGuessesByYear(view.guesses, view.players)
    var compact = groups.length >= 6
    var minGap = compact ? 11 : 13
    var tierLastPct = [-99, -99, -99, -99, -99, -99]
    var markerEls = []

    for (var i = 0; i < groups.length; i++) {
      var grp = groups[i]
      var pct = percentFor(grp.year, minYear, span)
      var tier = -1
      for (var k = 0; k < tierLastPct.length; k++) {
        if (pct - tierLastPct[k] >= minGap) {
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

      var primary = grp.items[0]
      var color = SLOT_COLORS[primary.index % SLOT_COLORS.length]
      var shape = grp.items.length === 1 ? SLOT_SHAPES[primary.index % SLOT_SHAPES.length] : 'group'
      var cls = 'year-pin tier-' + String(tier) + ' shape-' + shape
      if (compact) cls += ' is-compact'
      if (grp.items.length > 1) cls += ' is-grouped'
      var pin = ctx.el('div', cls)
      pin.style.left = String(pct) + '%'

      var stem = ctx.el('div', 'year-pin-stem')
      stem.style.backgroundColor = color
      var card = ctx.el('div', 'year-pin-card')
      card.style.borderColor = color

      var avatars = ctx.el('div', 'year-pin-avatars')
      var samePts = true
      for (var a = 0; a < grp.items.length; a++) {
        var entry = grp.items[a]
        if (entry.points !== primary.points) samePts = false
        var badge = ctx.el('div', 'year-pin-avatar shape-' + SLOT_SHAPES[entry.index % SLOT_SHAPES.length])
        badge.style.borderColor = SLOT_COLORS[entry.index % SLOT_COLORS.length]
        badge.appendChild(ctx.art(entry.player.avatar, ctx.name(entry.player)))
        avatars.appendChild(badge)
      }
      card.appendChild(avatars)

      var meta = ctx.el('div', 'year-pin-meta')
      meta.appendChild(ctx.el('span', 'year-pin-yr', String(grp.year)))
      if (samePts && primary.points > 0) {
        meta.appendChild(ctx.el('span', 'year-pin-pts', '+' + String(primary.points)))
      }
      card.appendChild(meta)

      pin.appendChild(stem)
      pin.appendChild(card)
      wrap.appendChild(pin)
      markerEls.push({ el: pin, closest: grp.closest })
    }

    // True year marker: golden flag anchored cleanly at top edge + full vertical beam through the axis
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
    target.appendChild(ctx.el('div', 'year-true-dot'))
    wrap.appendChild(target)

    return { wrap: wrap, target: target, markerEls: markerEls }
  }

  function showSummary(view) {
    if (view.skipped) return 'No points this round'
    if (!view.guesses || view.guesses.length === 0) return 'Nobody locked in a guess!'
    if (view.solo) {
      var only = view.guesses[0]
      if (only.diff === 0) return 'Spot on!'
      if (only.diff <= 3) return 'So close — ' + String(only.diff) + ' year' + (only.diff === 1 ? '' : 's') + ' off!'
      return 'Tricky one — ' + String(only.diff) + ' years off!'
    }
    var names = []
    var bestDiff = 999
    for (var i = 0; i < view.guesses.length; i++) {
      if (view.guesses[i].closest) {
        bestDiff = view.guesses[i].diff
        var found = findPlayer(view.players || [], view.guesses[i].id)
        if (found) names.push(ctx.name(found.player))
      }
    }
    if (names.length === 0) return ''
    var ending = bestDiff === 0 ? ' nailed it!' : ' came closest!'
    if (names.length >= 3) return String(names.length) + ' players' + ending
    return names.join(' & ') + ending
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
    var summary = showSummary(view)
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

    var highlightClosest = function () {
      for (var j = 0; j < timeline.markerEls.length; j++) {
        if (timeline.markerEls[j].closest) {
          timeline.markerEls[j].el.className += ' is-closest'
        }
      }
    }

    if (!reducedMotion() && typeof requestAnimationFrame === 'function') {
      // Force layout so the initial off-center transform paints before transitioning to 0
      void timeline.target.offsetWidth
      revealRaf = requestAnimationFrame(function () {
        revealRaf = null
        timeline.target.style.transform = 'translateX(0)'
        revealTimer = setTimeout(function () {
          revealTimer = null
          highlightClosest()
        }, 420)
      })
    } else {
      timeline.target.style.transform = 'translateX(0)'
      highlightClosest()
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
