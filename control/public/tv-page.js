const MAX_MESSAGE = 120
const MIN_SECONDS = 5
const MAX_SECONDS = 60
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const GUAM_OFFSET_MS = 10 * HOUR_MS
const SOON_MS = 15 * 60 * 1000
const TV_STATE_MAX_AGE_MS = 5_000
const TV_READING_MAX_AGE_MS = 5_000
const TV_SWITCH_CUTOFF_MS = 2_000
const TV_POLL_MS = 1_000

const EXPIRY_OPTIONS = [
  ['1h', '1 hour'],
  ['4h', '4 hours'],
  ['midnight', 'Midnight tonight'],
  ['3d', '3 days'],
  ['7d', '7 days']
]
const SPEED_PRESETS = [5, 8, 15, 30, 60]
const TV_APPS = ['YouTube', 'Disney+', 'Netflix', 'Hulu', 'Peacock']
const PAUSE_OPTIONS = [
  [15, '15 min'],
  [60, '1 hour'],
  [120, '2 hours'],
  [240, '4 hours']
]

const TV_UNAVAILABLE_TEXT = "The TV service isn't answering. Photos and messages still work."
const TV_NO_ACTIONS_TEXT = 'No TV actions are ready yet. Use the TV remote.'
const TV_JELLYFIN_TEXT = 'Open Jellyfin with the TV remote.'
const TV_STALE_READING_TEXT = "Can't tell what's on right now."
const TV_CONFIRM_HASH = '#confirm'

const TV_CANT_ACT_ON = new Set(['off', 'otherInput', 'unreachable', 'needsPairing'])

const guamDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Pacific/Guam', year: 'numeric', month: '2-digit', day: '2-digit'
})
const guamTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Pacific/Guam', hour: 'numeric', minute: '2-digit'
})
const guamDay = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Pacific/Guam', weekday: 'short', month: 'short', day: 'numeric'
})

// The same clean-up the server does before it saves a message.
function cleanText(raw) {
  return raw
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .normalize('NFC')
}

const countCharacters = raw => [...cleanText(raw)].length

const UNCONFIRMED = 'Couldn’t reach Hafa TV, so this may not have been saved. Check what’s shown here, then try again.'

function previewExpiry(choice, time) {
  if (choice === '1h') return time + HOUR_MS
  if (choice === '4h') return time + 4 * HOUR_MS
  if (choice === '3d') return time + 3 * DAY_MS
  if (choice === '7d') return time + 7 * DAY_MS
  const day = Math.floor((time + GUAM_OFFSET_MS) / DAY_MS)
  return (day + 1) * DAY_MS - GUAM_OFFSET_MS
}

function isGuamMidnight(until, now) {
  const day = Math.floor((now + GUAM_OFFSET_MS) / DAY_MS)
  const tonight = (day + 1) * DAY_MS - GUAM_OFFSET_MS
  return until === tonight
}

function formatLeavesAt(until, now, { isMidnight = false } = {}) {
  const timeText = guamTime.format(until)
  const midnight = isMidnight || isGuamMidnight(until, now)
  if (midnight) {
    const remaining = until - now
    if (remaining > 0 && remaining < SOON_MS) {
      const minutes = Math.floor(remaining / 60_000)
      const soon = minutes < 1 ? 'in under a minute' : minutes === 1 ? 'in 1 minute' : 'in ' + minutes + ' minutes'
      return 'Leaves at ' + timeText + ' (' + soon + ')'
    }
    return 'Leaves at ' + timeText
  }
  if (guamDate.format(until) === guamDate.format(now)) {
    return 'Leaves at ' + timeText
  }
  return 'Leaves ' + guamDay.format(until) + ' at ' + timeText
}

function describeSpeed(seconds) {
  if (seconds <= 6) return 'Quick — moves briskly from photo to photo.'
  if (seconds === 8) return 'Steady — the default pace, easy to glance up at.'
  if (seconds <= 12) return 'Steady — comfortable for glancing up.'
  if (seconds <= 25) return 'Relaxed — lingers on each photo.'
  return 'Slow — feels like a framed photo on the wall.'
}

function speedLabel(seconds) {
  return seconds + ' seconds per photo'
}

function messageErrorText(error) {
  if (error.status === undefined) return UNCONFIRMED
  return {
    'message-empty': 'Type a message before posting.',
    'message-too-long': 'Message is too long. Shorten it to 120 characters or fewer.',
    'body-too-large': 'Message is too long. Shorten it to 120 characters or fewer.',
    'invalid-message': 'Remove unsupported control characters and try again.',
    'invalid-expiry': 'Choose when the message should leave the TV.',
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Couldn’t reach Hafa TV. Try again.'
  }[error?.message] ?? 'Couldn’t save the message. Try again.'
}

function speedErrorText(error) {
  if (error.status === undefined) return UNCONFIRMED
  return {
    'invalid-seconds': 'Choose a whole number between 5 and 60 seconds.',
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Couldn’t reach Hafa TV. Try again.'
  }[error?.message] ?? 'Couldn’t save the slideshow speed. Try again.'
}

function tvOnNowText(state, readingAge) {
  const reading = state.reading
  if (reading.on === 'unreachable') return "Can't reach the TV. Trying again."
  if (reading.on === 'needsPairing') return "The TV needs pairing again. That's done on the Mac mini."
  if (readingAge === null || readingAge > TV_READING_MAX_AGE_MS) return TV_STALE_READING_TEXT
  if (reading.on === 'off') return 'The TV is off. Turn it on with the TV remote.'
  if (reading.on === 'otherInput') return 'The TV is on another input. Switch it back with the TV remote.'
  if (state.busy) return 'The TV is busy. Try again in a few seconds.'
  if (reading.on === 'hafaTV') return 'Hafa TV is on.'
  if (reading.on === 'app' && reading.app) return reading.app + ' is on.'
  if (reading.on === 'web') return "Hafa TV or Jellyfin is on. The TV can't say which."
  if (reading.on === 'vizioHome') return 'The TV is on its own home screen.'
  return "The TV is on. We can't tell what's showing."
}

function tvRefusalText(why, what, state) {
  if (why === 'busy') return 'The TV is busy. Try again in a few seconds.'
  if (why === 'off') return 'The TV is off. Turn it on with the TV remote.'
  if (why === 'otherInput') return 'The TV is on another input. Switch it back with the TV remote.'
  if (why === 'unreachable') return "Can't reach the TV. Trying again."
  if (why === 'needsPairing') return "The TV needs pairing again. That's done on the Mac mini."
  if (why === 'alreadyOpen') return what === 'return' ? 'Hafa TV is on.' : 'Already open.'
  if (why === 'notListed') return state?.actions?.length ? "That action isn't ready yet. Use the TV remote." : TV_NO_ACTIONS_TEXT
  if (why === 'tooSoon') return 'Wait a moment and try again.'
  return "Couldn't send it. Nothing was sent."
}

function tvWorkingText(what) {
  return what === 'return' ? 'Returning to Hafa TV…' : 'Opening ' + what + '…'
}

function tvResultText(result) {
  let text
  if (result.outcome === 'working') {
    text = tvWorkingText(result.what ?? 'return')
  } else if (result.outcome === 'opened') {
    text = result.what === 'return' ? 'Hafa TV is on.' : result.what + ' is open.'
  } else if (result.outcome === 'alreadyLive') {
    text = 'Hafa TV is on.'
  } else if (result.outcome === 'throughHome') {
    text = 'Going through Vizio Home. Hafa TV opens next.'
  } else if (result.outcome === 'unconfirmed') {
    text = 'Sent to the TV, not confirmed. Look at the TV before trying again.'
  } else if (result.outcome === 'changed') {
    text = 'The TV changed first. Nothing was sent.'
  } else if (result.outcome === 'expired') {
    text = 'That question ran out. Nothing was sent.'
  } else if (result.outcome === 'notSent') {
    text = "Couldn't send it. Nothing was sent."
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

function tvResultTone(outcome) {
  if (outcome === 'opened' || outcome === 'alreadyLive' || outcome === 'throughHome' || outcome === 'working') {
    return 'status'
  }
  return 'error'
}

function tvQuestionTarget(what) {
  return what === 'return' ? 'Hafa TV' : what
}

function tvQuestionOnNow(on, app) {
  if (on === 'app' && app) return 'On now: ' + app
  if (on === 'web') return 'On now: Hafa TV or Jellyfin'
  if (on === 'vizioHome') return 'On now: Vizio Home'
  if (on === 'hafaTV') return 'On now: Hafa TV'
  return ''
}

function tvPauseText(leftMs) {
  const minutes = Math.max(1, Math.ceil(leftMs / 60_000))
  return minutes === 1
    ? "Hafa TV won't come back by itself for 1 minute."
    : "Hafa TV won't come back by itself for " + minutes + ' minutes.'
}

export function tvScreen({
  main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
  viewer, openModal, closeModal, onRoleChange, onAccessLost
}) {
  // Discard any stale #confirm fragment from a reload or Back navigation.
  if (location.hash === TV_CONFIRM_HASH) {
    history.replaceState(null, '', '/tv')
  }

  const draftPrefix = 'tv:' + viewer.id + ':'
  const draftTextKey = draftPrefix + 'message'
  const draftExpiryKey = draftPrefix + 'expiry'
  const draftSpeedKey = 'owner:' + viewer.id + ':tv-speed'

  const savedExpiry = readDraft(draftExpiryKey)
  const initialExpiry = EXPIRY_OPTIONS.some(([value]) => value === savedExpiry) ? savedExpiry : 'midnight'
  const savedSpeedDraft = viewer.role === 'owner' ? Number(readDraft(draftSpeedKey)) : NaN

  const view = {
    active: true,
    data: null,
    serverTime: Date.now(),
    fetchedAt: performance.now(),
    refreshing: false,
    sequence: 0,
    offline: false,
    busyMessage: false,
    busySpeed: false,
    // The change this page saved that the TV has not been given yet, by the
    // version the save returned. Someone else's later change is not this one.
    pendingMessage: null,
    pendingSpeed: null,
    // A post whose reply was lost, and the version it made if it did get through.
    lostPost: null,
    foundVersion: null,
    wasLive: false,
    expiry: initialExpiry,
    speedDraft: Number.isInteger(savedSpeedDraft) && savedSpeedDraft >= MIN_SECONDS && savedSpeedDraft <= MAX_SECONDS
      ? savedSpeedDraft : null,
    timer: null,
    tv: {
      loaded: false,
      available: false,
      state: null,
      stateAge: 0,
      fetchedAt: performance.now(),
      refreshing: false,
      sequence: 0,
      timer: null,
      epoch: 0,
      asking: false,
      sending: false,
      reconciling: false,
      busyPause: false,
      question: null,
      questionTimer: null,
      tracked: null,
      feedback: null,
      pauseError: '',
      armed: null,
      actionsKey: null
    }
  }

  const heading = node('h1', 'TV')
  const refreshButton = button('Refresh', () => {
    void refresh('manual')
    void refreshTv('manual')
  })
  const header = node('div', '', 'heading')
  header.append(heading, refreshButton)

  const loading = node('p', 'Loading TV settings…')
  loading.role = 'status'

  const recovery = node('div', '', 'stack tv-recovery')
  const publishNotice = node('p', '', 'tv-publish-notice')
  publishNotice.role = 'status'
  publishNotice.hidden = true

  const offlineNotice = node('p', '', 'inline-error tv-offline')
  offlineNotice.role = 'status'
  offlineNotice.hidden = true

  const content = node('div', '', 'stack tv-content')
  content.hidden = true

  // --- On the TV section (live state, apps, Back to Hafa TV, owner pause) ---
  const tvStatusCard = node('div', '', 'tv-current stack')
  const tvStatusText = node('p', 'Checking the TV…', 'tv-on-now')
  const tvPauseStatus = node('p', '', 'details tv-pause-status')
  tvPauseStatus.hidden = true
  tvStatusCard.append(tvStatusText, tvPauseStatus)

  const tvFeedback = node('p', '', 'tv-action-feedback')
  tvFeedback.role = 'status'
  tvFeedback.hidden = true

  const tvEmptyActions = node('p', TV_NO_ACTIONS_TEXT, 'details')
  tvEmptyActions.hidden = true

  const tvAppsWrap = node('div', '', 'stack tv-actions-wrap')
  tvAppsWrap.hidden = true
  const tvAppButtonsGrid = node('div', '', 'tv-app-grid')
  tvAppButtonsGrid.setAttribute('role', 'group')
  tvAppButtonsGrid.setAttribute('aria-label', 'Open an app on the TV')

  function bindGuardedTap(control, key, getTicketId, onActivate) {
    control.addEventListener('pointerdown', () => {
      view.tv.armed = { key, ticketId: getTicketId() }
    })
    control.addEventListener('pointercancel', () => {
      if (view.tv.armed?.key === key) view.tv.armed = null
    })
    control.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        view.tv.armed = { key, ticketId: getTicketId() }
      }
    })
    control.addEventListener('click', () => {
      if (view.tv.armed) {
        const armed = view.tv.armed
        view.tv.armed = null
        if (armed.key !== key || armed.ticketId !== getTicketId()) return
      }
      onActivate(control)
    })
  }

  const tvAppButtons = new Map()
  for (const app of TV_APPS) {
    const control = node('button', app, 'tv-app-button')
    control.type = 'button'
    control.dataset.control = 'tv-app:' + app
    bindGuardedTap(control, 'tv-app:' + app, () => null, opener => void startTvAction(app, opener))
    tvAppButtons.set(app, control)
  }

  const returnButton = node('button', 'Back to Hafa TV', 'primary tv-return-button')
  returnButton.type = 'button'
  returnButton.dataset.control = 'tv-return'
  returnButton.hidden = true
  bindGuardedTap(returnButton, 'tv-return', () => null, opener => void startTvAction('return', opener))

  const returnPauseHint = node('p', 'Ends the pause and brings Hafa TV back.', 'details')
  returnPauseHint.hidden = true

  const jellyfinNote = node('p', TV_JELLYFIN_TEXT, 'details tv-jellyfin-note')
  jellyfinNote.hidden = true

  tvAppsWrap.append(tvAppButtonsGrid, returnButton, returnPauseHint, jellyfinNote)

  // Owner-only pause controls inside the TV panel.
  let pauseSection = null
  let pauseButtons = null
  let resumeButton = null
  let resumeActions = null
  let pauseErrorLine = null

  function mountPauseSection() {
    if (pauseSection) return
    pauseSection = node('div', '', 'stack tv-pause-section')
    const pauseHeading = node('p', 'Pause automatic return', 'tv-field-label')
    const pauseRow = node('div', '', 'actions tv-choices')
    pauseRow.setAttribute('role', 'group')
    pauseRow.setAttribute('aria-label', 'Pause automatic return')
    pauseButtons = new Map()
    for (const [minutes, label] of PAUSE_OPTIONS) {
      const control = node('button', label)
      control.type = 'button'
      control.dataset.control = 'tv-pause:' + minutes
      control.dataset.minutes = String(minutes)
      bindGuardedTap(control, 'tv-pause:' + minutes, () => null, () => void requestPause(minutes))
      pauseButtons.set(minutes, control)
      pauseRow.append(control)
    }
    resumeButton = node('button', 'Resume now', 'primary')
    resumeButton.type = 'button'
    resumeButton.dataset.control = 'tv-resume'
    resumeButton.hidden = true
    bindGuardedTap(resumeButton, 'tv-resume', () => null, () => void requestResume())

    resumeActions = node('div', '', 'actions')
    resumeActions.hidden = true
    resumeActions.append(resumeButton)

    pauseErrorLine = node('p', '', 'inline-error')
    pauseErrorLine.role = 'status'
    pauseErrorLine.hidden = true

    pauseSection.append(pauseHeading, pauseRow, resumeActions, pauseErrorLine)
    tvControlPanel.append(pauseSection)
  }

  function unmountPauseSection() {
    if (!pauseSection) return
    pauseSection.remove()
    pauseSection = pauseButtons = resumeButton = resumeActions = pauseErrorLine = null
    view.tv.pauseError = ''
  }

  const tvControlPanel = panel(
    node('h2', 'On the TV'),
    tvStatusCard,
    tvFeedback,
    tvEmptyActions,
    tvAppsWrap
  )

  // --- Home screen message section ---
  const currentWrap = node('div', '', 'tv-current stack')
  const currentHeading = node('p', '', 'tv-current-label details')
  const currentText = node('p', '', 'tv-live-text')
  const currentUntil = node('p', '', 'details tv-live-until')
  const clearButton = button('Clear', () => void clearMessage())
  clearButton.dataset.control = 'tv-clear'
  const currentBar = node('div', '', 'row')
  const currentInfo = node('div', '', 'stack tv-current-info')
  currentInfo.append(currentHeading, currentText, currentUntil)
  currentBar.append(currentInfo, clearButton)
  currentWrap.append(currentBar)

  const form = node('form')
  const textLabel = node('label')
  const textLabelHeading = node('span', 'Message')
  const textarea = node('textarea')
  textarea.rows = 3
  textarea.autocomplete = 'off'
  textarea.placeholder = 'Dinner at 6'
  textarea.value = readDraft(draftTextKey) ?? ''
  textLabel.append(textLabelHeading, textarea)

  const metaRow = node('div', '', 'row tv-meta')
  const countLine = node('p', '', 'details tv-count')
  const replaceHint = node('p', 'Posting replaces the current message.', 'details')
  replaceHint.hidden = true
  metaRow.append(countLine, replaceHint)

  const expiryWrap = node('div', '', 'stack tv-expiry')
  const expiryHeading = node('p', 'How long it stays up', 'tv-field-label')
  const expiryGroup = node('div', '', 'actions tv-choices')
  expiryGroup.setAttribute('role', 'group')
  expiryGroup.setAttribute('aria-label', 'Message expiry')
  const expiryButtons = new Map()
  for (const [value, label] of EXPIRY_OPTIONS) {
    const choice = button(label, () => {
      view.expiry = value
      saveDraft(draftExpiryKey, value)
      renderExpiry()
    })
    choice.dataset.expiry = value
    expiryButtons.set(value, choice)
    expiryGroup.append(choice)
  }
  const expiryPreview = node('p', '', 'details tv-expiry-preview')
  expiryWrap.append(expiryHeading, expiryGroup, expiryPreview)

  const messageError = node('p', '', 'inline-error')
  messageError.role = 'status'
  messageError.hidden = true

  const messageStatus = node('p', '', 'details tv-status')
  messageStatus.role = 'status'
  messageStatus.hidden = true

  const postButton = node('button', 'Post', 'primary')
  postButton.type = 'submit'
  const formActions = node('div', '', 'actions')
  formActions.append(postButton)

  form.append(textLabel, metaRow, expiryWrap, formActions, messageError, messageStatus)
  form.addEventListener('submit', event => {
    event.preventDefault()
    void postMessage()
  })

  textarea.addEventListener('input', () => {
    saveDraft(draftTextKey, textarea.value)
    setInline(messageError, '')
    renderCount()
  })

  const messagePanel = panel(node('h2', 'Home screen message'), currentWrap, form)
  messagePanel.hidden = true

  // --- Slideshow speed section (under message, owners only) ---
  let speedPanel = null
  let speedReadout = null
  let speedNote = null
  let speedRange = null
  let speedSave = null
  let speedError = null
  let speedStatus = null
  let speedPresets = null

  function mountSpeedPanel() {
    if (speedPanel) return
    speedReadout = node('p', '', 'tv-speed-value')
    speedNote = node('p', '', 'details tv-speed-note')

    const sliderLabel = node('label', 'Seconds per photo', 'tv-speed-slider')
    speedRange = node('input')
    speedRange.type = 'range'
    speedRange.min = String(MIN_SECONDS)
    speedRange.max = String(MAX_SECONDS)
    speedRange.step = '1'
    speedRange.setAttribute('aria-label', 'Seconds per photo')
    speedRange.addEventListener('input', () => {
      const value = Number(speedRange.value)
      selectSpeed(value)
    })
    sliderLabel.append(speedRange)

    const presetGroup = node('div', '', 'actions tv-choices')
    presetGroup.setAttribute('role', 'group')
    presetGroup.setAttribute('aria-label', 'Quick speed choices')
    speedPresets = new Map()
    for (const preset of SPEED_PRESETS) {
      const control = button(preset + 's', () => selectSpeed(preset))
      control.dataset.seconds = String(preset)
      speedPresets.set(preset, control)
      presetGroup.append(control)
    }

    speedSave = button('Save speed', () => void saveSpeed(), 'primary')
    speedSave.dataset.control = 'tv-save-speed'
    const speedActions = node('div', '', 'actions')
    speedActions.append(speedSave)

    speedError = node('p', '', 'inline-error')
    speedError.role = 'status'
    speedError.hidden = true

    speedStatus = node('p', '', 'details tv-status')
    speedStatus.role = 'status'
    speedStatus.hidden = true

    speedPanel = panel(
      node('h2', 'Slideshow speed'),
      box(speedReadout, speedNote),
      sliderLabel,
      presetGroup,
      speedActions,
      speedError,
      speedStatus
    )
    content.append(speedPanel)
  }

  function unmountSpeedPanel() {
    if (!speedPanel) return
    speedPanel.remove()
    speedPanel = speedReadout = speedNote = speedRange = speedSave = speedError = speedStatus = speedPresets = null
    view.speedDraft = null
  }

  function selectSpeed(value) {
    if (!Number.isInteger(value) || value < MIN_SECONDS || value > MAX_SECONDS) return
    setInline(speedError, '')
    setInline(speedStatus, '')
    // While a save is on its way the old speed is still a choice worth keeping.
    if (view.data && !view.busySpeed && value === view.data.seconds) {
      view.speedDraft = null
      saveDraft(draftSpeedKey, null)
    } else {
      view.speedDraft = value
      saveDraft(draftSpeedKey, String(value))
    }
    renderSpeed()
  }

  function setInline(element, text) {
    if (!element) return
    element.hidden = !text
    element.textContent = text || ''
  }

  function serverNow() {
    return view.serverTime + Math.max(0, Math.round(performance.now() - view.fetchedAt))
  }

  function activeMessage() {
    const message = view.data?.message
    if (!message) return null
    return message.until > serverNow() ? message : null
  }

  // --- TV state & action helpers ---

  function tvElapsed() {
    return Math.max(0, Math.round(performance.now() - view.tv.fetchedAt))
  }

  function currentTvView() {
    if (!view.tv.available || !view.tv.state) return null
    const elapsed = tvElapsed()
    const totalStateAge = view.tv.stateAge + elapsed
    if (totalStateAge > TV_STATE_MAX_AGE_MS) return null
    const state = view.tv.state
    const readingAge = state.reading.age === null ? null : state.reading.age + elapsed
    const pauseLeft = state.pause ? Math.max(0, state.pause.left - elapsed) : 0
    return { state, totalStateAge, readingAge, pauseLeft }
  }

  function isTvActionBusy() {
    return view.tv.asking || view.tv.sending || view.tv.reconciling ||
      view.tv.tracked?.outcome === 'working'
  }

  function clearConfirmHash() {
    if (location.hash === TV_CONFIRM_HASH) {
      history.replaceState(null, '', '/tv')
    }
  }

  function clearQuestionTimer() {
    clearTimeout(view.tv.questionTimer)
    view.tv.questionTimer = null
  }

  function updateQuestionExpiry() {
    const question = view.tv.question
    if (!question) return
    const elapsed = Math.max(0, Math.round(performance.now() - question.openedAt))
    const remaining = question.ticket.left - elapsed
    if (remaining <= TV_SWITCH_CUTOFF_MS && !question.timedOut) {
      question.timedOut = true
      question.switchBtn.disabled = true
      question.switchBtn.hidden = true
      question.expiredNote.textContent = 'That question ran out. Nothing was sent.'
      question.expiredNote.hidden = false
      clearQuestionTimer()
    }
  }

  function discardQuestion({ closeDialog = true } = {}) {
    clearQuestionTimer()
    const question = view.tv.question
    if (!question) return
    view.tv.question = null
    view.tv.epoch += 1
    clearConfirmHash()
    if (closeDialog && closeModal) closeModal(question.content)
  }

  function openQuestion(ticket, opener, epoch) {
    discardQuestion()
    const title = node('h2', 'Switch the TV?')
    title.id = 'dialog-title'
    const prompt = node('p', 'Someone may be watching. Switch the TV to ' + tvQuestionTarget(ticket.what) + ', whatever is on now?')
    const onNowStr = tvQuestionOnNow(ticket.on, ticket.app)
    const onNowLine = node('p', onNowStr, 'details tv-question-on-now')
    onNowLine.hidden = !onNowStr
    const expiredNote = node('p', '', 'inline-error')
    expiredNote.role = 'status'
    expiredNote.hidden = true

    const switchBtn = node('button', 'Switch', 'primary')
    switchBtn.type = 'button'
    switchBtn.disabled = false
    switchBtn.hidden = false
    switchBtn.dataset.control = 'tv-confirm-switch'
    const cancelBtn = node('button', 'Cancel')
    cancelBtn.type = 'button'
    cancelBtn.dataset.control = 'tv-confirm-cancel'

    const actions = node('div', '', 'actions')
    actions.append(cancelBtn, switchBtn)
    const contentBox = box(title, prompt, onNowLine, expiredNote, actions)

    const questionState = {
      ticket,
      opener,
      epoch,
      openedAt: performance.now(),
      timedOut: false,
      content: contentBox,
      switchBtn,
      cancelBtn,
      expiredNote
    }
    view.tv.question = questionState

    bindGuardedTap(switchBtn, 'tv-confirm-switch', () => view.tv.question?.ticket.id ?? null, () => {
      updateQuestionExpiry()
      if (!view.active || view.tv.question !== questionState || questionState.timedOut) return
      const chosenTicket = questionState.ticket
      const chosenEpoch = questionState.epoch
      clearQuestionTimer()
      view.tv.question = null
      clearConfirmHash()
      closeModal?.(contentBox)
      void sendGo(chosenTicket, chosenEpoch)
    })

    bindGuardedTap(cancelBtn, 'tv-confirm-cancel', () => view.tv.question?.ticket.id ?? null, () => {
      if (view.tv.question !== questionState) return
      discardQuestion({ closeDialog: true })
    })

    const cutoffDelay = Math.max(0, ticket.left - TV_SWITCH_CUTOFF_MS)
    if (cutoffDelay === 0) {
      updateQuestionExpiry()
    } else {
      view.tv.questionTimer = setTimeout(() => {
        if (!view.active || view.tv.question !== questionState) return
        updateQuestionExpiry()
      }, cutoffDelay)
    }

    if (location.hash !== TV_CONFIRM_HASH) {
      history.pushState({ tvConfirm: true }, '', '/tv' + TV_CONFIRM_HASH)
    }

    openModal?.(opener, contentBox, {
      focus: () => cancelBtn.focus(),
      discard: () => {
        if (view.tv.question === questionState) {
          discardQuestion({ closeDialog: false })
        }
      }
    })
  }

  function applyActionResult(result) {
    const text = tvResultText(result)
    const tone = tvResultTone(result.outcome)
    if (result.outcome === 'working') {
      if (!view.tv.tracked || view.tv.tracked.id !== result.id) {
        view.tv.tracked = {
          id: result.id,
          what: result.what,
          outcome: 'working',
          settled: false,
          lostReply: false,
          checkedGoOnce: true,
          sawInState: false,
          prevLastId: view.tv.state?.last?.id ?? null
        }
      } else {
        view.tv.tracked.outcome = 'working'
        view.tv.tracked.settled = false
      }
      view.tv.feedback = { text, tone, resultId: result.id, isUnconfirmed: false }
    } else {
      view.tv.tracked = {
        id: result.id,
        what: result.what,
        outcome: result.outcome,
        settled: true,
        lostReply: false,
        checkedGoOnce: true,
        sawInState: Boolean(view.tv.tracked?.sawInState),
        sawOpenedApp: Boolean(view.tv.tracked?.sawOpenedApp),
        prevLastId: view.tv.tracked?.prevLastId ?? (view.tv.state?.last?.id ?? null)
      }
      view.tv.feedback = {
        text,
        tone,
        resultId: result.id,
        isUnconfirmed: result.outcome === 'unconfirmed'
      }
    }
    renderTvPanel()
  }

  async function sendGo(ticket, epoch) {
    if (!view.active || view.tv.epoch !== epoch) return
    view.tv.sending = true
    view.tv.reconciling = false
    view.tv.tracked = {
      id: ticket.id,
      what: ticket.what,
      outcome: 'working',
      settled: false,
      lostReply: false,
      checkedGoOnce: false,
      sawInState: false,
      prevLastId: view.tv.state?.last?.id ?? null
    }
    view.tv.feedback = { text: tvWorkingText(ticket.what), tone: 'status', resultId: ticket.id, isUnconfirmed: false }
    renderTvPanel()
    try {
      const reply = await api('/api/tv/go', { ticket: ticket.id })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.sending = false
      applyActionResult(reply.result)
      void refreshTv('background')
    } catch (error) {
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.sending = false
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 404 && error.message === 'invalid-ticket') {
        view.tv.tracked = null
        view.tv.feedback = { text: 'That question ran out. Nothing was sent.', tone: 'error' }
        renderTvPanel()
        return
      }
      if (error.status === 429 && error.message === 'slow-down') {
        view.tv.tracked = null
        view.tv.feedback = { text: 'Wait a minute and try again.', tone: 'error' }
        renderTvPanel()
        return
      }
      // Reply was lost or timed out after go started: never ask for a second ticket.
      if (view.tv.tracked && view.tv.tracked.id === ticket.id) {
        view.tv.tracked.lostReply = true
      }
      view.tv.reconciling = true
      view.tv.feedback = { text: 'Checking what happened…', tone: 'status', resultId: ticket.id, isUnconfirmed: false }
      renderTvPanel()
      void refreshTv('background')
    }
  }

  async function checkLostGoOnce(tracked, epoch) {
    if (!view.active || view.tv.epoch !== epoch || !tracked || tracked.checkedGoOnce) return
    tracked.checkedGoOnce = true
    try {
      const reply = await api('/api/tv/go', { ticket: tracked.id })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.reconciling = false
      tracked.lostReply = false
      applyActionResult(reply.result)
      void refreshTv('background')
    } catch (error) {
      if (!view.active || view.tv.epoch !== epoch) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      view.tv.reconciling = false
      tracked.lostReply = false
      tracked.settled = true
      view.tv.feedback = {
        text: 'This may have been sent. Look at the TV before trying again.',
        tone: 'error',
        resultId: tracked.id,
        isUnconfirmed: true
      }
      renderTvPanel()
    }
  }

  async function startTvAction(what, opener) {
    if (!view.active || isTvActionBusy() || view.tv.question) return
    const live = currentTvView()
    if (!live || !live.state.actions.includes(what)) return
    const epoch = ++view.tv.epoch
    view.tv.asking = true
    view.tv.tracked = null
    view.tv.feedback = { text: 'Checking the TV…', tone: 'status' }
    renderTvPanel()
    try {
      const reply = what === 'return'
        ? await api('/api/tv/return', {})
        : await api('/api/tv/open', { app: what })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.asking = false
      if ('refused' in reply) {
        view.tv.feedback = { text: tvRefusalText(reply.refused, what, view.tv.state), tone: 'error' }
        renderTvPanel()
        void refreshTv('background')
        return
      }
      const ticket = reply.ticket
      if (ticket.question) {
        view.tv.feedback = null
        renderTvPanel()
        openQuestion(ticket, opener, epoch)
      } else {
        void sendGo(ticket, epoch)
      }
    } catch (error) {
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.asking = false
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Nothing was sent."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "Couldn't send it. Nothing was sent."
      view.tv.feedback = { text, tone: 'error' }
      renderTvPanel()
    }
  }

  async function requestPause(minutes) {
    if (!view.active || view.tv.busyPause || viewer.role !== 'owner') return
    view.tv.busyPause = true
    view.tv.pauseError = ''
    renderTvPanel()
    try {
      const reply = await api('/api/tv/pause', { minutes })
      if (!view.active) return
      if ('refused' in reply) {
        view.tv.pauseError = "Couldn't update the pause. Try again."
      } else if (view.tv.state) {
        view.tv.state = { ...view.tv.state, pause: reply.pause }
        view.tv.fetchedAt = performance.now()
        view.tv.stateAge = 0
      }
      void refreshTv('background')
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      view.tv.pauseError = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "Couldn't update the pause. Try again."
    } finally {
      view.tv.busyPause = false
      if (view.active) renderTvPanel()
    }
  }

  async function requestResume() {
    if (!view.active || view.tv.busyPause || viewer.role !== 'owner') return
    view.tv.busyPause = true
    view.tv.pauseError = ''
    renderTvPanel()
    try {
      const reply = await api('/api/tv/resume', {})
      if (!view.active) return
      if ('refused' in reply) {
        view.tv.pauseError = "Couldn't update the pause. Try again."
      } else if (view.tv.state) {
        view.tv.state = { ...view.tv.state, pause: null }
        view.tv.fetchedAt = performance.now()
        view.tv.stateAge = 0
      }
      void refreshTv('background')
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      view.tv.pauseError = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "Couldn't update the pause. Try again."
    } finally {
      view.tv.busyPause = false
      if (view.active) renderTvPanel()
    }
  }

  function reconcileTvState(data) {
    if (viewer.role === 'owner' && data.canPause === false) {
      onRoleChange('member')
    }
    view.tv.loaded = true
    if (data.available && data.state) {
      view.tv.available = true
      view.tv.state = data.state
      view.tv.stateAge = typeof data.stateAge === 'number' ? data.stateAge : 0
      view.tv.fetchedAt = performance.now()

      const last = data.state.last
      const tracked = view.tv.tracked
      if (tracked && last && last.id === tracked.id) {
        view.tv.reconciling = false
        tracked.lostReply = false
        tracked.sawInState = true
        applyActionResult(last)
        const settledTracked = view.tv.tracked
        if (settledTracked?.settled && !view.tv.feedback?.isUnconfirmed) {
          if (settledTracked.outcome === 'opened' && settledTracked.what !== 'return' &&
              data.state.reading.on === 'app' && data.state.reading.app === settledTracked.what) {
            settledTracked.sawOpenedApp = true
          } else if ((settledTracked.sawOpenedApp &&
              (data.state.reading.on !== 'app' || data.state.reading.app !== settledTracked.what)) ||
              data.state.reading.on === 'off') {
            view.tv.feedback = null
          }
        }
      } else if (tracked && tracked.lostReply && !data.state.busy) {
        void checkLostGoOnce(tracked, view.tv.epoch)
      } else if (tracked && tracked.settled && !view.tv.feedback?.isUnconfirmed &&
        ((tracked.sawInState && (!last || last.id !== tracked.id)) ||
         (last && last.id !== tracked.id && last.id !== tracked.prevLastId) ||
         data.state.reading.on === 'off')) {
        view.tv.tracked = null
        view.tv.feedback = null
        if (last && last.outcome === 'unconfirmed' && last.age < HOUR_MS) {
          view.tv.feedback = { text: tvResultText(last), tone: 'error', resultId: last.id, isUnconfirmed: true }
        }
      } else if (tracked && tracked.outcome === 'working' && !view.tv.sending && !data.state.busy &&
        (tracked.sawInState || (last && last.id !== tracked.id && last.id !== tracked.prevLastId))) {
        view.tv.tracked = null
        if (last && last.outcome === 'unconfirmed' && last.age < HOUR_MS) {
          view.tv.feedback = { text: tvResultText(last), tone: 'error', resultId: last.id, isUnconfirmed: true }
        } else {
          view.tv.feedback = null
        }
      } else if (!tracked && !view.tv.asking && !view.tv.sending) {
        if (last && last.outcome === 'working') {
          applyActionResult(last)
        } else if (last && last.outcome === 'unconfirmed' && last.age < HOUR_MS) {
          view.tv.feedback = { text: tvResultText(last), tone: 'error', resultId: last.id, isUnconfirmed: true }
        } else if (view.tv.feedback?.isUnconfirmed && (!last || last.outcome !== 'unconfirmed' || last.age >= HOUR_MS)) {
          view.tv.feedback = null
        }
      }
    } else {
      view.tv.available = false
      view.tv.state = null
      view.tv.stateAge = 0
      view.tv.fetchedAt = performance.now()
      if (!view.tv.reconciling && !view.tv.feedback?.isUnconfirmed) {
        view.tv.feedback = null
      }
    }
    content.hidden = false
    renderTvPanel()
  }

  function renderTvPanel() {
    updateQuestionExpiry()
    const live = currentTvView()
    if (!view.tv.loaded) {
      tvStatusText.textContent = 'Checking the TV…'
      tvPauseStatus.hidden = true
      tvEmptyActions.hidden = true
      tvAppsWrap.hidden = true
      unmountPauseSection()
      renderTvFeedback()
      return
    }
    if (!live) {
      tvStatusText.textContent = TV_UNAVAILABLE_TEXT
      tvStatusCard.classList.toggle('tv-empty', true)
      tvPauseStatus.hidden = true
      tvEmptyActions.hidden = true
      tvAppsWrap.hidden = true
      unmountPauseSection()
      renderTvFeedback()
      return
    }

    const { state, readingAge, pauseLeft } = live
    tvStatusCard.classList.toggle('tv-empty', false)
    tvStatusText.textContent = tvOnNowText(state, readingAge)
    if (pauseLeft > 0) {
      tvPauseStatus.textContent = tvPauseText(pauseLeft)
      tvPauseStatus.hidden = false
    } else {
      tvPauseStatus.textContent = ''
      tvPauseStatus.hidden = true
    }

    const actions = state.actions
    const listedApps = actions.filter(item => TV_APPS.includes(item))
    const hasReturn = actions.includes('return')
    const hasAnyAction = listedApps.length > 0 || hasReturn
    const staleReading = state.reading.on !== 'unreachable' && state.reading.on !== 'needsPairing' &&
      (readingAge === null || readingAge > TV_READING_MAX_AGE_MS)
    const cantAct = TV_CANT_ACT_ON.has(state.reading.on) || state.busy || staleReading
    const disableActions = cantAct || isTvActionBusy() || Boolean(view.tv.question)

    if (!hasAnyAction) {
      tvEmptyActions.hidden = false
      tvAppsWrap.hidden = true
    } else {
      tvEmptyActions.hidden = true
      tvAppsWrap.hidden = false
      const nextKey = listedApps.join(',')
      if (view.tv.actionsKey !== nextKey) {
        view.tv.actionsKey = nextKey
        const nodes = listedApps.map(app => tvAppButtons.get(app))
        tvAppButtonsGrid.replaceChildren(...nodes)
      }
      tvAppButtonsGrid.hidden = listedApps.length === 0
      for (const app of listedApps) {
        const control = tvAppButtons.get(app)
        control.disabled = disableActions
      }
      returnButton.hidden = !hasReturn
      returnButton.disabled = disableActions
      returnPauseHint.hidden = !(hasReturn && pauseLeft > 0)
      jellyfinNote.hidden = false
    }

    if (viewer.role === 'owner') {
      mountPauseSection()
      for (const control of pauseButtons.values()) {
        control.disabled = view.tv.busyPause
      }
      resumeActions.hidden = !(pauseLeft > 0)
      resumeButton.hidden = !(pauseLeft > 0)
      resumeButton.disabled = view.tv.busyPause
      setInline(pauseErrorLine, view.tv.pauseError)
    } else {
      unmountPauseSection()
    }

    renderTvFeedback()
  }

  function renderTvFeedback() {
    const fb = view.tv.feedback
    if (!fb || !fb.text) {
      tvFeedback.hidden = true
      tvFeedback.textContent = ''
      return
    }
    tvFeedback.hidden = false
    tvFeedback.textContent = fb.text
    tvFeedback.classList.toggle('inline-error', fb.tone === 'error')
    tvFeedback.classList.toggle('tv-status', fb.tone !== 'error')
  }

  async function refreshTv(mode = 'background') {
    if (!view.active || (mode === 'background' && view.tv.refreshing)) return
    const sequence = ++view.tv.sequence
    const current = () => view.active && view.tv.sequence === sequence
    view.tv.refreshing = true
    try {
      const data = await api('/api/tv')
      if (!current()) return
      reconcileTvState(data)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        await onAccessLost()
      } else {
        view.tv.loaded = true
        content.hidden = false
        renderTvPanel()
      }
    } finally {
      if (current()) view.tv.refreshing = false
    }
  }

  function scheduleTvPoll() {
    clearTimeout(view.tv.timer)
    if (!view.active) return
    view.tv.timer = setTimeout(() => {
      if (!view.active) return
      if (document.visibilityState === 'visible') {
        renderTvPanel()
        void refreshTv('background')
      }
      scheduleTvPoll()
    }, TV_POLL_MS)
  }

  // --- Settings render & actions ---

  function renderCount() {
    const count = countCharacters(textarea.value)
    const over = count > MAX_MESSAGE
    countLine.classList.toggle('inline-error', over)
    countLine.textContent = over
      ? count + ' / ' + MAX_MESSAGE + ' · ' + (count - MAX_MESSAGE) + ' over the limit'
      : count + ' / ' + MAX_MESSAGE
  }

  function renderExpiry() {
    for (const [value, control] of expiryButtons) {
      control.setAttribute('aria-pressed', String(value === view.expiry))
    }
    const now = serverNow()
    const until = previewExpiry(view.expiry, now)
    expiryPreview.textContent = formatLeavesAt(until, now, { isMidnight: view.expiry === 'midnight' })
  }

  function renderCurrent() {
    const now = serverNow()
    const live = activeMessage()
    if (view.wasLive && !live) setInline(messageStatus, '')
    view.wasLive = !!live
    const pending = view.data?.published === false
    if (live) {
      currentWrap.classList.toggle('tv-empty', false)
      currentHeading.textContent = pending ? 'Saved for the TV' : 'On the TV now'
      currentText.textContent = live.text
      currentText.hidden = false
      currentUntil.textContent = formatLeavesAt(live.until, now)
      currentUntil.hidden = false
      clearButton.hidden = false
      clearButton.disabled = view.busyMessage
      replaceHint.hidden = false
    } else if (pending) {
      currentWrap.classList.toggle('tv-empty', true)
      currentHeading.textContent = view.pendingMessage?.kind === 'clear' ? 'Clearing from the TV' : 'Updating the TV'
      currentText.textContent = ''
      currentText.hidden = true
      currentUntil.textContent = 'Waiting for the TV to receive the update.'
      currentUntil.hidden = false
      clearButton.hidden = true
      replaceHint.hidden = true
    } else {
      currentWrap.classList.toggle('tv-empty', true)
      currentHeading.textContent = 'No message on the TV right now.'
      currentText.textContent = ''
      currentText.hidden = true
      currentUntil.textContent = 'Type one below to show it on the home screen.'
      currentUntil.hidden = false
      clearButton.hidden = true
      replaceHint.hidden = true
    }
    postButton.disabled = view.busyMessage
  }

  function renderSpeed() {
    if (viewer.role !== 'owner' || typeof view.data?.seconds !== 'number') {
      unmountSpeedPanel()
      return
    }
    mountSpeedPanel()
    const chosen = view.speedDraft ?? view.data.seconds
    speedReadout.textContent = speedLabel(chosen)
    speedNote.textContent = describeSpeed(chosen)
    speedRange.value = String(chosen)
    for (const [preset, control] of speedPresets) {
      control.setAttribute('aria-pressed', String(preset === chosen))
    }
    speedSave.disabled = view.busySpeed || chosen === view.data.seconds
    speedSave.classList.toggle('tv-save-unchanged', !view.busySpeed && chosen === view.data.seconds)
  }

  function renderNotices() {
    const pending = view.data?.published === false
    publishNotice.hidden = !pending
    publishNotice.textContent = pending ? 'Saved, but not on the TV yet. Still trying.' : ''
    offlineNotice.hidden = !view.offline
    offlineNotice.textContent = view.offline ? 'Can’t reach Hafa TV. Trying again…' : ''
  }

  function render() {
    renderNotices()
    renderTvPanel()
    renderCount()
    renderExpiry()
    if (!view.data) return
    messagePanel.hidden = false
    renderCurrent()
    renderSpeed()
  }

  // Lines about an earlier version would describe someone else's change.
  function forgetOldLines(data) {
    if (!view.data) return
    if (view.data.messageVersion !== data.messageVersion || (view.wasLive && !data.message)) {
      setInline(messageError, '')
      setInline(messageStatus, '')
      view.wasLive = false
    }
    if (view.data.secondsVersion !== data.secondsVersion) {
      setInline(speedError, '')
      setInline(speedStatus, '')
    }
  }

  // The reply to a post can be lost after the server saved it.
  function findLostPost(data) {
    const sent = view.lostPost
    if (!sent || data.messageVersion === sent.version) return
    view.lostPost = null
    if (data.messageVersion !== sent.version + 1 || data.message?.text !== cleanText(sent.raw)) return
    view.foundVersion = data.messageVersion
    view.pendingMessage = { kind: 'post', version: data.messageVersion }
    clearSentDraft(sent.raw)
  }

  // Anything typed since it was sent is a new draft.
  function clearSentDraft(raw) {
    if (textarea.value !== raw) return
    textarea.value = ''
    saveDraft(draftTextKey, null)
  }

  // Says a saved change is done only when the TV was given that exact change.
  function settlePending(data) {
    findLostPost(data)
    const message = view.pendingMessage
    if (message && data.messageVersion !== message.version) {
      view.pendingMessage = null
    } else if (message && data.published) {
      view.pendingMessage = null
      const text = message.kind === 'clear' ? 'Cleared.'
        : activeMessage() ? 'Message is on the TV.'
          : 'That message’s time ran out before it reached the TV.'
      setInline(messageStatus, text)
      notify(text, true)
    }
    const speed = view.pendingSpeed
    if (speed && data.secondsVersion !== speed.version) {
      view.pendingSpeed = null
    } else if (speed && data.published) {
      view.pendingSpeed = null
      setInline(speedStatus, 'Slideshow speed saved.')
      notify('Slideshow speed saved.', true)
    }
  }

  function applySettings(data) {
    view.offline = false
    if (viewer.role === 'owner' && typeof data.seconds !== 'number') {
      onRoleChange('member')
    }
    forgetOldLines(data)
    view.data = data
    if (typeof data.serverTime === 'number') {
      view.serverTime = data.serverTime
      view.fetchedAt = performance.now()
    }
    if (view.speedDraft === data.seconds) {
      view.speedDraft = null
      saveDraft(draftSpeedKey, null)
    }
    settlePending(data)
    content.hidden = false
    messagePanel.hidden = false
    loading.hidden = true
    recovery.replaceChildren()
    render()
    schedulePoll()
  }

  // A read that started before a save can come back after it with the old state.
  function applySaved(data) {
    view.sequence += 1
    view.refreshing = false
    applySettings(data)
  }

  async function postMessage() {
    if (view.busyMessage || !view.data) return
    setInline(messageError, '')
    setInline(messageStatus, '')
    const raw = textarea.value
    const count = countCharacters(raw)
    if (count === 0) {
      setInline(messageError, 'Type a message before posting.')
      textarea.focus()
      return
    }
    if (count > MAX_MESSAGE) {
      setInline(messageError, 'Message is too long (' + count + ' of ' + MAX_MESSAGE + ' characters). Shorten it before posting.')
      textarea.focus()
      return
    }
    const version = view.data.messageVersion
    view.busyMessage = true
    renderCurrent()
    try {
      const result = await api('/api/settings/message', { text: raw, expiry: view.expiry, version })
      if (!view.active) return
      clearSentDraft(raw)
      view.lostPost = null
      view.pendingMessage = { kind: 'post', version: result.messageVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        if (view.foundVersion === error.current.messageVersion) return
        setInline(messageError, error.current.message
          ? 'Someone else updated the message. Review what’s on the TV now, then tap Post again to replace it.'
          : 'Someone else cleared the message. Tap Post again to send yours.')
      } else {
        if (error.status === undefined) view.lostPost = { raw, version }
        setInline(messageError, messageErrorText(error))
      }
    } finally {
      view.busyMessage = false
      if (view.active) render()
    }
  }

  async function clearMessage() {
    if (view.busyMessage || !view.data) return
    setInline(messageError, '')
    setInline(messageStatus, '')
    view.busyMessage = true
    renderCurrent()
    try {
      const result = await api('/api/settings/message/clear', {
        version: view.data.messageVersion
      })
      if (!view.active) return
      view.pendingMessage = { kind: 'clear', version: result.messageVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        setInline(messageError, error.current.message
          ? 'Someone else updated the message. Review it before clearing.'
          : 'The message was already cleared.')
      } else {
        setInline(messageError, messageErrorText(error))
      }
    } finally {
      view.busyMessage = false
      if (view.active) render()
    }
  }

  async function saveSpeed() {
    if (view.busySpeed || !view.data || viewer.role !== 'owner') return
    const chosen = view.speedDraft ?? view.data.seconds
    if (chosen === view.data.seconds) return
    setInline(speedError, '')
    setInline(speedStatus, '')
    view.busySpeed = true
    renderSpeed()
    try {
      const result = await api('/api/settings/speed', {
        seconds: chosen,
        version: view.data.secondsVersion
      })
      if (!view.active) return
      view.pendingSpeed = { version: result.secondsVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        const currentSpeed = error.current.seconds
        setInline(speedError, typeof currentSpeed !== 'number'
          ? 'Speed changed on another device.'
          : currentSpeed === chosen
            ? 'The speed is already ' + speedLabel(currentSpeed) + '.'
            : 'Someone else set the speed to ' + speedLabel(currentSpeed) + '. Tap Save speed to use ' + speedLabel(chosen) + ' instead.')
      } else {
        setInline(speedError, speedErrorText(error))
      }
    } finally {
      view.busySpeed = false
      if (view.active) render()
    }
  }

  async function refresh(mode = 'background') {
    if (!view.active || (mode === 'background' && view.refreshing)) return
    const sequence = ++view.sequence
    const current = () => view.active && view.sequence === sequence
    view.refreshing = true
    try {
      const data = await api('/api/settings')
      if (!current()) return
      applySettings(data)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        await onAccessLost()
      } else if (view.data) {
        view.offline = true
        renderNotices()
      } else {
        loading.hidden = true
        const line = node('p', 'Couldn’t load TV settings.', 'inline-error')
        line.role = 'status'
        recovery.replaceChildren(line, button('Try again', () => void refresh('manual')))
      }
    } finally {
      if (current()) view.refreshing = false
    }
  }

  function schedulePoll() {
    clearTimeout(view.timer)
    if (!view.active) return
    const interval = view.data?.published === false ? 1000 : 3000
    view.timer = setTimeout(() => {
      if (!view.active) return
      if (document.visibilityState === 'visible') {
        render()
        void refresh('background')
      }
      schedulePoll()
    }, interval)
  }

  content.append(tvControlPanel, messagePanel)
  main.replaceChildren(header, loading, recovery, publishNotice, offlineNotice, content)
  enterScreen(heading)
  renderCount()
  renderExpiry()
  renderTvPanel()
  void refresh('initial')
  void refreshTv('initial')
  schedulePoll()
  scheduleTvPoll()

  return {
    refresh() {
      void refresh('background')
      void refreshTv('background')
    },
    onHashChange() {
      if (view.tv.question && location.hash !== TV_CONFIRM_HASH) {
        discardQuestion({ closeDialog: true })
      }
    },
    fallbackFocus: () => refreshButton,
    stop() {
      view.active = false
      clearTimeout(view.timer)
      clearTimeout(view.tv.timer)
      discardQuestion({ closeDialog: false })
    }
  }
}
