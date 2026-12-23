const MAX_MESSAGE = 120
const MIN_SECONDS = 5
const MAX_SECONDS = 60
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const GUAM_OFFSET_MS = 10 * HOUR_MS
const SOON_MS = 15 * 60 * 1000

const EXPIRY_OPTIONS = [
  ['1h', '1 hour'],
  ['4h', '4 hours'],
  ['midnight', 'Midnight tonight'],
  ['3d', '3 days'],
  ['7d', '7 days']
]
const SPEED_PRESETS = [5, 8, 15, 30, 60]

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

export function tvScreen({
  main, node, box, panel, button, api, notify, enterScreen, readDraft, saveDraft,
  viewer, onRoleChange, onAccessLost
}) {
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
    timer: null
  }

  const heading = node('h1', 'TV')
  const refreshButton = button('Refresh', () => void refresh('manual'))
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

  // --- Home screen message section (first) ---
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
    choice.dataset.control = 'tv-expiry:' + value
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
      control.dataset.control = 'tv-speed:' + preset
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
    renderCount()
    renderExpiry()
    if (!view.data) return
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

  content.append(messagePanel)
  main.replaceChildren(header, loading, recovery, publishNotice, offlineNotice, content)
  enterScreen(heading)
  renderCount()
  renderExpiry()
  void refresh('initial')
  schedulePoll()

  return {
    refresh: () => refresh('background'),
    stop() {
      view.active = false
      clearTimeout(view.timer)
    }
  }
}
