// Phone panel for Photo Reveal (`photo`).
// Draws anew only when `view.stageNumber` changes; updates smoothly in place on every view.

const SHAPES = ['circle', 'diamond', 'triangle', 'square']
const SHAPE_NAMES = ['Circle', 'Diamond', 'Triangle', 'Square']
const REVEAL_EYEBROW = {
  person: 'It was',
  place: 'This place was',
  event: 'This event was',
}
const WHEN_SUBLINE = [
  'Spotted in the blur — sharp eyes!',
  'Caught while it was clearing!',
  'Spotted up close!',
  'Right at the last chance!',
]

let root = null
let ctx = null
let drawnStage = null
let refs = null
let speechResetTimer = null

function canSpeak() {
  return typeof window !== 'undefined' &&
    typeof window.speechSynthesis === 'object' &&
    window.speechSynthesis !== null &&
    typeof window.speechSynthesis.speak === 'function' &&
    typeof window.SpeechSynthesisUtterance === 'function'
}

function stopSpeech() {
  if (speechResetTimer !== null) {
    clearTimeout(speechResetTimer)
    speechResetTimer = null
  }
  if (canSpeak() && typeof window.speechSynthesis.cancel === 'function') {
    try { window.speechSynthesis.cancel() } catch {}
  }
  if (refs && refs.hearBtn && refs.hearLabel) {
    refs.hearBtn.classList.remove('is-speaking')
    refs.hearLabel.textContent = 'Hear the names'
  }
}

function makeShapeBadge(index) {
  const wrap = ctx.el('span', `photo-shape photo-shape-${SHAPES[index % SHAPES.length]}`)
  wrap.setAttribute('aria-hidden', 'true')
  wrap.append(ctx.el('span', 'photo-shape-mark'))
  return wrap
}

function makeSpeakerIcon() {
  const icon = ctx.el('span', 'photo-speaker')
  icon.setAttribute('aria-hidden', 'true')
  icon.append(
    ctx.el('span', 'photo-speaker-cone'),
    ctx.el('span', 'photo-speaker-wave'),
  )
  return icon
}

function drawBlur(view) {
  const isLittle = view.choices.length === 2
  const wrap = ctx.el('div', isLittle ? 'photo-play is-little' : 'photo-play')
  const totalSteps = view.stepCount || 4
  const prompt = view.prompt || 'Who is it?'

  // Fixed-height top HUD: clarity step pips + live points badge (zero layout shift).
  const hud = ctx.el('div', 'photo-hud')
  const pips = ctx.el('div', 'photo-pips')
  pips.setAttribute('role', 'img')
  const pipEls = []
  for (let i = 0; i < totalSteps; i++) {
    const pip = ctx.el('span', 'photo-pip')
    pips.append(pip)
    pipEls.push(pip)
  }
  const pointsPill = ctx.el('span', 'photo-points-pill', `+${view.pointsNow} pts`)
  pointsPill.setAttribute('aria-live', 'polite')
  hud.append(pips, pointsPill)

  const status = ctx.el('p', 'photo-status', `${prompt} Tap when you know!`)
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')

  // Little players who cannot read get a "Hear the names" button using the phone's own voice.
  // If the phone has no speech synthesis support, no button is shown.
  let hearBtn = null
  let hearLabel = null
  if (isLittle && canSpeak()) {
    hearBtn = ctx.el('button', 'photo-hear-btn')
    hearBtn.type = 'button'
    hearBtn.setAttribute('aria-label', 'Hear the names')
    hearLabel = ctx.el('span', 'photo-hear-label', 'Hear the names')
    hearBtn.append(makeSpeakerIcon(), hearLabel)
    hearBtn.addEventListener('click', () => {
      if (refs && refs.locked) return
      ctx.buzz(15)
      stopSpeech()
      const line = `${prompt} ${view.choices[0]}, or ${view.choices[1]}.`
      const utter = new window.SpeechSynthesisUtterance(line)
      utter.rate = 0.92
      hearBtn.classList.add('is-speaking')
      hearLabel.textContent = 'Reading names…'
      const finish = () => {
        if (speechResetTimer !== null) {
          clearTimeout(speechResetTimer)
          speechResetTimer = null
        }
        hearBtn.classList.remove('is-speaking')
        hearLabel.textContent = 'Hear the names'
      }
      utter.onend = finish
      utter.onerror = finish
      speechResetTimer = setTimeout(finish, 8_000)
      try {
        window.speechSynthesis.speak(utter)
      } catch {
        finish()
      }
    })
  }

  const list = ctx.el('div', isLittle ? 'photo-choices is-two' : 'photo-choices')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', prompt)

  const sendPick = ctx.act('pick') // Captures stageNumber at draw time.
  const buttons = []

  view.choices.forEach((label, index) => {
    const btn = ctx.el('button', `photo-choice photo-choice-${index}`)
    btn.type = 'button'
    btn.setAttribute('aria-label', `${SHAPE_NAMES[index % SHAPE_NAMES.length]}: ${label}`)
    btn.setAttribute('aria-pressed', 'false')

    const text = ctx.el('span', 'photo-choice-text', label)
    const tag = ctx.el('span', 'photo-choice-tag', '')
    btn.append(makeShapeBadge(index), text, tag)

    btn.addEventListener('click', async () => {
      if (refs.locked) return
      const mine = refs
      refs.locked = true
      refs.localPick = index
      refs.confirmedStep = null
      ctx.buzz(18)
      stopSpeech()
      applyLockState(index, true)
      refs.pointsPill.textContent = 'Locked'
      refs.pointsPill.classList.remove('is-last')
      refs.pointsPill.classList.add('is-locked')
      status.textContent = 'Locked in! Watch the TV.'
      const answer = await sendPick({ choice: index })
      if (refs !== mine) return
      if (answer.ok) {
        if (answer.reply && Number.isInteger(answer.reply.step)) {
          refs.confirmedStep = answer.reply.step
          const pts = refs.ladder[answer.reply.step]
          if (pts !== undefined) refs.pointsPill.textContent = `Locked · +${pts}`
        }
        return
      }
      if (answer.code !== 'already') {
        refs.locked = false
        refs.localPick = null
        refs.confirmedStep = null
        applyLockState(null, false)
        refs.pointsPill.classList.remove('is-locked')
        status.textContent = 'Didn’t go through — tap again.'
      }
    })

    list.append(btn)
    buttons.push({ btn, tag })
  })

  if (hearBtn) wrap.append(hud, status, hearBtn, list)
  else wrap.append(hud, status, list)
  root.append(wrap)
  refs = {
    kind: 'blur',
    pips,
    pipEls,
    pointsPill,
    status,
    hearBtn,
    hearLabel,
    buttons,
    ladder: view.pointsLadder || [5, 4, 3, 2],
    locked: view.picked !== null,
    localPick: view.picked,
    confirmedStep: view.pickedStep,
  }
}

function applyLockState(pickedIndex, locked) {
  if (!refs || refs.kind !== 'blur') return
  if (refs.hearBtn) refs.hearBtn.disabled = locked
  refs.buttons.forEach(({ btn, tag }, i) => {
    const isPicked = pickedIndex === i
    btn.disabled = locked
    btn.classList.toggle('is-picked', isPicked)
    btn.classList.toggle('is-dim', locked && !isPicked)
    btn.setAttribute('aria-pressed', isPicked ? 'true' : 'false')
    tag.textContent = isPicked ? '✓' : ''
  })
}

function drawReveal(view) {
  const wrap = ctx.el('div', 'photo-reveal')

  let bannerClass = 'photo-banner is-missed'
  let iconText = '•'
  let headline = 'Time’s up!'
  let subline = 'Next photo coming right up.'

  if (view.skipped) {
    bannerClass = 'photo-banner is-skipped'
    iconText = '→'
    headline = 'Round skipped'
    subline = 'No points for this photo.'
  } else if (view.gotRight) {
    bannerClass = 'photo-banner is-right'
    iconText = '✓'
    headline = `You got it! +${view.earned} pts`
    subline = WHEN_SUBLINE[view.pickedStep] || 'Nice spot!'
  } else if (view.picked !== null) {
    bannerClass = 'photo-banner is-wrong'
    iconText = '✕'
    headline = 'Not quite!'
    subline = 'Better luck on the next one.'
  }

  const banner = ctx.el('div', bannerClass)
  const badge = ctx.el('span', 'photo-banner-badge', iconText)
  badge.setAttribute('aria-hidden', 'true')
  const copy = ctx.el('div', 'photo-banner-copy')
  copy.append(
    ctx.el('p', 'photo-banner-title', headline),
    ctx.el('p', 'photo-banner-sub', subline),
  )
  banner.append(badge, copy)

  const answerCard = ctx.el('section', 'photo-answer-card')
  answerCard.append(
    ctx.el('p', 'photo-answer-eyebrow', REVEAL_EYEBROW[view.kind] || 'It was'),
    ctx.el('h1', 'photo-answer-name', view.name),
  )

  const summary = ctx.el('ul', 'photo-summary')
  view.choices.forEach((label, index) => {
    const isRight = index === view.rightIndex
    const isMine = index === view.picked
    let cls = 'photo-summary-row'
    if (isRight) cls += ' is-right'
    else if (isMine) cls += ' is-mine-wrong'
    const row = ctx.el('li', cls)
    row.append(
      makeShapeBadge(index),
      ctx.el('span', 'photo-summary-text', label),
      ctx.el('span', 'photo-summary-mark', isRight ? '✓ Right' : isMine ? 'Your pick' : ''),
    )
    summary.append(row)
  })

  wrap.append(banner, answerCard, summary)
  root.append(wrap)
  refs = { kind: 'reveal' }
}

function draw(view) {
  stopSpeech()
  root.replaceChildren()
  if (view.phase === 'blur') drawBlur(view)
  else if (view.phase === 'reveal') drawReveal(view)
  else {
    root.append(ctx.el('p', 'photo-status', 'Finishing up…'))
    refs = { kind: 'over' }
  }
}

function refresh(view) {
  if (!refs || refs.kind !== 'blur' || view.phase !== 'blur') return

  const totalSteps = view.stepCount || 4
  const step = view.photoStep || 0
  const lastStep = step >= totalSteps - 1
  const prompt = view.prompt || 'Who is it?'
  refs.pips.setAttribute('aria-label', `Step ${step + 1} of ${totalSteps}`)
  refs.pipEls.forEach((pip, i) => {
    pip.classList.toggle('is-lit', i <= step)
    pip.classList.toggle('is-now', i === step)
  })

  const serverPicked = view.picked !== null
  const pickedIndex = serverPicked ? view.picked : refs.localPick
  const locked = serverPicked || refs.locked
  if (serverPicked) {
    refs.locked = true
    refs.localPick = view.picked
    if (Number.isInteger(view.pickedStep)) refs.confirmedStep = view.pickedStep
  }
  const ladder = view.pointsLadder || refs.ladder
  refs.ladder = ladder
  if (locked) {
    const confirmedPts = Number.isInteger(refs.confirmedStep) ? ladder[refs.confirmedStep] : null
    refs.pointsPill.textContent = confirmedPts !== null && confirmedPts !== undefined ? `Locked · +${confirmedPts}` : 'Locked'
    refs.pointsPill.classList.remove('is-last')
    refs.pointsPill.classList.add('is-locked')
  } else {
    refs.pointsPill.textContent = `+${view.pointsNow} pts`
    refs.pointsPill.classList.remove('is-locked')
    refs.pointsPill.classList.toggle('is-last', lastStep)
  }
  applyLockState(pickedIndex, locked)

  refs.status.classList.toggle('is-last', !locked && lastStep)
  if (locked) {
    const waiting = Math.max(0, (view.playerCount || 1) - (view.answeredCount || 0))
    refs.status.textContent = waiting > 0
      ? `Locked in · Waiting for ${waiting} ${waiting === 1 ? 'player' : 'players'}…`
      : 'Locked in! Revealing…'
  } else if (lastStep) {
    refs.status.textContent = `${prompt} Last chance!`
  } else if (view.replaced && step === 0) {
    refs.status.textContent = `Fresh photo — ${prompt}`
  } else {
    refs.status.textContent = `${prompt} Tap when you know!`
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
    refs = null
  },
  update(view) {
    if (view.stageNumber !== drawnStage) {
      draw(view)
      drawnStage = view.stageNumber
    }
    refresh(view)
  },
  unmount() {
    stopSpeech()
    refs = null
    drawnStage = null
  },
}
