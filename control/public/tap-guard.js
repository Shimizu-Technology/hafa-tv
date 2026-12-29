// A tap counts only when it began on a button that had been still, and meant the same thing, for long enough
// to be read. A finger resting while the page changes, a held key and a second tap in the same spot do nothing.
// A button that was only off for a moment, in its place and with the same words, has been read: it counts as soon as
// it's on again. Only the button that was just tapped itself waits then.
// It's for buttons that do something at the TV, or that can come up under a finger. A choice that's only chosen in a
// sheet doesn't need it. What somebody changes themselves in a sheet goes through `own`, so it starts no new wait.
export const BUTTON_STILL_MS = 600
// For a button people know and hurry to, that does no harm: only a second tap is ignored. Play and the games on the Games
// page are such (`stillMs`, asked each time, because the same button may do something else later).
export const QUICK_STILL_MS = 250
const FADE_MS = 120
const WAITING = '.55' // As pale as a button that's off.

//   showWaits   a button on the page that still waits looks it, as one in a sheet always does. For a page where nothing
//               changes by itself every few seconds. On every page one that has just come up looks it.
let screenComesUp = false

// The frame shows a screen that somebody chose with a tap of their own. What a screen's guard is told meanwhile is about
// that: its buttons were all there to see before, and nothing has moved under a finger.
export function screenByTap(show) {
  screenComesUp = true
  try { show() } finally { screenComesUp = false }
}

export function createButtonGuard({ main, onObserve, showWaits = false } = {}) {
  const records = new Map()
  let pressGen = 0
  let activePress = null
  let pointerHeld = 0
  let lastDownEvent = null
  let lastUpEvent = null
  let allowedSubmit = null
  let resizeObserver = null
  let mine = false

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

  function slideOf(dlg) {
    if (typeof getComputedStyle !== 'function' || typeof DOMMatrixReadOnly !== 'function') return 0
    return new DOMMatrixReadOnly(getComputedStyle(dlg).transform).m42
  }

  function readPos(el) {
    if (typeof el.getBoundingClientRect !== 'function') return null
    const rect = el.getBoundingClientRect()
    if (!rect) return null
    const dlg = el.closest?.('dialog') ?? null
    const sx = dlg
      ? (typeof dlg.scrollLeft === 'number' ? dlg.scrollLeft : 0)
      : (typeof window.scrollX === 'number' ? window.scrollX : 0)
    const sy = dlg
      ? (typeof dlg.scrollTop === 'number' ? dlg.scrollTop : 0)
      : (typeof window.scrollY === 'number' ? window.scrollY : 0)
    // While a sheet slides in, its buttons are read where they'll stop.
    const slide = dlg ? slideOf(dlg) : 0
    return {
      left: Math.round(rect.left + sx),
      top: Math.round(rect.top - slide + sy),
      width: rect.width ?? 0,
      height: rect.height ?? 0,
      fromBottom: Math.round((window.innerHeight ?? 0) - rect.top + slide)
    }
  }

  // A pinned button sits in a bar that sticks to the bottom of the screen. Scrolling slides the page past it
  // while it stays under the finger, so it has moved only when it left its place on the screen as well.
  // `withKeyboard`: the button is in a sheet with a text field. A phone's keyboard moves that whole sheet while somebody
  // types, and as they tap. That's no reason to ignore the tap.
  // A button under a finger is drawn a little smaller, around its middle. That's no move either: otherwise a slow press
  // would do nothing.
  function posMoved(a, b, { pinned, withKeyboard }) {
    if (!a || !b || withKeyboard) return false
    if (Math.abs(a.left - b.left) > 1 && !isPressed(a.left, a.width, b.left, b.width)) return true
    return Math.abs(a.top - b.top) > 1 && !isPressed(a.top, a.height, b.top, b.height) && !(pinned && Math.abs(a.fromBottom - b.fromBottom) <= 1)
  }
  // The same middle, and nearly the same size: the style takes off 3%.
  function isPressed(start, size, otherStart, otherSize) {
    return Math.abs(start + size / 2 - otherStart - otherSize / 2) <= 1 && Math.abs(size - otherSize) <= 0.04 * Math.max(size, otherSize)
  }

  function syncRecord(el, rec, now) {
    const visible = isVisible(el)
    const enabled = visible && isEnabled(el)
    const meaning = rec.getMeaning()
    const pos = visible ? readPos(el) : null
    if (visible && !rec.visible) rec.cameUpAt = now
    // Since when it has stood here and meant this, whether it was on or off.
    if (!visible || !rec.visible || rec.meaning !== meaning || (!mine && posMoved(rec.pos, pos, rec))) rec.readSince = now
    if (!visible || !enabled) {
      rec.visible = visible
      rec.enabled = enabled
      rec.meaning = meaning
      rec.pos = pos
      rec.stableSince = now
      showWait(el, rec, now)
      return
    }
    const isNew = !rec.visible || !rec.enabled || rec.meaning !== meaning
    if (!rec.enabled) rec.onSince = now // A finger that came down before that didn't press a button that was on.
    if (mine) {
      if (isNew) rec.stableSince = -Infinity
    } else if (isNew || posMoved(rec.pos, pos, rec)) {
      rec.stableSince = Math.max(rec.readSince, rec.tappedAt ?? -Infinity)
    }
    rec.visible = visible
    rec.enabled = enabled
    rec.meaning = meaning
    rec.pos = pos
    showWait(el, rec, now)
  }

  // Not one that was just tapped: its second tap does nothing anyway. Nor one with an answer of its own to an early tap.
  function showWait(el, rec, now) {
    const waits = rec.visible && rec.enabled && now - rec.stableSince < rec.stillMs() && rec.stableSince !== rec.tappedAt
    const since = waits && !rec.onEarly && (showWaits || rec.cameUpAt === rec.stableSince || el.closest?.('dialog')) ? rec.stableSince : null
    if (since === rec.shownSince) return
    rec.shownSince = since
    rec.look?.cancel()
    rec.look = null
    if (since === null) return
    const left = rec.stillMs() - (now - since)
    rec.look = el.animate?.(
      [{ opacity: WAITING }, { opacity: WAITING, offset: left / (left + FADE_MS) }, { opacity: '1' }], { duration: left + FADE_MS })
  }

  // Runs what somebody changes themselves, by a tap that already counted. What gets ready through it is ready at once,
  // and what only moves keeps the time it has stood there.
  function own(change) {
    syncAll()
    mine = true
    try {
      change()
      syncAll()
    } finally {
      mine = false
    }
  }

  function syncAll(now = performance.now()) {
    for (const [el, rec] of records) {
      syncRecord(el, rec, now)
    }
  }

  function resetAll(now = performance.now()) {
    if (screenComesUp) return ownScreen(now)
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
      rec.stableSince = rec.readSince = now
      showWait(el, rec, now)
    }
  }

  // These buttons came up through somebody's own tap, such as on a tab, so nothing has moved under their finger.
  function ownScreen(now = performance.now()) {
    syncAll(now)
    for (const [el, rec] of records) {
      if (!rec.visible || !rec.enabled) continue
      rec.stableSince = rec.readSince = rec.onSince = -Infinity
      showWait(el, rec, now)
    }
  }

  function isReady(el, now) {
    const rec = records.get(el)
    return Boolean(rec && rec.visible && rec.enabled && (now - rec.stableSince) >= rec.stillMs())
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
      if (!allowed && !rec.onEarly) event.preventDefault?.()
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
    const targetBtn = event?.target?.closest?.('button, a') ?? null
    startPointerPress(records.has(targetBtn) ? targetBtn : null, event)
  }
  const onBodyPointerUp = event => endPointerPress(event)
  const onBodyPointerCancel = () => cancelPress()
  const onBodyKeyDown = event => {
    const targetBtn = event?.target?.closest?.('button, a') ?? null
    if (targetBtn && records.has(targetBtn)) {
      startKeyPress(targetBtn, event)
    } else if (event?.repeat && event.key === 'Enter') {
      activePress = { control: null, kind: 'key', key: 'Enter', allowed: false, startedAt: performance.now(), meaning: '', pos: null, generation: pressGen }
    }
  }
  const onBodyKeyUp = event => endKeyPress(event)
  const onResize = () => syncAll(performance.now())
  // What glides along with the edge of the screen (--glide in base.css) has its new place at the end, not at the resize.
  const onGlided = event => { if (event?.propertyName === '--glide') onResize() }
  // A pinned button leaves the edge of the screen at the end of the page. Notice it then, not at the next tap.
  const onScroll = () => {
    for (const [el, rec] of records) if (rec.pinned) syncRecord(el, rec, performance.now())
  }

  document.body?.addEventListener?.('pointerdown', onBodyPointerDown, true)
  document.body?.addEventListener?.('pointerup', onBodyPointerUp, true)
  document.body?.addEventListener?.('pointercancel', onBodyPointerCancel, true)
  document.body?.addEventListener?.('keydown', onBodyKeyDown, true)
  document.body?.addEventListener?.('keyup', onBodyKeyUp, true)
  document.body?.addEventListener?.('transitionend', onGlided)
  window?.addEventListener?.('resize', onResize)
  window?.addEventListener?.('scroll', onScroll, { passive: true })
  if (typeof ResizeObserver === 'function' && main) {
    resizeObserver = new ResizeObserver(() => {
      syncAll(performance.now())
      onObserve?.()
    })
    resizeObserver.observe(main)
  }

  return {
    // A link may be registered too. A tap that doesn't count then leads nowhere.
    // `onEarly` answers a tap that came too soon after a change, for a button that changes too often to look pale each time.
    register(el, { key, getMeaning, onActivate, onEarly, pinned = false, withKeyboard = false, stillMs = () => BUTTON_STILL_MS }) {
      const now = performance.now()
      const meaningFn = getMeaning ?? (() => (key ?? '') + '|' + (el.textContent ?? ''))
      const rec = {
        key: key ?? '',
        pinned,
        withKeyboard,
        stillMs,
        onEarly,
        getMeaning: meaningFn,
        visible: false,
        enabled: false,
        meaning: meaningFn(),
        pos: null,
        stableSince: now,
        readSince: now,
        onSince: now,
        tappedAt: null,
        cameUpAt: null, // Since when it's there to see.
        shownSince: null, // The start of the wait it looks pale for.
        look: null
      }
      records.set(el, rec)
      syncRecord(el, rec, now)
      rec.stableSince = rec.readSince = now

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
            !posMoved(currentRec.pos, press.pos, currentRec) &&
            Math.max(currentRec.stableSince, currentRec.onSince) <= press.startedAt
        } else {
          allowed = isReady(el, clickNow)
        }
        if (!allowed) {
          event?.preventDefault?.()
          const again = clickNow - (currentRec?.tappedAt ?? -Infinity) < BUTTON_STILL_MS
          if (currentRec?.visible && currentRec.enabled && !again) currentRec.onEarly?.(el, event)
          return
        }
        currentRec.stableSince = currentRec.tappedAt = clickNow
        if (el.type === 'submit') {
          allowedSubmit = { control: el, at: clickNow }
        }
        onActivate?.(el, event)
      })
      return el
    },
    unregister(el) {
      if (!el) return
      records.get(el)?.look?.cancel()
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
      if (rec) rec.stableSince = rec.tappedAt = now
      return true
    },
    syncAll,
    resetAll,
    own,
    ownScreen,
    stop() {
      resizeObserver?.disconnect()
      resizeObserver = null
      document.body?.removeEventListener?.('pointerdown', onBodyPointerDown, true)
      document.body?.removeEventListener?.('pointerup', onBodyPointerUp, true)
      document.body?.removeEventListener?.('pointercancel', onBodyPointerCancel, true)
      document.body?.removeEventListener?.('keydown', onBodyKeyDown, true)
      document.body?.removeEventListener?.('keyup', onBodyKeyUp, true)
      document.body?.removeEventListener?.('transitionend', onGlided)
      window?.removeEventListener?.('resize', onResize)
      window?.removeEventListener?.('scroll', onScroll)
      records.clear()
      activePress = null
      pointerHeld = 0
      allowedSubmit = null
    }
  }
}
