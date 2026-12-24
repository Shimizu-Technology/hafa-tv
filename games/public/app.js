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
  const HOWTO_MAX_MS = 15000
  const DOUBLE_TAP_GUARD_MS = 450
  const OLDER_GAMES = ['match', 'draw'] // Drawn by this file. Every other game brings its own panel.
  const SAFE_KEY_RE = /^[a-z0-9][a-z0-9-]*$/
  const SAFE_ICON_RE = /^\/(?:games\/[a-z0-9-]+\/(?:[a-z0-9-]+\/)?|art\/|look\/icons\/)[a-z0-9-]+\.svg$/
  const SVG_NS = 'http://www.w3.org/2000/svg'

  const GAME_GROUPS = Object.freeze([
    Object.freeze({ id: 'little', label: 'Little kids' }),
    Object.freeze({ id: 'everyone', label: 'Everyone' }),
    Object.freeze({ id: 'grown', label: 'Teens and adults' }),
  ])

  const CANONICAL_GROUP_ORDER = Object.freeze({
    little: Object.freeze(['coconut', 'match', 'splash']),
    everyone: Object.freeze(['canoe', 'sumo', 'draw', 'charades', 'photo']),
    grown: Object.freeze(['fake', 'imposter', 'likely', 'year']),
  })

  const GAME_GOALS = Object.freeze({
    match: 'Match the picture on the TV!',
    draw: 'Draw it fast. Guess what it is!',
    splash: 'Paint the most floor!',
    coconut: 'Catch coconuts. Fill the canoe!',
    canoe: 'Steer round the reef. Ride the waves!',
    sumo: 'Bump them off the island!',
    photo: 'Who is it? Tap when you know!',
    year: 'What year was this? Closest wins!',
    fake: 'Make up an answer. Fool everyone!',
    imposter: "One of you doesn't know the word.",
    charades: 'Act it out. No talking!',
    likely: "Who's most likely to\u2026 Point your phone!",
  })

  const GAME_DEFAULT_TITLES = Object.freeze({
    match: 'Picture Match-Up',
    draw: 'Draw and Guess',
    splash: 'Color Splash',
    coconut: 'Coconut Catch',
    canoe: 'Canoe Race',
    sumo: 'Crab Sumo',
    photo: 'Photo Reveal',
    year: 'Guess the Year',
    fake: 'Fake Answer',
    imposter: 'Imposter',
    charades: 'Charades',
    likely: "Who's Most Likely To",
  })

  const MESSAGES = Object.freeze({
    full: 'This game is full. 8 can play.',
    wrongCode: "That code isn't right. Check the TV.",
    avatarTaken: 'Someone just took that one. Pick another.',
    rateLimited: 'Wait a moment, then try again.',
    pageFull: 'The page is full. Clear it to keep drawing.',
    removed: "You're out of this game.",
    closed: 'Game over. Scan the TV to play again.',
    replaced: 'Playing in another tab.',
    stillOnTv: 'Your drawing is still on the TV. Keep going, or tap Clear.',
    waitingForHost: 'Waiting for the crown player',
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

  function gameGoalLine(gameId, view) {
    if (view && typeof view.goal === 'string' && view.goal.length > 0) return view.goal
    if (view && view.howTo && typeof view.howTo.goal === 'string' && view.howTo.goal.length > 0) {
      return view.howTo.goal
    }
    if (gameId && Object.prototype.hasOwnProperty.call(GAME_GOALS, gameId)) {
      return GAME_GOALS[gameId]
    }
    return 'Play together on the TV!'
  }

  function whyNotText(game) {
    if (!game || game.ok) return ''
    if (game.why === 'photos') return 'Needs family photos'
    if (game.why === 'words') return 'Needs words'
    const min = typeof game.min === 'number' ? game.min : 1
    return min === 1 ? 'Needs 1 player' : 'Needs ' + min + ' players'
  }

  function buildV1PhoneOptions(chosen, packs, selectedPackId) {
    const rows = []
    if (chosen === 'match' && Array.isArray(packs) && packs.length > 1) {
      rows.push({
        key: 'pack',
        label: 'Cards',
        value: selectedPackId || packs[0].id,
        values: packs.map(p => ({ value: p.id, label: p.title })),
      })
    }
    return rows.slice(0, 3)
  }

  function normalizePhoneSetup(view, localChosenGame, localPackId) {
    const setup = (view && view.setup) || {}
    const isV2 = setup.v === 2 || typeof setup.chosen === 'string' || Array.isArray(setup.options)
    const serverChosen = setup.chosen || setup.game || 'match'
    const chosen = isV2 ? serverChosen : (localChosenGame || serverChosen)

    const rawGames = Array.isArray(setup.games) && setup.games.length > 0 ? setup.games : null
    const games = []
    if (rawGames) {
      for (const g of rawGames) {
        if (!g || typeof g.id !== 'string') continue
        games.push({
          id: g.id,
          title: g.title || GAME_DEFAULT_TITLES[g.id] || g.id,
          group: g.group || 'everyone',
          min: typeof g.min === 'number' ? g.min : 1,
          max: typeof g.max === 'number' ? g.max : 8,
          ok: Boolean(g.ok),
          why: g.why || null,
          icon: g.icon || null,
        })
      }
    } else {
      const canMatch = view && typeof view.canStartMatch === 'boolean' ? view.canStartMatch : true
      const canDraw = view && typeof view.canStartDraw === 'boolean' ? view.canStartDraw : false
      games.push({
        id: 'match',
        title: 'Picture Match-Up',
        group: 'little',
        min: 1,
        max: 8,
        ok: canMatch,
        why: canMatch ? null : 'players',
        icon: null,
      })
      games.push({
        id: 'draw',
        title: 'Draw and Guess',
        group: 'everyone',
        min: 2,
        max: 8,
        ok: canDraw,
        why: canDraw ? null : 'players',
        icon: null,
      })
    }

    const packs = (view && view.packs) || []
    const serverPackForChosen = setup.packs && typeof setup.packs === 'object' ? setup.packs[chosen] : null
    let options = []
    if (Array.isArray(setup.options)) {
      options = setup.options.filter(row => row && Array.isArray(row.values) && row.values.length > 1).slice(0, 3)
    } else {
      options = buildV1PhoneOptions(chosen, packs, localPackId || serverPackForChosen)
    }

    let chosenGame = games.find(g => g.id === chosen) || games[0] || {
      id: chosen,
      title: GAME_DEFAULT_TITLES[chosen] || chosen,
      group: 'everyone',
      min: setup.needed || 1,
      max: 8,
      ok: true,
      why: null,
      icon: null,
    }

    const littleSet = new Set(Array.isArray(setup.little) ? setup.little : [])
    return {
      v: isV2 ? 2 : 1,
      serverChosen,
      chosen: chosenGame.id,
      chosenGame,
      games,
      options,
      littleSet,
      needed: chosenGame ? chosenGame.min : (setup.needed || 1),
    }
  }

  function groupGames(games) {
    const result = []
    if (!Array.isArray(games) || games.length === 0) return result
    for (const grp of GAME_GROUPS) {
      const order = CANONICAL_GROUP_ORDER[grp.id] || []
      const inGroup = games.filter(g => {
        const gGroup = g.group === 'little' || g.group === 'everyone' || g.group === 'grown' ? g.group : 'everyone'
        return gGroup === grp.id
      })
      if (inGroup.length === 0) continue
      const ordered = []
      const used = new Set()
      for (const id of order) {
        const match = inGroup.find(g => g.id === id && !used.has(g.id))
        if (match) {
          ordered.push(match)
          used.add(match.id)
        }
      }
      for (const g of inGroup) {
        if (!used.has(g.id)) ordered.push(g)
      }
      result.push({ id: grp.id, label: grp.label, games: ordered })
    }
    return result
  }

  function resultsWinnerLine(view) {
    const standings = (view && Array.isArray(view.standings)) ? view.standings : []
    const hasPoints = !standings.some(entry => entry.score === null)
    const winners = []
    if (view && view.moment && Array.isArray(view.moment.ids) && view.moment.ids.length > 0) {
      for (const id of view.moment.ids) {
        const found = standings.find(s => s.id === id)
        if (found) winners.push(found)
      }
    }
    if (!hasPoints) {
      const reason = (view && view.moment && typeof view.moment.text === 'string') ? view.moment.text : ''
      return { title: 'Results', reason, winners }
    }
    if (winners.length === 0) {
      for (const s of standings) {
        if (s.place === 1) winners.push(s)
      }
    }
    if (winners.length === 0 && standings.length > 0) winners.push(standings[0])
    const names = winners.map(w => w.name || avatarLabel(w.avatar))
    let title = 'Game finished'
    if (names.length === 1) title = names[0] + ' won!'
    else if (names.length === 2) title = names[0] + ' & ' + names[1] + ' tied for 1st!'
    else if (names.length > 2) title = names.slice(0, 2).join(', ') + ' +' + (names.length - 2) + ' tied!'

    let reason = ''
    if (view && view.moment && typeof view.moment.text === 'string' && view.moment.text.length > 0) {
      reason = view.moment.text
    } else if (winners.length > 0) {
      const top = winners[0]
      reason = top.note || (String(top.score || 0) + (top.score === 1 ? ' point' : ' points'))
    }
    return { title, reason, winners }
  }

  function hostDisplayText(view) {
    if (!view || typeof view !== 'object') return 'The crown player can change it and start.'
    const setup = view.setup || {}
    if (typeof setup.hostName === 'string' && setup.hostName.trim()) {
      return setup.hostName.trim() + ' (crown) can change it and start.'
    }
    if (typeof view.hostName === 'string' && view.hostName.trim()) {
      return view.hostName.trim() + ' (crown) can change it and start.'
    }
    if (Array.isArray(view.players)) {
      const host = view.players.find(p => p && p.isHost)
      if (host) {
        return (host.name || avatarLabel(host.avatar)) + ' (crown) can change it and start.'
      }
    }
    if (setup.host && typeof setup.host === 'object') {
      const name = setup.host.name || avatarLabel(setup.host.avatar)
      return name + ' (crown) can change it and start.'
    }
    return 'The crown player can change it and start.'
  }

  function normalizeCodeInput(value) {
    if (typeof value !== 'string') return ''
    return value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4)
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
    if (ctx.terminal === 'removed') return 'removed'
    if (ctx.terminal === 'replaced') return 'replaced'
    if (ctx.terminal === 'full') return 'full'
    const view = ctx.view
    if (!view) {
      if (ctx.roomInfo) {
        return ctx.roomInfo.full ? 'full' : 'avatar-pick'
      }
      return ctx.checkedSession ? 'code-entry' : 'loading'
    }
    if (view.open === false || view.status === 'closed') return 'closed'
    if (view.status === 'removed') return 'removed'
    if (view.status === 'unjoined') {
      if (view.full) return 'full'
      if (ctx.roomInfo) return ctx.roomInfo.full ? 'full' : 'avatar-pick'
      return 'code-entry'
    }
    if (view.status === 'lobby') return 'lobby'
    if (view.status === 'results') return 'results'
    if (view.status === 'how-to' || view.howTo || (view.status === 'playing' && (view.stage === 'how-to' || view.stage === 'howto'))) {
      return 'how-to'
    }
    if (view.status === 'playing') {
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

  function postJsonWithFetch(fetchImpl, path, body, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    let timer = null
    if (controller && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { controller.abort() } catch {}
      }, timeoutMs)
    }
    return Promise.resolve()
      .then(() => fetchImpl(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        credentials: 'same-origin',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      }))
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
    HOWTO_MAX_MS,
    GAME_GROUPS,
    CANONICAL_GROUP_ORDER,
    GAME_GOALS,
    MESSAGES,
    avatarLabel,
    artLabel,
    safeArtSrc,
    safeIconSrc,
    gameGoalLine,
    whyNotText,
    normalizePhoneSetup,
    groupGames,
    resultsWinnerLine,
    hostDisplayText,
    normalizeCodeInput,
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
  const reconnectBar = document.getElementById('reconnect-bar')
  const confirmDialog = document.getElementById('confirm-dialog')
  const confirmTitle = document.getElementById('confirm-title')
  const confirmBody = document.getElementById('confirm-body')
  const confirmCancel = document.getElementById('confirm-cancel')
  const confirmOk = document.getElementById('confirm-ok')

  if (!appEl || !rootEl) return

  const state = {
    checkedSession: false,
    sessionEstablished: false,
    view: null,
    roomInfo: null,
    code: normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : ''),
    banner: null, // { text, isError }
    terminal: null, // 'closed' | 'removed' | 'replaced' | 'full' | null
    connectionId: null,
    moreOpen: false,
    settingsOpen: false,
    playersOpen: false,
    resultsChoosingOpen: false,
    joinLittle: false,
    localChosenGame: null,
    localPackId: null,
    lastServerChosenGame: null,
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
  let confirmState = null // { onOk, stage }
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

  function makePlayTriangleSvg() {
    return makeSvg('0 0 32 32', 'M9 6 L26 16 L9 26 Z', { fill: 'currentColor' })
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

  function openConfirm(title, body, okLabel, onOk, onNo) {
    closeConfirm()
    confirmTitle.textContent = title
    confirmBody.textContent = body
    confirmOk.textContent = okLabel
    confirmState = {
      onOk,
      onNo,
      stage: state.view && typeof state.view.stageNumber === 'number' ? state.view.stageNumber : null,
    }
    confirmDialog.hidden = false
    confirmCancel.focus()
  }

  function closeConfirm() {
    const saved = confirmState
    confirmState = null
    confirmDialog.hidden = true
    if (saved && saved.onNo) saved.onNo()
  }

  confirmCancel.addEventListener('click', closeConfirm)
  confirmOk.addEventListener('click', () => {
    const saved = confirmState
    const late = saved && saved.stage !== null && state.view && state.view.stageNumber !== saved.stage
    if (saved && !late) saved.onNo = null
    closeConfirm()
    if (saved && saved.onOk && !late) saved.onOk(saved.stage)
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
        return file.default
      })
      ready.catch(() => {
        panels.delete(id)
        css.remove()
      })
      panels.set(id, ready)
    }
    return panels.get(id)
  }

  function makePanelCtx(id, getView) {
    return {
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
      buzz(ms = 15) {
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(ms)
      },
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

  function closeStream() {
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

  function enterTerminal(kind) {
    closeConfirm()
    state.terminal = kind
    state.connectionId = null
    setReconnecting(false)
    stopReconnectTimer()
    closeStream()
    stopDrawLoop()
    releaseWakeLock()
    render()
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

    if (document.hidden || state.terminal) return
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
        applyView(nextView)
      } catch {}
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
  }

  function applyView(nextView) {
    if (confirmState && shouldCloseConfirmForStage(confirmState.stage, nextView)) {
      closeConfirm()
    }
    state.view = nextView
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
      state.banner = null
      state.fromClosed = false
      state.roomInfo = res.data
      if (res.data.full) {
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

  async function joinWithAvatar(avatar) {
    if (state.joining) return
    state.joining = true
    state.banner = null
    if (mountedAvatarPick) syncAvatarPick()
    const res = await postJson('/api/join', { code: state.code, avatar, little: Boolean(state.joinLittle) })
    state.joining = false
    if (res.ok && res.data) {
      state.roomInfo = null
      state.banner = null
      state.terminal = null
      state.fromClosed = false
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
      enterTerminal('closed')
      return
    }
    if (data.status === 'removed') {
      enterTerminal('removed')
      return
    }
    if (data.status === 'unjoined') {
      state.view = data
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
  function buildPlayerBar(view, allowLeave) {
    const bar = el('header', 'player-bar')
    const me = el('div', 'player-bar-me')
    const you = view.you || {}
    const img = makeArtImg(you.avatar, avatarLabel(you.avatar))
    img.className = 'player-bar-avatar'
    me.appendChild(img)

    const txt = el('div', 'player-bar-text')
    const nameRow = el('div', 'player-bar-name')
    if (you.isHost) nameRow.appendChild(makeCrownSvg())
    nameRow.appendChild(el('span', '', you.name || avatarLabel(you.avatar)))
    txt.appendChild(nameRow)
    if (you.score > 0 || (view.status === 'results' && you.score !== null)) {
      txt.appendChild(el('div', 'player-bar-sub', String(you.score || 0) + ' pts'))
    }
    me.appendChild(txt)
    bar.appendChild(me)

    if (allowLeave) {
      const actions = el('div', 'player-bar-actions')
      const leaveBtn = el('button', 'chip-btn', 'Leave')
      leaveBtn.type = 'button'
      leaveBtn.setAttribute('aria-label', 'Leave game')
      leaveBtn.addEventListener('click', () => {
        openConfirm('Leave game?', 'You can join again with the TV code.', 'Leave', async () => {
          await sendDo({ type: 'leave' })
          closeStream()
          state.view = null
          state.roomInfo = null
          state.code = ''
          state.connectionId = null
          state.terminal = null
          render()
          bootstrap()
        })
      })
      actions.appendChild(leaveBtn)
      bar.appendChild(actions)
    }
    return bar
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
    input.placeholder = 'Optional (up to 12)'
    input.setAttribute('aria-label', 'Your name')
    input.addEventListener('input', () => {
      state.nameDraft = input.value
    })
    const saveBtn = el('button', 'btn btn-secondary', 'Save')
    saveBtn.type = 'submit'
    form.appendChild(input)
    form.appendChild(saveBtn)
    panel.appendChild(form)

    const errorEl = el('div', 'alert-pill is-error', '')
    errorEl.hidden = true
    panel.appendChild(errorEl)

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
      const res = await sendDo({ type: 'set-name', name: val === '' ? '' : val })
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
    mountedNameEditor = { wrap, toggle, toggleLabel, toggleIcon, panel, input, errorEl }
    return mountedNameEditor
  }

  function syncNameEditor(view) {
    const ed = ensureNameEditor()
    const hasName = Boolean(view && view.you && view.you.name)
    ed.toggle.setAttribute('aria-expanded', state.nameOpen ? 'true' : 'false')
    ed.toggleLabel.textContent = hasName ? 'Name: ' + view.you.name : 'Add a name'
    ed.toggleIcon.textContent = state.nameOpen ? '−' : '+'
    ed.panel.hidden = !state.nameOpen
    if (!state.nameOpen) {
      ed.input.value = (view && view.you && view.you.name) || ''
    }
    ed.errorEl.textContent = state.nameError || ''
    ed.errorEl.hidden = !state.nameError
    return ed.wrap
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
    mountedShell = { screen: screenName, dynamicSlot, nameSlot }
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
      g.appendChild(svgEl('rect', { x: '24', y: '44', width: '174', height: '174', rx: '24', fill: '#FFFDF8' }))
      g.appendChild(svgEl('path', { d: 'M52 178 C54 134 94 126 106 154 C118 182 146 164 146 130 C146 98 112 86 84 100', fill: 'none', stroke: '#3BA3F8', 'stroke-width': '14' }))
      g.appendChild(svgEl('circle', { cx: '80', cy: '102', r: '10', fill: '#EF4B4C', 'stroke-width': '6' }))
      const pen = svgEl('g', { transform: 'rotate(38 184 108)' })
      pen.appendChild(svgEl('rect', { x: '164', y: '28', width: '40', height: '130', rx: '8', fill: '#FFD13B' }))
      pen.appendChild(svgEl('rect', { x: '164', y: '28', width: '40', height: '26', rx: '8', fill: '#FF9BB3' }))
      pen.appendChild(svgEl('polygon', { points: '164,158 204,158 184,198', fill: '#F2C58D' }))
      g.appendChild(pen)
    } else {
      g.appendChild(svgEl('rect', { x: '34', y: '34', width: '188', height: '188', rx: '36', fill: '#9FF3DC' }))
      g.appendChild(svgEl('polygon', { points: '128,68 145,108 188,112 155,140 165,182 128,160 91,182 101,140 68,112 111,108', fill: '#FFD13B' }))
    }
    svg.appendChild(g)
    return svg
  }

  function makeGameIconNode(game, className = 'wall-tile-icon') {
    let iconUrl = ''
    if (game && typeof game.icon === 'string') {
      iconUrl = safeIconSrc(game.icon)
    } else if (game && game.id && !OLDER_GAMES.includes(game.id) && SAFE_KEY_RE.test(game.id)) {
      iconUrl = '/games/' + game.id + '/icon.svg'
    }
    if (!iconUrl) return makeFallbackGameSvg(game ? game.id : '', className)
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

  function makeHowToDrawing(gameId) {
    const svg = svgEl('svg', { viewBox: '0 0 360 200', class: 'howto-svg', 'aria-hidden': 'true' })
    svg.appendChild(svgEl('rect', { x: '8', y: '8', width: '344', height: '184', rx: '24', fill: '#122B3E', stroke: '#9FF3DC', 'stroke-width': '4' }))
    const g = svgEl('g', { stroke: '#1A2332', 'stroke-width': '5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    if (gameId === 'splash') {
      g.appendChild(svgEl('rect', { x: '36', y: '28', width: '288', height: '144', rx: '16', fill: '#FFFDF8' }))
      g.appendChild(svgEl('circle', { cx: '125', cy: '100', r: '34', fill: '#1294F0', opacity: '0.85', class: 'howto-anim-pop' }))
      g.appendChild(svgEl('circle', { cx: '220', cy: '98', r: '38', fill: '#C72646', opacity: '0.85', class: 'howto-anim-pop-delay' }))
      const crab = svgEl('g', { class: 'howto-anim-glide' })
      crab.appendChild(svgEl('ellipse', { cx: '172', cy: '102', rx: '24', ry: '17', fill: '#C72646' }))
      g.appendChild(crab)
    } else if (gameId === 'coconut') {
      g.appendChild(svgEl('rect', { x: '36', y: '138', width: '288', height: '34', rx: '12', fill: '#F2C58D' }))
      const coco = svgEl('g', { class: 'howto-anim-drop' })
      coco.appendChild(svgEl('circle', { cx: '180', cy: '50', r: '16', fill: '#8F4E24' }))
      coco.appendChild(svgEl('circle', { cx: '242', cy: '40', r: '14', fill: '#FFD13B' }))
      g.appendChild(coco)
      const basket = svgEl('g', { class: 'howto-anim-slide' })
      basket.appendChild(svgEl('path', { d: 'M144 124 L216 124 L206 160 L154 160 Z', fill: '#B58E00' }))
      g.appendChild(basket)
    } else if (gameId === 'canoe') {
      g.appendChild(svgEl('rect', { x: '36', y: '28', width: '288', height: '144', rx: '16', fill: '#1294F0' }))
      g.appendChild(svgEl('path', { d: 'M56 76 Q95 62 135 76 T215 76 T295 76', fill: 'none', stroke: '#9FF3DC', 'stroke-width': '6', class: 'howto-anim-wave' }))
      const boat = svgEl('g', { class: 'howto-anim-steer' })
      boat.appendChild(svgEl('path', { d: 'M98 110 Q142 86 186 110 Q142 134 98 110 Z', fill: '#FFD13B' }))
      g.appendChild(boat)
    } else if (gameId === 'sumo') {
      g.appendChild(svgEl('rect', { x: '36', y: '28', width: '288', height: '144', rx: '16', fill: '#1294F0' }))
      g.appendChild(svgEl('circle', { cx: '180', cy: '100', r: '58', fill: '#F2C58D' }))
      g.appendChild(svgEl('circle', { cx: '150', cy: '100', r: '20', fill: '#C72646', class: 'howto-anim-bump-l' }))
      g.appendChild(svgEl('circle', { cx: '210', cy: '100', r: '20', fill: '#7149F5', class: 'howto-anim-bump-r' }))
    } else if (gameId === 'photo') {
      g.appendChild(svgEl('rect', { x: '96', y: '28', width: '168', height: '144', rx: '18', fill: '#FFFDF8' }))
      g.appendChild(svgEl('rect', { x: '112', y: '44', width: '136', height: '100', rx: '10', fill: '#7CCBFF' }))
      g.appendChild(svgEl('circle', { cx: '180', cy: '86', r: '22', fill: '#FFD13B' }))
      g.appendChild(svgEl('rect', { x: '112', y: '44', width: '136', height: '100', rx: '10', fill: '#153348', class: 'howto-anim-clear' }))
    } else if (gameId === 'year') {
      g.appendChild(svgEl('rect', { x: '56', y: '118', width: '248', height: '14', rx: '7', fill: '#1B405A' }))
      g.appendChild(svgEl('circle', { cx: '180', cy: '125', r: '18', fill: '#FFD13B', class: 'howto-anim-slide' }))
      g.appendChild(svgEl('rect', { x: '124', y: '38', width: '112', height: '56', rx: '12', fill: '#FFFDF8' }))
    } else {
      g.appendChild(svgEl('rect', { x: '72', y: '46', width: '82', height: '108', rx: '14', fill: '#FFFDF8', class: 'howto-anim-bob' }))
      g.appendChild(svgEl('rect', { x: '206', y: '46', width: '82', height: '108', rx: '14', fill: '#9FF3DC', class: 'howto-anim-bob-delay' }))
      g.appendChild(svgEl('polygon', { points: '113,78 121,98 142,100 126,112 131,132 113,120 95,132 100,112 84,100 105,98', fill: '#FFD13B' }))
      g.appendChild(svgEl('polygon', { points: '247,78 255,98 276,100 260,112 265,132 247,120 229,132 234,112 218,100 239,98', fill: '#FFD13B' }))
    }
    svg.appendChild(g)
    return svg
  }

  function makeSwitchRow({ label, sub, checked, pending, ariaLabel, onToggle }) {
    const btn = el('button', 'little-switch' + (checked ? ' is-on' : '') + (pending ? ' is-pending' : ''))
    btn.type = 'button'
    btn.setAttribute('role', 'switch')
    btn.setAttribute('aria-checked', checked ? 'true' : 'false')
    btn.setAttribute('aria-label', ariaLabel || label)
    btn.disabled = Boolean(pending)

    const textCol = el('span', 'little-switch-text')
    const titleEl = el('span', 'little-switch-label', label)
    textCol.appendChild(titleEl)
    const subEl = el('span', 'little-switch-sub', sub || '')
    subEl.hidden = !sub
    textCol.appendChild(subEl)

    const track = el('span', 'switch-track')
    track.setAttribute('aria-hidden', 'true')
    track.appendChild(el('span', 'switch-thumb'))

    btn.appendChild(textCol)
    btn.appendChild(track)
    btn.addEventListener('click', () => {
      if (btn.disabled) return
      onToggle(btn)
    })
    return { btn, titleEl, subEl }
  }

  async function requestChooseGame(gameId, capturedStage) {
    if (!state.view || state.view.stageNumber !== capturedStage) return
    const setup = normalizePhoneSetup(state.view, state.localChosenGame, state.localPackId)
    state.startFeedback = ''
    state.startFeedbackError = false
    if (setup.v === 2) {
      // Protection 4: never mark chosen until the server confirms!
      state.pendingChooseGame = gameId
      syncActiveWall()
      const res = await sendDo({ type: 'choose', game: gameId, stage: capturedStage })
      if (state.pendingChooseGame === gameId) state.pendingChooseGame = null
      if (!res || !res.ok) {
        state.startFeedback = 'Could not switch game. Try again.'
        state.startFeedbackError = true
      }
      syncActiveWall()
      return
    }
    // v1 compatibility (server has no choose command yet): select locally for the Start button.
    state.localChosenGame = gameId
    syncActiveWall()
  }

  async function requestSetOption(gameId, key, value, capturedStage) {
    if (!state.view || state.view.stageNumber !== capturedStage) return
    const setup = normalizePhoneSetup(state.view, state.localChosenGame, state.localPackId)
    state.startFeedback = ''
    state.startFeedbackError = false
    if (setup.v === 2) {
      // Protection 4: wait for server confirmation before marking option selected!
      state.pendingOption = { game: gameId, key, value }
      syncActiveWall()
      const res = await sendDo({ type: 'set-option', game: gameId, key, value, stage: capturedStage })
      if (state.pendingOption && state.pendingOption.key === key && state.pendingOption.value === value) {
        state.pendingOption = null
      }
      if (!res || !res.ok) {
        state.startFeedback = 'Could not change setting. Try again.'
        state.startFeedbackError = true
      }
      syncActiveWall()
      return
    }
    if (key === 'pack') {
      state.localPackId = value
      syncActiveWall()
    }
  }

  async function requestStartChosen(gameId, capturedStage, packOverride) {
    if (!state.view) return
    // Protection 2: never fire after a wait on a different stage!
    if (state.view.stageNumber !== capturedStage) return
    // Protection 3: ignore double-taps while starting this stage!
    if (state.pendingStartStage === capturedStage) return

    const view = state.view
    const setup = normalizePhoneSetup(view, state.localChosenGame, state.localPackId)
    const targetId = gameId || setup.chosen
    const targetGame = setup.games.find(g => g.id === targetId) || setup.chosenGame
    if (!targetGame || !targetGame.ok) {
      state.startFeedback = whyNotText(targetGame) || 'Cannot start yet.'
      state.startFeedbackError = false
      syncActiveWall()
      if (mountedPhoneResults) syncPhoneResults(view)
      return
    }

    state.pendingStartStage = capturedStage
    state.startFeedback = ''
    state.startFeedbackError = false
    lastStartAt = nowMono()
    syncActiveWall()
    if (mountedPhoneResults) syncPhoneResults(view)

    const payload = { type: 'start-game', game: targetGame.id, stage: capturedStage }
    if (OLDER_GAMES.includes(targetGame.id)) {
      let explicitPack = packOverride || (targetGame.id === 'match' ? state.localPackId : null)
      if (!explicitPack && targetGame.id === 'match' && setup.v !== 2) {
        const packs = view.packs || []
        const kidsPack = packs.find(p => p.kind === 'kids') || packs[0]
        if (kidsPack) explicitPack = kidsPack.id
      }
      if (explicitPack) payload.packId = explicitPack
    }

    const res = await sendDo(payload)
    if (state.pendingStartStage === capturedStage) {
      state.pendingStartStage = null
    }
    // Protection 4: never claim it started if the server refused!
    if (!res || !res.ok) {
      const code = errorCode(res)
      if (code === 'too-few-players' || code === 'needs-players') {
        state.startFeedback = whyNotText(targetGame) || 'Needs more players.'
      } else if (code === 'stale-stage' || code === 'stage-changed') {
        state.startFeedback = 'Screen updated — tap again if needed.'
      } else {
        state.startFeedback = 'Could not start right now. Try again.'
      }
      state.startFeedbackError = true
      syncActiveWall()
      if (mountedPhoneResults && state.view) syncPhoneResults(state.view)
    }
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

    const heroBtn = el('button', 'kids-hero-btn')
    heroBtn.type = 'button'
    const artWrap = el('span', 'kids-hero-art')
    const heroLabel = el('span', 'kids-hero-label', '')
    const playIcon = el('span', 'kids-hero-play')
    playIcon.appendChild(makePlayTriangleSvg())
    heroBtn.appendChild(artWrap)
    heroBtn.appendChild(heroLabel)
    heroBtn.appendChild(playIcon)
    heroBtn.addEventListener('click', () => {
      if (heroBtn.disabled) return
      requestStartChosen(heroBtn._boundGameId, heroBtn._boundStage)
    })
    wrap.appendChild(heroBtn)

    // UI-07: reserved-height feedback line below Start so layout never jumps on tap!
    const statusLine = el('div', 'start-status', '')
    statusLine.setAttribute('role', 'status')
    statusLine.setAttribute('aria-live', 'polite')
    wrap.appendChild(statusLine)

    const wallGroups = el('div', 'phone-wall-groups')
    wrap.appendChild(wallGroups)

    const secondary = el('div', 'secondary-stack')

    // Change settings disclosure (<= 3 rows)
    const settingsWrap = el('div', 'disclosure-group')
    const settingsToggle = el('button', 'disclosure-btn')
    settingsToggle.type = 'button'
    const settingsToggleLabel = el('span', '', 'Change settings')
    const settingsToggleIcon = el('span', '', '+')
    settingsToggle.appendChild(settingsToggleLabel)
    settingsToggle.appendChild(settingsToggleIcon)
    const settingsPanel = el('div', 'disclosure-panel')
    settingsPanel.hidden = true
    settingsToggle.addEventListener('click', () => {
      state.settingsOpen = !state.settingsOpen
      syncActiveWall()
    })
    settingsWrap.appendChild(settingsToggle)
    settingsWrap.appendChild(settingsPanel)
    secondary.appendChild(settingsWrap)

    // Players disclosure (Little player switch for everyone + Remove for others)
    const playersWrap = el('div', 'disclosure-group')
    const playersToggle = el('button', 'disclosure-btn')
    playersToggle.type = 'button'
    const playersToggleLabel = el('span', '', 'Players & Little help')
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

    mountedCrownWall = {
      wrap,
      heroBtn,
      artWrap,
      heroLabel,
      lastHeroIconKey: '',
      statusLine,
      wallGroups,
      tileNodes: {},
      lastGamesSig: '',
      secondary,
      settingsWrap,
      settingsToggle,
      settingsToggleIcon,
      settingsPanel,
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
    const setup = normalizePhoneSetup(view, state.localChosenGame, state.localPackId)
    const chosenGame = setup.chosenGame

    // Keep hero Start button updated IN PLACE
    wall.heroBtn._boundStage = view.stageNumber
    wall.heroBtn._boundGameId = chosenGame.id
    const startingNow = state.pendingStartStage === view.stageNumber
    wall.heroBtn.disabled = !chosenGame.ok || startingNow
    const heroText = startingNow ? 'Starting\u2026' : ('Play ' + chosenGame.title)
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
      statusText = whyNotText(chosenGame)
    } else if (state.pendingChooseGame) {
      statusText = 'Updating choice\u2026'
    }
    wall.statusLine.textContent = statusText
    wall.statusLine.className = 'start-status' + (isErr ? ' is-error' : '') + (statusText ? ' has-text' : '')

    // 3-Group Picture Wall — build once per game list, update IN PLACE on every view!
    const groups = groupGames(setup.games)
    const gamesSig = groups.map(g => g.id + ':' + g.games.map(x => x.id).join(',')).join('|')
    if (wall.lastGamesSig !== gamesSig) {
      wall.lastGamesSig = gamesSig
      clearNode(wall.wallGroups)
      wall.tileNodes = {}
      for (const grp of groups) {
        const sec = el('section', 'phone-wall-group')
        sec.setAttribute('data-group', grp.id)
        sec.appendChild(el('h2', 'phone-wall-group-label', grp.label))
        const grid = el('div', 'phone-wall-grid')
        for (const gm of grp.games) {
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
          const reasonEl = el('span', 'phone-wall-reason', '')
          reasonEl.hidden = true
          tile.appendChild(titleEl)
          tile.appendChild(reasonEl)

          tile.addEventListener('click', () => {
            requestChooseGame(gm.id, tile._boundStage)
          })

          grid.appendChild(tile)
          wall.tileNodes[gm.id] = { btn: tile, badge, titleEl, reasonEl }
        }
        sec.appendChild(grid)
        wall.wallGroups.appendChild(sec)
      }
    }

    for (const gm of setup.games) {
      const ref = wall.tileNodes[gm.id]
      if (!ref) continue
      ref.btn._boundStage = view.stageNumber
      const isChosen = setup.chosen === gm.id
      const isPending = state.pendingChooseGame === gm.id && !isChosen
      const cls = 'phone-wall-tile' +
        (isChosen ? ' is-chosen' : '') +
        (!gm.ok ? ' is-unavailable' : '') +
        (isPending ? ' is-pending' : '')
      if (ref.btn.className !== cls) ref.btn.className = cls
      ref.btn.setAttribute('aria-pressed', isChosen ? 'true' : 'false')
      ref.btn.setAttribute('aria-disabled', gm.ok ? 'false' : 'true')
      ref.badge.hidden = !isChosen
      if (ref.titleEl.textContent !== gm.title) ref.titleEl.textContent = gm.title
      const reason = whyNotText(gm)
      ref.reasonEl.textContent = reason
      ref.reasonEl.hidden = gm.ok || !reason
      ref.btn.setAttribute('aria-label', gm.title + (isChosen ? ', chosen' : '') + (reason ? ', ' + reason : ''))
    }

    // Settings disclosure (at most 3 rows; hidden when 0 rows)
    const hasOptions = setup.options.length > 0
    wall.settingsWrap.hidden = !hasOptions
    if (hasOptions) {
      wall.settingsToggle.setAttribute('aria-expanded', state.settingsOpen ? 'true' : 'false')
      wall.settingsToggleIcon.textContent = state.settingsOpen ? '\u2212' : '+'
      wall.settingsPanel.hidden = !state.settingsOpen
      const optSig = setup.chosen + '|' + setup.options.map(r => r.key + ':' + r.values.map(v => v.value).join(',')).join('|')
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
              requestSetOption(setup.chosen, row.key, item.value, btn._boundStage)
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
          btn._boundStage = view.stageNumber
          const isOn = row.value === item.value
          const isPending = Boolean(
            state.pendingOption &&
            state.pendingOption.game === setup.chosen &&
            state.pendingOption.key === row.key &&
            state.pendingOption.value === item.value &&
            !isOn,
          )
          btn.className = 'setting-seg-btn' + (isOn ? ' is-on' : '') + (isPending ? ' is-pending' : '')
          btn.setAttribute('aria-pressed', isOn ? 'true' : 'false')
        }
      }
    }

    // Players disclosure (Little player switch for EVERY player + Remove for others) — updated IN PLACE!
    const players = view.players || []
    wall.playersWrap.hidden = players.length === 0
    wall.playersToggle.setAttribute('aria-expanded', state.playersOpen ? 'true' : 'false')
    wall.playersToggleIcon.textContent = state.playersOpen ? '\u2212' : '+'
    wall.playersToggleLabel.textContent = 'Players (' + players.length + ') \u00b7 Little player'
    wall.playersPanel.hidden = !state.playersOpen

    const keepIds = new Set()
    for (const p of players) {
      keepIds.add(p.id)
      const isMe = Boolean(you && p.id === you.id)
      const label = p.name || avatarLabel(p.avatar)
      const isLittle = setup.littleSet.has(p.id)
      const isPendingLittle = state.pendingLittleIds.has(p.id)

      let rowRef = wall.playerRowNodes[p.id]
      if (!rowRef) {
        const row = el('div', 'manage-row')
        const left = el('div', 'manage-row-left')
        const avatarImg = makeArtImg(p.avatar, avatarLabel(p.avatar))
        const nameEl = el('span', 'manage-row-name', '')
        left.appendChild(avatarImg)
        left.appendChild(nameEl)

        const controls = el('div', 'manage-row-controls')
        const sw = el('button', 'little-pill-switch')
        sw.type = 'button'
        sw.setAttribute('role', 'switch')
        sw.appendChild(el('span', 'little-pill-label', 'Little'))
        const tr = el('span', 'switch-track switch-track-sm')
        tr.setAttribute('aria-hidden', 'true')
        tr.appendChild(el('span', 'switch-thumb'))
        sw.appendChild(tr)
        sw.addEventListener('click', () => {
          if (sw.disabled) return
          const curLittle = sw.getAttribute('aria-checked') === 'true'
          requestToggleLittle(p.id, !curLittle)
        })
        controls.appendChild(sw)

        let rmBtn = null
        if (!isMe) {
          rmBtn = el('button', 'chip-btn chip-btn-compact', 'Remove')
          rmBtn.type = 'button'
          rmBtn.addEventListener('click', () => {
            const curLabel = nameEl._baseName || label
            openConfirm('Remove ' + curLabel + '?', 'They will be removed from this game.', 'Remove', stage => {
              const payload = { type: 'remove-player', targetPlayerId: p.id }
              if (typeof stage === 'number') payload.stage = stage
              sendDo(payload)
            })
          })
          controls.appendChild(rmBtn)
        }

        row.appendChild(left)
        row.appendChild(controls)
        rowRef = { row, nameEl, sw, rmBtn }
        wall.playerRowNodes[p.id] = rowRef
      }

      rowRef.nameEl._baseName = label
      const displayLabel = isMe ? (label + ' (You)') : (p.away ? label + ' (Away)' : label)
      if (rowRef.nameEl.textContent !== displayLabel) rowRef.nameEl.textContent = displayLabel

      rowRef.sw.className = 'little-pill-switch' + (isLittle ? ' is-on' : '') + (isPendingLittle ? ' is-pending' : '')
      rowRef.sw.setAttribute('aria-checked', isLittle ? 'true' : 'false')
      rowRef.sw.setAttribute('aria-label', 'Little player for ' + label)
      rowRef.sw.disabled = isPendingLittle

      if (rowRef.rmBtn) {
        rowRef.rmBtn.setAttribute('aria-label', 'Remove ' + label)
      }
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

  // --- Screen renderers ---
  function renderLoading() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', 'Connecting\u2026'))
    card.appendChild(el('p', 'screen-copy', 'Finding the game on the TV'))
    rootEl.appendChild(card)
  }

  function renderCodeEntry() {
    clearNode(rootEl)
    const card = el('section', 'center-card')
    card.appendChild(makeBrandMark())
    card.appendChild(el('h1', 'screen-title', 'Enter the 4 letters'))
    card.appendChild(el('p', 'screen-copy', 'Check the TV screen for the room code.'))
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
    input.setAttribute('aria-label', '4-letter room code')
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

    ui.littleSwitch.btn.className = 'little-switch' + (state.joinLittle ? ' is-on' : '')
    ui.littleSwitch.btn.setAttribute('aria-checked', state.joinLittle ? 'true' : 'false')

    const taken = new Set((state.roomInfo && state.roomInfo.takenAvatars) || [])
    for (const [key, item] of Object.entries(ui.tiles)) {
      const isTaken = taken.has(key)
      const name = avatarLabel(key)
      item.btn.className = isTaken ? 'avatar-tile is-taken' : 'avatar-tile'
      item.btn.disabled = isTaken || state.joining
      item.btn.setAttribute('aria-label', isTaken ? name + ', already taken' : 'Join as ' + name)
      item.badge.hidden = !isTaken
    }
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
      const littleCard = el('div', 'little-join-card')
      const littleSwitch = makeSwitchRow({
        label: 'Little player',
        sub: 'Gentle help for young kids',
        checked: state.joinLittle,
        pending: false,
        ariaLabel: 'Little player',
        onToggle: () => {
          state.joinLittle = !state.joinLittle
          syncAvatarPick()
        },
      })
      littleCard.appendChild(littleSwitch.btn)
      joinBody.appendChild(littleCard)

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
          joinWithAvatar(key)
        })
        grid.appendChild(btn)
        tiles[key] = { btn, badge }
      }
      joinBody.appendChild(grid)
      shell.appendChild(joinBody)
      rootEl.appendChild(shell)
      mountedAvatarPick = { sig, shell, alertEl, littleSwitch, tiles }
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
    const chosenStatus = el('p', 'guest-chosen-status', '')
    chosenMeta.appendChild(chosenTitle)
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

    mountedGuestLobby = { card, iconSlot, chosenTitle, chosenStatus, whoEl, animalImg, lastIconKey: '' }
    return mountedGuestLobby
  }

  function renderLobby(view) {
    const shell = ensurePersistentShell('lobby')
    const you = view.you || {}
    const serverChosen = (view.setup && (view.setup.chosen || view.setup.game)) || 'match'
    if (state.lastServerChosenGame !== serverChosen) {
      state.lastServerChosenGame = serverChosen
      state.localChosenGame = serverChosen
    }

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
    const barSig = [you.avatar, you.name || '', you.isHost ? '1' : '0', you.score || 0].join('|')
    if (shell.lastBarSig !== barSig) {
      shell.lastBarSig = barSig
      clearNode(shell.barWrap)
      shell.barWrap.appendChild(buildPlayerBar(view, true))
    }

    if (you.isHost) {
      const wall = ensureCrownWall()
      if (wall.wrap.parentNode !== shell.bodyWrap) {
        clearNode(shell.bodyWrap)
        shell.bodyWrap.appendChild(wall.wrap)
      }
      syncActiveWall()
    } else {
      const guest = ensureGuestLobby()
      if (guest.card.parentNode !== shell.bodyWrap) {
        clearNode(shell.bodyWrap)
        shell.bodyWrap.appendChild(guest.card)
      }
      const setup = normalizePhoneSetup(view, null, null)
      const chosenGame = setup.chosenGame
      const iconKey = chosenGame.id + ':' + (chosenGame.icon || '')
      if (guest.lastIconKey !== iconKey) {
        guest.lastIconKey = iconKey
        clearNode(guest.iconSlot)
        guest.iconSlot.appendChild(makeGameIconNode(chosenGame, 'guest-chosen-img'))
      }
      guest.chosenTitle.textContent = chosenGame.title
      const why = whyNotText(chosenGame)
      guest.chosenStatus.textContent = why || 'Watch the TV when the game starts.'
      guest.whoEl.textContent = hostDisplayText(view)
      guest.animalImg.src = safeArtSrc(you.avatar)
      guest.animalImg.alt = avatarLabel(you.avatar)
    }

    const nameEditor = syncNameEditor(view)
    if (nameEditor.parentNode !== shell.nameSlot) {
      clearNode(shell.nameSlot)
      shell.nameSlot.appendChild(nameEditor)
    }
  }

  async function requestHowToContinue(capturedStage) {
    if (!state.view || state.view.stageNumber !== capturedStage) return
    // Protection 3: ignore accidental double-tap right after Start!
    if (nowMono() - lastStartAt < DOUBLE_TAP_GUARD_MS || nowMono() - screenEnteredAt < 180) return
    if (state.pendingContinueStage === capturedStage) return
    state.pendingContinueStage = capturedStage
    if (mountedHowTo && mountedHowTo.okBtn) {
      mountedHowTo.okBtn.disabled = true
      mountedHowTo.okBtn.textContent = 'Starting\u2026'
    }
    const actionType = (state.view.howTo && state.view.howTo.command) || 'continue'
    const res = await sendDo({ type: actionType, stage: capturedStage })
    if (state.pendingContinueStage === capturedStage) state.pendingContinueStage = null
    if (!res || !res.ok) {
      if (mountedHowTo && mountedHowTo.okBtn && state.view && state.view.stageNumber === capturedStage) {
        mountedHowTo.okBtn.disabled = false
        mountedHowTo.okBtn.textContent = 'Got it \u2014 let\u2019s play!'
      }
      if (mountedHowTo && mountedHowTo.statusEl) {
        mountedHowTo.statusEl.textContent = 'Starting soon on the TV.'
      }
    }
  }

  function renderHowTo(view) {
    const gameId = view.game || (view.howTo && view.howTo.game) || 'match'
    const title = view.title || GAME_DEFAULT_TITLES[gameId] || 'Get ready'
    const goal = gameGoalLine(gameId, view)
    const rawDur = (view.howTo && view.howTo.durationMs) || view.durationMs || HOWTO_MAX_MS
    const dur = Math.min(rawDur, HOWTO_MAX_MS)
    const leftMs = typeof view.timeLeftMs === 'number' ? Math.min(view.timeLeftMs, HOWTO_MAX_MS) : dur
    const isHost = Boolean(view.you && view.you.isHost)

    if (!mountedHowTo || mountedHowTo.gameId !== gameId || !rootEl.contains(mountedHowTo.shell)) {
      clearNode(rootEl)
      const shell = el('div', 'play-shell howto-phone-shell')
      const track = buildTimerBar()
      const timerFill = activeTimerFill
      shell.appendChild(track)

      const card = el('section', 'center-card howto-phone-card')
      card.appendChild(el('span', 'howto-phone-eyebrow', 'How to play'))
      const artWrap = el('div', 'howto-phone-art')
      artWrap.appendChild(makeHowToDrawing(gameId))
      card.appendChild(artWrap)
      const titleEl = el('h1', 'screen-title', title)
      const goalEl = el('p', 'howto-phone-goal', goal)
      card.appendChild(titleEl)
      card.appendChild(goalEl)

      const okBtn = el('button', 'btn btn-primary howto-ok-btn', 'Got it \u2014 let\u2019s play!')
      okBtn.type = 'button'
      okBtn.addEventListener('click', () => {
        if (okBtn.disabled) return
        requestHowToContinue(okBtn._boundStage)
      })
      card.appendChild(okBtn)

      const statusEl = el('p', 'screen-copy howto-phone-status', '')
      card.appendChild(statusEl)
      shell.appendChild(card)
      rootEl.appendChild(shell)
      mountedHowTo = { gameId, shell, timerFill, titleEl, goalEl, okBtn, statusEl }
    }

    activeTimerFill = mountedHowTo.timerFill
    mountedHowTo.titleEl.textContent = title
    mountedHowTo.goalEl.textContent = goal
    mountedHowTo.okBtn._boundStage = view.stageNumber
    mountedHowTo.okBtn.hidden = !isHost
    const busy = state.pendingContinueStage === view.stageNumber
    mountedHowTo.okBtn.disabled = busy
    mountedHowTo.okBtn.textContent = busy ? 'Starting\u2026' : 'Got it \u2014 let\u2019s play!'
    mountedHowTo.statusEl.textContent = isHost ? 'Tap when everyone is ready.' : 'Watch the TV \u2014 starting soon!'
    setTimerSync(leftMs, dur)
  }

  function renderLateJoiner(view) {
    clearNode(rootEl)
    rootEl.appendChild(buildTimerBar())
    const card = el('section', 'center-card')
    const wrap = el('div', 'hero-animal-wrap')
    wrap.appendChild(makeArtImg(view.you && view.you.avatar, avatarLabel(view.you && view.you.avatar)))
    card.appendChild(wrap)
    card.appendChild(el('h1', 'screen-title', view.message || MESSAGES.lateJoiner))
    card.appendChild(el('p', 'screen-copy', 'Watch the TV until the next round starts.'))
    if (view.word) {
      card.appendChild(el('div', 'points-pill', view.word))
    }
    if (view.canSkipDrawing) {
      const skipBtn = el('button', 'btn btn-danger', 'Skip this drawing')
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

  function renderMatchGetReady(view) {
    clearNode(rootEl)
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
        const skipBtn = el('button', 'chip-btn', 'Skip drawing')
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
      const skipBtn = el('button', 'btn btn-danger', 'Skip this drawing')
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
      me.appendChild(makeArtImg(view.you.avatar, avatarLabel(view.you.avatar)))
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
      head.appendChild(skipBtn)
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
    const endBanner = el('div', 'alert-pill', '')
    endBanner.hidden = true

    card.appendChild(winnerAvatars)
    card.appendChild(winnerTitle)
    card.appendChild(winnerReason)
    card.appendChild(ownLine)
    card.appendChild(endBanner)

    const standingsList = el('div', 'mini-standings')
    card.appendChild(standingsList)

    // Crown actions: Play again + Another game
    const crownActions = el('div', 'results-crown-actions')
    const replayBtn = el('button', 'kids-hero-btn kids-hero-btn-replay')
    replayBtn.type = 'button'
    replayBtn.setAttribute('aria-label', 'Play again')
    const iconWrap = el('span', 'kids-hero-play')
    iconWrap.appendChild(makeReplayArrowSvg())
    const replayLabel = el('span', 'kids-hero-label', 'Play again')
    replayBtn.appendChild(iconWrap)
    replayBtn.appendChild(replayLabel)
    replayBtn.addEventListener('click', () => {
      if (replayBtn.disabled) return
      requestStartChosen(replayBtn._boundGameId, replayBtn._boundStage, replayBtn._boundPackId)
    })
    crownActions.appendChild(replayBtn)

    const replayStatus = el('div', 'start-status', '')
    replayStatus.setAttribute('role', 'status')
    crownActions.appendChild(replayStatus)

    const anotherBtn = el('button', 'disclosure-btn results-another-btn')
    anotherBtn.type = 'button'
    const anotherLabel = el('span', '', 'Another game')
    const anotherIcon = el('span', '', '+')
    anotherBtn.appendChild(anotherLabel)
    anotherBtn.appendChild(anotherIcon)
    anotherBtn.addEventListener('click', () => {
      state.resultsChoosingOpen = !state.resultsChoosingOpen
      syncPhoneResults(state.view)
    })
    crownActions.appendChild(anotherBtn)
    card.appendChild(crownActions)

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

    shell.dynamicSlot.appendChild(wrap)
    mountedPhoneResults = {
      wrap,
      barWrap,
      lastBarSig: '',
      winnerAvatars,
      winnerTitle,
      winnerReason,
      ownLine,
      endBanner,
      standingsList,
      crownActions,
      replayBtn,
      replayLabel,
      replayStatus,
      anotherBtn,
      anotherIcon,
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
    const setup = normalizePhoneSetup(view, state.localChosenGame, state.localPackId)

    const barSig = [you.avatar, you.name || '', you.isHost ? '1' : '0', you.score === null ? 'null' : String(you.score || 0), view.status].join('|')
    if (ui.lastBarSig !== barSig) {
      ui.lastBarSig = barSig
      clearNode(ui.barWrap)
      ui.barWrap.appendChild(buildPlayerBar(view, true))
    }

    const win = resultsWinnerLine(view)
    clearNode(ui.winnerAvatars)
    for (const w of win.winners.slice(0, 3)) {
      const wrap = el('div', 'hero-animal-wrap hero-animal-sm')
      wrap.appendChild(makeArtImg(w.avatar, avatarLabel(w.avatar)))
      ui.winnerAvatars.appendChild(wrap)
    }
    ui.winnerTitle.textContent = win.title
    ui.winnerReason.textContent = win.reason
    ui.winnerReason.hidden = !win.reason

    // A game without points sends null for every score. Then this player's note stands here.
    const own = (view.standings || []).find(entry => entry.id === you.id)
    clearNode(ui.ownLine)
    if (view.score === null) {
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
    if (Array.isArray(view.standings) && view.standings.length > 0) {
      for (const entry of view.standings) {
        const row = el('div', entry.id === you.id ? 'mini-standing-row is-me' : 'mini-standing-row')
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

    ui.crownActions.hidden = !you.isHost
    ui.guestFooter.hidden = Boolean(you.isHost)

    if (you.isHost) {
      const playedGameId = view.game || setup.chosen
      const playedGame = setup.games.find(g => g.id === playedGameId) || setup.chosenGame
      const startingNow = state.pendingStartStage === view.stageNumber
      ui.replayBtn._boundStage = view.stageNumber
      ui.replayBtn._boundGameId = playedGame.id
      ui.replayBtn._boundPackId = view.packId || null
      ui.replayBtn.disabled = !playedGame.ok || startingNow
      ui.replayLabel.textContent = startingNow ? 'Starting\u2026' : 'Play again'

      let rStatus = ''
      let rErr = false
      if (state.startFeedback && !state.resultsChoosingOpen) {
        rStatus = state.startFeedback
        rErr = state.startFeedbackError
      } else if (!playedGame.ok) {
        rStatus = whyNotText(playedGame)
      }
      ui.replayStatus.textContent = rStatus
      ui.replayStatus.className = 'start-status' + (rErr ? ' is-error' : '') + (rStatus ? ' has-text' : '')

      ui.anotherBtn.setAttribute('aria-expanded', state.resultsChoosingOpen ? 'true' : 'false')
      ui.anotherIcon.textContent = state.resultsChoosingOpen ? '\u2212' : '+'
      ui.wallSlot.hidden = !state.resultsChoosingOpen
      if (state.resultsChoosingOpen) {
        const wall = ensureCrownWall()
        if (wall.wrap.parentNode !== ui.wallSlot) {
          clearNode(ui.wallSlot)
          ui.wallSlot.appendChild(wall.wrap)
        }
        syncActiveWall()
      }
    } else {
      ui.wallSlot.hidden = true
      ui.guestNextEl.textContent = 'Next game: ' + setup.chosenGame.title
      ui.guestWhoEl.textContent = hostDisplayText(view)
    }
  }

  function renderResults(view) {
    const shell = ensurePersistentShell('results')
    const serverChosen = (view.setup && (view.setup.chosen || view.setup.game)) || view.game || 'match'
    if (state.lastServerChosenGame !== serverChosen) {
      state.lastServerChosenGame = serverChosen
      state.localChosenGame = serverChosen
    }
    ensurePhoneResults(shell)
    syncPhoneResults(view)

    const nameEditor = syncNameEditor(view)
    if (nameEditor.parentNode !== shell.nameSlot) {
      clearNode(shell.nameSlot)
      shell.nameSlot.appendChild(nameEditor)
    }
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
      card.appendChild(el('p', 'screen-copy', 'You can join again when a new room starts on the TV.'))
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
    } else {
      card.appendChild(el('h1', 'screen-title', MESSAGES.closed))
      const nextBtn = el('button', 'btn btn-primary', 'Join the next game')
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
      screen === 'how-to' ||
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
      screenEnteredAt = nowMono()
      state.pendingStartStage = null
      state.pendingContinueStage = null
      state.startFeedback = ''
      state.startFeedbackError = false
      if (screen !== 'results') state.resultsChoosingOpen = false
    }
    appEl.setAttribute('data-screen', screen)
    document.body.classList.toggle('playing-locked', isLockedPlayScreen(screen))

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
      renderAvatarPick()
    } else if (screen === 'lobby') {
      timerSync = null
      renderLobby(state.view)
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
  }

  document.addEventListener('visibilitychange', () => {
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

  window.addEventListener('hashchange', () => {
    const hashCode = normalizeCodeInput((typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : '')
    if (!shouldRestartOnHashChange(state, hashCode)) return
    closeStream()
    stopReconnectTimer()
    stopDrawLoop()
    setReconnecting(false)
    state.terminal = null
    state.roomInfo = null
    state.view = null
    state.banner = null
    state.code = hashCode
    state.moreOpen = false
    state.nameOpen = false
    state.nameDraft = null
    state.nameError = null
    state.fromClosed = false
    bootstrap()
  })

  render()
  bootstrap()
}(typeof window !== 'undefined' ? window : globalThis))
