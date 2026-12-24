/* Guess the Year — TV panel. Old-browser-safe ES5: var and function only, no arrow functions or template strings. */
(function () {
  'use strict'

  var SLOT_COLORS = [
    '#C72646', '#1294F0', '#B58E00', '#7149F5',
    '#007C70', '#F0489A', '#1FA65E', '#AD6306'
  ]
  var SLOT_SHAPES = ['circle', 'square', 'diamond', 'pill', 'circle', 'square', 'diamond', 'pill']
  var URGENT_WINDOW_MS = 5000
  var RETRY_DELAY_MS = 550
  var MAX_PHOTO_RETRIES = 6

  var root = null
  var ctx = null
  var drawnStage = null
  var parts = null
  var urgentTimer = null
  var photoRetryTimer = null

  function clearTimers() {
    if (urgentTimer !== null) {
      clearTimeout(urgentTimer)
      urgentTimer = null
    }
    if (photoRetryTimer !== null) {
      clearTimeout(photoRetryTimer)
      photoRetryTimer = null
    }
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function findPlayer(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return { player: players[i], index: i }
    }
    return null
  }

  function slotOf(found) {
    if (found && found.player && typeof found.player.colorSlot === 'number') {
      return found.player.colorSlot
    }
    return found ? found.index : 0
  }

  function buildPhotoElement(view, className) {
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

  // Loads a photo and retries after ~0.5 s on failure while the same stage is still showing.
  function mountPhoto(slot, view, className) {
    var stageAtMount = view.stageNumber
    var retries = 0

    function attach(img) {
      img.onerror = function () {
        if (drawnStage !== stageAtMount || retries >= MAX_PHOTO_RETRIES) return
        retries += 1
        if (photoRetryTimer !== null) clearTimeout(photoRetryTimer)
        photoRetryTimer = setTimeout(function () {
          photoRetryTimer = null
          if (drawnStage !== stageAtMount || !slot.parentNode) return
          var nextImg = buildPhotoElement(view, className)
          attach(nextImg)
          clearNode(slot)
          slot.appendChild(nextImg)
        }, RETRY_DELAY_MS)
      }
    }

    var first = buildPhotoElement(view, className)
    attach(first)
    clearNode(slot)
    slot.appendChild(first)
    return first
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

  function drawGuess(view) {
    var stage = ctx.el('div', 'year-stage year-guess-stage')

    var header = ctx.el('div', 'year-header')
    var headerLeft = ctx.el('div', 'year-header-left')
    var prompt = ctx.el('h1', 'year-prompt', 'What year was this?')
    headerLeft.appendChild(prompt)
    if (view.freshPhoto) {
      headerLeft.appendChild(ctx.el('span', 'year-fresh-pill', 'Fresh photo'))
    }
    var counter = ctx.el('div', 'year-counter', '')
    header.appendChild(headerLeft)
    header.appendChild(counter)
    stage.appendChild(header)

    var photoWrap = ctx.el('div', 'year-photo-wrap')
    var photoSlot = ctx.el('div', 'year-photo-slot')
    photoWrap.appendChild(photoSlot)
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
    // Set drawnStage before mounting photo so onerror retry matches the live stage
    drawnStage = view.stageNumber
    mountPhoto(photoSlot, view, 'year-photo-img')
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
      var slot = slotOf(found)
      var item = {
        id: g.id,
        year: g.year,
        points: g.points,
        closest: Boolean(g.closest),
        player: found.player,
        slot: slot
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

  // Frames the timeline around players' picks (and the true year once `show` arrives) so clustered pins spread out cleanly.
  function axisBounds(view, items) {
    var fullMin = view.minYear
    var fullMax = view.minYear + view.span
    if (!items || items.length === 0) return { minYear: fullMin, maxYear: fullMax, span: Math.max(1, fullMax - fullMin) }
    var lo = typeof view.year === 'number' ? view.year : items[0].year
    var hi = typeof view.year === 'number' ? view.year : items[0].year
    for (var i = 0; i < items.length; i++) {
      if (items[i].year < lo) lo = items[i].year
      if (items[i].year > hi) hi = items[i].year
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

  function decodeSlidePicks(view) {
    var picks = view.picks || []
    var out = []
    for (var i = 0; i < picks.length; i++) {
      out.push({
        id: picks[i].id,
        year: view.minYear + picks[i].offset,
        points: 0,
        closest: false
      })
    }
    return out
  }

  function buildTimeline(view, sliding) {
    var items = sliding ? decodeSlidePicks(view) : (view.guesses || [])
    var bounds = axisBounds(view, items)
    var minYear = bounds.minYear
    var maxYear = bounds.maxYear
    var span = bounds.span
    var wrap = ctx.el('div', 'year-timeline')
    var axis = ctx.el('div', 'year-axis')
    wrap.appendChild(axis)

    // Tick labels along the axis; drop interior ticks too close to either end so labels never overlap
    var tickStep = span > 45 ? 10 : 5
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

    // Group equal guesses and place across up to 6 non-overlapping tiers (3 above, 3 below),
    // accounting for wider multi-avatar grouped pins so neighboring cards never touch.
    var groups = groupGuessesByYear(items, view.players)
    var compact = groups.length >= 6
    var tierRightEdge = [-99, -99, -99, -99, -99, -99]

    for (var i = 0; i < groups.length; i++) {
      var grp = groups[i]
      var pct = percentFor(grp.year, minYear, span)
      var halfW = (compact ? 6.4 : 7.4) + Math.max(0, grp.items.length - 1) * 1.9
      var leftEdge = pct - halfW
      var tier = -1
      for (var k = 0; k < tierRightEdge.length; k++) {
        if (leftEdge >= tierRightEdge[k] + 1.5) {
          tier = k
          break
        }
      }
      if (tier === -1) {
        tier = 0
        for (var m = 1; m < tierRightEdge.length; m++) {
          if (tierRightEdge[m] < tierRightEdge[tier]) tier = m
        }
      }
      tierRightEdge[tier] = pct + halfW

      var primary = grp.items[0]
      var color = SLOT_COLORS[primary.slot % SLOT_COLORS.length]
      var shape = grp.items.length === 1 ? SLOT_SHAPES[primary.slot % SLOT_SHAPES.length] : 'group'
      var cls = 'year-pin tier-' + String(tier) + ' shape-' + shape
      if (compact) cls += ' is-compact'
      if (grp.items.length > 1) cls += ' is-grouped'
      if (!sliding && grp.closest) cls += ' is-closest'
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
        var badge = ctx.el('div', 'year-pin-avatar shape-' + SLOT_SHAPES[entry.slot % SLOT_SHAPES.length])
        badge.style.borderColor = SLOT_COLORS[entry.slot % SLOT_COLORS.length]
        badge.appendChild(ctx.art(entry.player.avatar, ctx.name(entry.player)))
        avatars.appendChild(badge)
      }
      card.appendChild(avatars)

      var meta = ctx.el('div', 'year-pin-meta')
      meta.appendChild(ctx.el('span', 'year-pin-yr', String(grp.year)))
      if (!sliding && samePts && primary.points > 0) {
        meta.appendChild(ctx.el('span', 'year-pin-pts', '+' + String(primary.points)))
      }
      card.appendChild(meta)

      pin.appendChild(stem)
      pin.appendChild(card)
      wrap.appendChild(pin)
    }

    // Golden pin: scans across the timeline during `slide` ("????") and lands on the true year on `show`.
    var target = ctx.el('div', sliding ? 'year-true-pin is-sliding' : 'year-true-pin is-landed')
    target.style.left = sliding ? '50%' : String(percentFor(view.year, minYear, span)) + '%'
    var flag = ctx.el('div', 'year-true-flag')
    flag.appendChild(ctx.art('pin.svg', ''))
    flag.appendChild(ctx.el('span', 'year-true-year', sliding ? '????' : String(view.year)))
    target.appendChild(flag)
    target.appendChild(ctx.el('div', 'year-true-line'))
    target.appendChild(ctx.el('div', 'year-true-dot'))
    wrap.appendChild(target)

    return wrap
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

  function drawRevealStage(view, sliding, prevParts) {
    var stage = ctx.el('div', 'year-stage year-show-stage')

    var top = ctx.el('div', 'year-show-top')
    var photoBox = ctx.el('div', 'year-show-photo')
    var photoSlot = ctx.el('div', 'year-show-photo-slot')
    photoBox.appendChild(photoSlot)
    top.appendChild(photoBox)

    var info = ctx.el('div', 'year-show-info')
    if (sliding) {
      info.appendChild(ctx.el('p', 'year-show-kicker', 'Sliding to the year…'))
      info.appendChild(ctx.el('h1', 'year-show-year is-pending', '••••'))
    } else {
      info.appendChild(ctx.el('p', 'year-show-kicker', view.skipped ? 'Round skipped · True year' : 'The year was'))
      info.appendChild(ctx.el('h1', 'year-show-year is-landed', String(view.year)))
      if (view.caption) info.appendChild(ctx.el('p', 'year-show-caption', view.caption))
      var summaryText = showSummary(view)
      if (summaryText) info.appendChild(ctx.el('p', 'year-show-winner', summaryText))
    }
    top.appendChild(info)
    stage.appendChild(top)

    stage.appendChild(buildTimeline(view, sliding))

    var stripWrap = ctx.el('div', 'year-strip-wrap')
    stripWrap.appendChild(ctx.strip(sliding ? {} : { points: view.points || {} }))
    stage.appendChild(stripWrap)

    root.appendChild(stage)
    drawnStage = view.stageNumber

    // Reuse the already-loaded photo node when moving from `slide` -> `show` so the photo never flashes.
    var photoImg = null
    if (!sliding && prevParts && prevParts.step === 'slide' && prevParts.photoId === view.photoId &&
        prevParts.photoImg && prevParts.photoImg.complete && prevParts.photoImg.naturalWidth > 0) {
      photoImg = prevParts.photoImg
      photoImg.alt = view.caption || 'Mystery photo'
      photoSlot.appendChild(photoImg)
    } else {
      photoImg = mountPhoto(photoSlot, view, 'year-show-img')
    }

    parts = {
      step: sliding ? 'slide' : 'show',
      photoId: view.photoId,
      photoImg: photoImg,
      stripWrap: stripWrap
    }
  }

  function update(view) {
    if (view.stageNumber !== drawnStage) {
      var prevParts = parts
      clearTimers()
      clearNode(root)
      if (view.step === 'guess') drawGuess(view)
      else drawRevealStage(view, view.step === 'slide', prevParts)
      drawnStage = view.stageNumber
    }
    if (view.step === 'guess' && parts && parts.step === 'guess') {
      refreshGuess(view)
    } else if ((view.step === 'slide' || view.step === 'show') && parts && parts.stripWrap) {
      clearNode(parts.stripWrap)
      parts.stripWrap.appendChild(ctx.strip(view.step === 'show' ? { points: view.points || {} } : {}))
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
