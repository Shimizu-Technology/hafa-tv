/* Hafa TV phone game client.
 * Kid-friendly, zero-scroll play, 60 Hz sampled & 80 ms batched drawing,
 * textContent-only rendering for every dynamic string.
 */
(function (root) {
  'use strict'

  const DRAW_COLORS = ['#1A2332', '#EF4B4C', '#E8A800', '#24934A', '#2174C9', '#8F4E24']
  const DRAW_COLOR_NAMES = ['Black', 'Red', 'Yellow', 'Green', 'Blue', 'Brown']
  const LINE_WIDTH_UNITS = 14
  const CANVAS_UNITS = 1000
  const MIN_POINT_DISTANCE_SQ = 16
  const MAX_POINTS_PER_BATCH = 128
  const SAMPLE_INTERVAL_MS = 16
  const BATCH_INTERVAL_MS = 80
  const HERE_INTERVAL_MS = 3000
  const SILENCE_TIMEOUT_MS = 9000
  const REQUEST_TIMEOUT_MS = 5000
  const RECONNECT_DELAYS = [1000, 2000, 4000]
  const ACT_TRIES = 3
  const DOUBLE_TAP_GUARD_MS = 450
  const JUST_IN_MS = 3000
  const OLDER_GAMES = ['match', 'draw'] // Drawn by this file. Every other game brings its own panel.
  const SAFE_KEY_RE = /^[a-z0-9][a-z0-9-]*$/
  const SAFE_ICON_RE = /^\/games\/[a-z0-9-]+\/(?:[a-z0-9-]+\/)?[a-z0-9-]+\.svg$/
  const SAFE_ART_RE = /^\/art\/[a-z0-9-]+\.svg$/
  const SVG_NS = 'http://www.w3.org/2000/svg'

  // The same list as on the TV (screen/screen.js): what this house plays, and then the two parts. Each card says which of
  // the two it's from.
  const GAME_USES = Object.freeze({
    camera: Object.freeze({ heading: 'Move: uses the camera', spoken: 'uses the camera' }),
    phones: Object.freeze({ heading: 'Phones: no camera', spoken: 'played on phones' }),
  })
  const GAME_FILTERS = Object.freeze([
    Object.freeze({ id: 'all', label: 'All', has: () => true }),
    Object.freeze({ id: 'camera', label: 'Camera', has: game => game.uses === 'camera' }),
    Object.freeze({ id: 'phones', label: 'Phones', has: game => game.uses === 'phones' }),
    Object.freeze({ id: 'little', label: 'Kids', has: game => game.group === 'little' }),
  ])

  const PLAYER_COLORS = Object.freeze([
    Object.freeze({ slot: 0, id: 'coral', hex: '#C72646', light: '#FF8096' }),
    Object.freeze({ slot: 1, id: 'sky', hex: '#1294F0', light: '#7CCBFF' }),
    Object.freeze({ slot: 2, id: 'marigold', hex: '#B58E00', light: '#FFD13B' }),
    Object.freeze({ slot: 3, id: 'orchid', hex: '#7149F5', light: '#BBA3FF' }),
    Object.freeze({ slot: 4, id: 'lagoon', hex: '#007C70', light: '#6BEAD6' }),
    Object.freeze({ slot: 5, id: 'hibiscus', hex: '#F0489A', light: '#FF99CB' }),
    Object.freeze({ slot: 6, id: 'mint', hex: '#1FA65E', light: '#7CE8A8' }),
    Object.freeze({ slot: 7, id: 'amber', hex: '#D96B00', light: '#FFB56B' }),
  ])

  function playerColorOf(player) {
    const slot = player && typeof player.colorSlot === 'number' ? player.colorSlot : 0
    return PLAYER_COLORS[slot] || PLAYER_COLORS[0]
  }

  const RESULTS_GUARD_MS = 1500
  const A_SECOND_MS = 1050
  // What a guest from far away can send, and whoever plays at home can send back. A picture of each is in /far/.
  const WAVES = Object.freeze([['wave', 'Wave'], ['heart', 'Heart'], ['laugh', 'Laugh'], ['star', 'Star']])
  const WAVE_GAP_MS = 1100 // The server takes one a second from each.
  const WAVE_NOTE_MS = 7000
  const WAVE_NOTE_READ_MS = 2500 // Shorter than that nobody has read it.
  const OVER_MS = 1800 // how long a family phone says that the games are over

  const MESSAGES = Object.freeze({
    full: 'This game is full. 8 can play.',
    wrongCode: "Those letters aren't right. Check the TV.",
    avatarTaken: 'Someone just took that one. Pick another.',
    rateLimited: 'Wait a moment, then try again.',
    pageFull: 'The page is full. Clear it to keep drawing.',
    removed: "You're out of this game.",
    closed: 'The games are over. Point your camera at the TV to play again.',
    nothingOpen: 'No game is open on the TV right now.',
    replaced: 'Playing in another tab.',
    entering: 'Getting you in…',
    oneMoment: 'One moment…',
    justIn: 'You’re in!',
    oldPass: 'That code is too old. Scan the new one on the phone or the TV.',
    slowPass: 'That took too long. Go back to Games and tap Play again.',
    brokenPass: 'That code didn’t work. Scan it again, or type the four letters from the TV.',
    stillOnTv: 'Your drawing is still on the TV. Keep going, or tap Clear.',
    lateJoiner: "You're in next",
    watchTv: 'Watch the TV',
  })

  const AVATAR_NAMES = Object.freeze({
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
    'avatar-12': 'Whale',
  })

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
    return key
      .split('-')
      .map(p => (p ? p.charAt(0).toUpperCase() + p.slice(1) : ''))
      .join(' ')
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
  const safePictureSrc = src => safeIconSrc(src) || (typeof src === 'string' && SAFE_ART_RE.test(src) ? src : '')

  // What a game still needs. `here` is how many players' phones are here, for a phone that knows.
  function whyNotText(game, here) {
    if (!game || game.ok) return ''
    if (game.why === 'photos') return 'Needs ' + (game.short ? game.short.what : 'photos')
    if (game.why === 'words') return 'Needs words'
    if (typeof here !== 'number') return 'More people needed'
    const more = Math.max(1, game.min - here)
    return more + (more === 1 ? ' more person needed' : ' more people needed')
  }

  // What the server says about choosing. Every phone gets the chosen game and who has the crown. The crown
  // player's phone also gets all the games and the chosen one's options, except while a game is on.
  function readSetup(view) {
    const { game, title, icon, uses, plays, ok, why, short, needed, crown, games = [], options = [], little = [] } = view.setup
    return { chosen: { id: game, title, icon, uses, plays, ok, why, short, min: needed }, crown, games, options, little }
  }

  // The server sends the games in the order of the shelf.
  const sectionsOf = games => [
    { uses: 'again', heading: 'Again?', games: games.filter(({ again }) => again) },
    ...Object.entries(GAME_USES).map(([uses, { heading }]) => ({ uses, heading, games: games.filter(game => !game.again && game.uses === uses) })),
  ].filter(section => section.games.length > 0)

  // A filter without a game isn't offered. Where the chosen one has none any more, all games are there.
  function filtersOf(games, wanted) {
    const filters = GAME_FILTERS.filter(({ has }) => games.some(has))
    return { filters, current: filters.find(({ id }) => id === wanted) || GAME_FILTERS[0] }
  }

  // What the results on this phone are about. Against the computer it's rounds, and points beside them would only seem to
  // disagree. Whoever came in after the last round has none.
  function playedFor(view) {
    if (view.againstComputer) return ((view.moment && view.moment.ids) || [])[0] === view.you.id ? 'rounds' : 'nothing'
    return (view.standings || []).some(entry => entry.id === view.you.id) ? 'points' : 'nothing'
  }

  function resultsWinnerLine(view) {
    const standings = (view && Array.isArray(view.standings)) ? view.standings : []
    const hasPoints = standings.length === 0 || standings.some(entry => entry.score !== null) // Who only watched has none.
    const youId = view && view.you ? view.you.id : null
    // One line says how it went against the computer, for whoever came in later with the name of the one who played.
    if (view && view.againstComputer && view.moment) {
      const who = standings.find(entry => entry.id === (view.moment.ids || [])[0])
      const title = who && who.id !== youId ? view.moment.text.replace(/^You\b/, () => who.name || avatarLabel(who.avatar)) : view.moment.text
      const first = standings.filter(entry => entry.place === 1)
      return { title, reason: '', winners: first, youWon: first.some(entry => entry.id === youId) }
    }
    const winners = []
    if (view && view.moment && Array.isArray(view.moment.ids) && view.moment.ids.length > 0) {
      for (const id of view.moment.ids) {
        const found = standings.find(s => s.id === id)
        if (found) winners.push(found)
      }
    }
    if (!hasPoints) {
      let reason = (view && view.moment && typeof view.moment.text === 'string') ? view.moment.text : ''
      const own = (view && view.moment && view.moment.title) || ''
      const momentIsOther = Boolean(!own && reason && winners.length > 0 && (!youId || !winners.some(w => w.id === youId)))
      if (momentIsOther) {
        const who = winners.map(w => w.name || avatarLabel(w.avatar))
        const prefix = who.length === 1 ? who[0] : (who.length === 2 ? who[0] + ' & ' + who[1] : who.slice(0, 2).join(', ') + ' +' + (who.length - 2))
        reason = prefix + ': ' + reason
      }
      return { title: own || 'Results', reason, winners, youWon: false }
    }
    if (winners.length === 0) {
      for (const s of standings) {
        if (s.place === 1) winners.push(s)
      }
    }
    if (winners.length === 0 && standings.length > 0) winners.push(standings[0])
    const firstScore = standings.length > 0 ? standings[0].score : null
    const allFirst = winners.length > 0 && winners.every(w => (w.place !== undefined ? w.place === 1 : (firstScore !== null && w.score === firstScore)))
    const youWon = Boolean(youId && allFirst && winners.some(w => w.id === youId))
    const names = winners.map(w => w.name || avatarLabel(w.avatar))
    const whoList = names.length === 1
      ? names[0]
      : (names.length === 2
        ? (names[0] + ' & ' + names[1])
        : (names.length > 2 ? (names.slice(0, 2).join(', ') + ' +' + (names.length - 2)) : ''))

    let rawReason = ''
    if (view && view.moment && typeof view.moment.text === 'string' && view.moment.text.length > 0) {
      rawReason = view.moment.text
    } else if (winners.length > 0) {
      const top = winners[0]
      rawReason = top.note || (String(top.score || 0) + (top.score === 1 ? ' point' : ' points'))
    }

    let title = 'Game finished'
    if (allFirst) {
      if (youWon && names.length === 1) {
        title = 'You won!'
      } else if (youWon && names.length === 2) {
        const other = winners.find(w => w.id !== youId)
        title = 'You & ' + (other ? (other.name || avatarLabel(other.avatar)) : names[1]) + ' tied for 1st!'
      } else if (names.length === 1) {
        title = names[0] + ' won!'
      } else if (names.length === 2) {
        title = names[0] + ' & ' + names[1] + ' tied for 1st!'
      } else if (names.length > 2) {
        title = names.slice(0, 2).join(', ') + ' +' + (names.length - 2) + ' tied!'
      }
    } else if (whoList) {
      // Someone who played alone knows who that was.
      title = !rawReason ? whoList : (standings.length === 1 ? rawReason : whoList + ': ' + rawReason)
    }
    // The game says it better: a team won, and not everybody in it by themselves.
    const own = view && view.moment && view.moment.title
    if (typeof own === 'string' && own) return { title: own, reason: youWon ? rawReason : own + ' ' + rawReason, winners, youWon }

    // Attribute the winner's line explicitly when another player won so nobody in 4th place reads it as their own.
    // When !allFirst, title already carries "Who: <moment>", so leave reason empty to avoid repeating it.
    let reason = !allFirst ? '' : rawReason
    if (reason && winners.length > 0 && !youWon) {
      if (names.length === 1) {
        reason = names[0] + ' won: ' + rawReason
      } else if (names.length === 2) {
        reason = names[0] + ' & ' + names[1] + ' tied: ' + rawReason
      } else {
        reason = names.slice(0, 2).join(', ') + ' +' + (names.length - 2) + ' tied: ' + rawReason
      }
    }
    return { title, reason, winners, youWon }
  }

  function crownLine(crown) {
    return crown ? (crown.name || (crown.avatar ? avatarLabel(crown.avatar) : 'The remote')) + ' chooses' : ''
  }

  function normalizeCodeInput(value) {
    if (typeof value !== 'string') return ''
    return value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4)
  }

  // A way in without the letters: it comes after the #, from the control page or from a code on its screen.
  function passInHash(hash) {
    const found = /^#pass=([A-Za-z0-9_-]{22,64})$/.exec(hash || '')
    return found ? found[1] : null
  }

  // Where Hafa TV's own page is, as the server has it in its settings.
  function safeHome(address) {
    try {
      const url = new URL(address)
      return url.protocol === 'https:' ? url.origin + '/games' : null
    } catch {
      return null
    }
  }

  function reconnectDelay(attempt) {
    const idx = attempt < 0 ? 0 : attempt
    return RECONNECT_DELAYS[Math.min(idx, RECONNECT_DELAYS.length - 1)]
  }

  function parseConnectionEvent(raw) {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && typeof parsed.connection === 'string' && parsed.connection.trim()) {
        return parsed.connection.trim()
      }
    } catch {}
    return null
  }

  function phoneScreenForState(ctx) {
    if (!ctx || typeof ctx !== 'object') return 'loading'
    if (ctx.terminal === 'closed') return 'closed'
    if (ctx.terminal === 'nothing-open') return 'nothing-open'
    if (ctx.terminal === 'removed') return 'removed'
    if (ctx.terminal === 'replaced') return 'replaced'
    if (ctx.terminal === 'full') return 'full'
    const view = ctx.view
    if (!view) {
      if (ctx.roomInfo) {
        return ctx.roomInfo.full && !ctx.roomInfo.noPhone ? 'full' : 'avatar-pick'
      }
      return ctx.checkedSession ? 'code-entry' : 'loading'
    }
    if (view.open === false || view.status === 'closed') return 'closed'
    if (view.status === 'removed') return 'removed'
    if (view.status === 'unjoined') {
      if (ctx.roomInfo) return ctx.roomInfo.full && !ctx.roomInfo.noPhone ? 'full' : 'avatar-pick'
      if (view.full) return 'full'
      return 'code-entry'
    }
    if (view.before && view.status !== 'playing') return 'before'
    if (view.status === 'lobby') return 'lobby'
    if (view.status === 'results') return 'results'
    if (view.status === 'playing') {
      if (view.stage === 'how-to') return 'how-to'
      if (view.stage === 'watching') return 'watching'
      if (Object.prototype.hasOwnProperty.call(view, 'panel')) return 'panel'
      if (view.role === 'late-joiner') return 'late-joiner'
      if (view.game === 'match') {
        if (view.stage === 'get-ready') return 'match-get-ready'
        if (view.stage === 'question') return 'match-question'
        if (view.stage === 'reveal') return 'match-reveal'
      }
      if (view.game === 'draw') {
        if (view.role === 'drawer') {
          if (view.stage === 'ready') return 'draw-drawer-ready'
          if (view.stage === 'draw-watch' || view.stage === 'draw-guess') return 'draw-drawer-canvas'
          if (view.stage === 'reveal') return 'draw-drawer-reveal'
        } else {
          if (view.stage === 'ready' || view.stage === 'draw-watch') return 'draw-guesser-watch'
          if (view.stage === 'draw-guess') return 'draw-guesser-guess'
          if (view.stage === 'reveal') return 'draw-guesser-reveal'
        }
      }
    }
    return 'loading'
  }

  function errorCode(res) {
    return res && res.data && typeof res.data.error === 'string' ? res.data.error : null
  }

  function classifyConnectionError(res, sentConnectionId, activeConnectionId) {
    if (!res || res.ok) return 'none'
    const err = errorCode(res)
    if (res.status === 410 || err === 'room-closed') return 'closed'
    if (res.status === 403 && err === 'player-removed') return 'removed'
    if (!sentConnectionId || sentConnectionId !== activeConnectionId) return 'ignore'
    if (res.status === 409 && err === 'replaced') return 'replaced'
    if (res.status === 409 && (err === 'not-connected' || err === 'not-joined')) return 'reconnect'
    return 'none'
  }

  function shouldRestartOnHashChange(ctx, nextHashCode) {
    const code = normalizeCodeInput(nextHashCode)
    if (code.length !== 4) return false
    if (!ctx || typeof ctx !== 'object') return true
    const inActiveGame = Boolean(!ctx.terminal && ctx.view && ctx.view.status === 'playing')
    return !inActiveGame
  }

  function choicesQuestionKey(view) {
    if (!view || !Array.isArray(view.choices)) return ''
    const roundPart = view.game === 'draw' ? 'draw:' + view.turnNumber : 'match:' + view.questionNumber
    const sig = view.choices.map(c => String(c.index) + ':' + String(c.key || c.word || '')).join('|')
    return roundPart + ':' + sig
  }

  function postJsonWithFetch(fetchImpl, path, body, timeoutMs = REQUEST_TIMEOUT_MS, more = {}) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    let timer = null
    if (controller && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { controller.abort() } catch {}
      }, timeoutMs)
    }
    // Asked for right here, not a moment later: the page may be closing.
    return new Promise(done => done(fetchImpl(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
      ...more,
    })))
      .then(res => res.json().catch(() => null).then(data => ({ ok: res.ok, status: res.status, data })))
      .catch(() => ({ ok: false, status: 0, data: null }))
      .finally(() => {
        if (timer !== null) clearTimeout(timer)
      })
  }

  function shouldCloseConfirmForStage(confirmStage, nextView) {
    if (confirmStage === null || confirmStage === undefined) return false
    if (!nextView || typeof nextView !== 'object') return true
    if (nextView.status === 'closed' || nextView.status === 'removed' || nextView.status === 'unjoined') return true
    return nextView.stageNumber !== confirmStage
  }

  // Pure drawing sampler & batcher matching section 7 & games/drawing.mjs rules:
  // - samples <= 60 Hz, drops points closer than 4 units (dx^2 + dy^2 < 16)
  // - flushes at most 128 points and 128 ops per batch, one request at a time
  // - retries exact same batch + seq after a lost reply / 5xx / 429
  // - on 400 drops batch and starts a new line for the next point
  // - Clear waits for any in-flight batch before sending
  function createDrawBatcher(options) {
    const opts = options || {}
    const onSendBatch = opts.onSendBatch || (() => Promise.resolve({ ok: true, status: 200 }))
    const onSendClear = opts.onSendClear || (() => Promise.resolve({ ok: true, status: 200 }))
    const onPageFull = opts.onPageFull || (() => {})
    const onCleared = opts.onCleared || (() => {})
    const nowFn = opts.nowFn || (() => Date.now())

    let nextSeq = 1
    let queue = []
    let inFlight = null // { seq, ops, retryCount }
    let clearing = false
    let clearPending = false
    let pageFull = false

    let strokeOpenLocal = false
    let strokeColor = 0
    let lastPoint = null
    let lastSampleAt = -Infinity
    let serverLineOpen = false

    function clampCoord(v) {
      const n = Math.round(Number(v))
      if (!Number.isFinite(n)) return 0
      return Math.max(0, Math.min(CANVAS_UNITS, n))
    }

    function farEnough(a, b) {
      const dx = a[0] - b[0]
      const dy = a[1] - b[1]
      return dx * dx + dy * dy >= MIN_POINT_DISTANCE_SQ
    }

    function pushPointOp(isStart, color, pt) {
      const last = queue[queue.length - 1]
      if (!isStart && last && (last.op === 'start' || last.op === 'extend')) {
        last.points.push(pt)
      } else if (isStart) {
        queue.push({ op: 'start', color, points: [pt] })
      } else {
        queue.push({ op: 'extend', points: [pt] })
      }
    }

    function startStroke(color, rawX, rawY, now = nowFn()) {
      if (pageFull) return null
      const pt = [clampCoord(rawX), clampCoord(rawY)]
      strokeOpenLocal = true
      strokeColor = Number.isInteger(color) && color >= 0 && color < DRAW_COLORS.length ? color : 0
      lastPoint = pt
      lastSampleAt = now
      pushPointOp(true, strokeColor, pt)
      return pt
    }

    function moveStroke(rawX, rawY, now = nowFn()) {
      if (!strokeOpenLocal || pageFull) return null
      if (now - lastSampleAt < SAMPLE_INTERVAL_MS) return null
      const pt = [clampCoord(rawX), clampCoord(rawY)]
      if (lastPoint && !farEnough(lastPoint, pt)) return null
      const needsStart = !serverLineOpen && queue.length === 0 && !inFlight
      lastPoint = pt
      lastSampleAt = now
      pushPointOp(needsStart, strokeColor, pt)
      return pt
    }

    function endStroke() {
      if (!strokeOpenLocal) return
      strokeOpenLocal = false
      lastPoint = null
      const last = queue[queue.length - 1]
      if (!last || last.op !== 'end') {
        queue.push({ op: 'end' })
      }
    }

    function takeNextOps() {
      const ops = []
      let pts = 0
      let simOpen = serverLineOpen

      while (queue.length > 0 && ops.length < MAX_POINTS_PER_BATCH) {
        const head = queue[0]
        if (head.op === 'end') {
          queue.shift()
          if (simOpen) {
            ops.push({ op: 'end' })
            simOpen = false
          }
          continue
        }

        const remainingPts = MAX_POINTS_PER_BATCH - pts
        if (remainingPts <= 0) break

        let opType = head.op
        if (opType === 'extend' && !simOpen) {
          opType = 'start'
        }

        if (head.points.length <= remainingPts) {
          queue.shift()
          if (opType === 'start') {
            ops.push({ op: 'start', color: head.color !== undefined ? head.color : strokeColor, points: head.points })
          } else {
            ops.push({ op: 'extend', points: head.points })
          }
          pts += head.points.length
          simOpen = true
        } else {
          const slice = head.points.slice(0, remainingPts)
          const rest = head.points.slice(remainingPts)
          queue[0] = { op: 'extend', color: head.color !== undefined ? head.color : strokeColor, points: rest }
          if (opType === 'start') {
            ops.push({ op: 'start', color: head.color !== undefined ? head.color : strokeColor, points: slice })
          } else {
            ops.push({ op: 'extend', points: slice })
          }
          pts += slice.length
          simOpen = true
          break
        }
      }

      return { ops, nextSimOpen: simOpen }
    }

    function runPendingClear() {
      if (!clearPending || inFlight || clearing) return null
      clearPending = false
      clearing = true
      queue = []
      strokeOpenLocal = false
      lastPoint = null
      serverLineOpen = false
      let req
      try {
        req = Promise.resolve(onSendClear())
      } catch (err) {
        req = Promise.reject(err)
      }
      return req
        .then(res => {
          clearing = false
          if (res && res.ok) {
            pageFull = false
            onCleared()
          }
          return res
        })
        .catch(() => {
          clearing = false
        })
    }

    function sendInFlight() {
      if (!inFlight) return null
      const batch = inFlight
      let req
      try {
        req = Promise.resolve(onSendBatch({ seq: batch.seq, ops: batch.ops }))
      } catch (err) {
        req = Promise.reject(err)
      }
      return req
        .then(res => {
          if (inFlight !== batch) return res
          if (res && res.ok) {
            const expected = res.data && Number.isInteger(res.data.expectedSeq) ? res.data.expectedSeq : batch.seq + 1
            nextSeq = Math.max(nextSeq, expected)
            serverLineOpen = batch.nextSimOpen
            inFlight = null
            if (clearPending) return runPendingClear()
            return res
          }
          const status = res ? res.status : 0
          const err = errorCode(res)
          if (status === 409 && err === 'page-full') {
            inFlight = null
            queue = []
            pageFull = true
            onPageFull((res.data && res.data.message) || MESSAGES.pageFull)
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 409 && err === 'batch-gap') {
            const expected = res.data && res.data.expectedSeq
            if (Number.isInteger(expected)) nextSeq = expected
            inFlight = null
            serverLineOpen = false
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 400) {
            // Section 7: "On 400 it drops the batch and begins a new line."
            inFlight = null
            serverLineOpen = false
            if (queue.length > 0 && queue[0].op === 'extend') {
              queue[0] = { op: 'start', color: strokeColor, points: queue[0].points }
            }
            if (clearPending) return runPendingClear()
            return res
          }
          if (status === 409 && err === 'not-connected') {
            // Wi-Fi blink / disconnected stream: keep exact same batch + seq to resend on new connection!
            batch.retryCount += 1
            batch.waitingRetry = true
            return res
          }
          if (status === 403 || status === 404 || status === 410 || (status === 409 && (err === 'replaced' || err === 'stale-stage' || err === 'wrong-stage'))) {
            inFlight = null
            queue = []
            return res
          }
          // Lost reply / 5xx / 429: keep exact same batch and seq for next flush retry!
          batch.retryCount += 1
          batch.waitingRetry = true
          return res
        })
        .catch(() => {
          if (inFlight === batch) {
            batch.retryCount += 1
            batch.waitingRetry = true
          }
        })
    }

    function flush() {
      if (clearing) return null
      if (inFlight) {
        if (inFlight.waitingRetry) {
          inFlight.waitingRetry = false
          return sendInFlight()
        }
        return null
      }
      if (clearPending) {
        return runPendingClear()
      }
      if (pageFull || queue.length === 0) return null
      const taken = takeNextOps()
      if (taken.ops.length === 0) return null
      inFlight = {
        seq: nextSeq,
        ops: taken.ops,
        nextSimOpen: taken.nextSimOpen,
        retryCount: 0,
        waitingRetry: false,
      }
      return sendInFlight()
    }

    function requestClear() {
      queue = []
      strokeOpenLocal = false
      lastPoint = null
      clearPending = true
      if (!inFlight && !clearing) {
        return runPendingClear()
      }
      return null
    }

    function syncCanvasStatus(canvasStatus) {
      if (!canvasStatus || typeof canvasStatus !== 'object') return
      if (Number.isInteger(canvasStatus.expectedSeq) && canvasStatus.expectedSeq > nextSeq && !inFlight) {
        nextSeq = canvasStatus.expectedSeq
      }
      if (canvasStatus.full) {
        pageFull = true
      } else if (canvasStatus.pointCount === 0) {
        pageFull = false
      }
    }

    function resetTurn(expectedSeq = 1) {
      nextSeq = Number.isInteger(expectedSeq) && expectedSeq >= 1 ? expectedSeq : 1
      queue = []
      inFlight = null
      clearing = false
      clearPending = false
      pageFull = false
      strokeOpenLocal = false
      lastPoint = null
      lastSampleAt = -Infinity
      serverLineOpen = false
    }

    function getState() {
      return {
        nextSeq,
        queuedOps: queue.length,
        inFlight: inFlight ? { seq: inFlight.seq, ops: inFlight.ops, retryCount: inFlight.retryCount } : null,
        clearPending,
        clearing,
        pageFull,
        serverLineOpen,
      }
    }

    return {
      startStroke,
      moveStroke,
      endStroke,
      flush,
      requestClear,
      syncCanvasStatus,
      resetTurn,
      getState,
    }
  }

  const exported = {
    DRAW_COLORS,
    DRAW_COLOR_NAMES,
    LINE_WIDTH_UNITS,
    CANVAS_UNITS,
    MIN_POINT_DISTANCE_SQ,
    MAX_POINTS_PER_BATCH,
    SAMPLE_INTERVAL_MS,
    BATCH_INTERVAL_MS,
    HERE_INTERVAL_MS,
    SILENCE_TIMEOUT_MS,
    REQUEST_TIMEOUT_MS,
    RECONNECT_DELAYS,
    GAME_USES,
    GAME_FILTERS,
    PLAYER_COLORS,
    RESULTS_GUARD_MS,
    WAVES,
    WAVE_GAP_MS,
    playerColorOf,
    MESSAGES,
    avatarLabel,
    artLabel,
    safeArtSrc,
    safeIconSrc,
    whyNotText,
    readSetup,
    sectionsOf,
    filtersOf,
    resultsWinnerLine,
    playedFor,
    crownLine,
    normalizeCodeInput,
    passInHash,
    safeHome,
    reconnectDelay,
    parseConnectionEvent,
    errorCode,
    classifyConnectionError,
    shouldRestartOnHashChange,
    choicesQuestionKey,
    postJsonWithFetch,
    shouldCloseConfirmForStage,
    phoneScreenForState,
    createDrawBatcher,
  }

  root.HafaGameApp = exported
  if (typeof module === 'object' && module.exports) {
    module.exports = exported
  }

  if (typeof document === 'undefined' || !document.getElementById) return

  // --- Phone DOM controller ---
  const appEl = document.getElementById('app')
  const rootEl = document.getElementById('phone-root')
  const homeLink = document.getElementById('home-link')
  const moreBtn = document.getElementById('more-btn')
  const reconnectBar = document.getElementById('reconnect-bar')
  const confirmDialog = document.getElementById('confirm-dialog')
  const confirmTitle = document.getElementById('confirm-title')
  const confirmBody = document.getElementById('confirm-body')
  const confirmCancel = document.getElementById('confirm-cancel')
  const confirmOk = document.getElementById('confirm-ok')

  if (!appEl || !rootEl) return

  // Taken out of the address before anything else, so nobody finds it there or sends it on. One that's cut off or
  // broken goes too, and is never read as the four letters.
  function takePass() {
    const { hash } = location
    if (!/^#pass=/i.test(hash)) return null
    history.replaceState(null, '', location.pathname)
    return { pass: passInHash(hash) }
  }
  const cameWith = takePass()

  const state = {
    pass: cameWith && cameWith.pass,
    brokenPass: Boolean(cameWith && !cameWith.pass),
    home: null, // Hafa TV's own page, when this phone came from there
    justIn: false,
    wasIn: false, // This page has been in a room, so a closed one is a game that's over
    checkedSession: false,
    sessionEstablished: false,
    view: null,
    roomInfo: null,
    code: normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : ''),
    banner: null, // { text, isError }
    terminal: null, // 'closed' | 'nothing-open' | 'removed' | 'replaced' | 'full' | null
    connectionId: null,
    playersOpen: false,
    resultsChoosingOpen: false,
    gameFilter: 'all', // Stays while the page is open.
    pickedAvatar: null, // Tapped on the way in, before "Who's playing?"
    somebodyElse: false, // Not who this phone was last time
    nameToSend: '', // From last time. The seat gets it once it's there.
    pendingChooseGame: null,
    pendingOption: null,
    pendingStartStage: null,
    pendingContinueStage: null,
    pendingLittleIds: new Set(),
    startFeedback: '',
    startFeedbackError: false,
    nameOpen: false,
    nameDraft: null,
    nameError: null,
    joining: false,
    selectedColor: 0,
    drawTurnKey: null,
    localStrokeCount: 0,
    pageFullMessage: null,
    reconnecting: false,
    fromClosed: false,
  }

  let stream = null
  let silenceTimer = null
  let reconnectTimer = null
  let reconnectAttempt = 0
  let hereTimer = null
  let drawFlushTimer = null
  let wakeLock = null
  let confirmState = null // { openedAt, onOk, onNo, stage, close }
  let lastStartAt = -Infinity
  let screenEnteredAt = 0

  let activeCanvas = null
  let activeCanvasCtx = null
  let activePointerId = null
  let activeTimerFill = null
  let activeCountdownEl = null
  let timerSync = null
  let rafId = null
  let lastRenderedScreen = null
  let resultsGuardTimer = null
  let mountedShell = null // { screen, dynamicSlot, nameSlot }
  let mountedAvatarPick = null
  let mountedCrownWall = null
  let mountedGuestLobby = null
  let mountedHowTo = null
  let mountedPhoneResults = null
  let mountedNameEditor = null // persistent DOM for lobby/results name input
  let mountedChoices = null // { key, shell, scoreEl, tagEl, timerFill, buttons, footer, footerKey }
  let activeDrawerTimerFill = null
  let mountedPanel = null // { shell, scoreEl, pillEl, skipBtn, track, timerFill, slot, waiting }

  function nowMono() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
  }

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild)
  }

  function makeSvg(viewBox, pathD, attrs) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', viewBox)
    svg.setAttribute('aria-hidden', 'true')
    const p = document.createElementNS(ns, 'path')
    p.setAttribute('d', pathD)
    for (const k of Object.keys(attrs || {})) p.setAttribute(k, attrs[k])
    svg.appendChild(p)
    return svg
  }

  function makeBrandMark() {
    const row = el('div', 'brand-row')
    row.appendChild(makeSvg(
      '0 0 48 40',
      'M3 23Q13 15 24 23T45 23M3 33Q13 25 24 33T45 33M12 13a12 12 0 0 1 24 0',
      { fill: 'none', stroke: 'currentColor', 'stroke-width': '4', 'stroke-linecap': 'round' },
    ))
    row.appendChild(el('span', '', 'Hafa TV'))
    return row
  }

  function makeCrownSvg() {
    const svg = makeSvg(
      '0 0 48 36',
      'M4 30 L8 10 L18 19 L24 5 L30 19 L40 10 L44 30 Z',
      { fill: '#FFD13B', stroke: '#1A2332', 'stroke-width': '3.5', 'stroke-linejoin': 'round' },
    )
    svg.setAttribute('class', 'crown-inline')
    return svg
  }

  // Beside the name of a child who gets a little help.
  function makeLittleStar() {
    const star = el('span', 'little-star', '\u2605')
    star.setAttribute('role', 'img')
    star.setAttribute('aria-label', 'Little player')
    return star
  }

  function makePlayTriangleSvg() {
    return makeSvg('0 0 32 32', 'M9 6 L26 16 L9 26 Z', { fill: 'currentColor' })
  }

  // Camera or phone. Its words stand beside it, or in the name of the button it's on.
  function makeUsesSvg(uses, className) {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', class: className, 'aria-hidden': 'true' })
    if (uses === 'camera') {
      svg.append(svgEl('rect', { x: '3', y: '7', width: '12', height: '10', rx: '2.5' }), svgEl('path', { d: 'M15 11l6-3.5v9L15 13z' }))
    } else svg.append(svgEl('rect', { x: '7', y: '2.5', width: '10', height: '19', rx: '2.5' }), svgEl('path', { d: 'M11 18.5h2' }))
    return svg
  }

  function makeSettingsSvg() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2.2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('aria-hidden', 'true')
    const rows = [
      ['M4 6 H20', '9', '6'],
      ['M4 12 H20', '16', '12'],
      ['M4 18 H20', '10', '18'],
    ]
    for (const [d, cx, cy] of rows) {
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', d)
      svg.appendChild(path)
      const knob = document.createElementNS(ns, 'circle')
      knob.setAttribute('cx', cx)
      knob.setAttribute('cy', cy)
      knob.setAttribute('r', '2.6')
      knob.setAttribute('fill', 'currentColor')
      svg.appendChild(knob)
    }
    return svg
  }

  function makeReplayArrowSvg() {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 36 36')
    svg.setAttribute('aria-hidden', 'true')
    const arc = document.createElementNS(ns, 'path')
    arc.setAttribute('d', 'M28 18 A10 10 0 1 1 24.5 10.4')
    arc.setAttribute('fill', 'none')
    arc.setAttribute('stroke', 'currentColor')
    arc.setAttribute('stroke-width', '3.8')
    arc.setAttribute('stroke-linecap', 'round')
    const head = document.createElementNS(ns, 'path')
    head.setAttribute('d', 'M24.5 5.5 L26 12.5 L19 11.5 Z')
    head.setAttribute('fill', 'currentColor')
    svg.appendChild(arc)
    svg.appendChild(head)
    return svg
  }

  function makeArtImg(key, altText) {
    const img = document.createElement('img')
    img.src = safeArtSrc(key)
    img.alt = altText !== undefined ? altText : artLabel(key)
    img.draggable = false
    return img
  }

  // A question, in a sheet like the others. It goes away with the stage it was asked in, or, for one about more than
  // that, when `still` says no.
  function openConfirm(title, body, okLabel, onOk, onNo, still = null, { no = 'Cancel', isCalm = false } = {}) {
    confirmTitle.textContent = title
    confirmBody.textContent = body
    confirmOk.textContent = okLabel
    confirmOk.className = isCalm ? 'btn btn-primary' : 'btn btn-danger'
    confirmCancel.textContent = no
    const stage = !still && state.view && typeof state.view.stageNumber === 'number' ? state.view.stageNumber : null
    const mine = { openedAt: nowMono(), onOk, onNo, stage }
    const opener = document.activeElement === document.body ? null : document.activeElement
    mine.close = openSheet(opener, confirmDialog.firstElementChild, {
      back: confirmDialog,
      stops: () => [confirmCancel, confirmOk],
      focus: confirmCancel,
      still: () => (still ? still(state.view) : !shouldCloseConfirmForStage(stage, state.view)),
      onClose() {
        confirmState = null
        if (mine.onNo) mine.onNo()
      },
    })
    confirmState = mine
  }

  const closeConfirm = () => confirmState && confirmState.close()

  // The second half of a double tap on what led here isn't an answer.
  const answers = () => confirmState && nowMono() - confirmState.openedAt >= DOUBLE_TAP_GUARD_MS
  confirmCancel.addEventListener('click', () => { if (answers()) closeConfirm() })
  confirmOk.addEventListener('click', () => {
    if (!answers()) return
    const saved = confirmState
    const late = saved.stage !== null && state.view && state.view.stageNumber !== saved.stage
    if (!late) saved.onNo = null
    closeConfirm()
    if (saved.onOk && !late) saved.onOk(saved.stage)
  })

  // Prevent context menu / save-image sheet on game surfaces
  document.addEventListener('contextmenu', ev => {
    if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA')) return
    ev.preventDefault()
  })

  // Screen Wake Lock
  async function requestWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock || document.hidden) return
    try {
      if (!wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen')
        wakeLock.addEventListener('release', () => {
          wakeLock = null
        })
      }
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLock) {
      try { wakeLock.release() } catch {}
      wakeLock = null
    }
  }

  // HTTP helper (aborts after 5 s so one dead socket never stalls retries)
  function postJson(path, body) {
    return postJsonWithFetch(fetch, path, body, REQUEST_TIMEOUT_MS)
  }

  function handleCommandError(res, sentConnectionId) {
    const action = classifyConnectionError(res, sentConnectionId, state.connectionId)
    if (action === 'replaced') {
      enterTerminal('replaced')
      return true
    }
    if (action === 'closed') {
      enterTerminal('closed')
      return true
    }
    if (action === 'removed') {
      enterTerminal('removed')
      return true
    }
    if (action === 'reconnect') {
      handleStreamInterrupted()
      return true
    }
    return false
  }

  async function sendDo(payload) {
    const usedConnId = state.connectionId
    if (!usedConnId) return { ok: false, status: 409, data: { error: 'not-connected' } }
    const res = await postJson('/api/do', { connection: usedConnId, ...payload })
    const action = classifyConnectionError(res, usedConnId, state.connectionId)
    if (action === 'ignore') {
      // Stale response for an older connection ID: never show replaced, allow retryable callers to resend.
      if (res.status === 409 && (errorCode(res) === 'replaced' || errorCode(res) === 'not-connected')) {
        return { ok: false, status: 409, data: { error: 'not-connected' } }
      }
      return res
    }
    handleCommandError(res, usedConnId)
    return res
  }

  // Somebody put five people in with five quick taps. The server counts them by the second, so it's asked once more.
  async function patiently(send) {
    const res = await send()
    if (res.status !== 429) return res
    await pause(A_SECOND_MS)
    return send()
  }

  // Every picture is on the phone before a question needs it. What failed is asked for again with the next view.
  let artAsked = false
  async function keepArt() {
    if (artAsked) return
    artAsked = true
    try {
      const keys = await fetch('/art/list.json').then(res => res.json())
      for (const key of keys) {
        await new Promise((done, fail) => {
          const img = makeArtImg(key, '')
          img.onload = done
          img.onerror = fail
        })
      }
    } catch { artAsked = false }
  }

  // --- New games: their own panel inside this page (panel-host.js) ---
  // One tap at a time, and the same tap again when the answer got lost: the server counts it once.
  let lastAct = Promise.resolve()
  function sendAct(stage, action, fields) {
    const attempt = tries => sendDo({ type: 'act', stage, action, fields: fields || {} }).then(res => {
      const lost = res.status === 0 || res.status === 429 || res.status >= 500 || errorCode(res) === 'not-connected'
      if (lost && tries < ACT_TRIES) return new Promise(done => setTimeout(done, 500 * tries)).then(() => attempt(tries + 1))
      return res.ok ? { ok: true, reply: res.data && res.data.reply } : { ok: false, code: errorCode(res) || 'no-answer' }
    })
    lastAct = lastAct.then(() => attempt(1))
    return lastAct
  }

  // A thumb on its way to a live round (live/phone.js). Whatever the panel left on is off when it goes.
  const buzz = (ms = 15) => { if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(ms) }
  let phoneStorage = null
  try { phoneStorage = root.localStorage } catch {} // Some browsers refuse even the question.
  const feel = root.HafaInput.createFeel(phoneStorage)
  const input = root.HafaInput.createInput({
    feel,
    now: nowMono,
    buzz,
    aim: () => (state.connectionId && state.view && state.view.panel && !state.terminal
      ? { connection: state.connectionId, round: state.view.stageNumber }
      : null),
    post: (body, more) => postJsonWithFetch(fetch, '/api/input', body, root.HafaInput.GIVE_UP_MS, more).then(res => {
      handleCommandError(res, body.connection)
      return res
    }),
  })
  function withoutHands(panel) {
    const own = Object.create(panel)
    own.unmount = () => {
      input.stop()
      panel.unmount.call(own)
    }
    return own
  }

  const pause = ms => new Promise(done => setTimeout(done, ms))
  let panelRefusals = 0 // In a row, with the file there.
  // Remembers over the reload that it was tried. False when it was already, or can't be remembered.
  function markReload(id, on) {
    try {
      const key = 'panel-reload-' + id
      const fresh = sessionStorage.getItem(key) === null
      if (on) sessionStorage.setItem(key, '1')
      else sessionStorage.removeItem(key)
      return fresh
    } catch { return false }
  }

  // Wi-Fi went while a panel loaded: wait until its file can be had, then load it again. Safari goes on
  // refusing a file that another one imports until the page is new, so then the page reloads once.
  async function panelAgain(id, wanted) {
    for (let tries = panelRefusals; wanted(); tries++) {
      await pause(reconnectDelay(tries))
      const there = await Promise.race([
        fetch('/games/' + id + '/phone.js').then(res => res.ok, () => false),
        pause(REQUEST_TIMEOUT_MS).then(() => false),
      ])
      if (there) break
    }
    if (!wanted() || ++panelRefusals < 2) return
    if (markReload(id, true)) location.reload()
  }

  const panels = new Map()
  function loadPanel(id) {
    if (!SAFE_KEY_RE.test(id)) return Promise.reject(new Error('bad game id'))
    if (!panels.has(id)) {
      const css = document.createElement('link')
      css.rel = 'stylesheet'
      css.href = '/games/' + id + '/phone.css'
      const styled = new Promise((done, fail) => {
        css.onload = done
        css.onerror = () => fail(new Error('phone.css did not load'))
      })
      document.head.appendChild(css)
      const ready = Promise.all([import('/games/' + id + '/phone.js'), styled]).then(([file]) => {
        if (!file.default) throw new Error('phone.js has no default export')
        panelRefusals = 0
        markReload(id, false)
        return withoutHands(file.default)
      })
      ready.catch(() => {
        panels.delete(id)
        css.remove()
      })
      panels.set(id, ready)
    }
    return panels.get(id)
  }

  // The house's camera (house-camera.js). The pages that only borrow from this file don't have it.
  const houseCamera = root.HafaHouseCamera ? root.HafaHouseCamera.create({
    el, openSheet, post: postJson, view: () => state.view, connection: () => state.connectionId,
  }) : null

  // Who plays (who.js). What the seats at the far page have of this file doesn't ask for it.
  const who = root.HafaWho ? root.HafaWho.create({
    el, openSheet, openMenu, crownLine: view => crownLine(readSetup(view).crown),
    art: makeArtImg,
    face(img, avatar) { const src = safeArtSrc(avatar); if (img.getAttribute('src') !== src) img.src = src },
    nameOf: one => one.name || avatarLabel(one.avatar),
    colorOf: one => playerColorOf(one).hex,
    drawing: (id, pictures) => makeHowToDrawing(id, pictures),
    playMark() { const mark = el('span', 'kids-hero-play'); mark.appendChild(makePlayTriangleSvg()); return mark },
    bar: view => buildPlayerBar(view),
    thumb: () => makeThumbButton('chip-btn thumb-open', 'Your thumb: ' + feel.of(thumbKind(state.view)).name),
    cameraRow: (node, view) => { if (houseCamera && view.house !== undefined) houseCamera.row(node) },
    view: () => state.view,
    setup: readSetup,
    send: payload => patiently(() => sendDo(payload)),
    setUp: sendSetup,
    start: game => requestStart(game, state.view.stageNumber),
    setOption: (game, key, value) => requestSetOption(game, key, value, state.view.stageNumber),
    isPending: (game, key, value) => Boolean(state.pendingOption && state.pendingOption.game === game && state.pendingOption.key === key && state.pendingOption.value === value),
    say: text => { setFeedback(text, true); if (who) who.sync() },
    feedback: () => ({ text: state.startFeedback, isError: state.startFeedbackError, isStarting: state.pendingStartStage === state.view.stageNumber, isFresh: fresh }),
    howToFix: (game, view) => howToFix(game, playersHere(view)),
  }) : null

  function makePanelCtx(id, getView) {
    return {
      camera: houseCamera, // For a game in front of a camera: body/phone.js and Pier Run.
      // act('vote') when the button is made, and what it returns when it's pressed: send({ entry: 1 }).
      // The stage number is taken now, so a late press can't land on the next question.
      act(action) {
        const stage = getView().stageNumber
        return fields => sendAct(stage, action, fields)
      },
      // Resolves to true for yes. A box still open when the stage changes closes as no.
      ask: (question, yes = 'Yes', more = '') =>
        new Promise(done => openConfirm(question, more, yes, () => done(true), () => done(false))),
      // art('dog') is a shared picture, art('boat.svg') one of the game's own.
      art(key, alt = '') {
        const img = makeArtImg(key, alt)
        if (/^[a-z0-9-]+(\/[a-z0-9-]+)?\.svg$/.test(key)) img.src = '/games/' + id + '/' + key
        return img
      },
      el,
      name: player => player.name || avatarLabel(player.avatar),
      buzz,
      input,
      // Someone who asked their phone for less movement. Leave out shakes, flashes and flying things.
      get reducedMotion() { return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) },
      get little() { return Boolean(state.view && state.view.little) },
    }
  }

  const panelHost = root.HafaPanels.createPanelHost({
    load: loadPanel,
    again: panelAgain,
    makeCtx: makePanelCtx,
    problem() {
      const card = el('section', 'center-card')
      card.appendChild(el('h1', 'screen-title', 'This game had a problem'))
      card.appendChild(el('p', 'screen-copy', 'The others can keep playing.'))
      const again = el('button', 'btn btn-primary', 'Try again')
      again.type = 'button'
      again.addEventListener('click', () => location.reload())
      card.appendChild(again)
      return card
    },
  })

  // Drawing batcher wired to /api/do
  const batcher = createDrawBatcher({
    nowFn: nowMono,
    onSendBatch: batch => {
      const stage = state.view && state.view.stageNumber
      return sendDo({ type: 'draw-batch', stage, seq: batch.seq, ops: batch.ops })
    },
    onSendClear: () => {
      const stage = state.view && state.view.stageNumber
      return sendDo({ type: 'draw-clear', stage })
    },
    onPageFull: msg => {
      state.pageFullMessage = msg || MESSAGES.pageFull
      updateDrawerNotice()
    },
    onCleared: () => {
      state.pageFullMessage = null
      state.localStrokeCount = 0
      clearLocalCanvas()
      updateDrawerNotice()
    },
  })

  function drawLocalSegment(colorIndex, fromPt, toPt) {
    if (!activeCanvas || !activeCanvasCtx) return
    const color = DRAW_COLORS[colorIndex] || DRAW_COLORS[0]
    const scale = activeCanvas.width / CANVAS_UNITS
    const lw = LINE_WIDTH_UNITS * scale
    activeCanvasCtx.strokeStyle = color
    activeCanvasCtx.fillStyle = color
    activeCanvasCtx.lineWidth = lw
    activeCanvasCtx.lineCap = 'round'
    activeCanvasCtx.lineJoin = 'round'
    if (!fromPt) {
      activeCanvasCtx.beginPath()
      activeCanvasCtx.arc(toPt[0] * scale, toPt[1] * scale, lw / 2, 0, Math.PI * 2)
      activeCanvasCtx.fill()
      return
    }
    activeCanvasCtx.beginPath()
    activeCanvasCtx.moveTo(fromPt[0] * scale, fromPt[1] * scale)
    activeCanvasCtx.lineTo(toPt[0] * scale, toPt[1] * scale)
    activeCanvasCtx.stroke()
  }

  function clearLocalCanvas() {
    if (!activeCanvas || !activeCanvasCtx) return
    activeCanvasCtx.fillStyle = '#FFFFFF'
    activeCanvasCtx.fillRect(0, 0, activeCanvas.width, activeCanvas.height)
  }

  function startDrawLoop() {
    if (drawFlushTimer) return
    drawFlushTimer = setInterval(() => {
      batcher.flush()
    }, BATCH_INTERVAL_MS)
  }

  function stopDrawLoop() {
    if (drawFlushTimer) {
      clearInterval(drawFlushTimer)
      drawFlushTimer = null
    }
  }

  function updateDrawerNotice() {
    const noticeEl = document.getElementById('drawer-notice')
    if (!noticeEl) return
    const view = state.view
    const canvas = view && view.canvas
    let msg = ''
    if (state.pageFullMessage || (canvas && canvas.full)) {
      msg = (canvas && canvas.message) || state.pageFullMessage || MESSAGES.pageFull
    } else if (state.localStrokeCount === 0 && canvas && canvas.pointCount > 0) {
      msg = MESSAGES.stillOnTv
    }
    noticeEl.textContent = msg
    noticeEl.hidden = !msg
  }

  // Timer bar animation
  function setTimerSync(timeLeftMs, durationMs) {
    if (typeof timeLeftMs === 'number' && typeof durationMs === 'number' && durationMs > 0) {
      timerSync = { timeLeftMs: Math.max(0, timeLeftMs), durationMs, syncedAt: nowMono() }
    } else {
      timerSync = null
    }
    paintTimerFrame()
    ensureRaf()
  }

  function paintTimerFrame() {
    if (!timerSync) return
    const elapsed = Math.max(0, nowMono() - timerSync.syncedAt)
    const left = Math.max(0, timerSync.timeLeftMs - elapsed)
    const ratio = Math.max(0, Math.min(1, left / timerSync.durationMs))
    if (activeTimerFill) {
      activeTimerFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')'
      activeTimerFill.className = ratio <= 0.2 ? 'timer-fill is-low' : 'timer-fill'
    }
    if (activeCountdownEl) {
      const secs = Math.max(1, Math.ceil(left / 1000))
      const txt = String(secs)
      if (activeCountdownEl.textContent !== txt) activeCountdownEl.textContent = txt
    }
  }

  function ensureRaf() {
    if (rafId !== null || !timerSync || typeof requestAnimationFrame !== 'function') return
    rafId = requestAnimationFrame(function step() {
      rafId = null
      if (!timerSync) return
      paintTimerFrame()
      if (nowMono() - timerSync.syncedAt < timerSync.timeLeftMs + 250) {
        rafId = requestAnimationFrame(step)
      }
    })
  }

  // --- Stream, heartbeat & reconnect ---
  function setReconnecting(on) {
    state.reconnecting = on
    reconnectBar.hidden = !on
  }

  function stopHereTimer() {
    if (hereTimer) {
      clearInterval(hereTimer)
      hereTimer = null
    }
  }

  function startHereTimer() {
    stopHereTimer()
    hereTimer = setInterval(() => {
      const usedConnId = state.connectionId
      if (document.hidden || !usedConnId || state.terminal) return
      postJson('/api/here', { connection: usedConnId }).then(res => handleCommandError(res, usedConnId))
    }, HERE_INTERVAL_MS)
  }

  // Whether what's on the page is the server's word over the line that's open now. Until it is, usually for well
  // under a second, the start buttons say "One moment…" and no choice is sent or kept.
  let fresh = false
  function syncStartButtons() {
    syncActiveWall()
    if (who) who.sync()
    if (mountedPhoneResults) syncPhoneResults(state.view)
  }

  function closeStream() {
    fresh = false
    canWave = null // The new line says so again.
    syncWave()
    state.connectionId = null
    if (silenceTimer) {
      clearTimeout(silenceTimer)
      silenceTimer = null
    }
    if (stream) {
      try { stream.close() } catch {}
      stream = null
    }
    stopHereTimer()
  }

  function stopReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  // --- What this phone remembers: who it was, which games it knows, and, for this tab, the way back ---
  function remembered(storage, key) {
    try { return JSON.parse(root[storage].getItem(key)) } catch { return null }
  }
  function remember(storage, key, value) {
    try { root[storage].setItem(key, JSON.stringify(value)) } catch {} // Some browsers keep nothing.
  }

  const knownGames = () => {
    const list = remembered('localStorage', 'hafa-knows')
    return Array.isArray(list) ? list : []
  }
  const knowsGame = id => knownGames().includes(id)

  function rememberMe({ avatar, name, little = false }) {
    const before = remembered('localStorage', 'hafa-me') || {}
    if (before.avatar !== avatar || before.name !== name || Boolean(before.little) !== little) remember('localStorage', 'hafa-me', { avatar, name, little })
  }

  let sendingName = false
  async function sendName() {
    if (!state.nameToSend || sendingName || !state.connectionId) return
    sendingName = true
    const res = await sendDo({ type: 'set-name', name: state.nameToSend })
    sendingName = false
    if (res.status === 400) state.nameToSend = ''
  }

  function setHome(address) {
    state.home = safeHome(address)
    if (state.home) remember('sessionStorage', 'hafa-home', state.home)
  }
  state.home = safeHome(remembered('sessionStorage', 'hafa-home'))

  function enterTerminal(kind) {
    if (kind === 'closed' && !state.wasIn) kind = 'nothing-open'
    closeConfirm()
    state.terminal = kind
    state.connectionId = null
    setReconnecting(false)
    stopReconnectTimer()
    closeStream()
    stopDrawLoop()
    releaseWakeLock()
    render()
    goHomeSoon()
  }

  // The games are over, so a family phone goes back to where the next one is opened. In place of this page, or the
  // browser's Back would come here and be sent on again.
  function goHomeSoon() {
    const isOver = () => state.home && !document.hidden && ['closed', 'nothing-open'].includes(state.terminal)
    if (isOver()) setTimeout(() => { if (isOver()) location.replace(state.home) }, OVER_MS)
  }

  function resetSilenceWatchdog() {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = setTimeout(() => {
      silenceTimer = null
      handleStreamInterrupted()
    }, SILENCE_TIMEOUT_MS)
  }

  async function handleStreamInterrupted() {
    if (state.terminal) return
    closeStream()
    syncStartButtons()
    setReconnecting(true)

    // Probe session so closed, removed, or seat-gone stops reconnecting immediately.
    const probe = await postJson('/api/session', {})
    if (probe.ok && probe.data) {
      if (probe.data.open === false || probe.data.status === 'closed') {
        enterTerminal('closed')
        return
      }
      if (probe.data.status === 'removed') {
        enterTerminal('removed')
        return
      }
      if (probe.data.status === 'unjoined') {
        state.view = probe.data
        state.connectionId = null
        setReconnecting(false)
        stopReconnectTimer()
        if (probe.data.full) {
          state.terminal = 'full'
        } else {
          state.roomInfo = null
        }
        render()
        return
      }
    }

    // A new line can be there before the answer: the Wi-Fi came back, or the phone was picked up. That one stays.
    if (stream || document.hidden || state.terminal) return
    scheduleReconnect()
  }

  function scheduleReconnect() {
    if (reconnectTimer || state.terminal || document.hidden) return
    const wait = reconnectDelay(reconnectAttempt)
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (document.hidden || state.terminal) return
      openStream()
    }, wait)
  }

  function openStream() {
    if (typeof EventSource === 'undefined' || state.terminal) return
    closeStream()
    stopReconnectTimer()
    resetSilenceWatchdog()

    const es = new EventSource('/api/stream')
    stream = es

    function heard() {
      reconnectAttempt = 0
      setReconnecting(false)
      resetSilenceWatchdog()
    }

    es.addEventListener('connection', ev => {
      if (stream !== es) return
      heard()
      const connId = parseConnectionEvent(ev.data)
      if (connId) {
        state.connectionId = connId
        startHereTimer()
        requestWakeLock()
        postJson('/api/here', { connection: connId }).then(res => handleCommandError(res, connId))
        // Immediately resend any waiting drawing batch on the new connection with the same seq.
        batcher.flush()
      }
    })

    es.addEventListener('state', ev => {
      if (stream !== es) return
      heard()
      try {
        const nextView = JSON.parse(ev.data)
        fresh = true
        if (state.startFeedback === MESSAGES.oneMoment) state.startFeedback = ''
        applyView(nextView)
      } catch {}
    })

    // What a live round has for this phone alone. Only to show: the server never hears of it again.
    es.addEventListener('note', ev => {
      if (stream !== es) return
      heard()
      try {
        const { r, n } = JSON.parse(ev.data)
        panelHost.note(r, n)
      } catch {}
    })

    // A guest from far away is in, and there's room for a wave on the TV.
    es.addEventListener('waves', ev => {
      if (stream !== es) return
      heard()
      try {
        const news = JSON.parse(ev.data)
        canWave = news.on === true ? news : null
      } catch {}
      syncWave()
    })

    es.addEventListener('beat', () => {
      if (stream !== es) return
      heard()
    })

    es.addEventListener('replaced', () => {
      if (stream !== es) return
      enterTerminal('replaced')
    })

    es.onerror = () => {
      if (stream !== es) return
      handleStreamInterrupted()
    }

    syncStartButtons()
  }

  function applyView(nextView) {
    const before = state.view && state.view.you
    state.view = nextView
    if (houseCamera) houseCamera.heard(nextView)
    if (!nextView) return render()
    if (nextView.open === false || nextView.status === 'closed') {
      enterTerminal('closed')
      return
    }
    if (nextView.status === 'removed') {
      enterTerminal('removed')
      return
    }
    if (nextView.status === 'unjoined') {
      closeStream()
      if (nextView.full) state.terminal = 'full'
      render()
      return
    }

    state.terminal = null
    if (nextView.you) {
      state.wasIn = true
      const { avatar, name, little, isHost, person, remote } = nextView.you
      if (name) state.nameToSend = ''
      if (who) who.remember(nextView.you)
      if (!person && !remote) { // Somebody of the house keeps their name on the TV, and nobody has none.
        rememberMe({ avatar, name: name || state.nameToSend || null, little })
        sendName()
      }
      if (before && !before.isHost && isHost) state.startFeedback = 'You choose now.'
    }
    if (nextView.status === 'playing' && state.newHere) state.nameOpen = state.newHere = false
    if (nextView.status === 'playing' && nextView.game === 'draw' && nextView.role === 'drawer' &&
        (nextView.stage === 'draw-watch' || nextView.stage === 'draw-guess')) {
      const turnKey = String(nextView.turnNumber || 1) + ':' + String((nextView.prompt && nextView.prompt.key) || '')
      if (state.drawTurnKey !== turnKey) {
        state.drawTurnKey = turnKey
        state.localStrokeCount = 0
        state.pageFullMessage = null
        batcher.resetTurn((nextView.canvas && nextView.canvas.expectedSeq) || 1)
      }
      if (nextView.canvas) batcher.syncCanvasStatus(nextView.canvas)
      startDrawLoop()
    } else {
      stopDrawLoop()
      if (nextView.status !== 'playing' || nextView.game !== 'draw') {
        state.drawTurnKey = null
        state.localStrokeCount = 0
        state.pageFullMessage = null
      }
    }

    keepArt()
    // The chosen game's files are ready before it starts.
    const chosen = nextView.setup && nextView.setup.game
    if (nextView.status !== 'playing' && chosen && !OLDER_GAMES.includes(chosen)) loadPanel(chosen).catch(() => {})

    render()
    input.refresh()
  }

  // --- Session & Join flows ---
  async function checkRoom(codeInput) {
    const code = normalizeCodeInput(codeInput)
    state.code = code
    if (code.length !== 4) {
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    if (!state.sessionEstablished) {
      const sess = await postJson('/api/session', {})
      if (!sess.ok || !sess.data) {
        state.banner = { text: 'Could not reach the TV. Try again.', isError: true }
        render()
        return
      }
      state.sessionEstablished = true
      const sData = sess.data
      if (sData.open === false || sData.status === 'closed') {
        if (state.fromClosed) {
          state.roomInfo = null
          state.banner = { text: 'The next game is starting. Check the TV and try again.', isError: false }
          render()
          return
        }
        enterTerminal('closed')
        return
      }
      if (sData.status === 'removed') {
        enterTerminal('removed')
        return
      }
      if (sData.status === 'unjoined' && sData.full) {
        state.terminal = 'full'
        render()
        return
      }
      if (sData.status !== 'unjoined') {
        applyView(sData)
        openStream()
        return
      }
    }
    const res = await postJson('/api/room', { code })
    if (res.status === 401) {
      state.sessionEstablished = false
    }
    if (res.ok && res.data) {
      // The files of the games it played before may be older than the games now. A new page asks for them again.
      if (panels.size > 0) {
        history.replaceState(null, '', location.pathname + '#' + code)
        location.reload()
        return
      }
      state.banner = null
      state.fromClosed = false
      state.roomInfo = res.data
      const mine = who && !state.somebodyElse && (res.data.noPhone || []).find(({ person }) => person === who.kept())
      if (mine) return joinAs({ person: mine.person })
      if (res.data.full && !res.data.noPhone) {
        state.terminal = 'full'
      }
      render()
      return
    }
    const err = errorCode(res)
    if (res.status === 410 || err === 'room-closed') {
      if (state.fromClosed) {
        state.roomInfo = null
        state.banner = { text: 'The next game is starting. Check the TV and try again.', isError: false }
        render()
        return
      }
      enterTerminal('closed')
      return
    }
    if (res.status === 429 || err === 'slow-down') {
      state.banner = { text: MESSAGES.rateLimited, isError: true }
      render()
      return
    }
    if (res.status === 404 || err === 'wrong-code') {
      state.roomInfo = null
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    state.banner = { text: 'Could not reach the TV. Try again.', isError: true }
    render()
  }

  const joinWithAvatar = (avatar, little, name = '') => joinAs({ avatar, little }, name)

  // With an animal, or as somebody who's in already (`person`), or as nobody (`remote`).
  async function joinAs(as, name = '') {
    if (state.joining) return
    const { roomInfo } = state
    if (roomInfo && roomInfo.pass) {
      state.pass = roomInfo.pass
      state.joining = true
      render()
      await joinWithPass(as)
      state.joining = false
      return render()
    }
    state.joining = true
    state.banner = null
    render()
    const res = await postJson('/api/join', { code: state.code, ...as })
    state.joining = false
    if (res.ok && res.data) {
      state.roomInfo = null
      state.banner = null
      state.terminal = null
      state.fromClosed = false
      state.pickedAvatar = null
      state.somebodyElse = false
      state.nameToSend = name
      openStream()
      return
    }
    const err = errorCode(res)
    if (res.status === 429 || err === 'slow-down') {
      state.banner = { text: MESSAGES.rateLimited, isError: true }
      render()
      return
    }
    if (res.status === 409 && err === 'avatar-taken') {
      state.pickedAvatar = null
      state.banner = { text: MESSAGES.avatarTaken, isError: false }
      if (state.roomInfo && res.data && Array.isArray(res.data.takenAvatars)) {
        state.roomInfo = { ...state.roomInfo, takenAvatars: res.data.takenAvatars }
      }
      render()
      return
    }
    if (res.status === 409 && err === 'room-full') {
      state.terminal = 'full'
      render()
      return
    }
    if (err === 'person-taken' || err === 'unknown-person') return checkRoom(state.code) // Somebody was quicker.
    if (res.status === 404 && err === 'wrong-code') {
      state.roomInfo = null
      state.banner = { text: MESSAGES.wrongCode, isError: true }
      render()
      return
    }
    if (res.status === 403 && err === 'player-removed') {
      enterTerminal('removed')
      return
    }
    if (res.status === 410 || err === 'room-closed') {
      enterTerminal('closed')
      return
    }
    state.banner = { text: 'Could not join right now. Try again.', isError: true }
    render()
  }

  // Straight in, as whoever this phone was last time. Everything about it can be changed inside.
  async function joinWithPass(as = null) {
    const { pass } = state
    const me = remembered('localStorage', 'hafa-me') || {}
    const body = { pass, ...as }
    if (!as) {
      if (typeof me.avatar === 'string') body.avatar = me.avatar
      if (typeof me.name === 'string' && me.name) body.name = me.name
      if (me.little === true) body.little = true
    }
    let res = await postJson('/api/join', body)
    if (res.status === 0) res = await postJson('/api/join', body) // The Wi-Fi blinked. A pass that got through has done its work.
    state.pass = null
    if (res.ok && res.data) {
      state.roomInfo = null
      if (res.data.home) setHome(res.data.home)
      if (!res.data.rejoined && !(res.data.avatar === null)) { // Somebody is in. A phone that's nobody's isn't.
        state.justIn = true
        // A guest who has never played starts at the animals. The seat is theirs already.
        if (!res.data.home && !body.avatar && !as) state.nameOpen = state.newHere = true
        setTimeout(() => { state.justIn = false; render() }, JUST_IN_MS)
      }
      openStream()
      return
    }
    const err = errorCode(res)
    if (res.status === 410 || err === 'room-closed') return enterTerminal('closed')
    if (err === 'player-removed') return enterTerminal('removed')
    // Somebody is in who has no phone. Whoever had this one last time has it again.
    if (err === 'who-are-you' && who) {
      const { noPhone } = res.data
      const mine = !as && noPhone.some(({ person }) => person === who.kept())
      state.roomInfo = { noPhone, pass }
      if (mine) return joinAs({ person: who.kept() })
      return render()
    }
    if (as && (err === 'person-taken' || err === 'unknown-person')) {
      state.pass = pass
      return joinWithPass()
    }
    state.roomInfo = null
    if (err === 'room-full') state.terminal = 'full'
    // Maybe it's in already, from before or by the try whose answer got lost.
    const { data } = await postJson('/api/session', {})
    if (data && data.you) {
      state.terminal = null
      applyView(data)
      openStream()
      return
    }
    state.view = data && data.status === 'unjoined' ? data : state.view
    state.banner = err === 'wrong-pass' ? { text: state.home ? MESSAGES.slowPass : MESSAGES.oldPass, isError: false }
      : { text: res.status === 429 ? MESSAGES.rateLimited : 'Could not join right now. Try again.', isError: true }
    render()
  }

  async function bootstrap() {
    state.terminal = null
    state.banner = null
    const res = await postJson('/api/session', {})
    state.checkedSession = true
    if (!res.ok || !res.data) {
      state.banner = { text: 'Could not connect to the TV.', isError: true }
      render()
      return
    }
    state.sessionEstablished = true
    const data = res.data
    if (data.open === false || data.status === 'closed') {
      if (houseCamera && await houseCamera.goBack()) return
      enterTerminal('closed')
      return
    }
    if (data.status === 'removed') {
      if (houseCamera && await houseCamera.goBack()) return
      enterTerminal('removed')
      return
    }
    if (state.pass) return joinWithPass()
    if (data.status === 'unjoined') {
      if (!state.code && houseCamera && await houseCamera.goBack()) return
      state.view = data
      if (houseCamera) houseCamera.heard(data)
      if (state.brokenPass) state.banner = { text: MESSAGES.brokenPass, isError: true }
      state.brokenPass = false
      if (data.full) {
        state.terminal = 'full'
        render()
        return
      }
      if (state.code && state.code.length === 4) {
        await checkRoom(state.code)
      } else {
        render()
      }
      return
    }
    // Already joined in this room!
    applyView(data)
    openStream()
  }

  // --- Shared UI fragments ---
  function buildPlayerBar(view) {
    const bar = el('header', 'player-bar')
    const me = el('div', 'player-bar-me')
    const you = view.you || {}
    if (you.remote) {
      const name = el('div', 'player-bar-name')
      if (you.isHost) name.appendChild(makeCrownSvg())
      name.appendChild(el('span', '', 'The remote'))
      me.append(who.remoteMark(), name)
      bar.appendChild(me)
      return bar
    }
    const myColor = playerColorOf(you)
    bar.setAttribute('data-color-slot', String(myColor.slot))

    const colorPill = el('span', 'player-bar-color')
    colorPill.setAttribute('aria-hidden', 'true')
    colorPill.style.backgroundColor = myColor.hex
    me.appendChild(colorPill)

    const avatarRing = el('span', 'player-bar-avatar-ring')
    avatarRing.style.borderColor = myColor.light
    const img = makeArtImg(you.avatar, avatarLabel(you.avatar))
    img.className = 'player-bar-avatar'
    avatarRing.appendChild(img)
    me.appendChild(avatarRing)

    const txt = el('div', 'player-bar-text')
    const nameRow = el('div', 'player-bar-name')
    if (you.isHost) nameRow.appendChild(makeCrownSvg())
    nameRow.appendChild(el('span', '', you.name || avatarLabel(you.avatar)))
    if (you.little) nameRow.appendChild(makeLittleStar())
    txt.appendChild(nameRow)
    const isScored = view.status === 'results' ? you.score !== null && playedFor(view) === 'points' : you.score > 0
    if (isScored) {
      txt.appendChild(el('div', 'player-bar-sub', String(you.score || 0) + ' pts'))
    }
    me.appendChild(txt)
    bar.appendChild(me)

    return bar
  }

  const myFace = you => (you.remote ? who.remoteMark() : makeArtImg(you.avatar, avatarLabel(you.avatar)))

  // Who this phone is, on the play screens that have nothing else at the top. The "…" stands to the right of it.
  function buildPlayHead(view) {
    const head = el('div', 'play-head')
    const me = el('div', 'play-me')
    const you = view.you || {}
    me.appendChild(myFace(you))
    if (you.score > 0) me.appendChild(el('span', 'play-me-score', String(you.score) + ' pts'))
    head.appendChild(me)
    return head
  }

  // --- Sheets over the page ---

  let sheet = null // { close, still }

  // `stops` are the buttons Tab goes round. The sheet closes by itself once `still` says no. `back` is one that's in the
  // page already.
  function openSheet(opener, card, { stops, still = () => true, className = '', focus, onClose = () => {}, back = null }) {
    if (sheet) sheet.close()
    input.letGo() // Whatever is held stops here: nobody sees any more where it goes.
    const kept = Boolean(back)
    back ??= el('div', 'dialog-backdrop ' + className)
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    if (kept) back.hidden = false
    else back.append(card)
    const mine = { close, still }
    function close() {
      if (sheet !== mine) return
      sheet = null
      if (kept) back.hidden = true
      else back.remove()
      document.removeEventListener('keydown', onKey)
      back.removeEventListener('click', onBack)
      onClose()
      if (opener && opener.isConnected) opener.focus({ preventScroll: true })
    }
    const onKey = ev => {
      if (ev.key === 'Escape') close()
      if (ev.key !== 'Tab') return
      ev.preventDefault()
      const all = stops()
      all[(all.indexOf(document.activeElement) + (ev.shiftKey ? all.length - 1 : 1)) % all.length].focus()
    }
    document.addEventListener('keydown', onKey)
    const openedAt = nowMono() // The second half of a double tap on what opened it doesn't close it.
    const onBack = ev => { if (ev.target === back && nowMono() - openedAt >= DOUBLE_TAP_GUARD_MS) close() }
    back.addEventListener('click', onBack)
    sheet = mine
    if (!kept) appEl.appendChild(back)
    ;(focus || stops()[0]).focus({ preventScroll: true })
    return close
  }

  let sheetSeq = 0
  // A sheet with a title, some words, things to tap, and a way to close it.
  function openMenu(opener, { title, body = '', items = [], closeText, still, className = '' }) {
    const card = el('div', 'dialog-card menu-card ' + className)
    const titleEl = el('h2', 'dialog-title', title)
    titleEl.id = 'sheet-title-' + (sheetSeq += 1)
    card.setAttribute('aria-labelledby', titleEl.id)
    card.appendChild(titleEl)
    if (body) card.appendChild(el('p', 'menu-body', body))
    const buttons = items.map(({ text, more, art, off, red, next, href, onTap, onMade }) => {
      const item = el(href ? 'a' : 'button', 'menu-item' + (red ? ' is-red' : next ? ' is-next' : ''))
      if (href) item.href = href
      else {
        item.type = 'button'
        item.addEventListener('click', () => {
          close()
          onTap()
        })
      }
      if (off) item.disabled = true
      if (art) item.appendChild(art)
      item.appendChild(el('span', 'menu-item-text', text))
      if (more) item.appendChild(el('span', 'menu-item-more', more))
      if (onMade) onMade(item)
      return item
    })
    const done = el('button', items.some(item => item.next) ? 'btn btn-secondary' : 'btn btn-primary', closeText)
    done.type = 'button'
    done.addEventListener('click', () => close())
    card.append(...buttons, done)
    const close = openSheet(opener, card, { stops: () => [...buttons, done].filter(item => !item.disabled), still, focus: done })
  }

  const tellTrouble = () => openMenu(moreBtn, { title: 'That didn’t work', body: 'Try it again.', closeText: 'OK' })

  // --- The "…": the way out, in the same corner on every screen of somebody who's in ---

  function openMore() {
    const { view } = state
    if (!view || !view.you) return
    const playing = view.status === 'playing'
    const { isHost } = view.you
    const kind = thumbKind(view)
    const items = []
    if (isHost && playing) {
      items.push({ text: 'Another game', more: 'Nothing stops until you say so.', onTap: openGames })
      if (!view.paused) items.push({ text: 'Pause', more: 'Everything stands still.', onTap: () => standStill(true) })
    }
    if (mayWave()) items.push({ text: 'Send a wave', more: 'Everybody sees it on the TV.', onMade: item => { waveItem = item }, onTap: () => openWaves(moreBtn) })
    if (kind) items.push({ text: 'Your thumb', more: 'How far it goes: ' + feel.of(kind).name, onTap: () => openThumbSheet(moreBtn) })
    if (who && (view.you.remote ? view.people || playing : view.people) && (view.you.remote || !playing)) {
      items.push({ text: 'Whose phone is this?', more: view.you.remote ? 'Nobody’s, until you say so.' : view.you.name ? 'It’s ' + view.you.name + '’s.' : '', onTap: () => who.openWhose(moreBtn) })
    }
    items.push({ text: 'Leave', more: view.you.remote ? 'The TV goes on without this phone.' : 'Only you stop.', onTap: askLeave })
    if (isHost && playing) items.push({ text: 'Stop this game', more: 'For everybody. Then you choose again.', red: true, onTap: askStop })
    if (isHost) items.push({ text: 'Back to photos', more: 'Closes the games on the TV for everybody.', red: true, onTap: askPhotos })
    openMenu(moreBtn, {
      title: view.you.remote ? 'The remote' : view.you.name || avatarLabel(view.you.avatar),
      items,
      closeText: playing ? 'Keep playing' : 'Close',
      still: () => {
        const now = state.view
        return Boolean(now && now.you && now.you.isHost === isHost && now.status === view.status && now.game === view.game)
      },
    })
  }
  moreBtn.addEventListener('click', openMore)

  // --- Another game while one is on, and standing still. Only on the phone that chooses ---

  async function openGames() {
    const { game: on, stageNumber: stage } = state.view
    const still = view => Boolean(view && view.you && view.you.isHost && view.status === 'playing' && view.game === on)
    const res = await sendDo({ type: 'list-games' })
    if (!still(state.view)) return
    if (!res.ok) return tellTrouble()
    const { games } = res.data
    const mayOpen = game => game.ok || game.why === 'players' // Who is missing is asked for on the screen before it.
    const here = (games.find(({ id }) => id === on) || {}).title || 'this game'
    openMenu(moreBtn, {
      title: 'Another game',
      className: 'games-card',
      items: games.filter(({ id }) => id !== on).map(game => ({
        text: game.title, more: mayOpen(game) ? game.plays : whyNotText(game), off: !mayOpen(game), art: makeGameIconNode(game, 'menu-item-art'),
        onTap: () => openConfirm('Stop ' + here + ' and play ' + game.title + '?', 'Everybody in the room comes along, and you see first who plays.', 'Play ' + game.title, async () => {
          const res = await sendDo({ type: 'play-game', game: game.id, stage })
          if (!res.ok && still(state.view)) tellTrouble()
        }, null, still, { no: 'Keep playing', isCalm: true }),
      })),
      closeText: 'Keep playing',
      still: () => still(state.view),
    })
  }

  async function standStill(on) {
    const res = await sendDo({ type: on ? 'pause-game' : 'go-on', game: state.view.game })
    if (!res.ok && state.view && state.view.status === 'playing') tellTrouble()
  }

  // Over the page: the game stands still, or nobody has done anything for so long that the TV goes back to the photos.
  let cover = null // { node, key }
  function syncCover() {
    const { view } = state
    const isIn = Boolean(view && view.you && !state.terminal)
    const isHost = isIn && view.you.isHost
    const key = !isIn ? '' : view.leaving ? 'leaving' : view.status === 'playing' && view.paused ? view.paused + isHost : ''
    if (key === (cover ? cover.key : '')) return
    if (cover) cover.node.remove()
    cover = null
    if (!key) return
    input.letGo()
    const [title, text, buttons] = key === 'leaving'
      ? ['Still here?', 'The TV is going back to the photos.', [['We’re still here', () => sendDo({ type: 'stay' })]]]
      : view.paused === 'choosing'
        ? ['One moment', 'Somebody is choosing a game on the TV.', isHost ? [['Keep playing', () => standStill(false)]] : []]
        : view.paused === 'away'
          ? ['Waiting for a phone', 'The game goes on when it’s back.', isHost ? [['Another game', openGames]] : []]
          : ['Paused', isHost ? 'Go on when everybody is ready.' : 'It goes on soon.', isHost ? [['Go on', () => standStill(false)], ['Another game', openGames]] : []]
    const node = el('div', 'dialog-backdrop cover')
    node.setAttribute('role', 'status')
    const card = el('div', 'dialog-card menu-card')
    card.append(el('h2', 'dialog-title', title), el('p', 'menu-body', text), ...buttons.map(([label, onTap], i) => {
      const button = el('button', i ? 'btn btn-secondary' : 'btn btn-primary', label)
      button.type = 'button'
      button.addEventListener('click', onTap)
      return button
    }))
    node.appendChild(card)
    appEl.appendChild(node)
    cover = { node, key }
  }

  // --- Waving back to a guest from far away ---

  let canWave = null // { guest, evening } while the server says so (games/far/evening.mjs).
  let waveBtn = null // Made with the first guest. { button, me }
  let waveItem = null // The same in the "…".
  let waveNote = null // { node, evening, at, timer }
  let wavesTold = remembered('sessionStorage', 'hafa-waves') // The evening it was said in.
  let covered = null // Their animal under the button: a screen reader hears one of the two.
  let wavedAt = -Infinity
  const mayWave = () => Boolean(canWave && !state.terminal && state.view && state.view.you)

  // Exactly over their own animal at the top, wherever this screen has it.
  function syncWave() {
    const mine = mayWave() && rootEl.querySelector('.player-bar-avatar-ring, .play-me img')
    const at = mine && mine.getBoundingClientRect()
    const isThere = Boolean(at && at.width > 0)
    if (sheet && sheet.isWave && !mayWave()) sheet.close()
    if (waveItem) waveItem.disabled = !mayWave() // It stays where it is: nothing in that list moves under a thumb.
    if (waveBtn) waveBtn.button.hidden = !isThere
    if (covered) covered.removeAttribute('aria-hidden')
    covered = isThere ? mine : null
    if (!isThere) return endWaveNote()
    covered.setAttribute('aria-hidden', 'true')
    if (!waveBtn) {
      waveBtn = { button: el('button', 'wave-btn'), me: el('img', 'wave-btn-me') }
      waveBtn.button.type = 'button'
      waveBtn.button.setAttribute('aria-label', 'Send a wave, heart, laugh or star')
      waveBtn.button.setAttribute('aria-haspopup', 'dialog')
      waveBtn.button.append(waveBtn.me, wavePicture('wave', 'wave-btn-hand'))
      waveBtn.button.addEventListener('click', () => openWaves(waveBtn.button))
      waveBtn.me.alt = ''
      moreBtn.before(waveBtn.button)
    }
    const { button, me } = waveBtn
    const src = safeArtSrc(state.view.you.avatar)
    if (me.getAttribute('src') !== src) me.src = src
    const page = appEl.getBoundingClientRect()
    const size = Math.max(44, at.width)
    Object.assign(button.style, {
      width: size + 'px',
      height: size + 'px',
      left: at.left - page.left + (at.width - size) / 2 + 'px',
      top: at.top - page.top + (at.height - size) / 2 + 'px',
    })
    tellOfWaves()
    if (waveNote) waveNote.node.style.top = at.bottom - page.top + 14 + 'px'
  }

  // Once an evening, for whoever wouldn't look for it. The name is there when it's in what this phone has anyway.
  function tellOfWaves() {
    if (waveNote || wavesTold === canWave.evening) return
    const node = el('div', 'reconnect-bar wave-note')
    node.setAttribute('role', 'status')
    appEl.appendChild(node)
    const { guest, evening } = canWave
    setTimeout(() => { // A screen reader only says what changes in it.
      const { players = [], standings = [] } = state.view || {}
      const player = [...players, ...standings].find(({ id }) => id === guest)
      node.textContent = (player && player.name ? player.name : 'Somebody from far away') + ' is here! Tap your animal to wave.'
    }, 100)
    waveNote = { node, evening, at: nowMono(), timer: setTimeout(() => endWaveNote(), WAVE_NOTE_MS) }
  }

  function endWaveNote(isKnown = false) {
    if (!waveNote) return
    const { node, evening, at, timer } = waveNote
    waveNote = null
    clearTimeout(timer)
    node.remove()
    if (!isKnown && nowMono() - at < WAVE_NOTE_READ_MS) return
    wavesTold = evening
    remember('sessionStorage', 'hafa-waves', evening)
  }

  // As soon as the server takes one: a second after the last, and with three on the TV once there's room. But only in
  // the moment it was meant for: not a step later, and not over another line.
  async function sendWave(what) {
    if (!mayWave()) return
    const { status, stageNumber, game } = state.view
    const meant = canWave // Another one after every question, and with every line.
    const still = () => mayWave() && canWave === meant && state.view.status === status && state.view.stageNumber === stageNumber && state.view.game === game
    for (let tries = 0; tries < 4; tries++) {
      const wait = wavedAt + WAVE_GAP_MS - nowMono()
      wavedAt = Math.max(wavedAt + WAVE_GAP_MS, nowMono())
      if (wait > 0) await pause(wait)
      if (!still()) return
      const res = await sendDo({ type: 'wave', what })
      if (res.ok) buzz()
      if (errorCode(res) !== 'too-soon') return
    }
  }
  window.addEventListener('resize', syncWave)

  function wavePicture(what, className = '') {
    const img = el('img', className)
    img.src = '/far/' + what + '.svg'
    img.alt = ''
    img.draggable = false
    return img
  }

  function openWaves(opener) {
    if (!mayWave()) return
    endWaveNote(true)
    const card = el('div', 'dialog-card wave-card')
    const title = el('h2', 'dialog-title', 'Send it to the TV')
    title.id = 'wave-title'
    card.setAttribute('aria-labelledby', title.id)
    const row = el('div', 'far-waves')
    const buttons = WAVES.map(([what, label]) => {
      const one = el('button', 'far-wave')
      one.type = 'button'
      one.append(wavePicture(what), el('span', '', label))
      one.addEventListener('click', () => {
        close()
        sendWave(what)
      })
      return one
    })
    row.append(...buttons)
    const done = el('button', 'btn btn-secondary', 'Close')
    done.type = 'button'
    done.addEventListener('click', () => close())
    card.append(title, row, done)
    const { status, stageNumber } = state.view // In a game it never stays open over something new.
    const still = () => Boolean(state.view) && state.view.status === status && (status !== 'playing' || state.view.stageNumber === stageNumber)
    const close = openSheet(opener, card, { stops: () => [...buttons, done], still })
    sheet.isWave = true
  }

  const stillIn = view => Boolean(view && view.you)

  function askLeave() {
    const back = state.home ? 'You can come back in from Games.' : 'To come back, point your camera at the TV.'
    openConfirm('Leave?', back, 'Leave', async () => {
      const res = await sendDo({ type: 'leave' })
      // Without a connection it would be back in the game with the Wi-Fi.
      if (!res.ok) return void (stillIn(state.view) && !state.terminal && tellTrouble())
      closeStream()
      if (state.home) return location.replace(state.home)
      state.view = null
      state.roomInfo = null
      state.code = ''
      state.connectionId = null
      state.terminal = null
      render()
      bootstrap()
    }, null, stillIn)
  }

  function askStop() {
    const { game, stageNumber: stage } = state.view // As it was asked about, so a late answer stops no game that began since.
    const still = view => Boolean(view && view.you && view.you.isHost && view.status === 'playing' && view.game === game)
    openConfirm('Stop this game?', 'It stops for everybody. Then you choose again.', 'Stop this game', async () => {
      const res = await sendDo({ type: 'stop-game', game, stage })
      // The game it was about is over, and the one that began since goes on: nothing to tell.
      if (!res.ok && errorCode(res) !== 'stage-changed' && still(state.view)) tellTrouble()
    }, null, still)
  }

  // Only a game that's on is worth a question.
  function askPhotos() {
    const { game } = state.view
    const go = async () => {
      const res = await sendDo({ type: 'end-games' })
      if (!res.ok && state.view && state.view.you) tellTrouble()
    }
    if (state.view.status !== 'playing') return go()
    openConfirm('Back to photos?', 'This stops the game and closes the games on the TV for everybody.', 'Back to photos', go, null,
      view => Boolean(view && view.you && view.you.isHost && view.status === 'playing' && view.game === game))
  }

  // --- Your thumb: how far it goes, for this phone only ---

  const thumbKind = view => (view && !state.terminal && (view.status === 'playing' ? view.thumb : view.before && view.before.thumb)) || null

  function makeThumbButton(className, label) {
    const button = el('button', className, label)
    button.type = 'button'
    button.setAttribute('aria-haspopup', 'dialog')
    button.addEventListener('click', () => openThumbSheet(button))
    return button
  }

  function openThumbSheet(opener) {
    const kind = thumbKind(state.view)
    if (!kind) return
    const { FEELS } = root.HafaInput
    const card = el('div', 'dialog-card thumb-card')
    card.setAttribute('aria-labelledby', 'thumb-title')
    const title = el('h2', 'dialog-title', 'Your thumb')
    title.id = 'thumb-title'
    const stops = el('div', 'thumb-stops')
    stops.setAttribute('role', 'radiogroup')
    stops.setAttribute('aria-label', 'How far your thumb goes')
    const buttons = FEELS.map(({ name }) => {
      const button = el('button', 'thumb-stop')
      button.type = 'button'
      button.setAttribute('role', 'radio')
      const dot = el('span', 'thumb-dot')
      dot.setAttribute('aria-hidden', 'true')
      button.append(dot, el('span', 'thumb-word', name))
      return button
    })
    stops.append(...buttons)
    const field = makeTryField(kind)
    const done = el('button', 'btn btn-primary', 'Done')
    done.type = 'button'
    const side = el('div', 'thumb-side')
    side.append(
      title,
      el('p', 'dialog-body thumb-words', kind === 'slide' ? 'Calm: slide farther. Quick: just a little.' : 'Calm: push farther. Quick: just a little.'),
      stops,
      done,
      el('p', 'thumb-note', 'Only on this phone. Same top speed.'),
    )
    card.append(field.node, side)

    function show() {
      buttons.forEach((button, i) => {
        const on = i === feel.step(kind)
        button.setAttribute('aria-checked', String(on))
        button.tabIndex = on ? 0 : -1
      })
    }
    function choose(step) {
      const next = Math.max(0, Math.min(FEELS.length - 1, step))
      if (next === feel.step(kind)) return
      feel.choose(kind, next)
      buzz(10)
      show()
    }
    // A tap on a stop, or a finger that moves along them.
    const under = ev => {
      const box = stops.getBoundingClientRect()
      choose(Math.floor((ev.clientX - box.left) / box.width * FEELS.length))
    }
    // The pointer events do it all. Without this, Chrome takes the finger for a swipe and may lose the next tap on Done.
    stops.addEventListener('touchstart', ev => { if (ev.cancelable) ev.preventDefault() }, { passive: false })
    let holder = null
    stops.addEventListener('pointerdown', ev => {
      holder = ev.pointerId
      try { stops.setPointerCapture(ev.pointerId) } catch {}
      under(ev)
    })
    stops.addEventListener('pointermove', ev => { if (ev.pointerId === holder) under(ev) })
    for (const type of ['pointerup', 'pointercancel']) stops.addEventListener(type, () => { holder = null })
    buttons.forEach((button, i) => button.addEventListener('click', ev => { if (ev.detail === 0) choose(i) })) // VoiceOver
    stops.addEventListener('keydown', ev => {
      const way = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key]
      if (!way) return
      ev.preventDefault()
      choose(feel.step(kind) + way)
      buttons[feel.step(kind)].focus()
    })

    done.addEventListener('click', () => close())
    show()
    const close = openSheet(opener, card, {
      className: 'thumb-backdrop',
      stops: () => [buttons[feel.step(kind)], done],
      still: () => thumbKind(state.view) === kind,
      focus: done,
      onClose() {
        field.stop()
        syncThumbWord()
      },
    })
    field.start()
  }

  // A small field with your own animal on it, and a star to fetch. It moves as the games do: the numbers are from
  // Crab Sumo (steering) and Coconut Catch (sliding), with the crab as large as it's here.
  function makeTryField(kind) {
    const SMALLER = 0.6
    const WALK = 4.8 * SMALLER
    const REACHED = 30
    const node = el('div', 'thumb-field')
    node.setAttribute('role', 'application')
    node.setAttribute('aria-label', 'A field to try your thumb on')
    const hint = el('p', 'thumb-hint', kind === 'slide' ? 'Slide here. Get the star!' : 'Push here. Get the star!')
    const star = makeArtImg('star', '')
    star.className = 'thumb-star'
    const me = makeArtImg(state.view.you.avatar, '')
    me.className = 'thumb-me'
    node.append(hint, star, me)
    let thumb = null
    let size = null
    let at = null
    let goal = null
    let loop = null
    let last = 0
    let stopPad = null

    const place = (img, { x, y }) => { img.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` }
    const line = () => (kind === 'slide' ? size.height * 0.36 : size.height / 2)
    function nextStar() {
      const [from, far] = [34, Math.min(120, size.width * 0.3)]
      do {
        goal = {
          x: from + Math.random() * (size.width - 2 * from),
          y: kind === 'slide' ? line() : from + Math.random() * (size.height - 2 * from),
        }
      } while (Math.hypot(goal.x - at.x, goal.y - at.y) < far)
      place(star, goal)
    }
    function measure() {
      const box = node.getBoundingClientRect()
      size = { width: box.width, height: box.height }
      at = { x: box.width / 2, y: line(), dx: 0, dy: 0 }
      place(me, at)
      nextStar()
    }
    function step(now) {
      loop = requestAnimationFrame(step)
      const steps = Math.min(3, (now - last) / (1000 / 30))
      last = now
      let [wishX, wishY, grip] = [0, 0, 0.24]
      if (thumb && kind === 'slide') {
        const reach = size.width / 2 - 26
        const to = size.width / 2 + reach * Math.max(-1, Math.min(1, thumb.x / 0.8))
        wishX = Math.max(-16, Math.min(16, (to - at.x) * 0.4))
        grip = 0.6
      } else if (thumb) {
        const push = Math.hypot(thumb.x, thumb.y)
        const speed = push === 0 ? 0 : WALK * Math.min(1, push / 0.7) / push
        wishX = thumb.x * speed
        wishY = thumb.y * speed
      } else if (kind === 'slide') grip = 0.6
      const hold = 1 - Math.pow(1 - grip, steps)
      at.dx += (wishX - at.dx) * hold
      at.dy += (wishY - at.dy) * hold
      at.x = Math.max(24, Math.min(size.width - 24, at.x + at.dx * steps))
      at.y = Math.max(24, Math.min(size.height - 24, at.y + at.dy * steps))
      place(me, at)
      if (Math.hypot(goal.x - at.x, goal.y - at.y) < REACHED) {
        buzz(12)
        nextStar()
      }
    }
    const onSize = () => measure()
    return {
      node,
      start() {
        measure()
        stopPad = root.HafaInput.createPad(node, {
          steer(x, y) {
            thumb = { x, y }
            hint.classList.add('is-gone')
          },
          lift() { thumb = null },
          press() {},
          release() { thumb = null },
        }, { slide: kind === 'slide', look: kind !== 'slide', feel })
        window.addEventListener('resize', onSize)
        last = performance.now()
        loop = requestAnimationFrame(step)
      },
      stop() {
        cancelAnimationFrame(loop)
        window.removeEventListener('resize', onSize)
        stopPad()
      },
    }
  }

  function syncThumbWord() {
    const button = rootEl.querySelector('.thumb-open')
    const kind = thumbKind(state.view)
    if (button && kind) button.textContent = 'Your thumb: ' + feel.of(kind).name
  }

  function buildTimerBar() {
    const track = el('div', 'timer-track')
    track.setAttribute('aria-hidden', 'true')
    const fill = el('div', 'timer-fill')
    track.appendChild(fill)
    activeTimerFill = fill
    return track
  }

  function ensureNameEditor() {
    if (mountedNameEditor) return mountedNameEditor
    const wrap = el('div', '')
    const toggle = el('button', 'disclosure-btn')
    toggle.type = 'button'
    const toggleLabel = el('span', '', 'Add a name')
    const toggleIcon = el('span', '', '+')
    toggle.appendChild(toggleLabel)
    toggle.appendChild(toggleIcon)

    const panel = el('div', 'disclosure-panel')
    panel.hidden = true
    const form = el('form', 'name-form')
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'name-input'
    input.maxLength = 12
    input.placeholder = 'Your name'
    input.setAttribute('aria-label', 'Your name')
    input.addEventListener('input', () => {
      state.nameDraft = input.value
    })
    const saveBtn = el('button', 'btn btn-secondary', 'Save')
    saveBtn.type = 'submit'
    form.appendChild(input)
    form.appendChild(saveBtn)
    const errorEl = el('div', 'alert-pill is-error', '')
    errorEl.hidden = true

    const animals = el('div', 'avatar-grid')
    animals.setAttribute('role', 'group')
    animals.setAttribute('aria-label', 'Your animal')
    const tiles = {}
    for (const key of Object.keys(AVATAR_NAMES)) {
      const tile = el('button', 'avatar-tile')
      tile.type = 'button'
      tile.appendChild(makeArtImg(key, ''))
      tile.addEventListener('click', async () => {
        if (tile.getAttribute('aria-disabled') === 'true') return
        state.nameError = null
        const res = await sendDo({ type: 'set-avatar', avatar: key })
        if (!res || !res.ok) {
          state.nameError = res && errorCode(res) === 'avatar-taken' ? MESSAGES.avatarTaken : 'Could not change your animal. Try again.'
        }
        syncNameEditor(state.view)
      })
      animals.appendChild(tile)
      tiles[key] = tile
    }
    panel.appendChild(el('p', 'animal-label', 'Pick your animal'))
    panel.appendChild(animals)
    panel.appendChild(el('p', 'animal-label', 'Who’s playing?'))
    const who = el('div', 'setting-seg')
    who.setAttribute('role', 'group')
    who.setAttribute('aria-label', 'Who’s playing?')
    const whoButtons = [false, true].map(little => {
      const button = el('button', 'setting-seg-btn', little ? 'Kid \u2605' : 'Grown-up')
      button.type = 'button'
      button.setAttribute('aria-label', little ? 'Kid' : 'Grown-up')
      button.addEventListener('click', async () => {
        const { you } = state.view
        if (you.little === little) return
        state.nameError = null
        const res = await sendDo({ type: 'set-little', targetPlayerId: you.id, little })
        if (!res.ok) state.nameError = 'Could not change it. Try again.'
        syncNameEditor(state.view)
      })
      who.appendChild(button)
      return button
    })
    panel.appendChild(who)
    panel.appendChild(errorEl)
    panel.appendChild(form)

    toggle.addEventListener('click', () => {
      state.nameOpen = !state.nameOpen
      state.nameError = null
      if (state.nameOpen) {
        const currentName = (state.view && state.view.you && state.view.you.name) || ''
        state.nameDraft = currentName
        input.value = currentName
      }
      syncNameEditor(state.view)
      if (state.nameOpen) input.focus()
    })

    form.addEventListener('submit', async ev => {
      ev.preventDefault()
      state.nameError = null
      const val = input.value.trim()
      state.nameToSend = ''
      const res = await sendDo({ type: 'set-name', name: val })
      if (res && res.ok) {
        state.nameOpen = false
        state.nameDraft = null
        syncNameEditor(state.view)
      } else if (res && (res.status === 429 || errorCode(res) === 'slow-down')) {
        state.nameError = MESSAGES.rateLimited
        syncNameEditor(state.view)
      } else if (res && res.status === 400) {
        state.nameError = 'Use up to 12 letters or numbers.'
        syncNameEditor(state.view)
      }
    })

    wrap.appendChild(toggle)
    wrap.appendChild(panel)
    mountedNameEditor = { wrap, toggle, toggleLabel, toggleIcon, panel, input, errorEl, tiles, whoButtons }
    return mountedNameEditor
  }

  function syncNameEditor(view) {
    const ed = ensureNameEditor()
    ed.toggle.setAttribute('aria-expanded', state.nameOpen ? 'true' : 'false')
    ed.toggleLabel.textContent = 'Your name and animal'
    ed.toggleIcon.textContent = state.nameOpen ? '−' : '+'
    ed.panel.hidden = !state.nameOpen
    if (!state.nameOpen) {
      ed.input.value = (view && view.you && view.you.name) || ''
    }
    const mine = view && view.you && view.you.avatar
    const taken = (view && view.takenAvatars) || []
    for (const [key, tile] of Object.entries(ed.tiles)) {
      const gone = key !== mine && taken.includes(key)
      tile.className = 'avatar-tile' + (gone ? ' is-taken' : '') + (key === mine ? ' is-mine' : '')
      tile.setAttribute('aria-pressed', String(key === mine))
      tile.setAttribute('aria-disabled', String(gone))
      tile.setAttribute('aria-label', avatarLabel(key) + (gone ? ', already taken' : ''))
    }
    ed.whoButtons.forEach((button, i) => {
      const on = Boolean(view && view.you && view.you.little) === Boolean(i)
      button.className = 'setting-seg-btn' + (on ? ' is-on' : '')
      button.setAttribute('aria-pressed', String(on))
    })
    ed.errorEl.textContent = state.nameError || ''
    ed.errorEl.hidden = !state.nameError
    return ed.wrap
  }

  // Your name and animal. In a house that wrote its people down it's whose phone this is instead.
  function fillNameSlot(slot, view) {
    const { you, people } = view
    const isSomebodys = Boolean(you.remote || (you.person && you.person[0] === 'h'))
    const key = JSON.stringify([you.person, you.remote, you.name, people ? 1 : 0])
    const isOpen = !isSomebodys && mountedNameEditor && mountedNameEditor.wrap.parentNode === slot
    if (!isSomebodys) syncNameEditor(view)
    if (slot.dataset.key === key && (isSomebodys || isOpen)) return
    slot.dataset.key = key
    const whose = who && who.whoseRow(view)
    slot.replaceChildren(...(whose ? [whose] : []), ...(isSomebodys ? [] : [mountedNameEditor.wrap]))
  }

  function ensurePersistentShell(screenName) {
    if (mountedShell && mountedShell.screen === screenName && rootEl.contains(mountedShell.dynamicSlot)) {
      return mountedShell
    }
    clearNode(rootEl)
    const dynamicSlot = el('div', 'screen-dynamic')
    const nameSlot = el('div', 'secondary-stack name-editor-slot')
    rootEl.appendChild(dynamicSlot)
    rootEl.appendChild(nameSlot)
    const dockSlot = el('div', 'dock-slot') // Last on the page, so the whole list ends above it.
    rootEl.appendChild(dockSlot)
    mountedShell = { screen: screenName, dynamicSlot, nameSlot, dockSlot }
    return mountedShell
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag)
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v))
      }
    }
    return node
  }

  function makeFallbackGameSvg(gameId, className) {
    const svg = svgEl('svg', { viewBox: '0 0 256 256', 'aria-hidden': 'true' })
    if (className) svg.setAttribute('class', className)
    const g = svgEl('g', { stroke: '#1A2332', 'stroke-width': '10', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    if (gameId === 'match') {
      const g1 = svgEl('g', { transform: 'rotate(-11 96 120)' })
      g1.appendChild(svgEl('rect', { x: '30', y: '42', width: '122', height: '148', rx: '22', fill: '#FFF6E5' }))
      g1.appendChild(svgEl('polygon', { points: '91,78 101,102 127,104 107,121 113,146 91,132 69,146 75,121 55,104 81,102', fill: '#FFD13B', 'stroke-width': '8' }))
      g.appendChild(g1)
      const g2 = svgEl('g', { transform: 'rotate(9 162 138)' })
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
      const pen = svgEl('g', { transform: 'rotate(38 184 108)' })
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

  function makeGameIconNode(game, className = 'wall-tile-icon') {
    const iconUrl = safeIconSrc(game.icon) // None for the two older games.
    if (!iconUrl) return makeFallbackGameSvg(game.id, className)
    const wrap = el('span', 'wall-icon-host')
    const img = document.createElement('img')
    img.className = className
    img.src = iconUrl
    img.alt = ''
    img.draggable = false
    img.addEventListener('error', () => {
      if (img.parentNode === wrap) {
        wrap.replaceChild(makeFallbackGameSvg(game.id, className), img)
      }
    })
    wrap.appendChild(img)
    return wrap
  }

  // The moving drawing: the pictures the server names, or for the two older games one drawn here.
  function makeHowToDrawing(gameId, pictures) {
    const stage = el('div', 'howto-stage howto-svg')
    stage.setAttribute('aria-hidden', 'true')
    stage.setAttribute('data-howto-game', gameId || '')
    const spriteImg = (src, cls) => {
      const img = document.createElement('img')
      img.className = cls
      img.src = src
      img.alt = ''
      img.draggable = false
      return img
    }

    if (gameId === 'match') {
      const pair = el('div', 'howto-scene')
      const c1 = el('div', 'howto-match-card howto-move-bob')
      c1.appendChild(spriteImg('/art/chicken.svg', 'howto-sprite-lg'))
      const c2 = el('div', 'howto-match-card is-accent howto-move-bob is-later')
      c2.appendChild(spriteImg('/art/chicken.svg', 'howto-sprite-lg'))
      c2.appendChild(el('span', 'howto-badge-check', '\u2713'))
      pair.append(c1, c2)
      stage.appendChild(pair)
    } else if (gameId === 'draw') {
      const dScene = el('div', 'howto-scene')
      const pad = el('div', 'howto-draw-pad')
      pad.appendChild(makeFallbackGameSvg('draw', 'howto-hero-icon howto-move-bob'))
      const chip = el('div', 'howto-prompt-chip howto-move-bob is-later')
      chip.appendChild(spriteImg('/art/crab.svg', 'howto-sprite-sm'))
      dScene.append(pad, chip)
      stage.appendChild(dScene)
    } else {
      const scene = el('div', 'howto-pictures')
      for (const { src, size, x, y, move, later } of pictures || []) {
        if (!safePictureSrc(src)) continue
        const place = el('div', 'howto-picture')
        place.style.width = place.style.height = size + '%'
        place.style.left = (x - size / 2) + '%'
        place.style.top = (y - size / 2) + '%'
        const img = spriteImg(src, 'howto-move-' + move + (later ? ' is-later' : ''))
        img.addEventListener('error', () => place.remove())
        place.appendChild(img)
        scene.appendChild(place)
      }
      stage.appendChild(scene)
    }
    return stage
  }

  // Choosing, settings and Start go to the server one after the other, so they count in the order of the taps.
  // A tap belongs to the line it was made on. If its turn comes after that line is gone (the phone was locked, the
  // room closed, this phone is in another room), it is forgotten.
  let lastSetup = Promise.resolve()
  function sendSetup(payload) {
    const line = state.connectionId
    const send = () => (fresh && !document.hidden && state.connectionId === line ? sendDo(payload) : { ok: true, forgotten: true })
    lastSetup = lastSetup.then(() => patiently(send))
    return lastSetup
  }

  function setFeedback(text, isError) {
    state.startFeedback = text
    state.startFeedbackError = Boolean(isError)
    syncStartButtons()
  }

  const refusedText = (res, text) => (res.status === 429 ? MESSAGES.rateLimited : text)

  // A tap only shows that it was felt. What is chosen is what the server's next view says.
  async function requestOpenGame(gameId, stage) {
    if (!fresh) return setFeedback(MESSAGES.oneMoment)
    state.pendingChooseGame = gameId
    setFeedback('')
    const res = await sendSetup({ type: 'open-game', game: gameId, stage })
    if (state.pendingChooseGame === gameId) state.pendingChooseGame = null
    setFeedback(res.ok ? '' : refusedText(res, 'Could not open that game. Try again.'), !res.ok)
  }

  async function requestSetOption(gameId, key, value, stage) {
    if (!fresh) return setFeedback(MESSAGES.oneMoment)
    const mine = { game: gameId, key, value }
    state.pendingOption = mine
    setFeedback('')
    const res = await sendSetup({ type: 'set-option', game: gameId, key, value, stage })
    if (state.pendingOption === mine) state.pendingOption = null
    setFeedback(res.ok ? '' : refusedText(res, 'Could not change setting. Try again.'), !res.ok)
  }

  // Starts the game that was on the button, with the settings the server has for it. No pack goes with it:
  // that would throw away the one chosen on another screen.
  async function requestStart(game, stage) {
    if (!fresh) return setFeedback(MESSAGES.oneMoment)
    if (state.pendingChooseGame && state.pendingChooseGame !== game.id) return // The button is about to change.
    if (!game.ok) return setFeedback(whyNotText(game))
    state.pendingStartStage = stage
    lastStartAt = nowMono()
    setFeedback('')
    const res = await sendSetup({ type: 'start-game', game: game.id, stage, ...(knowsGame(game.id) ? { known: true } : {}) })
    if (res.ok && !res.forgotten) return // Still "Starting…" until the next screen comes.
    if (state.pendingStartStage === stage) state.pendingStartStage = null
    if (res.forgotten) return setFeedback('')
    const text = errorCode(res) === 'too-few-players' ? 'More people are needed.' : 'Could not start right now. Try again.'
    setFeedback(refusedText(res, text), true)
  }

  async function requestToggleLittle(targetPlayerId, nextValue) {
    if (!state.view || state.pendingLittleIds.has(targetPlayerId)) return
    // Protection 4: keep server's aria-checked until server returns ok!
    state.pendingLittleIds.add(targetPlayerId)
    state.startFeedback = ''
    state.startFeedbackError = false
    syncActiveWall()
    const res = await sendDo({ type: 'set-little', targetPlayerId, little: nextValue })
    state.pendingLittleIds.delete(targetPlayerId)
    if (!res || !res.ok) {
      state.startFeedback = 'Could not update Little player.'
      state.startFeedbackError = true
    }
    syncActiveWall()
  }

  function ensureCrownWall() {
    if (mountedCrownWall) return mountedCrownWall
    const wrap = el('div', 'crown-wall-shell')

    const filters = el('div', 'phone-filters')
    filters.setAttribute('role', 'group')
    filters.setAttribute('aria-label', 'Which games to show')
    const filterBtns = {}
    for (const { id, label } of GAME_FILTERS) {
      const btn = el('button', 'phone-filter', label)
      btn.type = 'button'
      btn.setAttribute('data-filter', id)
      btn.addEventListener('click', () => {
        state.gameFilter = id
        syncActiveWall()
        btn.scrollIntoView({ block: 'nearest', inline: 'center' }) // It may be half behind the edge.
      })
      filterBtns[id] = btn
      filters.appendChild(btn)
    }
    wrap.appendChild(filters)

    const wallGroups = el('div', 'phone-wall-groups')
    wrap.appendChild(wallGroups)

    const secondary = el('div', 'secondary-stack')

    // The settings live in a sheet, opened from the bar.
    const settingsPanel = el('div', 'settings-panel')

    // Players disclosure (a tap on one: let them choose, Little player, Remove)
    const playersWrap = el('div', 'disclosure-group')
    const playersToggle = el('button', 'disclosure-btn')
    playersToggle.type = 'button'
    const playersToggleLabel = el('span', '', 'Players')
    const playersToggleIcon = el('span', '', '+')
    playersToggle.appendChild(playersToggleLabel)
    playersToggle.appendChild(playersToggleIcon)
    const playersPanel = el('div', 'disclosure-panel')
    playersPanel.hidden = true
    playersToggle.addEventListener('click', () => {
      state.playersOpen = !state.playersOpen
      syncActiveWall()
    })
    playersWrap.appendChild(playersToggle)
    playersWrap.appendChild(playersPanel)
    secondary.appendChild(playersWrap)

    wrap.appendChild(secondary)

    // Start stays in view however long the wall is. Its line keeps its height, so nothing jumps under a finger.
    const dock = el('div', 'start-dock')
    const statusLine = el('div', 'start-status', '')
    statusLine.setAttribute('role', 'status')
    const dockRow = el('div', 'start-dock-row')
    const heroBtn = el('button', 'kids-hero-btn')
    heroBtn.type = 'button'
    const artWrap = el('span', 'kids-hero-art')
    const heroLabel = el('span', 'kids-hero-label', '')
    const playIcon = el('span', 'kids-hero-play')
    playIcon.appendChild(makePlayTriangleSvg())
    heroBtn.append(artWrap, heroLabel, playIcon)
    heroBtn.addEventListener('click', () => {
      if (!state.pendingChooseGame) requestOpenGame(mountedCrownWall.game.id, mountedCrownWall.stage) // Or the button is about to change.
    })

    const settingsDockBtn = el('button', 'dock-settings-btn')
    settingsDockBtn.type = 'button'
    settingsDockBtn.setAttribute('aria-haspopup', 'dialog')
    settingsDockBtn.hidden = true
    settingsDockBtn.append(makeSettingsSvg(), el('span', 'dock-settings-word', 'Settings'))
    settingsDockBtn.addEventListener('click', () => openSettings(settingsDockBtn))

    dockRow.append(heroBtn, settingsDockBtn)
    dock.append(statusLine, dockRow)

    mountedCrownWall = {
      wrap,
      dock,
      heroBtn,
      settingsDockBtn,
      artWrap,
      heroLabel,
      lastHeroIconKey: '',
      statusLine,
      filterBtns,
      wallGroups,
      sectionNodes: [],
      tileNodes: {},
      lastGamesSig: '',
      secondary,
      settingsPanel,
      settingsTitle: null,
      settingsStatus: null,
      settingNodes: {},
      lastOptionsSig: '',
      playersWrap,
      playersToggle,
      playersToggleLabel,
      playersToggleIcon,
      playersPanel,
      playerRowNodes: {},
    }
    return mountedCrownWall
  }

  function syncActiveWall() {
    if (!mountedCrownWall || !state.view) return
    const view = state.view
    const you = view.you || {}
    if (!you.isHost) return
    const wall = mountedCrownWall
    const setup = readSetup(view)
    const chosenGame = setup.chosen
    if (setup.games.length === 0) return // A game is on.
    if (houseCamera) houseCamera.row(wall.wrap)

    const players = view.players || []
    const here = playersHere(view)

    // What the button says is what it starts.
    wall.stage = view.stageNumber
    wall.game = chosenGame
    wall.heroBtn.disabled = !(chosenGame.ok || chosenGame.why === 'players') || !fresh
    const heroText = fresh ? 'Play ' + chosenGame.title : MESSAGES.oneMoment
    if (wall.heroLabel.textContent !== heroText) wall.heroLabel.textContent = heroText
    wall.heroBtn.setAttribute('aria-label', heroText)

    const heroIconKey = chosenGame.id + ':' + (chosenGame.icon || '')
    if (wall.lastHeroIconKey !== heroIconKey) {
      wall.lastHeroIconKey = heroIconKey
      clearNode(wall.artWrap)
      wall.artWrap.appendChild(makeGameIconNode(chosenGame, 'kids-hero-icon'))
    }

    // Reserved status line (UI-07)
    let statusText = ''
    let isErr = false
    if (state.startFeedback) {
      statusText = state.startFeedback
      isErr = state.startFeedbackError
    } else if (!chosenGame.ok) {
      statusText = (state.justIn ? MESSAGES.justIn + ' ' : '') + howToFix(chosenGame, here)
    } else if (state.justIn) {
      statusText = MESSAGES.justIn
    } else if (state.pendingChooseGame && state.pendingChooseGame !== chosenGame.id) {
      statusText = 'Updating choice\u2026'
    }
    wall.statusLine.textContent = statusText
    if (wall.settingsStatus) wall.settingsStatus.textContent = isErr ? statusText : ''
    wall.statusLine.className = 'start-status' + (isErr ? ' is-error' : '') + (statusText ? ' has-text' : '')

    // The wall of pictures — built once per game list, updated IN PLACE on every view!
    const sections = sectionsOf(setup.games)
    const gamesSig = sections.map(part => part.uses + ':' + part.games.map(x => x.id).join(',')).join('|')
    if (wall.lastGamesSig !== gamesSig) {
      wall.lastGamesSig = gamesSig
      clearNode(wall.wallGroups)
      wall.tileNodes = {}
      wall.sectionNodes = []
      for (const part of sections) {
        const sec = el('section', 'phone-wall-group')
        sec.setAttribute('data-uses', part.uses)
        const heading = el('h2', 'phone-wall-group-label')
        heading.append(...(part.uses === 'again' ? [] : [makeUsesSvg(part.uses, 'uses-icon')]), el('span', '', part.heading))
        sec.appendChild(heading)
        const grid = el('div', 'phone-wall-grid')
        for (const gm of part.games) {
          const tile = el('button', 'phone-wall-tile')
          tile.type = 'button'
          tile.setAttribute('data-game-id', gm.id)
          const iconWrap = el('span', 'phone-wall-icon-wrap')
          iconWrap.appendChild(makeGameIconNode(gm, 'phone-wall-icon'))
          const badge = el('span', 'phone-wall-badge', '\u2713')
          badge.setAttribute('aria-hidden', 'true')
          badge.hidden = true
          iconWrap.appendChild(badge)
          tile.appendChild(iconWrap)
          const titleEl = el('span', 'phone-wall-title', gm.title)
          const goalEl = el('span', 'phone-wall-goal', gm.goal || '')
          const playsEl = el('span', 'phone-wall-plays', '')
          const reasonEl = el('span', 'phone-wall-reason', '')
          tile.append(titleEl, goalEl, playsEl, reasonEl, makeUsesSvg(gm.uses, 'uses-icon phone-wall-uses'))

          tile.addEventListener('click', () => {
            const game = readSetup(state.view).games.find(one => one.id === gm.id)
            if (game && !game.ok && game.why !== 'players') return openWhyNot(tile, game) // Who's missing stands on the next screen.
            requestOpenGame(gm.id, wall.stage)
          })

          grid.appendChild(tile)
          wall.tileNodes[gm.id] = { btn: tile, badge, titleEl, playsEl, reasonEl }
        }
        sec.appendChild(grid)
        wall.wallGroups.appendChild(sec)
        wall.sectionNodes.push({ sec, games: part.games })
      }
    }

    const { filters, current } = filtersOf(setup.games, state.gameFilter)
    const focused = document.activeElement
    for (const { id } of GAME_FILTERS) {
      wall.filterBtns[id].hidden = !filters.some(filter => filter.id === id)
      wall.filterBtns[id].setAttribute('aria-pressed', id === current.id ? 'true' : 'false')
      if (wall.filterBtns[id].hidden && wall.filterBtns[id] === focused) wall.filterBtns.all.focus()
    }
    for (const { sec, games } of wall.sectionNodes) sec.hidden = !games.some(current.has)

    for (const gm of setup.games) {
      const ref = wall.tileNodes[gm.id]
      if (!ref) continue
      ref.btn.hidden = !current.has(gm)
      const isChosen = chosenGame.id === gm.id
      const isPending = state.pendingChooseGame === gm.id && !isChosen
      const cls = 'phone-wall-tile' +
        (isChosen ? ' is-chosen' : '') +
        (!gm.ok ? ' is-unavailable' : '') +
        (isPending ? ' is-pending' : '')
      if (ref.btn.className !== cls) ref.btn.className = cls
      ref.btn.setAttribute('aria-pressed', isChosen ? 'true' : 'false')
      ref.badge.hidden = !isChosen
      if (ref.titleEl.textContent !== gm.title) ref.titleEl.textContent = gm.title
      const reason = whyNotText(gm, here)
      if (ref.playsEl.textContent !== gm.plays) ref.playsEl.textContent = gm.plays
      // Too few players: how many play, in grey, says it. Whoever only hears it is told both.
      const missing = gm.why === 'photos' || gm.why === 'words' ? reason : ''
      if (ref.reasonEl.textContent !== missing) ref.reasonEl.textContent = missing
      ref.reasonEl.hidden = !missing
      ref.btn.setAttribute('aria-label', [gm.title, isChosen && 'chosen', gm.goal, GAME_USES[gm.uses].spoken, gm.plays, reason].filter(Boolean).join(', '))
    }

    // Settings (at most 3 rows; the button is hidden when there are none)
    const hasOptions = setup.options.length > 0
    wall.settingsDockBtn.hidden = !hasOptions
    if (hasOptions) {
      if (wall.settingsTitle) wall.settingsTitle.textContent = chosenGame.title
      const optSig = chosenGame.id + '|' + setup.options.map(r => r.key + ':' + r.values.map(v => v.value).join(',')).join('|')
      if (wall.lastOptionsSig !== optSig) {
        wall.lastOptionsSig = optSig
        clearNode(wall.settingsPanel)
        wall.settingNodes = {}
        for (const row of setup.options) {
          const card = el('div', 'setting-row-card')
          card.appendChild(el('span', 'setting-row-label', row.label))
          const seg = el('div', 'setting-seg')
          wall.settingNodes[row.key] = {}
          for (const item of row.values) {
            const btn = el('button', 'setting-seg-btn', item.label)
            btn.type = 'button'
            btn.addEventListener('click', () => {
              requestSetOption(chosenGame.id, row.key, item.value, wall.stage)
            })
            seg.appendChild(btn)
            wall.settingNodes[row.key][item.value] = btn
          }
          card.appendChild(seg)
          wall.settingsPanel.appendChild(card)
        }
      }
      for (const row of setup.options) {
        const mapBtns = wall.settingNodes[row.key] || {}
        for (const item of row.values) {
          const btn = mapBtns[item.value]
          if (!btn) continue
          const isOn = row.value === item.value
          const isPending = Boolean(
            state.pendingOption &&
            state.pendingOption.game === chosenGame.id &&
            state.pendingOption.key === row.key &&
            state.pendingOption.value === item.value &&
            !isOn,
          )
          btn.className = 'setting-seg-btn' + (isOn ? ' is-on' : '') + (isPending ? ' is-pending' : '')
          btn.setAttribute('aria-pressed', isOn ? 'true' : 'false')
        }
      }
    }

    // Players — updated IN PLACE!
    wall.playersWrap.hidden = players.length === 0
    wall.playersToggle.setAttribute('aria-expanded', state.playersOpen ? 'true' : 'false')
    wall.playersToggleIcon.textContent = state.playersOpen ? '\u2212' : '+'
    wall.playersToggleLabel.textContent = 'Players (' + players.filter(p => !p.away).length + ')'
    wall.playersPanel.hidden = !state.playersOpen

    const keepIds = new Set()
    for (const p of players) {
      keepIds.add(p.id)
      const isMe = Boolean(you && p.id === you.id)
      const label = p.name || avatarLabel(p.avatar)
      const isLittle = setup.little.includes(p.id)

      let rowRef = wall.playerRowNodes[p.id]
      if (!rowRef) {
        const row = el('button', 'manage-row')
        row.type = 'button'
        row.setAttribute('aria-haspopup', 'dialog')
        const colorBar = el('span', 'manage-row-color')
        colorBar.setAttribute('aria-hidden', 'true')
        const nameEl = el('span', 'manage-row-name', '')
        const star = makeLittleStar()
        const arrow = el('span', 'manage-row-arrow', '\u203a')
        arrow.setAttribute('aria-hidden', 'true')
        const avatarImg = makeArtImg(p.avatar, '')
        row.append(colorBar, avatarImg, nameEl, star, arrow)
        row.addEventListener('click', () => openPlayer(row, p.id))
        rowRef = { row, colorBar, avatarImg, nameEl, star }
        wall.playerRowNodes[p.id] = rowRef
      }
      const pColor = playerColorOf(p)
      rowRef.row.setAttribute('data-color-slot', String(pColor.slot))
      rowRef.colorBar.style.backgroundColor = pColor.hex

      const art = safeArtSrc(p.avatar)
      if (rowRef.avatarImg.getAttribute('src') !== art) rowRef.avatarImg.src = art
      const displayLabel = isMe ? (label + ' (You)') : (p.away ? label + ' (Away)' : label)
      if (rowRef.nameEl.textContent !== displayLabel) rowRef.nameEl.textContent = displayLabel

      rowRef.star.hidden = !isLittle
      if (rowRef.row.parentNode !== wall.playersPanel) {
        wall.playersPanel.appendChild(rowRef.row)
      }
    }
    for (const oldId of Object.keys(wall.playerRowNodes)) {
      if (!keepIds.has(oldId)) {
        wall.playerRowNodes[oldId].row.remove()
        delete wall.playerRowNodes[oldId]
      }
    }
  }

  const playersHere = view => (view.players || []).filter(p => p.connected !== false && p.phone !== false).length

  // What is missing, and what to do about it, for the line above Play.
  function howToFix(game, here) {
    const why = whyNotText(game, here)
    return game.why === 'players' ? why + '. They point their camera at the TV.' : why
  }

  // A game that can't be played yet: a tap says what it needs.
  function openWhyNot(opener, game) {
    const here = playersHere(state.view)
    const photos = game.why === 'photos'
    const words = {
      photos: 'Games only use the photos you choose for them.' + (state.home ? '' : ' Somebody in the family does that in Hafa TV, under Photos.'),
      players: 'They point their camera at the TV, and they’re in.',
      words: 'There are no words for it on this TV yet.',
    }
    openMenu(opener, {
      title: game.title + ': ' + whyNotText(game, here).replace(/^Needs/, 'needs'),
      body: words[game.why],
      items: photos && state.home
        ? [{ text: 'Choose photos for games', more: 'In Photos. Your seat here stays yours.', href: new URL('/photos#games', state.home).href, next: true }] : [],
      closeText: photos && state.home ? 'Not now' : 'OK',
      still: () => choosingNow() && readSetup(state.view).games.some(one => one.id === game.id && !one.ok), // They came in: nothing to say any more.
    })
  }

  const choosingNow = () => Boolean(state.view && state.view.you && state.view.you.isHost && state.view.status !== 'playing')

  function openSettings(opener) {
    const wall = mountedCrownWall
    const card = el('div', 'dialog-card menu-card')
    const title = el('h2', 'dialog-title', 'Settings')
    title.id = 'settings-title'
    card.setAttribute('aria-labelledby', title.id)
    wall.settingsTitle = el('p', 'menu-body', '')
    wall.settingsStatus = el('div', 'start-status is-error', '')
    wall.settingsStatus.setAttribute('role', 'status')
    const done = el('button', 'btn btn-primary', 'Done')
    done.type = 'button'
    card.append(title, wall.settingsTitle, wall.settingsPanel, wall.settingsStatus, done)
    syncActiveWall()
    done.addEventListener('click', () => close())
    const close = openSheet(opener, card, {
      stops: () => [...wall.settingsPanel.querySelectorAll('button'), done],
      still: () => choosingNow() && mountedCrownWall === wall && !wall.settingsDockBtn.hidden,
      focus: done,
      onClose() { wall.settingsTitle = wall.settingsStatus = null },
    })
  }

  function openPlayer(opener, id) {
    const find = () => ((state.view && state.view.players) || []).find(p => p.id === id)
    const player = find()
    if (!player) return
    const label = player.name || avatarLabel(player.avatar)
    const isMe = state.view.you.id === id
    const little = readSetup(state.view).little.includes(id)
    const items = []
    if (!isMe && player.connected && player.phone !== false) {
      items.push({
        text: 'Let ' + label + ' choose',
        more: label + ' picks the games, not you.',
        async onTap() {
          const res = await sendDo({ type: 'let-choose', targetPlayerId: id })
          if (!res.ok) setFeedback('Could not do that. Try again.', true)
        },
      })
    }
    items.push({
      text: little ? 'Not a Little player' : 'Little player \u2605',
      more: little ? 'No more help from the games.' : 'A child. The games help a little.',
      onTap: () => requestToggleLittle(id, !little),
    })
    if (!isMe && player.person) {
      items.push({ text: 'Sits out', more: 'One tap brings them back before the next game.', onTap: () => sendDo({ type: 'person-out', person: player.person }) })
    } else if (!isMe) {
      items.push({
        text: 'Remove',
        more: 'Out of the games.',
        red: true,
        onTap: () => openConfirm('Remove ' + label + '?', 'They can’t come back in until the games are opened again.', 'Remove', () => {
          sendDo({ type: 'remove-player', targetPlayerId: id })
        }, null, () => choosingNow() && Boolean(find())),
      })
    }
    openMenu(opener, {
      title: label + (isMe ? ' (You)' : player.connected ? '' : ' is away'),
      items,
      closeText: 'Close',
      still: () => choosingNow() && Boolean(find()),
    })
  }

  // --- Screen renderers ---
  function renderLoading() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', state.pass ? MESSAGES.entering : 'Connecting\u2026'))
    card.appendChild(el('p', 'screen-copy', 'Finding the game on the TV'))
    rootEl.appendChild(card)
  }

  function renderCodeEntry() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', 'Type the four letters'))
    card.appendChild(el('p', 'screen-copy', 'They’re on the TV. Or point your phone’s camera at it.'))
    if (state.banner) {
      card.appendChild(el('div', state.banner.isError ? 'alert-pill is-error' : 'alert-pill', state.banner.text))
    }
    const form = el('form', 'code-form')
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'code-input'
    input.maxLength = 4
    input.autocomplete = 'off'
    input.autocapitalize = 'characters'
    input.spellcheck = false
    input.placeholder = 'ABCD'
    input.value = state.code
    input.setAttribute('aria-label', 'The four letters on the TV')
    input.addEventListener('input', () => {
      input.value = normalizeCodeInput(input.value)
      state.code = input.value
    })
    const submit = el('button', 'btn btn-primary', 'Join')
    submit.type = 'submit'
    form.appendChild(input)
    form.appendChild(submit)
    form.addEventListener('submit', ev => {
      ev.preventDefault()
      checkRoom(input.value)
    })
    card.appendChild(form)
    const toCamera = houseCamera && houseCamera.link()
    if (toCamera) card.appendChild(toCamera)
    rootEl.appendChild(card)
  }

  function syncAvatarPick() {
    if (!mountedAvatarPick) return
    const ui = mountedAvatarPick
    if (state.banner) {
      ui.alertEl.textContent = state.banner.text
      ui.alertEl.className = state.banner.isError ? 'alert-pill is-error' : 'alert-pill'
      ui.alertEl.hidden = false
    } else {
      ui.alertEl.hidden = true
    }

    const taken = new Set((state.roomInfo && state.roomInfo.takenAvatars) || [])
    for (const [key, item] of Object.entries(ui.tiles)) {
      const isTaken = taken.has(key)
      const name = avatarLabel(key)
      item.btn.className = isTaken ? 'avatar-tile is-taken' : 'avatar-tile'
      item.btn.disabled = isTaken || state.joining
      item.btn.setAttribute('aria-label', isTaken ? name + ', already taken' : name)
      item.badge.hidden = !isTaken
    }
  }

  // Who this phone was last time, if that animal is still free here.
  function whoFromLastTime() {
    const me = remembered('localStorage', 'hafa-me')
    const { avatars = [], takenAvatars = [] } = state.roomInfo || {}
    if (state.somebodyElse || !me || !avatars.includes(me.avatar) || takenAvatars.includes(me.avatar)) return null
    return { avatar: me.avatar, name: typeof me.name === 'string' ? me.name : '', little: me.little === true }
  }

  // One person, big, with what to tap under them.
  function renderJoinCard(title, avatar, buttons) {
    clearNode(rootEl)
    const card = el('section', 'center-card join-card')
    const wrap = el('div', 'hero-animal-wrap')
    wrap.appendChild(makeArtImg(avatar, avatarLabel(avatar)))
    card.append(el('h1', 'screen-title', title), wrap)
    if (state.banner) card.appendChild(el('div', 'alert-pill' + (state.banner.isError ? ' is-error' : ''), state.banner.text))
    for (const { text, more, className, onTap } of buttons) {
      const button = el('button', 'btn ' + className)
      button.type = 'button'
      button.disabled = state.joining
      button.appendChild(el('span', '', text))
      if (more) button.appendChild(el('span', 'btn-more', more))
      button.addEventListener('click', () => onTap())
      card.appendChild(button)
    }
    rootEl.appendChild(card)
  }

  let pickedAt = 0
  // The second half of a double tap on an animal would answer for them.
  const answer = (avatar, little) => () => { if (nowMono() - pickedAt >= DOUBLE_TAP_GUARD_MS) joinWithAvatar(avatar, little) }

  function renderJoin() {
    const { roomInfo } = state
    if (who && roomInfo && roomInfo.noPhone && (roomInfo.pass || roomInfo.full || !state.somebodyElse)) {
      return who.askWho(rootEl, {
        noPhone: roomInfo.noPhone, canPick: !roomInfo.pass, isFull: roomInfo.full, busy: state.joining, note: state.banner && state.banner.text,
        choose(as) {
          if (as) return joinAs(as)
          state.somebodyElse = true
          render()
        },
      })
    }
    const me = whoFromLastTime()
    if (me) {
      return renderJoinCard('Welcome back!', me.avatar, [
        { text: state.joining ? MESSAGES.entering : 'Play as ' + (me.name || avatarLabel(me.avatar)) + (me.little ? ' \u2605' : ''), className: 'btn-primary', onTap: () => joinWithAvatar(me.avatar, me.little, me.name) },
        {
          text: 'I’m somebody else',
          className: 'btn-secondary',
          onTap() {
            state.somebodyElse = true
            state.banner = null
            render()
          },
        },
      ])
    }
    const avatar = state.pickedAvatar
    if (avatar) {
      return renderJoinCard('Who’s playing?', avatar, [
        { text: 'Grown-up', className: 'btn-secondary btn-who', onTap: answer(avatar, false) },
        { text: 'Kid \u2605', more: 'The games help a little.', className: 'btn-secondary btn-who', onTap: answer(avatar, true) },
        {
          text: 'Another animal',
          className: 'btn-quiet',
          onTap() {
            state.pickedAvatar = null
            state.banner = null
            render()
          },
        },
      ])
    }
    renderAvatarPick()
  }

  function renderAvatarPick() {
    const avatars = (state.roomInfo && state.roomInfo.avatars) || Object.keys(AVATAR_NAMES)
    const sig = avatars.join(',')
    if (!mountedAvatarPick || mountedAvatarPick.sig !== sig || !rootEl.contains(mountedAvatarPick.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'avatar-pick-shell')
      shell.appendChild(makeBrandMark())
      const head = el('div', 'avatar-header')
      head.appendChild(el('h1', 'screen-title', 'Pick your animal'))
      shell.appendChild(head)

      const alertEl = el('div', 'alert-pill')
      alertEl.setAttribute('role', 'alert')
      alertEl.hidden = true
      shell.appendChild(alertEl)

      const joinBody = el('div', 'avatar-join-layout')
      const grid = el('div', 'avatar-grid')
      grid.setAttribute('role', 'group')
      grid.setAttribute('aria-label', 'Choose your animal')
      const tiles = {}
      for (const key of avatars) {
        const btn = el('button', 'avatar-tile')
        btn.type = 'button'
        btn.appendChild(makeArtImg(key, ''))
        const badge = el('span', 'avatar-taken-badge', '\u2713')
        badge.hidden = true
        btn.appendChild(badge)
        btn.addEventListener('click', () => {
          if (btn.disabled) return
          state.pickedAvatar = key
          pickedAt = nowMono()
          state.banner = null
          render()
        })
        grid.appendChild(btn)
        tiles[key] = { btn, badge }
      }
      joinBody.appendChild(grid)
      shell.appendChild(joinBody)
      rootEl.appendChild(shell)
      mountedAvatarPick = { sig, shell, alertEl, tiles }
    }
    syncAvatarPick()
  }

  function ensureGuestLobby() {
    if (mountedGuestLobby) return mountedGuestLobby
    const card = el('section', 'center-card guest-lobby-card')
    const chosenBox = el('div', 'guest-chosen-box')
    const iconSlot = el('div', 'guest-chosen-icon')
    const chosenMeta = el('div', 'guest-chosen-meta')
    chosenMeta.appendChild(el('span', 'guest-chosen-eyebrow', 'Chosen game'))
    const chosenTitle = el('h1', 'screen-title guest-chosen-title', '')
    const chosenFacts = el('p', 'guest-chosen-facts', '')
    const chosenStatus = el('p', 'guest-chosen-status', '')
    chosenMeta.appendChild(chosenTitle)
    chosenMeta.appendChild(chosenFacts)
    chosenMeta.appendChild(chosenStatus)
    chosenBox.appendChild(iconSlot)
    chosenBox.appendChild(chosenMeta)
    card.appendChild(chosenBox)

    const whoEl = el('p', 'screen-copy guest-who-changes', '')
    card.appendChild(whoEl)

    const wrap = el('div', 'hero-animal-wrap hero-animal-sm')
    const animalImg = document.createElement('img')
    animalImg.draggable = false
    wrap.appendChild(animalImg)
    card.appendChild(wrap)

    mountedGuestLobby = { card, iconSlot, chosenTitle, chosenFacts, chosenStatus, whoEl, animalImg, lastIconKey: '' }
    return mountedGuestLobby
  }

  function renderLobby(view) {
    const shell = ensurePersistentShell('lobby')
    const you = view.you || {}

    // Persistent player bar + role container so DOM nodes are NOT rebuilt on player joins!
    const roleMode = you.isHost ? 'crown' : 'guest'
    if (shell.roleMode !== roleMode || !shell.barWrap || !shell.dynamicSlot.contains(shell.barWrap)) {
      clearNode(shell.dynamicSlot)
      shell.barWrap = el('div', 'player-bar-slot')
      shell.bodyWrap = el('div', 'lobby-body-slot')
      shell.dynamicSlot.appendChild(shell.barWrap)
      shell.dynamicSlot.appendChild(shell.bodyWrap)
      shell.roleMode = roleMode
      shell.lastBarSig = ''
    }
    const barSig = [you.avatar, you.name || '', you.isHost ? '1' : '0', you.little ? '1' : '0', you.score || 0].join('|')
    if (shell.lastBarSig !== barSig) {
      shell.lastBarSig = barSig
      clearNode(shell.barWrap)
      shell.barWrap.appendChild(buildPlayerBar(view))
    }

    if (you.isHost) {
      const wall = ensureCrownWall()
      if (wall.wrap.parentNode !== shell.bodyWrap) {
        clearNode(shell.bodyWrap)
        shell.bodyWrap.appendChild(wall.wrap)
      }
      if (wall.dock.parentNode !== shell.dockSlot) shell.dockSlot.appendChild(wall.dock)
      syncActiveWall()
    } else {
      clearNode(shell.dockSlot)
      const guest = ensureGuestLobby()
      if (guest.card.parentNode !== shell.bodyWrap) {
        clearNode(shell.bodyWrap)
        shell.bodyWrap.appendChild(guest.card)
      }
      const { chosen: chosenGame, crown } = readSetup(view)
      const iconKey = chosenGame.id + ':' + (chosenGame.icon || '')
      if (guest.lastIconKey !== iconKey) {
        guest.lastIconKey = iconKey
        clearNode(guest.iconSlot)
        guest.iconSlot.appendChild(makeGameIconNode(chosenGame, 'guest-chosen-img'))
        const mark = makeUsesSvg(chosenGame.uses, 'uses-icon')
        mark.removeAttribute('aria-hidden')
        mark.setAttribute('role', 'img')
        mark.setAttribute('aria-label', GAME_USES[chosenGame.uses].spoken)
        clearNode(guest.chosenFacts)
        guest.chosenFacts.append(mark, el('span', '', chosenGame.plays))
      }
      guest.chosenTitle.textContent = chosenGame.title
      const why = whyNotText(chosenGame)
      guest.chosenStatus.textContent = (state.justIn ? MESSAGES.justIn + ' ' : '') + (why ? why + '.' : 'Watch the TV when the game starts.')
      guest.whoEl.textContent = crownLine(crown)
      guest.animalImg.src = safeArtSrc(you.avatar)
      guest.animalImg.alt = avatarLabel(you.avatar)
    }

    fillNameSlot(shell.nameSlot, view)
  }

  async function requestHowToContinue(stage) {
    // The second half of a double tap on Start lands here.
    if (nowMono() - lastStartAt < DOUBLE_TAP_GUARD_MS || nowMono() - screenEnteredAt < 180) return
    await goPastHowTo(stage)
  }

  async function goPastHowTo(stage) {
    if (state.pendingContinueStage === stage) return
    state.pendingContinueStage = stage
    syncHowTo()
    const { game } = state.view
    if (!knowsGame(game)) remember('localStorage', 'hafa-knows', [...knownGames(), game].slice(-50))
    const res = await sendDo({ type: 'continue', stage })
    // The next screen is on its way, unless the server still waits for a phone that is away.
    if (res.ok && res.data.stageNumber !== stage) return
    if (state.pendingContinueStage === stage) state.pendingContinueStage = null
    syncHowTo()
  }

  function syncHowTo() {
    const { view } = state
    if (!mountedHowTo || !view.you) return
    const { okBtn, statusEl } = mountedHowTo
    const isHost = Boolean(view.you.isHost)
    // Started from the TV or the control page, and this phone went past it before: nobody taps "Got it" twice.
    if (isHost && knowsGame(view.game) && !mountedHowTo.wentPast) {
      mountedHowTo.wentPast = true
      goPastHowTo(view.stageNumber)
    }
    const busy = state.pendingContinueStage === view.stageNumber
    mountedHowTo.stage = view.stageNumber
    okBtn.hidden = !isHost
    okBtn.disabled = busy
    okBtn.textContent = busy ? 'Starting\u2026' : 'Got it \u2014 let\u2019s play!'
    if (view.waiting) {
      const missing = (view.players || [])
        .filter(p => p && p.connected === false && !p.away)
        .map(p => p.name || avatarLabel(p.avatar))
      statusEl.textContent = missing.length > 0
        ? 'Waiting for everyone to come back. (' + missing.join(', ') + ')'
        : 'Waiting for everyone to come back.'
    } else statusEl.textContent = isHost ? 'Starts by itself. Ready now? Tap the button.' : 'Starts by itself. Watch the TV.'
  }

  function renderHowTo(view) {
    if (!mountedHowTo || mountedHowTo.gameId !== view.game) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell howto-phone-shell')
      shell.appendChild(buildPlayHead(view))
      shell.appendChild(buildTimerBar())
      const card = el('section', 'center-card howto-phone-card')
      const artWrap = el('div', 'howto-phone-art')
      artWrap.appendChild(makeHowToDrawing(view.game, view.pictures))
      const okBtn = el('button', 'btn btn-primary howto-ok-btn')
      okBtn.type = 'button'
      okBtn.addEventListener('click', () => requestHowToContinue(mountedHowTo.stage))
      const statusEl = el('p', 'screen-copy howto-phone-status')
      card.append(
        el('span', 'howto-phone-eyebrow', 'How to play'),
        artWrap,
        el('h1', 'screen-title', view.title),
        el('p', 'howto-phone-goal', view.goal),
        okBtn,
        statusEl,
      )
      const thumbBtn = view.thumb ? makeThumbButton('chip-btn thumb-open', '') : null
      if (thumbBtn) card.appendChild(thumbBtn)
      shell.appendChild(card)
      rootEl.appendChild(shell)
      mountedHowTo = { gameId: view.game, timerFill: activeTimerFill, okBtn, statusEl, thumbBtn }
      syncThumbWord()
    }
    activeTimerFill = mountedHowTo.timerFill
    syncHowTo()
    setTimerSync(view.timeLeftMs, view.durationMs)
  }

  function renderLateJoiner(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildPlayHead(view))
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    const wrap = el('div', 'hero-animal-wrap')
    const myColor = playerColorOf(view.you)
    wrap.setAttribute('data-color-slot', String(myColor.slot))
    wrap.style.borderColor = myColor.light
    wrap.appendChild(makeArtImg(view.you && view.you.avatar, avatarLabel(view.you && view.you.avatar)))
    card.appendChild(wrap)
    card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.lateJoiner))
    card.appendChild(el('p', 'screen-copy', 'Watch the TV until the next round starts.'))
    if (view.word) {
      card.appendChild(el('div', 'points-pill', view.word))
    }
    if (view.canSkipDrawing) {
      const skipBtn = el('button', 'btn btn-danger', 'Skip')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
          sendDo({ type: 'skip-drawing', stage })
        })
      })
      card.appendChild(skipBtn)
    }
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  // A phone that's nobody's, while the others play on theirs.
  function renderWatching(view) {
    clearNode(rootEl)
    timerSync = null
    rootEl.appendChild(buildPlayHead(view))
    const card = el('section', 'center-card')
    card.append(who.remoteMark('remote-mark is-large'), el('h1', 'screen-title', view.title), el('p', 'screen-copy', 'They play on their phones. This one is the remote.'))
    if (view.you.isHost) {
      for (const [text, onTap] of [['Pause', () => standStill(true)], ['Another game', openGames]]) {
        const button = el('button', 'btn btn-secondary', text)
        button.type = 'button'
        button.addEventListener('click', onTap)
        card.appendChild(button)
      }
    }
    rootEl.appendChild(card)
  }

  function renderMatchGetReady(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildPlayHead(view))
    const card = el('section', 'center-card')
    card.appendChild(el('p', 'play-round-tag', 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions))
    const secs = Math.max(1, Math.ceil((view.timeLeftMs || 3000) / 1000))
    const big = el('div', 'countdown-big', String(secs))
    activeCountdownEl = big
    card.appendChild(big)
    card.appendChild(el('p', 'screen-copy', 'Look at the TV!'))
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 3000)
  }

  function renderChoicesPlay(view, isReveal) {
    const qKey = choicesQuestionKey(view)
    const choices = view.choices || []
    const tagText = view.game === 'draw'
      ? 'Turn ' + view.turnNumber + ' of ' + view.totalTurns
      : 'Picture ' + view.questionNumber + ' of ' + view.totalQuestions

    if (!mountedChoices || mountedChoices.key !== qKey || !rootEl.contains(mountedChoices.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell')

      const head = el('div', 'play-head')
      const me = el('div', 'play-me')
      me.appendChild(makeArtImg(view.you && view.you.avatar, avatarLabel(view.you && view.you.avatar)))
      const scoreEl = el('span', 'play-me-score', '')
      me.appendChild(scoreEl)
      head.appendChild(me)
      const tagEl = el('span', 'play-round-tag', tagText)
      head.appendChild(tagEl)
      shell.appendChild(head)

      const track = buildTimerBar()
      const timerFill = activeTimerFill
      shell.appendChild(track)

      const grid = el('div', 'choice-grid')
      grid.setAttribute('role', 'group')
      grid.setAttribute('aria-label', 'Answer choices')

      const buttons = []
      for (const choice of choices) {
        const idx = choice.index
        const choiceLabel = choice.word || artLabel(choice.key)
        const btn = el('button', 'choice-card')
        btn.type = 'button'
        const item = { btn, idx, choiceLabel, badge: null, blank: Boolean(choice.key) }
        if (choice.key) {
          // Nobody answers with a picture they can't see. One that failed is asked for again.
          const img = makeArtImg(choice.key, '')
          img.addEventListener('load', () => {
            item.blank = false
            btn.removeAttribute('aria-disabled')
          })
          img.addEventListener('error', () => setTimeout(() => {
            if (btn.isConnected) img.src = safeArtSrc(choice.key)
          }, 1000))
          btn.setAttribute('aria-disabled', 'true')
          btn.appendChild(img)
        } else if (choice.word) {
          btn.appendChild(el('span', 'choice-word', choice.word))
        }
        const badge = el('span', 'choice-badge', '✓')
        badge.setAttribute('aria-hidden', 'true')
        badge.hidden = true
        btn.appendChild(badge)

        btn.addEventListener('click', () => {
          if (btn.disabled || item.blank || !state.view) return
          sendDo({ type: 'answer', stage: state.view.stageNumber, choice: idx })
        })
        grid.appendChild(btn)
        item.badge = badge
        buttons.push(item)
      }
      shell.appendChild(grid)

      const footer = el('div', 'play-footer')
      shell.appendChild(footer)
      rootEl.appendChild(shell)
      mountedChoices = { key: qKey, shell, scoreEl, tagEl, timerFill, buttons, footer, footerKey: null }
    }

    // Update buttons, score, timer, and footer in place so taps in flight never drop.
    activeTimerFill = mountedChoices.timerFill
    mountedChoices.scoreEl.textContent = String((view.you && view.you.score) || 0) + ' pts'
    mountedChoices.tagEl.textContent = tagText

    const faded = new Set(view.fadedChoices || [])
    for (const item of mountedChoices.buttons) {
      const idx = item.idx
      const isFaded = !isReveal && faded.has(idx)
      const isSelected = view.selectedChoice === idx
      const isRight = isReveal && view.answerIndex === idx
      const isOtherOnReveal = isReveal && view.answerIndex !== idx

      let cls = 'choice-card'
      if (isRight) cls += ' is-correct'
      else if (isFaded || isOtherOnReveal) cls += ' is-faded'
      else if (isSelected) cls += ' is-selected'

      item.btn.className = cls
      item.btn.disabled = isReveal || Boolean(view.finished) || isFaded
      item.btn.setAttribute('aria-label', isRight ? item.choiceLabel + ', right answer' : item.choiceLabel)

      if (isRight) {
        item.badge.className = 'choice-badge'
        item.badge.hidden = false
      } else if (!isReveal && isSelected && view.finished) {
        item.badge.className = 'choice-badge is-locked'
        item.badge.hidden = false
      } else {
        item.badge.hidden = true
      }
    }

    const footerKey = isReveal
      ? (view.skipped ? 'skip:' + (view.message || 'Skipped') : (view.ownPoints > 0 ? 'pts:' + view.ownPoints : 'none'))
      : (view.canSkipDrawing ? 'can-skip' : 'none')

    if (mountedChoices.footerKey !== footerKey) {
      mountedChoices.footerKey = footerKey
      clearNode(mountedChoices.footer)
      if (isReveal) {
        if (view.skipped) {
          mountedChoices.footer.appendChild(el('span', 'alert-pill', view.message || 'Skipped'))
        } else if (view.ownPoints > 0) {
          mountedChoices.footer.appendChild(el('span', 'points-pill', '+' + view.ownPoints))
        }
      } else if (view.canSkipDrawing) {
        const skipBtn = el('button', 'chip-btn', 'Skip')
        skipBtn.type = 'button'
        skipBtn.addEventListener('click', () => {
          openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
            sendDo({ type: 'skip-drawing', stage })
          })
        })
        mountedChoices.footer.appendChild(skipBtn)
      }
    }

    setTimerSync(view.timeLeftMs, view.durationMs || (isReveal ? 4000 : 30000))
  }

  function renderDrawDrawerReady(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildPlayHead(view))
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    card.appendChild(el('p', 'play-round-tag', 'Your turn to draw!'))
    if (view.prompt && view.prompt.key) {
      const preview = el('div', 'prompt-preview')
      preview.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      card.appendChild(preview)
    }
    card.appendChild(el('h1', 'screen-title', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    const secs = Math.max(1, Math.ceil((view.timeLeftMs || 5000) / 1000))
    const countEl = el('p', 'screen-copy', 'Starting in ')
    const numSpan = el('strong', '', String(secs))
    activeCountdownEl = numSpan
    countEl.appendChild(numSpan)
    countEl.appendChild(document.createTextNode('…'))
    card.appendChild(countEl)
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  function bindCanvasDrawing(canvas) {
    let prevPt = null

    function toCanvasCoord(ev) {
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return [500, 500]
      const x = ((ev.clientX - rect.left) / rect.width) * CANVAS_UNITS
      const y = ((ev.clientY - rect.top) / rect.height) * CANVAS_UNITS
      return [x, y]
    }

    canvas.addEventListener('pointerdown', ev => {
      if (activePointerId !== null) return
      ev.preventDefault()
      activePointerId = ev.pointerId
      try { canvas.setPointerCapture(ev.pointerId) } catch {}
      const [x, y] = toCanvasCoord(ev)
      const pt = batcher.startStroke(state.selectedColor, x, y, nowMono())
      if (pt) {
        state.localStrokeCount += 1
        updateDrawerNotice()
        drawLocalSegment(state.selectedColor, null, pt)
        prevPt = pt
      }
    })

    canvas.addEventListener('pointermove', ev => {
      if (activePointerId !== ev.pointerId) return
      ev.preventDefault()
      const [x, y] = toCanvasCoord(ev)
      const pt = batcher.moveStroke(x, y, nowMono())
      if (pt) {
        drawLocalSegment(state.selectedColor, prevPt, pt)
        prevPt = pt
      }
    })

    function finishPointer(ev) {
      if (activePointerId !== ev.pointerId) return
      ev.preventDefault()
      activePointerId = null
      prevPt = null
      batcher.endStroke()
    }

    canvas.addEventListener('pointerup', finishPointer)
    canvas.addEventListener('pointercancel', finishPointer)
  }

  function renderDrawDrawerCanvas(view) {
    // Preserve live canvas DOM across draw-watch -> draw-guess state updates!
    if (lastRenderedScreen === 'draw-drawer-canvas' && activeCanvas && document.getElementById('drawer-shell')) {
      activeTimerFill = activeDrawerTimerFill
      updateDrawerNotice()
      setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
      return
    }

    clearNode(rootEl)
    const shell = el('div', 'drawer-shell')
    shell.id = 'drawer-shell'

    const top = el('div', 'drawer-top')
    const promptPill = el('div', 'drawer-prompt-pill')
    if (view.prompt && view.prompt.key) {
      const thumb = el('div', 'drawer-prompt-thumb')
      thumb.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      promptPill.appendChild(thumb)
    }
    promptPill.appendChild(el('span', 'drawer-prompt-label', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    top.appendChild(promptPill)
    top.appendChild(el('span', 'play-round-tag', 'Draw on TV'))
    shell.appendChild(top)

    shell.appendChild(buildTimerBar())
    activeDrawerTimerFill = activeTimerFill

    const notice = el('div', 'drawer-notice')
    notice.id = 'drawer-notice'
    notice.setAttribute('role', 'status')
    notice.hidden = true
    shell.appendChild(notice)

    const stage = el('div', 'drawer-stage')
    const wrap = el('div', 'canvas-wrap')
    const canvas = document.createElement('canvas')
    canvas.className = 'draw-canvas'
    canvas.width = 1000
    canvas.height = 1000
    canvas.setAttribute('aria-label', 'Drawing canvas')
    wrap.appendChild(canvas)
    stage.appendChild(wrap)

    activeCanvas = canvas
    activeCanvasCtx = canvas.getContext && canvas.getContext('2d')
    clearLocalCanvas()
    bindCanvasDrawing(canvas)

    const tools = el('div', 'drawer-tools')
    const colorRow = el('div', 'color-row')
    colorRow.setAttribute('role', 'group')
    colorRow.setAttribute('aria-label', 'Drawing colors')

    const swatchButtons = []
    for (let i = 0; i < DRAW_COLORS.length; i++) {
      const sw = el('button', 'color-swatch swatch-' + i)
      sw.type = 'button'
      sw.setAttribute('aria-label', DRAW_COLOR_NAMES[i])
      sw.setAttribute('aria-pressed', state.selectedColor === i ? 'true' : 'false')
      sw.appendChild(el('span', 'color-swatch-mark'))
      sw.addEventListener('click', () => {
        state.selectedColor = i
        for (let j = 0; j < swatchButtons.length; j++) {
          swatchButtons[j].setAttribute('aria-pressed', j === i ? 'true' : 'false')
        }
      })
      swatchButtons.push(sw)
      colorRow.appendChild(sw)
    }
    tools.appendChild(colorRow)

    const clearBtn = el('button', 'clear-btn', 'Clear')
    clearBtn.type = 'button'
    clearBtn.setAttribute('aria-label', 'Clear drawing')
    clearBtn.addEventListener('click', () => {
      batcher.requestClear()
    })
    tools.appendChild(clearBtn)
    stage.appendChild(tools)
    shell.appendChild(stage)

    rootEl.appendChild(shell)
    updateDrawerNotice()
    setTimerSync(view.drawTimeLeftMs, view.drawDurationMs || 60000)
  }

  function renderDrawDrawerReveal(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildPlayHead(view))
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    if (view.skipped) {
      card.appendChild(el('div', 'alert-pill', view.message || 'Skipped'))
    }
    if (view.prompt && view.prompt.key) {
      const preview = el('div', 'prompt-preview')
      preview.appendChild(makeArtImg(view.prompt.key, artLabel(view.prompt.key)))
      card.appendChild(preview)
    }
    card.appendChild(el('h1', 'screen-title', (view.prompt && view.prompt.word) || artLabel(view.prompt && view.prompt.key)))
    if (view.ownPoints > 0) {
      card.appendChild(el('div', 'points-pill', '+' + view.ownPoints))
    }
    card.appendChild(el('p', 'hero-score', String(view.score || 0) + ' pts'))
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 6000)
  }

  function renderDrawGuesserWatch(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildPlayHead(view))
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    if (view.drawer && view.drawer.avatar) {
      const wrap = el('div', 'hero-animal-wrap')
      wrap.appendChild(makeArtImg(view.drawer.avatar, avatarLabel(view.drawer.avatar)))
      card.appendChild(wrap)
    }
    card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.watchTv))
    const dName = view.drawer ? (view.drawer.name || avatarLabel(view.drawer.avatar)) : 'Next player'
    card.appendChild(el('p', 'screen-copy', view.stage === 'ready' ? dName + ' is drawing next' : dName + ' is drawing…'))
    if (view.canSkipDrawing) {
      const skipBtn = el('button', 'btn btn-danger', 'Skip')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        openConfirm('Skip this drawing?', 'No points will be given for this turn.', 'Skip', stage => {
          sendDo({ type: 'skip-drawing', stage })
        })
      })
      card.appendChild(skipBtn)
    }
    rootEl.appendChild(card)
    setTimerSync(view.timeLeftMs, view.durationMs || 5000)
  }

  function renderPanel(view) {
    if (!mountedPanel || !rootEl.contains(mountedPanel.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell')
      const head = el('div', 'play-head')
      const me = el('div', 'play-me')
      me.appendChild(myFace(view.you))
      const scoreEl = el('span', 'play-me-score', '')
      me.appendChild(scoreEl)
      head.appendChild(me)
      const pillEl = el('span', 'play-round-tag', '')
      head.appendChild(pillEl)
      const skipBtn = el('button', 'chip-btn', 'Skip')
      skipBtn.type = 'button'
      skipBtn.addEventListener('click', () => {
        const more = state.view && state.view.you.score === null ? 'It won\'t count for anyone.' : 'No points will be given for it.'
        openConfirm('Skip this round?', more, 'Skip', stage => sendDo({ type: 'skip', stage }))
      })
      const buttons = el('div', 'play-head-buttons')
      buttons.appendChild(skipBtn)
      head.appendChild(buttons)
      shell.appendChild(head)
      const track = buildTimerBar()
      shell.appendChild(track)
      const slot = el('div', 'panel-slot')
      shell.appendChild(slot)
      rootEl.appendChild(shell)
      mountedPanel = { shell, scoreEl, pillEl, skipBtn, track, timerFill: activeTimerFill, slot, waiting: null }
    }
    const { scoreEl, pillEl, skipBtn, track, timerFill, slot } = mountedPanel
    const panel = view.panel || {}
    activeTimerFill = timerFill
    scoreEl.textContent = view.you.score === null ? '' : String(view.you.score || 0) + ' pts'
    pillEl.textContent = panel.pill || view.title
    skipBtn.hidden = !view.canSkip
    track.hidden = !panel.durationMs
    setTimerSync(view.timeLeftMs, panel.durationMs)

    if (view.panel) {
      if (mountedPanel.waiting) mountedPanel.waiting.remove()
      mountedPanel.waiting = null
      panelHost.show(slot, view.game, root.HafaPanels.panelView(view))
    } else if (!mountedPanel.waiting) {
      panelHost.hide()
      const card = el('section', 'center-card')
      card.appendChild(el('h1', 'screen-title', MESSAGES.lateJoiner))
      card.appendChild(el('p', 'screen-copy', 'Watch the TV until the next round starts.'))
      slot.appendChild(card)
      mountedPanel.waiting = card
    }
  }

  function ensurePhoneResults(shell) {
    if (mountedPhoneResults && shell.dynamicSlot.contains(mountedPhoneResults.wrap)) return mountedPhoneResults
    clearNode(shell.dynamicSlot)
    const wrap = el('div', 'phone-results-shell')
    const barWrap = el('div', 'player-bar-slot')
    wrap.appendChild(barWrap)

    const card = el('section', 'center-card results-phone-card')
    const winnerAvatars = el('div', 'results-winner-avatars-phone')
    const winnerTitle = el('h1', 'screen-title', '')
    const winnerReason = el('p', 'results-phone-reason', '')
    const ownLine = el('div', 'results-own-pill', '')
    const winnerCallout = el('div', 'results-winner-callout')
    winnerCallout.hidden = true
    const winnerCalloutAvatars = el('div', 'results-winner-callout-avatars')
    const winnerCalloutText = el('p', 'results-phone-reason results-winner-callout-text', '')
    winnerCallout.append(winnerCalloutAvatars, winnerCalloutText)
    const endBanner = el('div', 'alert-pill', '')
    endBanner.hidden = true

    card.appendChild(winnerAvatars)
    card.appendChild(winnerTitle)
    card.appendChild(winnerReason)
    card.appendChild(ownLine)
    card.appendChild(winnerCallout)
    card.appendChild(endBanner)

    const standingsList = el('div', 'mini-standings')
    card.appendChild(standingsList)

    // Guest summary: chosen next game & who can change it
    const guestFooter = el('div', 'results-guest-footer')
    const guestNextEl = el('p', 'screen-copy results-guest-next', '')
    const guestWhoEl = el('p', 'screen-copy guest-who-changes', '')
    guestFooter.appendChild(guestNextEl)
    guestFooter.appendChild(guestWhoEl)
    card.appendChild(guestFooter)

    wrap.appendChild(card)

    const wallSlot = el('div', 'results-wall-slot')
    wallSlot.hidden = true
    wrap.appendChild(wallSlot)

    // For the crown player, always in view: Play again, and Another game, which opens the wall in its place.
    const crownDock = el('div', 'start-dock')
    const replayStatus = el('div', 'start-status', '')
    replayStatus.setAttribute('role', 'status')
    const replayBtn = el('button', 'kids-hero-btn kids-hero-btn-replay')
    replayBtn.type = 'button'
    const iconWrap = el('span', 'kids-hero-play')
    iconWrap.appendChild(makeReplayArrowSvg())
    const replayLabel = el('span', 'kids-hero-label', 'Play again')
    replayBtn.append(iconWrap, replayLabel)
    replayBtn.addEventListener('click', () => {
      if (nowMono() - screenEnteredAt < RESULTS_GUARD_MS) return
      if (!mountedPhoneResults.game) return
      requestStart(mountedPhoneResults.game, mountedPhoneResults.stage)
    })
    const anotherBtn = el('button', 'btn btn-secondary results-another-btn', 'Another game')
    anotherBtn.type = 'button'
    anotherBtn.addEventListener('click', () => {
      sendSetup({ type: 'another-game', stage: state.view.stageNumber }) // The TV shows the games as well.
      state.resultsChoosingOpen = true
      syncPhoneResults(state.view)
      mountedCrownWall.wallGroups.scrollIntoView({ block: 'start' }) // It opens below the screen.
      wallSlot.querySelector('.is-chosen')?.focus({ preventScroll: true })
    })
    const row = el('div', 'results-dock-row')
    const photosBtn = el('button', 'btn btn-secondary results-photos-btn', 'Back to photos')
    photosBtn.type = 'button'
    photosBtn.addEventListener('click', () => { if (nowMono() - screenEnteredAt >= RESULTS_GUARD_MS) askPhotos() })
    row.append(replayBtn, anotherBtn, photosBtn)
    crownDock.append(replayStatus, row)
    clearNode(shell.dockSlot)
    shell.dockSlot.appendChild(crownDock)

    shell.dynamicSlot.appendChild(wrap)
    mountedPhoneResults = {
      wrap,
      barWrap,
      lastBarSig: '',
      winnerAvatars,
      winnerTitle,
      winnerReason,
      ownLine,
      winnerCallout,
      winnerCalloutAvatars,
      winnerCalloutText,
      endBanner,
      standingsList,
      crownDock,
      replayBtn,
      replayLabel,
      replayStatus,
      guestFooter,
      guestNextEl,
      guestWhoEl,
      wallSlot,
    }
    return mountedPhoneResults
  }

  function syncPhoneResults(view) {
    if (!mountedPhoneResults || !view) return
    const ui = mountedPhoneResults
    const you = view.you || {}
    const setup = readSetup(view)

    const barSig = [you.avatar, you.name || '', you.isHost ? '1' : '0', you.little ? '1' : '0', you.score === null ? 'null' : String(you.score || 0), view.status].join('|')
    if (ui.lastBarSig !== barSig) {
      ui.lastBarSig = barSig
      clearNode(ui.barWrap)
      ui.barWrap.appendChild(buildPlayerBar(view))
    }

    const win = resultsWinnerLine(view)
    const showSeparateWinnerCallout = Boolean(view.score !== null && !win.youWon && win.winners.length > 0 && win.reason)
    clearNode(ui.winnerAvatars)
    clearNode(ui.winnerCalloutAvatars)
    if (showSeparateWinnerCallout) {
      // Non-winner: keep your own animal/place at top and attribute the winner's highlight clearly beside their animal.
      if (you.avatar) {
        const ownWrap = el('div', 'hero-animal-wrap hero-animal-sm')
        const ownColor = playerColorOf(you)
        ownWrap.setAttribute('data-color-slot', String(ownColor.slot))
        ownWrap.style.borderColor = ownColor.light
        ownWrap.appendChild(makeArtImg(you.avatar, avatarLabel(you.avatar)))
        ui.winnerAvatars.appendChild(ownWrap)
      }
      ui.winnerTitle.textContent = 'Results'
      ui.winnerTitle.hidden = false
      ui.winnerReason.textContent = ''
      ui.winnerReason.hidden = true
      for (const w of win.winners.slice(0, 4)) {
        const img = makeArtImg(w.avatar, avatarLabel(w.avatar))
        img.className = 'results-callout-avatar'
        ui.winnerCalloutAvatars.appendChild(img)
      }
      ui.winnerCalloutText.textContent = win.reason
      ui.winnerCallout.hidden = false
    } else {
      for (const w of win.winners.slice(0, 4)) {
        const wrap = el('div', 'hero-animal-wrap hero-animal-sm')
        const wColor = playerColorOf(w)
        wrap.setAttribute('data-color-slot', String(wColor.slot))
        wrap.style.borderColor = wColor.light
        wrap.appendChild(makeArtImg(w.avatar, avatarLabel(w.avatar)))
        ui.winnerAvatars.appendChild(wrap)
      }
      ui.winnerTitle.textContent = win.title
      ui.winnerTitle.hidden = false
      ui.winnerReason.textContent = win.reason
      ui.winnerReason.hidden = !win.reason
      ui.winnerCalloutText.textContent = ''
      ui.winnerCallout.hidden = true
    }

    // A game without points sends null for every score. Then this player's note stands here.
    const own = (view.standings || []).find(entry => entry.id === you.id)
    clearNode(ui.ownLine)
    const about = playedFor(view)
    if (about === 'rounds') ui.ownLine.hidden = true
    else if (about === 'nothing' && you.remote) ui.ownLine.hidden = true
    else if (about === 'nothing') {
      ui.ownLine.appendChild(el('span', '', 'You’re in for the next game.'))
      ui.ownLine.hidden = false
    } else if (view.score === null) {
      if (own && own.note) {
        ui.ownLine.appendChild(el('span', 'hero-score', own.note))
        ui.ownLine.hidden = false
      } else {
        ui.ownLine.hidden = true
      }
    } else {
      ui.ownLine.appendChild(el('span', 'results-own-prefix', 'You:'))
      if (view.ownPlace) {
        ui.ownLine.appendChild(el('span', 'hero-place', '#' + view.ownPlace))
        ui.ownLine.appendChild(el('span', 'results-own-sep', '\u00b7'))
      }
      ui.ownLine.appendChild(el('span', 'hero-score', String(view.score || you.score || 0) + ' pts'))
      ui.ownLine.hidden = false
    }

    ui.endBanner.textContent = view.endMessage || ''
    ui.endBanner.hidden = !view.endMessage

    clearNode(ui.standingsList)
    if (!view.againstComputer && Array.isArray(view.standings)) {
      for (const entry of view.standings) {
        const entryColor = playerColorOf(entry)
        const row = el('div', entry.id === you.id ? 'mini-standing-row is-me' : 'mini-standing-row')
        row.setAttribute('data-color-slot', String(entryColor.slot))
        const colorBar = el('span', 'mini-standing-color')
        colorBar.setAttribute('aria-hidden', 'true')
        colorBar.style.backgroundColor = entryColor.hex
        row.appendChild(colorBar)
        if (entry.score !== null) {
          row.appendChild(el('span', 'mini-standing-place', entry.place ? '#' + entry.place : ''))
        }
        row.appendChild(makeArtImg(entry.avatar, avatarLabel(entry.avatar)))
        const who = el('div', 'mini-standing-who')
        who.appendChild(el('div', 'mini-standing-name', entry.name || avatarLabel(entry.avatar)))
        if (entry.note) who.appendChild(el('div', 'mini-standing-note', entry.note))
        row.appendChild(who)
        if (entry.score !== null) {
          row.appendChild(el('span', 'mini-standing-score', String(entry.score || 0)))
        }
        ui.standingsList.appendChild(row)
      }
    }

    ui.crownDock.hidden = !you.isHost || state.resultsChoosingOpen // One big button at a time.
    ui.guestFooter.hidden = Boolean(you.isHost)

    if (you.isHost) {
      const playedGame = setup.games.find(g => g.id === view.game) || null
      const startingNow = state.pendingStartStage === view.stageNumber
      const settling = (nowMono() - screenEnteredAt) < RESULTS_GUARD_MS
      ui.stage = view.stageNumber
      ui.game = playedGame
      ui.replayBtn.disabled = !playedGame || !playedGame.ok || startingNow || settling || !fresh
      ui.replayLabel.textContent = startingNow ? 'Starting\u2026' : fresh ? 'Play again' : MESSAGES.oneMoment
      let rStatus = ''
      let rErr = false
      if (state.startFeedback) {
        rStatus = state.startFeedback
        rErr = state.startFeedbackError
      } else if (playedGame && !playedGame.ok) {
        rStatus = howToFix(playedGame, playersHere(view))
      }
      ui.replayStatus.textContent = rStatus
      ui.replayStatus.className = 'start-status' + (rErr ? ' is-error' : '') + (rStatus ? ' has-text' : '')

      ui.wallSlot.hidden = !state.resultsChoosingOpen
      if (state.resultsChoosingOpen) {
        const wall = ensureCrownWall()
        if (wall.wrap.parentNode !== ui.wallSlot) {
          clearNode(ui.wallSlot)
          ui.wallSlot.appendChild(wall.wrap)
        }
        if (wall.dock.parentNode !== mountedShell.dockSlot) mountedShell.dockSlot.appendChild(wall.dock)
        syncActiveWall()
      }
    } else {
      ui.wallSlot.hidden = true
      if (mountedCrownWall) mountedCrownWall.dock.remove()
      ui.guestNextEl.textContent = 'Next game: ' + setup.chosen.title
      ui.guestWhoEl.textContent = crownLine(setup.crown)
    }
  }

  function renderResults(view) {
    const shell = ensurePersistentShell('results')
    ensurePhoneResults(shell)
    syncPhoneResults(view)

    fillNameSlot(shell.nameSlot, view)
  }

  function renderTerminal(kind) {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    if (kind === 'full') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.full))
      const retry = el('button', 'btn btn-primary', 'Check again')
      retry.type = 'button'
      retry.addEventListener('click', () => {
        state.terminal = null
        state.roomInfo = null
        bootstrap()
      })
      card.appendChild(retry)
    } else if (kind === 'removed') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.removed))
      card.appendChild(el('p', 'screen-copy', 'You can join again the next time the games are opened.'))
    } else if (kind === 'replaced') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.replaced))
      const playHere = el('button', 'btn btn-primary', 'Play here')
      playHere.type = 'button'
      playHere.addEventListener('click', () => {
        state.terminal = null
        reconnectAttempt = 0
        openStream()
        render()
      })
      card.appendChild(playHere)
    } else if (kind === 'nothing-open') {
      card.appendChild(el('h1', 'screen-title', MESSAGES.nothingOpen))
      card.appendChild(el('p', 'screen-copy', 'To open one, somebody in the family taps Games in Hafa TV, then Play.'))
      const again = el('button', 'btn btn-primary', 'Check again')
      again.type = 'button'
      again.addEventListener('click', () => {
        if (again.disabled) return
        again.disabled = true
        again.textContent = 'Checking…'
        state.roomInfo = null
        bootstrap()
      })
      card.appendChild(again)
    } else {
      card.appendChild(el('h1', 'screen-title', state.home ? 'The games are over.' : MESSAGES.closed))
      if (state.home) {
        const back = el('a', 'btn btn-primary', 'Back to Games')
        back.href = state.home
        card.appendChild(back)
      }
      const nextBtn = el('button', state.home ? 'btn btn-secondary' : 'btn btn-primary', 'Type the four letters')
      nextBtn.type = 'button'
      nextBtn.addEventListener('click', () => {
        state.terminal = null
        state.roomInfo = null
        state.view = null
        state.banner = null
        state.code = ''
        state.checkedSession = true
        state.fromClosed = true
        try {
          if (typeof history !== 'undefined' && history.replaceState && typeof location !== 'undefined') {
            history.replaceState(null, '', location.pathname)
          }
        } catch {}
        postJson('/api/session', {})
        render()
      })
      card.appendChild(nextBtn)
    }
    rootEl.appendChild(card)
  }

  function isLockedPlayScreen(screen) {
    return (
      screen === 'match-get-ready' ||
      screen === 'match-question' ||
      screen === 'match-reveal' ||
      screen === 'draw-drawer-ready' ||
      screen === 'draw-drawer-canvas' ||
      screen === 'draw-drawer-reveal' ||
      screen === 'draw-guesser-watch' ||
      screen === 'draw-guesser-guess' ||
      screen === 'draw-guesser-reveal' ||
      screen === 'late-joiner' ||
      screen === 'panel'
    )
  }

  function render() {
    const screen = phoneScreenForState(state)
    if (screen !== lastRenderedScreen) {
      const prevScreen = lastRenderedScreen
      screenEnteredAt = nowMono()
      if (resultsGuardTimer) {
        clearTimeout(resultsGuardTimer)
        resultsGuardTimer = null
      }
      state.pendingStartStage = null
      state.pendingContinueStage = null
      state.startFeedback = (prevScreen === 'how-to' && screen === 'lobby' && !readSetup(state.view).chosen.ok) ? 'Too few people were left for that game.' : ''
      state.startFeedbackError = false
      // Back from the screen before a game there are the games again.
      state.resultsChoosingOpen = screen === 'results' && prevScreen === 'before'
      if (screen === 'results') {
        resultsGuardTimer = setTimeout(() => {
          resultsGuardTimer = null
          if (mountedPhoneResults && state.view && lastRenderedScreen === 'results') {
            syncPhoneResults(state.view)
          }
        }, RESULTS_GUARD_MS + 20)
      }
      window.scrollTo(0, 0)
    }
    appEl.setAttribute('data-screen', screen)
    // Not while a game or its how-to is on: a thumb would find it. The browser's own Back works there.
    if (state.home) homeLink.href = state.home
    homeLink.hidden = !state.home || screen === 'loading' || screen === 'how-to' || screen === 'watching' || screen === 'closed' || isLockedPlayScreen(screen)
    moreBtn.hidden = !(screen === 'lobby' || screen === 'before' || screen === 'results' || screen === 'how-to' || screen === 'watching' || isLockedPlayScreen(screen))
    document.body.classList.toggle('playing-locked', isLockedPlayScreen(screen))

    if (sheet && (state.terminal || !sheet.still())) sheet.close()
    if (screen !== 'avatar-pick') {
      mountedAvatarPick = null
    }
    if (screen !== 'how-to') {
      mountedHowTo = null
    }
    if (screen !== 'results') {
      mountedPhoneResults = null
    }
    if (screen !== 'draw-drawer-canvas') {
      activeCanvas = null
      activeCanvasCtx = null
      activePointerId = null
      activeDrawerTimerFill = null
    }
    if (screen !== 'match-question' && screen !== 'match-reveal' &&
        screen !== 'draw-guesser-guess' && screen !== 'draw-guesser-reveal') {
      mountedChoices = null
    }
    if (screen !== 'lobby' && screen !== 'results') {
      mountedShell = null
      mountedCrownWall = null
      mountedGuestLobby = null
    }
    if (screen !== 'panel') {
      mountedPanel = null
      panelHost.hide()
    }
    if (screen !== 'before' && who) who.gone()
    activeTimerFill = null
    activeCountdownEl = null

    if (screen === 'loading') {
      timerSync = null
      renderLoading()
    } else if (screen === 'code-entry') {
      timerSync = null
      renderCodeEntry()
    } else if (screen === 'avatar-pick') {
      timerSync = null
      renderJoin()
    } else if (screen === 'lobby') {
      timerSync = null
      renderLobby(state.view)
    } else if (screen === 'before') {
      timerSync = null
      who.render(rootEl)
    } else if (screen === 'watching') {
      renderWatching(state.view)
    } else if (screen === 'how-to') {
      renderHowTo(state.view)
    } else if (screen === 'late-joiner') {
      renderLateJoiner(state.view)
    } else if (screen === 'match-get-ready') {
      renderMatchGetReady(state.view)
    } else if (screen === 'match-question') {
      renderChoicesPlay(state.view, false)
    } else if (screen === 'match-reveal') {
      renderChoicesPlay(state.view, true)
    } else if (screen === 'draw-drawer-ready') {
      renderDrawDrawerReady(state.view)
    } else if (screen === 'draw-drawer-canvas') {
      renderDrawDrawerCanvas(state.view)
    } else if (screen === 'draw-drawer-reveal') {
      renderDrawDrawerReveal(state.view)
    } else if (screen === 'draw-guesser-watch') {
      renderDrawGuesserWatch(state.view)
    } else if (screen === 'draw-guesser-guess') {
      renderChoicesPlay(state.view, false)
    } else if (screen === 'draw-guesser-reveal') {
      renderChoicesPlay(state.view, true)
    } else if (screen === 'panel') {
      renderPanel(state.view)
    } else if (screen === 'results') {
      timerSync = null
      renderResults(state.view)
    } else {
      timerSync = null
      renderTerminal(screen)
    }

    lastRenderedScreen = screen
    syncWave()
    syncCover()
  }

  document.addEventListener('visibilitychange', () => {
    goHomeSoon()
    if (document.hidden) {
      stopHereTimer()
      stopReconnectTimer()
      releaseWakeLock()
      return
    }
    if (state.terminal) return
    requestWakeLock()
    if (state.view && state.view.status !== 'unjoined') {
      // Section 7: "becomes visible again, opens a new stream"
      reconnectAttempt = 0
      openStream()
    }
  })

  window.addEventListener('online', () => {
    if (document.hidden || state.terminal) return
    if (state.view && state.view.status !== 'unjoined' && !stream) {
      stopReconnectTimer()
      reconnectAttempt = 0
      openStream()
    }
  })

  // Back on this page with the browser's own buttons, just as it was left: its line to the TV was cut.
  window.addEventListener('pageshow', event => {
    if (event.persisted && !state.terminal && state.view && state.view.status !== 'unjoined') openStream()
  })

  window.addEventListener('hashchange', () => {
    const taken = takePass()
    if (taken) {
      if (!state.terminal && state.view && state.view.you) return // In already.
      state.pass = taken.pass
      state.brokenPass = !taken.pass
      state.code = ''
      state.view = null
      state.roomInfo = null
      state.checkedSession = false
      state.terminal = null
      render()
      bootstrap()
      return
    }
    const hashCode = normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : '')
    if (!shouldRestartOnHashChange(state, hashCode)) return
    if (panels.size > 0) return location.reload() // As in checkRoom.
    closeStream()
    stopReconnectTimer()
    stopDrawLoop()
    setReconnecting(false)
    state.terminal = null
    state.roomInfo = null
    state.view = null
    state.banner = null
    state.code = hashCode
    state.nameOpen = false
    state.nameDraft = null
    state.nameError = null
    state.fromClosed = false
    bootstrap()
  })

  render()
  bootstrap()
}(typeof window !== 'undefined' ? window : globalThis))
