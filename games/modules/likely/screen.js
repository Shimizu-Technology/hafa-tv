/* TV panel for Who's Most Likely To (`likely`).
 * Old-browser-safe ES5: var and function only, textContent only, no arrow functions or template strings.
 */
(function () {
  'use strict'

  var PREFIX_RE = /^who['\u2019]s most likely to\s+/i
  var root = null
  var ctx = null
  var drawnKey = null
  var refs = null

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
      names.push(p ? ctx.name(p) : 'A player')
    }
    if (names.length === 0) return ''
    if (names.length === 1) return names[0]
    if (names.length === 2) return names[0] + ' & ' + names[1]
    return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1]
  }

  function keyFor(view) {
    var countLen = view.counts ? view.counts.length : 0
    var winLen = view.winners ? view.winners.length : 0
    var candLen = view.candidates ? view.candidates.length : 0
    return String(view.stageNumber) + ':' + String(view.phase) + ':' + String(candLen) + ':' + String(countLen) + ':' + String(winLen)
  }

  function drawIntro(view) {
    var stage = ctx.el('div', 'lk-center')
    var icon = ctx.art('icon.svg', "Who's Most Likely To")
    icon.className = 'lk-intro-icon'
    stage.appendChild(icon)
    stage.appendChild(ctx.el('p', 'lk-eyebrow', "Who's most likely to\u2026"))
    stage.appendChild(ctx.el('h1', 'lk-intro-title', 'Point your phone!'))
    stage.appendChild(ctx.el('p', 'lk-intro-sub', String(view.total) + ' questions \u00b7 Votes stay secret'))
    root.appendChild(stage)
  }

  function drawPrompt(view) {
    var parts = splitQuestion(view.question)
    var stage = ctx.el('div', 'lk-center')
    var card = ctx.el('div', 'lk-prompt-card')
    card.appendChild(ctx.el('p', 'lk-eyebrow', parts.lead))
    card.appendChild(ctx.el('h1', 'lk-prompt-text', parts.body))
    stage.appendChild(card)
    stage.appendChild(ctx.el('p', 'lk-prompt-foot', 'Get ready to vote on your phone!'))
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
      label: label
    }
  }

  function refreshVote(view) {
    if (!refs) return
    for (var i = 0; i < refs.nameNodes.length; i++) {
      var p = findPlayer(view.players, refs.nameNodes[i].id)
      if (p) refs.nameNodes[i].el.textContent = ctx.name(p)
    }

    var total = view.voterCount || 0
    var done = view.votedCount || 0
    clear(refs.dots)
    for (var d = 0; d < total; d++) {
      refs.dots.appendChild(ctx.el('span', d < done ? 'lk-dot is-filled' : 'lk-dot'))
    }

    var urgent = typeof view.timeLeftMs === 'number' && view.timeLeftMs <= 5000
    refs.meter.className = urgent ? 'lk-meter is-urgent' : 'lk-meter'
    refs.label.textContent = urgent
      ? 'Hurry! ' + String(done) + ' of ' + String(total) + ' voted'
      : String(done) + ' of ' + String(total) + ' voted \u00b7 Votes stay secret'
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
      top.appendChild(ctx.el('h1', 'lk-banner-q', 'No votes this round!'))
    } else {
      top.appendChild(ctx.el('p', 'lk-eyebrow', parts.body))
      var awardRow = ctx.el('div', 'lk-award-row')
      awardRow.appendChild(ctx.el('span', 'lk-award-badge', view.title))
      var topVotes = 0
      for (var t = 0; t < counts.length; t++) {
        if (counts[t].count > topVotes) topVotes = counts[t].count
      }
      var whoText = formatNames(view.players, winners)
      var subText = winners.length > 1
        ? 'Tie! ' + whoText + ' \u00b7 ' + voteWord(topVotes) + ' each'
        : whoText + ' \u00b7 ' + voteWord(topVotes)
      awardRow.appendChild(ctx.el('span', 'lk-award-who', subText))
      top.appendChild(awardRow)
    }
    wrap.appendChild(top)

    if (isShow && winners.length === 0) {
      var empty = ctx.el('div', 'lk-empty-show')
      empty.appendChild(ctx.el('p', 'lk-empty-copy', 'Nobody wanted to point fingers! Next question coming up\u2026'))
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
      var slot = slotIndex(view.players, item.id)
      var isWinner = isShow && hasId(winners, item.id)
      var ratio = item.count / maxCount

      var colCls = 'lk-col lk-slot-' + String(slot)
      if (isWinner) colCls += ' is-winner'
      else if (isShow) colCls += ' is-other'

      var col = ctx.el('div', colCls)

      // Growing animal riding RIGHT on top of its rising vote pillar!
      var riser = ctx.el('div', 'lk-riser')

      var figure = ctx.el('div', 'lk-figure')
      // Scale avatar proportionally to votes: 0.84 for 0 votes up to 1.46 for the leader!
      var scale = item.count === 0 ? 0.84 : (0.98 + ratio * 0.48)
      var figureInner = ctx.el('div', 'lk-figure-inner')
      figureInner.style.transform = 'scale(' + scale.toFixed(2) + ')'

      if (isWinner) {
        var crown = ctx.art('crown.svg', 'Winner crown')
        crown.className = 'lk-col-crown'
        figureInner.appendChild(crown)
      }

      if (player) {
        var avatar = ctx.art(player.avatar, ctx.name(player))
        avatar.className = 'lk-col-avatar'
        figureInner.appendChild(avatar)
      } else {
        figureInner.appendChild(ctx.el('div', 'lk-col-left-badge', '?'))
      }

      figure.appendChild(figureInner)
      riser.appendChild(figure)

      // Vote count pill sits directly between the animal and its pillar
      riser.appendChild(ctx.el('div', isWinner ? 'lk-count-pill is-winner' : 'lk-count-pill', String(item.count)))

      // Patterned growing pillar directly underneath (2.6vh for 0 votes up to 27vh for max votes!)
      var pillar = ctx.el('div', 'lk-pillar')
      var hVh = item.count === 0 ? 2.6 : (7.5 + ratio * 19.5)
      pillar.style.height = hVh.toFixed(1) + 'vh'
      riser.appendChild(pillar)

      col.appendChild(riser)

      // Name below floor line
      col.appendChild(ctx.el('div', 'lk-col-name', player ? ctx.name(player) : 'Left'))
      stage.appendChild(col)
    }

    wrap.appendChild(stage)
    root.appendChild(wrap)
  }

  function drawWrap() {
    var stage = ctx.el('div', 'lk-center')
    var crown = ctx.art('crown.svg', 'Final titles')
    crown.className = 'lk-intro-icon'
    stage.appendChild(crown)
    stage.appendChild(ctx.el('h1', 'lk-intro-title', 'Counting up your titles\u2026'))
    root.appendChild(stage)
  }

  function update(view) {
    var key = keyFor(view)
    if (key !== drawnKey) {
      drawnKey = key
      refs = null
      clear(root)
      if (view.phase === 'intro') drawIntro(view)
      else if (view.phase === 'prompt') drawPrompt(view)
      else if (view.phase === 'vote') drawVote(view)
      else if (view.phase === 'tally' || view.phase === 'show') drawArena(view)
      else drawWrap()
    }
    if (view.phase === 'vote') refreshVote(view)
  }

  HafaGames.add('likely', {
    mount: function (to, tools) {
      root = to
      ctx = tools
      drawnKey = null
      refs = null
    },
    update: update,
    unmount: function () {
      root = null
      ctx = null
      drawnKey = null
      refs = null
    }
  })
}())
