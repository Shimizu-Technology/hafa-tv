// A tap counts only when it began on a button that had been still, and meant the same thing, for long enough
// to be read. A finger resting while the page changes, a held key and a second tap in the same spot do nothing.
const BUTTON_STILL_MS = 600

export function createButtonGuard({ main, onObserve } = {}) {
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
      fromBottom: Math.round((window.innerHeight ?? 0) - rect.top + slide)
    }
  }

  // A pinned button sits in a bar that sticks to the bottom of the screen. Scrolling slides the page past it
  // while it stays under the finger, so it has moved only when it left its place on the screen as well.
  function posMoved(a, b, pinned = false) {
    if (!a || !b) return false
    if (Math.abs(a.left - b.left) > 1) return true
    return Math.abs(a.top - b.top) > 1 && !(pinned && Math.abs(a.fromBottom - b.fromBottom) <= 1)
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
    if (!rec.visible || !rec.enabled || rec.meaning !== meaning || posMoved(rec.pos, pos, rec.pinned)) {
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
  // A pinned button leaves the edge of the screen at the end of the page. Notice it then, not at the next tap.
  const onScroll = () => {
    for (const [el, rec] of records) if (rec.pinned) syncRecord(el, rec, performance.now())
  }

  document.body?.addEventListener?.('pointerdown', onBodyPointerDown, true)
  document.body?.addEventListener?.('pointerup', onBodyPointerUp, true)
  document.body?.addEventListener?.('pointercancel', onBodyPointerCancel, true)
  document.body?.addEventListener?.('keydown', onBodyKeyDown, true)
  document.body?.addEventListener?.('keyup', onBodyKeyUp, true)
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
    register(el, { key, getMeaning, onActivate, pinned = false }) {
      const now = performance.now()
      const meaningFn = getMeaning ?? (() => (key ?? '') + '|' + (el.textContent ?? ''))
      const rec = {
        key: key ?? '',
        pinned,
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
            !posMoved(currentRec.pos, press.pos, currentRec.pinned) &&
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
      window?.removeEventListener?.('scroll', onScroll)
      records.clear()
      activePress = null
      pointerHeld = 0
      allowedSubmit = null
    }
  }
}
