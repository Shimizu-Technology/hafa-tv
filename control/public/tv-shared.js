// What the TV page and the Games page both do with the TV: read it, say it, and ask before switching it.
const TV_STATE_MAX_AGE_MS = 5_000
export const TV_READING_MAX_AGE_MS = 5_000
const TV_SWITCH_CUTOFF_MS = 2_000
export const TV_CONFIRM_HASH = '#confirm'
export const TV_NOT_SENT_TEXT = "Couldn't send it. Nothing was sent."
export const TV_MAYBE_SENT_TEXT = 'This may have been sent. Look at the TV before trying again.'

// These two leave the page alone when nothing changed, so a screen reader stays quiet and a tap stays a tap.
export function setTextIfChanged(element, text) {
  if (!element) return
  const next = text ?? ''
  if (element.textContent !== next) element.textContent = next
}

export function setAriaDisabled(control, disabled) {
  if (!control) return
  if (disabled) control.setAttribute('aria-disabled', 'true')
  else control.removeAttribute('aria-disabled')
}

// The last answer about the TV with its age added on, or null once it's too old to act on.
export function readTvNow(state, stateAge, elapsed) {
  if (!state) return null
  const totalStateAge = stateAge + elapsed
  if (totalStateAge > TV_STATE_MAX_AGE_MS) return null
  return { state, totalStateAge, readingAge: state.reading.age === null ? null : state.reading.age + elapsed }
}

// Why nothing can be sent to the TV right now, or '' when it can.
export function tvBlockedText({ state: { reading, busy }, readingAge }) {
  if (reading.on === 'unreachable' || reading.on === 'needsPairing') return tvRefusedText(reading.on)
  if (readingAge === null || readingAge > TV_READING_MAX_AGE_MS) return "Can't tell what's on right now."
  if (reading.on === 'off' || reading.on === 'otherInput') return tvRefusedText(reading.on)
  return busy ? tvRefusedText('busy') : ''
}

// The refusals that read the same on both pages.
export function tvRefusedText(why) {
  if (why === 'busy') return 'The TV is busy. Try again in a few seconds.'
  if (why === 'off') return 'The TV is off. Turn it on with the TV remote.'
  if (why === 'otherInput') return 'The TV is on another input. Switch it back with the TV remote.'
  if (why === 'unreachable') return "Can't reach the TV. Trying again."
  if (why === 'needsPairing') return "The TV needs pairing again. That's done on the Mac mini."
  if (why === 'gamesDown') return "Games aren't ready. Try again in a minute."
  if (why === 'notLive') return 'Press Home on the TV remote first.'
  if (why === 'tooSoon') return 'Wait a moment and try again.'
  // "Show on the TV now" (/api/tv/show) adds these.
  if (why === 'notShowing') return "Hafa TV isn't showing photos right now."
  if (why === 'photoHidden') return "This photo is hidden, so it can't go on the TV."
  if (why === 'photoDeleted') return 'This photo was deleted.'
  if (why === 'photoWaiting') return "This photo hasn't been checked yet."
  if (why === 'photoMissing') return "This photo's file is missing. Send it again."
  return ''
}

export function tvOutcomeText(outcome) {
  if (outcome === 'alreadyLive') return 'Hafa TV is on.'
  if (outcome === 'unconfirmed') return 'Sent to the TV, not confirmed. Look at the TV before trying again.'
  if (outcome === 'changed') return 'The TV changed first. Nothing was sent.'
  if (outcome === 'expired') return 'That question ran out. Nothing was sent.'
  if (outcome === 'notSent') return TV_NOT_SENT_TEXT
  if (outcome === 'busy') return tvRefusedText('busy')
  return TV_MAYBE_SENT_TEXT
}

// It's true whatever is on now: apps are never closed by themselves.
export const TV_PAUSE_OVER_TEXT = 'The photos come back from the TV’s own menu by themselves again.'

export function tvPauseOverText(result) {
  const said = ['changed', 'expired', 'notSent', 'busy', 'alreadyLive'].includes(result.outcome)
  return result.pauseEnded && said ? ' ' + TV_PAUSE_OVER_TEXT : ''
}

// Asking the TV service only asks, so whatever went wrong, nothing was sent.
export function tvAskErrorText(error, otherwise = TV_NOT_SENT_TEXT) {
  if (error.status === undefined) return "Couldn't reach Hafa TV. Nothing was sent."
  if (error.message === 'slow-down') return error.status === 503 ? tvRefusedText('busy') : 'Wait a minute and try again.'
  return otherwise
}

function tvQuestionOnNow(on, app) {
  if (on === 'app' && app) return 'On now: ' + app
  if (on === 'game') return 'On now: Games'
  if (on === 'web') return 'On now: Hafa TV or Jellyfin'
  if (on === 'vizioHome') return 'On now: Vizio Home'
  if (on === 'hafaTV') return 'On now: Hafa TV'
  return ''
}

// Reloading or going Back must not leave a question's address behind.
export function forgetTvQuestion(path) {
  if (location.hash === TV_CONFIRM_HASH) history.replaceState(null, '', path)
}

// "Switch the TV?" The ticket runs out while it's read, so Switch goes away a little before that.
// The page that holds the question drops it first and then calls close(), because closing goes back in history.
// Without a `path` it has no address of its own, for the TV beside another screen.
export function openTvQuestion({
  ticket, askSentAt, opener, path, keyPrefix, target = ticket.what,
  node, box, guard, openModal, closeModal, onSwitch, onCancel, titleText = 'Switch the TV?'
}) {
  const title = node('h2', titleText)
  title.id = 'dialog-title'
  const place = target === 'return' ? 'the photos' : target === 'game' ? 'a game' : target
  const prompt = node('p', 'Someone may be watching. Switch the TV to ' + place + ', whatever is on now?')
  const onNow = tvQuestionOnNow(ticket.on, ticket.app)
  const onNowLine = node('p', onNow, 'details tv-question-on-now')
  onNowLine.hidden = !onNow
  const expiredNote = node('p', '', 'inline-error tv-question-expired')
  expiredNote.role = 'status'
  const switchBtn = node('button', 'Switch', 'primary')
  const cancelBtn = node('button', 'Cancel')
  switchBtn.type = cancelBtn.type = 'button'
  switchBtn.hidden = switchBtn.disabled = false
  switchBtn.dataset.control = keyPrefix + '-switch'
  cancelBtn.dataset.control = keyPrefix + '-cancel'
  const actions = node('div', '', 'actions')
  actions.append(cancelBtn, switchBtn)
  const content = box(title, prompt, onNowLine, expiredNote, actions)

  let open = true
  let timedOut = false
  let timer = null
  let pushedHistory = false
  if (path && location.hash !== TV_CONFIRM_HASH) {
    history.pushState({ tvConfirm: true }, '', path + TV_CONFIRM_HASH)
    pushedHistory = true
  }

  function checkExpiry() {
    if (!open || timedOut) return
    const left = ticket.left - Math.max(0, Math.round(performance.now() - askSentAt))
    if (left > TV_SWITCH_CUTOFF_MS) return
    timedOut = true
    clearTimeout(timer)
    if (document.activeElement === switchBtn) cancelBtn.focus({ preventScroll: true })
    switchBtn.disabled = true
    switchBtn.hidden = true
    setTextIfChanged(expiredNote, tvOutcomeText('expired'))
    guard.syncAll()
  }

  function close({ closeDialog = true, fromHistory = false } = {}) {
    if (!open) return
    open = false
    clearTimeout(timer)
    guard.unregister(switchBtn)
    guard.unregister(cancelBtn)
    if (closeDialog) closeModal?.(content)
    if (!path || fromHistory || location.hash !== TV_CONFIRM_HASH) return
    if (pushedHistory) history.back()
    else history.replaceState(null, '', path)
  }

  guard.register(switchBtn, {
    key: keyPrefix + '-switch',
    getMeaning: () => keyPrefix + '-switch:' + ticket.id,
    onActivate() {
      checkExpiry()
      if (open && !timedOut) onSwitch()
    }
  })
  guard.register(cancelBtn, {
    key: keyPrefix + '-cancel',
    getMeaning: () => keyPrefix + '-cancel:' + ticket.id,
    onActivate() { if (open) onCancel({ closeDialog: true }) }
  })

  const cutoff = ticket.left - TV_SWITCH_CUTOFF_MS - Math.max(0, Math.round(performance.now() - askSentAt))
  if (cutoff > 0) timer = setTimeout(checkExpiry, cutoff)
  else checkExpiry()

  openModal?.(opener, content, {
    focus() {
      cancelBtn.focus({ preventScroll: true })
      const dialog = content.closest?.('dialog')
      if (dialog) dialog.scrollTop = dialog.scrollLeft = 0
    },
    discard() { if (open) onCancel({ closeDialog: false }) }
  })
  return { close, checkExpiry }
}
