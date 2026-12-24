/* TV panel for Charades (`charades`).
 * Old-TV-browser-safe ES5: var and function only, no arrow functions or template strings.
 */
(function () {
  'use strict'

  var URGENT_MS = 10000
  var root = null
  var ctx = null
  var clockTimer = null
  var revealTimer = null
  var clockSync = null
  var clockValueEl = null
  var clockRingEl = null
  var clockLabelEl = null
  var toastEl = null
  var stripSlotEl = null
  var shownRevealSeq = 0

  function nowMs() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
  }

  function findPlayer(players, id) {
    if (!players) return null
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return players[i]
    }
    return null
  }

  function clearTimers() {
    if (clockTimer !== null) {
      clearInterval(clockTimer)
      clockTimer = null
    }
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function paintClock() {
    if (!clockValueEl || !clockSync) return
    var left = clockSync.running
      ? Math.max(0, clockSync.leftMs - (nowMs() - clockSync.at))
      : clockSync.leftMs
    var secs = Math.max(0, Math.ceil(left / 1000))
    clockValueEl.textContent = String(secs)
    var urgent = clockSync.phase === 'acting' && clockSync.running && left > 0 && left <= URGENT_MS
    if (clockRingEl) {
      clockRingEl.className = urgent
        ? 'ch-tv-clock-ring is-urgent'
        : 'ch-tv-clock-ring'
    }
    if (clockLabelEl && clockSync.phase === 'acting') {
      clockLabelEl.textContent = urgent ? 'HURRY!' : 'seconds'
    }
  }

  function startClock(phase, running, ms) {
    clockSync = {
      phase: phase,
      running: running,
      leftMs: Math.max(0, ms || 0),
      at: nowMs()
    }
    paintClock()
    if (running) {
      clockTimer = setInterval(paintClock, 150)
    }
  }

  function buildTopRow(view, actor) {
    var row = ctx.el('div', 'ch-tv-top')

    var actorChip = ctx.el('div', 'ch-tv-actor-chip')
    if (actor) {
      var av = ctx.art(actor.avatar, ctx.name(actor))
      av.className = 'ch-tv-chip-avatar'
      actorChip.appendChild(av)
      actorChip.appendChild(ctx.el('span', 'ch-tv-chip-name', ctx.name(actor) + ' is acting'))
    }
    row.appendChild(actorChip)

    var counts = ctx.el('div', 'ch-tv-counts')
    counts.appendChild(ctx.el('span', 'ch-tv-stat', 'This turn: ' + String(view.turnScore || 0)))
    counts.appendChild(ctx.el('span', 'ch-tv-stat is-family', 'Family: ' + String(view.familyTotal || 0)))
    row.appendChild(counts)

    return row
  }

  function clearStripDeltas() {
    if (!stripSlotEl) return
    clearNode(stripSlotEl)
    stripSlotEl.appendChild(ctx.strip({ done: [], points: {} }))
  }

  function fillRevealToast(box, view) {
    clearNode(box)
    var reveal = view.reveal
    if (!reveal || reveal.showMs <= 0) {
      box.className = 'ch-tv-toast'
      box.appendChild(ctx.el('span', 'ch-tv-toast-prompt', 'Shout out your guesses!'))
      return
    }

    shownRevealSeq = reveal.seq
    box.className = reveal.outcome === 'pass'
      ? 'ch-tv-toast is-reveal is-pass'
      : 'ch-tv-toast is-reveal is-got'

    if (reveal.outcome === 'got-it') {
      var winner = reveal.guesserId && reveal.guesserId !== 'everyone'
        ? findPlayer(view.players, reveal.guesserId)
        : null
      if (winner) {
        var winAv = ctx.art(winner.avatar, ctx.name(winner))
        winAv.className = 'ch-tv-winner-avatar'
        box.appendChild(winAv)
      } else {
        var star = ctx.el('span', 'ch-tv-winner-avatar ch-tv-winner-star', '★')
        box.appendChild(star)
      }
    }

    if (reveal.picture) {
      var pic = ctx.art(reveal.picture, reveal.word)
      pic.className = 'ch-tv-toast-art'
      box.appendChild(pic)
    }

    var badgeText = reveal.outcome === 'pass' ? 'Passed' : 'Got it!'
    box.appendChild(ctx.el('span', 'ch-tv-toast-badge', badgeText))
    box.appendChild(ctx.el('strong', 'ch-tv-toast-word', reveal.word))

    if (reveal.outcome === 'got-it') {
      var credit = ''
      if (reveal.guesserId === 'everyone') {
        credit = 'Everyone +1'
      } else if (reveal.guesserId) {
        var guesser = findPlayer(view.players, reveal.guesserId)
        credit = guesser ? (ctx.name(guesser) + ' +1') : '+1'
      }
      if (credit) {
        box.appendChild(ctx.el('span', 'ch-tv-toast-who', credit))
      }
    }

    var seqAtDraw = reveal.seq
    revealTimer = setTimeout(function () {
      if (shownRevealSeq !== seqAtDraw || !toastEl) return
      clearNode(toastEl)
      toastEl.className = 'ch-tv-toast'
      toastEl.appendChild(ctx.el('span', 'ch-tv-toast-prompt', 'Shout out your guesses!'))
      clearStripDeltas()
    }, Math.max(50, reveal.showMs))
  }

  function renderReady(view, actor) {
    var center = ctx.el('div', 'ch-tv-center')
    var halo = ctx.el('div', 'ch-tv-ready-halo')
    if (actor) {
      var av = ctx.art(actor.avatar, ctx.name(actor))
      av.className = 'ch-tv-hero-avatar'
      halo.appendChild(av)
    }
    center.appendChild(halo)

    var actorName = actor ? ctx.name(actor) : 'Next player'
    center.appendChild(ctx.el('h1', 'ch-tv-title', 'Get ready, ' + actorName + '!'))

    var howto = ctx.el('div', 'ch-tv-howto')
    var howtoArt = ctx.art('howto-act.svg', 'Act it out without talking')
    howtoArt.className = 'ch-tv-howto-art'
    howto.appendChild(howtoArt)
    howto.appendChild(ctx.el('p', 'ch-tv-goal', view.goal || 'Act it out. No talking!'))
    center.appendChild(howto)

    var countBadge = ctx.el('div', 'ch-tv-ready-count')
    clockValueEl = ctx.el('span', 'ch-tv-ready-num', String(Math.max(0, Math.ceil((view.timeLeftMs || 0) / 1000))))
    countBadge.appendChild(clockValueEl)
    center.appendChild(countBadge)

    root.appendChild(center)
    startClock('ready', true, view.timeLeftMs)
  }

  function renderActing(view, actor) {
    root.appendChild(buildTopRow(view, actor))

    var center = ctx.el('div', 'ch-tv-center')
    clockRingEl = ctx.el('div', 'ch-tv-clock-ring')
    clockValueEl = ctx.el('div', 'ch-tv-clock-num', String(Math.max(0, Math.ceil((view.clockLeftMs || 0) / 1000))))
    clockLabelEl = ctx.el('div', 'ch-tv-clock-label', 'seconds')
    clockRingEl.appendChild(clockValueEl)
    clockRingEl.appendChild(clockLabelEl)
    center.appendChild(clockRingEl)

    toastEl = ctx.el('div', 'ch-tv-toast')
    fillRevealToast(toastEl, view)
    center.appendChild(toastEl)

    root.appendChild(center)
    startClock('acting', true, view.clockLeftMs)
  }

  function renderPick(view, actor) {
    root.appendChild(buildTopRow(view, actor))

    var center = ctx.el('div', 'ch-tv-center')

    // Compact honest PAUSED clock pill (with real numeric digit) above a joyful celebration hero.
    var pausePill = ctx.el('div', 'ch-tv-pause-pill')
    pausePill.appendChild(ctx.el('span', 'ch-tv-pause-tag', 'PAUSED'))
    clockValueEl = ctx.el('span', 'ch-tv-clock-num is-pill', String(Math.max(0, Math.ceil((view.clockLeftMs || 0) / 1000))))
    pausePill.appendChild(clockValueEl)
    pausePill.appendChild(ctx.el('span', 'ch-tv-pause-unit', 's'))
    center.appendChild(pausePill)

    var celeb = ctx.el('div', 'ch-tv-pick-hero')
    if (actor) {
      var av = ctx.art(actor.avatar, ctx.name(actor))
      av.className = 'ch-tv-pick-avatar'
      celeb.appendChild(av)
    }
    celeb.appendChild(ctx.el('h1', 'ch-tv-pick-banner', 'Got it!'))
    var actorName = actor ? ctx.name(actor) : 'Actor'
    celeb.appendChild(ctx.el('p', 'ch-tv-goal', actorName + ' is picking who guessed first…'))
    center.appendChild(celeb)

    root.appendChild(center)
    startClock('pick', false, view.clockLeftMs)
  }

  function renderTurnReveal(view, actor) {
    var center = ctx.el('div', 'ch-tv-center')
    center.appendChild(ctx.el('h1', 'ch-tv-timesup', "Time's up!"))

    var card = ctx.el('div', 'ch-tv-reveal-card')
    if (view.reveal && view.reveal.picture) {
      var pic = ctx.art(view.reveal.picture, view.reveal.word)
      pic.className = 'ch-tv-reveal-art'
      card.appendChild(pic)
    }
    var copy = ctx.el('div', 'ch-tv-reveal-copy')
    copy.appendChild(ctx.el('div', 'ch-tv-reveal-tag', 'The word was'))
    copy.appendChild(ctx.el('div', 'ch-tv-reveal-word', view.reveal ? view.reveal.word : 'Round done'))
    card.appendChild(copy)
    center.appendChild(card)

    var actorName = actor ? ctx.name(actor) : 'Actor'
    var turnCount = view.turnScore || 0
    var wordLabel = turnCount === 1 ? '1 word' : (String(turnCount) + ' words')
    center.appendChild(ctx.el('p', 'ch-tv-summary', actorName + ': ' + wordLabel + '  ·  Family total: ' + String(view.familyTotal || 0)))

    var nextActor = view.nextActorId ? findPlayer(view.players, view.nextActorId) : null
    var nextRow = ctx.el('div', 'ch-tv-next-pill')
    if (nextActor) {
      var nextAv = ctx.art(nextActor.avatar, ctx.name(nextActor))
      nextAv.className = 'ch-tv-next-avatar'
      nextRow.appendChild(nextAv)
      nextRow.appendChild(ctx.el('span', 'ch-tv-next-text', 'Next: ' + ctx.name(nextActor)))
    } else {
      nextRow.appendChild(ctx.el('span', 'ch-tv-next-text', 'Final results next!'))
    }
    center.appendChild(nextRow)

    root.appendChild(center)
  }

  function stripOptions(view) {
    var points = {}
    if (view.reveal && view.reveal.outcome === 'got-it' && view.reveal.showMs > 0) {
      if (view.actorId) points[view.actorId] = 1
      if (view.reveal.guesserId === 'everyone') {
        for (var i = 0; i < view.players.length; i++) {
          if (view.players[i].id !== view.actorId) {
            points[view.players[i].id] = 1
          }
        }
      } else if (view.reveal.guesserId) {
        points[view.reveal.guesserId] = 1
      }
    }
    return { done: [], points: points }
  }

  function update(view) {
    clearTimers()
    clockSync = null
    clockValueEl = null
    clockRingEl = null
    clockLabelEl = null
    toastEl = null
    stripSlotEl = null

    clearNode(root)
    var actor = findPlayer(view.players, view.actorId)

    if (view.phase === 'ready') renderReady(view, actor)
    else if (view.phase === 'acting') renderActing(view, actor)
    else if (view.phase === 'pick') renderPick(view, actor)
    else renderTurnReveal(view, actor)

    stripSlotEl = ctx.el('div', 'ch-tv-strip-wrap')
    stripSlotEl.appendChild(ctx.strip(stripOptions(view)))
    root.appendChild(stripSlotEl)
  }

  HafaGames.add('charades', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      shownRevealSeq = 0
    },
    update: update,
    unmount: function () {
      clearTimers()
      root = null
      ctx = null
      clockSync = null
      stripSlotEl = null
    }
  })
}())
