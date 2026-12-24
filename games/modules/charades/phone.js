// Phone panel for Charades (`charades`).
//
// Built for three real living-room realities:
//   1. An actor moving around who taps without looking: giant full-width GOT IT button,
//      separated smaller Pass button, instant tactile/visual feedback, and a brief
//      post-tap bounce guard so double-taps cannot skip the next word.
//   2. Small children who cannot read: Little actors see a large storybook illustration
//      alongside the word.
//   3. Zero leakage: guessers never receive or render any active word; completed words
//      appear briefly for 3 s only after settled.

const BOUNCE_GUARD_MS = 260
const URGENT_MS = 10_000
const BADGE_SHAPES = ['●', '▲', '■', '◆', '★', '✦', '✚', '⬟']

let root = null
let ctx = null
let drawnKey = null
let parts = null
let clockTimer = null
let revealTimer = null
let shownRevealSeq = 0
let lastTapAt = 0
let clockSync = null
let busy = false

function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
}

function findPlayer(players, id) {
  return (players || []).find(player => player.id === id) || null
}

function slotIndex(players, id) {
  const index = (players || []).findIndex(player => player.id === id)
  return index >= 0 ? index % 8 : 0
}

function secondsText(ms) {
  const secs = Math.max(0, Math.ceil((ms || 0) / 1000))
  return String(secs)
}

function clearTimers() {
  if (clockTimer !== null) {
    clearInterval(clockTimer)
    clockTimer = null
  }
  if (revealTimer !== null) {
    clearTimeout(revealTimer)
    revealTimer = null
  }
}

function syncClock(view) {
  if (view.phase === 'acting' || view.phase === 'ready') {
    const ms = view.phase === 'acting' ? view.clockLeftMs : view.timeLeftMs
    clockSync = {
      phase: view.phase,
      running: true,
      leftMs: Math.max(0, ms || 0),
      at: nowMs(),
    }
  } else if (view.phase === 'pick') {
    clockSync = {
      phase: 'pick',
      running: false,
      leftMs: Math.max(0, view.clockLeftMs || 0),
      at: nowMs(),
    }
  } else {
    clockSync = null
  }
  paintClock()
  if (clockTimer !== null) {
    clearInterval(clockTimer)
    clockTimer = null
  }
  if (clockSync && clockSync.running) {
    clockTimer = setInterval(paintClock, 150)
  }
}

function paintClock() {
  if (!parts || !parts.clockEl || !clockSync) return
  const left = clockSync.running
    ? Math.max(0, clockSync.leftMs - (nowMs() - clockSync.at))
    : clockSync.leftMs
  const secs = Math.ceil(left / 1000)
  parts.clockEl.textContent = clockSync.running ? `${secs}s` : `${secs}s paused`
  const urgent = clockSync.phase === 'acting' && clockSync.running && left > 0 && left <= URGENT_MS
  parts.clockEl.classList.toggle('is-urgent', urgent)
  if (parts.stageWrap) parts.stageWrap.classList.toggle('is-urgent', urgent)
}

function setStatus(text, isError = false) {
  if (!parts || !parts.statusEl) return
  parts.statusEl.textContent = text || ''
  parts.statusEl.classList.toggle('is-error', Boolean(isError))
}

function setIdleToast(el, isActor) {
  el.className = 'ch-toast is-idle'
  el.replaceChildren()
  el.append(ctx.el('span', 'ch-toast-idle', isActor ? 'Tap GOT IT as soon as someone guesses!' : 'Listen and shout out your guesses!'))
}

function renderRevealToast(view) {
  if (!parts || !parts.revealEl) return
  if (revealTimer !== null) {
    clearTimeout(revealTimer)
    revealTimer = null
  }
  const isActor = view.role === 'actor'
  const reveal = view.reveal
  if (!reveal || reveal.showMs <= 0) {
    setIdleToast(parts.revealEl, isActor)
    return
  }
  shownRevealSeq = reveal.seq
  parts.revealEl.replaceChildren()
  parts.revealEl.className = reveal.outcome === 'pass'
    ? 'ch-toast is-visible is-pass'
    : 'ch-toast is-visible is-got'

  const tag = ctx.el('span', 'ch-toast-badge', reveal.outcome === 'pass' ? 'Passed' : 'Got it!')
  const word = ctx.el('strong', 'ch-toast-word', reveal.word)
  parts.revealEl.append(tag, word)

  if (reveal.outcome === 'got-it') {
    let whoText = ''
    if (reveal.guesserId === 'everyone') {
      whoText = 'Everyone +1'
    } else if (reveal.guesserId && view.you && reveal.guesserId === view.you.id) {
      whoText = 'You got it! +1'
    } else if (reveal.guesserId) {
      const guesser = findPlayer(view.players, reveal.guesserId)
      whoText = guesser ? `${ctx.name(guesser)} +1` : '+1'
    }
    if (whoText) parts.revealEl.append(ctx.el('span', 'ch-toast-who', whoText))
  }

  const seqAtDraw = reveal.seq
  revealTimer = setTimeout(() => {
    if (shownRevealSeq !== seqAtDraw || !parts || !parts.revealEl) return
    setIdleToast(parts.revealEl, isActor)
  }, Math.max(50, reveal.showMs))
}

function makeWordCard(card, isLittle) {
  const frame = ctx.el('section', isLittle && card.picture ? 'ch-card is-little' : 'ch-card')
  frame.setAttribute('aria-live', 'polite')
  frame.setAttribute('aria-label', `Act out: ${card.word}`)

  const meta = ctx.el('div', 'ch-card-meta')
  meta.append(ctx.el('span', 'ch-card-tag', isLittle ? 'Act out this picture!' : 'Act it out · No talking!'))
  meta.append(ctx.el('span', 'ch-card-num', `#${card.index}`))
  frame.append(meta)

  const body = ctx.el('div', 'ch-card-body')
  if (isLittle && card.picture) {
    const artWrap = ctx.el('div', 'ch-card-art')
    const img = ctx.art(card.picture, card.word)
    img.className = 'ch-card-img'
    artWrap.append(img)
    body.append(artWrap)
  }

  const wordEl = ctx.el('h1', isLittle && card.picture ? 'ch-word is-under-art' : 'ch-word', card.word)
  body.append(wordEl)
  frame.append(body)
  return frame
}

function drawActorReady(view) {
  const wrap = ctx.el('div', 'ch-layout ch-actor')
  const top = ctx.el('div', 'ch-strip')
  const badge = ctx.el('span', 'ch-role-pill is-ready', 'Your turn · Get ready!')
  const clockEl = ctx.el('span', 'ch-clock-pill', `${secondsText(view.timeLeftMs)}s`)
  top.append(badge, clockEl)

  const card = makeWordCard(view.card, Boolean(view.little))

  const foot = ctx.el('div', 'ch-actions')
  const previewBtn = ctx.el('button', 'ch-btn-got is-preview', 'Get ready to act…')
  previewBtn.type = 'button'
  previewBtn.disabled = true
  previewBtn.setAttribute('aria-label', 'Waiting for turn to start')

  const subHint = ctx.el('p', 'ch-hint', 'Keep your screen hidden from everyone else.')
  foot.append(previewBtn, subHint)

  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, card, foot, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, clockEl, statusEl, revealEl: null }
}

function drawActorActing(view) {
  const wrap = ctx.el('div', 'ch-layout ch-actor')
  const top = ctx.el('div', 'ch-strip')
  const scoreEl = ctx.el('span', 'ch-count-pill', `This turn: ${view.turnScore}`)
  const clockEl = ctx.el('span', 'ch-clock-pill', `${secondsText(view.clockLeftMs)}s`)
  clockEl.setAttribute('aria-label', 'Time remaining')
  top.append(scoreEl, clockEl)

  const card = makeWordCard(view.card, Boolean(view.little))

  const revealEl = ctx.el('div', 'ch-toast')
  revealEl.setAttribute('aria-live', 'polite')

  const gotIt = ctx.act('got-it')
  const pass = ctx.act('pass')

  const actionsWrap = ctx.el('div', 'ch-actions')

  // Primary giant blind-tap button: unmistakable position, shape, icon and green contrast.
  const gotBtn = ctx.el('button', 'ch-btn-got')
  gotBtn.type = 'button'
  gotBtn.setAttribute('aria-label', 'Got it! Someone guessed the word')
  const gotIcon = ctx.el('span', 'ch-btn-icon', '✓')
  gotIcon.setAttribute('aria-hidden', 'true')
  const gotLabel = ctx.el('span', 'ch-btn-label', 'GOT IT!')
  gotBtn.append(gotIcon, gotLabel)

  // Secondary smaller pass button, clearly separated below so blind taps hit GOT IT, not Pass.
  const passBtn = ctx.el('button', 'ch-btn-pass')
  passBtn.type = 'button'
  const passIcon = ctx.el('span', 'ch-pass-icon', '↪')
  passIcon.setAttribute('aria-hidden', 'true')
  const passText = ctx.el('span', 'ch-pass-label', view.passesLeft > 0 ? `Pass (${view.passesLeft} left)` : 'No passes left')
  passBtn.append(passIcon, passText)
  passBtn.disabled = view.passesLeft <= 0
  passBtn.setAttribute('aria-label', view.passesLeft > 0 ? `Pass this word, ${view.passesLeft} left` : 'No passes left')

  const canAcceptTap = () => !busy && (nowMs() - lastTapAt >= BOUNCE_GUARD_MS)

  gotBtn.addEventListener('click', async () => {
    if (!canAcceptTap()) return
    busy = true
    lastTapAt = nowMs()
    ctx.buzz(25)
    gotBtn.classList.add('is-pressed')
    gotLabel.textContent = 'Nice!'
    gotBtn.disabled = true
    passBtn.disabled = true
    setStatus('')
    const answer = await gotIt({})
    if (!answer.ok) {
      busy = false
      gotBtn.classList.remove('is-pressed')
      gotLabel.textContent = 'GOT IT!'
      gotBtn.disabled = false
      passBtn.disabled = view.passesLeft <= 0
      if (answer.code !== 'stale-stage') setStatus('Tap again to count it.', true)
    }
  })

  passBtn.addEventListener('click', async () => {
    if (!canAcceptTap() || passBtn.disabled) return
    busy = true
    lastTapAt = nowMs()
    ctx.buzz(15)
    passBtn.classList.add('is-pressed')
    passText.textContent = 'Next word…'
    gotBtn.disabled = true
    passBtn.disabled = true
    setStatus('')
    const answer = await pass({})
    if (!answer.ok) {
      busy = false
      passBtn.classList.remove('is-pressed')
      passText.textContent = view.passesLeft > 0 ? `Pass (${view.passesLeft} left)` : 'No passes left'
      gotBtn.disabled = false
      passBtn.disabled = view.passesLeft <= 0
      if (answer.code !== 'stale-stage') setStatus('Could not pass. Try again.', true)
    }
  })

  actionsWrap.append(gotBtn, passBtn)
  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, card, revealEl, actionsWrap, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, scoreEl, clockEl, revealEl, gotBtn, passBtn, passText, statusEl }
}

function drawActorPick(view) {
  const wrap = ctx.el('div', 'ch-layout ch-pick')
  const top = ctx.el('div', 'ch-strip')
  const badge = ctx.el('span', 'ch-role-pill is-got', `Got it: ${view.doneWord}`)
  const clockEl = ctx.el('span', 'ch-clock-pill is-paused', `${secondsText(view.clockLeftMs)}s paused`)
  top.append(badge, clockEl)

  const heading = ctx.el('h1', 'ch-pick-title', 'Who guessed first?')
  const guesserCount = (view.guessers || []).length
  const gridClass = guesserCount <= 4 ? 'ch-pick-grid is-spacious' : 'ch-pick-grid is-dense'
  const grid = ctx.el('div', gridClass)
  const pick = ctx.act('pick')
  const allButtons = []

  const sendPick = async (choice, btn) => {
    if (busy) return
    busy = true
    lastTapAt = nowMs()
    ctx.buzz(20)
    btn.classList.add('is-picked')
    for (const b of allButtons) b.disabled = true
    setStatus('Counting point…')
    const answer = await pick({ guesser: choice })
    if (!answer.ok) {
      busy = false
      btn.classList.remove('is-picked')
      for (const b of allButtons) b.disabled = false
      if (answer.code !== 'stale-stage') setStatus('Pick someone still playing.', true)
    }
  }

  for (const id of view.guessers || []) {
    const player = findPlayer(view.players, id)
    if (!player) continue
    const slot = slotIndex(view.players, id)
    const btn = ctx.el('button', `ch-guesser-btn ch-slot-${slot + 1}`)
    btn.type = 'button'
    const label = ctx.name(player)
    btn.setAttribute('aria-label', `${label} guessed it`)
    const shape = ctx.el('span', 'ch-slot-shape', BADGE_SHAPES[slot])
    shape.setAttribute('aria-hidden', 'true')
    const avatar = ctx.art(player.avatar, label)
    avatar.className = 'ch-guesser-avatar'
    const nameEl = ctx.el('span', 'ch-guesser-name', label)
    btn.append(shape, avatar, nameEl)
    btn.addEventListener('click', () => sendPick(id, btn))
    grid.append(btn)
    allButtons.push(btn)
  }

  const everyoneBtn = ctx.el('button', 'ch-btn-everyone')
  everyoneBtn.type = 'button'
  everyoneBtn.setAttribute('aria-label', 'Everyone guessed it together')
  const star = ctx.el('span', 'ch-btn-icon', '★')
  star.setAttribute('aria-hidden', 'true')
  everyoneBtn.append(star, ctx.el('span', '', 'Everyone!'))
  everyoneBtn.addEventListener('click', () => sendPick('everyone', everyoneBtn))
  allButtons.push(everyoneBtn)

  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, heading, grid, everyoneBtn, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, clockEl, grid, allButtons, statusEl, revealEl: null }
}

function drawTurnReveal(view) {
  const wrap = ctx.el('div', 'ch-layout ch-reveal')
  const title = ctx.el('h1', 'ch-reveal-heading', "Time's up!")
  const card = ctx.el('section', 'ch-card ch-reveal-card')
  card.setAttribute('aria-live', 'polite')
  const meta = ctx.el('div', 'ch-card-meta')
  meta.append(ctx.el('span', 'ch-card-tag', 'Last word'))
  card.append(meta)

  const body = ctx.el('div', 'ch-card-body')
  if (view.reveal && view.reveal.picture) {
    const artWrap = ctx.el('div', 'ch-card-art is-compact')
    const img = ctx.art(view.reveal.picture, view.reveal.word)
    img.className = 'ch-card-img'
    artWrap.append(img)
    body.append(artWrap)
  }

  const wordText = view.reveal ? view.reveal.word : 'Round complete'
  body.append(ctx.el('h2', 'ch-word ch-reveal-word', wordText))
  card.append(body)

  const summary = view.turnScore === 1
    ? '1 word guessed this turn!'
    : `${view.turnScore} words guessed this turn!`
  const stat = ctx.el('p', 'ch-turn-stat', summary)
  const family = ctx.el('p', 'ch-family-pill', `Family total: ${view.familyTotal}`)
  wrap.append(title, card, stat, family)
  root.append(wrap)
  parts = { stageWrap: wrap, clockEl: null, statusEl: null, revealEl: null }
}

function drawGuesser(view) {
  const wrap = ctx.el('div', 'ch-layout ch-guesser')
  const actor = findPlayer(view.players, view.actorId)
  const actorName = actor ? ctx.name(actor) : 'Actor'

  const top = ctx.el('div', 'ch-strip')
  const familyEl = ctx.el('span', 'ch-count-pill', `Family: ${view.familyTotal}`)
  const clockEl = ctx.el('span', 'ch-clock-pill', '')
  top.append(familyEl, clockEl)

  const hero = ctx.el('section', 'ch-watch-card')
  if (actor) {
    const avatar = ctx.art(actor.avatar, actorName)
    avatar.className = 'ch-watch-avatar'
    hero.append(avatar)
  }

  const headlineEl = ctx.el('h1', 'ch-watch-title', '')
  const subEl = ctx.el('p', 'ch-watch-sub', '')
  hero.append(headlineEl, subEl)

  const revealEl = ctx.el('div', 'ch-toast')
  revealEl.setAttribute('aria-live', 'polite')

  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, hero, revealEl, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, familyEl, clockEl, headlineEl, subEl, revealEl, statusEl }
}

function refreshGuesser(view) {
  const actor = findPlayer(view.players, view.actorId)
  const actorName = actor ? ctx.name(actor) : 'Actor'
  if (parts.familyEl) parts.familyEl.textContent = `Family: ${view.familyTotal}`
  if (parts.clockEl) parts.clockEl.hidden = view.phase === 'turn-reveal'

  if (view.phase === 'ready') {
    parts.headlineEl.textContent = `${actorName} is up next!`
    parts.subEl.textContent = 'Watch them act and shout your guesses!'
  } else if (view.phase === 'acting') {
    parts.headlineEl.textContent = `${actorName} is acting!`
    parts.subEl.textContent = 'Shout out what you see!'
  } else if (view.phase === 'pick') {
    parts.headlineEl.textContent = 'Someone got it!'
    parts.subEl.textContent = `${actorName} is picking who guessed first…`
  } else {
    parts.headlineEl.textContent = "Time's up!"
    parts.subEl.textContent = view.turnScore === 1
      ? '1 word guessed this turn!'
      : `${view.turnScore} words guessed this turn!`
  }
  renderRevealToast(view)
}

function draw(view) {
  clearTimers()
  busy = false
  root.replaceChildren()
  if (view.role === 'actor') {
    if (view.phase === 'ready') drawActorReady(view)
    else if (view.phase === 'acting') drawActorActing(view)
    else if (view.phase === 'pick') drawActorPick(view)
    else drawTurnReveal(view)
  } else if (view.phase === 'turn-reveal') {
    drawTurnReveal(view)
  } else {
    drawGuesser(view)
  }
}

function refresh(view) {
  syncClock(view)
  if (view.role === 'actor') {
    if (view.phase === 'acting') {
      if (parts.scoreEl) parts.scoreEl.textContent = `This turn: ${view.turnScore}`
      if (parts.passBtn && !busy) {
        parts.passBtn.disabled = view.passesLeft <= 0
        parts.passText.textContent = view.passesLeft > 0 ? `Pass (${view.passesLeft} left)` : 'No passes left'
      }
      renderRevealToast(view)
    }
    return
  }
  if (view.phase !== 'turn-reveal') {
    refreshGuesser(view)
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnKey = null
    parts = null
    shownRevealSeq = 0
    busy = false
  },
  update(view) {
    const key = [
      view.stageNumber,
      view.role,
      view.phase,
      view.actorId || '',
      view.phase === 'pick' ? (view.guessers || []).join(',') : '',
    ].join('|')
    if (key !== drawnKey) {
      draw(view)
      drawnKey = key
    }
    refresh(view)
  },
  unmount() {
    clearTimers()
    root = null
    ctx = null
    parts = null
    drawnKey = null
    clockSync = null
  },
}
