export function gamesScreen({
  main, node, box, panel, button, api, notify, enterScreen,
  viewer, openModal, closeModal, onRoleChange, onAccessLost
}) {
  const GAMES_POLL_MS = 1_000
  const GAMES_STATE_MAX_AGE_MS = 5_000
  const GAMES_TV_READING_MAX_AGE_MS = 5_000
  const GAMES_SWITCH_CUTOFF_MS = 2_000
  const GAMES_RETURN_WAIT_MS = 45_000
  const GAMES_BUTTON_STILL_MS = 600
  const GAMES_FEEDBACK_TTL_MS = 8_000
  const GAMES_CONFIRM_HASH = '#confirm'

  const GAMES_CANT_ACT_ON = new Set(['off', 'otherInput', 'unreachable', 'needsPairing'])
  const GAMES_AVATARS = Object.freeze({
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
  })

  if (location.hash === GAMES_CONFIRM_HASH) {
    history.replaceState(null, '', '/games')
  }

  function gameTitle(kind) {
    return kind === 'draw' ? 'Draw and Guess' : 'Picture Match-Up'
  }

  function avatarLabel(avatar) {
    return GAMES_AVATARS[avatar] ?? 'Player'
  }

  function playerLabel(player) {
    const trimmed = (player?.name ?? '').trim()
    return trimmed || avatarLabel(player?.avatar)
  }

  function setTextIfChanged(el, text) {
    if (!el) return
    const next = text ?? ''
    if (el.textContent !== next) el.textContent = next
  }

  function setAriaDisabled(el, disabled) {
    if (!el) return
    if (disabled) el.setAttribute('aria-disabled', 'true')
    else el.removeAttribute('aria-disabled')
  }

  function tvQuestionOnNowText(on, app) {
    if (on === 'app' && app) return 'On now: ' + app
    if (on === 'game') return 'On now: Games'
    if (on === 'web') return 'On now: Hafa TV or Jellyfin'
    if (on === 'vizioHome') return 'On now: Vizio Home'
    if (on === 'hafaTV') return 'On now: Hafa TV'
    return ''
  }

  function tvRefusalMessage(why, what) {
    if (why === 'busy') return 'The TV is busy. Try again in a few seconds.'
    if (why === 'off') return 'The TV is off. Turn it on with the TV remote.'
    if (why === 'otherInput') return 'The TV is on another input. Switch it back with the TV remote.'
    if (why === 'unreachable') return "Can't reach the TV. Trying again."
    if (why === 'needsPairing') return "The TV needs pairing again. That's done on the Mac mini."
    if (why === 'gamesDown') return "Games aren't ready. Try again in a minute."
    if (why === 'alreadyOpen') return what === 'game' ? 'A game is already on the TV.' : 'Hafa TV is on.'
    if (why === 'notListed') {
      return what === 'return'
        ? 'Press Home on the TV remote first.'
        : "Starting games from a phone isn't ready yet. Open Games on the TV with the remote."
    }
    if (why === 'notLive') return 'Press Home on the TV remote first.'
    if (why === 'tooSoon') return 'Wait a moment and try again.'
    return what === 'game'
      ? "Games didn't open. Try again in a few seconds."
      : "Couldn't send it. Nothing was sent."
  }

  function tvOutcomeMessage(result, what) {
    let text
    if (result.outcome === 'opened') {
      text = what === 'game'
        ? 'The game is on the TV. Scan the code there, or play on this phone.'
        : 'Hafa TV is on.'
    } else if (result.outcome === 'alreadyLive') {
      text = 'Hafa TV is on.'
    } else if (result.outcome === 'throughHome') {
      text = 'Opening games on the TV…'
    } else if (result.outcome === 'unconfirmed') {
      text = 'Sent to the TV, not confirmed. Look at the TV before trying again.'
    } else if (result.outcome === 'changed') {
      text = 'The TV changed first. Nothing was sent.'
    } else if (result.outcome === 'expired') {
      text = 'That question ran out. Nothing was sent.'
    } else if (result.outcome === 'notSent') {
      text = what === 'game'
        ? "Games didn't open. Try again in a few seconds."
        : "Couldn't send it. Nothing was sent."
    } else if (result.outcome === 'busy') {
      text = 'The TV is busy. Try again in a few seconds.'
    } else {
      text = 'This may have been sent. Look at the TV before trying again.'
    }
    if (result.pauseEnded && ['changed', 'expired', 'notSent', 'busy', 'alreadyLive'].includes(result.outcome)) {
      text += ' The pause is over.'
    }
    return text
  }

  function gameRefusalMessage(error, settings) {
    if (error.status === undefined) return "Couldn't reach Hafa TV. Check the page and try again."
    if (error.message === 'stage-changed') return 'The game moved on before that tap arrived.'
    if (error.message === 'no-room') return 'That game already ended.'
    if (error.message === 'needs-players') {
      return settings?.game === 'draw'
        ? 'Draw and Guess needs 2 players.'
        : 'Scan the code to join first.'
    }
    if (error.message === 'not-now') return "That can't be done right now."
    if (error.message === 'unknown-setting') return "That option isn't available."
    if (error.message === 'unknown-player') return 'That player already left.'
    if (error.message === 'slow-down') return 'Wait a minute and try again.'
    if (error.message === 'games-unavailable') return "The games service isn't answering. Try again in a moment."
    return "Couldn't update the game. Try again."
  }

  function createGuard() {
    const records = new Map()
    let pressGen = 0
    let activePress = null
    let pointerHeld = 0
    let lastDownEvent = null
    let lastUpEvent = null
    let resizeObserver = null

    function isVisible(el) {
      if (!el || !el.isConnected) return false
      for (let cur = el; cur; cur = cur.parentElement) {
        if (cur.hidden) return false
      }
      if (typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect()
        if (rect && rect.width === 0 && rect.height === 0) return false
      }
      return true
    }

    function isEnabled(el) {
      const ariaDisabled = typeof el.getAttribute === 'function'
        ? el.getAttribute('aria-disabled')
        : el.attributes?.get?.('aria-disabled')
      return !el.disabled && ariaDisabled !== 'true'
    }

    function readPos(el) {
      if (typeof el.getBoundingClientRect !== 'function') return null
      const rect = el.getBoundingClientRect()
      if (!rect) return null
      const dlg = el.closest?.('dialog') ?? null
      const sx = dlg
        ? (typeof dlg.scrollLeft === 'number' ? dlg.scrollLeft : 0)
        : (typeof window !== 'undefined' && typeof window.scrollX === 'number' ? window.scrollX : 0)
      const sy = dlg
        ? (typeof dlg.scrollTop === 'number' ? dlg.scrollTop : 0)
        : (typeof window !== 'undefined' && typeof window.scrollY === 'number' ? window.scrollY : 0)
      return { left: Math.round(rect.left + sx), top: Math.round(rect.top + sy) }
    }

    function posMoved(a, b) {
      if (!a || !b) return false
      return Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1
    }

    function syncRecord(el, rec, now) {
      const visible = isVisible(el)
      const enabled = visible && isEnabled(el)
      const meaning = rec.getMeaning()
      const pos = visible ? readPos(el) : null
      if (!visible || !enabled) {
        rec.visible = visible
        rec.enabled = enabled
        rec.meaning = meaning
        rec.pos = pos
        rec.stableSince = now
        return
      }
      if (!rec.visible || !rec.enabled || rec.meaning !== meaning || posMoved(rec.pos, pos)) {
        rec.stableSince = now
      }
      rec.visible = visible
      rec.enabled = enabled
      rec.meaning = meaning
      rec.pos = pos
    }

    function syncAll(now = performance.now()) {
      for (const [el, rec] of records) syncRecord(el, rec, now)
    }

    function resetAll(now = performance.now()) {
      pressGen += 1
      if (pointerHeld > 0) {
        activePress = { control: null, kind: 'pointer', allowed: false, startedAt: now, meaning: '', pos: null, generation: -1 }
      } else if (activePress?.kind === 'key') {
        activePress = { control: activePress.control, kind: 'key', key: activePress.key, allowed: false, startedAt: now, meaning: '', pos: null, generation: -1 }
      } else {
        activePress = null
      }
      for (const [el, rec] of records) {
        syncRecord(el, rec, now)
        rec.stableSince = now
      }
    }

    function isReady(el, now) {
      const rec = records.get(el)
      return Boolean(rec && rec.visible && rec.enabled && (now - rec.stableSince) >= GAMES_BUTTON_STILL_MS)
    }

    function startPointerPress(el, event) {
      if (event && event === lastDownEvent) return
      lastDownEvent = event ?? null
      pointerHeld += 1
      const now = performance.now()
      syncAll(now)
      if (el && records.has(el)) {
        const rec = records.get(el)
        activePress = {
          control: el,
          kind: 'pointer',
          allowed: isReady(el, now),
          startedAt: now,
          meaning: rec.meaning,
          pos: rec.pos,
          generation: pressGen
        }
      } else {
        activePress = { control: null, kind: 'pointer', allowed: false, startedAt: now, meaning: '', pos: null, generation: pressGen }
      }
    }

    function endPointerPress(event) {
      if (event && event === lastUpEvent) return
      lastUpEvent = event ?? null
      if (pointerHeld > 0) pointerHeld -= 1
    }

    function cancelPress() {
      pointerHeld = 0
      activePress = { control: null, kind: 'pointer', allowed: false, startedAt: performance.now(), meaning: '', pos: null, generation: pressGen }
    }

    function startKeyPress(el, event) {
      if (!event || (event.key !== 'Enter' && event.key !== ' ')) return
      if (event === lastDownEvent) return
      lastDownEvent = event
      const now = performance.now()
      if (event.repeat) {
        event.preventDefault?.()
        if (event.key === 'Enter') {
          activePress = { control: el, kind: 'key', key: 'Enter', allowed: false, startedAt: now, meaning: '', pos: null, generation: pressGen }
        }
        return
      }
      syncAll(now)
      if (el && records.has(el)) {
        const rec = records.get(el)
        const allowed = isReady(el, now)
        if (!allowed) event.preventDefault?.()
        activePress = {
          control: el,
          kind: 'key',
          key: event.key,
          allowed,
          startedAt: now,
          meaning: rec.meaning,
          pos: rec.pos,
          generation: pressGen
        }
      }
    }

    function endKeyPress(event) {
      if (event?.key === 'Enter' && activePress?.kind === 'key' && activePress.key === 'Enter' && !activePress.allowed) {
        activePress = null
      }
    }

    const onBodyPointerDown = event => {
      const targetBtn = event?.target?.closest?.('button') ?? null
      startPointerPress(records.has(targetBtn) ? targetBtn : null, event)
    }
    const onBodyPointerUp = event => endPointerPress(event)
    const onBodyPointerCancel = () => cancelPress()
    const onBodyKeyDown = event => {
      const targetBtn = event?.target?.closest?.('button') ?? null
      if (targetBtn && records.has(targetBtn)) {
        startKeyPress(targetBtn, event)
      }
    }
    const onBodyKeyUp = event => endKeyPress(event)
    const onResize = () => syncAll(performance.now())

    document.body?.addEventListener?.('pointerdown', onBodyPointerDown, true)
    document.body?.addEventListener?.('pointerup', onBodyPointerUp, true)
    document.body?.addEventListener?.('pointercancel', onBodyPointerCancel, true)
    document.body?.addEventListener?.('keydown', onBodyKeyDown, true)
    document.body?.addEventListener?.('keyup', onBodyKeyUp, true)
    window?.addEventListener?.('resize', onResize)
    if (typeof ResizeObserver === 'function' && main) {
      resizeObserver = new ResizeObserver(() => syncAll(performance.now()))
      resizeObserver.observe(main)
    }

    return {
      register(el, { key, getMeaning, onActivate }) {
        const now = performance.now()
        const meaningFn = getMeaning ?? (() => (key ?? '') + '|' + (el.textContent ?? ''))
        const rec = {
          key: key ?? '',
          getMeaning: meaningFn,
          visible: false,
          enabled: false,
          meaning: meaningFn(),
          pos: null,
          stableSince: now
        }
        records.set(el, rec)
        syncRecord(el, rec, now)
        rec.stableSince = now

        el.addEventListener('pointerdown', event => startPointerPress(el, event))
        el.addEventListener('pointerup', event => endPointerPress(event))
        el.addEventListener('pointercancel', () => cancelPress())
        el.addEventListener('keydown', event => startKeyPress(el, event))
        el.addEventListener('keyup', event => endKeyPress(event))
        el.addEventListener('click', event => {
          pointerHeld = 0
          const clickNow = performance.now()
          syncAll(clickNow)
          const currentRec = records.get(el)
          const press = event?.detail === 0 && (activePress?.control !== el || activePress?.kind === 'pointer')
            ? null
            : activePress
          activePress = null
          let allowed = false
          if (press) {
            allowed = press.allowed &&
              press.control === el &&
              press.generation === pressGen &&
              Boolean(currentRec && currentRec.visible && currentRec.enabled) &&
              currentRec.meaning === press.meaning &&
              !posMoved(currentRec.pos, press.pos) &&
              currentRec.stableSince <= press.startedAt
          } else {
            allowed = isReady(el, clickNow)
          }
          if (!allowed) {
            event?.preventDefault?.()
            return
          }
          currentRec.stableSince = clickNow
          onActivate?.(el, event)
        })
        return el
      },
      unregister(el) {
        if (!el) return
        records.delete(el)
        if (activePress?.control === el) activePress = null
      },
      syncAll,
      resetAll,
      stop() {
        resizeObserver?.disconnect()
        resizeObserver = null
        document.body?.removeEventListener?.('pointerdown', onBodyPointerDown, true)
        document.body?.removeEventListener?.('pointerup', onBodyPointerUp, true)
        document.body?.removeEventListener?.('pointercancel', onBodyPointerCancel, true)
        document.body?.removeEventListener?.('keydown', onBodyKeyDown, true)
        document.body?.removeEventListener?.('keyup', onBodyKeyUp, true)
        window?.removeEventListener?.('resize', onResize)
        records.clear()
        activePress = null
        pointerHeld = 0
      }
    }
  }

  const guard = createGuard()

  function guardedButton(text, key, onActivate, className, getMeaning) {
    const control = node('button', text, className)
    control.type = 'button'
    if (key) control.dataset.control = key
    guard.register(control, { key, getMeaning, onActivate })
    return control
  }

  const view = {
    active: true,
    loaded: false,
    configured: Boolean(viewer.games),
    available: false,
    serverDown: false,
    guestUrl: null,
    justOpenedUntil: 0,
    state: null,
    stateAge: 0,
    fetchedAt: performance.now(),
    gamesSeq: 0,
    gamesRefreshing: false,
    gamesTimer: null,
    tvLoaded: false,
    tvAvailable: false,
    tvServerDown: false,
    tvState: null,
    tvStateAge: 0,
    tvFetchedAt: performance.now(),
    tvSeq: 0,
    tvRefreshing: false,
    tvTimer: null,
    pendingKeys: new Map(),
    settingSeq: 0,
    actionBusy: false,
    feedback: null,
    feedbackTimer: null,
    activeDialog: null,
    packSignature: '',
    packButtons: new Map(),
    playerRows: new Map(),
    playerOwnerMounted: viewer.role === 'owner'
  }

  // Single state machine and cancel path for the 3-step "Start on the TV" flow.
  const startFlow = {
    runId: 0,
    active: false,
    phase: 'idle', // idle | asking-return | confirm-return | return-go | waiting-live | asking-game | game-go
    ticket: null,
    returnTicketId: null,
    gameTicketId: null,
    waitStartedAt: 0,
    waitTimer: null,
    question: null,
    questionTimer: null,
    lostReply: false,
    checkedGoOnce: false,
    sawInState: false,
    sawUnavailable: false,
    goSentAt: 0,
    prevLastId: null
  }

  function clearFeedbackTimer() {
    clearTimeout(view.feedbackTimer)
    view.feedbackTimer = null
  }

  function setFeedback(text, tone = 'status', { sticky = false } = {}) {
    clearFeedbackTimer()
    if (!text) {
      view.feedback = null
    } else {
      view.feedback = { text, tone, sticky, at: performance.now() }
      if (!sticky) {
        view.feedbackTimer = setTimeout(() => {
          view.feedbackTimer = null
          if (!view.active) return
          view.feedback = null
          render()
        }, GAMES_FEEDBACK_TTL_MS)
      }
    }
    renderFeedback()
  }

  function currentGamesView() {
    if (!view.available || !view.state) return null
    const elapsed = Math.max(0, Math.round(performance.now() - view.fetchedAt))
    if (view.stateAge + elapsed > GAMES_STATE_MAX_AGE_MS) return null
    return view.state
  }

  function currentTvView() {
    if (!view.tvAvailable || !view.tvState) return null
    const elapsed = Math.max(0, Math.round(performance.now() - view.tvFetchedAt))
    const totalStateAge = view.tvStateAge + elapsed
    if (totalStateAge > GAMES_STATE_MAX_AGE_MS) return null
    const state = view.tvState
    const readingAge = state.reading.age === null ? null : state.reading.age + elapsed
    return { state, totalStateAge, readingAge }
  }

  function isHafaLive(tv) {
    if (!tv) return false
    const { state, readingAge } = tv
    const fresh = readingAge !== null && readingAge <= GAMES_TV_READING_MAX_AGE_MS
    return fresh && state.reading.on === 'hafaTV' && state.live && state.game !== 'on'
  }

  function closeConfirmHistory(question, { fromHistory = false } = {}) {
    if (fromHistory) return
    if (question?.pushedHistory && location.hash === GAMES_CONFIRM_HASH) {
      history.back()
    } else if (location.hash === GAMES_CONFIRM_HASH) {
      history.replaceState(null, '', '/games')
    }
  }

  function clearStartQuestion({ closeDialog = true, fromHistory = false } = {}) {
    clearTimeout(startFlow.questionTimer)
    startFlow.questionTimer = null
    const q = startFlow.question
    if (!q) return
    startFlow.question = null
    guard.unregister(q.switchBtn)
    guard.unregister(q.cancelBtn)
    if (closeDialog) closeModal?.(q.content)
    closeConfirmHistory(q, { fromHistory })
  }

  function clearActionDialog({ closeDialog = true } = {}) {
    const dlg = view.activeDialog
    if (!dlg) return
    view.activeDialog = null
    guard.unregister(dlg.confirmBtn)
    guard.unregister(dlg.cancelBtn)
    if (closeDialog) closeModal?.(dlg.content)
  }

  // One cancel path for the entire 3-step "Start on the TV" flow.
  function cancelStart({ closeDialog = true, fromHistory = false, clearMessage = false } = {}) {
    startFlow.runId += 1
    clearTimeout(startFlow.waitTimer)
    startFlow.waitTimer = null
    clearStartQuestion({ closeDialog, fromHistory })
    const wasActive = startFlow.active
    startFlow.active = false
    startFlow.phase = 'idle'
    startFlow.ticket = null
    startFlow.returnTicketId = null
    startFlow.gameTicketId = null
    startFlow.waitStartedAt = 0
    startFlow.lostReply = false
    startFlow.checkedGoOnce = false
    startFlow.sawInState = false
    startFlow.sawUnavailable = false
    startFlow.goSentAt = 0
    startFlow.prevLastId = null
    if (clearMessage && view.feedback?.sticky) {
      setFeedback('')
    }
    if (wasActive && view.active) {
      guard.resetAll()
      render()
    }
  }

  function finishStart(runId, message, tone = 'status') {
    if (startFlow.runId !== runId) return
    cancelStart({ closeDialog: true, clearMessage: false })
    if (message && view.active) setFeedback(message, tone)
    if (view.active) {
      guard.resetAll()
      render()
    }
  }

  function updateStartQuestionExpiry() {
    const q = startFlow.question
    if (!q) return
    const elapsed = Math.max(0, Math.round(performance.now() - q.askSentAt))
    const remaining = q.ticket.left - elapsed
    if (remaining <= GAMES_SWITCH_CUTOFF_MS && !q.timedOut) {
      q.timedOut = true
      if (document.activeElement === q.switchBtn) {
        q.cancelBtn.focus({ preventScroll: true })
      }
      q.switchBtn.disabled = true
      q.switchBtn.hidden = true
      setTextIfChanged(q.expiredNote, 'That question ran out. Nothing was sent.')
      clearTimeout(startFlow.questionTimer)
      startFlow.questionTimer = null
      guard.syncAll()
    }
  }

  function openStartQuestion(ticket, opener, runId, askSentAt) {
    clearStartQuestion({ closeDialog: true })
    const title = node('h2', 'Switch the TV?')
    title.id = 'dialog-title'
    const prompt = node('p', 'Someone may be watching. Switch the TV to a game, whatever is on now?')
    const onNowStr = tvQuestionOnNowText(ticket.on, ticket.app)
    const onNowLine = node('p', onNowStr, 'details tv-question-on-now')
    onNowLine.hidden = !onNowStr
    const expiredNote = node('p', '', 'inline-error tv-question-expired')
    expiredNote.role = 'status'

    const switchBtn = node('button', 'Switch', 'primary')
    switchBtn.type = 'button'
    switchBtn.dataset.control = 'games-confirm-switch'
    const cancelBtn = node('button', 'Cancel')
    cancelBtn.type = 'button'
    cancelBtn.dataset.control = 'games-confirm-cancel'

    const actions = node('div', '', 'actions')
    actions.append(cancelBtn, switchBtn)
    const contentBox = box(title, prompt, onNowLine, expiredNote, actions)

    let pushedHistory = false
    if (location.hash !== GAMES_CONFIRM_HASH) {
      history.pushState({ gamesConfirm: true }, '', '/games' + GAMES_CONFIRM_HASH)
      pushedHistory = true
    }

    const q = {
      ticket,
      runId,
      askSentAt,
      pushedHistory,
      timedOut: false,
      content: contentBox,
      switchBtn,
      cancelBtn,
      expiredNote
    }
    startFlow.question = q
    startFlow.phase = 'confirm-return'

    guard.register(switchBtn, {
      key: 'games-confirm-switch',
      getMeaning: () => 'games-confirm-switch:' + (startFlow.question?.ticket.id ?? ''),
      onActivate: () => {
        updateStartQuestionExpiry()
        if (!view.active || startFlow.runId !== runId || startFlow.question !== q || q.timedOut) return
        const chosen = q.ticket
        clearStartQuestion({ closeDialog: true, fromHistory: false })
        guard.resetAll()
        void sendStartGo(chosen, runId, 'return')
      }
    })

    guard.register(cancelBtn, {
      key: 'games-confirm-cancel',
      getMeaning: () => 'games-confirm-cancel:' + (startFlow.question?.ticket.id ?? ''),
      onActivate: () => {
        if (startFlow.question !== q) return
        cancelStart({ closeDialog: true, clearMessage: true })
      }
    })

    const elapsedSinceAsk = Math.max(0, Math.round(performance.now() - askSentAt))
    const cutoffDelay = Math.max(0, ticket.left - GAMES_SWITCH_CUTOFF_MS - elapsedSinceAsk)
    if (cutoffDelay === 0) {
      updateStartQuestionExpiry()
    } else {
      startFlow.questionTimer = setTimeout(() => {
        if (!view.active || startFlow.question !== q) return
        updateStartQuestionExpiry()
      }, cutoffDelay)
    }

    openModal?.(opener, contentBox, {
      focus: () => cancelBtn.focus({ preventScroll: true }),
      discard: () => {
        if (startFlow.question === q) {
          cancelStart({ closeDialog: false, clearMessage: true })
        }
      }
    })
    guard.resetAll()
  }

  async function beginStartOnTv(opener) {
    if (!view.active || startFlow.active || view.actionBusy) return
    const g = currentGamesView()
    if (!g || g.room) return
    const tv = currentTvView()
    if (!tv) return
    const { state, readingAge } = tv
    if (!state.actions.includes('game')) return
    if (state.game === 'down') {
      setFeedback("Games aren't ready. Try again in a minute.", 'error')
      return
    }
    const staleReading = state.reading.on !== 'unreachable' && state.reading.on !== 'needsPairing' &&
      (readingAge === null || readingAge > GAMES_TV_READING_MAX_AGE_MS)
    if (GAMES_CANT_ACT_ON.has(state.reading.on) || state.busy || staleReading) return
    if (state.reading.on === 'game' || state.game === 'on') {
      setFeedback('The game is on the TV. Scan the code there, or play on this phone.', 'status')
      void refreshGames('background')
      return
    }

    const runId = ++startFlow.runId
    startFlow.active = true
    startFlow.ticket = null
    startFlow.returnTicketId = null
    startFlow.gameTicketId = null
    startFlow.lostReply = false
    startFlow.checkedGoOnce = false
    startFlow.sawInState = false
    startFlow.sawUnavailable = false
    startFlow.prevLastId = state.last?.id ?? null

    if (isHafaLive(tv)) {
      await askGameAndGo(runId, { allowFallbackToReturn: true, opener })
      return
    }

    if (!state.actions.includes('return')) {
      finishStart(runId, 'Press Home on the TV remote first.', 'error')
      return
    }

    await askReturnForGame(runId, opener)
  }

  async function askReturnForGame(runId, opener) {
    if (!view.active || startFlow.runId !== runId) return
    startFlow.phase = 'asking-return'
    const askSentAt = performance.now()
    setFeedback('Checking the TV…', 'status', { sticky: true })
    render()
    try {
      const reply = await api('/api/tv/return', {})
      if (!view.active || startFlow.runId !== runId) return
      if ('refused' in reply) {
        if (reply.refused === 'alreadyOpen') {
          await askGameAndGo(runId, { allowFallbackToReturn: false, opener })
          return
        }
        finishStart(runId, tvRefusalMessage(reply.refused, 'return'), 'error')
        void refreshTv('background')
        return
      }
      const ticket = reply.ticket
      startFlow.ticket = ticket
      if (!ticket.question) {
        // Hafa TV became live while asking; skip Return and ask for game directly.
        startFlow.ticket = null
        await askGameAndGo(runId, { allowFallbackToReturn: false, opener })
        return
      }
      setFeedback('')
      render()
      openStartQuestion(ticket, opener, runId, askSentAt)
    } catch (error) {
      if (!view.active || startFlow.runId !== runId) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      const msg = error.status === undefined
        ? "Couldn't reach Hafa TV. Nothing was sent."
        : error.status === 503 && error.message === 'slow-down'
          ? 'The TV is busy. Try again in a few seconds.'
          : error.message === 'slow-down'
            ? 'Wait a minute and try again.'
            : "Couldn't send it. Nothing was sent."
      finishStart(runId, msg, 'error')
    }
  }

  async function askGameAndGo(runId, { allowFallbackToReturn = false, opener = null } = {}) {
    if (!view.active || startFlow.runId !== runId) return
    startFlow.phase = 'asking-game'
    setFeedback('Opening games on the TV…', 'status', { sticky: true })
    render()
    try {
      const reply = await api('/api/tv/game', {})
      if (!view.active || startFlow.runId !== runId) return
      if ('refused' in reply) {
        if (reply.refused === 'notLive') {
          if (allowFallbackToReturn && view.tvState?.actions?.includes('return')) {
            await askReturnForGame(runId, opener)
            return
          }
          finishStart(
            runId,
            allowFallbackToReturn
              ? 'Press Home on the TV remote first.'
              : "Hafa TV didn't stay open. Try again once Hafa TV is on.",
            'error'
          )
          void refreshTv('background')
          return
        }
        finishStart(runId, tvRefusalMessage(reply.refused, 'game'), 'error')
        void refreshTv('background')
        return
      }
      const ticket = reply.ticket
      startFlow.ticket = ticket
      if (ticket.question) {
        // Never send a game launch silently when Hafa TV isn't live.
        finishStart(runId, 'The TV changed first. Nothing was sent.', 'error')
        void refreshTv('background')
        return
      }
      await sendStartGo(ticket, runId, 'game')
    } catch (error) {
      if (!view.active || startFlow.runId !== runId) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      const msg = error.status === undefined
        ? "Couldn't reach Hafa TV. Nothing was sent."
        : error.status === 503 && error.message === 'slow-down'
          ? 'The TV is busy. Try again in a few seconds.'
          : error.message === 'slow-down'
            ? 'Wait a minute and try again.'
            : "Games didn't open. Try again in a few seconds."
      finishStart(runId, msg, 'error')
    }
  }

  async function sendStartGo(ticket, runId, what) {
    if (!view.active || startFlow.runId !== runId) return
    startFlow.phase = what === 'return' ? 'return-go' : 'game-go'
    if (what === 'return') startFlow.returnTicketId = ticket.id
    else startFlow.gameTicketId = ticket.id
    startFlow.lostReply = false
    startFlow.checkedGoOnce = false
    startFlow.sawInState = false
    startFlow.sawUnavailable = false
    startFlow.goSentAt = performance.now()
    startFlow.prevLastId = view.tvState?.last?.id ?? null
    setFeedback('Opening games on the TV…', 'status', { sticky: true })
    render()
    try {
      const reply = await api('/api/tv/go', { ticket: ticket.id })
      if (!view.active || startFlow.runId !== runId) return
      startFlow.checkedGoOnce = true
      handleStartGoResult(reply.result, runId, what)
    } catch (error) {
      if (!view.active || startFlow.runId !== runId) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      if (error.status === 404 && error.message === 'invalid-ticket') {
        finishStart(runId, 'That question is no longer open. Nothing was sent.', 'error')
        return
      }
      if (error.status === 429 && error.message === 'slow-down') {
        finishStart(runId, 'Wait a minute and try again.', 'error')
        return
      }
      // Reply lost after go: check state and at most one idempotent /api/tv/go check for the SAME ticket.
      startFlow.lostReply = true
      setFeedback('Checking what happened…', 'status', { sticky: true })
      render()
      void refreshTv('background')
    }
  }

  async function checkLostStartGoOnce(runId, what, ticketId) {
    if (!view.active || startFlow.runId !== runId || startFlow.checkedGoOnce) return
    startFlow.checkedGoOnce = true
    try {
      const reply = await api('/api/tv/go', { ticket: ticketId })
      if (!view.active || startFlow.runId !== runId) return
      startFlow.lostReply = false
      handleStartGoResult(reply.result, runId, what)
    } catch (error) {
      if (!view.active || startFlow.runId !== runId) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      finishStart(runId, 'This may have been sent. Look at the TV before trying again.', 'error')
    }
  }

  function enterWaitForHafaLive(runId) {
    if (!view.active || startFlow.runId !== runId) return
    startFlow.phase = 'waiting-live'
    startFlow.waitStartedAt = performance.now()
    setFeedback('Opening games on the TV…', 'status', { sticky: true })
    render()
    clearTimeout(startFlow.waitTimer)
    startFlow.waitTimer = setTimeout(() => {
      startFlow.waitTimer = null
      if (!view.active || startFlow.runId !== runId || startFlow.phase !== 'waiting-live') return
      finishStart(runId, "Hafa TV didn't come back in time. Try again once Hafa TV is on.", 'error')
    }, GAMES_RETURN_WAIT_MS)
    void refreshTv('background')
  }

  function handleStartGoResult(result, runId, what) {
    if (!view.active || startFlow.runId !== runId) return
    if (result.outcome === 'working') {
      setFeedback('Opening games on the TV…', 'status', { sticky: true })
      render()
      void refreshTv('background')
      return
    }
    if (what === 'return') {
      if (result.outcome === 'alreadyLive' || result.outcome === 'opened') {
        void askGameAndGo(runId, { allowFallbackToReturn: false })
        return
      }
      if (result.outcome === 'throughHome') {
        enterWaitForHafaLive(runId)
        return
      }
      finishStart(runId, tvOutcomeMessage(result, 'return'), 'error')
      return
    }
    // what === 'game'
    if (result.outcome === 'opened') {
      view.justOpenedUntil = performance.now() + 10_000
      finishStart(runId, tvOutcomeMessage(result, 'game'), 'status')
      void refreshGames('background')
      void refreshTv('background')
      return
    }
    finishStart(runId, tvOutcomeMessage(result, 'game'), 'error')
  }

  function stepStartFromTv(data, sentAt) {
    if (!startFlow.active || !view.active) return
    const runId = startFlow.runId
    if (!data.available || !data.state) {
      if (startFlow.phase === 'return-go' || startFlow.phase === 'game-go') {
        startFlow.sawUnavailable = true
        setFeedback('Checking what happened…', 'status', { sticky: true })
      }
      return
    }
    const state = data.state
    const reportedAge = typeof data.stateAge === 'number' ? data.stateAge : 0
    const stateOriginAt = sentAt - reportedAge

    if (startFlow.phase === 'return-go' || startFlow.phase === 'game-go') {
      const what = startFlow.phase === 'return-go' ? 'return' : 'game'
      const ticketId = what === 'return' ? startFlow.returnTicketId : startFlow.gameTicketId
      const last = state.last
      if (last && last.id === ticketId) {
        startFlow.sawInState = true
        startFlow.lostReply = false
        if (last.outcome !== 'working') {
          handleStartGoResult(last, runId, what)
        }
        return
      }
      if (startFlow.lostReply && !state.busy) {
        void checkLostStartGoOnce(runId, what, ticketId)
        return
      }
      if (!startFlow.lostReply && startFlow.checkedGoOnce && !state.busy &&
          (startFlow.sawInState || startFlow.sawUnavailable || stateOriginAt >= startFlow.goSentAt)) {
        finishStart(runId, 'This may have been sent. Look at the TV before trying again.', 'error')
      }
      return
    }

    if (startFlow.phase === 'waiting-live') {
      if (performance.now() - startFlow.waitStartedAt >= GAMES_RETURN_WAIT_MS) {
        finishStart(runId, "Hafa TV didn't come back in time. Try again once Hafa TV is on.", 'error')
        return
      }
      const reading = state.reading
      const readingFresh = reading.age !== null && reading.age <= GAMES_TV_READING_MAX_AGE_MS
      if (reading.on === 'game' || state.game === 'on') {
        finishStart(runId, 'The game is on the TV. Scan the code there, or play on this phone.', 'status')
        void refreshGames('background')
        return
      }
      if (reading.on === 'needsPairing') {
        finishStart(runId, "The TV needs pairing again. That's done on the Mac mini.", 'error')
        return
      }
      if (readingFresh && reading.on === 'off') {
        finishStart(runId, "The TV turned off. Games weren't started.", 'error')
        return
      }
      if (readingFresh && reading.on === 'otherInput') {
        finishStart(runId, "The TV switched to another input. Games weren't started.", 'error')
        return
      }
      if (readingFresh && reading.on === 'app' && reading.app) {
        finishStart(runId, 'Someone opened ' + reading.app + ". Games weren't started.", 'error')
        return
      }
      if (state.last && state.last.id !== startFlow.returnTicketId &&
          state.last.id !== startFlow.prevLastId &&
          state.last.what !== 'return' && state.last.what !== 'game') {
        finishStart(runId, "Someone else used the TV. Games weren't started.", 'error')
        return
      }
      if (readingFresh && reading.on === 'hafaTV' && state.live && !state.busy) {
        clearTimeout(startFlow.waitTimer)
        startFlow.waitTimer = null
        void askGameAndGo(runId, { allowFallbackToReturn: false })
      }
    }
  }

  // --- Games settings & operator actions ---

  async function applySetting(key, value) {
    if (!view.active || !currentGamesView()) return
    const seq = ++view.settingSeq
    view.pendingKeys.set(key, seq)
    view.gamesSeq += 1
    view.gamesRefreshing = false
    renderSettings()
    try {
      const next = await api('/api/games/set', { key, value })
      if (!view.active) return
      if (view.pendingKeys.get(key) === seq) view.pendingKeys.delete(key)
      view.serverDown = false
      view.available = true
      view.state = next
      view.stateAge = 0
      view.fetchedAt = performance.now()
      view.gamesSeq += 1
      render()
    } catch (error) {
      if (!view.active) return
      if (view.pendingKeys.get(key) === seq) view.pendingKeys.delete(key)
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      setFeedback(gameRefusalMessage(error, view.state?.settings), 'error')
      render()
      void refreshGames('background')
    }
  }

  async function runStageAction(path, payload, { successMessage = '', closeDlg = null } = {}) {
    if (!view.active || view.actionBusy) return
    view.actionBusy = true
    view.gamesSeq += 1
    view.gamesRefreshing = false
    render()
    try {
      const next = await api(path, payload)
      if (!view.active) return
      if (closeDlg) clearActionDialog({ closeDialog: true })
      view.serverDown = false
      view.available = true
      view.state = next
      view.stateAge = 0
      view.fetchedAt = performance.now()
      view.gamesSeq += 1
      if (successMessage) setFeedback(successMessage, 'status')
      else if (view.feedback?.tone === 'error') setFeedback('')
      render()
    } catch (error) {
      if (!view.active) return
      if (closeDlg) clearActionDialog({ closeDialog: true })
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      setFeedback(gameRefusalMessage(error, view.state?.settings), 'error')
      void refreshGames('background')
    } finally {
      view.actionBusy = false
      if (view.active) {
        guard.resetAll()
        render()
      }
    }
  }

  function openConfirmAction({ opener, titleText, bodyText, confirmLabel, confirmClass = 'danger', keyPrefix, onConfirm }) {
    clearActionDialog({ closeDialog: true })
    const title = node('h2', titleText)
    title.id = 'dialog-title'
    const desc = node('p', bodyText)
    const cancelBtn = node('button', 'Cancel')
    cancelBtn.type = 'button'
    cancelBtn.dataset.control = keyPrefix + '-cancel'
    const confirmBtn = node('button', confirmLabel, confirmClass)
    confirmBtn.type = 'button'
    confirmBtn.dataset.control = keyPrefix + '-confirm'
    const actions = node('div', '', 'actions')
    actions.append(cancelBtn, confirmBtn)
    const contentBox = box(title, desc, actions)
    const dlg = { content: contentBox, confirmBtn, cancelBtn }
    view.activeDialog = dlg

    guard.register(confirmBtn, {
      key: keyPrefix + '-confirm',
      onActivate: () => {
        if (!view.active || view.activeDialog !== dlg || view.actionBusy) return
        void onConfirm(dlg)
      }
    })
    guard.register(cancelBtn, {
      key: keyPrefix + '-cancel',
      onActivate: () => {
        if (view.activeDialog !== dlg) return
        clearActionDialog({ closeDialog: true })
      }
    })

    openModal?.(opener, contentBox, {
      focus: () => cancelBtn.focus({ preventScroll: true }),
      discard: () => {
        if (view.activeDialog === dlg) clearActionDialog({ closeDialog: false })
      }
    })
    guard.resetAll()
  }

  function promptRemovePlayer(playerId, displayName, stage, opener) {
    if (!view.active || viewer.role !== 'owner' || view.actionBusy) return
    openConfirmAction({
      opener,
      titleText: 'Remove ' + displayName + '?',
      bodyText: displayName + ' will be removed from this game.',
      confirmLabel: 'Remove',
      confirmClass: 'danger',
      keyPrefix: 'games-remove-player',
      onConfirm: dlg => runStageAction('/api/games/remove', { playerId, stage }, {
        successMessage: displayName + ' removed.',
        closeDlg: dlg
      })
    })
  }

  function promptEndGame(stage, opener) {
    if (!view.active || viewer.role !== 'owner' || view.actionBusy) return
    openConfirmAction({
      opener,
      titleText: 'End game?',
      bodyText: 'This closes the game on the TV for everyone.',
      confirmLabel: 'End game',
      confirmClass: 'danger',
      keyPrefix: 'games-end-game',
      onConfirm: dlg => runStageAction('/api/games/end', { stage }, {
        successMessage: 'Game ended.',
        closeDlg: dlg
      })
    })
  }

  // --- Persistent DOM skeleton (no 1-second rebuilds) ---

  const heading = node('h1', 'Games')
  const refreshButton = guardedButton('Refresh', 'games-refresh', () => {
    void refreshGames('manual')
    if (view.configured) void refreshTv('manual')
  })
  const header = node('div', '', 'heading')
  header.append(heading, refreshButton)

  const subtitle = node('p', 'Checking games…', 'games-sub')

  const feedbackLine = node('p', '', 'games-feedback')
  feedbackLine.role = 'status'

  const notConfiguredPanel = panel(
    node('p', "Games aren't set up on this Hafa TV yet.")
  )
  notConfiguredPanel.classList.add('games-empty-panel')
  notConfiguredPanel.hidden = true

  const unavailableNotice = node('p', '', 'inline-error games-unavailable')
  unavailableNotice.role = 'status'
  unavailableNotice.hidden = true

  const content = node('div', '', 'stack games-content')
  content.hidden = true

  // Persistent direct link to the guest game page (never opened after an await on iPhone).
  const guestLinkWrap = node('div', '', 'games-guest-wrap')
  guestLinkWrap.hidden = true
  const guestLink = node('a', 'Play on this phone', 'games-play-link')
  guestLink.target = '_blank'
  guestLink.rel = 'noopener noreferrer'
  guestLinkWrap.append(guestLink)

  // Turn banner during Draw and Guess.
  const turnLine = node('p', '', 'games-turn')
  turnLine.hidden = true

  // Players / Scores panel.
  const playersHeading = node('h2', 'Players')
  const playersEmpty = node('p', 'No players yet. Scan the code on the TV to join.', 'details')
  const playersList = node('ul', '', 'rows games-players')
  const playersPanel = panel(playersHeading, playersEmpty, playersList)
  playersPanel.hidden = true

  // Owner turn controls (Skip turn — mounted only for owners).
  let ownerSkipBar = null
  let skipButton = null
  let ownerEndBar = null
  let endButton = null

  function mountOwnerControls() {
    if (!ownerSkipBar) {
      skipButton = guardedButton(
        'Skip turn',
        'games-skip',
        () => {
          const room = currentGamesView()?.room
          if (!room || !room.canSkip || viewer.role !== 'owner') return
          void runStageAction('/api/games/skip', { stage: room.stage }, { successMessage: 'Turn skipped.' })
        },
        'games-skip-button',
        () => 'games-skip:' + (currentGamesView()?.room?.stage ?? '')
      )
      ownerSkipBar = node('div', '', 'actions games-owner-skip')
      ownerSkipBar.hidden = true
      ownerSkipBar.append(skipButton)
      playersPanel.append(ownerSkipBar)
    }
    if (!ownerEndBar) {
      endButton = guardedButton(
        'End game',
        'games-end',
        opener => {
          const room = currentGamesView()?.room
          if (!room || viewer.role !== 'owner') return
          promptEndGame(room.stage, opener)
        },
        'danger games-end-button',
        () => 'games-end:' + (currentGamesView()?.room?.stage ?? '')
      )
      ownerEndBar = node('div', '', 'actions games-owner-end')
      ownerEndBar.hidden = true
      ownerEndBar.append(endButton)
      content.append(ownerEndBar)
    }
  }

  function unmountOwnerControls() {
    const hadFocus = Boolean(
      ownerSkipBar?.contains(document.activeElement) ||
      ownerEndBar?.contains(document.activeElement)
    )
    if (skipButton) guard.unregister(skipButton)
    if (endButton) guard.unregister(endButton)
    ownerSkipBar?.remove()
    ownerEndBar?.remove()
    ownerSkipBar = skipButton = ownerEndBar = endButton = null
    if (hadFocus) refreshButton.focus({ preventScroll: true })
  }

  // Settings cards (matches games-setup-draft.html).
  const settingsWrap = node('div', '', 'stack games-settings')
  const settingsNote = node('p', 'Changes apply to the next game.', 'details games-settings-note')
  settingsNote.hidden = true

  // Game card
  const gameSeg = node('div', '', 'games-seg')
  gameSeg.setAttribute('role', 'group')
  gameSeg.setAttribute('aria-label', 'Game')
  const gameButtons = new Map()
  for (const [value, label] of [['match', 'Picture Match-Up'], ['draw', 'Draw and Guess']]) {
    const btn = guardedButton(label, 'games-set-game:' + value, () => void applySetting('game', value), 'games-seg-btn')
    btn.setAttribute('aria-pressed', 'false')
    gameButtons.set(value, btn)
    gameSeg.append(btn)
  }
  const gameCard = node('section', '', 'games-card')
  gameCard.append(node('p', 'Game', 'games-card-label'), gameSeg)

  // Cards (pack) card — hidden when <= 1 pack or Draw and Guess
  const packSeg = node('div', '', 'games-seg')
  packSeg.setAttribute('role', 'group')
  packSeg.setAttribute('aria-label', 'Cards')
  const packCard = node('section', '', 'games-card')
  packCard.hidden = true
  packCard.append(node('p', 'Cards', 'games-card-label'), packSeg)

  // Length card — both groups mounted, toggled via hidden (zero DOM churn)
  const matchLengthSeg = node('div', '', 'games-seg')
  matchLengthSeg.setAttribute('role', 'group')
  matchLengthSeg.setAttribute('aria-label', 'Length')
  const matchLengthButtons = new Map()
  for (const [value, label] of [['short', 'Short'], ['normal', 'Normal'], ['long', 'Long']]) {
    const btn = guardedButton(label, 'games-set-matchLength:' + value, () => void applySetting('matchLength', value), 'games-seg-btn')
    btn.setAttribute('aria-pressed', 'false')
    matchLengthButtons.set(value, btn)
    matchLengthSeg.append(btn)
  }

  const drawLengthSeg = node('div', '', 'games-seg')
  drawLengthSeg.setAttribute('role', 'group')
  drawLengthSeg.setAttribute('aria-label', 'Length')
  drawLengthSeg.hidden = true
  const drawLengthButtons = new Map()
  for (const [value, label] of [['once', 'One drawing each'], ['twice', 'Two drawings each']]) {
    const btn = guardedButton(label, 'games-set-drawLength:' + value, () => void applySetting('drawLength', value), 'games-seg-btn')
    btn.setAttribute('aria-pressed', 'false')
    drawLengthButtons.set(value, btn)
    drawLengthSeg.append(btn)
  }

  const lengthCard = node('section', '', 'games-card')
  lengthCard.append(node('p', 'Length', 'games-card-label'), matchLengthSeg, drawLengthSeg)

  // Time to answer card
  const timeSeg = node('div', '', 'games-seg')
  timeSeg.setAttribute('role', 'group')
  timeSeg.setAttribute('aria-label', 'Time to answer')
  const timeButtons = new Map()
  for (const [value, label] of [['relaxed', 'Relaxed'], ['normal', 'Normal']]) {
    const btn = guardedButton(label, 'games-set-time:' + value, () => void applySetting('time', value), 'games-seg-btn')
    btn.setAttribute('aria-pressed', 'false')
    timeButtons.set(value, btn)
    timeSeg.append(btn)
  }
  const timeCard = node('section', '', 'games-card')
  timeCard.append(node('p', 'Time to answer', 'games-card-label'), timeSeg)

  settingsWrap.append(settingsNote, gameCard, packCard, lengthCard, timeCard)

  // Primary CTA ("Start on the TV" / "Start game" / "Play again") + hint.
  const ctaButton = guardedButton(
    'Start on the TV',
    'games-cta',
    opener => {
      const g = currentGamesView()
      if (!g) return
      if (!g.room) {
        void beginStartOnTv(opener)
      } else if (g.room.status === 'lobby' || g.room.status === 'results') {
        const stage = g.room.stage
        void runStageAction('/api/games/start', { stage })
      }
    },
    'primary games-cta',
    () => {
      const g = currentGamesView()
      if (!g) return 'games-cta:none'
      if (!g.room) return 'games-cta:tv'
      return 'games-cta:' + g.room.status + ':' + g.room.stage
    }
  )
  const ctaHint = node('p', '', 'details games-cta-hint')
  ctaHint.hidden = true

  content.append(guestLinkWrap, turnLine, playersPanel, settingsWrap, ctaButton, ctaHint)

  // --- Rendering functions (surgical updates, never destroying focused nodes) ---

  function renderFeedback() {
    const fb = view.feedback
    if (!fb || !fb.text) {
      setTextIfChanged(feedbackLine, '')
      feedbackLine.classList.toggle('inline-error', false)
      feedbackLine.classList.toggle('tv-status', false)
      return
    }
    setTextIfChanged(feedbackLine, fb.text)
    feedbackLine.classList.toggle('inline-error', fb.tone === 'error')
    feedbackLine.classList.toggle('tv-status', fb.tone !== 'error')
  }

  function renderPacks(state) {
    const showPacks = state.settings.game === 'match' && state.packs.length > 1
    if (!showPacks) {
      const hadFocus = packCard.contains(document.activeElement)
      packCard.hidden = true
      if (hadFocus) gameButtons.get(state.settings.game)?.focus({ preventScroll: true })
      return
    }
    packCard.hidden = false
    const sig = state.packs.map(p => p.id + ':' + p.title).join('\n')
    if (view.packSignature !== sig) {
      const focusedId = Array.from(view.packButtons.entries()).find(([, btn]) => btn === document.activeElement)?.[0] ?? null
      for (const btn of view.packButtons.values()) guard.unregister(btn)
      view.packButtons.clear()
      const nodes = []
      for (const pack of state.packs) {
        const btn = guardedButton(pack.title, 'games-set-pack:' + pack.id, () => void applySetting('pack', pack.id), 'games-seg-btn')
        btn.setAttribute('aria-pressed', 'false')
        view.packButtons.set(pack.id, btn)
        nodes.push(btn)
      }
      packSeg.replaceChildren(...nodes)
      view.packSignature = sig
      if (focusedId) {
        const target = view.packButtons.get(focusedId) ?? nodes[0] ?? refreshButton
        target.focus({ preventScroll: true })
      }
    }
    const disabled = view.pendingKeys.has('pack')
    for (const [id, btn] of view.packButtons) {
      const on = state.settings.pack === id
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on))
      setAriaDisabled(btn, disabled)
    }
  }

  function renderSettings() {
    const state = currentGamesView()
    if (!state) return
    const { settings, room } = state
    settingsNote.hidden = room?.status !== 'playing'

    const gameDisabled = view.pendingKeys.has('game')
    for (const [val, btn] of gameButtons) {
      const on = settings.game === val
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on))
      setAriaDisabled(btn, gameDisabled)
    }

    renderPacks(state)

    const isDraw = settings.game === 'draw'
    if (isDraw && matchLengthSeg.contains(document.activeElement)) {
      drawLengthButtons.get(settings.drawLength)?.focus({ preventScroll: true })
    } else if (!isDraw && drawLengthSeg.contains(document.activeElement)) {
      matchLengthButtons.get(settings.matchLength)?.focus({ preventScroll: true })
    }
    matchLengthSeg.hidden = isDraw
    drawLengthSeg.hidden = !isDraw

    const matchDisabled = view.pendingKeys.has('matchLength')
    for (const [val, btn] of matchLengthButtons) {
      const on = settings.matchLength === val
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on))
      setAriaDisabled(btn, matchDisabled)
    }

    const drawDisabled = view.pendingKeys.has('drawLength')
    for (const [val, btn] of drawLengthButtons) {
      const on = settings.drawLength === val
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on))
      setAriaDisabled(btn, drawDisabled)
    }

    const timeDisabled = view.pendingKeys.has('time')
    for (const [val, btn] of timeButtons) {
      const on = settings.time === val
      if (btn.getAttribute('aria-pressed') !== String(on)) btn.setAttribute('aria-pressed', String(on))
      setAriaDisabled(btn, timeDisabled)
    }
  }

  function createPlayerRow(player) {
    const li = node('li')
    li.dataset.playerId = player.id
    const rowEl = node('div', '', 'row games-player-row')
    const info = node('div', '', 'games-player-info')
    const nameEl = node('strong', '', 'games-player-name')
    const metaEl = node('p', '', 'details games-player-meta')
    info.append(nameEl, metaEl)

    const right = node('div', '', 'actions games-player-right')
    const scoreEl = node('span', '', 'games-score')
    scoreEl.hidden = true
    right.append(scoreEl)

    rowEl.append(info, right)
    li.append(rowEl)
    return { li, nameEl, metaEl, right, scoreEl, removeBtn: null, currentPlayer: player }
  }

  function syncPlayerRemoveButton(rec, isOwner) {
    if (isOwner && !rec.removeBtn) {
      const btn = guardedButton(
        'Remove',
        'games-remove:' + rec.currentPlayer.id,
        opener => {
          const room = currentGamesView()?.room
          if (!room || viewer.role !== 'owner') return
          const livePlayer = room.players.find(p => p.id === rec.currentPlayer.id) ?? rec.currentPlayer
          promptRemovePlayer(livePlayer.id, playerLabel(livePlayer), room.stage, opener)
        },
        'danger games-remove-btn',
        () => 'games-remove:' + rec.currentPlayer.id + ':' + (currentGamesView()?.room?.stage ?? '')
      )
      rec.removeBtn = btn
      rec.right.append(btn)
    } else if (!isOwner && rec.removeBtn) {
      const hadFocus = document.activeElement === rec.removeBtn
      guard.unregister(rec.removeBtn)
      rec.removeBtn.remove()
      rec.removeBtn = null
      if (hadFocus) refreshButton.focus({ preventScroll: true })
    }
  }

  function renderPlayers(state) {
    const room = state.room
    if (!room) {
      const hadFocus = playersPanel.contains(document.activeElement)
      playersPanel.hidden = true
      if (hadFocus) refreshButton.focus({ preventScroll: true })
      return
    }
    playersPanel.hidden = false
    setTextIfChanged(playersHeading, room.status === 'results' ? 'Scores' : 'Players')

    const ordered = room.status === 'results'
      ? [...room.players].sort((a, b) => b.score - a.score)
      : room.players

    playersEmpty.hidden = ordered.length > 0
    const isOwner = viewer.role === 'owner'
    const presentIds = new Set(ordered.map(p => p.id))

    // Remove departed players first; restore focus if a removed player's button was focused.
    let removedFocused = false
    for (const [id, rec] of [...view.playerRows]) {
      if (!presentIds.has(id)) {
        if (rec.li.contains(document.activeElement)) removedFocused = true
        if (rec.removeBtn) guard.unregister(rec.removeBtn)
        rec.li.remove()
        view.playerRows.delete(id)
      }
    }

    const showScores = room.status === 'playing' || room.status === 'results'
    for (let i = 0; i < ordered.length; i++) {
      const player = ordered[i]
      let rec = view.playerRows.get(player.id)
      if (!rec) {
        rec = createPlayerRow(player)
        view.playerRows.set(player.id, rec)
      }
      rec.currentPlayer = player

      const display = playerLabel(player)
      setTextIfChanged(rec.nameEl, display)

      const metaParts = []
      if ((player.name ?? '').trim()) metaParts.push(avatarLabel(player.avatar))
      if (player.isHost) metaParts.push('Crown')
      if (room.status === 'playing' && room.turnPlayerId === player.id) metaParts.push('Drawing')
      if (player.away) metaParts.push('Away')
      else if (!player.connected) metaParts.push('Reconnecting')
      const metaText = metaParts.join(' · ')
      setTextIfChanged(rec.metaEl, metaText)
      rec.metaEl.hidden = !metaText

      rec.scoreEl.hidden = !showScores
      if (showScores) setTextIfChanged(rec.scoreEl, player.score + ' pts')

      syncPlayerRemoveButton(rec, isOwner)
      if (rec.removeBtn) {
        setAriaDisabled(rec.removeBtn, view.actionBusy)
        rec.removeBtn.setAttribute('aria-label', 'Remove ' + display)
      }

      // Only move DOM node if order actually changed (preserves focus and scroll).
      const currentAtSlot = playersList.children[i]
      if (currentAtSlot !== rec.li) {
        if (currentAtSlot && typeof playersList.insertBefore === 'function') {
          playersList.insertBefore(rec.li, currentAtSlot)
        } else {
          playersList.append(rec.li)
        }
      }
    }

    if (removedFocused) {
      const firstRemaining = ordered.length ? view.playerRows.get(ordered[0].id)?.removeBtn : null
      ;(firstRemaining ?? refreshButton).focus({ preventScroll: true })
    }
  }

  function renderCta(state) {
    const room = state.room
    if (room?.status === 'playing') {
      const hadFocus = document.activeElement === ctaButton
      ctaButton.hidden = true
      ctaHint.hidden = true
      if (hadFocus) refreshButton.focus({ preventScroll: true })
      return
    }
    ctaButton.hidden = false
    if (!room) {
      setTextIfChanged(ctaButton, startFlow.active ? 'Opening games on the TV…' : 'Start on the TV')
      if (startFlow.active) {
        setAriaDisabled(ctaButton, true)
        ctaHint.hidden = true
        return
      }
      const tv = currentTvView()
      if (!view.tvLoaded) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, 'Checking the TV…')
        ctaHint.hidden = false
        return
      }
      if (!tv) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "The TV service isn't answering. Use the TV remote to open Games.")
        ctaHint.hidden = false
        return
      }
      const { state: tvState, readingAge } = tv
      if (!tvState.actions.includes('game')) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "Starting games from a phone isn't ready yet. Open Games on the TV with the remote.")
        ctaHint.hidden = false
        return
      }
      if (tvState.game === 'down') {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "Games aren't ready. Try again in a minute.")
        ctaHint.hidden = false
        return
      }
      const stale = tvState.reading.on !== 'unreachable' && tvState.reading.on !== 'needsPairing' &&
        (readingAge === null || readingAge > GAMES_TV_READING_MAX_AGE_MS)
      if (tvState.reading.on === 'off') {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, 'The TV is off. Turn it on with the TV remote.')
        ctaHint.hidden = false
        return
      }
      if (tvState.reading.on === 'otherInput') {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, 'The TV is on another input. Switch it back with the TV remote.')
        ctaHint.hidden = false
        return
      }
      if (tvState.reading.on === 'unreachable') {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "Can't reach the TV. Trying again.")
        ctaHint.hidden = false
        return
      }
      if (tvState.reading.on === 'needsPairing') {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "The TV needs pairing again. That's done on the Mac mini.")
        ctaHint.hidden = false
        return
      }
      if (stale) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, "Can't tell what's on right now.")
        ctaHint.hidden = false
        return
      }
      if (tvState.busy) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, 'The TV is busy. Try again in a few seconds.')
        ctaHint.hidden = false
        return
      }
      if (!isHafaLive(tv) && tvState.reading.on !== 'game' && tvState.game !== 'on' && !tvState.actions.includes('return')) {
        setAriaDisabled(ctaButton, true)
        setTextIfChanged(ctaHint, 'Press Home on the TV remote first.')
        ctaHint.hidden = false
        return
      }
      setAriaDisabled(ctaButton, false)
      setTextIfChanged(ctaHint, '')
      ctaHint.hidden = true
      return
    }

    // Lobby or Results -> "Start game" / "Play again"
    const label = room.status === 'results' ? 'Play again' : 'Start game'
    setTextIfChanged(ctaButton, label)
    const connectedCount = room.players.filter(p => p.connected).length
    const needed = room.needed
    if (connectedCount < needed) {
      setAriaDisabled(ctaButton, true)
      const reason = connectedCount === 0
        ? 'Scan the code to join first.'
        : state.settings.game === 'draw'
          ? 'Draw and Guess needs 2 players.'
          : 'Need ' + needed + ' players to start.'
      setTextIfChanged(ctaHint, reason)
      ctaHint.hidden = false
    } else {
      setAriaDisabled(ctaButton, view.actionBusy)
      setTextIfChanged(ctaHint, '')
      ctaHint.hidden = true
    }
  }

  function renderOwnerControls(state) {
    if (viewer.role !== 'owner') {
      unmountOwnerControls()
      return
    }
    mountOwnerControls()
    const room = state.room
    if (!room) {
      const hadFocus = Boolean(
        ownerSkipBar?.contains(document.activeElement) ||
        ownerEndBar?.contains(document.activeElement)
      )
      ownerSkipBar.hidden = true
      ownerEndBar.hidden = true
      if (hadFocus) refreshButton.focus({ preventScroll: true })
      return
    }
    const showSkip = room.status === 'playing' && room.canSkip
    if (!showSkip && document.activeElement === skipButton) {
      refreshButton.focus({ preventScroll: true })
    }
    ownerSkipBar.hidden = !showSkip
    setAriaDisabled(skipButton, view.actionBusy || !showSkip)

    ownerEndBar.hidden = false
    setAriaDisabled(endButton, view.actionBusy)
  }

  function render() {
    updateStartQuestionExpiry()
    if (!view.configured) {
      refreshButton.hidden = true
      setTextIfChanged(subtitle, '')
      subtitle.hidden = true
      notConfiguredPanel.hidden = false
      unavailableNotice.hidden = true
      content.hidden = true
      unmountOwnerControls()
      renderFeedback()
      guard.syncAll()
      return
    }

    refreshButton.hidden = false
    notConfiguredPanel.hidden = true
    subtitle.hidden = false

    const state = currentGamesView()
    if (!view.loaded) {
      setTextIfChanged(subtitle, 'Checking games…')
      unavailableNotice.hidden = true
      content.hidden = true
      renderFeedback()
      guard.syncAll()
      return
    }

    if (!state) {
      setTextIfChanged(subtitle, '')
      subtitle.hidden = true
      setTextIfChanged(
        unavailableNotice,
        view.serverDown
          ? "Can't reach Hafa TV. Trying again."
          : "The games service isn't answering. Trying again."
      )
      unavailableNotice.hidden = false
      content.hidden = true
      renderFeedback()
      guard.syncAll()
      return
    }

    unavailableNotice.hidden = true
    content.hidden = false

    const room = state.room
    if (room && (room.status === 'playing' || room.status === 'results') &&
        view.feedback?.text === 'The game is on the TV. Scan the code there, or play on this phone.') {
      setFeedback('')
    }
    if (!room) {
      setTextIfChanged(subtitle, 'Ready to play')
    } else if (room.status === 'lobby') {
      setTextIfChanged(subtitle, 'Scan the code on the TV to join.')
    } else if (room.status === 'playing') {
      setTextIfChanged(subtitle, gameTitle(room.game))
    } else {
      setTextIfChanged(subtitle, gameTitle(room.game) + ' · Results')
    }

    // Guest link (plain link, never includes room code).
    const tvNow = currentTvView()?.state
    const gameOnTv = Boolean(room || tvNow?.reading?.on === 'game' || tvNow?.game === 'on' || performance.now() < view.justOpenedUntil)
    const showGuestLink = Boolean(view.guestUrl && gameOnTv)
    guestLinkWrap.hidden = !showGuestLink
    if (showGuestLink && guestLink.href !== view.guestUrl) {
      guestLink.href = view.guestUrl
    }

    // Turn line during Draw and Guess.
    if (room?.status === 'playing' && room.game === 'draw' && room.turnPlayerId) {
      const drawer = room.players.find(p => p.id === room.turnPlayerId)
      const drawerName = drawer ? playerLabel(drawer) : 'A player'
      setTextIfChanged(turnLine, 'Drawing now: ' + drawerName)
      turnLine.hidden = false
    } else {
      setTextIfChanged(turnLine, '')
      turnLine.hidden = true
    }

    renderPlayers(state)
    renderSettings()
    renderCta(state)
    renderOwnerControls(state)
    renderFeedback()
    guard.syncAll()
  }

  // --- Polling ---

  async function refreshGames(mode = 'background') {
    if (!view.active || (mode === 'background' && view.gamesRefreshing)) return
    const seq = ++view.gamesSeq
    const sentAt = performance.now()
    const current = () => view.active && view.gamesSeq === seq
    view.gamesRefreshing = true
    try {
      const data = await api('/api/games')
      if (!current()) return
      if (viewer.role === 'owner' && data.canManage === false) {
        onRoleChange('member')
        clearActionDialog({ closeDialog: true })
      }
      view.loaded = true
      view.serverDown = false
      view.configured = Boolean(data.configured)
      view.guestUrl = data.guestUrl ?? null
      if (!data.configured) {
        cancelStart()
        view.available = false
        view.state = null
        clearTimeout(view.gamesTimer)
        clearTimeout(view.tvTimer)
        render()
        return
      }
      if (data.available && data.state) {
        view.available = true
        view.state = data.state
        view.stateAge = typeof data.stateAge === 'number' ? data.stateAge : 0
        view.fetchedAt = sentAt
        if (data.state.room && startFlow.active) {
          finishStart(startFlow.runId, 'The game is on the TV. Scan the code there, or play on this phone.', 'status')
        }
      } else {
        view.available = false
        view.state = null
        view.stateAge = 0
        view.fetchedAt = sentAt
      }
      render()
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      view.loaded = true
      view.serverDown = true
      render()
    } finally {
      if (current()) view.gamesRefreshing = false
    }
  }

  async function refreshTv(mode = 'background') {
    if (!view.active || !view.configured || (mode === 'background' && view.tvRefreshing)) return
    const seq = ++view.tvSeq
    const sentAt = performance.now()
    const current = () => view.active && view.tvSeq === seq
    view.tvRefreshing = true
    try {
      const data = await api('/api/tv')
      if (!current()) return
      view.tvLoaded = true
      view.tvServerDown = false
      if (data.available && data.state) {
        view.tvAvailable = true
        view.tvState = data.state
        view.tvStateAge = typeof data.stateAge === 'number' ? data.stateAge : 0
        view.tvFetchedAt = sentAt
      } else {
        view.tvAvailable = false
        view.tvState = null
        view.tvStateAge = 0
        view.tvFetchedAt = sentAt
      }
      stepStartFromTv(data, sentAt)
      render()
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        cancelStart()
        await onAccessLost()
        return
      }
      view.tvLoaded = true
      view.tvServerDown = true
      if (startFlow.active && (startFlow.phase === 'return-go' || startFlow.phase === 'game-go')) {
        startFlow.sawUnavailable = true
        setFeedback('Checking what happened…', 'status', { sticky: true })
      }
      render()
    } finally {
      if (current()) view.tvRefreshing = false
    }
  }

  function scheduleGamesPoll() {
    clearTimeout(view.gamesTimer)
    if (!view.active || !view.configured) return
    view.gamesTimer = setTimeout(() => {
      if (!view.active || !view.configured) return
      if (document.visibilityState === 'visible') {
        render()
        void refreshGames('background')
      }
      scheduleGamesPoll()
    }, GAMES_POLL_MS)
  }

  function scheduleTvPoll() {
    clearTimeout(view.tvTimer)
    if (!view.active || !view.configured) return
    view.tvTimer = setTimeout(() => {
      if (!view.active || !view.configured) return
      if (document.visibilityState === 'visible' && (!view.state?.room || startFlow.active)) {
        void refreshTv('background')
      }
      scheduleTvPoll()
    }, GAMES_POLL_MS)
  }

  main.replaceChildren(header, subtitle, feedbackLine, notConfiguredPanel, unavailableNotice, content)
  enterScreen(heading)
  render()

  if (view.configured) {
    void refreshGames('initial')
    void refreshTv('initial')
    scheduleGamesPoll()
    scheduleTvPoll()
  }

  return {
    refresh() {
      if (!view.configured) return
      void refreshGames('background')
      if (!view.state?.room || startFlow.active) void refreshTv('background')
    },
    onHashChange() {
      if (startFlow.question && location.hash !== GAMES_CONFIRM_HASH) {
        cancelStart({ closeDialog: true, fromHistory: true, clearMessage: true })
      }
    },
    fallbackFocus: () => refreshButton,
    stop() {
      view.active = false
      clearTimeout(view.gamesTimer)
      clearTimeout(view.tvTimer)
      clearFeedbackTimer()
      cancelStart({ closeDialog: false, fromHistory: true })
      clearActionDialog({ closeDialog: false })
      guard.stop()
    }
  }
}
