/* TV panel for Who's Most Likely To (`likely`).
 * Old-browser-safe ES5: var and function only, textContent only, no arrow functions or template strings.
 */
(function () {
  'use strict'

  var PREFIX_RE = /^who['\u2019]s most likely to\s+/i
  var HURRY_MS = 5000
  var root = null
  var ctx = null
  var drawnKey = null
  var refs = null
  var hurryTimer = null

  function clearHurry() {
    if (hurryTimer !== null) {
      clearTimeout(hurryTimer)
      hurryTimer = null
    }
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function findPlayer(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return players[i]
    }
    return null
  }

  function slotIndex(players, id) {
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === id) return i % 8
    }
    return 0
  }

  function hasId(list, id) {
    if (!list) return false
    for (var i = 0; i < list.length; i++) {
      if (list[i] === id) return true
    }
    return false
  }

  function splitQuestion(text) {
    if (typeof text !== 'string') return { lead: "Who's most likely to\u2026", body: '' }
    var match = PREFIX_RE.exec(text)
    if (!match) return { lead: "Who's most likely to\u2026", body: text }
    var rest = text.slice(match[0].length)
    return {
      lead: "Who's most likely to\u2026",
      body: rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : text
    }
  }

  function voteWord(n) {
    return n === 1 ? '1 vote' : String(n) + ' votes'
  }

  function formatNames(players, ids) {
    var names = []
    for (var i = 0; i < ids.length; i++) {
      var p = findPlayer(players, ids[i])
      if (p) names.push(ctx.name(p))
    }
    if (names.length === 0) return ''
    if (names.length === 1) return names[0]
    if (names.length === 2) return names[0] + ' & ' + names[1]
    return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1]
  }

  function introSubtitle(view) {
    var secretOk = view.players && view.players.length >= 5
    return secretOk
      ? String(view.total) + ' questions \u00b7 Votes stay secret'
      : String(view.total) + ' questions \u00b7 Tap who fits best'
  }

  function keyFor(view) {
    var countLen = view.counts ? view.counts.length : 0
    var winKey = view.winners ? view.winners.join(',') : ''
    var candLen = view.candidates ? view.candidates.length : 0
    return String(view.stageNumber) + ':' + String(view.phase) + ':' + String(candLen) + ':' + String(countLen) + ':' + winKey
  }

  function drawIntro(view) {
    var stage = ctx.el('div', 'lk-center')
    var icon = ctx.art('icon.svg', "Who's Most Likely To")
    icon.className = 'lk-intro-icon'
    var sub = ctx.el('p', 'lk-intro-sub', introSubtitle(view))
    stage.appendChild(icon)
    stage.appendChild(ctx.el('p', 'lk-eyebrow', "Who's most likely to\u2026"))
    stage.appendChild(ctx.el('h1', 'lk-intro-title', 'Tap who!'))
    stage.appendChild(sub)
    root.appendChild(stage)
    refs = { introSub: sub }
  }

  function drawPrompt(view) {
    var parts = splitQuestion(view.question)
    var stage = ctx.el('div', 'lk-center')
    var card = ctx.el('div', 'lk-prompt-card')
    card.appendChild(ctx.el('p', 'lk-eyebrow', parts.lead))
    card.appendChild(ctx.el('h1', 'lk-prompt-text', parts.body))
    stage.appendChild(card)
    stage.appendChild(ctx.el('p', 'lk-prompt-foot', 'Read it out loud, then vote!'))
    root.appendChild(stage)
  }

  function drawVote(view) {
    var parts = splitQuestion(view.question)
    var wrap = ctx.el('div', 'lk-vote-wrap')

    var header = ctx.el('div', 'lk-banner')
    header.appendChild(ctx.el('p', 'lk-eyebrow', parts.lead))
    header.appendChild(ctx.el('h1', 'lk-banner-q', parts.body))
    wrap.appendChild(header)

    var n = view.candidates.length
    var rosterCls = 'lk-roster'
    if (n === 5) rosterCls += ' is-five'
    else if (n === 6) rosterCls += ' is-six'
    else if (n >= 7) rosterCls += ' is-eight'
    var roster = ctx.el('div', rosterCls)
    var nameNodes = []
    for (var i = 0; i < view.candidates.length; i++) {
      var id = view.candidates[i]
      var player = findPlayer(view.players, id)
      if (!player) continue
      var slot = slotIndex(view.players, id)
      var tile = ctx.el('div', 'lk-tile lk-slot-' + String(slot))
      var band = ctx.el('div', 'lk-tile-band')
      var img = ctx.art(player.avatar, ctx.name(player))
      img.className = 'lk-tile-avatar'
      var nm = ctx.el('div', 'lk-tile-name', ctx.name(player))
      tile.appendChild(band)
      tile.appendChild(img)
      tile.appendChild(nm)
      roster.appendChild(tile)
      nameNodes.push({ id: id, el: nm })
    }
    wrap.appendChild(roster)

    var meter = ctx.el('div', 'lk-meter')
    var dots = ctx.el('div', 'lk-dots')
    var label = ctx.el('div', 'lk-meter-text', '')
    meter.appendChild(dots)
    meter.appendChild(label)
    wrap.appendChild(meter)

    root.appendChild(wrap)
    refs = {
      nameNodes: nameNodes,
      meter: meter,
      dots: dots,
      label: label,
      done: 0,
      total: 0
    }
  }

  function setMeterText(urgent) {
    if (!refs || !refs.meter) return
    refs.meter.className = urgent ? 'lk-meter is-urgent' : 'lk-meter'
    if (urgent) {
      refs.label.textContent = 'Hurry! ' + String(refs.done) + ' of ' + String(refs.total) + ' voted'
      return
    }
    var suffix = refs.total >= 5 ? ' \u00b7 Votes stay secret' : ''
    refs.label.textContent = String(refs.done) + ' of ' + String(refs.total) + ' voted' + suffix
  }

  function refreshVote(view) {
    if (!refs) return
    for (var i = 0; i < refs.nameNodes.length; i++) {
      var p = findPlayer(view.players, refs.nameNodes[i].id)
      if (p) refs.nameNodes[i].el.textContent = ctx.name(p)
    }

    var total = view.voterCount || 0
    var done = view.votedCount || 0
    refs.done = done
    refs.total = total

    clear(refs.dots)
    for (var d = 0; d < total; d++) {
      refs.dots.appendChild(ctx.el('span', d < done ? 'lk-dot is-filled' : 'lk-dot'))
    }

    clearHurry()
    var urgent = typeof view.timeLeftMs === 'number' && view.timeLeftMs <= HURRY_MS
    setMeterText(urgent)
    if (!urgent && typeof view.timeLeftMs === 'number' && isFinite(view.timeLeftMs)) {
      hurryTimer = setTimeout(function () {
        hurryTimer = null
        setMeterText(true)
      }, view.timeLeftMs - HURRY_MS)
    }
  }

  function drawArena(view) {
    var isShow = view.phase === 'show'
    var counts = view.counts || []
    var winners = view.winners || []
    var parts = splitQuestion(view.question)

    var wrap = ctx.el('div', isShow ? 'lk-arena-wrap is-show' : 'lk-arena-wrap is-tally')

    // Top banner: question during tally; crowned title banner during show!
    var top = ctx.el('div', 'lk-banner')
    if (!isShow) {
      top.appendChild(ctx.el('p', 'lk-eyebrow', 'Counting the votes\u2026'))
      top.appendChild(ctx.el('h1', 'lk-banner-q', parts.body))
    } else if (winners.length === 0) {
      top.appendChild(ctx.el('p', 'lk-eyebrow', parts.body))
      top.appendChild(ctx.el('h1', 'lk-banner-q', view.hadVotes ? 'Next question coming up\u2026' : 'No votes this round!'))
    } else {
      top.appendChild(ctx.el('p', 'lk-eyebrow', parts.body))
      var awardRow = ctx.el('div', 'lk-award-row')
      awardRow.appendChild(ctx.el('span', 'lk-award-badge', view.title))
      var topVotes = 0
      for (var t = 0; t < counts.length; t++) {
        if (counts[t].count > topVotes) topVotes = counts[t].count
      }
      var whoText = formatNames(view.players, winners)
      var subText
      if (winners.length >= 4) {
        subText = String(winners.length) + '-way tie! \u00b7 ' + voteWord(topVotes) + ' each'
      } else if (winners.length > 1) {
        subText = 'Tie! ' + whoText + ' \u00b7 ' + voteWord(topVotes) + ' each'
      } else {
        subText = whoText + ' \u00b7 ' + voteWord(topVotes)
      }
      awardRow.appendChild(ctx.el('span', 'lk-award-who', subText))
      top.appendChild(awardRow)
    }
    wrap.appendChild(top)

    if (isShow && winners.length === 0) {
      var empty = ctx.el('div', 'lk-empty-show')
      var msg = view.hadVotes
        ? 'Someone left mid-reveal \u2014 on to the next one!'
        : 'Nobody wanted to point fingers! Next question coming up\u2026'
      empty.appendChild(ctx.el('p', 'lk-empty-copy', msg))
      wrap.appendChild(empty)
      root.appendChild(wrap)
      return
    }

    var maxCount = 1
    for (var m = 0; m < counts.length; m++) {
      if (counts[m].count > maxCount) maxCount = counts[m].count
    }

    var many = counts.length >= 6
    var stage = ctx.el('div', many ? 'lk-arena is-many' : 'lk-arena')

    for (var i = 0; i < counts.length; i++) {
      var item = counts[i]
      var player = findPlayer(view.players, item.id)
      if (!player) continue
      var slot = slotIndex(view.players, item.id)
      var isWinner = isShow && hasId(winners, item.id)
      var ratio = item.count / maxCount

      // Nobody is greyed out or shrunk: everyone stays full brightness and >= 1.0x size.
      var colCls = 'lk-col lk-slot-' + String(slot) + (isWinner ? ' is-winner' : '')
      var col = ctx.el('div', colCls)

      var riser = ctx.el('div', 'lk-riser')

      var figure = ctx.el('div', 'lk-figure')
      var scale = item.count === 0 ? 1.0 : (many ? (1.04 + ratio * 0.24) : (1.06 + ratio * 0.34))
      var figureInner = ctx.el('div', 'lk-figure-inner')
      figureInner.style.transform = 'scale(' + scale.toFixed(2) + ')'

      if (isWinner) {
        var crown = ctx.art('crown.svg', 'Winner crown')
        crown.className = 'lk-col-crown'
        figureInner.appendChild(crown)
      }

      var avatar = ctx.art(player.avatar, ctx.name(player))
      avatar.className = 'lk-col-avatar'
      figureInner.appendChild(avatar)

      figure.appendChild(figureInner)
      riser.appendChild(figure)

      // No zeros: only display vote count pill when a player received at least 1 vote.
      if (item.count > 0) {
        riser.appendChild(ctx.el('div', isWinner ? 'lk-count-pill is-winner' : 'lk-count-pill', String(item.count)))
      }

      var pillar = ctx.el('div', 'lk-pillar')
      var hVh = item.count === 0 ? 3.2 : (many ? (7 + ratio * 15) : (8 + ratio * 18))
      pillar.style.height = hVh.toFixed(1) + 'vh'
      riser.appendChild(pillar)

      col.appendChild(riser)
      col.appendChild(ctx.el('div', 'lk-col-name', ctx.name(player)))
      stage.appendChild(col)
    }

    wrap.appendChild(stage)
    root.appendChild(wrap)
  }

  function update(view) {
    var key = keyFor(view)
    if (key !== drawnKey) {
      clearHurry()
      drawnKey = key
      refs = null
      clear(root)
      if (view.phase === 'intro') drawIntro(view)
      else if (view.phase === 'prompt') drawPrompt(view)
      else if (view.phase === 'vote') drawVote(view)
      else drawArena(view)
    }
    if (view.phase === 'intro' && refs && refs.introSub) {
      refs.introSub.textContent = introSubtitle(view)
    }
    if (view.phase === 'vote') refreshVote(view)
  }

  HafaGames.add('likely', {
    mount: function (to, tools) {
      clearHurry()
      root = to
      ctx = tools
      drawnKey = null
      refs = null
    },
    update: update,
    unmount: function () {
      clearHurry()
      root = null
      ctx = null
      drawnKey = null
      refs = null
    }
  })
}())
