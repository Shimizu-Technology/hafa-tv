import { guamDate, guamTime, guamWeekday } from './dates.js'
import { icon, listRow } from './parts.js'
import { can, earlierTv } from './rights.js'

// What the TV shows beside the photos: the message, the theme, their dates and how long each photo stays. TV opens the
// message and Settings the rest, each as a sheet of its own, but the dates are a switch. What somebody typed or chose
// stays in its sheet until it's saved.

const MAX_MESSAGE = 120
const MIN_SECONDS = 5
const MAX_SECONDS = 60
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const GUAM_OFFSET_MS = 10 * HOUR
const SOON_MS = 15 * 60 * 1000

const EXPIRY_OPTIONS = [
  ['1h', '1 hour'],
  ['4h', '4 hours'],
  ['midnight', 'Midnight tonight'],
  ['3d', '3 days'],
  ['7d', '7 days']
]
const SPEED_PRESETS = [5, 8, 15, 30, 60]
const THEMES = [
  ['auto', 'By date', 'Dresses up by itself for the season. Christmas is up from December 1 to 26, New Year from December 30 to January 2.'],
  ['christmas', 'Christmas', 'Snow, lights and “Merry Christmas” until you change it.'],
  ['newyear', 'New Year', 'A gold garland, confetti and slow fireworks until you change it. On December 31, a big count to midnight and “Happy New Year”.'],
  ['none', 'None', 'Just the photos, all year.']
]

// The same clean-up the server does before it saves a message.
function cleanText(raw) {
  return raw
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .normalize('NFC')
}

const countCharacters = raw => [...cleanText(raw)].length

const UNCONFIRMED = ' This may not have been saved. Check what’s shown here, then try again.'

function previewExpiry(choice, time) {
  if (choice === '1h') return time + HOUR
  if (choice === '4h') return time + 4 * HOUR
  if (choice === '3d') return time + 3 * DAY
  if (choice === '7d') return time + 7 * DAY
  const day = Math.floor((time + GUAM_OFFSET_MS) / DAY)
  return (day + 1) * DAY - GUAM_OFFSET_MS
}

function isGuamMidnight(until, now) {
  const day = Math.floor((now + GUAM_OFFSET_MS) / DAY)
  return until === (day + 1) * DAY - GUAM_OFFSET_MS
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
  if (guamDate.format(until) === guamDate.format(now)) return 'Leaves at ' + timeText
  return 'Leaves ' + guamWeekday.format(until) + ' at ' + timeText
}

function describeSpeed(seconds) {
  if (seconds <= 6) return 'Quick. Moves briskly from photo to photo.'
  if (seconds === 8) return 'Steady. The default pace, easy to glance up at.'
  if (seconds <= 12) return 'Steady. Comfortable for glancing up.'
  if (seconds <= 25) return 'Relaxed. Lingers on each photo.'
  return 'Slow. Feels like a framed photo on the wall.'
}

const speedLabel = seconds => seconds + ' seconds per photo'

const SAVE_PROBLEMS = {
  'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
  'slow-down': 'Wait a minute and try again.',
  'try-again': 'Something went wrong on Hafa TV. Try again.'
}

function saveErrorText(error, own, otherwise) {
  if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + UNCONFIRMED
  return own[error.message] ?? SAVE_PROBLEMS[error.message] ?? otherwise
}

const messageErrorText = error => saveErrorText(error, {
  'message-empty': 'Type a message before posting.',
  'message-too-long': 'Message is too long. Shorten it to 120 characters or fewer.',
  'body-too-large': 'Message is too long. Shorten it to 120 characters or fewer.',
  'invalid-message': 'Remove unsupported control characters and try again.',
  'invalid-expiry': 'Choose when the message should leave the TV.'
}, 'Couldn’t save the message. Try again.')
const speedErrorText = error => saveErrorText(error, {
  'invalid-seconds': 'Choose a whole number between 5 and 60 seconds.'
}, 'Couldn’t save the slideshow speed. Try again.')
const datesErrorText = error => saveErrorText(error, {}, 'Couldn’t change the photo dates. Try again.')
const themeErrorText = error => saveErrorText(error, {}, 'Couldn’t change the theme. Try again.')

// `onChange` is called when there may be something new for the rows on the page.
export function screenSettings({
  viewer, node, box, button, api, guard, awake, readDraft, saveDraft, openModal, closeModal, dialog, notify, toast,
  untilBack, onAccessLost, onChange
}) {
  const draftKey = name => 'tv:' + viewer.id + ':' + name
  const savedExpiry = readDraft(draftKey('expiry'))
  const view = {
    active: true,
    data: null,
    offline: false,
    refreshing: false,
    sequence: 0,
    serverTime: Date.now(),
    fetchedAt: performance.now(),
    expiry: EXPIRY_OPTIONS.some(([value]) => value === savedExpiry) ? savedExpiry : 'midnight',
    speedDraft: null, // Chosen in its open sheet, or on its way.
    busyMessage: false,
    busySpeed: null, // The one that's being saved.
    speedNext: null, // Another one was tapped meanwhile: in which opening of the sheet.
    busyTheme: null,
    busyDates: false,
    pendingMessage: null,
    pendingSpeed: null,
    pendingTheme: null,
    lostPost: null,
    lostPostLine: false,
    foundVersion: null,
    wasLive: false,
    timer: null
  }

  function guardedButton(text, key, onActivate, className, options) {
    const control = node('button', text, className)
    control.type = 'button'
    control.dataset.control = key
    guard.register(control, { key, onActivate, ...options })
    return control
  }

  // It's only chosen here, and saved with the button under it. So a quick tap counts, also on both.
  function choiceButton(text, key, onTap) {
    const control = button(text, onTap)
    control.dataset.control = key
    control.dataset.steady = control.dataset.quick = ''
    return control
  }

  // Theme and speed are for whoever has the whole TV switch. For the others they aren't in the answer.
  const hasSetting = name => can(viewer, 'tv') && (!view.data || view.data[name] !== undefined)

  // --- A sheet ---

  // `needs` is the right it takes, and it closes when that goes. Its fields come with the first answer. What it says has room at its end, so nothing in it moves.
  // `atOnce`: what's in it is easily undone, so a quick tap after opening it counts.
  function sheet({ name, title, needs, mayShow, atOnce = false }, ...fields) {
    const heading = node('h2', title)
    heading.id = 'dialog-title'
    heading.tabIndex = -1
    const loading = node('p', 'Loading TV settings…')
    loading.role = 'status'
    const recovery = node('div', '', 'stack')
    recovery.hidden = true
    const failed = node('p', '', 'inline-error')
    failed.role = 'status'
    recovery.append(failed, guardedButton('Try again', 'tv-retry:' + name, () => void refresh('manual')))
    const body = node('div', '', 'stack sheet-body')
    body.append(...fields)
    const error = node('p', '', 'inline-error')
    const status = node('p', '', 'details tv-status')
    const notice = node('p', '', 'details tv-notice')
    for (const line of [error, status, notice]) {
      line.role = 'status'
      line.hidden = true
    }
    const said = node('div', '', 'sheet-said')
    said.append(error, status, notice)
    body.append(said)
    const content = box(heading, loading, recovery, body)
    content.classList.add('settings-sheet')
    const isOpen = () => dialog.open && dialog.firstChild === content
    let openings = 0
    return {
      content, error, status, isOpen,
      get opening() { return openings }, // Which time it's open. A save closes only the one it was tapped in.
      open(opener) {
        if (!mayShow()) return
        openings++
        const show = () => {
          render()
          openModal(opener, content, { needs, focus: () => heading.focus({ preventScroll: true }) })
        }
        if (atOnce) guard.own(show)
        else {
          show()
          guard.resetAll()
        }
        void refresh('background')
        schedulePoll()
      },
      // Where a tap was that made its own button go.
      keepFocus() {
        if (isOpen() && (!document.activeElement || document.activeElement === document.body)) heading.focus({ preventScroll: true })
      },
      render() {
        loading.hidden = Boolean(view.data) || view.offline
        recovery.hidden = Boolean(view.data) || !view.offline
        setInline(failed, loadProblem())
        body.hidden = !view.data
        setInline(notice, view.offline ? 'Can’t reach Hafa TV. Trying again…'
          : view.data?.published === false ? 'Saved, but not on the TV yet. Still trying.' : '')
        if (isOpen() && !mayShow()) closeModal(content)
      }
    }
  }

  function setInline(line, text) {
    line.hidden = !text
    if (line.textContent !== text) line.textContent = text
  }

  // Said in the sheet, or above the tabs once somebody has closed it.
  function say(target, text, tone) {
    const line = tone === 'bad' ? target.error : target.status
    if (tone === 'bad') line.classList.toggle('inline-error', true)
    setInline(line, text)
    if (!target.isOpen()) toast({ text, tone })
    else if (tone === 'good') notify(text, true)
  }

  function sayNothing(target) {
    setInline(target.error, '')
    setInline(target.status, '')
  }

  // The line can say something else by the time the connection is back.
  function checkWhenBack(line, error) {
    if (error.reason) untilBack(line)
  }

  // --- Message ---

  const currentWrap = node('div', '', 'tv-current')
  const currentHeading = node('p', '', 'tv-current-label')
  const currentText = node('p', '', 'tv-live-text')
  const currentUntil = node('p', '', 'details tv-live-until')
  const clearButton = guardedButton('Clear', 'tv-clear', () => void clearMessage(), '', { withKeyboard: true })
  const currentInfo = node('div', '', 'tv-current-info')
  currentInfo.append(currentHeading, currentText, currentUntil)
  currentWrap.append(currentInfo, clearButton)

  const form = node('form')
  const textLabel = node('label')
  const textarea = node('textarea')
  textarea.rows = 3
  textarea.autocomplete = 'off'
  textarea.placeholder = 'Dinner at 6'
  textarea.value = readDraft(draftKey('message')) ?? ''
  textLabel.append(node('span', 'New message'), textarea)

  const metaRow = node('div', '', 'row tv-meta')
  const countLine = node('p', '', 'details tv-count')
  const replaceHint = node('p', 'Posting replaces the current message.', 'details')
  replaceHint.hidden = true
  metaRow.append(countLine, replaceHint)

  const expiryWrap = node('div', '', 'stack tv-expiry')
  const expiryGroup = node('div', '', 'even-choices message-times tv-choices')
  expiryGroup.setAttribute('role', 'group')
  expiryGroup.setAttribute('aria-label', 'How long the message stays up')
  const expiryButtons = new Map(EXPIRY_OPTIONS.map(([value, label]) => {
    const choice = choiceButton(label, 'tv-expiry:' + value, () => {
      view.expiry = value
      saveDraft(draftKey('expiry'), value)
      guard.own(renderExpiry)
    })
    expiryGroup.append(choice)
    return [value, choice]
  }))
  const expiryPreview = node('p', '', 'details tv-expiry-preview')
  expiryWrap.append(node('p', 'How long it stays up', 'tv-field-label'), expiryGroup, expiryPreview)

  const postButton = node('button', 'Post', 'primary')
  postButton.type = 'submit'
  postButton.dataset.control = 'tv-post'
  postButton.dataset.steady = ''
  guard.register(postButton, { key: 'tv-post', withKeyboard: true })
  form.append(textLabel, metaRow, expiryWrap, postButton)
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!guard.allowSubmit(postButton)) return
    void postMessage()
  })
  textarea.addEventListener('input', () => {
    saveDraft(draftKey('message'), textarea.value)
    setInline(messageSheet.error, '')
    guard.own(renderCount)
  })
  const messageSheet = sheet({ name: 'message', title: 'Message on the TV', needs: earlierTv, mayShow: () => can(viewer, 'tv-apps') }, currentWrap, form)

  // --- Theme ---

  const themeGroup = node('div', '', 'list-card theme-choices')
  themeGroup.setAttribute('role', 'group')
  themeGroup.setAttribute('aria-label', 'Theme')
  const themeChoices = new Map(THEMES.map(([theme, title, details]) => {
    const control = listRow({ title, details, onTap() {}, arrow: false })
    control.dataset.control = 'tv-theme:' + theme
    control.dataset.quick = ''
    guard.register(control, { key: control.dataset.control, onActivate: () => void saveTheme(theme) })
    control.append(icon('check'))
    themeGroup.append(control)
    return [theme, control]
  }))
  const themeSheet = sheet({ name: 'theme', title: 'Theme', needs: 'tv', mayShow: () => hasSetting('theme'), atOnce: true }, themeGroup)

  // --- New photo every ---

  const speedReadout = node('p', '', 'tv-speed-value')
  const speedNote = node('p', '', 'details tv-speed-note')
  const speedRange = node('input')
  speedRange.type = 'range'
  speedRange.min = String(MIN_SECONDS)
  speedRange.max = String(MAX_SECONDS)
  speedRange.step = '1'
  speedRange.setAttribute('aria-label', 'Seconds per photo')
  speedRange.addEventListener('input', () => selectSpeed(Number(speedRange.value)))
  const sliderWrap = node('div', '', 'tv-speed-slider')
  sliderWrap.append(speedRange)
  const presetGroup = node('div', '', 'even-choices speed-choices tv-choices')
  presetGroup.setAttribute('role', 'group')
  presetGroup.setAttribute('aria-label', 'Quick speed choices')
  const speedPresets = new Map(SPEED_PRESETS.map(preset => {
    const control = choiceButton(preset + 's', 'tv-speed:' + preset, () => {
      selectSpeed(preset)
      void saveSpeed()
    })
    control.setAttribute('aria-label', preset + ' seconds')
    presetGroup.append(control)
    return [preset, control]
  }))
  const speedSave = guardedButton('Save speed', 'tv-save-speed', () => void saveSpeed(), 'primary')
  speedSave.dataset.steady = ''
  const speedSheet = sheet({ name: 'speed', title: 'New photo every', needs: 'tv', mayShow: () => hasSetting('seconds'), atOnce: true }, speedReadout, speedNote, sliderWrap, presetGroup, speedSave)

  const settingsSheets = [messageSheet, themeSheet, speedSheet]

  function selectSpeed(value) {
    if (!Number.isInteger(value) || value < MIN_SECONDS || value > MAX_SECONDS) return
    sayNothing(speedSheet)
    view.speedNext = null
    // While a save is on its way the old speed is still a choice worth keeping.
    view.speedDraft = view.data && view.busySpeed === null && value === view.data.seconds ? null : value
    guard.own(renderSpeed)
  }

  // --- What's known ---

  const serverNow = () => view.serverTime + Math.max(0, Math.round(performance.now() - view.fetchedAt))

  function activeMessage() {
    const message = view.data?.message
    return message && message.until > serverNow() ? message : null
  }

  // --- Drawing ---

  function renderCount() {
    const count = countCharacters(textarea.value)
    const over = count > MAX_MESSAGE
    countLine.classList.toggle('inline-error', over)
    countLine.textContent = count + ' / ' + MAX_MESSAGE + (over ? ' · ' + (count - MAX_MESSAGE) + ' over the limit' : '')
  }

  function renderExpiry() {
    for (const [value, control] of expiryButtons) control.setAttribute('aria-pressed', String(value === view.expiry))
    const now = serverNow()
    expiryPreview.textContent = formatLeavesAt(previewExpiry(view.expiry, now), now, { isMidnight: view.expiry === 'midnight' })
  }

  function renderCurrent() {
    const now = serverNow()
    const live = activeMessage()
    if (view.wasLive && !live) setInline(messageSheet.status, '')
    view.wasLive = !!live
    const pending = view.data?.published === false
    currentWrap.classList.toggle('tv-empty', !live)
    currentText.textContent = live?.text ?? ''
    currentText.hidden = !live
    clearButton.hidden = !live
    clearButton.disabled = view.busyMessage
    replaceHint.hidden = !live
    if (live) {
      currentHeading.textContent = pending ? 'Saved for the TV' : 'On the TV now'
      currentUntil.textContent = formatLeavesAt(live.until, now)
    } else if (pending) {
      currentHeading.textContent = view.pendingMessage?.kind === 'clear' ? 'Clearing from the TV' : 'Updating the TV'
      currentUntil.textContent = 'Waiting for the TV to receive the update.'
    } else {
      currentHeading.textContent = 'No message on the TV right now.'
      currentUntil.textContent = 'Type one below to show it on the home screen.'
    }
    postButton.disabled = view.busyMessage
  }

  function renderSpeed() {
    if (!hasSetting('seconds')) {
      view.speedDraft = null
      return
    }
    const chosen = view.speedDraft ?? view.data.seconds
    speedReadout.textContent = speedLabel(chosen)
    const saving = view.busySpeed !== null && (view.speedNext !== null || chosen === view.busySpeed)
    speedNote.textContent = describeSpeed(chosen) +
      (saving ? ' Saving…' : view.busySpeed !== null || chosen !== view.data.seconds ? ' Not saved yet.' : '')
    speedRange.value = String(chosen)
    speedRange.setAttribute('aria-valuetext', chosen + ' seconds')
    for (const [preset, control] of speedPresets) control.setAttribute('aria-pressed', String(preset === chosen))
    speedSave.disabled = view.busySpeed !== null || chosen === view.data.seconds
    speedSave.classList.toggle('tv-save-unchanged', view.busySpeed === null && chosen === view.data.seconds)
    guard.syncAll()
  }

  function renderTheme() {
    if (typeof view.data?.theme !== 'string') return
    const chosen = view.busyTheme ?? view.data.theme
    for (const [theme, control] of themeChoices) {
      control.setAttribute('aria-pressed', String(theme === chosen))
      control.disabled = view.busyTheme !== null
    }
    guard.syncAll()
  }

  function render() {
    renderCount()
    renderExpiry()
    if (view.data) {
      renderCurrent()
      renderTheme()
      renderSpeed()
    }
    for (const each of settingsSheets) each.render()
    guard.syncAll()
    onChange()
  }

  // --- Saving ---

  // Lines about an earlier version would describe someone else's change.
  function forgetOldLines(data) {
    if (!view.data) return
    if (view.data.messageVersion !== data.messageVersion || (view.wasLive && !data.message)) {
      sayNothing(messageSheet)
      view.wasLive = false
    }
    if (view.data.themeVersion !== data.themeVersion) sayNothing(themeSheet)
    if (view.data.secondsVersion !== data.secondsVersion) sayNothing(speedSheet)
  }

  // The reply to a post can be lost after the server saved it.
  function findLostPost(data) {
    const sent = view.lostPost
    if (!sent || data.messageVersion === sent.version) return
    view.lostPost = null
    if (data.messageVersion !== sent.version + 1 || data.message?.text !== cleanText(sent.raw)) return
    view.foundVersion = data.messageVersion
    view.pendingMessage = { kind: 'post', version: data.messageVersion }
    finish(messageSheet, clearSentDraft(sent.raw), sent.opening)
  }

  // Anything typed since it was sent is a new draft. Says whether there was nothing new.
  function clearSentDraft(raw) {
    if (textarea.value !== raw) return false
    textarea.value = ''
    saveDraft(draftKey('message'), null)
    return true
  }

  // Saved, so its sheet closes, and what `settlePending` says stands above the tabs. Until the TV has it, the quiet
  // line there says so. With something new typed or chosen in it meanwhile, the sheet stays.
  function finish(target, nothingNew, opening = target.opening) {
    if (!nothingNew || opening !== target.opening || !target.isOpen()) return
    closeModal(target.content)
    guard.resetAll() // It closed by itself. What was behind it may be under a finger.
  }

  // Says a saved change is done only when the TV was given that exact change.
  function settlePending(data) {
    findLostPost(data)
    const message = view.pendingMessage
    if (message && data.messageVersion !== message.version) {
      view.pendingMessage = null
    } else if (message && data.published) {
      view.pendingMessage = null
      if (view.lostPostLine) setInline(messageSheet.error, '')
      say(messageSheet, message.kind === 'clear' ? 'Cleared.'
        : activeMessage() ? 'Message is on the TV.'
          : 'That message’s time ran out before it reached the TV.', 'good')
    }
    const theme = view.pendingTheme
    if (theme && data.themeVersion !== theme.version) {
      view.pendingTheme = null
    } else if (theme && data.published) {
      view.pendingTheme = null
      say(themeSheet, 'Theme saved.', 'good')
    }
    const speed = view.pendingSpeed
    if (speed && data.secondsVersion !== speed.version) {
      view.pendingSpeed = null
    } else if (speed && data.published) {
      view.pendingSpeed = null
      // With another one chosen in the open sheet, the line there says that one isn't saved.
      if (!speedSheet.isOpen() || (view.speedDraft ?? data.seconds) === data.seconds) say(speedSheet, 'Slideshow speed saved.', 'good')
    }
  }

  // The same speed is no choice any more.
  function forgetSpeedDraft(saved) {
    if (view.speedDraft !== saved) return
    view.speedDraft = null
  }

  function applySettings(data) {
    view.offline = false
    forgetOldLines(data)
    view.data = data
    if (typeof data.serverTime === 'number') {
      view.serverTime = data.serverTime
      view.fetchedAt = performance.now()
    }
    // While a speed save is on its way the old speed is still a choice worth keeping.
    if (view.busySpeed === null) forgetSpeedDraft(data.seconds)
    settlePending(data)
    render()
    schedulePoll()
  }

  // A read that started before a save can come back after it with the old state.
  function applySaved(data) {
    view.sequence += 1
    view.refreshing = false
    // Two replies can cross. The older one doesn't bring back the speed it was made with, nor whether the dates show.
    for (const [setting, version] of [['seconds', 'secondsVersion'], ['dates', 'datesVersion']]) {
      if (view.data?.[version] > data[version]) data = { ...data, [setting]: view.data[setting], [version]: view.data[version] }
    }
    applySettings(data)
  }

  async function postMessage() {
    if (view.busyMessage || !view.data) return
    view.lostPostLine = false
    sayNothing(messageSheet)
    const raw = textarea.value
    const count = countCharacters(raw)
    if (count === 0 || count > MAX_MESSAGE) {
      say(messageSheet, count === 0 ? 'Type a message before posting.'
        : 'Message is too long (' + count + ' of ' + MAX_MESSAGE + ' characters). Shorten it before posting.', 'bad')
      textarea.focus()
      return
    }
    const version = view.data.messageVersion
    const { opening } = messageSheet
    view.busyMessage = true
    renderCurrent()
    try {
      const result = await api('/api/settings/message', { text: raw, expiry: view.expiry, version })
      if (!view.active) return
      finish(messageSheet, clearSentDraft(raw), opening)
      view.lostPost = null
      view.pendingMessage = { kind: 'post', version: result.messageVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        if (view.foundVersion === error.current.messageVersion) return
        say(messageSheet, error.current.message
          ? 'Someone else updated the message. Review what’s on the TV now, then tap Post again to replace it.'
          : 'Someone else cleared the message. Tap Post again to send yours.', 'bad')
      } else {
        if (error.status === undefined) {
          view.lostPost = { raw, version, opening }
          view.lostPostLine = true
        }
        say(messageSheet, messageErrorText(error), 'bad')
        checkWhenBack(messageSheet.error, error)
      }
    } finally {
      view.busyMessage = false
      if (view.active) settle(messageSheet)
    }
  }

  async function clearMessage() {
    if (view.busyMessage || !view.data) return
    view.lostPostLine = false
    sayNothing(messageSheet)
    view.busyMessage = true
    renderCurrent()
    guard.syncAll()
    try {
      const result = await api('/api/settings/message/clear', { version: view.data.messageVersion })
      if (!view.active) return
      view.pendingMessage = { kind: 'clear', version: result.messageVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        say(messageSheet, error.current.message
          ? 'Someone else updated the message. Review it before clearing.'
          : 'The message was already cleared.', 'bad')
      } else if (error.status === undefined && !view.data.message) {
        view.pendingMessage = { kind: 'clear', version: view.data.messageVersion } // Only the answer got lost.
        settlePending(view.data)
      } else {
        say(messageSheet, messageErrorText(error), 'bad')
        checkWhenBack(messageSheet.error, error)
      }
    } finally {
      view.busyMessage = false
      if (view.active) settle(messageSheet)
    }
  }

  // One that goes after another carries on from what that one saved. If somebody else set a speed in between, the server
  // refuses it, even when the page has heard of theirs already.
  async function saveSpeed(opening = speedSheet.opening, version = view.data?.secondsVersion) {
    if (!view.data || !can(viewer, 'tv')) return
    if (view.busySpeed !== null) { // Another one goes right after.
      view.speedNext = view.speedDraft !== view.busySpeed ? opening : null
      renderSpeed()
      return
    }
    const chosen = view.speedDraft ?? view.data.seconds
    if (chosen === view.data.seconds) return finish(speedSheet, true, opening) // It's that already.
    sayNothing(speedSheet)
    view.busySpeed = chosen
    renderSpeed()
    let saved = null // The version it has now.
    try {
      const result = await api('/api/settings/speed', { seconds: chosen, version })
      if (!view.active) return
      saved = result.secondsVersion
      finish(speedSheet, view.speedDraft === chosen, opening)
      if (view.speedNext === null) view.pendingSpeed = { version: result.secondsVersion }
      view.busySpeed = null
      forgetSpeedDraft(result.seconds) // Also when another device has set a newer one meanwhile.
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      const theirs = error.status === 409 && error.current
      const last = view.speedDraft ?? chosen // What was tapped last, maybe since this one was sent.
      if (theirs) {
        view.busySpeed = null
        applySaved(error.current)
      }
      if ((theirs || error.status === undefined) && [chosen, last].includes(view.data.seconds)) {
        saved = view.data.secondsVersion // Only the answer got lost, or somebody else has just chosen the same.
        const isLast = view.data.seconds === last
        if (isLast) {
          finish(speedSheet, true, view.speedNext ?? opening)
          view.speedNext = null
        }
        if (view.speedNext === null) view.pendingSpeed = { version: view.data.secondsVersion }
        settlePending(view.data)
      } else if (theirs) {
        say(speedSheet, typeof theirs.seconds !== 'number'
          ? 'Speed changed on another device.'
          : 'Someone else set the speed to ' + speedLabel(theirs.seconds) + '.' +
            (speedSheet.isOpen() ? ' Tap Save speed to use ' + speedLabel(last) + ' instead.' : ''), 'bad')
      } else {
        say(speedSheet, speedErrorText(error), 'bad')
        checkWhenBack(speedSheet.error, error)
      }
    } finally {
      const next = saved === null ? null : view.speedNext
      view.busySpeed = view.speedNext = null
      if (view.active) {
        settle(speedSheet)
        if (next !== null && view.speedDraft === null) { // Somebody else has set that one meanwhile.
          view.pendingSpeed = { version: view.data.secondsVersion }
          settlePending(view.data)
        }
        if (next !== null) void saveSpeed(next, saved)
      }
    }
  }

  async function saveTheme(theme) {
    if (view.busyTheme !== null || !view.data || !can(viewer, 'tv')) return
    if (theme === view.data.theme) return finish(themeSheet, true) // It's that already.
    sayNothing(themeSheet)
    const { opening } = themeSheet
    view.busyTheme = theme
    renderTheme()
    try {
      const result = await api('/api/settings/theme', { theme, version: view.data.themeVersion })
      if (!view.active) return
      finish(themeSheet, true, opening)
      view.pendingTheme = { version: result.themeVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      const theirs = error.status === 409 && error.current
      if (theirs) applySaved(theirs)
      if ((theirs || error.status === undefined) && view.data.theme === theme) {
        finish(themeSheet, true, opening) // Only the answer got lost, or somebody else has just chosen the same.
        view.pendingTheme = { version: view.data.themeVersion }
        settlePending(view.data)
      } else if (theirs) {
        say(themeSheet, 'Someone else just changed the theme. Tap again to use yours.', 'bad')
      } else {
        say(themeSheet, themeErrorText(error), 'bad')
        checkWhenBack(themeSheet.error, error)
      }
    } finally {
      view.busyTheme = null
      if (view.active) settle(themeSheet, themeChoices.get(view.data?.theme))
    }
  }

  // The switch in Settings for the dates of the photos. It moves when it's saved.
  async function setDates(dates) {
    if (view.busyDates || !view.data || !can(viewer, 'tv') || dates === view.data.dates) return
    view.busyDates = true
    onChange()
    try {
      const result = await api('/api/settings/dates', { dates, version: view.data.datesVersion })
      if (view.active) applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        if (error.current.dates !== dates) toast({ text: 'Someone else just changed this. Tap again to use yours.', tone: 'bad' })
      } else if (error.status !== undefined || view.data.dates !== dates) toast({ text: datesErrorText(error), tone: 'bad' }) // Otherwise only the answer got lost.
    } finally {
      view.busyDates = false
      if (view.active) onChange()
    }
  }

  // The settings didn't come, and somebody tapped: once more, and it says so when they don't come again.
  async function ask() {
    view.offline = false
    render()
    await refresh('manual')
    if (view.active && view.offline && !view.data) toast({ text: loadProblem() + ' Try again.', tone: 'bad' })
  }
  const loadProblem = () => 'Couldn’t load TV settings.' + (view.offlineReason ? ' ' + view.offlineReason : '')

  // A button that couldn't be used for a moment has lost the focus.
  function settle(target, control) {
    if (target.error.hidden) guard.own(render)
    else {
      guard.resetAll()
      render()
    }
    if (control && target.isOpen() && (!document.activeElement || document.activeElement === document.body)) control.focus({ preventScroll: true })
    target.keepFocus()
  }

  // --- Asking ---

  async function refresh(mode = 'background') {
    if (!view.active || !can(viewer, 'tv-apps') || (mode === 'background' && view.refreshing)) return
    const sequence = ++view.sequence
    const current = () => view.active && view.sequence === sequence
    view.refreshing = true
    try {
      const data = await api('/api/settings')
      if (current()) applySettings(data)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') await onAccessLost()
      else {
        if (!view.offline) view.offlineAt = performance.now()
        view.offline = true
        view.offlineReason = error.reason ?? ''
        render()
        schedulePoll() // Sooner than usual.
      }
    } finally {
      if (current()) view.refreshing = false
    }
  }

  function schedulePoll() {
    clearTimeout(view.timer)
    if (!view.active) return
    view.timer = setTimeout(() => {
      if (!view.active) return
      if (awake()) {
        render()
        void refresh('background')
      }
      schedulePoll()
    }, view.offline || view.data?.published === false ? 1000 : settingsSheets.some(each => each.isOpen()) ? 3000 : 9000)
  }

  void refresh('initial')
  schedulePoll()

  return {
    openMessage: messageSheet.open,
    // What an earlier save said is over when the sheet opens again.
    openTheme(opener) {
      if (view.busyTheme === null) sayNothing(themeSheet)
      themeSheet.open(opener)
    },
    // It opens with the speed that's set, or with the one on its way.
    openSpeed(opener) {
      if (view.busySpeed === null) {
        view.speedDraft = null
        sayNothing(speedSheet)
      }
      speedSheet.open(opener)
    },
    refresh,
    dialogChanged: schedulePoll,
    // For the rows. Undefined until it's known.
    get message() { return view.data ? activeMessage()?.text ?? null : undefined },
    has: hasSetting,
    get theme() { return THEMES.find(([theme]) => theme === view.data?.theme)?.[1] },
    get seconds() { return view.data?.seconds },
    get dates() { return view.data?.dates },
    get datesBusy() { return view.busyDates },
    get failed() { return !view.data && view.offline },
    setDates,
    ask,
    // What stays wrong, for the line above the tabs. `heard`: when Hafa TV last answered something else. An answer after
    // the one that got lost here means it's back.
    troubleSince(heard = -Infinity) {
      if (!can(viewer, 'tv-apps') || !view.data) return ''
      return view.offline && !(view.offlineReason && heard > view.offlineAt) ? 'Can’t reach Hafa TV. Trying again…' : view.data.published === false ? 'Saved, but not on the TV yet. Still trying.' : ''
    },
    // A right came or went. A message being typed stays, a chosen speed doesn't.
    accessChanged() {
      render()
      void refresh('manual')
    },
    stop() {
      view.active = false
      clearTimeout(view.timer)
    }
  }
}
