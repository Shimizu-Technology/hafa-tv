import { tvRemote } from './remote.js'
import { can } from './rights.js'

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
const BUTTON_STILL_MS = 600
const TV_MESSAGE_TTL_MS = 8_000
const TV_BUSY_READ_MS = 4_000
const TV_PAUSE_COOLDOWN_MS = 1_000

const EXPIRY_OPTIONS = [
  ['1h', '1 hour'],
  ['4h', '4 hours'],
  ['midnight', 'Midnight tonight'],
  ['3d', '3 days'],
  ['7d', '7 days']
]
const SPEED_PRESETS = [5, 8, 15, 30, 60]
const THEMES = [
  ['auto', 'By date', 'Dresses up by itself for the season. Christmas is up from December 1 to 26.'],
  ['christmas', 'Christmas', 'Snow, lights and “Merry Christmas” until you change it.'],
  ['none', 'None', 'Just the photos, all year.']
]
const TV_APPS = ['YouTube', 'Disney+', 'Netflix', 'Hulu', 'Peacock']
const PAUSE_OPTIONS = [
  [15, '15 min'],
  [60, '1 hour'],
  [120, '2 hours'],
  [240, '4 hours']
]

const TV_UNAVAILABLE_TEXT = "The TV service isn't answering. Photos and messages still work."
const TV_SERVER_DOWN_TEXT = "The TV service isn't answering."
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

const UNCONFIRMED = ' This may not have been saved. Check what’s shown here, then try again.'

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
  if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + UNCONFIRMED
  return {
    'message-empty': 'Type a message before posting.',
    'message-too-long': 'Message is too long. Shorten it to 120 characters or fewer.',
    'body-too-large': 'Message is too long. Shorten it to 120 characters or fewer.',
    'invalid-message': 'Remove unsupported control characters and try again.',
    'invalid-expiry': 'Choose when the message should leave the TV.',
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Something went wrong on Hafa TV. Try again.'
  }[error?.message] ?? 'Couldn’t save the message. Try again.'
}

function speedErrorText(error) {
  if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + UNCONFIRMED
  return {
    'invalid-seconds': 'Choose a whole number between 5 and 60 seconds.',
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Something went wrong on Hafa TV. Try again.'
  }[error?.message] ?? 'Couldn’t save the slideshow speed. Try again.'
}

function themeErrorText(error) {
  if (error.status === undefined) return (error.reason ?? 'Can’t reach Hafa TV.') + UNCONFIRMED
  return {
    'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
    'slow-down': 'Wait a minute and try again.',
    'try-again': 'Something went wrong on Hafa TV. Try again.'
  }[error?.message] ?? 'Couldn’t change the theme. Try again.'
}

function tvOnNowText(state, readingAge, keys = []) {
  const reading = state.reading
  if (reading.on === 'unreachable') return "Can't reach the TV. Trying again."
  if (reading.on === 'needsPairing') return "The TV needs pairing again. That's done on the Mac mini."
  if (readingAge === null || readingAge > TV_READING_MAX_AGE_MS) return TV_STALE_READING_TEXT
  if (reading.on === 'off') return keys.includes('powerOn') ? 'The TV is off.' : 'The TV is off. Turn it on with the TV remote.'
  if (reading.on === 'otherInput') {
    return keys.includes('input') || keys.includes('home')
      ? 'The TV is on another input.'
      : 'The TV is on another input. Switch it back with the TV remote.'
  }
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

function tvRefusalClaim(why, what) {
  if (why === 'busy') return { kind: 'busy' }
  if (why === 'off' || why === 'otherInput' || why === 'unreachable' || why === 'needsPairing') {
    return { kind: 'tv-on', on: why }
  }
  if (why === 'alreadyOpen') {
    return what === 'return' ? { kind: 'hafa-live' } : { kind: 'app-open', app: what }
  }
  if (why === 'notListed') return { kind: 'not-listed', what }
  return { kind: 'transient' }
}

function tvResultClaim(result) {
  if (result.outcome === 'working') return { kind: 'progress' }
  if (result.outcome === 'unconfirmed') return { kind: 'unconfirmed', resultId: result.id }
  if (result.outcome === 'opened') {
    return result.what === 'return' ? { kind: 'hafa-live' } : { kind: 'app-open', app: result.what }
  }
  if (result.outcome === 'alreadyLive') return { kind: 'hafa-live' }
  if (result.outcome === 'throughHome') return { kind: 'through-home' }
  if (result.outcome === 'busy') return { kind: 'busy' }
  return { kind: 'transient' }
}

function isTvClaimContradicted(claim, { live, state, readingAge, serverReachable }) {
  if (!claim || claim.kind === 'progress' || claim.kind === 'transient') return false
  if (claim.kind === 'server-down') return Boolean(serverReachable)
  if (claim.kind === 'tv-unavailable') return Boolean(live)
  if (claim.kind === 'unconfirmed') {
    if (!live || !state) return false
    const last = state.last
    if (!last || last.id !== claim.resultId || last.outcome !== 'unconfirmed') return true
    return last.age >= HOUR_MS
  }
  if (!live || !state) return true
  const reading = state.reading
  const readingFresh = readingAge !== null && readingAge <= TV_READING_MAX_AGE_MS
  if (claim.kind === 'hafa-live') {
    return readingFresh && (reading.on !== 'hafaTV' || !state.live)
  }
  if (claim.kind === 'app-open') {
    return readingFresh && (reading.on !== 'app' || reading.app !== claim.app)
  }
  if (claim.kind === 'through-home') {
    return readingFresh && !state.busy && reading.on !== 'vizioHome' && reading.on !== 'unknown' && reading.on !== 'web'
  }
  if (claim.kind === 'tv-on') {
    if (claim.on === 'unreachable' || claim.on === 'needsPairing') return reading.on !== claim.on
    return readingFresh && reading.on !== claim.on
  }
  if (claim.kind === 'busy') {
    return !state.busy
  }
  if (claim.kind === 'not-listed') {
    return state.actions.includes(claim.what)
  }
  return false
}

function createButtonGuard({ main, onObserve } = {}) {
  const records = new Map()
  let pressGen = 0
  let activePress = null
  let pointerHeld = 0
  let lastDownEvent = null
  let lastUpEvent = null
  let allowedSubmit = null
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

  function closestDialog(el) {
    if (typeof el.closest === 'function') return el.closest('dialog')
    for (let cur = el; cur; cur = cur.parentElement) {
      if (cur.tag === 'dialog' || cur.tagName === 'DIALOG') return cur
    }
    return null
  }

  function readPos(el) {
    if (typeof el.getBoundingClientRect !== 'function') return null
    const rect = el.getBoundingClientRect()
    if (!rect) return null
    const dlg = closestDialog(el)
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
    for (const [el, rec] of records) {
      syncRecord(el, rec, now)
    }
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
    allowedSubmit = null
    for (const [el, rec] of records) {
      syncRecord(el, rec, now)
      rec.stableSince = now
    }
  }

  function isReady(el, now) {
    const rec = records.get(el)
    return Boolean(rec && rec.visible && rec.enabled && (now - rec.stableSince) >= BUTTON_STILL_MS)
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
    } else if (event?.repeat && event.key === 'Enter') {
      activePress = { control: null, kind: 'key', key: 'Enter', allowed: false, startedAt: performance.now(), meaning: '', pos: null, generation: pressGen }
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
    resizeObserver = new ResizeObserver(() => {
      syncAll(performance.now())
      onObserve?.()
    })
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
        if (el.type === 'submit') {
          allowedSubmit = { control: el, at: clickNow }
        }
        onActivate?.(el, event)
      })
      return el
    },
    unregister(el) {
      if (!el) return
      records.delete(el)
      if (activePress?.control === el) activePress = null
      if (allowedSubmit?.control === el) allowedSubmit = null
    },
    allowSubmit(el) {
      const now = performance.now()
      if (allowedSubmit && allowedSubmit.control === el && now - allowedSubmit.at <= 50) {
        allowedSubmit = null
        return true
      }
      syncAll(now)
      if (!isReady(el, now)) return false
      const rec = records.get(el)
      if (rec) rec.stableSince = now
      return true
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
      allowedSubmit = null
    }
  }
}

export function tvScreen({
  main, node, box, panel, button, api, sendOnce, notify, enterScreen, readDraft, saveDraft,
  viewer, openModal, closeModal, untilBack, onAccessLost
}) {
  // Discard any stale #confirm fragment from a reload or Back navigation.
  if (location.hash === TV_CONFIRM_HASH) {
    history.replaceState(null, '', '/tv')
  }

  const draftPrefix = 'tv:' + viewer.id + ':'
  const draftTextKey = draftPrefix + 'message'
  const draftExpiryKey = draftPrefix + 'expiry'
  const draftSpeedKey = draftPrefix + 'speed'

  const savedExpiry = readDraft(draftExpiryKey)
  const initialExpiry = EXPIRY_OPTIONS.some(([value]) => value === savedExpiry) ? savedExpiry : 'midnight'
  const savedSpeedDraft = can(viewer, 'tv') ? Number(readDraft(draftSpeedKey)) : NaN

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
    busyTheme: null,
    pendingTheme: null,
    // A post whose reply was lost, and the version it made if it did get through.
    lostPost: null,
    lostPostLine: false, // The line under the message is about that post, and not about something newer.
    foundVersion: null,
    wasLive: false,
    expiry: initialExpiry,
    speedDraft: Number.isInteger(savedSpeedDraft) && savedSpeedDraft >= MIN_SECONDS && savedSpeedDraft <= MAX_SECONDS
      ? savedSpeedDraft : null,
    timer: null,
    tv: {
      loaded: false,
      available: false,
      everHadActions: false,
      serverDown: false,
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
      pauseCooldownUntil: 0,
      pauseCooldownTimer: null,
      question: null,
      questionTimer: null,
      tracked: null,
      message: null,
      pauseMessage: null,
      messageTimer: null,
      lastSelfMessageAt: -Infinity,
      supersededUnconfirmedId: null,
      eventSeq: 0,
      stateSeq: 0,
      serverAnswerSeq: 0,
      actionsKey: null
    }
  }

  const guard = createButtonGuard({ main })
  let recoveryRetryBtn = null

  function guardedButton(text, key, onActivate, className) {
    const control = node('button', text, className)
    control.type = 'button'
    if (key) control.dataset.control = key
    guard.register(control, { key, onActivate })
    return control
  }

  function clearPauseCooldownTimer() {
    clearTimeout(view.tv.pauseCooldownTimer)
    view.tv.pauseCooldownTimer = null
  }

  function isPauseButtonsDisabled(now = performance.now()) {
    return view.tv.busyPause || view.tv.pauseCooldownUntil > now
  }

  function startPauseCooldown() {
    clearPauseCooldownTimer()
    view.tv.pauseCooldownUntil = performance.now() + TV_PAUSE_COOLDOWN_MS
    if (!view.active) return
    const arm = delayMs => {
      view.tv.pauseCooldownTimer = setTimeout(() => {
        view.tv.pauseCooldownTimer = null
        if (!view.active) return
        const remaining = view.tv.pauseCooldownUntil - performance.now()
        if (remaining > 0) {
          arm(Math.ceil(remaining))
          return
        }
        renderTvPanel()
      }, delayMs)
    }
    arm(TV_PAUSE_COOLDOWN_MS)
  }

  function clearMessageTimer() {
    clearTimeout(view.tv.messageTimer)
    view.tv.messageTimer = null
  }

  function scheduleMessageTimer() {
    clearMessageTimer()
    if (!view.active) return
    const now = performance.now()
    let nextDelay = Infinity
    for (const msg of [view.tv.message, view.tv.pauseMessage]) {
      if (!msg || msg.inProgress) continue
      if (msg.claim?.kind === 'unconfirmed') {
        const left = HOUR_MS - (msg.originAgeMs + Math.max(0, now - msg.at))
        nextDelay = Math.min(nextDelay, Math.max(0, left))
      } else {
        const left = TV_MESSAGE_TTL_MS - Math.max(0, now - msg.at)
        nextDelay = Math.min(nextDelay, Math.max(0, left))
      }
    }
    if (Number.isFinite(nextDelay)) {
      view.tv.messageTimer = setTimeout(() => {
        view.tv.messageTimer = null
        if (!view.active) return
        pruneTvMessages()
        renderTvPanel()
      }, Math.ceil(nextDelay))
    }
  }

  function setSelfMessage({ text, tone = 'error', claim = { kind: 'transient' }, inProgress = false, resultId = null, originAgeMs = 0, stateSeq }) {
    const now = performance.now()
    const currentLast = view.tv.state?.last
    if (currentLast && currentLast.outcome === 'unconfirmed' && currentLast.id !== resultId) {
      view.tv.supersededUnconfirmedId = currentLast.id
    }
    view.tv.lastSelfMessageAt = now
    view.tv.message = {
      owner: 'self',
      at: now,
      seq: stateSeq ?? ++view.tv.eventSeq,
      text,
      tone,
      claim,
      inProgress,
      resultId,
      originAgeMs
    }
    scheduleMessageTimer()
  }

  function clearTvMessage() {
    view.tv.message = null
    scheduleMessageTimer()
  }

  function setPauseMessage(text, claim = { kind: 'transient' }) {
    if (!text) {
      view.tv.pauseMessage = null
    } else {
      const now = performance.now()
      view.tv.pauseMessage = {
        owner: 'self',
        at: now,
        seq: ++view.tv.eventSeq,
        text,
        tone: 'error',
        claim,
        inProgress: false,
        resultId: null,
        originAgeMs: 0
      }
    }
    scheduleMessageTimer()
  }

  function maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq) {
    if (!last || last.outcome !== 'unconfirmed') return
    const now = performance.now()
    const elapsed = Math.max(0, Math.round(now - sentAt))
    const totalAge = last.age + elapsed
    if (totalAge >= HOUR_MS) return
    if (last.id === view.tv.supersededUnconfirmedId) return
    const cur = view.tv.message
    if (cur?.owner === 'self') {
      if (cur.inProgress) return
      if (cur.resultId === last.id) return
      const lastOriginAt = now - totalAge
      if (lastOriginAt < view.tv.lastSelfMessageAt) return
    }
    if (cur?.owner === 'other' && cur.resultId === last.id) {
      cur.originAgeMs = totalAge
      cur.at = now
      cur.seq = pollSeq
      scheduleMessageTimer()
      return
    }
    view.tv.message = {
      owner: 'other',
      at: now,
      seq: pollSeq,
      text: tvResultText(last),
      tone: 'error',
      claim: { kind: 'unconfirmed', resultId: last.id },
      inProgress: false,
      resultId: last.id,
      originAgeMs: totalAge
    }
    scheduleMessageTimer()
  }

  function shouldExpireMessage(msg, now, live) {
    if (!msg || msg.inProgress) return false
    const msgSeq = msg.seq ?? 0
    if (msg.claim?.kind === 'unconfirmed') {
      if (msg.originAgeMs + Math.max(0, now - msg.at) >= HOUR_MS) return true
      if (live && view.tv.stateSeq >= msgSeq) {
        return isTvClaimContradicted(msg.claim, {
          live: Boolean(live),
          state: live.state,
          readingAge: live.readingAge,
          serverReachable: view.tv.serverAnswerSeq >= msgSeq
        })
      }
      return false
    }
    if (now - msg.at >= TV_MESSAGE_TTL_MS) return true
    // The TV is often free again by the next read. Leave time to read why the tap did nothing.
    if (msg.claim?.kind === 'busy' && now - msg.at < TV_BUSY_READ_MS) return false
    if (msg.claim?.kind === 'server-down' && view.tv.serverAnswerSeq >= msgSeq) return true
    if (view.tv.stateSeq >= msgSeq) {
      return isTvClaimContradicted(msg.claim, {
        live: Boolean(live),
        state: live?.state ?? null,
        readingAge: live?.readingAge ?? null,
        serverReachable: view.tv.serverAnswerSeq >= msgSeq
      })
    }
    return false
  }

  function pruneTvMessages(now = performance.now()) {
    const live = currentTvView()
    if (shouldExpireMessage(view.tv.message, now, live)) {
      view.tv.message = null
    }
    if (shouldExpireMessage(view.tv.pauseMessage, now, live)) {
      view.tv.pauseMessage = null
    }
    scheduleMessageTimer()
  }

  const heading = node('h1', 'TV')
  const refreshButton = guardedButton('Refresh', 'tv-refresh', () => {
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

  // --- On the TV section (live state, apps, Back to Hafa TV, pause) ---
  const tvStatusCard = node('div', '', 'tv-current stack')
  const tvStatusText = node('p', 'Checking the TV…', 'tv-on-now')
  const tvPauseStatus = node('p', '', 'details tv-pause-status')
  tvPauseStatus.setAttribute('aria-hidden', 'true')
  tvStatusCard.append(tvStatusText, tvPauseStatus)

  const tvFeedback = node('p', '', 'tv-action-feedback')
  tvFeedback.role = 'status'

  const tvEmptyActions = node('p', TV_NO_ACTIONS_TEXT, 'details')
  tvEmptyActions.hidden = true

  const tvAppsWrap = node('div', '', 'stack tv-actions-wrap')
  tvAppsWrap.hidden = true
  const tvAppButtonsGrid = node('div', '', 'tv-app-grid')
  tvAppButtonsGrid.setAttribute('role', 'group')
  tvAppButtonsGrid.setAttribute('aria-label', 'Open an app on the TV')

  const tvAppButtons = new Map()
  for (const app of TV_APPS) {
    const control = guardedButton(app, 'tv-app:' + app, opener => void startTvAction(app, opener), 'tv-app-button')
    tvAppButtons.set(app, control)
  }

  const returnButton = guardedButton('Back to Hafa TV', 'tv-return', opener => void startTvAction('return', opener), 'primary tv-return-button')
  returnButton.hidden = true

  const returnPauseHint = node('p', '', 'details tv-return-hint')
  returnPauseHint.setAttribute('aria-hidden', 'true')

  const jellyfinNote = node('p', TV_JELLYFIN_TEXT, 'details tv-jellyfin-note')
  jellyfinNote.hidden = true

  tvAppsWrap.append(tvAppButtonsGrid, returnButton, returnPauseHint, jellyfinNote)

  // Pause controls inside the TV panel, for whoever has the whole TV switch.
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
      const control = guardedButton(label, 'tv-pause:' + minutes, () => void requestPause(minutes))
      control.dataset.minutes = String(minutes)
      pauseButtons.set(minutes, control)
      pauseRow.append(control)
    }
    resumeButton = guardedButton('Resume now', 'tv-resume', () => void requestResume(), 'primary')
    resumeButton.hidden = true

    resumeActions = node('div', '', 'actions tv-resume-slot')
    resumeActions.append(resumeButton)

    pauseErrorLine = node('p', '', 'inline-error tv-pause-error')
    pauseErrorLine.role = 'status'

    pauseSection.append(pauseHeading, pauseRow, resumeActions, pauseErrorLine)
    tvControlPanel.append(pauseSection)
  }

  function unmountPauseSection() {
    if (!pauseSection) return
    clearPauseCooldownTimer()
    const hadFocus = pauseSection.contains(document.activeElement)
    for (const control of pauseButtons.values()) guard.unregister(control)
    guard.unregister(resumeButton)
    pauseSection.remove()
    pauseSection = pauseButtons = resumeButton = resumeActions = pauseErrorLine = null
    setPauseMessage('')
    if (hadFocus) {
      const target = (!returnButton.hidden && returnButton.isConnected) ? returnButton : refreshButton
      target.focus({ preventScroll: true })
    }
  }

  const tvControlPanel = panel(
    node('h2', 'On the TV'),
    tvStatusCard,
    tvFeedback,
    tvEmptyActions,
    tvAppsWrap
  )

  // --- The remote, for whoever has the whole TV switch ---
  let remote = null

  function mountRemote() {
    if (remote) return
    remote = tvRemote({
      node, guard, onAccessLost,
      send: key => sendOnce('/api/tv/key', { key }),
      onSent(key) {
        if (!['volumeUp', 'volumeDown', 'mute'].includes(key)) {
          invalidateTvPolls()
          void refreshTv('background')
        }
      }
    })
    tvControlPanel.after(remote.element)
  }

  function unmountRemote() {
    if (!remote) return
    const hadFocus = remote.element.contains(document.activeElement)
    remote.stop()
    remote = null
    if (hadFocus) refreshButton.focus({ preventScroll: true })
  }

  function renderRemote(live) {
    if (!can(viewer, 'tv')) return unmountRemote()
    if (!remote && !live?.state.keys?.length) return
    mountRemote()
    remote.render({ list: live ? live.state.keys ?? [] : null, busy: live?.state.busy, paused: live?.pauseLeft > 0 })
  }

  // --- Home screen message section ---
  const currentWrap = node('div', '', 'tv-current stack')
  const currentHeading = node('p', '', 'tv-current-label details')
  const currentText = node('p', '', 'tv-live-text')
  const currentUntil = node('p', '', 'details tv-live-until')
  const clearButton = guardedButton('Clear', 'tv-clear', () => void clearMessage())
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
    const choice = guardedButton(label, 'tv-expiry:' + value, () => {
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
  postButton.dataset.control = 'tv-post'
  guard.register(postButton, { key: 'tv-post' })
  const formActions = node('div', '', 'actions')
  formActions.append(postButton)

  form.append(textLabel, metaRow, expiryWrap, formActions, messageError, messageStatus)
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!guard.allowSubmit(postButton)) return
    void postMessage()
  })

  textarea.addEventListener('input', () => {
    saveDraft(draftTextKey, textarea.value)
    setInline(messageError, '')
    renderCount()
  })

  const messagePanel = panel(node('h2', 'Home screen message'), currentWrap, form)
  messagePanel.hidden = true

  // --- Theme section (between message and speed, for whoever has the whole TV switch) ---
  let themePanel = null
  let themeNote = null
  let themeError = null
  let themeStatus = null
  let themeChoices = null

  function mountThemePanel() {
    if (themePanel) return
    themeNote = node('p', '', 'details')
    const group = node('div', '', 'actions tv-choices')
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', 'Theme')
    themeChoices = new Map()
    for (const [theme, label] of THEMES) {
      const control = guardedButton(label, 'tv-theme:' + theme, () => void saveTheme(theme))
      control.dataset.control = 'tv-theme:' + theme
      themeChoices.set(theme, control)
      group.append(control)
    }
    themeError = node('p', '', 'inline-error')
    themeError.role = 'status'
    themeError.hidden = true
    themeStatus = node('p', '', 'details tv-status')
    themeStatus.role = 'status'
    themeStatus.hidden = true
    themePanel = panel(node('h2', 'Theme'), group, themeNote, themeError, themeStatus)
    messagePanel.after(themePanel)
  }

  function unmountThemePanel() {
    if (!themePanel) return
    for (const control of themeChoices.values()) guard.unregister(control)
    themePanel.remove()
    themePanel = themeNote = themeError = themeStatus = themeChoices = null
  }

  // --- Slideshow speed section (under message, for whoever has the whole TV switch) ---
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
      const control = guardedButton(preset + 's', 'tv-speed:' + preset, () => selectSpeed(preset))
      control.dataset.seconds = String(preset)
      control.dataset.control = 'tv-speed:' + preset
      speedPresets.set(preset, control)
      presetGroup.append(control)
    }

    speedSave = guardedButton('Save speed', 'tv-save-speed', () => void saveSpeed(), 'primary')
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
    for (const control of speedPresets.values()) guard.unregister(control)
    guard.unregister(speedSave)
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
    if (element.textContent !== (text || '')) element.textContent = text || ''
    if (text && (element === messageError || element === speedError || element === themeError)) element.classList.toggle('inline-error', true)
  }

  // The speed panel, and its line, can be gone by the time a save fails.
  function checkWhenBack(line, error) {
    if (line && error.reason) untilBack(line)
  }

  function setTextIfChanged(element, text) {
    if (!element) return
    const next = text ?? ''
    if (element.textContent !== next) element.textContent = next
  }

  function setAriaDisabled(control, disabled) {
    if (!control) return
    if (disabled) control.setAttribute('aria-disabled', 'true')
    else control.removeAttribute('aria-disabled')
  }

  function invalidateTvPolls() {
    view.tv.sequence += 1
    view.tv.refreshing = false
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
      Boolean(view.tv.tracked && !view.tv.tracked.settled && view.tv.tracked.outcome === 'working')
  }

  function closeQuestionHistory(question, { fromHistory = false } = {}) {
    if (fromHistory) return
    if (question?.pushedHistory && location.hash === TV_CONFIRM_HASH) {
      history.back()
    } else if (location.hash === TV_CONFIRM_HASH) {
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
    const elapsed = Math.max(0, Math.round(performance.now() - question.askSentAt))
    const remaining = question.ticket.left - elapsed
    if (remaining <= TV_SWITCH_CUTOFF_MS && !question.timedOut) {
      question.timedOut = true
      if (document.activeElement === question.switchBtn) {
        question.cancelBtn.focus({ preventScroll: true })
      }
      question.switchBtn.disabled = true
      question.switchBtn.hidden = true
      setTextIfChanged(question.expiredNote, 'That question ran out. Nothing was sent.')
      clearQuestionTimer()
      guard.syncAll()
    }
  }

  function discardQuestion({ closeDialog = true, fromHistory = false } = {}) {
    clearQuestionTimer()
    const question = view.tv.question
    if (!question) return
    view.tv.question = null
    guard.unregister(question.switchBtn)
    guard.unregister(question.cancelBtn)
    view.tv.epoch += 1
    if (closeDialog && closeModal) closeModal(question.content)
    closeQuestionHistory(question, { fromHistory })
    guard.resetAll()
  }

  function openQuestion(ticket, opener, epoch, askSentAt = performance.now()) {
    discardQuestion()
    const title = node('h2', 'Switch the TV?')
    title.id = 'dialog-title'
    const prompt = node('p', 'Someone may be watching. Switch the TV to ' + tvQuestionTarget(ticket.what) + ', whatever is on now?')
    const onNowStr = tvQuestionOnNow(ticket.on, ticket.app)
    const onNowLine = node('p', onNowStr, 'details tv-question-on-now')
    onNowLine.hidden = !onNowStr
    const expiredNote = node('p', '', 'inline-error tv-question-expired')
    expiredNote.role = 'status'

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

    let pushedHistory = false
    if (location.hash !== TV_CONFIRM_HASH) {
      history.pushState({ tvConfirm: true }, '', '/tv' + TV_CONFIRM_HASH)
      pushedHistory = true
    }

    const questionState = {
      ticket,
      opener,
      epoch,
      askSentAt,
      pushedHistory,
      timedOut: false,
      content: contentBox,
      switchBtn,
      cancelBtn,
      expiredNote
    }
    view.tv.question = questionState

    guard.register(switchBtn, {
      key: 'tv-confirm-switch',
      getMeaning: () => 'tv-confirm-switch:' + (view.tv.question?.ticket.id ?? ''),
      onActivate: () => {
        updateQuestionExpiry()
        if (!view.active || view.tv.question !== questionState || questionState.timedOut) return
        const chosenTicket = questionState.ticket
        const chosenEpoch = questionState.epoch
        clearQuestionTimer()
        view.tv.question = null
        guard.unregister(switchBtn)
        guard.unregister(cancelBtn)
        closeModal?.(contentBox)
        closeQuestionHistory(questionState, { fromHistory: false })
        guard.resetAll()
        void sendGo(chosenTicket, chosenEpoch)
      }
    })

    guard.register(cancelBtn, {
      key: 'tv-confirm-cancel',
      getMeaning: () => 'tv-confirm-cancel:' + (view.tv.question?.ticket.id ?? ''),
      onActivate: () => {
        if (view.tv.question !== questionState) return
        discardQuestion({ closeDialog: true })
      }
    })

    const elapsedSinceAsk = Math.max(0, Math.round(performance.now() - askSentAt))
    const cutoffDelay = Math.max(0, ticket.left - TV_SWITCH_CUTOFF_MS - elapsedSinceAsk)
    if (cutoffDelay === 0) {
      updateQuestionExpiry()
    } else {
      view.tv.questionTimer = setTimeout(() => {
        if (!view.active || view.tv.question !== questionState) return
        updateQuestionExpiry()
      }, cutoffDelay)
    }

    openModal?.(opener, contentBox, {
      focus: () => {
        cancelBtn.focus({ preventScroll: true })
        const dlg = contentBox.closest?.('dialog') ??
          ((contentBox.parentElement?.tag === 'dialog' || contentBox.parentElement?.tagName === 'DIALOG')
            ? contentBox.parentElement : null)
        if (dlg) {
          dlg.scrollTop = 0
          dlg.scrollLeft = 0
        }
      },
      discard: () => {
        if (view.tv.question === questionState) {
          discardQuestion({ closeDialog: false })
        }
      }
    })
    guard.resetAll()
  }

  function applyActionResult(result, { render = true, resultAgeMs = result.age ?? 0, stateSeq } = {}) {
    const text = tvResultText(result)
    const tone = tvResultTone(result.outcome)
    const claim = tvResultClaim(result)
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
          sawUnavailable: false,
          goSentAt: performance.now(),
          prevLastId: view.tv.state?.last?.id ?? null
        }
      } else {
        view.tv.tracked.outcome = 'working'
        view.tv.tracked.settled = false
      }
      setSelfMessage({ text, tone, claim, inProgress: true, resultId: result.id, stateSeq })
    } else {
      const wasWorking = Boolean(view.tv.tracked && !view.tv.tracked.settled)
      view.tv.tracked = {
        id: result.id,
        what: result.what,
        outcome: result.outcome,
        settled: true,
        lostReply: false,
        checkedGoOnce: true,
        sawInState: Boolean(view.tv.tracked?.sawInState),
        sawUnavailable: Boolean(view.tv.tracked?.sawUnavailable),
        goSentAt: view.tv.tracked?.goSentAt ?? performance.now(),
        prevLastId: view.tv.tracked?.prevLastId ?? (view.tv.state?.last?.id ?? null)
      }
      setSelfMessage({
        text,
        tone,
        claim,
        inProgress: false,
        resultId: result.id,
        originAgeMs: result.outcome === 'unconfirmed' ? resultAgeMs : 0,
        stateSeq
      })
      if (wasWorking) guard.resetAll()
    }
    if (render) renderTvPanel()
  }

  async function sendGo(ticket, epoch) {
    if (!view.active || view.tv.epoch !== epoch) return
    const goSentAt = performance.now()
    invalidateTvPolls()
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
      sawUnavailable: false,
      goSentAt,
      prevLastId: view.tv.state?.last?.id ?? null
    }
    setSelfMessage({
      text: tvWorkingText(ticket.what),
      tone: 'status',
      claim: { kind: 'progress' },
      inProgress: true,
      resultId: ticket.id
    })
    renderTvPanel()
    try {
      const reply = await api('/api/tv/go', { ticket: ticket.id })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.sending = false
      view.tv.serverDown = false
      view.tv.serverAnswerSeq = ++view.tv.eventSeq
      invalidateTvPolls()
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
        view.tv.serverDown = false
        view.tv.serverAnswerSeq = ++view.tv.eventSeq
        view.tv.tracked = null
        setSelfMessage({ text: 'That question is no longer open. Nothing was sent.', tone: 'error', claim: { kind: 'transient' } })
        guard.resetAll()
        renderTvPanel()
        return
      }
      if (error.status === 429 && error.message === 'slow-down') {
        view.tv.serverDown = false
        view.tv.serverAnswerSeq = ++view.tv.eventSeq
        view.tv.tracked = null
        setSelfMessage({ text: 'Wait a minute and try again.', tone: 'error', claim: { kind: 'transient' } })
        guard.resetAll()
        renderTvPanel()
        return
      }
      // Reply was lost or timed out after go started: never ask for a second ticket.
      if (view.tv.tracked && view.tv.tracked.id === ticket.id) {
        view.tv.tracked.lostReply = true
      }
      view.tv.reconciling = true
      setSelfMessage({
        text: 'Checking what happened…',
        tone: 'status',
        claim: { kind: 'progress' },
        inProgress: true,
        resultId: ticket.id
      })
      invalidateTvPolls()
      renderTvPanel()
      void refreshTv('background')
    }
  }

  async function checkLostGoOnce(tracked, epoch) {
    if (!view.active || view.tv.epoch !== epoch || !tracked || tracked.checkedGoOnce) return
    tracked.checkedGoOnce = true
    invalidateTvPolls()
    try {
      const reply = await api('/api/tv/go', { ticket: tracked.id })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.reconciling = false
      view.tv.serverDown = false
      view.tv.serverAnswerSeq = ++view.tv.eventSeq
      tracked.lostReply = false
      invalidateTvPolls()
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
      tracked.outcome = 'mayHaveSent'
      tracked.settled = true
      setSelfMessage({
        text: 'This may have been sent. Look at the TV before trying again.',
        tone: 'error',
        claim: { kind: 'transient' },
        resultId: tracked.id
      })
      guard.resetAll()
      renderTvPanel()
    }
  }

  async function startTvAction(what, opener) {
    if (!view.active || isTvActionBusy() || view.tv.question) return
    const live = currentTvView()
    if (!live || !live.state.actions.includes(what)) return
    const askSentAt = performance.now()
    const epoch = ++view.tv.epoch
    view.tv.asking = true
    view.tv.tracked = null
    setSelfMessage({ text: 'Checking the TV…', tone: 'status', claim: { kind: 'progress' }, inProgress: true })
    renderTvPanel()
    try {
      const reply = what === 'return'
        ? await api('/api/tv/return', {})
        : await api('/api/tv/open', { app: what })
      if (!view.active || view.tv.epoch !== epoch) return
      view.tv.asking = false
      view.tv.serverDown = false
      view.tv.serverAnswerSeq = ++view.tv.eventSeq
      if ('refused' in reply) {
        setSelfMessage({
          text: tvRefusalText(reply.refused, what, view.tv.state),
          tone: 'error',
          claim: tvRefusalClaim(reply.refused, what)
        })
        invalidateTvPolls()
        guard.resetAll()
        renderTvPanel()
        void refreshTv('background')
        return
      }
      const ticket = reply.ticket
      if (ticket.question) {
        clearTvMessage()
        renderTvPanel()
        openQuestion(ticket, opener, epoch, askSentAt)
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
      if (error.status !== undefined) {
        view.tv.serverDown = false
        view.tv.serverAnswerSeq = ++view.tv.eventSeq
      } else {
        view.tv.serverDown = true
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Nothing was sent."
        : error.status === 503 && error.message === 'slow-down'
          ? 'The TV is busy. Try again in a few seconds.'
          : error.message === 'slow-down'
            ? 'Wait a minute and try again.'
            : "Couldn't send it. Nothing was sent."
      setSelfMessage({ text, tone: 'error', claim: { kind: 'transient' } })
      guard.resetAll()
      renderTvPanel()
    }
  }

  async function requestPause(minutes) {
    if (!view.active || isPauseButtonsDisabled() || !can(viewer, 'tv')) return
    const sentAt = performance.now()
    invalidateTvPolls()
    view.tv.busyPause = true
    setPauseMessage('')
    renderTvPanel()
    try {
      const reply = await api('/api/tv/pause', { minutes })
      if (!view.active) return
      view.tv.serverDown = false
      view.tv.serverAnswerSeq = ++view.tv.eventSeq
      invalidateTvPolls()
      if ('refused' in reply) {
        setPauseMessage("Couldn't update the pause. Try again.", { kind: 'transient' })
      } else if (view.tv.state) {
        const pauseElapsed = Math.max(0, Math.round(performance.now() - sentAt))
        const left = Math.max(0, reply.pause.left - pauseElapsed)
        const stateElapsed = tvElapsed()
        view.tv.state = {
          ...view.tv.state,
          pause: left > 0 ? { left: left + stateElapsed } : null
        }
      }
      void refreshTv('background')
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status !== undefined) {
        view.tv.serverDown = false
        view.tv.serverAnswerSeq = ++view.tv.eventSeq
      } else {
        view.tv.serverDown = true
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "Couldn't update the pause. Try again."
      const claim = error.status === undefined
        ? { kind: 'server-down' }
        : error.message === 'tv-unavailable'
          ? { kind: 'tv-unavailable' }
          : { kind: 'transient' }
      setPauseMessage(text, claim)
    } finally {
      view.tv.busyPause = false
      if (view.active) {
        startPauseCooldown()
        guard.resetAll()
        renderTvPanel()
      }
    }
  }

  async function requestResume() {
    if (!view.active || isPauseButtonsDisabled() || !can(viewer, 'tv')) return
    invalidateTvPolls()
    view.tv.busyPause = true
    setPauseMessage('')
    renderTvPanel()
    try {
      const reply = await api('/api/tv/resume', {})
      if (!view.active) return
      view.tv.serverDown = false
      view.tv.serverAnswerSeq = ++view.tv.eventSeq
      invalidateTvPolls()
      if ('refused' in reply) {
        setPauseMessage("Couldn't update the pause. Try again.", { kind: 'transient' })
      } else if (view.tv.state) {
        view.tv.state = { ...view.tv.state, pause: null }
      }
      void refreshTv('background')
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status !== undefined) {
        view.tv.serverDown = false
        view.tv.serverAnswerSeq = ++view.tv.eventSeq
      } else {
        view.tv.serverDown = true
      }
      const text = error.status === undefined
        ? "Couldn't reach Hafa TV. Check the TV status, then try again."
        : error.message === 'slow-down'
          ? 'Wait a minute and try again.'
          : error.message === 'tv-unavailable'
            ? TV_UNAVAILABLE_TEXT
            : "Couldn't update the pause. Try again."
      const claim = error.status === undefined
        ? { kind: 'server-down' }
        : error.message === 'tv-unavailable'
          ? { kind: 'tv-unavailable' }
          : { kind: 'transient' }
      setPauseMessage(text, claim)
    } finally {
      view.tv.busyPause = false
      if (view.active) {
        startPauseCooldown()
        guard.resetAll()
        renderTvPanel()
      }
    }
  }

  function reconcileTvState(data, sentAt = performance.now(), pollSeq = ++view.tv.eventSeq) {
    view.tv.loaded = true
    view.tv.serverDown = false
    view.tv.serverAnswerSeq = pollSeq
    view.tv.stateSeq = pollSeq
    if (data.available && data.state) {
      view.tv.available = true
      view.tv.state = data.state
      const reportedStateAge = typeof data.stateAge === 'number' ? data.stateAge : 0
      view.tv.stateAge = reportedStateAge
      view.tv.fetchedAt = sentAt

      const elapsed = Math.max(0, Math.round(performance.now() - sentAt))
      const stateOriginAt = sentAt - reportedStateAge
      const last = data.state.last
      const tracked = view.tv.tracked
      if (tracked && last && last.id === tracked.id) {
        view.tv.reconciling = false
        tracked.lostReply = false
        tracked.sawInState = true
        if (!tracked.settled) {
          applyActionResult(last, { render: false, resultAgeMs: last.age + elapsed, stateSeq: pollSeq })
        } else if (last.outcome === 'unconfirmed' && view.tv.message?.resultId === last.id) {
          view.tv.message.originAgeMs = last.age + elapsed
          view.tv.message.at = performance.now()
          view.tv.message.seq = pollSeq
        }
      } else if (tracked && tracked.lostReply && !data.state.busy) {
        void checkLostGoOnce(tracked, view.tv.epoch)
      } else if (tracked && !tracked.settled && tracked.outcome === 'working' &&
        !view.tv.sending && !tracked.lostReply && !data.state.busy &&
        (tracked.sawInState || tracked.sawUnavailable || stateOriginAt >= tracked.goSentAt)) {
        tracked.outcome = 'mayHaveSent'
        tracked.settled = true
        setSelfMessage({
          text: 'This may have been sent. Look at the TV before trying again.',
          tone: 'error',
          claim: { kind: 'transient' },
          resultId: tracked.id
        })
        guard.resetAll()
      } else if (tracked && tracked.settled &&
        ((tracked.sawInState && (!last || last.id !== tracked.id)) ||
         (last && last.id !== tracked.id && last.id !== tracked.prevLastId))) {
        view.tv.tracked = null
        if (view.tv.message?.resultId === tracked.id && view.tv.message.claim?.kind === 'unconfirmed') {
          clearTvMessage()
        }
        maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq)
      } else if (!tracked && !view.tv.asking && !view.tv.sending) {
        maybeAdoptOtherUnconfirmed(last, sentAt, pollSeq)
      }
    } else {
      view.tv.available = false
      view.tv.state = null
      view.tv.stateAge = 0
      view.tv.fetchedAt = sentAt
      if (view.tv.tracked && !view.tv.tracked.settled) {
        view.tv.tracked.sawUnavailable = true
      }
    }
    pruneTvMessages()
    content.hidden = false
    renderTvPanel()
  }

  function renderTvPanel() {
    updateQuestionExpiry()
    pruneTvMessages()
    const live = currentTvView()
    if (!view.tv.loaded) {
      setTextIfChanged(tvStatusText, 'Checking the TV…')
      setTextIfChanged(tvPauseStatus, '')
      tvPauseStatus.setAttribute('aria-hidden', 'true')
      tvEmptyActions.hidden = true
      tvAppsWrap.hidden = true
      unmountPauseSection()
      renderTvFeedback()
      guard.syncAll()
      return
    }
    if (!live) {
      if (view.tv.tracked && !view.tv.tracked.settled) {
        view.tv.tracked.sawUnavailable = true
      }
      if (view.tv.message?.inProgress && !view.tv.asking && view.tv.message.text !== 'Checking what happened…') {
        view.tv.message.text = 'Checking what happened…'
      }
      setTextIfChanged(tvStatusText, (view.tv.serverDown || view.offline) ? TV_SERVER_DOWN_TEXT : TV_UNAVAILABLE_TEXT)
      tvStatusCard.classList.toggle('tv-empty', true)
      setTextIfChanged(tvPauseStatus, '')
      tvPauseStatus.setAttribute('aria-hidden', 'true')
      tvEmptyActions.hidden = true
      if (view.tv.everHadActions) {
        tvAppsWrap.hidden = false
        for (const control of tvAppButtons.values()) setAriaDisabled(control, true)
        setAriaDisabled(returnButton, true)
        setTextIfChanged(returnPauseHint, '')
        returnPauseHint.setAttribute('aria-hidden', 'true')
      } else {
        tvAppsWrap.hidden = true
      }
      if (can(viewer, 'tv') && pauseSection) {
        for (const control of pauseButtons.values()) setAriaDisabled(control, true)
        setAriaDisabled(resumeButton, true)
        setTextIfChanged(pauseErrorLine, view.tv.pauseMessage?.text ?? '')
      } else {
        unmountPauseSection()
      }
      renderRemote(null)
      renderTvFeedback()
      guard.syncAll()
      return
    }

    const { state, readingAge, pauseLeft } = live
    tvStatusCard.classList.toggle('tv-empty', false)
    setTextIfChanged(tvStatusText, tvOnNowText(state, readingAge, can(viewer, 'tv') ? state.keys : []))
    if (pauseLeft > 0) {
      setTextIfChanged(tvPauseStatus, tvPauseText(pauseLeft))
      tvPauseStatus.removeAttribute('aria-hidden')
    } else {
      setTextIfChanged(tvPauseStatus, '')
      tvPauseStatus.setAttribute('aria-hidden', 'true')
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
      const hadFocus = tvAppsWrap.contains(document.activeElement)
      tvEmptyActions.hidden = false
      tvAppsWrap.hidden = true
      if (hadFocus) refreshButton.focus({ preventScroll: true })
    } else {
      view.tv.everHadActions = true
      tvEmptyActions.hidden = true
      tvAppsWrap.hidden = false
      const nextKey = listedApps.join(',')
      if (view.tv.actionsKey !== nextKey) {
        const focusedApp = tvAppButtonsGrid.contains(document.activeElement) ? document.activeElement : null
        view.tv.actionsKey = nextKey
        const nodes = listedApps.map(app => tvAppButtons.get(app))
        tvAppButtonsGrid.replaceChildren(...nodes)
        if (focusedApp) {
          const target = focusedApp.isConnected ? focusedApp : (nodes[0] ?? (hasReturn ? returnButton : refreshButton))
          target.focus({ preventScroll: true })
        }
      }
      tvAppButtonsGrid.hidden = listedApps.length === 0
      for (const app of listedApps) {
        const control = tvAppButtons.get(app)
        setAriaDisabled(control, disableActions)
      }
      if (!hasReturn && document.activeElement === returnButton) {
        const target = listedApps.length ? tvAppButtons.get(listedApps[0]) : refreshButton
        target.focus({ preventScroll: true })
      }
      returnButton.hidden = !hasReturn
      setAriaDisabled(returnButton, disableActions)
      returnPauseHint.hidden = !hasReturn
      if (hasReturn && pauseLeft > 0) {
        setTextIfChanged(returnPauseHint, 'Ends the pause and brings Hafa TV back.')
        returnPauseHint.removeAttribute('aria-hidden')
      } else {
        setTextIfChanged(returnPauseHint, '')
        returnPauseHint.setAttribute('aria-hidden', 'true')
      }
      jellyfinNote.hidden = false
    }

    if (can(viewer, 'tv')) {
      mountPauseSection()
      const pauseDisabled = isPauseButtonsDisabled()
      for (const control of pauseButtons.values()) {
        setAriaDisabled(control, pauseDisabled)
      }
      if (!(pauseLeft > 0) && document.activeElement === resumeButton) {
        pauseButtons.get(PAUSE_OPTIONS[0][0])?.focus({ preventScroll: true })
      }
      resumeButton.hidden = !(pauseLeft > 0)
      setAriaDisabled(resumeButton, pauseDisabled)
      setTextIfChanged(pauseErrorLine, view.tv.pauseMessage?.text ?? '')
    } else {
      unmountPauseSection()
    }

    renderRemote(live)
    renderTvFeedback()
    guard.syncAll()
  }

  function renderTvFeedback() {
    const fb = view.tv.message
    if (!fb || !fb.text) {
      setTextIfChanged(tvFeedback, '')
      tvFeedback.classList.toggle('inline-error', false)
      tvFeedback.classList.toggle('tv-status', false)
      return
    }
    setTextIfChanged(tvFeedback, fb.text)
    tvFeedback.classList.toggle('inline-error', fb.tone === 'error')
    tvFeedback.classList.toggle('tv-status', fb.tone !== 'error')
  }

  async function refreshTv(mode = 'background') {
    if (!view.active || (mode === 'background' && view.tv.refreshing)) return
    const sequence = ++view.tv.sequence
    const pollSeq = ++view.tv.eventSeq
    const sentAt = performance.now()
    const current = () => view.active && view.tv.sequence === sequence
    view.tv.refreshing = true
    try {
      const data = await api('/api/tv')
      if (!current()) return
      reconcileTvState(data, sentAt, pollSeq)
    } catch (error) {
      if (!current()) return
      if (error.message === 'access-denied') {
        await onAccessLost()
      } else {
        view.tv.loaded = true
        view.tv.serverDown = true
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
    guard.syncAll()
  }

  function renderSpeed() {
    if (!can(viewer, 'tv') || typeof view.data?.seconds !== 'number') {
      unmountSpeedPanel()
      guard.syncAll()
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
    guard.syncAll()
  }

  function renderTheme() {
    if (!can(viewer, 'tv') || typeof view.data?.theme !== 'string') {
      unmountThemePanel()
      guard.syncAll()
      return
    }
    mountThemePanel()
    const chosen = view.busyTheme ?? view.data.theme
    for (const [theme, control] of themeChoices) {
      control.setAttribute('aria-pressed', String(theme === chosen))
      control.disabled = view.busyTheme !== null
    }
    themeNote.textContent = THEMES.find(([theme]) => theme === chosen)?.[2] ?? ''
    guard.syncAll()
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
    if (!view.data) {
      guard.syncAll()
      return
    }
    messagePanel.hidden = false
    renderCurrent()
    renderTheme()
    renderSpeed()
    guard.syncAll()
  }

  // Lines about an earlier version would describe someone else's change.
  function forgetOldLines(data) {
    if (!view.data) return
    if (view.data.messageVersion !== data.messageVersion || (view.wasLive && !data.message)) {
      setInline(messageError, '')
      setInline(messageStatus, '')
      view.wasLive = false
    }
    if (view.data.themeVersion !== data.themeVersion) {
      setInline(themeError, '')
      setInline(themeStatus, '')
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
      if (view.lostPostLine) setInline(messageError, '')
      setInline(messageStatus, text)
      notify(text, true)
    }
    const theme = view.pendingTheme
    if (theme && data.themeVersion !== theme.version) {
      view.pendingTheme = null
    } else if (theme && data.published) {
      view.pendingTheme = null
      setInline(themeStatus, 'Theme saved.')
      notify('Theme saved.', true)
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

  // The same speed is no choice any more.
  function forgetSpeedDraft(saved) {
    if (view.speedDraft !== saved) return
    view.speedDraft = null
    saveDraft(draftSpeedKey, null)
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
    if (!view.busySpeed) forgetSpeedDraft(data.seconds)
    settlePending(data)
    content.hidden = false
    messagePanel.hidden = false
    loading.hidden = true
    if (recoveryRetryBtn) {
      guard.unregister(recoveryRetryBtn)
      recoveryRetryBtn = null
    }
    recovery.replaceChildren()
    render()
    schedulePoll()
  }

  // A read that started before a save can come back after it with the old state.
  function applySaved(data) {
    view.sequence += 1
    view.refreshing = false
    // Two replies can cross. The older one doesn't bring back the speed it was made with.
    if (view.data?.secondsVersion > data.secondsVersion) {
      data = { ...data, seconds: view.data.seconds, secondsVersion: view.data.secondsVersion }
    }
    applySettings(data)
  }

  async function postMessage() {
    if (view.busyMessage || !view.data) return
    view.lostPostLine = false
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
        if (error.status === undefined) {
          view.lostPost = { raw, version }
          view.lostPostLine = true
        }
        setInline(messageError, messageErrorText(error))
        checkWhenBack(messageError, error)
      }
    } finally {
      view.busyMessage = false
      if (view.active) {
        guard.resetAll()
        render()
      }
    }
  }

  async function clearMessage() {
    if (view.busyMessage || !view.data) return
    view.lostPostLine = false
    setInline(messageError, '')
    setInline(messageStatus, '')
    view.busyMessage = true
    renderCurrent()
    guard.syncAll()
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
      } else if (error.status === undefined && !view.data.message) {
        view.pendingMessage = { kind: 'clear', version: view.data.messageVersion } // Only the answer got lost.
        settlePending(view.data)
      } else {
        setInline(messageError, messageErrorText(error))
        checkWhenBack(messageError, error)
      }
    } finally {
      view.busyMessage = false
      if (view.active) {
        guard.resetAll()
        render()
      }
    }
  }

  async function saveSpeed() {
    if (view.busySpeed || !view.data || !can(viewer, 'tv')) return
    const chosen = view.speedDraft ?? view.data.seconds
    if (chosen === view.data.seconds) return
    setInline(speedError, '')
    setInline(speedStatus, '')
    view.busySpeed = true
    renderSpeed()
    guard.syncAll()
    try {
      const result = await api('/api/settings/speed', {
        seconds: chosen,
        version: view.data.secondsVersion
      })
      if (!view.active) return
      view.pendingSpeed = { version: result.secondsVersion }
      view.busySpeed = false
      forgetSpeedDraft(result.seconds) // Also when another device has set a newer one meanwhile.
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        view.busySpeed = false
        applySaved(error.current)
        const currentSpeed = error.current.seconds
        setInline(speedError, typeof currentSpeed !== 'number'
          ? 'Speed changed on another device.'
          : currentSpeed === chosen
            ? 'The speed is already ' + speedLabel(currentSpeed) + '.'
            : 'Someone else set the speed to ' + speedLabel(currentSpeed) + '. Tap Save speed to use ' + speedLabel(chosen) + ' instead.')
      } else if (error.status === undefined && view.data.seconds === chosen) {
        view.pendingSpeed = { version: view.data.secondsVersion } // Only the answer got lost.
        settlePending(view.data)
      } else {
        setInline(speedError, speedErrorText(error))
        checkWhenBack(speedError, error)
      }
    } finally {
      view.busySpeed = false
      if (view.active) {
        guard.resetAll()
        render()
      }
    }
  }

  async function saveTheme(theme) {
    if (view.busyTheme !== null || !view.data || !can(viewer, 'tv') || theme === view.data.theme) return
    setInline(themeError, '')
    setInline(themeStatus, '')
    view.busyTheme = theme
    renderTheme()
    try {
      const result = await api('/api/settings/theme', { theme, version: view.data.themeVersion })
      if (!view.active) return
      view.pendingTheme = { version: result.themeVersion }
      applySaved(result)
    } catch (error) {
      if (!view.active) return
      if (error.message === 'access-denied') {
        await onAccessLost()
        return
      }
      if (error.status === 409 && error.current) {
        applySaved(error.current)
        if (error.current.theme !== theme) setInline(themeError, 'Someone else just changed the theme. Tap again to use yours.')
      } else if (error.status === undefined && view.data.theme === theme) {
        view.pendingTheme = { version: view.data.themeVersion } // Only the answer got lost.
        settlePending(view.data)
      } else {
        setInline(themeError, themeErrorText(error))
        checkWhenBack(themeError, error)
      }
    } finally {
      view.busyTheme = null
      if (view.active) {
        guard.resetAll()
        render()
      }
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
        renderTvPanel()
      } else {
        loading.hidden = true
        const line = node('p', 'Couldn’t load TV settings.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
        line.role = 'status'
        if (recoveryRetryBtn) guard.unregister(recoveryRetryBtn)
        recoveryRetryBtn = guardedButton('Try again', 'tv-retry', () => void refresh('manual'))
        recovery.replaceChildren(line, recoveryRetryBtn)
        guard.syncAll()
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
    // Pause and speed come and go. A message being typed stays.
    accessChanged() {
      renderTvPanel()
      renderTheme()
      renderSpeed()
      void refresh('manual')
      void refreshTv('manual')
    },
    onHashChange() {
      if (view.tv.question && location.hash !== TV_CONFIRM_HASH) {
        discardQuestion({ closeDialog: true, fromHistory: true })
      }
    },
    fallbackFocus: () => refreshButton,
    stop() {
      view.active = false
      clearTimeout(view.timer)
      clearTimeout(view.tv.timer)
      clearPauseCooldownTimer()
      clearMessageTimer()
      discardQuestion({ closeDialog: false, fromHistory: true })
      remote?.stop()
      guard.stop()
    }
  }
}
