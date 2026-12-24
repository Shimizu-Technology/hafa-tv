// Guess the Year — phone panel.
// Rebuilds DOM only when `view.stageNumber` changes; updates in place on `refresh(view)`
// so wheel position and touch interaction are never lost when other players lock in.

const BAND_SIZE = 5

let root = null
let ctx = null
let drawnStage = null
let parts = null
let holdTimer = null
let holdInterval = null
let scrollSyncRaf = null
let scrollEndTimer = null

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

function clearRaf() {
  if (scrollSyncRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(scrollSyncRaf)
    scrollSyncRaf = null
  }
  if (scrollEndTimer !== null) {
    clearTimeout(scrollEndTimer)
    scrollEndTimer = null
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

function drawReady(view) {
  const card = ctx.el('section', 'year-card year-ready')
  const badge = ctx.el('div', 'year-pin-badge')
  badge.append(ctx.art('pin.svg', ''))
  card.append(badge)
  card.append(ctx.el('h1', 'year-heading', 'Look at the TV!'))
  card.append(ctx.el('p', 'year-sub', 'What year was this? Closest wins!'))
  if (view.band) {
    card.append(ctx.el('p', 'year-little-pill', 'Your wheel picks 5-year bands'))
  }
  const status = ctx.el('p', 'year-status', `${view.totalPhotos} photos coming up…`)
  status.setAttribute('role', 'status')
  card.append(status)
  parts = { step: 'ready', status }
  root.append(card)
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

  const hero = ctx.el('div', 'year-hero')
  const minus = ctx.el('button', 'year-step-btn', '−')
  minus.type = 'button'
  minus.setAttribute('aria-label', band ? 'Earlier 5-year band' : 'Earlier year')

  const readoutWrap = ctx.el('div', 'year-readout-wrap')
  const readout = ctx.el('div', band ? 'year-readout is-band' : 'year-readout', formatChoice(initial, maxYear, band))
  readout.setAttribute('aria-live', 'polite')
  readoutWrap.append(readout)
  if (band) readoutWrap.append(ctx.el('span', 'year-band-hint', '5-year band'))

  const plus = ctx.el('button', 'year-step-btn', '+')
  plus.type = 'button'
  plus.setAttribute('aria-label', band ? 'Later 5-year band' : 'Later year')

  hero.append(minus, readoutWrap, plus)
  wrap.append(hero)

  // Scroll-snap tactile wheel
  const wheelShell = ctx.el('div', 'year-wheel-shell')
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
  wrap.append(wheelShell)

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
  wrap.append(rangeWrap)

  // Primary lock-in button
  const lockBtn = ctx.el('button', 'btn btn-primary year-lock-btn', `Lock in ${formatChoice(initial, maxYear, band)}`)
  lockBtn.type = 'button'
  wrap.append(lockBtn)

  // Reserved status slot so feedback never shifts layout
  const status = ctx.el('p', 'year-status', 'Look at the TV, then lock in your year.')
  status.setAttribute('role', 'status')
  wrap.append(status)

  let selected = initial
  let locked = view.guessOffset !== null
  let submitting = false
  let programmaticScroll = false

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

  function setSelected(nextYear, { scroll = true, instant = false, buzz = false } = {}) {
    const snapped = snapChoice(nextYear, choices)
    const changed = snapped !== selected
    selected = snapped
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
  }

  function stepBy(delta) {
    if (locked || submitting) return
    const idx = choices.indexOf(selected)
    const nextIdx = Math.max(0, Math.min(choices.length - 1, idx + delta))
    setSelected(choices[nextIdx], { scroll: true, buzz: true })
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
    setSelected(Number(btn.dataset.year), { scroll: true, buzz: true })
  })

  wheel.addEventListener('scroll', () => {
    if (locked || submitting || programmaticScroll) return
    clearRaf()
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
      if (nearest !== selected) setSelected(nearest, { scroll: false, buzz: true })
    })
  }, { passive: true })

  range.addEventListener('input', () => {
    if (locked || submitting) return
    const idx = Math.max(0, Math.min(choices.length - 1, Number(range.value)))
    setSelected(choices[idx], { scroll: true, instant: true, buzz: true })
  })

  function applyLockedUi(isLocked) {
    locked = isLocked
    wrap.classList.toggle('is-locked', locked)
    range.disabled = locked || submitting
    lockBtn.disabled = locked || submitting
    const idx = choices.indexOf(selected)
    minus.disabled = locked || submitting || idx <= 0
    plus.disabled = locked || submitting || idx >= choices.length - 1
    if (locked) {
      lockBtn.textContent = `Locked in · ${formatChoice(selected, maxYear, band)}`
    } else if (!submitting) {
      lockBtn.textContent = `Lock in ${formatChoice(selected, maxYear, band)}`
    }
  }

  lockBtn.addEventListener('click', async () => {
    if (locked || submitting) return
    clearHold()
    ctx.buzz(20)
    submitting = true
    lockBtn.textContent = 'Locking in…'
    applyLockedUi(false)
    status.textContent = 'Sending your year…'
    const answer = await sendGuess({ year: selected })
    submitting = false
    if (answer.ok) {
      applyLockedUi(true)
      status.textContent = 'Locked in! Watch the TV.'
      return
    }
    applyLockedUi(false)
    status.textContent = answer.code === 'already'
      ? 'Already locked in!'
      : 'That didn’t go through. Tap again.'
  })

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
    isLocked: () => locked,
    isSubmitting: () => submitting,
  }
  root.append(wrap)
  setSelected(initial, { scroll: true, instant: true, buzz: false })
  applyLockedUi(locked)
}

function drawShow(view) {
  const card = ctx.el('section', 'year-card year-reveal')
  card.append(ctx.el('p', 'year-reveal-kicker', view.skipped ? 'Round skipped' : 'The year was'))
  card.append(ctx.el('h1', 'year-reveal-year', String(view.year)))
  if (view.caption) card.append(ctx.el('p', 'year-reveal-caption', view.caption))

  const box = ctx.el('div', 'year-outcome')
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
      box.append(ctx.el('span', 'year-closest-tag', view.mine.diff === 0 ? 'Spot on!' : 'Closest!'))
    }
    box.append(ctx.el('p', 'year-outcome-main', `+${view.mine.points} pt${view.mine.points === 1 ? '' : 's'}`))
    box.append(ctx.el('p', 'year-outcome-sub', `You picked ${pickedText} · ${diffText}`))
  }
  card.append(box)

  const status = ctx.el('p', 'year-status', 'Watch the timeline on the TV!')
  status.setAttribute('role', 'status')
  card.append(status)
  parts = { step: 'show', status }
  root.append(card)
}

function draw(view) {
  clearHold()
  clearRaf()
  root.replaceChildren()
  if (view.step === 'ready') drawReady(view)
  else if (view.step === 'guess') drawGuess(view)
  else drawShow(view)
}

function refresh(view) {
  if (!parts || parts.step !== 'guess') return
  if (view.guessOffset !== null && !parts.isLocked()) {
    parts.setSelected(view.minYear + view.guessOffset, { scroll: true, instant: true, buzz: false })
    parts.applyLockedUi(true)
  }
  const urgent = !parts.isLocked() && typeof view.timeLeftMs === 'number' && view.timeLeftMs > 0 && view.timeLeftMs <= 5_000
  parts.lockBtn.classList.toggle('is-urgent', urgent)
  if (parts.isLocked()) {
    const waiting = view.totalCount > 1 && view.lockedCount < view.totalCount
    parts.status.textContent = waiting
      ? `Waiting for others… (${view.lockedCount} of ${view.totalCount})`
      : 'Locked in! Watch the TV.'
  } else if (!parts.isSubmitting()) {
    if (urgent) parts.status.textContent = 'Almost out of time — lock in!'
    else if (view.lockedCount > 0 && view.totalCount > 1) parts.status.textContent = `${view.lockedCount} of ${view.totalCount} locked in`
    else parts.status.textContent = 'Look at the TV, then lock in your year.'
  }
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
    clearHold()
    clearRaf()
    parts = null
    drawnStage = null
  },
}
