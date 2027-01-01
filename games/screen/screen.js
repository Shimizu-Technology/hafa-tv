/* Hafa TV big screen client (TV and party mode, TV-safe ES5 script style).
 * Connects to /stream for room, state, beat, drawing, draw, clear events.
 * Uses textContent only for every dynamic string.
 */
(function (root) {
  'use strict'

  var DRAW_COLORS = ['#1A2332', '#EF4B4C', '#E8A800', '#24934A', '#2174C9', '#8F4E24']
  var LINE_WIDTH_UNITS = 14
  var CANVAS_UNITS = 1000
  var SILENCE_TIMEOUT_MS = 9000
  var RECONNECT_DELAYS = [1000, 2000, 4000]
  var CONTROLS_HIDE_MS = 4000
  var MODAL_AUTO_CLOSE_MS = 15000
  var HOWTO_MAX_MS = 15000
  var DOUBLE_TAP_GUARD_MS = 450
  var RESULTS_GUARD_MS = 1500
  var JOIN_GUARD_MS = 700
  var TASTE_GAMES = 18
  var INVITE = 'Point your phone\u2019s camera here to join'
  // The two games without a game.json. What's in braces is a field of the view with somebody's id.
  var DOING = {
    'match-countdown': 'Everybody: tap the same picture on your phone',
    'match-question': 'Everybody: tap the same picture on your phone',
    'draw-ready': '{drawerId} draws on their phone. The rest guess',
    'draw-watch': '{drawerId} draws on their phone. The rest guess',
    'draw-guess': 'Everybody else: tap what it is on your phone'
  }
  var HOWTO_HINT = 'Starts by itself. Ready now? Press OK.'
  var PENDING_SIGNAL_TIMEOUT_MS = 3500
  var SAFE_KEY_RE = /^[a-z0-9][a-z0-9-]*$/
  var SAFE_ICON_RE = /^\/(?:games\/[a-z0-9-]+\/(?:[a-z0-9-]+\/)?|art\/|look\/icons\/)[a-z0-9-]+\.svg$/
  var SAFE_ART_RE = /^\/art\/[a-z0-9-]+\.svg$/
  var SVG_NS = 'http://www.w3.org/2000/svg'

  var AVATAR_NAMES = {
    'avatar-01': 'Lion',
    'avatar-02': 'Bear',
    'avatar-03': 'Monkey',
    'avatar-04': 'Elephant',
    'avatar-05': 'Rabbit',
    'avatar-06': 'Frog',
    'avatar-07': 'Owl',
    'avatar-08': 'Penguin',
    'avatar-09': 'Panda',
    'avatar-10': 'Giraffe',
    'avatar-11': 'Tiger',
    'avatar-12': 'Whale'
  }

  var PANEL_AGAIN_MS = 2000

  var PLAYER_COLORS = [
    { slot: 0, id: 'coral', hex: '#C72646', light: '#FF8096' },
    { slot: 1, id: 'sky', hex: '#1294F0', light: '#7CCBFF' },
    { slot: 2, id: 'marigold', hex: '#B58E00', light: '#FFD13B' },
    { slot: 3, id: 'orchid', hex: '#7149F5', light: '#BBA3FF' },
    { slot: 4, id: 'lagoon', hex: '#007C70', light: '#6BEAD6' },
    { slot: 5, id: 'hibiscus', hex: '#F0489A', light: '#FF99CB' },
    { slot: 6, id: 'mint', hex: '#1FA65E', light: '#7CE8A8' },
    { slot: 7, id: 'amber', hex: '#D96B00', light: '#FFB56B' }
  ]

  function playerColorOf(player) {
    var slot = player && typeof player.colorSlot === 'number' ? player.colorSlot : 0
    return PLAYER_COLORS[slot] || PLAYER_COLORS[0]
  }

  var WALL_PEEK = 44

  // The wall in two parts. Each game says which it's in, on its tile too.
  var GAME_USES = [
    { id: 'camera', heading: 'Move: uses the camera', spoken: 'uses the camera' },
    { id: 'phones', heading: 'Phones: no camera', spoken: 'played on phones' }
  ]
  var GAME_FILTERS = [
    { id: 'all', label: 'All', has: function () { return true } },
    { id: 'camera', label: 'Camera', has: function (game) { return game.uses === 'camera' } },
    { id: 'phones', label: 'Phones', has: function (game) { return game.uses === 'phones' } },
    { id: 'alone', label: 'Just me', has: function (game) { return game.alone } },
    { id: 'little', label: 'Little kids', has: function (game) { return game.group === 'little' } },
    { id: 'grown', label: 'Teens and adults', has: function (game) { return game.group === 'grown' } }
  ]

  // A new game's screen.js calls HafaGames.add(id, { mount, update, unmount }) when it loads, and a live
  // game's has scene, frame and draw as well (live/tv.js).
  var gamePanels = {}
  root.HafaGames = {
    add: function (id, panel) { gamePanels[id] = panel }
  }

  function avatarLabel(key) {
    if (key && Object.prototype.hasOwnProperty.call(AVATAR_NAMES, key)) {
      return AVATAR_NAMES[key]
    }
    return 'Player'
  }

  function artLabel(key) {
    if (typeof key !== 'string' || !key) return 'Picture'
    if (Object.prototype.hasOwnProperty.call(AVATAR_NAMES, key)) {
      return AVATAR_NAMES[key]
    }
    var parts = key.split('-')
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].length > 0) {
        parts[i] = parts[i].charAt(0).toUpperCase() + parts[i].slice(1)
      }
    }
    return parts.join(' ')
  }

  function safeArtSrc(key) {
    if (typeof key !== 'string' || !SAFE_KEY_RE.test(key)) return ''
    return '/art/' + key + '.svg'
  }

  function safeIconSrc(src) {
    if (typeof src !== 'string' || !SAFE_ICON_RE.test(src)) return ''
    return src
  }

  // One of a game's own pictures, or one that all games share.
  function safePictureSrc(src) {
    return safeIconSrc(src) || (typeof src === 'string' && SAFE_ART_RE.test(src) ? src : '')
  }

  // "You beat the computer 3 to 1." is for whoever played alone. With somebody else here too it has the name.
  function againstWords(view, standings) {
    var text = view.moment.text
    var played = (view.moment.ids || [])[0]
    var others = (view.players || []).some(function (player) { return player.id !== played })
    var who = standings.filter(function (entry) { return entry.id === played })[0]
    return others && who ? text.replace(/^You\b/, function () { return playerDisplayName(who) }) : text
  }

  function playerDisplayName(player) {
    if (player && typeof player.name === 'string' && player.name.length > 0) {
      return player.name
    }
    return avatarLabel(player && player.avatar)
  }

  function reconnectDelay(attempt) {
    var idx = attempt < 0 ? 0 : attempt
    if (idx >= RECONNECT_DELAYS.length) return RECONNECT_DELAYS[RECONNECT_DELAYS.length - 1]
    return RECONNECT_DELAYS[idx]
  }

  function whyNotText(game, connectedCount) {
    if (!game || game.ok) return ''
    if (game.why === 'photos') return game.short ? 'Add ' + game.short.more + (game.short.more === 1 ? ' photo' : ' photos') : 'Needs photos'
    if (game.why === 'words') return 'Needs words'
    return 'Needs ' + peopleMissing(game, connectedCount) + ' more'
  }

  // How many more people this game needs. People whose phone isn't here don't count.
  function peopleMissing(game, connectedCount) {
    var min = typeof game.min === 'number' ? game.min : 1
    return Math.max(1, min - (connectedCount || 0))
  }

  // What's missing, and what to do about it.
  function whyNotFullText(game, connectedCount) {
    if (!game || game.ok) return ''
    if (game.why === 'photos') return game.short ? 'Needs ' + game.short.what : 'Needs family photos. Choose them on a phone, under Photos.'
    if (game.why === 'words') return 'There are no words for it on this TV yet.'
    var missing = peopleMissing(game, connectedCount)
    return missing === 1
      ? '1 more person needed. They point their camera at the TV.'
      : missing + ' more people needed. They point their camera at the TV.'
  }

  // The address as somebody types it.
  function shortAddress(address) {
    return typeof address === 'string' ? address.replace(/^https?:\/\//, '').replace(/\/$/, '') : ''
  }

  function isHere(player) {
    return Boolean(player && player.connected !== false && !player.away)
  }

  // Nobody is in, or every phone that was has gone away. A phone that locked a moment ago is still in.
  function isNobodyIn(view) {
    var players = (view && Array.isArray(view.players)) ? view.players : []
    return !players.some(function (player) { return player && !player.away })
  }

  // Nobody is in, and nothing can be played without a phone. With the house's camera there's always something.
  function isEmpty(view) {
    return isNobodyIn(view) && !normalizeTvSetup(view).games.some(function (game) { return game.ok })
  }

  // It was played to its end, also by people who have no phone and so no place.
  function isPlayedOut(view) {
    return Boolean(view.moment) && view.endReason === 'completed'
  }

  // Whoever comes in after everybody left has no scores to go back to.
  function hasScores(view) {
    return Boolean(view && ((view.standings && view.standings.length > 0) || isPlayedOut(view)))
  }

  // A game is on: how to play, or a round.
  function isGameScreen(screen) {
    return screen === 'how-to' || isRoundScreen(screen)
  }

  // Between two rounds, which whoever is there may end.
  function isRest(view) {
    return Boolean(view && view.panel && view.panel.step === 'rest' && view.canSkip)
  }

  function isRoundScreen(screen) {
    return screen === 'panel' || /^(match|draw)-/.test(screen || '')
  }

  function countConnected(players) {
    var count = 0
    if (!Array.isArray(players)) return 0
    for (var i = 0; i < players.length; i++) {
      if (isHere(players[i])) count += 1
    }
    return count
  }

  function buildV1Options(chosen, settings, packs) {
    var rows = []
    if (chosen === 'match') {
      if (Array.isArray(packs) && packs.length > 1) {
        var packVals = []
        for (var i = 0; i < packs.length; i++) {
          packVals.push({ value: packs[i].id, label: packs[i].title })
        }
        rows.push({
          key: 'pack',
          label: 'Cards',
          value: settings.pack || packs[0].id,
          values: packVals
        })
      }
      rows.push({
        key: 'matchLength',
        label: 'Length',
        value: settings.matchLength || 'normal',
        values: [
          { value: 'short', label: 'Short' },
          { value: 'normal', label: 'Normal' },
          { value: 'long', label: 'Long' }
        ]
      })
      rows.push({
        key: 'time',
        label: 'Time',
        value: settings.time || 'normal',
        values: [
          { value: 'normal', label: 'Normal' },
          { value: 'relaxed', label: 'Relaxed' }
        ]
      })
    } else if (chosen === 'draw') {
      rows.push({
        key: 'drawLength',
        label: 'Length',
        value: settings.drawLength || 'once',
        values: [
          { value: 'once', label: 'One each' },
          { value: 'twice', label: 'Two each' }
        ]
      })
      rows.push({
        key: 'time',
        label: 'Time',
        value: settings.time || 'normal',
        values: [
          { value: 'normal', label: 'Normal' },
          { value: 'relaxed', label: 'Relaxed' }
        ]
      })
    }
    return rows.slice(0, 3)
  }

  function normalizeTvSetup(view) {
    var setup = (view && view.setup) || {}
    var players = (view && view.players) || []
    var connected = countConnected(players)
    var isV2 = setup.v === 2 || typeof setup.chosen === 'string' || Array.isArray(setup.options) || Array.isArray(setup.games)
    var chosen = setup.chosen || setup.game || (setup.settings && setup.settings.game) || 'match'
    if (view && view.stage === 'choosing') chosen = view.game // Over a game it's the one that's on.

    var rawGames = Array.isArray(setup.games) && setup.games.length > 0 ? setup.games : null
    var games = []
    if (rawGames) {
      for (var i = 0; i < rawGames.length; i++) {
        var g = rawGames[i]
        if (!g || typeof g.id !== 'string') continue
        games.push({
          id: g.id,
          title: g.title || g.id,
          group: g.group || 'everyone',
          min: typeof g.min === 'number' ? g.min : 1,
          max: typeof g.max === 'number' ? g.max : 8,
          uses: g.uses === 'camera' ? 'camera' : 'phones',
          count: g.count || '',
          plays: g.plays || '',
          alone: Boolean(g.alone),
          ok: Boolean(g.ok),
          why: g.why || null,
          short: g.short || null,
          icon: g.icon || null
        })
      }
    } else {
      games.push({
        id: 'match',
        title: 'Picture Match-Up',
        group: 'little',
        min: 1,
        max: 8,
        uses: 'phones',
        count: '1 to 8',
        plays: '1 to 8 players',
        alone: false,
        ok: connected >= 1,
        why: connected < 1 ? 'players' : null,
        icon: null
      })
      games.push({
        id: 'draw',
        title: 'Draw and Guess',
        group: 'everyone',
        min: 2,
        max: 8,
        uses: 'phones',
        count: '2 to 8',
        plays: '2 to 8 players',
        alone: false,
        ok: connected >= 2,
        why: connected < 2 ? 'players' : null,
        icon: null
      })
    }

    var options = []
    if (Array.isArray(setup.options)) {
      for (var j = 0; j < setup.options.length && options.length < 3; j++) {
        var row = setup.options[j]
        if (!row || !Array.isArray(row.values) || row.values.length <= 1) continue
        options.push(row)
      }
    } else {
      var settings = setup.settings || { game: chosen, pack: 'kids', matchLength: 'normal', drawLength: 'once', time: 'normal' }
      var packs = setup.packs || (view && view.packs) || []
      options = buildV1Options(chosen, settings, packs)
    }

    var chosenGame = null
    for (var k = 0; k < games.length; k++) {
      if (games[k].id === chosen) {
        chosenGame = games[k]
        break
      }
    }
    if (!chosenGame && games.length > 0) {
      chosenGame = games[0]
      chosen = chosenGame.id
    }

    return {
      v: isV2 ? 2 : 1,
      chosen: chosen,
      chosenGame: chosenGame,
      games: games,
      options: options,
      connected: connected,
      needed: chosenGame ? chosenGame.min : (typeof setup.needed === 'number' ? setup.needed : 1)
    }
  }

  // The server sends the games in the order of the shelf.
  function sectionsOf(games) {
    var result = []
    for (var i = 0; i < GAME_USES.length; i++) {
      var mine = games.filter(function (game) { return game.uses === GAME_USES[i].id })
      if (mine.length > 0) result.push({ id: GAME_USES[i].id, heading: GAME_USES[i].heading, spoken: GAME_USES[i].spoken, games: mine })
    }
    return result
  }

  // A filter without a game isn't offered.
  function filtersOf(games) {
    return GAME_FILTERS.filter(function (filter) { return games.some(filter.has) })
  }

  // A section's games in lines of at most five, as even as they go: 7 are 4 and 3.
  var MAX_IN_LINE = 5
  function wallLines(games) {
    var count = Math.ceil(games.length / MAX_IN_LINE)
    var longest = Math.ceil(games.length / count)
    var lines = []
    for (var i = 0; i < games.length;) {
      var left = count - lines.length
      var take = Math.min(longest, Math.ceil((games.length - i) / left))
      lines.push(games.slice(i, i + take))
      i += take
    }
    return lines
  }

  function signalForChoose(setup, gameId) {
    return (setup && setup.v === 2) ? 'Choose ' + gameId : 'Set game ' + gameId
  }

  function signalForOption(setup, gameId, key, value) {
    return (setup && setup.v === 2) ? 'Set ' + gameId + ' ' + key + ' ' + value : 'Set ' + key + ' ' + value
  }

  function signalForStart(setup, gameId) {
    var id = gameId || (setup && setup.chosen) || ''
    return (setup && setup.v === 2 && id) ? 'Start ' + id : 'Start game'
  }

  function signalForContinue(setup, gameId) {
    var id = gameId || (setup && setup.chosen) || ''
    return id ? 'Continue ' + id : ((setup && setup.v === 2) ? 'Continue' : 'Start game')
  }

  // A game without points sends null for every score. Somebody who only watched has none either, and takes nobody else's away.
  function hasPlaces(standings) {
    return standings.length === 0 || standings.some(function (entry) { return entry.score !== null })
  }

  function resultsWinnerLine(view) {
    var standings = (view && Array.isArray(view.standings)) ? view.standings : []
    var hasPoints = hasPlaces(standings)
    var winners = []
    var i
    if (view && view.moment && Array.isArray(view.moment.ids) && view.moment.ids.length > 0) {
      for (var m = 0; m < view.moment.ids.length; m++) {
        for (i = 0; i < standings.length; i++) {
          if (standings[i].id === view.moment.ids[m]) winners.push(standings[i])
        }
      }
    }
    if (isNobodyIn(view) && view && !isPlayedOut(view) &&
        (view.endReason === 'everyone-left' || view.endReason === 'too-few-players' || !standings.length)) {
      return { title: 'Everybody left', reason: 'Point your phone\u2019s camera at the TV to play again', winners: [], hideList: true }
    }
    // One line says how it went against the computer. Points beside it would only seem to disagree.
    if (view && view.againstComputer && view.moment) {
      return {
        title: againstWords(view, standings),
        reason: '',
        winners: standings.filter(function (entry) { return entry.place === 1 }),
        hideList: true
      }
    }
    var titled = Boolean(view && view.moment && view.moment.title)
    if (hasPoints && !titled && standings.length > 0 && standings.every(function (entry) { return !entry.score })) {
      return { title: 'No points this time', reason: standings.length > 1 ? 'So nobody won.' : '', winners: [], noPlaces: true }
    }
    if (!hasPoints) {
      var noPointsReason = ''
      if (view && view.moment && typeof view.moment.text === 'string' && view.moment.text.length > 0) {
        noPointsReason = view.moment.text
      }
      return { title: (view && view.moment && view.moment.title) || 'Results', reason: noPointsReason, winners: winners }
    }
    if (winners.length === 0) {
      for (i = 0; i < standings.length; i++) {
        if (standings[i].place === 1) winners.push(standings[i])
      }
    }
    if (winners.length === 0 && standings.length > 0) {
      winners.push(standings[0])
    }
    var names = []
    for (i = 0; i < winners.length; i++) {
      names.push(playerDisplayName(winners[i]))
    }
    var firstScore = standings.length > 0 ? standings[0].score : null
    var allFirst = winners.length > 0 && winners.every(function (w) {
      return w.place !== undefined ? w.place === 1 : (firstScore !== null && w.score === firstScore)
    })
    var whoList = names.length === 1
      ? names[0]
      : (names.length === 2
        ? (names[0] + ' & ' + names[1])
        : (names.length > 2 ? (names.slice(0, 2).join(', ') + ' +' + (names.length - 2)) : ''))
    var reason = ''
    if (view && view.moment && typeof view.moment.text === 'string' && view.moment.text.length > 0) {
      reason = view.moment.text
    } else if (winners.length > 0) {
      var top = winners[0]
      if (top.note) {
        reason = top.note
      } else {
        reason = String(top.score || 0) + (top.score === 1 ? ' point' : ' points')
      }
    } else if (view && view.endMessage) {
      reason = view.endMessage
    }
    var title = ''
    if (names.length === 1 && allFirst) {
      title = names[0] + ' won!'
    } else if (names.length === 2 && allFirst) {
      title = names[0] + ' & ' + names[1] + ' tied for 1st!'
    } else if (names.length > 2 && allFirst) {
      title = names.slice(0, 2).join(', ') + ' +' + (names.length - 2) + ' tied!'
    } else if (whoList) {
      // Someone who played alone knows who that was.
      title = !reason ? whoList : (standings.length === 1 ? reason : whoList + ': ' + reason)
      reason = ''
    } else {
      title = 'Game finished'
    }
    // The game says it better: a team won, and not everybody in it by themselves.
    if (view && view.moment && typeof view.moment.title === 'string' && view.moment.title) {
      title = view.moment.title
      reason = view.moment.text
    }
    // Beaten by the computer, or level with it: nobody has a place, so there's no winner's face either.
    var faces = winners.filter(function (w) { return w.place !== null })
    return { title: title, reason: reason, winners: faces }
  }

  function screenForView(view) {
    if (!view || typeof view !== 'object') return 'connecting'
    if (view.status === 'closed') return 'closed'
    if (view.before) return 'before'
    if (view.status === 'lobby') return 'lobby'
    if (view.status === 'results') return 'results'
    if (view.status === 'how-to' || view.howTo || (view.status === 'playing' && (view.stage === 'how-to' || view.stage === 'howto'))) {
      return 'how-to'
    }
    if (view.status === 'playing') {
      if (view.stage === 'choosing') return 'choosing' // The games, over the one that's on. That one waits.
      if (Object.prototype.hasOwnProperty.call(view, 'panel')) return 'panel'
      if (view.game === 'match') {
        if (view.stage === 'get-ready') return 'match-countdown'
        if (view.stage === 'question') return 'match-question'
        if (view.stage === 'reveal') return 'match-reveal'
      }
      if (view.game === 'draw') {
        if (view.stage === 'ready') return 'draw-ready'
        if (view.stage === 'draw-watch') return 'draw-watch'
        if (view.stage === 'draw-guess') return 'draw-guess'
        if (view.stage === 'reveal') return 'draw-reveal'
      }
    }
    return 'connecting'
  }

  function isRoomFull(view) {
    if (!view || !view.players) return false
    var max = typeof view.seatsMax === 'number' ? view.seatsMax : 8
    return view.players.length >= max
  }

  function roomFullCopy(view) {
    var max = (view && typeof view.seatsMax === 'number') ? view.seatsMax : 8
    return 'Full: ' + max + ' players'
  }

  function hostPlayerOf(view) {
    var players = (view && Array.isArray(view.players)) ? view.players : []
    for (var i = 0; i < players.length; i++) {
      if (players[i] && players[i].isHost) return players[i]
    }
    return null
  }

  function resultsNewcomers(view) {
    if (!view || !Array.isArray(view.players)) return []
    var inStandings = {}
    if (Array.isArray(view.standings)) {
      for (var i = 0; i < view.standings.length; i++) {
        inStandings[view.standings[i].id] = true
      }
    }
    // Against the computer it was one person's game. Whoever came in while it ended is in those numbers too.
    var played = view.againstComputer && view.moment && (view.moment.ids || [])[0]
    if (played) {
      inStandings = {}
      inStandings[played] = true
    }
    var list = []
    for (var j = 0; j < view.players.length; j++) {
      if (!inStandings[view.players[j].id]) {
        list.push(view.players[j])
      }
    }
    return list
  }

  function effectiveCssZoom(el) {
    var z = 1
    if (typeof getComputedStyle !== 'function') return z
    var node = el
    while (node && node.nodeType === 1) {
      var val = parseFloat(getComputedStyle(node).zoom)
      if (val > 0 && isFinite(val)) z *= val
      node = node.parentNode
    }
    return z
  }

  function renderQrToCanvas(canvas, qrRows, targetPx) {
    if (!canvas || !qrRows || !qrRows.length) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    var count = qrRows.length
    // Frame padding provides outer white border; 1-module canvas margin keeps modules large & crisp.
    var quiet = 1
    var total = count + quiet * 2
    var zoom = 1
    var realBox = typeof targetPx === 'number' && targetPx > 0 ? Math.floor(targetPx) : 0
    if (!realBox && canvas.parentNode && canvas.parentNode.clientWidth > 0) {
      var parent = canvas.parentNode
      var pad = 0
      if (typeof getComputedStyle === 'function') {
        var pcs = getComputedStyle(parent)
        pad = (parseFloat(pcs.paddingLeft) || 0) + (parseFloat(pcs.paddingRight) || 0)
      }
      var cssInner = Math.max(1, parent.clientWidth - pad)
      var detected = effectiveCssZoom(parent)
      if (detected > 0.5 && detected < 4) zoom = detected
      realBox = Math.floor(cssInner * zoom)
    }
    if (!realBox) realBox = canvas.width || 240
    // Whole REAL pixels per square even when an ancestor has CSS zoom (e.g. 1.5x at 1080p),
    // computed from ancestor zoom styles so older Chromium browsers match current ones.
    var scale = Math.max(1, Math.floor(realBox / total))
    var realSize = total * scale
    if (canvas.width !== realSize || canvas.height !== realSize) {
      canvas.width = realSize
      canvas.height = realSize
    }
    if (canvas.style) {
      var cssSize = realSize / zoom
      canvas.style.width = cssSize + 'px'
      canvas.style.height = cssSize + 'px'
    }
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, realSize, realSize)
    ctx.fillStyle = '#08131C'
    for (var r = 0; r < count; r++) {
      var row = qrRows[r]
      if (typeof row !== 'string') continue
      for (var c = 0; c < row.length; c++) {
        if (row.charAt(c) === '1') {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale)
        }
      }
    }
  }

  function drawLineSegment(ctx, width, colorIndex, points) {
    if (!ctx || !points || !points.length) return
    var color = DRAW_COLORS[colorIndex] || DRAW_COLORS[0]
    var scale = width / CANVAS_UNITS
    var lw = LINE_WIDTH_UNITS * scale
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = lw
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (points.length === 1) {
      ctx.beginPath()
      ctx.arc(points[0][0] * scale, points[0][1] * scale, lw / 2, 0, Math.PI * 2)
      ctx.fill()
      return
    }
    ctx.beginPath()
    ctx.moveTo(points[0][0] * scale, points[0][1] * scale)
    for (var i = 1; i < points.length; i++) {
      ctx.lineTo(points[i][0] * scale, points[i][1] * scale)
    }
    ctx.stroke()
  }

  function createDrawingModel() {
    return {
      revision: 0,
      lines: [],
      activeIndex: -1
    }
  }

  function applySnapshotToModel(model, snapshot) {
    model.revision = snapshot && typeof snapshot.revision === 'number' ? snapshot.revision : 0
    model.lines = []
    model.activeIndex = -1
    if (snapshot && Array.isArray(snapshot.lines)) {
      for (var i = 0; i < snapshot.lines.length; i++) {
        var line = snapshot.lines[i]
        var pts = []
        if (line && Array.isArray(line.points)) {
          for (var j = 0; j < line.points.length; j++) {
            pts.push([line.points[j][0], line.points[j][1]])
          }
        }
        model.lines.push({ color: line.color || 0, points: pts })
      }
    }
  }

  function applyBatchToModel(model, batchEvent) {
    var ops = batchEvent && batchEvent.ops
    var drawn = []
    if (!Array.isArray(ops)) return drawn
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i]
      if (!op) continue
      if (op.op === 'start' && Array.isArray(op.points) && op.points.length > 0) {
        var pts = []
        for (var j = 0; j < op.points.length; j++) {
          pts.push([op.points[j][0], op.points[j][1]])
        }
        model.lines.push({ color: op.color || 0, points: pts })
        model.activeIndex = model.lines.length - 1
        drawn.push({ color: op.color || 0, points: pts })
      } else if (op.op === 'extend' && Array.isArray(op.points) && op.points.length > 0) {
        var target = model.activeIndex >= 0 ? model.lines[model.activeIndex] : model.lines[model.lines.length - 1]
        if (!target) continue
        var prev = target.points.length > 0 ? target.points[target.points.length - 1] : null
        var seg = prev ? [prev] : []
        for (var k = 0; k < op.points.length; k++) {
          var pt = [op.points[k][0], op.points[k][1]]
          target.points.push(pt)
          seg.push(pt)
        }
        drawn.push({ color: target.color, points: seg })
      } else if (op.op === 'end') {
        model.activeIndex = -1
      }
    }
    return drawn
  }

  function clearDrawingModel(model, revision) {
    model.revision = typeof revision === 'number' ? revision : model.revision + 1
    model.lines = []
    model.activeIndex = -1
  }

  function renderFullModel(canvas, model) {
    if (!canvas) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    for (var i = 0; i < model.lines.length; i++) {
      drawLineSegment(ctx, canvas.width, model.lines[i].color, model.lines[i].points)
    }
  }

  function renderSegments(canvas, segments) {
    if (!canvas || !segments || !segments.length) return
    var ctx = canvas.getContext && canvas.getContext('2d')
    if (!ctx) return
    for (var i = 0; i < segments.length; i++) {
      drawLineSegment(ctx, canvas.width, segments[i].color, segments[i].points)
    }
  }

  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag)
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          node.setAttribute(k === 'cls' ? 'cl' + 'ass' : k, String(attrs[k]))
        }
      }
    }
    return node
  }

  function makeFallbackGameSvg(gameId, className) {
    var svg = svgEl('svg', { viewBox: '0 0 256 256', 'aria-hidden': 'true' })
    if (className) svg.setAttribute('cl' + 'ass', className)
    var g = svgEl('g', { stroke: '#1A2332', 'stroke-width': '10', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    if (gameId === 'match') {
      var g1 = svgEl('g', { transform: 'rotate(-11 96 120)' })
      g1.appendChild(svgEl('rect', { x: '30', y: '42', width: '122', height: '148', rx: '22', fill: '#FFF6E5' }))
      g1.appendChild(svgEl('polygon', { points: '91,78 101,102 127,104 107,121 113,146 91,132 69,146 75,121 55,104 81,102', fill: '#FFD13B', 'stroke-width': '8' }))
      g.appendChild(g1)
      var g2 = svgEl('g', { transform: 'rotate(9 162 138)' })
      g2.appendChild(svgEl('rect', { x: '100', y: '60', width: '124', height: '150', rx: '22', fill: '#FFFFFF' }))
      g2.appendChild(svgEl('polygon', { points: '162,96 172,120 198,122 178,139 184,164 162,150 140,164 146,139 126,122 152,120', fill: '#FFD13B', 'stroke-width': '8' }))
      g.appendChild(g2)
      g.appendChild(svgEl('circle', { cx: '204', cy: '192', r: '34', fill: '#43C667' }))
      g.appendChild(svgEl('path', { d: 'M188 192 L199 204 L222 178', fill: 'none', stroke: '#FFFFFF', 'stroke-width': '11' }))
    } else if (gameId === 'draw') {
      g.setAttribute('transform', 'translate(-6 0)')
      g.appendChild(svgEl('rect', { x: '24', y: '44', width: '174', height: '174', rx: '24', fill: '#FFFDF8' }))
      g.appendChild(svgEl('path', { d: 'M52 178 C54 134 94 126 106 154 C118 182 146 164 146 130 C146 98 112 86 84 100', fill: 'none', stroke: '#3BA3F8', 'stroke-width': '14' }))
      g.appendChild(svgEl('circle', { cx: '80', cy: '102', r: '10', fill: '#EF4B4C', 'stroke-width': '6' }))
      var pen = svgEl('g', { transform: 'rotate(38 184 108)' })
      pen.appendChild(svgEl('rect', { x: '164', y: '28', width: '40', height: '130', rx: '8', fill: '#FFD13B' }))
      pen.appendChild(svgEl('rect', { x: '164', y: '28', width: '40', height: '26', rx: '8', fill: '#FF9BB3' }))
      pen.appendChild(svgEl('rect', { x: '164', y: '50', width: '40', height: '14', fill: '#CBD7E3' }))
      pen.appendChild(svgEl('polygon', { points: '164,158 204,158 184,198', fill: '#F2C58D' }))
      pen.appendChild(svgEl('polygon', { points: '175,180 193,180 184,198', fill: '#1A2332', stroke: 'none' }))
      pen.appendChild(svgEl('line', { x1: '184', y1: '64', x2: '184', y2: '158', 'stroke-width': '6' }))
      g.appendChild(pen)
    } else {
      g.appendChild(svgEl('rect', { x: '34', y: '34', width: '188', height: '188', rx: '36', fill: '#9FF3DC' }))
      g.appendChild(svgEl('polygon', { points: '128,68 145,108 188,112 155,140 165,182 128,160 91,182 101,140 68,112 111,108', fill: '#FFD13B' }))
    }
    svg.appendChild(g)
    return svg
  }

  // The moving drawing: the pictures the server names, or for the two older games one drawn here.
  function makeHowToDrawing(gameId, pictures) {
    function box(cls) {
      var node = document.createElement('div')
      node.className = cls
      return node
    }
    function spriteImg(src, cls) {
      var img = document.createElement('img')
      img.className = cls
      img.src = src
      img.alt = ''
      img.draggable = false
      return img
    }
    var stage = box('howto-stage howto-svg')
    stage.setAttribute('aria-hidden', 'true')
    stage.setAttribute('data-howto-game', gameId || '')

    var scene = box('howto-pictures')
    function add(item) {
      if (!safePictureSrc(item.src)) return
      var place = box('howto-picture')
      place.style.width = item.size + '%'
      place.style.height = item.size + '%'
      place.style.left = (item.x - item.size / 2) + '%'
      place.style.top = (item.y - item.size / 2) + '%'
      var img = spriteImg(item.src, 'howto-move-' + item.move + (item.later ? ' is-later' : ''))
      img.onerror = function () { if (place.parentNode) place.parentNode.removeChild(place) }
      place.appendChild(img)
      scene.appendChild(place)
    }
    for (var i = 0; pictures && i < pictures.length; i++) add(pictures[i])
    stage.appendChild(scene)
    return stage
  }

  function createScreenRenderer(elements, opts) {
    var stageEl = elements.stageEl
    var screenRoot = elements.screenRoot
    var headerContext = elements.headerContext
    var roundPill = elements.roundPill
    var joinLine = elements.joinLine || null
    var joinLetters = elements.joinLetters || null
    var backHint = elements.backHint || null
    var backKey = backHint && backHint.querySelector ? backHint.querySelector('.back-key') : null
    var backText = backHint && backHint.querySelector ? backHint.querySelector('.back-text') : null
    var endGameBtn = elements.endGameBtn || null
    var options = opts || {}
    var connectingTitle = options.connectingTitle !== undefined ? options.connectingTitle : 'Starting\u2026'
    var connectingSub = options.connectingSub !== undefined ? options.connectingSub : 'Getting the game room ready'
    var closedTitle = options.closedTitle !== undefined ? options.closedTitle : 'The games are over'
    var closedSub = options.closedSub !== undefined ? options.closedSub : 'Starting again in a moment\u2026'
    var onClosedRender = typeof options.onClosedRender === 'function' ? options.onClosedRender : null
    var onSignal = typeof options.onSignal === 'function' ? options.onSignal : null
    var onLiveBehind = typeof options.onLiveBehind === 'function' ? options.onLiveBehind : null
    var onPhotos = typeof options.onPhotos === 'function' ? options.onPhotos : null
    var onScreen = typeof options.onScreen === 'function' ? options.onScreen : null
    var onSwitch = typeof options.onSwitch === 'function' ? options.onSwitch : null
    var onWent = typeof options.onWent === 'function' ? options.onWent : null
    var onVideo = typeof options.onVideo === 'function' ? options.onVideo : null
    var isTvMode = Boolean(stageEl && stageEl.getAttribute('data-mode') === 'tv')

    function playSound(name) {
      if (root.HafaSound && root.HafaSound.play) root.HafaSound.play(name)
    }

    var roomInfo = null
    var cameraQr = null // The code that adds the house's camera, while a game waits for one.
    var currentView = null
    var currentScreen = 'connecting'
    var currentTurnKey = null
    var drawingModel = createDrawingModel()
    var activeCanvas = null
    var activeTimerFill = null
    var activeCountdownEl = null
    var timerSync = null
    var rafId = null
    var preloadedKeys = {}
    var replaced = false
    var terminalMessage = null
    var lastCountdownDigit = null

    // Persistent DOM shells so live updates NEVER lose focus or press state.
    var mountedJoin = null // The lobby while nobody is in.
    var mountedLobby = null
    var mountedResults = null
    var mountedHowTo = null

    // The remote is only spoken about after somebody used it, and no longer when a phone chose after that.
    var remoteUsed = false
    var joinChangedAt = -Infinity // When the first one came in, or the last one went.
    var leavingEl = null
    var pausedEl = null
    var pausedWhy = null // What it says: 'asked' or 'away'. null when it isn't there.
    var pausedAt = -Infinity
    var leavingOff = false // Somebody pressed a button, and the server doesn't know yet.

    // Interactive focus & action guards
    var focusKey = null
    var settingsOpen = false
    var settingsReturnKey = 'action:settings'
    var resultsChoosing = false
    var continuedAt = -Infinity
    var backToResultsAt = -Infinity
    var pendingChoose = null // { id, sentAt }
    var pendingOption = null // { game, key, value, sentAt }
    var pendingStart = null // { stage, game, sentAt }
    var pendingStartTimer = null
    var pendingPlayAgain = null // { stage, game, sentAt }
    var pendingPlayAgainTimer = null
    var pendingContinue = null // { stage, sentAt }
    var pendingContinueTimer = null
    var lastConfirmedChosen = null
    var lastStartAt = -Infinity
    var screenEnteredAt = 0
    var resultsSince = -Infinity // Since the game ended, not since somebody came back from the screen before another one.
    var resultsGuardTimer = null
    var statusNotice = ''
    var statusNoticeTimer = null
    var focusRows = [] // Array of arrays of { key, el }

    function isResultsSettling() {
      return currentScreen === 'results' && (nowMono() - resultsSince < RESULTS_GUARD_MS)
    }

    // OK was for what was here a moment ago.
    function isJoinSettling() {
      return nowMono() - joinChangedAt < JOIN_GUARD_MS
    }

    function clearResultsGuard() {
      if (resultsGuardTimer) {
        clearTimeout(resultsGuardTimer)
        resultsGuardTimer = null
      }
    }

    function clearPendingStart(resync) {
      if (pendingStartTimer) {
        clearTimeout(pendingStartTimer)
        pendingStartTimer = null
      }
      var had = Boolean(pendingStart)
      pendingStart = null
      if (resync && had) {
        if (mountedLobby) syncMountedWall()
        if (mountedResults && !resultsChoosing) syncMountedResults()
        if (currentScreen === 'before') renderBefore(currentView)
      }
    }

    function clearPendingPlayAgain(resync) {
      if (pendingPlayAgainTimer) {
        clearTimeout(pendingPlayAgainTimer)
        pendingPlayAgainTimer = null
      }
      var had = Boolean(pendingPlayAgain)
      pendingPlayAgain = null
      if (resync && had && mountedResults && !resultsChoosing) {
        syncMountedResults()
      }
    }

    function clearPendingContinue(resync) {
      if (pendingContinueTimer) {
        clearTimeout(pendingContinueTimer)
        pendingContinueTimer = null
      }
      var had = Boolean(pendingContinue)
      pendingContinue = null
      if (resync && had && mountedHowTo && currentView && currentScreen === 'how-to') {
        renderHowTo(currentView)
      }
    }

    function reducedMotion() {
      return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches)
    }

    function nowMono() {
      return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
    }

    function el(tag, className, text) {
      var node = document.createElement(tag)
      if (className) node.className = className
      if (text !== undefined && text !== null) node.textContent = String(text)
      return node
    }

    function makeCrownSvg() {
      var svg = svgEl('svg', { viewBox: '0 0 48 36', 'aria-hidden': 'true' })
      svg.appendChild(svgEl('path', {
        d: 'M4 30 L8 10 L18 19 L24 5 L30 19 L40 10 L44 30 Z',
        fill: '#FFD13B',
        stroke: '#1A2332',
        'stroke-width': '3.5',
        'stroke-linejoin': 'round'
      }))
      return svg
    }

    // Camera or phone. Its words stand beside it, or in the name of the button it's on.
    function makeUsesSvg(uses) {
      var svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' })
      svg.classList.add('tv-uses-icon')
      var camera = uses === 'camera'
      svg.appendChild(svgEl('rect', camera
        ? { x: '3', y: '7', width: '12', height: '10', rx: '2.5' }
        : { x: '7', y: '2.5', width: '10', height: '19', rx: '2.5' }))
      svg.appendChild(svgEl('path', { d: camera ? 'M15 11l6-3.5v9L15 13z' : 'M11 18.5h2' }))
      return svg
    }

    function makeArtImg(key, className, altText) {
      var img = document.createElement('img')
      if (className) img.className = className
      img.src = safeArtSrc(key)
      img.alt = altText !== undefined ? altText : artLabel(key)
      img.draggable = false
      return img
    }

    function makeGameIconNode(game, className) {
      var iconUrl = ''
      if (game && typeof game.icon === 'string') {
        iconUrl = safeIconSrc(game.icon)
      } else if (game && game.id && game.id !== 'match' && game.id !== 'draw' && SAFE_KEY_RE.test(game.id)) {
        iconUrl = '/games/' + game.id + '/icon.svg'
      }
      if (!iconUrl) {
        return makeFallbackGameSvg(game ? game.id : '', className)
      }
      var wrap = el('span', 'wall-icon-host')
      var img = document.createElement('img')
      img.className = className || 'wall-tile-icon'
      img.src = iconUrl
      img.alt = ''
      img.draggable = false
      img.onerror = function () {
        if (img.parentNode === wrap) {
          wrap.replaceChild(makeFallbackGameSvg(game.id, className), img)
        }
      }
      wrap.appendChild(img)
      return wrap
    }

    function preloadArt(key) {
      if (!key || preloadedKeys[key] || typeof Image === 'undefined') return
      var src = safeArtSrc(key)
      if (!src) return
      preloadedKeys[key] = true
      var img = new Image()
      img.src = src
    }

    function clearNode(node) {
      while (node.firstChild) {
        node.removeChild(node.firstChild)
      }
    }

    function flashNotice(text) {
      statusNotice = text || ''
      if (statusNoticeTimer) {
        clearTimeout(statusNoticeTimer)
        statusNoticeTimer = null
      }
      if (statusNotice) {
        statusNoticeTimer = setTimeout(function () {
          statusNoticeTimer = null
          statusNotice = ''
          refreshNoticeNodes()
        }, 2800)
      }
      refreshNoticeNodes()
    }

    // What OK does is never cut: when it's too long for one line it takes both. How many play isn't either: it goes
    // before the game's name, which is on the card or on Play already.
    function fitActionInfo(shell) {
      if (!shell.actionInfo || !shell.actionReason) return
      shell.actionInfo.className = 'tv-action-info'
      shell.actionTitle.hidden = false
      shell.actionBar.className = 'tv-action-bar'
      // "Play Who's Most Likely To" leaves too little room, and so does "Scores" as a third button. Then
      // the buttons take two lines too: first only Play, then all of them.
      if (shell.actionInfo.clientWidth < 215) shell.actionBar.className += ' has-long-start'
      if (shell.actionInfo.clientWidth < 215) shell.actionBar.className += ' has-narrow-buttons'
      if (shell.actionPlays.textContent && shell.actionHead.scrollWidth > shell.actionHead.clientWidth) shell.actionTitle.hidden = true
      var tooLong = shell.actionReason.scrollWidth > shell.actionReason.clientWidth
      if (tooLong || shell.needsPhotos) shell.actionInfo.className = 'tv-action-info is-long'
    }

    function refreshNoticeNodes() {
      if (currentScreen === 'before' && currentView && currentView.before) renderBefore(currentView)
      if (mountedLobby && mountedLobby.noticeEl) {
        var reasonText = mountedLobby.actionReason ? mountedLobby.actionReason.textContent : ''
        var sameAsReason = Boolean(statusNotice && statusNotice === reasonText)
        if (sameAsReason) {
          mountedLobby.noticeEl.textContent = ''
          mountedLobby.noticeEl.hidden = true
          if (mountedLobby.actionReason) {
            mountedLobby.actionReason.hidden = false
            mountedLobby.actionReason.className = 'tv-action-reason is-flash'
          }
        } else if (statusNotice) {
          mountedLobby.noticeEl.textContent = statusNotice
          mountedLobby.noticeEl.hidden = false
          if (mountedLobby.actionReason) {
            mountedLobby.actionReason.hidden = true
            mountedLobby.actionReason.className = 'tv-action-reason'
          }
        } else {
          mountedLobby.noticeEl.textContent = ''
          mountedLobby.noticeEl.hidden = true
          if (mountedLobby.actionReason) {
            mountedLobby.actionReason.hidden = false
            mountedLobby.actionReason.className = 'tv-action-reason'
          }
        }
        fitActionInfo(mountedLobby)
      }
      if (mountedResults && mountedResults.noticeEl) {
        mountedResults.noticeEl.textContent = statusNotice
        mountedResults.noticeEl.hidden = !statusNotice
      }
    }

    function updateLobbyActionBar() {
      if (!mountedLobby || !currentView) return
      var shell = mountedLobby
      var view = currentView
      var setup = normalizeTvSetup(view)
      var activeGame = setup.chosenGame
      var focusedGame = null
      if (focusKey && focusKey.indexOf('game:') === 0) {
        var fId = focusKey.slice(5)
        for (var fi = 0; fi < setup.games.length; fi++) {
          if (setup.games[fi].id === fId) {
            focusedGame = setup.games[fi]
            break
          }
        }
      }

      // The bar always describes the button currently in focus, and Play always names the chosen game.
      var host = hostPlayerOf(view)
      var toPlay = isTvMode && (remoteUsed || !isHere(host))
        ? 'Press OK to play'
        : (isHere(host) ? playerDisplayName(host) + ', press Play on your phone' : '')
      var shownGame = focusedGame || activeGame
      var title = shownGame ? shownGame.title : ''
      var line = ''
      var blockedGame = null // The one it says what's missing for.
      var focusedFilter = null
      for (var ff = 0; ff < GAME_FILTERS.length; ff++) if (focusKey === 'filter:' + GAME_FILTERS[ff].id) focusedFilter = GAME_FILTERS[ff]
      if (focusedFilter) {
        shownGame = null
        title = focusedFilter.label
        line = focusedFilter.id === gameFilter ? 'Press Down for the games' : 'Press OK to see these games'
      } else if (focusKey === 'action:settings') {
        line = 'Press OK for settings'
      } else if (focusKey === 'action:back-results') {
        title = 'Scores'
        line = 'Press OK for the scores'
      } else if (focusKey === 'action:photos') {
        title = 'Photos'
        line = 'Press OK to go back to the photos'
      } else if (shownGame && !shownGame.ok) {
        blockedGame = shownGame
        line = whyNotFullText(shownGame, setup.connected)
      } else if (shownGame) {
        line = currentScreen === 'choosing' ? (shownGame.id === setup.chosen ? 'Press OK to keep playing' : 'Press OK to play it instead')
          : shownGame.id === setup.chosen ? toPlay : 'Press OK to play'
      }
      shell.actionTitle.textContent = title
      shell.actionPlays.textContent = shownGame && title === shownGame.title ? shownGame.plays : ''
      shell.actionReason.textContent = line
      // What a game with photos needs always takes both lines.
      shell.needsPhotos = Boolean(blockedGame && blockedGame.why === 'photos')

      var showActions = isTvMode || Boolean(onSignal)
      shell.startBtn.hidden = !showActions
      shell.settingsBtn.hidden = !showActions || setup.options.length === 0 || currentScreen === 'choosing'
      shell.backResultsBtn.hidden = !resultsChoosing || !hasScores(currentView)

      var canOpen = Boolean(activeGame && (activeGame.ok || activeGame.why === 'players')) || currentScreen === 'choosing'
      shell.startBtn.setAttribute('aria-disabled', canOpen ? 'false' : 'true')
      var startLabel = currentScreen === 'choosing' ? 'Keep playing' : activeGame ? ('Play ' + activeGame.title) : 'Play'
      shell.startBtn.textContent = startLabel
      shell.startBtn.setAttribute('aria-label', startLabel)
      refreshNoticeNodes()
    }

    function emitSignal(signalName, meta) {
      if (!onSignal || !signalName) return false
      onSignal(signalName, meta || {})
      return true
    }

    function applyFocusVisuals(moveDomFocus) {
      var foundEl = null
      for (var r = 0; r < focusRows.length; r++) {
        var row = focusRows[r]
        for (var c = 0; c < row.length; c++) {
          var item = row[c]
          var active = item.key === focusKey
          if (item.el && item.el.classList) {
            if (active) {
              item.el.classList.add('is-focused')
              foundEl = item.el
            } else {
              item.el.classList.remove('is-focused')
            }
          }
        }
      }
      if (moveDomFocus && foundEl && typeof foundEl.focus === 'function' && document.activeElement !== foundEl) {
        // The browser would jump to it. The wall moves by itself.
        var wall = mountedLobby && mountedLobby.wallGroupsEl
        var wallAt = wall ? wall.scrollTop : 0
        try { foundEl.focus() } catch (_) {}
        if (wall) wall.scrollTop = wallAt
      }
      if (moveDomFocus && foundEl) showTile(foundEl, false)
      if (foundEl) showFilter(foundEl)
      return foundEl
    }

    function findFocusCoords(key) {
      for (var r = 0; r < focusRows.length; r++) {
        for (var c = 0; c < focusRows[r].length; c++) {
          if (focusRows[r][c].key === key) return { r: r, c: c }
        }
      }
      return null
    }

    function ensureValidFocus(fallbackKey, moveDomFocus) {
      if (focusKey && findFocusCoords(focusKey)) {
        applyFocusVisuals(moveDomFocus)
        return
      }
      if (fallbackKey && findFocusCoords(fallbackKey)) {
        focusKey = fallbackKey
      } else if (focusRows.length > 0 && focusRows[0].length > 0) {
        focusKey = focusRows[0][0].key
      } else {
        focusKey = null
      }
      applyFocusVisuals(moveDomFocus)
    }

    // Down from the games always leads to Play.
    function startIn(row) {
      for (var i = 0; i < row.length; i++) {
        if (row[i].key === 'action:start') return i
      }
      return -1
    }

    // Up from the games leads to the filter that's on.
    function filterIn(row) {
      for (var i = 0; i < row.length; i++) {
        if (row[i].el.getAttribute('aria-pressed') === 'true' && row[i].key.indexOf('filter:') === 0) return i
      }
      return -1
    }

    // The one straight above or below, or the closest to it.
    function nearestIn(row, from) {
      function middle(item) {
        var box = item.el.getBoundingClientRect()
        return box.left + box.width / 2
      }
      var here = middle(from)
      var best = 0
      for (var i = 1; i < row.length; i++) {
        if (Math.abs(middle(row[i]) - here) < Math.abs(middle(row[best]) - here) - 1) best = i
      }
      return best
    }

    // --- The wall moves when it holds more games than fit ---
    var WALL_MOVE_MS = 180
    var wallMoveId = null

    function syncWallMore() {
      if (!mountedLobby) return
      var wall = mountedLobby.wallGroupsEl
      mountedLobby.wallMore.hidden = wall.scrollHeight - wall.clientHeight - wall.scrollTop < 24
    }

    function moveWall(to, atOnce) {
      var wall = mountedLobby.wallGroupsEl
      var from = wall.scrollTop
      if (wallMoveId !== null) cancelAnimationFrame(wallMoveId)
      wallMoveId = null
      if (atOnce || reducedMotion() || typeof requestAnimationFrame !== 'function') {
        wall.scrollTop = to
        return
      }
      var startedAt = nowMono()
      function step() {
        var part = Math.min(1, (nowMono() - startedAt) / WALL_MOVE_MS)
        wall.scrollTop = from + (to - from) * (1 - Math.pow(1 - part, 3))
        wallMoveId = part < 1 ? requestAnimationFrame(step) : null
      }
      wallMoveId = requestAnimationFrame(step)
    }

    // Brings a tile into view: whole, with its group's name when it's in the first line, and with a bit of the next line.
    function showTile(tile, atOnce) {
      var wall = mountedLobby && mountedLobby.wallGroupsEl
      if (!wall || wall.className.indexOf('is-many') < 0 || !wall.contains(tile)) return
      var line = tile.parentNode
      var top = line.previousSibling && line.previousSibling.className === 'tv-wall-group-label'
        ? line.previousSibling.offsetTop
        : line.offsetTop
      var bottom = line.offsetTop + line.offsetHeight + WALL_PEEK
      var to = wall.scrollTop
      if (bottom > to + wall.clientHeight) to = bottom - wall.clientHeight
      if (top - 6 < to) to = top - 6
      to = Math.max(0, Math.min(to, wall.scrollHeight - wall.clientHeight))
      if (Math.abs(to - wall.scrollTop) > 1 || wallMoveId !== null) moveWall(to, atOnce)
    }

    // With big letters the filters are wider than the wall. The row goes along with the ring, and shows a bit of the next.
    var FILTER_PEEK = 48
    function showFilter(btn) {
      var row = mountedLobby && mountedLobby.filterRow
      if (!row || btn.parentNode !== row) return
      var most = btn.offsetLeft - FILTER_PEEK
      var least = btn.offsetLeft + btn.offsetWidth + FILTER_PEEK - row.clientWidth
      row.scrollLeft = Math.min(most, Math.max(least, row.scrollLeft))
    }

    function moveFocus(dir) {
      if (!focusRows.length) return false
      var pos = findFocusCoords(focusKey)
      if (!pos) {
        ensureValidFocus(null, true)
        return true
      }
      var nextR = pos.r
      var nextC = pos.c
      if (dir === 'left') {
        if (nextC > 0) nextC -= 1
      } else if (dir === 'right') {
        if (nextC < focusRows[nextR].length - 1) nextC += 1
      } else if (dir === 'up') {
        if (nextR > 0) {
          nextR -= 1
          nextC = filterIn(focusRows[nextR]) >= 0 ? filterIn(focusRows[nextR]) : nearestIn(focusRows[nextR], focusRows[pos.r][pos.c])
        }
      } else if (dir === 'down') {
        if (nextR < focusRows.length - 1) {
          nextR += 1
          // From who plays straight to Start. What can be chosen is beside it.
          var lastRow = focusRows[focusRows.length - 1]
          if (focusKey.indexOf('who:') === 0 && focusRows[nextR][0].key.indexOf('who:') !== 0 && lastRow[lastRow.length - 1].key === 'before:start') {
            nextR = focusRows.length - 1
            nextC = lastRow.length - 1
          } else if (focusKey.indexOf('filter:') === 0) nextC = 0 // The first of what it shows.
          else nextC = startIn(focusRows[nextR]) >= 0 ? startIn(focusRows[nextR]) : nearestIn(focusRows[nextR], focusRows[pos.r][pos.c])
        }
      }
      var nextItem = focusRows[nextR] && focusRows[nextR][nextC]
      if (nextItem && nextItem.key !== focusKey) {
        focusKey = nextItem.key
        applyFocusVisuals(true)
        if (mountedLobby && !settingsOpen) {
          statusNotice = ''
          updateLobbyActionBar()
        }
        playSound('tick')
        return true
      }
      return true
    }

    // A live round is painted between the views, so what goes wrong there is thrown at the next view.
    var liveError = null
    var live = root.HafaLive ? root.HafaLive.createPlayer({
      raf: function (run) { return root.requestAnimationFrame(run) },
      cancel: function (id) { root.cancelAnimationFrame(id) },
      now: nowMono,
      broke: function (error) {
        liveError = error
        render()
      },
      behind: function () { if (onLiveBehind) onLiveBehind() }
    }) : null

    function livePanel(panel) {
      return {
        mount: function (to, ctx) {
          liveError = null
          panel.mount(to, ctx)
          live.attach(panel)
        },
        update: function (view) {
          if (liveError) throw liveError
          live.when(function () { panel.update(view) })
        },
        unmount: function () {
          live.detach()
          panel.unmount()
        }
      }
    }

    var loadingPanels = {}
    var readyPanels = {} // With their style sheet.
    var lostPanels = {} // Their files didn't come, and "This game had a problem" is there.
    function loadPanel(id) {
      if (!SAFE_KEY_RE.test(id)) return Promise.reject(new Error('bad game id'))
      if (!loadingPanels[id]) {
        loadingPanels[id] = new Promise(function (resolve, reject) {
          var css = document.createElement('link')
          var script = document.createElement('script')
          var waiting = 2
          var failed = false
          // Once, whichever file it was: both go, and the next try asks for both again.
          function fail(why) {
            if (failed) return
            failed = true
            loadingPanels[id] = null
            lostPanels[id] = true
            dress()
            document.head.removeChild(css)
            document.head.removeChild(script)
            reject(new Error(why))
          }
          function loaded() {
            if (--waiting > 0 || failed) return
            if (gamePanels[id]) {
              readyPanels[id] = gamePanels[id]
              dress() // In front of its first picture, which comes right after this.
              resolve(gamePanels[id].draw ? livePanel(gamePanels[id]) : gamePanels[id])
            }
            else fail('screen.js did not add ' + id)
          }
          css.rel = 'stylesheet'
          css.href = '/games/' + id + '/screen.css'
          css.onload = loaded
          css.onerror = function () { fail('screen.css did not load') }
          script.src = '/games/' + id + '/screen.js'
          script.onload = loaded
          script.onerror = function () { fail('screen.js did not load') }
          document.head.appendChild(css)
          document.head.appendChild(script)
        })
      }
      return loadingPanels[id]
    }

    // --- A game with a look of its own: games/storybook/ ---
    // Its panel says so. It has the whole screen, the page's words lie over it, and it paints its own results.

    var ending = null // What's painted behind the results: { id, el, panel }.
    var endingBroke = null
    function dress() {
      var panel = currentView && readyPanels[currentView.game]
      var isWhole = false
      // Until its files are here, not a word of it in the page's own look either.
      if ((currentScreen === 'panel' || (currentScreen === 'results' && !resultsChoosing)) && currentView.look && !panel && !lostPanels[currentView.game]) stageEl.setAttribute('data-look-comes', '')
      else stageEl.removeAttribute('data-look-comes')
      if (panel && currentScreen === 'panel') isWhole = Boolean(panel.isWhole && panel.isWhole(currentView.panel))
      if (panel && currentScreen === 'results') isWhole = Boolean(panel.results && !resultsChoosing && endingBroke !== currentView.stageNumber)
      if (isWhole) stageEl.setAttribute('data-look', currentView.game)
      else stageEl.removeAttribute('data-look')
      if (isWhole && currentScreen === 'results') showEnding(panel.results)
      else dropEnding()
    }

    function showEnding(panel) {
      if (!mountedResults) return
      try {
        if (ending && !mountedResults.layout.contains(ending.el)) dropEnding()
        if (!ending) {
          ending = { el: el('div', 'look-ending'), panel: panel }
          mountedResults.layout.insertBefore(ending.el, mountedResults.layout.firstChild)
          panel.mount(ending.el, {
            el: el, name: playerDisplayName, reducedMotion: reducedMotion(), sound: playSound,
            canvas: root.HafaLive && root.HafaLive.addCanvas, broke: endingBreaks
          })
        }
        panel.update(currentView)
      } catch (error) {
        endingBreaks(error)
      }
    }

    // The page's own results are still there, under it.
    function endingBreaks(error) {
      if (typeof console !== 'undefined') console.error('Results of ' + currentView.game, error)
      endingBroke = currentView.stageNumber
      dropEnding()
      stageEl.removeAttribute('data-look')
    }

    function dropEnding() {
      var gone = ending
      ending = null
      if (!gone) return
      try { gone.panel.unmount() } catch (_) {}
      if (gone.el.parentNode) gone.el.parentNode.removeChild(gone.el)
    }

    var panelHost = root.HafaPanels ? root.HafaPanels.createPanelHost({
      load: loadPanel,
      stays: Boolean(options.panelStays),
      // Without a reload: a new page couldn't sign in again.
      again: function () {
        return new Promise(function (resolve) { setTimeout(resolve, PANEL_AGAIN_MS) })
      },
      makeCtx: function (id, viewNow) {
        // The address of a family photo at this step, or null when the round isn't there.
        function photo(name, step) {
          var may = viewNow().photo
          return may && may.id === name && may.step === step ? may.src : null
        }
        return {
          el: el,
          photo: viewNow().photo ? photo : undefined, // Without a real photo the games draw a made-up one.
          art: function (key, alt) {
            var img = makeArtImg(key, '', alt || '')
            if (/^[a-z0-9-]+(\/[a-z0-9-]+)?\.svg$/.test(key)) img.src = '/games/' + id + '/' + key
            return img
          },
          name: playerDisplayName,
          // How another phone gets in, for a game that asks for one: { letters, picture }, the picture `wide` real pixels
          // or a little less. null when nobody can come in.
          joinCode: function (wide) {
            var letters = (currentView && currentView.code) || (roomInfo && roomInfo.code) || ''
            if (!letters || !roomInfo || !roomInfo.qr || isRoomFull(currentView)) return null
            var picture = document.createElement('canvas')
            picture.className = 'join-code'
            picture.setAttribute('role', 'img')
            picture.setAttribute('aria-label', 'Code to join on your phone')
            renderQrToCanvas(picture, roomInfo.qr, wide || 600)
            picture.style.width = picture.style.height = '' // The game's own style says how large.
            return { letters: letters, picture: picture }
          },
          // How a phone or iPad becomes the house's camera: { key, picture }, while the server has a code for it.
          cameraCode: function (wide) {
            if (!cameraQr) return null
            var picture = document.createElement('canvas')
            picture.className = 'join-code'
            picture.setAttribute('role', 'img')
            picture.setAttribute('aria-label', 'Code that adds the camera')
            renderQrToCanvas(picture, cameraQr, wide || 600)
            picture.style.width = picture.style.height = ''
            return { key: cameraQr.join(''), picture: picture }
          },
          house: root.HafaHouse, // What it says while it waits for the house's camera: house-camera.js.
          canvas: root.HafaLive && root.HafaLive.addCanvas,
          sound: function (name) { if (root.HafaSound) root.HafaSound.play(name) },
          stats: live && live.stats,
          // The video of a game that the Mac draws, behind everything in `parent`, or null: stage/show-tv.js.
          video: function (parent, changed) {
            return onVideo ? onVideo(parent, { changed: changed, delay: function () { return live.stats().behind - root.HafaLive.LEAST_DELAY_MS }, ahead: live.ahead }) : null
          },
          went: function (numbers) { if (onWent) onWent(numbers) }, // How it went on this TV, once, in whole numbers: went.mjs.
          reducedMotion: reducedMotion(),
          // Everyone with their scores along the bottom: a tick for ids in `done`, "+2" for `points`.
          strip: function (marks) {
            var done = (marks && marks.done) || []
            var points = (marks && marks.points) || {}
            var players = (currentView && currentView.players) || []
            var node = buildPlayerStrip({
              players: players,
              playerProgress: players.map(function (p) { return { playerId: p.id, done: done.indexOf(p.id) !== -1 } }),
              roundPoints: players.map(function (p) { return { playerId: p.id, points: points[p.id] || 0 } })
            }, true)
            if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(function () { fitStripNames(node) })
            }
            return node
          }
        }
      },
      problem: function () {
        var box = el('div', 'center-state')
        box.appendChild(el('h1', 'center-title', 'This game had a problem'))
        box.appendChild(el('p', 'center-sub', isTvMode ? 'Press Back for another game or the photos.' : 'Stop playing brings back the games.'))
        return box
      }
    }) : null

    function renderPanel(view) {
      var layout = screenRoot.querySelector('.panel-layout')
      if (!layout) {
        clearNode(screenRoot)
        layout = el('div', 'panel-layout')
        layout.appendChild(buildTimerBar())
        layout.appendChild(el('div', 'panel-slot'))
        screenRoot.appendChild(layout)
      }
      layout.firstChild.hidden = !view.panel.durationMs
      activeTimerFill = layout.firstChild.firstChild
      setTimerSync(view.timeLeftMs, view.panel.durationMs)
      panelHost.show(layout.lastChild, view.game, root.HafaPanels.panelView(view))
    }

    function lettersLabel(letters) {
      return 'The four letters: ' + letters.split('').join(' ')
    }

    function buildQrPanel(inviteText) {
      var panel = el('section', 'qr-panel qr-panel-compact')
      panel.setAttribute('aria-label', 'Join this game')

      var top = el('div', 'qr-top-row')
      var frame = el('div', 'qr-frame-lg')
      var canvas = document.createElement('canvas')
      canvas.className = 'qr-canvas-lg'
      canvas.width = 410
      canvas.height = 410
      canvas.setAttribute('aria-label', 'QR code to join on your phone')
      frame.appendChild(canvas)
      top.appendChild(frame)

      var side = el('div', 'qr-side-info')
      var inviteEl = el('p', 'qr-invite', inviteText || '')
      inviteEl.hidden = !inviteText
      side.appendChild(inviteEl)
      var codeText = (currentView && currentView.code) || (roomInfo && roomInfo.code) || ''
      var codeEl = el('div', 'room-code-lg', codeText)
      codeEl.setAttribute('aria-label', lettersLabel(codeText))
      side.appendChild(codeEl)
      top.appendChild(side)
      panel.appendChild(top)

      var addrLine = el('div', 'room-address')
      addrLine.appendChild(el('span', 'room-address-ask', 'No camera? Go to '))
      var addrEl = el('span', 'room-address-text', shortAddress(roomInfo && roomInfo.address))
      addrLine.appendChild(addrEl)
      panel.appendChild(addrLine)

      if (roomInfo && roomInfo.qr) {
        renderQrToCanvas(canvas, roomInfo.qr)
      }

      panel._refs = {
        canvas: canvas,
        inviteEl: inviteEl,
        codeEl: codeEl,
        addrEl: addrEl,
        lastQrKey: roomInfo && roomInfo.code ? String(roomInfo.code) : ''
      }
      return panel
    }

    function updateQrPanel(panel, inviteText, view) {
      if (!panel || !panel._refs) return
      var refs = panel._refs
      refs.inviteEl.textContent = inviteText || ''
      refs.inviteEl.hidden = !inviteText
      var codeText = (view && view.code) || (roomInfo && roomInfo.code) || ''
      if (refs.codeEl.textContent !== codeText) {
        refs.codeEl.textContent = codeText
        refs.codeEl.setAttribute('aria-label', lettersLabel(codeText))
      }
      var addrText = shortAddress(roomInfo && roomInfo.address)
      if (refs.addrEl.textContent !== addrText) {
        refs.addrEl.textContent = addrText
      }
      var parentEl = refs.canvas && refs.canvas.parentNode
      var frameRealW = parentEl && parentEl.clientWidth > 0
        ? Math.round(parentEl.clientWidth * effectiveCssZoom(parentEl))
        : 0
      var qrKey = (roomInfo && roomInfo.qr ? String(roomInfo.code || '') + ':' + roomInfo.qr.length + ':' + frameRealW : '')
      if (roomInfo && roomInfo.qr && refs.lastQrKey !== qrKey) {
        refs.lastQrKey = qrKey
        renderQrToCanvas(refs.canvas, roomInfo.qr)
      }
    }

    // --- Guests from far away: far.js. The page only asks for it when the server first speaks of one, and never before. ---

    var far = null
    var farScript = null
    var farSaid = {} // What came while it was on its way: the newest of each, and when the wave did.
    var FAR_WAVE_WAITS_MS = 2000

    // what: 'guests' or 'wave', as in games/far/evening.mjs. null: the line is gone, or nobody is there any more.
    function tellFar(what, data) {
      if (far) {
        far[what](data)
        return
      }
      if (what === 'guests' && !(data && data.waves)) delete farSaid.wave // It was for another moment.
      if (!data) {
        delete farSaid[what]
        return
      }
      farSaid[what] = data
      if (what === 'wave') farSaid.wavedAt = Date.now()
      if (farScript) return
      farScript = document.createElement('script')
      farScript.src = '/screen/far.js'
      farScript.onload = function () {
        far = root.HafaFar.create({
          stageEl: stageEl, screenRoot: screenRoot, el: el, art: makeArtImg, name: playerDisplayName, sound: playSound, reducedMotion: reducedMotion,
          player: function (id) { return findPlayerById(currentView, id) },
          tiles: function () { return mountedLobby ? mountedLobby.playerNodes : {} }
        })
        if (farSaid.guests) far.guests(farSaid.guests)
        if (farSaid.wave && Date.now() - farSaid.wavedAt < FAR_WAVE_WAITS_MS) far.wave(farSaid.wave)
        farSaid = {}
      }
      farScript.onerror = function () { // The next word asks again.
        document.head.removeChild(farScript)
        farScript = null
      }
      document.head.appendChild(farScript)
    }

    // During a game: small, only the letters, and which button leads out.
    // In front of the camera the line at the top says whose turn it is, and who comes after. The letters to join can wait.
    var turnLine = null
    function updateTurnLine(panel, view) {
      var up = panel && panel.up ? panel.up : []
      var next = panel && panel.next ? panel.next : []
      if (!turnLine) {
        if (up.length === 0) return
        turnLine = el('span', 'turn-line')
        joinLine.parentNode.insertBefore(turnLine, joinLine)
      }
      turnLine.hidden = up.length === 0
      if (up.length === 0) return
      // In a rest whoever has just played is done.
      var parts = (panel.step === 'rest' && next.length > 0 ? [] : [['Now', up]]).concat(next.length > 0 ? [['Next', next]] : [])
      var sig = parts.map(function (part) {
        return part[0] + part[1].map(function (id) { return id + playerDisplayName(findPlayerById(view, id)) }).join()
      }).join('|')
      if (turnLine._sig === sig) return
      turnLine._sig = sig
      clearNode(turnLine)
      for (var i = 0; i < parts.length; i++) {
        var part = el('span', parts[i][0] === 'Next' ? 'turn-part is-next' : 'turn-part')
        part.appendChild(el('span', 'turn-when', parts[i][0]))
        var names = []
        for (var n = 0; n < parts[i][1].length; n++) {
          var player = findPlayerById(view, parts[i][1][n])
          if (!player) continue
          part.appendChild(makeArtImg(player.avatar, 'turn-face', ''))
          names.push(playerDisplayName(player))
        }
        // Two beside each other now and two after them would be too long for one line.
        part.appendChild(el('span', 'turn-name', names.join(' + ')))
        turnLine.appendChild(part)
      }
    }

    function updateGameLine(screen, view) {
      var inGame = isGameScreen(screen)
      if (joinLine) updateTurnLine(screen === 'panel' ? view.panel : null, view)
      if (inGame) stageEl.setAttribute('data-in-game', '')
      else stageEl.removeAttribute('data-in-game')
      var letters = (view && view.code) || (roomInfo && roomInfo.code) || ''
      if (joinLine) {
        joinLine.hidden = !inGame || isRoomFull(view) || !letters || Boolean(turnLine && !turnLine.hidden)
        if (joinLetters && joinLetters.textContent !== letters) {
          joinLetters.textContent = letters
          joinLetters.setAttribute('aria-label', lettersLabel(letters))
        }
      }
      if (backHint) backHint.hidden = !inGame && screen !== 'before'
      // Between two rounds OK is the way on: once the end of the round before is on the glass, and not when it's only known here.
      function writeHint() {
        if (backKey) backKey.textContent = isRest(view) ? 'OK' : 'Back'
        if (backText) backText.textContent = isRest(view) ? 'Next round' : 'Games'
      }
      if (live) live.when(writeHint)
      else writeHint()
    }

    // Who does what, and with what: always at the top left while a game is on.
    function doingLine(screen, view) {
      if (!isRoundScreen(screen) || !view) return ''
      if (view.ready) return HOWTO_HINT
      var line = screen === 'panel' ? view.doing || '' : DOING[screen] || 'Everybody: watch the TV'
      return String(line).replace(/\{(\w+)\}/g, function (_, field) {
        var player = findPlayerById(view, (view.panel && view.panel[field]) || view[field])
        return player ? playerDisplayName(player) : 'Somebody'
      })
    }

    function updateHeader(screen, view) {
      writeHeader(screen, view)
      // Whose turn it is says it better, and there's no room for both.
      var hasTurns = turnLine && !turnLine.hidden && view && view.panel && view.panel.step !== 'rest' && (view.panel.next || []).length > 0
      var line = hasTurns ? ' ' : doingLine(screen, view)
      headerContext.className = line ? 'header-context is-doing' : 'header-context'
      if (line) headerContext.textContent = line
    }

    function writeHeader(screen, view) {
      if (screen === 'choosing') {
        headerContext.textContent = 'Games'
        roundPill.textContent = view.title + ' waits'
        roundPill.hidden = false
      } else if (screen === 'lobby' || (screen === 'results' && resultsChoosing)) {
        headerContext.textContent = 'Games'
        roundPill.hidden = true
      } else if (screen === 'before') {
        headerContext.textContent = 'Before the game'
        roundPill.hidden = true
      } else if (screen === 'how-to') {
        var gTitle = (view && view.title) || 'Get ready'
        headerContext.textContent = gTitle
        roundPill.textContent = 'How to play'
        roundPill.hidden = false
      } else if (screen === 'match-countdown' || screen === 'match-question' || screen === 'match-reveal') {
        headerContext.textContent = 'Picture Match-Up'
        if (view && view.questionNumber && view.totalQuestions) {
          roundPill.textContent = 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions
          roundPill.hidden = false
        } else {
          roundPill.hidden = true
        }
      } else if (screen === 'draw-ready' || screen === 'draw-watch' || screen === 'draw-guess' || screen === 'draw-reveal') {
        headerContext.textContent = 'Draw and Guess'
        if (view && view.turnNumber && view.totalTurns) {
          roundPill.textContent = 'Turn ' + view.turnNumber + ' of ' + view.totalTurns
          roundPill.hidden = false
        } else {
          roundPill.hidden = true
        }
      } else if (screen === 'panel') {
        headerContext.textContent = view.title
        roundPill.textContent = view.panel.pill || ''
        roundPill.hidden = !view.panel.pill
      } else if (screen === 'results' && view.title) {
        headerContext.textContent = view.title + ' \u00b7 Results'
        roundPill.hidden = true
      } else if (screen === 'results') {
        headerContext.textContent = view && view.game === 'draw' ? 'Draw and Guess \u00b7 Results' : 'Picture Match-Up \u00b7 Results'
        roundPill.hidden = true
      } else {
        headerContext.textContent = 'Games'
        roundPill.hidden = true
      }
    }

    function findProgressMap(view) {
      var map = {}
      if (view && Array.isArray(view.playerProgress)) {
        for (var i = 0; i < view.playerProgress.length; i++) {
          var entry = view.playerProgress[i]
          map[entry.playerId] = entry
        }
      }
      return map
    }

    function findRoundPointsMap(view) {
      var map = {}
      if (view && Array.isArray(view.roundPoints)) {
        for (var i = 0; i < view.roundPoints.length; i++) {
          var entry = view.roundPoints[i]
          map[entry.playerId] = entry.points
        }
      }
      return map
    }

    function fitStripNames(strip) {
      if (!strip || !strip.querySelectorAll) return
      var vw = (typeof window !== 'undefined' && window.innerWidth) || 1280
      var scale = vw >= 1600 ? 1.5 : 1
      var maxPx = Math.round(24 * scale)
      var minPx = Math.round(18 * scale)
      var nodes = strip.querySelectorAll('.strip-name')
      for (var i = 0; i < nodes.length; i++) {
        var elNode = nodes[i]
        elNode.className = 'strip-name'
        elNode.style.fontSize = maxPx + 'px'
        if (!elNode.clientWidth) continue
        var fs = maxPx
        while (fs > minPx && elNode.scrollWidth > elNode.clientWidth + 1) {
          fs -= 1
          elNode.style.fontSize = fs + 'px'
        }
        if (elNode.scrollWidth > elNode.clientWidth + 1) {
          // Only after shrinking to the minimum size (18px at 720p / 27px at 1080p), wrap to 2 lines:
          // break at a hyphen or space first, else anywhere.
          elNode.className = 'strip-name is-wrap'
          if (elNode.scrollWidth > elNode.clientWidth + 1) {
            elNode.className = 'strip-name is-wrap is-wrap-any'
          }
        }
      }
    }

    function buildPlayerStrip(view, showRevealPoints) {
      var strip = el('div', 'player-strip')
      strip.setAttribute('aria-label', 'Players')
      var players = (view && view.players) || []
      var progressMap = findProgressMap(view)
      var pointsMap = showRevealPoints ? findRoundPointsMap(view) : {}

      for (var i = 0; i < players.length; i++) {
        var p = players[i]
        var pColor = playerColorOf(p)
        var prog = progressMap[p.id]
        var cls = 'strip-player'
        if (prog && prog.done) cls += ' is-done'
        if (p.away) cls += ' is-away'
        var card = el('div', cls)
        card.setAttribute('data-player-id', p.id)
        card.setAttribute('data-color-slot', String(pColor.slot))

        var stripColor = el('span', 'strip-color')
        stripColor.setAttribute('aria-hidden', 'true')
        stripColor.style.backgroundColor = pColor.hex
        card.appendChild(stripColor)

        if (p.isHost) {
          var crown = el('span', 'strip-crown')
          crown.appendChild(makeCrownSvg())
          card.appendChild(crown)
        }

        if (showRevealPoints && pointsMap[p.id] > 0) {
          card.appendChild(el('span', 'strip-points', '+' + pointsMap[p.id]))
        } else if (prog && prog.done) {
          var tick = el('span', 'strip-tick', '\u2713')
          tick.setAttribute('aria-label', 'Answered')
          card.appendChild(tick)
        }

        card.appendChild(makeArtImg(p.avatar, 'strip-avatar', avatarLabel(p.avatar)))
        card.appendChild(el('div', 'strip-name', playerDisplayName(p)))
        if (p.score !== null) card.appendChild(el('div', 'strip-score', String(p.score || 0)))
        if (p.away) {
          card.appendChild(el('div', 'strip-away', 'Away'))
        }
        strip.appendChild(card)
      }
      return strip
    }

    function buildTimerBar() {
      var track = el('div', 'timer-track')
      track.setAttribute('aria-hidden', 'true')
      var fill = el('div', 'timer-fill')
      track.appendChild(fill)
      activeTimerFill = fill
      return track
    }

    function setTimerSync(timeLeftMs, durationMs) {
      if (typeof timeLeftMs === 'number' && typeof durationMs === 'number' && durationMs > 0) {
        timerSync = {
          timeLeftMs: Math.max(0, timeLeftMs),
          durationMs: durationMs,
          stands: Boolean(currentView && currentView.paused),
          syncedAt: nowMono()
        }
      } else {
        timerSync = null
      }
      paintTimerFrame()
      ensureRaf()
    }

    function paintTimerFrame() {
      if (!timerSync) return
      var elapsed = timerSync.stands ? 0 : Math.max(0, nowMono() - timerSync.syncedAt)
      var left = Math.max(0, timerSync.timeLeftMs - elapsed)
      var ratio = Math.max(0, Math.min(1, left / timerSync.durationMs))

      if (activeTimerFill) {
        activeTimerFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')'
        if (ratio <= 0.2) {
          activeTimerFill.className = 'timer-fill is-low'
        } else {
          activeTimerFill.className = 'timer-fill'
        }
      }
      if (activeCountdownEl) {
        var secs = Math.max(1, Math.ceil(left / 1000))
        var txt = String(secs)
        if (activeCountdownEl.textContent !== txt) {
          activeCountdownEl.textContent = txt
          if (currentScreen === 'match-countdown' && secs !== lastCountdownDigit) {
            lastCountdownDigit = secs
            playSound('tick')
          }
        }
      }
    }

    function ensureRaf() {
      if (rafId !== null || typeof requestAnimationFrame !== 'function') return
      if (!timerSync || timerSync.stands) return
      rafId = requestAnimationFrame(function step() {
        rafId = null
        if (!timerSync) return
        paintTimerFrame()
        var elapsed = nowMono() - timerSync.syncedAt
        if (elapsed < timerSync.timeLeftMs + 250) {
          rafId = requestAnimationFrame(step)
        }
      })
    }

    function findPlayerById(view, playerId) {
      var list = (view && view.players) || []
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === playerId) return list[i]
      }
      return null
    }

    function clearPersistentShells() {
      mountedJoin = null
      mountedLobby = null
      mountedResults = null
      mountedHowTo = null
      settingsOpen = false
      resultsChoosing = false
      focusRows = []
    }

    function renderCenterState(title, sub) {
      clearPersistentShells()
      clearNode(screenRoot)
      var box = el('div', 'center-state')
      box.appendChild(el('h1', 'center-title', title))
      if (sub) {
        box.appendChild(el('p', 'center-sub', sub))
      }
      screenRoot.appendChild(box)
    }

    function renderConnecting() {
      renderCenterState(connectingTitle, connectingSub)
    }

    function renderClosed() {
      renderCenterState(closedTitle, closedSub)
    }

    function renderReplaced() {
      renderCenterState('This game is open in another window.', 'Close this window or reload to take over.')
    }

    // --- TV Choosing Wall (shared by Lobby and Results "Another game") ---
    function clearStalePending(setup) {
      var now = nowMono()
      if (pendingChoose && (setup.chosen === pendingChoose.id || now - pendingChoose.sentAt > PENDING_SIGNAL_TIMEOUT_MS)) {
        pendingChoose = null
      }
      if (pendingOption) {
        var matched = false
        for (var i = 0; i < setup.options.length; i++) {
          var row = setup.options[i]
          if (row.key === pendingOption.key && row.value === pendingOption.value && setup.chosen === pendingOption.game) {
            matched = true
            break
          }
        }
        if (matched || now - pendingOption.sentAt > PENDING_SIGNAL_TIMEOUT_MS) {
          pendingOption = null
        }
      }
      if (pendingStart && (
        !currentView ||
        pendingStart.stage !== currentView.stageNumber ||
        now - pendingStart.sentAt > PENDING_SIGNAL_TIMEOUT_MS
      )) {
        clearPendingStart(false)
      }
      if (pendingPlayAgain && (
        !currentView ||
        pendingPlayAgain.stage !== currentView.stageNumber ||
        now - pendingPlayAgain.sentAt > PENDING_SIGNAL_TIMEOUT_MS
      )) {
        clearPendingPlayAgain(false)
      }
    }

    // What it shows stays while the page is open, whoever chooses a game and after one too. It's this screen's own:
    // the phones have theirs.
    var gameFilter = 'all'
    function triggerFilterActivate(id) {
      if (!mountedLobby) return
      playSound('pop')
      statusNotice = ''
      gameFilter = id
      syncMountedWall()
    }

    function triggerGameTileActivate(gameId) {
      if (!currentView) return
      var stage = currentView.stageNumber
      var setup = normalizeTvSetup(currentView)
      var game = null
      for (var i = 0; i < setup.games.length; i++) {
        if (setup.games[i].id === gameId) {
          game = setup.games[i]
          break
        }
      }
      if (!game || !onSignal) return
      if (currentScreen === 'choosing') {
        if (game.id === currentView.game) keepPlaying()
        else if (!game.ok && game.why !== 'players') { // Whoever is missing is asked for on the screen before it.
          playSound('oops')
          flashNotice(whyNotFullText(game, setup.connected))
        } else if (onSwitch) {
          playSound('pop')
          onSwitch({ game: game.id, title: game.title, from: currentView.game, fromTitle: currentView.title, stage: stage })
        }
        return
      }

      openBefore(setup, game)
    }

    // One press on a game leads to the screen before it, and one more starts it there. Whoever is missing is asked for
    // there too. What only the family's page can add is said here.
    function openBefore(setup, game) {
      if (!game.ok && game.why !== 'players') {
        playSound('oops')
        flashNotice(whyNotFullText(game, setup.connected))
        return
      }
      if (pendingChoose && pendingChoose.id === game.id) return
      pendingChoose = { id: game.id, sentAt: nowMono() }
      playSound('pop')
      emitSignal('Open ' + game.id, { kind: 'choose', game: game.id, stage: currentView.stageNumber, screen: currentScreen })
      syncMountedWall()
    }

    function triggerPlayActivate() {
      if (!currentView) return
      if (currentScreen === 'choosing') return keepPlaying()
      var setup = normalizeTvSetup(currentView)
      if (setup.chosenGame) openBefore(setup, setup.chosenGame)
    }

    // --- The screen before a game: before.js ---
    var beforeScreen = root.HafaBefore ? root.HafaBefore.create({
      el: el, art: makeArtImg, name: playerDisplayName, drawing: makeHowToDrawing,
      color: function (player) { return playerColorOf(player).hex },
      qr: function () { return buildQrPanel('') },
      updateQr: function (panel, view) { updateQrPanel(panel, '', view) },
      whyNot: function (game, setup) { return whyNotFullText(game, setup.connected) },
      notice: function (text) { playSound('oops'); flashNotice(text) },
      pressed: function (key) { focusKey = key; pressBefore() },
      signal: function (name) { playSound('pop'); emitSignal(name, { kind: 'who', screen: 'before' }); renderBefore(currentView) },
      set: function (key, value) { triggerOptionActivate(currentView.before.game, key, value) },
      start: function () { triggerStartActivate(currentView.stageNumber, currentView.before.game) }
    }) : null

    function pressBefore() {
      // OK was for the list of games.
      if (!onSignal || nowMono() - screenEnteredAt < DOUBLE_TAP_GUARD_MS) return
      beforeScreen.press(focusKey, currentView)
    }

    function renderBefore(view) {
      mountedJoin = null
      mountedLobby = null
      mountedResults = null
      mountedHowTo = null
      settingsOpen = false
      resultsChoosing = false
      var setup = normalizeTvSetup(view)
      clearStalePending(setup)
      focusRows = beforeScreen.render(screenRoot, view, setup, { isStarting: Boolean(pendingStart), notice: statusNotice })
      if (focusKey === 'before:start' && !beforeScreen.canStart() && !pendingStart) focusKey = beforeScreen.firstKey(view)
      ensureValidFocus(beforeScreen.firstKey(view), false)
    }

    // Back into the game that waits under the list.
    function keepPlaying() {
      playSound('go')
      emitSignal('Go on ' + currentView.game, { kind: 'go-on', game: currentView.game })
    }

    function triggerStartActivate(capturedStage, expectedGameId) {
      if (!currentView) return
      if (currentScreen === 'choosing') return keepPlaying()
      var stage = typeof capturedStage === 'number' ? capturedStage : currentView.stageNumber
      // Protection 2: never act on a stale stage!
      if (currentView.stageNumber !== stage) return
      // Protection 3: ignore double-OK on the same stage while start is in flight!
      if (pendingStart && pendingStart.stage === stage) return
      var setup = normalizeTvSetup(currentView)
      var game = setup.chosenGame
      // Never start a different game than the one shown when OK was pressed.
      if (expectedGameId && (!game || game.id !== expectedGameId)) return
      if (!game || !game.ok) {
        playSound('oops')
        flashNotice(whyNotFullText(game, setup.connected))
        return
      }
      clearPendingStart(false)
      pendingStart = { stage: stage, game: game.id, sentAt: nowMono() }
      pendingStartTimer = setTimeout(function () {
        clearPendingStart(true)
      }, PENDING_SIGNAL_TIMEOUT_MS)
      lastStartAt = nowMono()
      playSound('go')
      emitSignal(signalForStart(setup, game.id), {
        kind: 'start',
        game: game.id,
        stage: stage,
        screen: currentScreen
      })
      if (currentScreen === 'before') renderBefore(currentView)
      if (mountedResults && !resultsChoosing) syncMountedResults()
    }

    function triggerPlayAgainActivate(capturedStage) {
      if (!currentView || currentScreen !== 'results' || resultsChoosing) return
      // Never vanish results on an accidental OK/tap right as a game ends.
      if (isResultsSettling()) return
      var stage = typeof capturedStage === 'number' ? capturedStage : currentView.stageNumber
      if (currentView.stageNumber !== stage) return
      if ((pendingStart && pendingStart.stage === stage) || (pendingPlayAgain && pendingPlayAgain.stage === stage)) return
      var setup = normalizeTvSetup(currentView)
      var playedId = currentView.game || setup.chosen
      var playedGame = null
      for (var i = 0; i < setup.games.length; i++) {
        if (setup.games[i].id === playedId) {
          playedGame = setup.games[i]
          break
        }
      }
      if (!playedGame) playedGame = setup.chosenGame
      if (!playedGame || !playedGame.ok) {
        playSound('oops')
        flashNotice(whyNotFullText(playedGame, setup.connected))
        return
      }
      if (setup.chosen === playedGame.id) {
        triggerStartActivate(stage, playedGame.id)
        return
      }
      // Choose the game that just finished first; syncMountedResults will start it once confirmed.
      clearPendingPlayAgain(false)
      pendingChoose = { id: playedGame.id, sentAt: nowMono() }
      pendingPlayAgain = { stage: stage, game: playedGame.id, sentAt: nowMono() }
      pendingPlayAgainTimer = setTimeout(function () {
        clearPendingPlayAgain(true)
      }, PENDING_SIGNAL_TIMEOUT_MS)
      playSound('go')
      emitSignal(signalForChoose(setup, playedGame.id), {
        kind: 'choose',
        game: playedGame.id,
        stage: stage,
        screen: currentScreen
      })
      syncMountedResults()
    }

    function triggerOptionActivate(gameId, key, value, capturedStage) {
      if (!currentView) return
      var stage = typeof capturedStage === 'number' ? capturedStage : currentView.stageNumber
      if (currentView.stageNumber !== stage) return
      var setup = normalizeTvSetup(currentView)
      // Protection 2: a slow tap can't change a different game's option.
      if (setup.chosen !== gameId) return
      pendingOption = { game: gameId, key: key, value: value, sentAt: nowMono() }
      playSound('pop')
      emitSignal(signalForOption(setup, gameId, key, value), {
        kind: 'set',
        game: gameId,
        key: key,
        value: value,
        stage: stage,
        screen: currentScreen
      })
      if (currentScreen === 'before') renderBefore(currentView)
      else syncMountedWall()
    }

    function openSettingsOverlay(returnKey) {
      if (!currentView) return
      var setup = normalizeTvSetup(currentView)
      if (!setup.options || setup.options.length === 0) return
      settingsOpen = true
      settingsReturnKey = returnKey || focusKey || 'action:settings'
      var firstOpt = setup.options[0]
      var firstVal = firstOpt ? firstOpt.value : null
      focusKey = firstOpt && firstVal ? ('opt:' + firstOpt.key + ':' + firstVal) : 'settings:done'
      playSound('pop')
      syncMountedWall()
      applyFocusVisuals(true)
    }

    function closeSettingsOverlay() {
      if (!settingsOpen) return false
      settingsOpen = false
      focusKey = settingsReturnKey || 'action:settings'
      playSound('tick')
      syncMountedWall()
      ensureValidFocus('action:settings', true)
      return true
    }

    // The way back, bottom left wherever no game is on.
    function makePhotosBtn(key) {
      var btn = el('button', 'tv-cta-btn tv-cta-secondary tv-photos-btn', 'Back to photos')
      btn.type = 'button'
      btn.hidden = !onPhotos
      btn.setAttribute('data-focus-key', key)
      btn.addEventListener('click', goToPhotos)
      return btn
    }

    function goToPhotos() {
      if (!onPhotos || isResultsSettling() || isJoinSettling()) return
      onPhotos()
    }

    // --- Nobody is in yet: joining is the whole screen, with the games as a taste ---
    function ensureJoinShell() {
      if (mountedJoin && screenRoot.contains(mountedJoin.layout)) return mountedJoin
      clearNode(screenRoot)
      var layout = el('div', 'tv-join-layout')
      var main = el('section', 'tv-join-main')
      main.setAttribute('aria-label', 'Join the games')

      var frame = el('div', 'tv-join-qr')
      var canvas = document.createElement('canvas')
      canvas.className = 'qr-canvas-lg'
      canvas.setAttribute('aria-label', 'Square code for your phone')
      frame.appendChild(canvas)
      main.appendChild(frame)

      var copy = el('div', 'tv-join-copy')
      copy.appendChild(el('h1', 'tv-join-title', 'Point your phone\u2019s camera here to play'))
      var awayEl = el('p', 'tv-join-away', '')
      awayEl.hidden = true
      copy.appendChild(awayEl)
      var other = el('div', 'tv-join-other')
      other.appendChild(el('p', 'tv-join-ask', 'No camera? On the home Wi-Fi, go to'))
      var addrEl = el('p', 'tv-join-address', '')
      other.appendChild(addrEl)
      var letters = el('p', 'tv-join-letters')
      letters.appendChild(el('span', 'tv-join-ask', 'and type'))
      var codeEl = el('span', 'tv-join-code', '')
      letters.appendChild(codeEl)
      other.appendChild(letters)
      copy.appendChild(other)
      main.appendChild(copy)
      layout.appendChild(main)

      var taste = el('div', 'tv-join-games')
      taste.setAttribute('aria-hidden', 'true')
      layout.appendChild(taste)

      var foot = el('div', 'tv-join-foot')
      var photosBtn = makePhotosBtn('action:photos')
      foot.appendChild(photosBtn)
      layout.appendChild(foot)
      screenRoot.appendChild(layout)
      mountedJoin = {
        layout: layout, canvas: canvas, frame: frame, awayEl: awayEl, addrEl: addrEl, codeEl: codeEl,
        taste: taste, photosBtn: photosBtn, lastQrKey: '', lastGamesSig: ''
      }
      return mountedJoin
    }

    function renderJoin(view) {
      var shell = ensureJoinShell()
      var letters = (view && view.code) || (roomInfo && roomInfo.code) || ''
      if (shell.codeEl.textContent !== letters) {
        shell.codeEl.textContent = letters
        shell.codeEl.setAttribute('aria-label', lettersLabel(letters))
      }
      var address = shortAddress(roomInfo && roomInfo.address)
      if (shell.addrEl.textContent !== address) shell.addrEl.textContent = address
      var qrKey = roomInfo && roomInfo.qr ? roomInfo.code + ':' + roomInfo.qr.length + ':' + shell.frame.clientWidth : ''
      if (qrKey && shell.lastQrKey !== qrKey) {
        shell.lastQrKey = qrKey
        renderQrToCanvas(shell.canvas, roomInfo.qr)
      }

      var away = (view && view.players) || []
      shell.awayEl.hidden = away.length === 0
      shell.awayEl.textContent = away.length === 0 ? '' : (away.length === 1
        ? playerDisplayName(away[0]) + ' is away. Open the phone to come back.'
        : away.length + ' players are away. Open a phone to come back.')

      var games = normalizeTvSetup(view).games.slice(0, TASTE_GAMES)
      var gamesSig = games.map(function (game) { return game.id }).join(',')
      if (shell.lastGamesSig !== gamesSig) {
        shell.lastGamesSig = gamesSig
        clearNode(shell.taste)
        for (var i = 0; i < games.length; i++) shell.taste.appendChild(makeGameIconNode(games[i], 'tv-wall-icon'))
      }
      focusRows = onPhotos ? [[{ key: 'action:photos', el: shell.photosBtn }]] : []
      ensureValidFocus('action:photos', false)
    }

    // Where the ring is first: on the chosen game. While nobody is in, on one that can be played without a phone.
    function firstGame(view) {
      var setup = normalizeTvSetup(view)
      var playable = isNobodyIn(view) ? setup.games.filter(function (game) { return game.ok })[0] : null
      return 'game:' + (playable && !(setup.chosenGame && setup.chosenGame.ok) ? playable.id : setup.chosen)
    }

    // The games to choose from, or the way in while nobody is.
    function renderChoosing(view) {
      var nobody = currentScreen !== 'choosing' && isEmpty(view)
      if (nobody && !mountedJoin || !nobody && !mountedLobby) {
        // The first one came in, or the last one went.
        if (nobody ? mountedLobby : mountedJoin) joinChangedAt = nowMono()
        settingsOpen = false
        focusKey = nobody ? 'action:photos' : firstGame(view)
      }
      if (nobody) {
        mountedLobby = null
        renderJoin(view)
        return
      }
      mountedJoin = null
      ensureLobbyShell()
      syncMountedWall()
    }

    function ensureLobbyShell() {
      if (mountedLobby && screenRoot.contains(mountedLobby.layout)) return mountedLobby
      clearNode(screenRoot)
      var layout = el('div', 'tv-lobby-layout')

      // Left column: QR + Who's in
      var leftCol = el('div', 'tv-lobby-left')
      var qrPanel = buildQrPanel(INVITE)
      leftCol.appendChild(qrPanel)

      var roster = el('section', 'tv-lobby-roster')
      roster.setAttribute('aria-label', 'Players')
      var rosterHead = el('div', 'tv-roster-head')
      var rosterTitle = el('h2', 'tv-roster-title', 'Players')
      var rosterCount = el('span', 'tv-roster-count', '')
      rosterHead.appendChild(rosterTitle)
      rosterHead.appendChild(rosterCount)
      roster.appendChild(rosterHead)

      var chooserBanner = el('div', 'tv-chooser-banner')
      var chooserCrown = el('span', 'tv-chooser-crown')
      chooserCrown.appendChild(makeCrownSvg())
      var chooserText = el('span', 'tv-chooser-text')
      var chooserName = el('span', 'tv-chooser-name', '')
      chooserText.appendChild(chooserName)
      chooserText.appendChild(el('span', 'tv-chooser-verb', ' chooses'))
      chooserBanner.appendChild(chooserCrown)
      chooserBanner.appendChild(chooserText)
      chooserBanner.hidden = true
      roster.appendChild(chooserBanner)

      var rosterEmpty = el('p', 'tv-roster-empty', 'Play in front of the camera, or join with a phone.')
      roster.appendChild(rosterEmpty)
      var rosterGrid = el('div', 'tv-roster-grid is-single-col')
      roster.appendChild(rosterGrid)
      leftCol.appendChild(roster)
      var photosBtn = makePhotosBtn('action:photos')
      leftCol.appendChild(photosBtn)
      var houseMark = el('div', 'house-mark')
      houseMark.hidden = true
      leftCol.appendChild(houseMark)
      layout.appendChild(leftCol)

      // Right column: filters, the wall of pictures and the action bar
      var rightCol = el('section', 'tv-wall-col')
      rightCol.setAttribute('aria-label', 'Choose a game')

      var filterRow = el('div', 'tv-wall-filters')
      filterRow.setAttribute('role', 'group')
      filterRow.setAttribute('aria-label', 'Which games to show')
      var filterBtns = {}
      GAME_FILTERS.forEach(function (filter) {
        var btn = el('button', 'tv-wall-filter', filter.label)
        btn.type = 'button'
        btn.setAttribute('data-focus-key', 'filter:' + filter.id)
        btn.addEventListener('click', function () {
          focusKey = 'filter:' + filter.id
          triggerFilterActivate(filter.id)
        })
        filterBtns[filter.id] = btn
        filterRow.appendChild(btn)
      })
      rightCol.appendChild(filterRow)

      var wallWindow = el('div', 'tv-wall-window')
      var wallGroupsEl = el('div', 'tv-wall-groups')
      var wallMore = el('div', 'tv-wall-more', 'More games \u25BE')
      wallMore.setAttribute('aria-hidden', 'true')
      wallMore.hidden = true
      wallGroupsEl.addEventListener('scroll', syncWallMore)
      wallWindow.appendChild(wallGroupsEl)
      wallWindow.appendChild(wallMore)
      rightCol.appendChild(wallWindow)

      var actionBar = el('div', 'tv-action-bar')
      var actionInfo = el('div', 'tv-action-info')
      var actionHead = el('div', 'tv-action-head')
      var actionTitle = el('span', 'tv-action-title', '')
      var actionPlays = el('span', 'tv-action-plays', '')
      actionHead.appendChild(actionTitle)
      actionHead.appendChild(actionPlays)
      var actionReason = el('div', 'tv-action-reason', '')
      var noticeEl = el('div', 'tv-action-notice', '')
      noticeEl.hidden = true
      actionInfo.appendChild(actionHead)
      actionInfo.appendChild(actionReason)
      actionInfo.appendChild(noticeEl)
      actionBar.appendChild(actionInfo)

      var actionBtns = el('div', 'tv-action-btns')
      var startBtn = el('button', 'tv-cta-btn tv-cta-primary', 'Play')
      startBtn.type = 'button'
      startBtn.setAttribute('data-focus-key', 'action:start')
      startBtn.addEventListener('click', function () {
        focusKey = 'action:start'
        triggerPlayActivate()
      })

      var settingsBtn = el('button', 'tv-cta-btn tv-cta-secondary', 'Settings')
      settingsBtn.type = 'button'
      settingsBtn.setAttribute('data-focus-key', 'action:settings')
      settingsBtn.addEventListener('click', function () {
        focusKey = 'action:settings'
        openSettingsOverlay('action:settings')
      })

      var backResultsBtn = el('button', 'tv-cta-btn tv-cta-secondary', 'Scores')
      backResultsBtn.type = 'button'
      backResultsBtn.setAttribute('data-focus-key', 'action:back-results')
      backResultsBtn.hidden = true
      backResultsBtn.addEventListener('click', function () {
        exitResultsChoosing()
      })

      actionBtns.appendChild(startBtn)
      actionBtns.appendChild(settingsBtn)
      actionBtns.appendChild(backResultsBtn)
      actionBar.appendChild(actionBtns)
      rightCol.appendChild(actionBar)
      layout.appendChild(rightCol)

      // Settings overlay (at most 3 rows)
      var settingsBackdrop = el('div', 'tv-settings-backdrop')
      settingsBackdrop.setAttribute('role', 'dialog')
      settingsBackdrop.setAttribute('aria-modal', 'true')
      settingsBackdrop.setAttribute('aria-label', 'Game settings')
      settingsBackdrop.hidden = true

      var settingsPanel = el('div', 'tv-settings-panel')
      var settingsTitle = el('h2', 'tv-settings-title', 'Settings')
      var settingsRowsEl = el('div', 'tv-settings-rows')
      var settingsFooter = el('div', 'tv-settings-footer')
      var settingsDoneBtn = el('button', 'tv-cta-btn tv-cta-primary', 'Done')
      settingsDoneBtn.type = 'button'
      settingsDoneBtn.setAttribute('data-focus-key', 'settings:done')
      settingsDoneBtn.addEventListener('click', function () {
        closeSettingsOverlay()
      })
      var settingsHint = el('span', 'tv-settings-hint', 'Arrows move \u00b7 OK chooses \u00b7 Back closes')
      settingsFooter.appendChild(settingsDoneBtn)
      settingsFooter.appendChild(settingsHint)
      settingsPanel.appendChild(settingsTitle)
      settingsPanel.appendChild(settingsRowsEl)
      settingsPanel.appendChild(settingsFooter)
      settingsBackdrop.appendChild(settingsPanel)
      layout.appendChild(settingsBackdrop)

      screenRoot.appendChild(layout)

      mountedLobby = {
        layout: layout,
        qrPanel: qrPanel,
        rosterTitle: rosterTitle,
        rosterCount: rosterCount,
        chooserBanner: chooserBanner,
        chooserName: chooserName,
        photosBtn: photosBtn,
        houseMark: houseMark,
        rosterGrid: rosterGrid,
        rosterEmpty: rosterEmpty,
        playerNodes: {},
        wallGroupsEl: wallGroupsEl,
        wallMore: wallMore,
        shownChosen: null,
        filterRow: filterRow,
        filterBtns: filterBtns,
        tileNodes: {},
        lastGamesSig: '',
        actionBar: actionBar,
        actionInfo: actionInfo,
        actionHead: actionHead,
        actionTitle: actionTitle,
        actionPlays: actionPlays,
        actionReason: actionReason,
        noticeEl: noticeEl,
        startBtn: startBtn,
        settingsBtn: settingsBtn,
        backResultsBtn: backResultsBtn,
        settingsBackdrop: settingsBackdrop,
        settingsTitle: settingsTitle,
        settingsRowsEl: settingsRowsEl,
        settingsDoneBtn: settingsDoneBtn,
        settingsRowNodes: {},
        lastOptionsSig: ''
      }
      return mountedLobby
    }

    function syncLobbyPlayers(shell, view) {
      var players = (view && view.players) || []
      var count = players.length
      var full = isRoomFull(view)
      shell.photosBtn.hidden = !onPhotos || currentScreen === 'choosing' // Over a game nothing ends it with one press.

      shell.layout.className = 'tv-lobby-layout' + (full ? ' is-full' : (count > 5 ? ' is-many is-crowded' : (count > 4 ? ' is-many' : '')))
      if (root.HafaHouse) root.HafaHouse.mark(shell.houseMark, view && view.house)
      shell.qrPanel.hidden = full
      if (!full) {
        updateQrPanel(shell.qrPanel, INVITE, view)
      }

      shell.rosterTitle.textContent = full ? roomFullCopy(view) : 'Players'
      shell.rosterEmpty.hidden = players.length > 0
      shell.rosterCount.textContent = full || players.length === 0 ? '' : String(countConnected(players))

      var host = hostPlayerOf(view)
      if (isHere(host)) {
        shell.chooserName.textContent = playerDisplayName(host)
        shell.chooserBanner.hidden = false
      } else {
        shell.chooserBanner.hidden = true
      }


      var keepIds = {}
      for (var ai = 0; ai < players.length; ai++) {
        if (players[ai] && players[ai].id) keepIds[players[ai].id] = true
      }

      for (var i = 0; i < players.length; i++) {
        var p = players[i]
        var pColor = playerColorOf(p)
        var entry = shell.playerNodes[p.id]
        if (!entry) {
          var card = el('div', 'tv-roster-chip')
          var colorBar = el('span', 'tv-roster-color')
          colorBar.setAttribute('aria-hidden', 'true')
          var avatar = makeArtImg(p.avatar, 'tv-roster-avatar', avatarLabel(p.avatar))
          var meta = el('div', 'tv-roster-meta')
          var nameRow = el('div', 'tv-roster-name-row')
          var crown = el('span', 'tv-roster-crown')
          crown.setAttribute('aria-label', 'Chooses')
          crown.appendChild(makeCrownSvg())
          var nameEl = el('div', 'tv-roster-name', '')
          var awayEl = el('span', 'tv-roster-away', 'Away')
          nameRow.appendChild(crown)
          nameRow.appendChild(nameEl)
          nameRow.appendChild(awayEl)
          meta.appendChild(nameRow)
          card.appendChild(colorBar)
          card.appendChild(avatar)
          card.appendChild(meta)
          entry = { card: card, colorBar: colorBar, avatar: avatar, crown: crown, nameEl: nameEl, awayEl: awayEl }
          shell.playerNodes[p.id] = entry
        }
        var cls = 'tv-roster-chip' + (p.isHost ? ' is-host' : '') + (p.away ? ' is-away' : '')
        if (entry.card.className !== cls) entry.card.className = cls
        entry.card.setAttribute('data-player-id', p.id)
        entry.card.setAttribute('data-color-slot', String(pColor.slot))
        entry.colorBar.style.backgroundColor = pColor.hex
        entry.crown.hidden = !p.isHost
        var dispName = playerDisplayName(p)
        if (entry.nameEl.textContent !== dispName) entry.nameEl.textContent = dispName
        entry.awayEl.hidden = !p.away
        if (entry.card.parentNode !== shell.rosterGrid) {
          shell.rosterGrid.appendChild(entry.card)
        }
      }
      for (var oldId in shell.playerNodes) {
        if (Object.prototype.hasOwnProperty.call(shell.playerNodes, oldId) && !keepIds[oldId]) {
          var dead = shell.playerNodes[oldId].card
          if (dead.parentNode) dead.parentNode.removeChild(dead)
          delete shell.playerNodes[oldId]
        }
      }
      if (far) far.players()
    }

    function syncMountedWall() {
      if (!mountedLobby || !currentView) return
      var shell = mountedLobby
      var view = currentView
      var setup = normalizeTvSetup(view)
      var filters = filtersOf(setup.games)
      // Only a filter that has no game any more gives way to all of them.
      var shown = filters.filter(function (one) { return one.id === gameFilter })[0] || GAME_FILTERS[0]
      if (lastConfirmedChosen !== null && setup.chosen !== lastConfirmedChosen) {
        var tvPicked = Boolean(
          (pendingChoose && pendingChoose.id === setup.chosen) ||
          (pendingPlayAgain && pendingPlayAgain.game === setup.chosen)
        )
        if (!tvPicked) {
          // The ring goes where the phone is, but not off what somebody has just pressed here: that comes next. And not
          // when the filter here hides that game.
          if (!shown.has(setup.chosenGame)) remoteUsed = false
          else if (!pendingChoose || nowMono() - pendingChoose.sentAt > PENDING_SIGNAL_TIMEOUT_MS) {
            remoteUsed = false
            if (settingsOpen) settingsReturnKey = 'game:' + setup.chosen
            else focusKey = 'game:' + setup.chosen
          }
        }
      }
      lastConfirmedChosen = setup.chosen
      clearStalePending(setup)
      syncLobbyPlayers(shell, view)

      var groups = sectionsOf(setup.games.filter(shown.has))
      // Where the ring goes when what it was on isn't here: to the chosen game, or the first one shown.
      var homeId = setup.chosenGame && !shown.has(setup.chosenGame) && groups.length > 0 ? groups[0].games[0].id : setup.chosen
      if (focusKey && focusKey.indexOf('game:') === 0 && setup.games.some(function (one) { return 'game:' + one.id === focusKey && !shown.has(one) })) {
        focusKey = 'game:' + homeId
      }
      var gamesSig = shown.id
      for (var gIdx = 0; gIdx < groups.length; gIdx++) {
        gamesSig += '|' + groups[gIdx].id + ':' + groups[gIdx].games.map(function (one) { return one.id }).join(',')
      }

      // Only build wall DOM structure when the games shown change (never on player join or pick!)
      if (shell.lastGamesSig !== gamesSig) {
        shell.lastGamesSig = gamesSig
        clearNode(shell.wallGroupsEl)
        shell.tileNodes = {}
        var totalGames = 0
        var lineCount = 0
        var longest = 0
        for (var lc = 0; lc < groups.length; lc++) {
          var its = wallLines(groups[lc].games)
          totalGames += groups[lc].games.length
          lineCount += its.length
          longest = Math.max(longest, its[0].length)
        }
        shell.wallGroupsEl.className = 'tv-wall-groups' + (totalGames <= 4 && longest <= 2 ? ' is-few' : (lineCount > 2 ? ' is-many' : ''))
        shell.wallGroupsEl.scrollTop = 0
        shell.shownChosen = null

        for (var gi = 0; gi < groups.length; gi++) {
          var grp = groups[gi]
          var sec = el('div', 'tv-wall-group')
          sec.setAttribute('data-uses', grp.id)
          var label = el('div', 'tv-wall-group-label')
          label.appendChild(makeUsesSvg(grp.id))
          label.appendChild(el('span', '', grp.heading))
          sec.appendChild(label)
          var lines = wallLines(grp.games)
          var rowEl = null
          for (var ti = 0, li = 0, inLine = 0; ti < grp.games.length; ti++, inLine++) {
            if (!rowEl || inLine === lines[li].length) {
              if (rowEl) li += 1
              inLine = 0
              rowEl = el('div', 'tv-wall-row count-' + lines[0].length)
              sec.appendChild(rowEl)
            }
            var game = grp.games[ti]
            var tile = el('button', 'tv-wall-tile')
            tile.type = 'button'
            tile.setAttribute('data-game-id', game.id)
            tile.setAttribute('data-focus-key', 'game:' + game.id)

            var iconBox = el('div', 'tv-wall-icon-box')
            iconBox.appendChild(makeGameIconNode(game, 'tv-wall-icon'))
            tile.appendChild(iconBox)
            tile.appendChild(makeUsesSvg(game.uses))

            var chosenBadge = el('span', 'tv-wall-chosen-badge', '\u2713')
            chosenBadge.setAttribute('aria-hidden', 'true')
            chosenBadge.hidden = true
            tile.appendChild(chosenBadge)

            var textStack = el('div', 'tv-wall-text')
            var titleEl = el('span', 'tv-wall-title', game.title)
            textStack.appendChild(titleEl)

            // How many play, and what's missing, sits below the title so the picture always stays clear.
            var countLine = el('span', 'tv-wall-count', game.count)
            textStack.appendChild(countLine)
            var reasonPill = el('span', 'tv-wall-reason', '')
            reasonPill.hidden = true
            textStack.appendChild(reasonPill)
            tile.appendChild(textStack)

            ;(function (gid) {
              tile.addEventListener('click', function () {
                focusKey = 'game:' + gid
                applyFocusVisuals(false)
                updateLobbyActionBar()
                triggerGameTileActivate(gid)
              })
            }(game.id))

            rowEl.appendChild(tile)
            shell.tileNodes[game.id] = {
              btn: tile,
              countLine: countLine,
              reasonPill: reasonPill,
              chosenBadge: chosenBadge,
              titleEl: titleEl
            }
          }
          // The tiles of a shorter line are as wide as those above it.
          for (var sp = lines[li].length; sp < lines[0].length; sp++) rowEl.appendChild(el('span', 'tv-wall-spacer'))
          shell.wallGroupsEl.appendChild(sec)
        }
      }

      // Update every game tile IN PLACE (preserving DOM identity & focus!)
      var filterItems = []
      var hadFocus = document.activeElement
      for (var fb = 0; fb < GAME_FILTERS.length; fb++) {
        var filterId = GAME_FILTERS[fb].id
        var filterBtn = shell.filterBtns[filterId]
        filterBtn.hidden = filters.indexOf(GAME_FILTERS[fb]) < 0
        filterBtn.setAttribute('aria-pressed', shown.id === filterId ? 'true' : 'false')
        if (!filterBtn.hidden) filterItems.push({ key: 'filter:' + filterId, el: filterBtn })
        else if (focusKey === 'filter:' + filterId) focusKey = 'filter:all'
      }
      var filterWent = hadFocus && hadFocus.hidden && hadFocus.parentNode === shell.filterRow
      var wallFocusRows = [filterItems]
      for (var ug = 0; ug < groups.length; ug++) {
        var rItems = []
        var rowOf = null
        for (var ut = 0; ut < groups[ug].games.length; ut++) {
          var gm = groups[ug].games[ut]
          var ref = shell.tileNodes[gm.id]
          if (!ref) continue
          var isChosen = setup.chosen === gm.id
          var isPending = Boolean(pendingChoose && pendingChoose.id === gm.id && !isChosen)
          var isFocused = focusKey === 'game:' + gm.id
          var tileCls = 'tv-wall-tile' +
            (isChosen ? ' is-chosen' : '') +
            (!gm.ok ? ' is-unavailable' : '') +
            (isPending ? ' is-pending' : '') +
            (isFocused ? ' is-focused' : '')
          if (ref.btn.className !== tileCls) ref.btn.className = tileCls
          ref.btn.setAttribute('aria-pressed', isChosen ? 'true' : 'false')
          ref.btn.setAttribute('aria-disabled', gm.ok ? 'false' : 'true')
          var reasonShort = whyNotText(gm, setup.connected)
          // Too few players: the count in grey says it.
          var pill = gm.why === 'photos' || gm.why === 'words' ? reasonShort : ''
          ref.reasonPill.textContent = pill
          ref.reasonPill.hidden = !pill
          ref.chosenBadge.hidden = !isChosen
          if (ref.titleEl.textContent !== gm.title) ref.titleEl.textContent = gm.title
          var ariaLabel = gm.title + (isChosen ? ', chosen' : '') + ', ' + groups[ug].spoken + ', ' + gm.plays + (reasonShort ? ', ' + reasonShort : '')
          ref.btn.setAttribute('aria-label', ariaLabel)
          if (rowOf && ref.btn.parentNode !== rowOf) {
            wallFocusRows.push(rItems)
            rItems = []
          }
          rowOf = ref.btn.parentNode
          rItems.push({ key: 'game:' + gm.id, el: ref.btn })
        }
        if (rItems.length > 0) wallFocusRows.push(rItems)
      }

      // What somebody chose on a phone comes into view here as well.
      if (shell.shownChosen !== setup.chosen) {
        var chosenTile = shell.tileNodes[setup.chosen]
        if (chosenTile) showTile(chosenTile.btn, shell.shownChosen === null)
        shell.shownChosen = setup.chosen
      }
      syncWallMore()

      var activeGame = setup.chosenGame
      updateLobbyActionBar()

      var actionRow = []
      if (!shell.photosBtn.hidden) actionRow.push({ key: 'action:photos', el: shell.photosBtn })
      if (!shell.startBtn.hidden) actionRow.push({ key: 'action:start', el: shell.startBtn })
      if (!shell.settingsBtn.hidden) actionRow.push({ key: 'action:settings', el: shell.settingsBtn })
      if (!shell.backResultsBtn.hidden) actionRow.push({ key: 'action:back-results', el: shell.backResultsBtn })
      if (actionRow.length > 0) wallFocusRows.push(actionRow)

      // If another screen switched to a game with no settings while settings are open, close the empty box.
      if (settingsOpen && (!setup.options || setup.options.length === 0)) {
        settingsOpen = false
        focusKey = 'game:' + homeId
      }

      // Settings overlay (at most 3 rows)
      shell.settingsBackdrop.hidden = !settingsOpen
      if (settingsOpen) {
        shell.settingsTitle.textContent = (activeGame ? activeGame.title + ' \u00b7 ' : '') + 'Settings'
        var optSigParts = [setup.chosen]
        for (var oi = 0; oi < setup.options.length; oi++) {
          var orow = setup.options[oi]
          var vIds = []
          for (var vi = 0; vi < orow.values.length; vi++) vIds.push(orow.values[vi].value)
          optSigParts.push(orow.key + '=' + vIds.join(','))
        }
        var optSig = optSigParts.join('|')
        if (shell.lastOptionsSig !== optSig) {
          shell.lastOptionsSig = optSig
          clearNode(shell.settingsRowsEl)
          shell.settingsRowNodes = {}
          for (var ri = 0; ri < setup.options.length; ri++) {
            var optRow = setup.options[ri]
            var rowDom = el('div', 'tv-set-row')
            rowDom.appendChild(el('span', 'tv-set-label', optRow.label))
            var choicesDom = el('div', 'tv-set-choices')
            shell.settingsRowNodes[optRow.key] = {}
            for (var ci = 0; ci < optRow.values.length; ci++) {
              var optVal = optRow.values[ci]
              var cBtn = el('button', 'tv-set-opt', optVal.label)
              cBtn.type = 'button'
              cBtn.setAttribute('data-focus-key', 'opt:' + optRow.key + ':' + optVal.value)
              ;(function (gId, oKey, oVal) {
                cBtn.addEventListener('click', function () {
                  focusKey = 'opt:' + oKey + ':' + oVal
                  triggerOptionActivate(gId, oKey, oVal, cBtn._boundStage)
                })
              }(setup.chosen, optRow.key, optVal.value))
              choicesDom.appendChild(cBtn)
              shell.settingsRowNodes[optRow.key][optVal.value] = cBtn
            }
            rowDom.appendChild(choicesDom)
            shell.settingsRowsEl.appendChild(rowDom)
          }
        }

        var settingsFocusRows = []
        for (var sri = 0; sri < setup.options.length; sri++) {
          var sRow = setup.options[sri]
          var sRowFocus = []
          var mapBtns = shell.settingsRowNodes[sRow.key] || {}
          for (var svi = 0; svi < sRow.values.length; svi++) {
            var sVal = sRow.values[svi]
            var sBtn = mapBtns[sVal.value]
            if (!sBtn) continue
            sBtn._boundStage = view.stageNumber
            var isOn = sRow.value === sVal.value
            var isOptPending = Boolean(
              pendingOption &&
              pendingOption.game === setup.chosen &&
              pendingOption.key === sRow.key &&
              pendingOption.value === sVal.value &&
              !isOn
            )
            var sKey = 'opt:' + sRow.key + ':' + sVal.value
            sBtn.className = 'tv-set-opt' +
              (isOn ? ' is-on' : '') +
              (isOptPending ? ' is-pending' : '') +
              (focusKey === sKey ? ' is-focused' : '')
            sBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false')
            sRowFocus.push({ key: sKey, el: sBtn })
          }
          if (sRowFocus.length > 0) settingsFocusRows.push(sRowFocus)
        }
        settingsFocusRows.push([{ key: 'settings:done', el: shell.settingsDoneBtn }])
        // The ring is on what's in front. What's behind has none.
        for (var bi = 0; bi < wallFocusRows.length; bi++) {
          for (var bj = 0; bj < wallFocusRows[bi].length; bj++) wallFocusRows[bi][bj].el.classList.remove('is-focused')
        }
        focusRows = settingsFocusRows
        ensureValidFocus('settings:done', false)
      } else {
        focusRows = wallFocusRows
        ensureValidFocus('game:' + homeId, filterWent)
      }
      refreshNoticeNodes()
    }

    function renderLobby(view) {
      mountedResults = null
      mountedHowTo = null
      resultsChoosing = false
      renderChoosing(view)
    }

    // --- Before each game (How-to screen, <= 15 s, goal line + 1 moving drawing) ---
    // A moving game shows how to play on its own first screen.
    function isReadyScreen() {
      return Boolean(currentScreen === 'panel' && currentView && currentView.ready)
    }

    function triggerContinueActivate(capturedStage) {
      if (!currentView || (currentScreen !== 'how-to' && !isReadyScreen())) return
      var stage = typeof capturedStage === 'number' ? capturedStage : currentView.stageNumber
      // Protection 2: never fire on stale stage
      if (currentView.stageNumber !== stage) return
      // Nothing starts until the locked phone is back.
      if (currentView.waiting) return
      // Protection 3: ignore double-OK right after starting from lobby/results!
      if (nowMono() - lastStartAt < DOUBLE_TAP_GUARD_MS || nowMono() - screenEnteredAt < 180) return
      if (pendingContinue && pendingContinue.stage === stage) return
      clearPendingContinue(false)
      pendingContinue = { stage: stage, sentAt: nowMono() }
      continuedAt = nowMono()
      pendingContinueTimer = setTimeout(function () {
        clearPendingContinue(true)
      }, PENDING_SIGNAL_TIMEOUT_MS)
      playSound('pop')
      var setup = normalizeTvSetup(currentView)
      var sig = (currentView.howTo && currentView.howTo.signal) || signalForContinue(setup, currentView.game)
      emitSignal(sig, {
        kind: 'continue',
        game: currentView.game,
        stage: stage,
        screen: currentScreen
      })
      if (mountedHowTo && mountedHowTo.okBtn) {
        mountedHowTo.okBtn.setAttribute('aria-disabled', 'true')
        mountedHowTo.okBtn.textContent = 'Starting\u2026'
      }
    }

    function renderHowTo(view) {
      mountedJoin = null
      mountedLobby = null
      mountedResults = null
      settingsOpen = false
      resultsChoosing = false
      var gameId = view.game || (view.howTo && view.howTo.game) || 'match'
      var title = view.title || 'Get ready'
      var goal = view.goal || ''
      var rawDur = (view.howTo && view.howTo.durationMs) || view.durationMs || HOWTO_MAX_MS
      var dur = Math.min(rawDur, HOWTO_MAX_MS)
      var leftMs = typeof view.timeLeftMs === 'number' ? Math.min(view.timeLeftMs, HOWTO_MAX_MS) : dur

      if (!mountedHowTo || !screenRoot.contains(mountedHowTo.layout) || mountedHowTo.gameId !== gameId) {
        clearNode(screenRoot)
        var layout = el('div', 'howto-layout')
        var timerTrack = buildTimerBar()
        var timerFill = activeTimerFill
        layout.appendChild(timerTrack)

        var card = el('div', 'howto-card')
        var artBox = el('div', 'howto-art')
        artBox.appendChild(makeHowToDrawing(gameId, view.pictures))
        card.appendChild(artBox)

        var textCol = el('div', 'howto-copy')
        textCol.appendChild(el('div', 'howto-eyebrow', 'How to play'))
        var titleEl = el('h1', 'howto-title', title)
        var goalEl = el('p', 'howto-goal', goal)
        textCol.appendChild(titleEl)
        textCol.appendChild(goalEl)

        var actions = el('div', 'howto-actions')
        var okBtn = el('button', 'tv-cta-btn tv-cta-primary', 'Play')
        okBtn.type = 'button'
        okBtn.setAttribute('data-focus-key', 'howto:ok')
        okBtn.addEventListener('click', function () {
          triggerContinueActivate(okBtn._boundStage)
        })
        var hintEl = el('span', 'howto-hint', HOWTO_HINT)
        var missingEl = el('span', 'howto-missing', '')
        missingEl.hidden = true
        actions.appendChild(okBtn)
        actions.appendChild(hintEl)
        actions.appendChild(missingEl)
        textCol.appendChild(actions)
        card.appendChild(textCol)
        layout.appendChild(card)
        screenRoot.appendChild(layout)

        mountedHowTo = {
          layout: layout,
          gameId: gameId,
          timerFill: timerFill,
          titleEl: titleEl,
          goalEl: goalEl,
          okBtn: okBtn,
          hintEl: hintEl,
          missingEl: missingEl
        }
        focusKey = 'howto:ok'
      }

      mountedHowTo.titleEl.textContent = title
      mountedHowTo.goalEl.textContent = goal
      mountedHowTo.okBtn._boundStage = view.stageNumber
      var phoneLocked = Boolean(view.waiting)
      var startingNow = Boolean(pendingContinue && pendingContinue.stage === view.stageNumber)
      mountedHowTo.okBtn.setAttribute('aria-disabled', phoneLocked || startingNow ? 'true' : 'false')
      mountedHowTo.okBtn.textContent = phoneLocked ? 'Waiting\u2026' : (startingNow ? 'Starting\u2026' : 'Play')
      if (mountedHowTo.hintEl) {
        mountedHowTo.hintEl.textContent = phoneLocked ? 'Waiting for everyone to come back' : HOWTO_HINT
      }
      if (mountedHowTo.missingEl) {
        var missingNames = []
        if (phoneLocked && Array.isArray(view.players)) {
          for (var mp = 0; mp < view.players.length; mp++) {
            var pl = view.players[mp]
            if (pl && pl.connected === false && !pl.away) missingNames.push(playerDisplayName(pl))
          }
        }
        if (missingNames.length > 0) {
          mountedHowTo.missingEl.textContent = 'Phone locked: ' + missingNames.join(', ')
          mountedHowTo.missingEl.hidden = false
        } else {
          mountedHowTo.missingEl.textContent = ''
          mountedHowTo.missingEl.hidden = true
        }
      }
      activeTimerFill = mountedHowTo.timerFill
      setTimerSync(phoneLocked ? 0 : leftMs, dur)

      focusRows = [[{ key: 'howto:ok', el: mountedHowTo.okBtn }]]
      ensureValidFocus('howto:ok', false)
    }

    function renderMatchCountdown(view) {
      clearPersistentShells()
      clearNode(screenRoot)
      if (view.preloadKey) preloadArt(view.preloadKey)
      var layout = el('div', 'countdown-layout')
      var center = el('div', 'countdown-center')
      center.appendChild(el('div', 'countdown-label', 'Get ready'))
      var secs = Math.max(1, Math.ceil((view.timeLeftMs || 3000) / 1000))
      var numEl = el('div', 'countdown-num', String(secs))
      activeCountdownEl = numEl
      center.appendChild(numEl)
      layout.appendChild(center)
      var strip = buildPlayerStrip(view, false)
      layout.appendChild(strip)
      screenRoot.appendChild(layout)
      fitStripNames(strip)
      setTimerSync(view.timeLeftMs, view.durationMs || 3000)
    }

    function renderMatchQuestionOrReveal(view, isReveal) {
      clearPersistentShells()
      clearNode(screenRoot)
      var layout = el('div', 'match-layout')

      var top = el('div', 'match-top')
      top.appendChild(buildTimerBar())
      layout.appendChild(top)

      var center = el('div', 'match-center')
      var card = el('div', isReveal ? 'prompt-card is-reveal' : 'prompt-card')
      if (view.promptKey) {
        card.appendChild(makeArtImg(view.promptKey, '', artLabel(view.promptKey)))
      }
      if (isReveal) {
        var chk = el('span', 'reveal-check', '\u2713')
        chk.setAttribute('aria-label', 'Right answer')
        card.appendChild(chk)
      }
      center.appendChild(card)

      if (isReveal && view.word) {
        var banner = el('div', 'reveal-word-banner')
        banner.appendChild(el('div', 'reveal-word-label', 'Answer'))
        banner.appendChild(el('div', 'reveal-word-text', view.word))
        center.appendChild(banner)
      }

      layout.appendChild(center)
      var strip = buildPlayerStrip(view, isReveal)
      layout.appendChild(strip)
      screenRoot.appendChild(layout)
      fitStripNames(strip)
      setTimerSync(view.timeLeftMs, view.durationMs || (isReveal ? 4000 : 30000))
    }

    function renderDrawReady(view) {
      clearPersistentShells()
      clearNode(screenRoot)
      var layout = el('div', 'draw-ready-layout')
      layout.appendChild(buildTimerBar())

      var center = el('div', 'draw-ready-center')
      center.appendChild(el('h1', 'draw-ready-heading', 'Drawing next'))

      var drawer = findPlayerById(view, view.drawerId)
      if (drawer) {
        var wrap = el('div', 'draw-ready-avatar-wrap')
        wrap.appendChild(makeArtImg(drawer.avatar, 'draw-ready-avatar', avatarLabel(drawer.avatar)))
        center.appendChild(wrap)
        center.appendChild(el('div', 'draw-ready-name', playerDisplayName(drawer)))
      }
      layout.appendChild(center)
      var strip = buildPlayerStrip(view, false)
      layout.appendChild(strip)
      screenRoot.appendChild(layout)
      fitStripNames(strip)
      setTimerSync(view.timeLeftMs, view.durationMs || 5000)
    }

    function ensureDrawPlayShell(view) {
      mountedLobby = null
      mountedResults = null
      mountedHowTo = null
      settingsOpen = false
      resultsChoosing = false
      focusRows = []

      var turnKey = String(view.turnNumber || 1) + ':' + String(view.drawerId || '')
      var existing = screenRoot.querySelector('.draw-play-layout')
      if (existing && activeCanvas && currentTurnKey === turnKey) {
        var full = isRoomFull(view)
        existing.className = full ? 'draw-play-layout is-full' : 'draw-play-layout'
        updateDrawSidebar(existing.querySelector('.draw-sidebar'), view)
        return
      }

      currentTurnKey = turnKey
      clearNode(screenRoot)
      var fullNow = isRoomFull(view)
      var layout = el('div', fullNow ? 'draw-play-layout is-full' : 'draw-play-layout')

      var col = el('div', 'canvas-column')
      var frame = el('div', 'tv-canvas-frame')
      var canvas = document.createElement('canvas')
      canvas.className = 'tv-draw-canvas'
      canvas.width = 1000
      canvas.height = 1000
      canvas.setAttribute('aria-label', 'Live drawing canvas')
      frame.appendChild(canvas)
      col.appendChild(frame)
      layout.appendChild(col)
      activeCanvas = canvas
      renderFullModel(activeCanvas, drawingModel)

      var sidebar = el('div', 'draw-sidebar')
      layout.appendChild(sidebar)
      screenRoot.appendChild(layout)
      updateDrawSidebar(sidebar, view)
    }

    function updateDrawSidebar(sidebar, view) {
      if (!sidebar) return
      clearNode(sidebar)

      var top = el('div', 'draw-sidebar-top')
      top.appendChild(buildTimerBar())

      var phaseText = view.stage === 'draw-watch'
        ? 'Watch the drawing!'
        : view.stage === 'draw-guess'
          ? 'Guess on your phone!'
          : (view.skipped ? 'Turn skipped' : 'The answer is\u2026')
      top.appendChild(el('h2', 'draw-phase-title', phaseText))

      var drawer = findPlayerById(view, view.drawerId)
      if (drawer) {
        var drawerColor = playerColorOf(drawer)
        var chip = el('div', 'drawer-chip')
        chip.setAttribute('data-player-id', drawer.id)
        chip.setAttribute('data-color-slot', String(drawerColor.slot))
        var drawerBar = el('span', 'draw-player-color')
        drawerBar.setAttribute('aria-hidden', 'true')
        drawerBar.style.backgroundColor = drawerColor.hex
        chip.appendChild(drawerBar)
        chip.appendChild(makeArtImg(drawer.avatar, 'drawer-chip-avatar', avatarLabel(drawer.avatar)))
        var meta = el('div', 'drawer-chip-meta')
        meta.appendChild(el('div', 'drawer-chip-role', 'Drawing'))
        meta.appendChild(el('div', 'drawer-chip-name', playerDisplayName(drawer)))
        chip.appendChild(meta)
        top.appendChild(chip)
      }
      sidebar.appendChild(top)

      if (view.stage === 'reveal' && view.promptKey) {
        var ansBox = el('div', 'draw-answer-box')
        var pic = el('div', 'draw-answer-pic')
        pic.appendChild(makeArtImg(view.promptKey, '', artLabel(view.promptKey)))
        ansBox.appendChild(pic)
        var info = el('div', 'draw-answer-info')
        var tag = el('span', view.skipped ? 'draw-answer-tag is-skipped' : 'draw-answer-tag', view.skipped ? (view.message || 'Skipped') : '\u2713 Answer')
        info.appendChild(tag)
        info.appendChild(el('div', 'draw-answer-word', view.word || artLabel(view.promptKey)))
        ansBox.appendChild(info)
        sidebar.appendChild(ansBox)
      }

      var players = view.players || []
      var progressMap = findProgressMap(view)
      var pointsMap = view.stage === 'reveal' ? findRoundPointsMap(view) : {}
      var visibleRows = 0
      for (var c = 0; c < players.length; c++) {
        if (players[c].id === view.drawerId && view.stage !== 'reveal') continue
        visibleRows++
      }
      var grid = el('div', visibleRows >= 6 ? 'draw-players-grid is-compact' : 'draw-players-grid')
      for (var i = 0; i < players.length; i++) {
        var p = players[i]
        if (p.id === view.drawerId && view.stage !== 'reveal') continue
        var pColor = playerColorOf(p)
        var prog = progressMap[p.id]
        var cls = 'draw-player-row'
        if (prog && prog.done) cls += ' is-done'
        if (p.away) cls += ' is-away'
        var row = el('div', cls)
        row.setAttribute('data-player-id', p.id)
        row.setAttribute('data-color-slot', String(pColor.slot))
        var colorBar = el('span', 'draw-player-color')
        colorBar.setAttribute('aria-hidden', 'true')
        colorBar.style.backgroundColor = pColor.hex
        row.appendChild(colorBar)
        row.appendChild(makeArtImg(p.avatar, 'draw-player-avatar', avatarLabel(p.avatar)))

        var txt = el('div', 'draw-player-text')
        txt.appendChild(el('div', 'draw-player-name', playerDisplayName(p)))
        var meta = el('div', 'draw-player-meta')
        meta.appendChild(el('span', 'draw-player-score', String(p.score || 0) + ' pts'))

        if (view.stage === 'reveal' && pointsMap[p.id] > 0) {
          meta.appendChild(el('span', 'draw-player-badge is-pts', '+' + pointsMap[p.id]))
        } else if (prog && prog.done) {
          var tBadge = el('span', 'draw-player-badge is-tick', '\u2713')
          tBadge.setAttribute('aria-label', 'Answered')
          meta.appendChild(tBadge)
        }
        txt.appendChild(meta)
        row.appendChild(txt)
        grid.appendChild(row)
      }
      sidebar.appendChild(grid)

      if (view.stage === 'draw-watch' || view.stage === 'draw-guess') {
        setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
      } else {
        setTimerSync(view.timeLeftMs, view.durationMs || 6000)
      }
    }

    // --- TV Results (persistent shell, who won & why, everyone's place, Play again + Another game) ---
    function ensureResultsShell() {
      if (mountedResults && screenRoot.contains(mountedResults.layout)) return mountedResults
      clearNode(screenRoot)
      var layout = el('div', 'results-layout')

      var main = el('section', 'results-main')
      main.setAttribute('aria-label', 'Final scores')

      var winnerBox = el('div', 'results-winner-bar')
      var winnerAvatars = el('div', 'results-winner-avatars')
      var winnerCopy = el('div', 'results-winner-copy')
      var winnerTitle = el('h1', 'results-winner-title', 'Results')
      var winnerReason = el('p', 'results-winner-reason', '')
      winnerCopy.appendChild(winnerTitle)
      winnerCopy.appendChild(winnerReason)
      winnerBox.appendChild(winnerAvatars)
      winnerBox.appendChild(winnerCopy)
      main.appendChild(winnerBox)

      var partySub = el('p', 'results-party-sub', '')
      partySub.hidden = true
      main.appendChild(partySub)

      var noteEl = el('p', 'results-note', '')
      noteEl.hidden = true
      main.appendChild(noteEl)

      var list = el('div', 'standings-list')
      main.appendChild(list)

      var newcomersBox = el('div', 'results-newcomers')
      newcomersBox.hidden = true
      newcomersBox.appendChild(el('div', 'results-newcomers-title', 'In for the next game'))
      var newcomersRow = el('div', 'results-newcomers-row')
      newcomersBox.appendChild(newcomersRow)
      main.appendChild(newcomersBox)

      var actionsRow = el('div', 'results-actions')
      var againBtn = el('button', 'tv-cta-btn tv-cta-primary', 'Play again')
      againBtn.type = 'button'
      againBtn.setAttribute('data-focus-key', 'results:again')
      againBtn.addEventListener('click', function () {
        focusKey = 'results:again'
        triggerPlayAgainActivate(againBtn._boundStage)
      })
      var anotherBtn = el('button', 'tv-cta-btn tv-cta-secondary', 'Another game')
      anotherBtn.type = 'button'
      anotherBtn.setAttribute('data-focus-key', 'results:another')
      anotherBtn.addEventListener('click', chooseAnother)
      var noticeEl = el('span', 'results-action-notice', '')
      noticeEl.hidden = true
      var photosBtn = makePhotosBtn('results:photos')
      actionsRow.appendChild(photosBtn)
      actionsRow.appendChild(againBtn)
      actionsRow.appendChild(anotherBtn)
      actionsRow.appendChild(noticeEl)
      main.appendChild(actionsRow)

      layout.appendChild(main)

      var qrPanel = buildQrPanel(INVITE)
      layout.appendChild(qrPanel)
      screenRoot.appendChild(layout)

      mountedResults = {
        layout: layout,
        main: main,
        winnerAvatars: winnerAvatars,
        winnerTitle: winnerTitle,
        winnerReason: winnerReason,
        lastWinnerSig: '',
        partySub: partySub,
        noteEl: noteEl,
        list: list,
        standingNodes: {},
        nobody: null,
        newcomersBox: newcomersBox,
        newcomersRow: newcomersRow,
        lastNewcomersSig: '',
        actionsRow: actionsRow,
        photosBtn: photosBtn,
        againBtn: againBtn,
        anotherBtn: anotherBtn,
        noticeEl: noticeEl,
        qrPanel: qrPanel
      }
      return mountedResults
    }

    function syncMountedResults() {
      if (!mountedResults || !currentView) return
      var shell = mountedResults
      var view = currentView
      var full = isRoomFull(view)
      var setup = normalizeTvSetup(view)
      clearStalePending(setup)
      var standings = view.standings || []
      // A game without points sends null for every score, and nobody has a place.
      var hasPoints = hasPlaces(standings)

      // If Play again chose the finished game and server just confirmed it, start now!
      if (pendingPlayAgain && pendingPlayAgain.stage === view.stageNumber && setup.chosen === pendingPlayAgain.game) {
        var readyGameId = pendingPlayAgain.game
        clearPendingPlayAgain(false)
        triggerStartActivate(view.stageNumber, readyGameId)
        return
      }

      shell.main.setAttribute('aria-label', hasPoints ? 'Final scores' : 'Results')
      shell.qrPanel.hidden = full
      if (!full) {
        updateQrPanel(shell.qrPanel, INVITE, view)
      }

      var win = resultsWinnerLine(view)
      // Yellow is for whoever won.
      shell.layout.className = 'results-layout' + (full ? ' is-full' : '') + (win.winners.length === 0 ? ' is-unwon' : '') + (win.hideList ? ' is-one-line' : '')
      var winSigParts = []
      var maxAvatars = Math.min(win.winners.length, 4) // A whole team
      for (var w = 0; w < maxAvatars; w++) {
        winSigParts.push(win.winners[w].id + ':' + win.winners[w].avatar)
      }
      var winSig = winSigParts.join('|')
      if (shell.lastWinnerSig !== winSig) {
        shell.lastWinnerSig = winSig
        clearNode(shell.winnerAvatars)
        for (var w2 = 0; w2 < maxAvatars; w2++) {
          shell.winnerAvatars.appendChild(
            makeArtImg(win.winners[w2].avatar, 'results-moment-avatar', playerDisplayName(win.winners[w2]))
          )
        }
      }
      shell.winnerAvatars.hidden = maxAvatars === 0
      if (shell.winnerTitle.textContent !== win.title) shell.winnerTitle.textContent = win.title
      if (shell.winnerReason.textContent !== win.reason) shell.winnerReason.textContent = win.reason
      shell.winnerReason.hidden = !win.reason

      var fullText = full ? roomFullCopy(view) : ''
      if (shell.partySub.textContent !== fullText) shell.partySub.textContent = fullText
      shell.partySub.hidden = !full

      var endMsg = win.hideList ? '' : view.endMessage || ''
      if (shell.noteEl.textContent !== endMsg) shell.noteEl.textContent = endMsg
      shell.noteEl.hidden = !endMsg
      shell.list.hidden = Boolean(win.hideList)

      var twoCol = standings.length > 4
      var listCls = 'standings-list' + (twoCol ? ' is-two-col' : '') + (!hasPoints ? ' is-no-points' : '')
      if (shell.list.className !== listCls) shell.list.className = listCls

      // Update standing rows IN PLACE so scores never blink when someone joins or edits a name.
      if (standings.length === 0) {
        for (var deadKey in shell.standingNodes) {
          if (Object.prototype.hasOwnProperty.call(shell.standingNodes, deadKey)) {
            var dn = shell.standingNodes[deadKey].row
            if (dn.parentNode) dn.parentNode.removeChild(dn)
            delete shell.standingNodes[deadKey]
          }
        }
      } else {
        var keepStandingIds = {}
        for (var sIdx = 0; sIdx < standings.length; sIdx++) {
          if (standings[sIdx] && standings[sIdx].id) {
            keepStandingIds[standings[sIdx].id] = true
          }
        }
        for (var oldS in shell.standingNodes) {
          if (Object.prototype.hasOwnProperty.call(shell.standingNodes, oldS) && !keepStandingIds[oldS]) {
            var oldRow = shell.standingNodes[oldS].row
            if (oldRow.parentNode) oldRow.parentNode.removeChild(oldRow)
            delete shell.standingNodes[oldS]
          }
        }
        for (var i = 0; i < standings.length; i++) {
          var entry = standings[i]
          var entryColor = playerColorOf(entry)
          var ref = shell.standingNodes[entry.id]
          if (!ref) {
            var row = el('div', 'standing-row')
            var colorBar = el('span', 'standing-color')
            colorBar.setAttribute('aria-hidden', 'true')
            var avatarImg = makeArtImg(entry.avatar, 'standing-avatar', avatarLabel(entry.avatar))
            var who = el('div', 'standing-who')
            var nameEl = el('div', 'standing-name', '')
            who.appendChild(nameEl)
            row.appendChild(colorBar)
            row.appendChild(avatarImg)
            row.appendChild(who)
            ref = {
              row: row,
              colorBar: colorBar,
              placeEl: null,
              avatarImg: avatarImg,
              who: who,
              nameEl: nameEl,
              noteEl: null,
              scoreEl: null
            }
            shell.standingNodes[entry.id] = ref
          }

          var cls = 'standing-row'
          if (hasPoints && !win.noPlaces && entry.place === 1) cls += ' is-first'
          if (twoCol) cls += ' is-compact'
          if (ref.row.className !== cls) ref.row.className = cls
          ref.row.setAttribute('data-player-id', entry.id)
          ref.row.setAttribute('data-color-slot', String(entryColor.slot))
          ref.colorBar.style.backgroundColor = entryColor.hex

          if (hasPoints) {
            var placeText = entry.place && !win.noPlaces ? '#' + entry.place : ''
            if (!ref.placeEl) {
              ref.placeEl = el('div', 'standing-place', placeText)
              ref.row.insertBefore(ref.placeEl, ref.avatarImg)
            } else if (ref.placeEl.textContent !== placeText) {
              ref.placeEl.textContent = placeText
            }
          } else if (ref.placeEl) {
            if (ref.placeEl.parentNode) ref.placeEl.parentNode.removeChild(ref.placeEl)
            ref.placeEl = null
          }

          var dispName = playerDisplayName(entry)
          if (ref.nameEl.textContent !== dispName) ref.nameEl.textContent = dispName

          if (entry.note) {
            if (!ref.noteEl) {
              ref.noteEl = el('div', 'standing-note', entry.note)
              ref.who.appendChild(ref.noteEl)
            } else if (ref.noteEl.textContent !== entry.note) {
              ref.noteEl.textContent = entry.note
            }
          } else if (ref.noteEl) {
            if (ref.noteEl.parentNode) ref.noteEl.parentNode.removeChild(ref.noteEl)
            ref.noteEl = null
          }

          // "14 bubbles" has said it.
          var isSaid = typeof entry.note === 'string' && entry.note.indexOf(entry.score + ' ') === 0
          if (hasPoints && !isSaid && entry.score !== null) {
            var scoreText = String(entry.score || 0)
            if (!ref.scoreEl) {
              ref.scoreEl = el('div', 'standing-score', scoreText)
              ref.row.appendChild(ref.scoreEl)
            } else if (ref.scoreEl.textContent !== scoreText) {
              ref.scoreEl.textContent = scoreText
            }
          } else if (ref.scoreEl) {
            if (ref.scoreEl.parentNode) ref.scoreEl.parentNode.removeChild(ref.scoreEl)
            ref.scoreEl = null
          }

          var currentAtIdx = shell.list.children[i]
          if (currentAtIdx !== ref.row) {
            shell.list.insertBefore(ref.row, currentAtIdx || null)
          }
        }
      }

      var newcomers = resultsNewcomers(view)
      shell.newcomersBox.hidden = newcomers.length === 0
      var ncParts = []
      for (var n = 0; n < newcomers.length; n++) {
        ncParts.push(newcomers[n].id + ':' + playerDisplayName(newcomers[n]) + ':' + (newcomers[n].away ? '1' : '0'))
      }
      var ncSig = ncParts.join('|')
      if (shell.lastNewcomersSig !== ncSig) {
        shell.lastNewcomersSig = ncSig
        clearNode(shell.newcomersRow)
        for (var n2 = 0; n2 < newcomers.length; n2++) {
          var np = newcomers[n2]
          var chip = el('div', np.away ? 'newcomer-chip is-away' : 'newcomer-chip')
          chip.appendChild(makeArtImg(np.avatar, 'newcomer-avatar', avatarLabel(np.avatar)))
          chip.appendChild(el('span', 'newcomer-name', playerDisplayName(np)))
          shell.newcomersRow.appendChild(chip)
        }
      }

      var showActions = isTvMode || Boolean(onSignal)
      shell.actionsRow.hidden = !showActions
      shell.againBtn._boundStage = view.stageNumber
      var playedId = view.game || setup.chosen
      var playedGame = null
      for (var pg = 0; pg < setup.games.length; pg++) {
        if (setup.games[pg].id === playedId) {
          playedGame = setup.games[pg]
          break
        }
      }
      if (!playedGame) playedGame = setup.chosenGame
      var canAgain = Boolean(playedGame && playedGame.ok)
      var startingNow = Boolean(
        (pendingStart && pendingStart.stage === view.stageNumber) ||
        (pendingPlayAgain && pendingPlayAgain.stage === view.stageNumber)
      )
      shell.againBtn.setAttribute('aria-disabled', !canAgain || startingNow ? 'true' : 'false')
      shell.againBtn.textContent = startingNow ? 'Starting\u2026' : 'Play again'

      // With nobody here there's nothing to play: the photos are one press away, and the code is there to come back.
      var nobody = Boolean(onPhotos) && isEmpty(view)
      if (shell.nobody !== nobody) {
        if (shell.nobody !== null) {
          screenEnteredAt = resultsSince = nowMono() // OK was for the buttons before.
          focusKey = null
        }
        shell.nobody = nobody
      }
      shell.againBtn.hidden = nobody
      shell.anotherBtn.hidden = nobody

      focusRows = []
      if (showActions) {
        var resultsRow = nobody ? [] : [
          { key: 'results:again', el: shell.againBtn },
          { key: 'results:another', el: shell.anotherBtn }
        ]
        if (onPhotos) resultsRow.unshift({ key: 'results:photos', el: shell.photosBtn })
        focusRows.push(resultsRow)
      }
      // Nobody pressed anything yet, and it can't be played again any more.
      if (focusKey === 'results:again' && !nobody && !canAgain && !remoteUsed) focusKey = 'results:another'
      var expectedFocus = nobody ? 'results:photos' : canAgain ? 'results:again' : 'results:another'
      ensureValidFocus(expectedFocus, false)
      refreshNoticeNodes()
    }

    function renderResults(view) {
      mountedHowTo = null
      if (resultsChoosing) {
        mountedResults = null
        renderChoosing(view)
        return
      }
      mountedJoin = null
      mountedLobby = null
      ensureResultsShell()
      syncMountedResults()
    }

    // After a game: somebody's phone went to the games, or has already chosen another one.
    function phoneIsChoosing(before, now) {
      if (!now || now.status !== 'results' || pendingPlayAgain || pendingStart) return false
      var isSame = Boolean(before && before.status === 'results' && before.stageNumber === now.stageNumber)
      if (now.choosing && !(isSame && before.choosing)) return true
      var chosen = normalizeTvSetup(now).chosen
      return isSame && chosen !== now.game && chosen !== normalizeTvSetup(before).chosen
    }

    function showShelf() {
      clearPendingPlayAgain(false)
      resultsChoosing = true
      mountedResults = null
      focusKey = 'game:' + normalizeTvSetup(currentView).chosen
      render()
      applyFocusVisuals(true)
    }

    function chooseAnother() {
      if (isResultsSettling()) return
      playSound('pop')
      showShelf()
    }

    // It changes nothing: a phone may have chosen another game meanwhile. Play again names the game it's for.
    function exitResultsChoosing() {
      backToResultsAt = nowMono()
      resultsChoosing = false
      settingsOpen = false
      mountedJoin = null
      mountedLobby = null
      focusKey = 'results:another'
      playSound('tick')
      render()
      applyFocusVisuals(true)
    }

    // Back is one step: it closes the settings, and leads from "Another game" to the results. Where no game is on
    // it's the way to the photos: 'photos'. False: ask first.
    function handleBack() {
      if (settingsOpen) return closeSettingsOverlay()
      if (currentScreen === 'results' && resultsChoosing && hasScores(currentView) && !isEmpty(currentView)) {
        exitResultsChoosing()
        return true
      }
      if (currentScreen === 'choosing') {
        keepPlaying()
        return true
      }
      if (currentScreen === 'before') {
        playSound('tick')
        emitSignal('Close game', { kind: 'close', screen: 'before' })
        return true
      }
      if (nowMono() - backToResultsAt < DOUBLE_TAP_GUARD_MS) return true // The same press, twice.
      if (isGameScreen(currentScreen)) return false
      // The game ended, or the last one went, just when somebody pressed.
      if (isResultsSettling() || isJoinSettling()) return true
      return 'photos'
    }

    // Somebody is using the remote, so the TV may say what its buttons do.
    function useRemote() {
      if (remoteUsed) return
      remoteUsed = true
      if (mountedLobby && !settingsOpen) updateLobbyActionBar()
    }

    function handleKey(e) {
      if (!e) return false
      var k = e.key
      var c = e.keyCode
      if (k === 'AudioVolumeMute' || c === 173 || k === 'm' || k === 'M') {
        if (!e.repeat && root.HafaSound) root.HafaSound.press()
        return true
      }
      if (currentScreen === 'panel' && (c === 13 || k === 'Enter')) {
        if (isReadyScreen()) {
          if (!e.repeat) triggerContinueActivate(currentView.stageNumber)
          return true
        }
        if (nowMono() - continuedAt < DOUBLE_TAP_GUARD_MS) return true // The same press, twice.
      }
      var interactiveScreen = currentScreen === 'lobby' || currentScreen === 'results' || currentScreen === 'how-to' || currentScreen === 'choosing' || currentScreen === 'before'
      if (!interactiveScreen) return false
      useRemote()

      if (c === 37 || k === 'ArrowLeft') return moveFocus('left')
      if (c === 39 || k === 'ArrowRight') return moveFocus('right')
      if (c === 38 || k === 'ArrowUp') return moveFocus('up')
      if (c === 40 || k === 'ArrowDown') return moveFocus('down')
      if (c === 13 || k === 'Enter') {
        if (e.repeat) return true
        if (!focusKey) ensureValidFocus(null, false)
        if (currentScreen === 'how-to') {
          triggerContinueActivate(currentView && currentView.stageNumber)
          return true
        }
        if (currentScreen === 'before') {
          pressBefore()
          return true
        }
        if (settingsOpen) {
          if (focusKey === 'settings:done') {
            closeSettingsOverlay()
            return true
          }
          if (focusKey && focusKey.indexOf('opt:') === 0) {
            var parts = focusKey.split(':')
            var setup = normalizeTvSetup(currentView)
            triggerOptionActivate(setup.chosen, parts[1], parts.slice(2).join(':'), currentView && currentView.stageNumber)
            return true
          }
          return true
        }
        if (currentScreen === 'results' && !resultsChoosing) {
          if (focusKey === 'results:again') {
            triggerPlayAgainActivate(currentView && currentView.stageNumber)
            return true
          }
          if (focusKey === 'results:another') {
            chooseAnother()
            return true
          }
          if (focusKey === 'results:photos') goToPhotos()
          return true
        }
        if (isJoinSettling()) return true
        if (focusKey === 'action:photos') {
          goToPhotos()
          return true
        }
        // Lobby or Results-choosing wall
        if (focusKey && focusKey.indexOf('game:') === 0) {
          triggerGameTileActivate(focusKey.slice(5))
          return true
        }
        if (focusKey && focusKey.indexOf('filter:') === 0) {
          triggerFilterActivate(focusKey.slice(7))
          return true
        }
        if (focusKey === 'action:start') {
          triggerPlayActivate()
          return true
        }
        if (focusKey === 'action:settings') {
          openSettingsOverlay('action:settings')
          return true
        }
        if (focusKey === 'action:back-results') {
          exitResultsChoosing()
          return true
        }
        return true
      }
      return false
    }

    // Nobody has been here for a while. It says where it's going before it goes.
    function showLeaving(on) {
      if (!on) leavingOff = false
      var show = on && !leavingOff
      if (show && !leavingEl) {
        leavingEl = el('div', 'modal-backdrop tv-leaving')
        leavingEl.setAttribute('role', 'alertdialog')
        var card = el('div', 'modal-card')
        card.appendChild(el('h2', 'modal-title', 'Going back to the photos\u2026'))
        card.appendChild(el('p', 'modal-copy', ''))
        leavingEl.appendChild(card)
        stageEl.appendChild(leavingEl)
      }
      if (!leavingEl) return
      leavingEl.hidden = !show
      var how = currentView && currentView.phone
        ? 'Still here? Press any button, or tap your phone.'
        : 'Still here? Press any button.'
      var copy = leavingEl.querySelector('.modal-copy')
      if (show && copy.textContent !== how) copy.textContent = how
    }

    // The game stands still. Over the list of games there's nothing to say about it.
    var PAUSED = {
      asked: ['Paused', 'Press OK to go on'],
      away: ['Waiting for a phone\u2026', 'Open the game on a phone and it goes on. Or press OK to do something else.']
    }
    function showPaused(why) {
      var words = PAUSED[why]
      if (words && !pausedEl) {
        pausedEl = el('div', 'modal-backdrop tv-paused')
        pausedEl.setAttribute('role', 'status')
        var card = el('div', 'modal-card')
        card.appendChild(el('h2', 'modal-title', ''))
        card.appendChild(el('p', 'modal-copy', ''))
        pausedEl.appendChild(card)
        stageEl.appendChild(pausedEl)
      }
      if (!pausedEl) return
      if (words && (pausedEl.hidden || pausedWhy !== why)) pausedAt = nowMono()
      pausedWhy = words ? why : null
      pausedEl.hidden = !words
      if (!words) return
      pausedEl.querySelector('.modal-title').textContent = words[0]
      pausedEl.querySelector('.modal-copy').textContent = words[1]
    }

    // The first button only says that somebody is there.
    function stayHere() {
      leavingOff = true
      leavingEl.hidden = true
    }

    function render() {
      var screen = terminalMessage ? 'ended' : (replaced ? 'replaced' : screenForView(currentView))
      var prevScreen = currentScreen
      currentScreen = screen
      stageEl.setAttribute('data-screen', screen)

      if (prevScreen !== screen) {
        screenEnteredAt = nowMono()
        clearResultsGuard()
        lastCountdownDigit = null
        pendingChoose = null
        pendingOption = null
        statusNotice = ''
        if (statusNoticeTimer) {
          clearTimeout(statusNoticeTimer)
          statusNoticeTimer = null
        }
        clearPendingStart(false)
        clearPendingPlayAgain(false)
        clearPendingContinue(false)
        lastConfirmedChosen = null
        if (screen === 'lobby') {
          joinChangedAt = isGameScreen(prevScreen) ? nowMono() : -Infinity
          var initSetup = normalizeTvSetup(currentView)
          focusKey = firstGame(currentView)
          settingsOpen = false
          resultsChoosing = false
          if (prevScreen === 'before') focusKey = 'game:' + initSetup.chosen
          if (prevScreen === 'how-to' && initSetup.chosenGame && !initSetup.chosenGame.ok) {
            flashNotice('Somebody left, so the game didn\u2019t start.')
          }
        } else if (screen === 'results') {
          var resSetup = normalizeTvSetup(currentView)
          var playedId = (currentView && currentView.game) || resSetup.chosen
          var playedGame = null
          for (var rp = 0; rp < resSetup.games.length; rp++) {
            if (resSetup.games[rp].id === playedId) {
              playedGame = resSetup.games[rp]
              break
            }
          }
          if (!playedGame) playedGame = resSetup.chosenGame
          var canAgain = Boolean(playedGame && playedGame.ok)
          focusKey = canAgain ? 'results:again' : 'results:another'
          settingsOpen = false
          // Back from the screen before a game is to the list it was opened from.
          resultsChoosing = prevScreen === 'before'
          if (resultsChoosing) focusKey = 'game:' + resSetup.chosen
          else {
            playSound('win')
            resultsSince = nowMono()
          }
          resultsGuardTimer = setTimeout(function () {
            resultsGuardTimer = null
            if (mountedResults && !resultsChoosing && currentScreen === 'results') {
              syncMountedResults()
            }
          }, RESULTS_GUARD_MS + 20)
        } else if (screen === 'choosing') {
          focusKey = 'game:' + currentView.game
          settingsOpen = false
          resultsChoosing = false
        } else if (screen === 'how-to') {
          focusKey = 'howto:ok'
          settingsOpen = false
          resultsChoosing = false
        } else {
          focusKey = null
          settingsOpen = false
          resultsChoosing = false
          if (screen === 'match-reveal' || screen === 'draw-reveal') {
            playSound('good')
          }
        }
      }

      showLeaving(Boolean(screen !== 'ended' && screen !== 'replaced' && currentView && currentView.leaving))
      showPaused(isGameScreen(screen) && currentView ? currentView.paused : null)
      if (prevScreen !== screen && onScreen) onScreen(screen)

      activeTimerFill = null
      activeCountdownEl = null
      if (screen !== 'draw-watch' && screen !== 'draw-guess' && screen !== 'draw-reveal') {
        activeCanvas = null
        currentTurnKey = null
        if (prevScreen === 'draw-watch' || prevScreen === 'draw-guess' || prevScreen === 'draw-reveal') {
          clearDrawingModel(drawingModel, 0)
        }
      }
      if (screen === 'draw-ready') {
        clearDrawingModel(drawingModel, 0)
      }

      if (live) live.round(screen === 'panel' ? currentView.stageNumber : null)
      if (root.HafaSound) {
        root.HafaSound.show(
          screen === 'panel' ||
          screen.indexOf('match-') === 0 ||
          screen.indexOf('draw-') === 0
        )
      }
      if (panelHost) {
        if (screen !== 'panel') panelHost.hide()
        // The chosen game's files are ready before it starts.
        var chosen = screen === 'lobby' || screen === 'results' || screen === 'before' ? currentView && currentView.setup && (currentView.setup.chosen || (currentView.setup.settings && currentView.setup.settings.game)) : null
        if (chosen && chosen !== 'match' && chosen !== 'draw') loadPanel(chosen).catch(function () {})
      }

      updateHeader(screen, currentView)
      updateGameLine(screen, currentView)
      if (endGameBtn) {
        endGameBtn.hidden = (screen === 'replaced' || screen === 'ended')
      }

      if (screen === 'ended') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderCenterState(terminalMessage.title, terminalMessage.sub)
      } else if (screen === 'replaced') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderReplaced()
      } else if (screen === 'connecting') {
        timerSync = null
        renderConnecting()
      } else if (screen === 'closed') {
        timerSync = null
        if (onClosedRender) onClosedRender()
        renderClosed()
      } else if (screen === 'before') {
        timerSync = null
        renderBefore(currentView)
      } else if (screen === 'lobby' || screen === 'choosing') {
        timerSync = null
        renderLobby(currentView)
      } else if (screen === 'how-to') {
        renderHowTo(currentView)
      } else if (screen === 'match-countdown') {
        renderMatchCountdown(currentView)
      } else if (screen === 'match-question') {
        renderMatchQuestionOrReveal(currentView, false)
      } else if (screen === 'match-reveal') {
        renderMatchQuestionOrReveal(currentView, true)
      } else if (screen === 'draw-ready') {
        renderDrawReady(currentView)
      } else if (screen === 'draw-watch' || screen === 'draw-guess' || screen === 'draw-reveal') {
        ensureDrawPlayShell(currentView)
      } else if (screen === 'panel') {
        clearPersistentShells()
        renderPanel(currentView)
      } else if (screen === 'results') {
        timerSync = null
        renderResults(currentView)
      }
      dress()
    }

    return {
      setRoomInfo: function (data) {
        roomInfo = data
        render()
      },
      setCameraCode: function (qr) {
        cameraQr = qr
        render()
      },
      setView: function (data) {
        var goesToShelf = phoneIsChoosing(currentView, data)
        currentView = data
        render()
        if (currentScreen !== 'results' || resultsChoosing) return
        var cameAfter = !hasScores(data) && !isNobodyIn(data)
        if (cameAfter) joinChangedAt = nowMono() // OK was for the screen without them.
        if (goesToShelf || cameAfter) showShelf()
      },
      liveScene: function (data) { if (live) live.scene(data) },
      liveFrame: function (data) { if (live) live.frame(data) },
      liveIntent: function (data) { if (live) live.intent(data) },
      liveMirror: function (data) { if (live) live.mirror(data) },
      far: tellFar,
      setReplaced: function (flag) {
        replaced = Boolean(flag)
        render()
      },
      setTerminalMessage: function (title, sub) {
        terminalMessage = { title: title, sub: sub || '' }
        render()
      },
      applyDrawingSnapshot: function (snap) {
        applySnapshotToModel(drawingModel, snap)
        if (activeCanvas) renderFullModel(activeCanvas, drawingModel)
      },
      applyDrawingBatch: function (batch) {
        var segs = applyBatchToModel(drawingModel, batch)
        if (activeCanvas) renderSegments(activeCanvas, segs)
      },
      applyDrawingClear: function (revision) {
        clearDrawingModel(drawingModel, revision)
        if (activeCanvas) renderFullModel(activeCanvas, drawingModel)
      },
      handleKey: handleKey,
      handleBack: handleBack,
      isLeaving: function () { return Boolean(leavingEl && !leavingEl.hidden) },
      stayHere: stayHere,
      // What it says over the game, and for how long already. null when the game goes on.
      pausedNow: function () { return pausedWhy && { why: pausedWhy, ms: nowMono() - pausedAt } },
      msOnScreen: function () { return nowMono() - screenEnteredAt },
      isOnGlass: function () { return !live || !live.isWaiting() }, // Or the TV still shows the round before: live/tv.js.
      clearPending: function () {
        pendingChoose = null
        pendingOption = null
        clearPendingStart(false)
        clearPendingPlayAgain(false)
        clearPendingContinue(false)
        if (beforeScreen) beforeScreen.forget()
        if (currentScreen === 'before') renderBefore(currentView)
        if (mountedLobby) syncMountedWall()
        if (mountedResults && !resultsChoosing) syncMountedResults()
      },
      getFocusKey: function () { return focusKey },
      isSettingsOpen: function () { return settingsOpen },
      render: render,
      getScreen: function () { return currentScreen },
      getView: function () { return currentView }
    }
  }

  var exported = {
    DRAW_COLORS: DRAW_COLORS,
    LINE_WIDTH_UNITS: LINE_WIDTH_UNITS,
    SILENCE_TIMEOUT_MS: SILENCE_TIMEOUT_MS,
    RECONNECT_DELAYS: RECONNECT_DELAYS,
    HOWTO_MAX_MS: HOWTO_MAX_MS,
    RESULTS_GUARD_MS: RESULTS_GUARD_MS,
    PLAYER_COLORS: PLAYER_COLORS,
    GAME_USES: GAME_USES,
    GAME_FILTERS: GAME_FILTERS,
    roomFullCopy: roomFullCopy,
    avatarLabel: avatarLabel,
    artLabel: artLabel,
    safeArtSrc: safeArtSrc,
    safeIconSrc: safeIconSrc,
    playerDisplayName: playerDisplayName,
    reconnectDelay: reconnectDelay,
    whyNotText: whyNotText,
    whyNotFullText: whyNotFullText,
    shortAddress: shortAddress,
    isNobodyIn: isNobodyIn,
    isEmpty: isEmpty,
    isRest: isRest,
    isGameScreen: isGameScreen,
    isRoundScreen: isRoundScreen,
    normalizeTvSetup: normalizeTvSetup,
    sectionsOf: sectionsOf,
    filtersOf: filtersOf,
    wallLines: wallLines,
    signalForChoose: signalForChoose,
    signalForOption: signalForOption,
    signalForStart: signalForStart,
    signalForContinue: signalForContinue,
    resultsWinnerLine: resultsWinnerLine,
    playerColorOf: playerColorOf,
    screenForView: screenForView,
    isRoomFull: isRoomFull,
    resultsNewcomers: resultsNewcomers,
    renderQrToCanvas: renderQrToCanvas,
    createDrawingModel: createDrawingModel,
    applySnapshotToModel: applySnapshotToModel,
    applyBatchToModel: applyBatchToModel,
    clearDrawingModel: clearDrawingModel,
    renderFullModel: renderFullModel,
    renderSegments: renderSegments,
    createScreenRenderer: createScreenRenderer
  }

  root.HafaGameScreen = exported
  if (typeof module === 'object' && module.exports) {
    module.exports = exported
  }

  if (typeof document === 'undefined' || !document.getElementById) return

  // --- Party DOM controller (skipped on TV page where data-mode="tv") ---
  var stageEl = document.getElementById('stage')
  var screenRoot = document.getElementById('screen-root')
  var headerContext = document.getElementById('header-context')
  var roundPill = document.getElementById('round-pill')
  var reconnectBanner = document.getElementById('reconnect-banner')
  var joinLine = document.getElementById('join-line')
  var joinLetters = document.getElementById('join-letters')
  var endGameBtn = document.getElementById('end-game-btn')
  var endModal = document.getElementById('end-modal')
  var modalKeepBtn = document.getElementById('modal-keep-btn')
  var modalEndBtn = document.getElementById('modal-end-btn')

  if (!stageEl || !screenRoot) return
  if (stageEl.getAttribute('data-mode') === 'tv') return

  var stream = null
  var silenceTimer = null
  var reconnectTimer = null
  var reconnectAttempt = 0
  var replaced = false
  var controlsTimer = null
  var modalTimer = null

  function showControlsTemporarily() {
    if ((' ' + stageEl.className + ' ').indexOf(' controls-visible ') === -1) {
      stageEl.className = (stageEl.className ? stageEl.className + ' ' : '') + 'controls-visible'
    }
    if (controlsTimer) clearTimeout(controlsTimer)
    controlsTimer = setTimeout(function () {
      controlsTimer = null
      if (!endModal.hidden) return
      if (document.activeElement === endGameBtn) return
      stageEl.className = (' ' + stageEl.className + ' ').replace(/ controls-visible /g, ' ').replace(/^\s+|\s+$/g, '')
    }, CONTROLS_HIDE_MS)
  }

  function openEndModal() {
    endModal.hidden = false
    if (modalKeepBtn && modalKeepBtn.focus) modalKeepBtn.focus()
    if (modalTimer) clearTimeout(modalTimer)
    modalTimer = setTimeout(function () {
      modalTimer = null
      closeEndModal()
    }, MODAL_AUTO_CLOSE_MS)
  }

  function closeEndModal() {
    if (modalTimer) {
      clearTimeout(modalTimer)
      modalTimer = null
    }
    endModal.hidden = true
  }

  function sendEndGame() {
    closeEndModal()
    if (typeof fetch !== 'function') return
    fetch('/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'end' }),
      credentials: 'same-origin',
      cache: 'no-store'
    }).catch(function () {})
  }

  var renderer = createScreenRenderer({
    stageEl: stageEl,
    screenRoot: screenRoot,
    headerContext: headerContext,
    roundPill: roundPill,
    joinLine: joinLine,
    joinLetters: joinLetters,
    endGameBtn: endGameBtn
  }, {
    onClosedRender: closeEndModal,
    // An older server doesn't know the address, and nobody has to hear about it.
    onWent: function (numbers) {
      fetch('/went', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(numbers) }).catch(function () {})
    },
    onLiveBehind: handleStreamDrop // Also when nobody looks at this page: it opens the stream again when it's seen.
  })

  document.addEventListener('mousemove', showControlsTemporarily)
  if (endGameBtn) {
    endGameBtn.addEventListener('click', openEndModal)
    endGameBtn.addEventListener('focus', showControlsTemporarily)
  }
  if (modalKeepBtn) modalKeepBtn.addEventListener('click', closeEndModal)
  if (modalEndBtn) modalEndBtn.addEventListener('click', sendEndGame)
  document.addEventListener('keydown', function (ev) {
    if (!endModal.hidden && ev.key === 'Escape') {
      closeEndModal()
      return
    }
    if (endModal.hidden && !ev.repeat && (ev.key === 'm' || ev.key === 'M' || ev.key === 'AudioVolumeMute' || ev.keyCode === 173)) {
      if (root.HafaSound) root.HafaSound.press()
    }
  })

  function setReconnecting(on) {
    if (!reconnectBanner) return
    reconnectBanner.hidden = !on
  }

  function resetSilenceWatchdog() {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = setTimeout(function () {
      silenceTimer = null
      handleStreamDrop()
    }, SILENCE_TIMEOUT_MS)
  }

  function closeStream() {
    if (silenceTimer) {
      clearTimeout(silenceTimer)
      silenceTimer = null
    }
    if (stream) {
      try { stream.close() } catch (_) {}
      stream = null
      renderer.far('guests', null) // The new one says so when somebody is there.
    }
  }

  function enterReplaced() {
    replaced = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    closeStream()
    setReconnecting(false)
    renderer.setReplaced(true)
  }

  function handleStreamDrop() {
    if (replaced) return
    closeStream()
    setReconnecting(true)
    if (reconnectTimer) return
    var wait = reconnectDelay(reconnectAttempt)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null
      if (document.hidden || replaced) return
      openStream()
    }, wait)
  }

  function safeParseJson(raw) {
    if (typeof raw !== 'string' || raw === '') return null
    try { return JSON.parse(raw) } catch (_) { return null }
  }

  function openStream() {
    if (typeof EventSource === 'undefined') return
    closeStream()
    resetSilenceWatchdog()

    var es = new EventSource('/stream')
    stream = es

    function heard() {
      reconnectAttempt = 0
      setReconnecting(false)
      resetSilenceWatchdog()
    }

    es.addEventListener('room', function (ev) {
      heard()
      var data = safeParseJson(ev.data)
      if (data) {
        renderer.setRoomInfo(data)
      }
    })

    es.addEventListener('state', function (ev) {
      heard()
      var data = safeParseJson(ev.data)
      if (data) {
        renderer.setView(data)
      }
    })

    es.addEventListener('camera-code', function (ev) {
      heard()
      var data = safeParseJson(ev.data)
      if (data) renderer.setCameraCode(data.qr)
    })

    // Guests from far away: who's there, and a wave.
    es.addEventListener('guests', function (ev) {
      if (stream !== es) return
      heard()
      renderer.far('guests', safeParseJson(ev.data))
    })

    es.addEventListener('wave', function (ev) {
      if (stream !== es) return
      heard()
      renderer.far('wave', safeParseJson(ev.data))
    })

    es.addEventListener('beat', function () {
      heard()
    })

    es.addEventListener('scene', function (ev) {
      if (stream !== es) return
      heard()
      renderer.liveScene(safeParseJson(ev.data))
    })

    es.addEventListener('intent', function (ev) {
      if (stream !== es) return
      renderer.liveIntent(safeParseJson(ev.data))
    })

    es.addEventListener('frame', function (ev) {
      if (stream !== es) return
      heard()
      renderer.liveFrame(safeParseJson(ev.data))
    })

    es.addEventListener('drawing', function (ev) {
      heard()
      var snap = safeParseJson(ev.data)
      if (snap) {
        renderer.applyDrawingSnapshot(snap)
      }
    })

    es.addEventListener('draw', function (ev) {
      heard()
      var batch = safeParseJson(ev.data)
      if (batch) {
        renderer.applyDrawingBatch(batch)
      }
    })

    es.addEventListener('clear', function (ev) {
      if (stream !== es) return
      heard()
      var cleared = safeParseJson(ev.data)
      renderer.applyDrawingClear(cleared && cleared.revision)
    })

    es.addEventListener('replaced', function () {
      if (stream !== es) return
      enterReplaced()
    })

    es.onerror = function () {
      if (stream !== es || replaced) return
      handleStreamDrop()
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !stream && !replaced) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      reconnectAttempt = 0
      openStream()
    }
  })

  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('online', function () {
      if (!document.hidden && !stream && !replaced) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        reconnectAttempt = 0
        openStream()
      }
    })
  }

  renderer.render()
  openStream()
}(typeof window !== 'undefined' ? window : this))
