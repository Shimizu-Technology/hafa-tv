// Guess the Year — phone panel.
// Rebuilds DOM only when `view.stageNumber` changes; updates in place on `refresh(view)`
// so wheel position and touch interaction are never lost when other players lock in.

const BAND_SIZE = 5
const AUTO_LOCK_BEFORE_END_MS = 1_000
const URGENT_WINDOW_MS = 5_000
const REVEAL_HOLD_MS = 1_450

const SLOT_COLORS = [
  '#C72646', '#1294F0', '#B58E00', '#7149F5',
  '#007C70', '#F0489A', '#1FA65E', '#AD6306',
]

let root = null
let ctx = null
let drawnStage = null
let parts = null
let holdTimer = null
let holdInterval = null
let scrollSyncRaf = null
let scrollEndTimer = null
let autoLockTimer = null
let urgentTimer = null
let revealTimer = null

function clearHold() {
  if (holdTimer !== null) {
    clearTimeout(holdTimer)
    holdTimer = null
  }
  if (holdInterval !== null) {
    clearInterval(holdInterval)
    holdInterval = null
  }
}

function clearTimers() {
  clearHold()
  if (scrollSyncRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(scrollSyncRaf)
    scrollSyncRaf = null
  }
  if (scrollEndTimer !== null) {
    clearTimeout(scrollEndTimer)
    scrollEndTimer = null
  }
  if (autoLockTimer !== null) {
    clearTimeout(autoLockTimer)
    autoLockTimer = null
  }
  if (urgentTimer !== null) {
    clearTimeout(urgentTimer)
    urgentTimer = null
  }
  if (revealTimer !== null) {
    clearTimeout(revealTimer)
    revealTimer = null
  }
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function formatChoice(year, maxYear, band) {
  if (!band) return String(year)
  const end = Math.min(year + BAND_SIZE - 1, maxYear)
  return end === year ? String(year) : `${year}–${end}`
}

function buildChoices(minYear, maxYear, band) {
  const step = band ? BAND_SIZE : 1
  const out = []
  for (let y = minYear; y <= maxYear; y += step) out.push(y)
  return out
}

function snapChoice(value, choices) {
  let best = choices[0]
  let bestDiff = Math.abs(value - best)
  for (let i = 1; i < choices.length; i++) {
    const diff = Math.abs(value - choices[i])
    if (diff < bestDiff) {
      best = choices[i]
      bestDiff = diff
    }
  }
  return best
}

function shouldHoldReveal(view) {
  if (view.skipped || prefersReducedMotion()) return false
  if (typeof view.timeLeftMs === 'number' && typeof view.durationMs === 'number') {
    if (view.timeLeftMs < view.durationMs - 1_600) return false
  }
  return true
}

function renderWaitStrip(container, view) {
  container.replaceChildren()
  const players = view.players || []
  const doneSet = new Set(view.done || [])
  if (players.length <= 1) return
  for (let i = 0; i < players.length; i++) {
    const p = players[i]
    const isDone = doneSet.has(p.id)
    const slot = typeof p.colorSlot === 'number' ? p.colorSlot : i
    const chip = ctx.el('div', isDone ? 'year-wait-chip is-done' : 'year-wait-chip')
    chip.style.borderColor = SLOT_COLORS[slot % SLOT_COLORS.length]
    const label = typeof ctx.name === 'function' ? ctx.name(p) : (p.name || p.id)
    chip.setAttribute('aria-label', `${label}: ${isDone ? 'locked in' : 'thinking'}`)
    const av = ctx.el('span', 'year-wait-avatar')
    av.append(ctx.art(p.avatar, ''))
    chip.append(av)
    chip.append(ctx.el('span', 'year-wait-mark', isDone ? '✓' : '…'))
    container.append(chip)
  }
}

function drawGuess(view) {
  const minYear = view.minYear
  const maxYear = view.minYear + view.span
  const band = Boolean(view.band)
  const choices = buildChoices(minYear, maxYear, band)
  const initial = view.guessOffset !== null
    ? snapChoice(minYear + view.guessOffset, choices)
    : choices[Math.floor(choices.length / 2)]

  const sendGuess = ctx.act('guess')
  const wrap = ctx.el('div', 'year-guess')
  const dialGroup = ctx.el('div', 'year-dial-group')
  const kickerText = view.freshPhoto
    ? (band ? 'Fresh photo · Pick a 5-year band' : 'Fresh photo · Dial the year')
    : (band ? 'Look at the TV · Pick a 5-year band' : 'Look at the TV · Dial the year')
  dialGroup.append(ctx.el('p', view.freshPhoto ? 'year-kicker is-fresh' : 'year-kicker', kickerText))

  const hero = ctx.el('div', 'year-hero')
  const minus = ctx.el('button', 'year-step-btn', '−')
  minus.type = 'button'
  minus.setAttribute('aria-label', band ? 'Earlier 5-year band' : 'Earlier year')

  const readoutWrap = ctx.el('div', 'year-readout-wrap')
  const readout = ctx.el('div', band ? 'year-readout is-band' : 'year-readout', formatChoice(initial, maxYear, band))
  readout.setAttribute('aria-live', 'polite')
  readoutWrap.append(readout)

  const plus = ctx.el('button', 'year-step-btn', '+')
  plus.type = 'button'
  plus.setAttribute('aria-label', band ? 'Later 5-year band' : 'Later year')

  hero.append(minus, readoutWrap, plus)
  dialGroup.append(hero)

  // Scroll-snap tactile wheel
  const wheelShell = ctx.el('div', band ? 'year-wheel-shell is-band' : 'year-wheel-shell')
  const lens = ctx.el('div', 'year-wheel-lens')
  lens.setAttribute('aria-hidden', 'true')
  const wheel = ctx.el('div', 'year-wheel')
  wheel.setAttribute('role', 'listbox')
  wheel.setAttribute('aria-label', band ? 'Year bands' : 'Years')

  const ticks = new Map()
  for (const y of choices) {
    const major = y % 5 === 0
    const btn = ctx.el('button', major ? 'year-tick is-major' : 'year-tick')
    btn.type = 'button'
    btn.setAttribute('role', 'option')
    btn.dataset.year = String(y)
    btn.append(ctx.el('span', 'year-tick-mark'))
    btn.append(ctx.el('span', 'year-tick-label', formatChoice(y, maxYear, band)))
    wheel.append(btn)
    ticks.set(y, btn)
  }
  wheelShell.append(lens, wheel)
  dialGroup.append(wheelShell)

  // Accessible quick-scrub range input (synced 2-way with wheel and +/-)
  const rangeWrap = ctx.el('div', 'year-range-wrap')
  const range = ctx.el('input', 'year-range')
  range.type = 'range'
  range.min = '0'
  range.max = String(choices.length - 1)
  range.step = '1'
  range.value = String(choices.indexOf(initial))
  range.setAttribute('aria-label', band ? 'Choose 5-year band' : 'Choose year')
  const bounds = ctx.el('div', 'year-range-bounds')
  bounds.append(ctx.el('span', 'year-bound', String(minYear)), ctx.el('span', 'year-bound', String(maxYear)))
  rangeWrap.append(range, bounds)
  dialGroup.append(rangeWrap)

  // Live waiting strip (replaces disabled range slider once locked in so waiting feels alive)
  const waitWrap = ctx.el('div', 'year-wait-wrap')
  waitWrap.hidden = true
  const waitStrip = ctx.el('div', 'year-wait-strip')
  waitStrip.setAttribute('aria-label', 'Who has locked in')
  waitWrap.append(waitStrip)
  dialGroup.append(waitWrap)

  wrap.append(dialGroup)

  // Footer with primary lock-in button and reserved status slot
  const footer = ctx.el('div', 'year-footer')
  const lockBtn = ctx.el('button', 'btn btn-primary year-lock-btn', `Lock in ${formatChoice(initial, maxYear, band)}`)
  lockBtn.type = 'button'
  footer.append(lockBtn)

  const status = ctx.el('p', 'year-status', 'Look at the TV, then lock in your year.')
  status.setAttribute('role', 'status')
  footer.append(status)
  wrap.append(footer)

  let selected = initial
  let touched = false
  let locked = view.guessOffset !== null
  let submitting = false
  let urgentNow = false
  let programmaticScroll = false
  let lastView = view

  function scrollToChoice(y, instant) {
    const tick = ticks.get(y)
    if (!tick || typeof tick.scrollIntoView !== 'function') return
    programmaticScroll = true
    if (scrollEndTimer !== null) clearTimeout(scrollEndTimer)
    tick.scrollIntoView({ inline: 'center', block: 'nearest', behavior: instant || prefersReducedMotion() ? 'auto' : 'smooth' })
    scrollEndTimer = setTimeout(() => {
      scrollEndTimer = null
      programmaticScroll = false
    }, 240)
  }

  function updateStatusText() {
    if (locked) {
      const remaining = Math.max(0, (lastView.totalCount || 1) - (lastView.lockedCount || 0))
      status.textContent = remaining > 0 && lastView.totalCount > 1
        ? `Waiting for ${remaining} more…`
        : 'Locked in! Watch the TV.'
      return
    }
    if (submitting) return
    const label = formatChoice(selected, maxYear, band)
    if (touched) {
      status.textContent = `We’ll use ${label} unless you change it`
    } else if (urgentNow) {
      status.textContent = 'Almost out of time — lock in!'
    } else if (lastView.lockedCount > 0 && lastView.totalCount > 1) {
      status.textContent = `${lastView.lockedCount} of ${lastView.totalCount} locked in`
    } else {
      status.textContent = 'Look at the TV, then lock in your year.'
    }
  }

  function setSelected(nextYear, { scroll = true, instant = false, buzz = false, byUser = false } = {}) {
    const snapped = snapChoice(nextYear, choices)
    const changed = snapped !== selected
    selected = snapped
    if (byUser) touched = true
    const label = formatChoice(selected, maxYear, band)
    readout.textContent = label
    const idx = choices.indexOf(selected)
    range.value = String(idx)
    range.setAttribute('aria-valuetext', label)
    if (!locked && !submitting) lockBtn.textContent = `Lock in ${label}`
    for (const [y, btn] of ticks) {
      const active = y === selected
      btn.classList.toggle('is-active', active)
      btn.setAttribute('aria-selected', active ? 'true' : 'false')
    }
    minus.disabled = locked || submitting || idx <= 0
    plus.disabled = locked || submitting || idx >= choices.length - 1
    if (scroll) scrollToChoice(selected, instant)
    if (buzz && changed) ctx.buzz(8)
    if (byUser) updateStatusText()
  }

  function stepBy(delta) {
    if (locked || submitting) return
    const idx = choices.indexOf(selected)
    const nextIdx = Math.max(0, Math.min(choices.length - 1, idx + delta))
    setSelected(choices[nextIdx], { scroll: true, buzz: true, byUser: true })
  }

  function bindStepper(btn, delta) {
    btn.addEventListener('pointerdown', event => {
      if (locked || submitting || btn.disabled) return
      event.preventDefault()
      clearHold()
      stepBy(delta)
      holdTimer = setTimeout(() => {
        holdInterval = setInterval(() => stepBy(delta), 95)
      }, 320)
    })
    const stop = () => clearHold()
    btn.addEventListener('pointerup', stop)
    btn.addEventListener('pointercancel', stop)
    btn.addEventListener('pointerleave', stop)
    btn.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        stepBy(delta)
      }
    })
  }
  bindStepper(minus, -1)
  bindStepper(plus, 1)

  wheel.addEventListener('click', event => {
    if (locked || submitting) return
    const btn = event.target.closest('.year-tick')
    if (!btn) return
    setSelected(Number(btn.dataset.year), { scroll: true, buzz: true, byUser: true })
  })

  wheel.addEventListener('scroll', () => {
    if (locked || submitting || programmaticScroll) return
    clearHold()
    if (scrollSyncRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollSyncRaf)
      scrollSyncRaf = null
    }
    scrollSyncRaf = requestAnimationFrame(() => {
      scrollSyncRaf = null
      const rect = wheel.getBoundingClientRect()
      const center = rect.left + rect.width / 2
      let nearest = selected
      let bestDist = Infinity
      for (const [y, btn] of ticks) {
        const b = btn.getBoundingClientRect()
        const dist = Math.abs(b.left + b.width / 2 - center)
        if (dist < bestDist) {
          bestDist = dist
          nearest = y
        }
      }
      if (nearest !== selected) setSelected(nearest, { scroll: false, buzz: true, byUser: true })
    })
  }, { passive: true })

  range.addEventListener('input', () => {
    if (locked || submitting) return
    const idx = Math.max(0, Math.min(choices.length - 1, Number(range.value)))
    setSelected(choices[idx], { scroll: true, instant: true, buzz: true, byUser: true })
  })

  function applyLockedUi(isLocked) {
    locked = isLocked
    if (locked) {
      urgentNow = false
      lockBtn.classList.remove('is-urgent')
      if (autoLockTimer !== null) { clearTimeout(autoLockTimer); autoLockTimer = null }
      if (urgentTimer !== null) { clearTimeout(urgentTimer); urgentTimer = null }
    }
    wrap.classList.toggle('is-locked', locked)
    range.disabled = locked || submitting
    lockBtn.disabled = locked || submitting
    const showWait = locked && (lastView.totalCount || 1) > 1
    rangeWrap.hidden = showWait
    waitWrap.hidden = !showWait
    if (showWait) renderWaitStrip(waitStrip, lastView)
    const idx = choices.indexOf(selected)
    minus.disabled = locked || submitting || idx <= 0
    plus.disabled = locked || submitting || idx >= choices.length - 1
    if (locked) {
      lockBtn.textContent = `Locked in · ${formatChoice(selected, maxYear, band)}`
    } else if (!submitting) {
      lockBtn.textContent = `Lock in ${formatChoice(selected, maxYear, band)}`
    }
  }

  async function submitGuess(auto) {
    if (locked || submitting) return
    clearHold()
    if (!auto) ctx.buzz(20)
    submitting = true
    lockBtn.textContent = auto ? 'Using your year…' : 'Locking in…'
    applyLockedUi(false)
    status.textContent = 'Sending your year…'
    const answer = await sendGuess({ year: selected })
    submitting = false
    if (answer.ok) {
      applyLockedUi(true)
      updateStatusText()
      return
    }
    applyLockedUi(false)
    status.textContent = answer.code === 'already'
      ? 'Already locked in!'
      : 'That didn’t go through. Tap again.'
  }

  lockBtn.addEventListener('click', () => { void submitGuess(false) })

  function syncTimers(nextView) {
    lastView = nextView
    if (locked && (nextView.totalCount || 1) > 1) {
      rangeWrap.hidden = true
      waitWrap.hidden = false
      renderWaitStrip(waitStrip, nextView)
    }
    if (autoLockTimer !== null) { clearTimeout(autoLockTimer); autoLockTimer = null }
    if (urgentTimer !== null) { clearTimeout(urgentTimer); urgentTimer = null }
    if (locked || typeof nextView.timeLeftMs !== 'number' || nextView.timeLeftMs <= 0) return

    const untilUrgent = nextView.timeLeftMs - URGENT_WINDOW_MS
    if (untilUrgent <= 0) {
      urgentNow = true
      lockBtn.classList.add('is-urgent')
    } else {
      urgentNow = false
      lockBtn.classList.remove('is-urgent')
      urgentTimer = setTimeout(() => {
        urgentTimer = null
        if (locked) return
        urgentNow = true
        lockBtn.classList.add('is-urgent')
        updateStatusText()
      }, untilUrgent)
    }

    const untilAuto = nextView.timeLeftMs - AUTO_LOCK_BEFORE_END_MS
    if (untilAuto > 0) {
      autoLockTimer = setTimeout(() => {
        autoLockTimer = null
        if (touched && !locked && !submitting) void submitGuess(true)
      }, untilAuto)
    } else if (touched && !submitting) {
      void submitGuess(true)
    }
  }

  parts = {
    step: 'guess',
    minYear,
    maxYear,
    band,
    wrap,
    lockBtn,
    status,
    setSelected,
    applyLockedUi,
    syncTimers,
    updateStatusText,
    isLocked: () => locked,
    isSubmitting: () => submitting,
  }
  root.append(wrap)
  setSelected(initial, { scroll: true, instant: true, buzz: false, byUser: false })
  applyLockedUi(locked)
}

function drawShow(view) {
  const holdBack = shouldHoldReveal(view)
  const card = ctx.el('section', 'year-card year-reveal')
  const kicker = ctx.el('p', 'year-reveal-kicker',
    view.skipped ? 'Round skipped' : (holdBack ? 'Watch the TV!' : 'The year was'))
  const yearEl = ctx.el('h1', holdBack ? 'year-reveal-year is-pending' : 'year-reveal-year',
    holdBack ? '••••' : String(view.year))
  const captionEl = ctx.el('p', holdBack ? 'year-reveal-caption is-hidden' : 'year-reveal-caption', view.caption || '')

  const box = ctx.el('div', 'year-outcome')
  const status = ctx.el('p', 'year-status', holdBack ? 'Sliding to the year…' : 'Watch the timeline on the TV!')
  status.setAttribute('role', 'status')

  function fillOutcome() {
    box.replaceChildren()
    box.className = 'year-outcome'
    if (view.skipped) {
      box.append(ctx.el('p', 'year-outcome-main', 'No points this round'))
    } else if (!view.mine) {
      box.append(ctx.el('p', 'year-outcome-main', 'No guess locked in'))
      box.append(ctx.el('p', 'year-outcome-sub', 'Get ready for the next photo!'))
    } else {
      const pickedText = view.mine.bandEnd && view.mine.bandEnd !== view.mine.year
        ? `${view.mine.year}–${view.mine.bandEnd}`
        : String(view.mine.year)
      const diffText = view.mine.diff === 0
        ? 'Exact match!'
        : `${view.mine.diff} year${view.mine.diff === 1 ? '' : 's'} off`
      if (view.mine.closest) {
        box.classList.add('is-closest')
        const badgeText = view.mine.diff === 0
          ? 'Spot on!'
          : (view.solo ? 'Close!' : 'Closest!')
        box.append(ctx.el('span', 'year-closest-tag', badgeText))
      }
      const ptsText = view.mine.points > 0
        ? `+${view.mine.points} pt${view.mine.points === 1 ? '' : 's'}`
        : (view.solo ? 'Tricky one!' : '0 pts')
      box.append(ctx.el('p', 'year-outcome-main', ptsText))
      box.append(ctx.el('p', 'year-outcome-sub', `You picked ${pickedText} · ${diffText}`))
    }
  }

  if (holdBack) {
    box.append(ctx.el('p', 'year-outcome-main', 'Here it comes…'))
    box.append(ctx.el('p', 'year-outcome-sub', 'See who came closest on the TV'))
  } else {
    fillOutcome()
  }

  card.append(kicker, yearEl)
  if (view.caption) card.append(captionEl)
  card.append(box, status)
  parts = { step: 'show', status }
  root.append(card)

  if (holdBack) {
    revealTimer = setTimeout(() => {
      revealTimer = null
      kicker.textContent = 'The year was'
      yearEl.textContent = String(view.year)
      yearEl.className = 'year-reveal-year'
      captionEl.className = 'year-reveal-caption'
      fillOutcome()
      status.textContent = 'Watch the timeline on the TV!'
    }, REVEAL_HOLD_MS)
  }
}

function draw(view) {
  clearTimers()
  root.replaceChildren()
  if (view.step === 'guess') drawGuess(view)
  else drawShow(view)
}

function refresh(view) {
  if (!parts || parts.step !== 'guess') return
  if (view.guessOffset !== null && !parts.isLocked()) {
    parts.setSelected(view.minYear + view.guessOffset, { scroll: true, instant: true, buzz: false, byUser: false })
    parts.applyLockedUi(true)
  }
  parts.syncTimers(view)
  parts.updateStatusText()
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
    parts = null
  },
  update(view) {
    if (view.stageNumber !== drawnStage) {
      draw(view)
      drawnStage = view.stageNumber
    }
    refresh(view)
  },
  unmount() {
    clearTimers()
    parts = null
    drawnStage = null
  },
}
