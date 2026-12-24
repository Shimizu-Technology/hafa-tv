// Phone panel for Charades (`charades`).
//
// Built for three real living-room realities:
//   1. An actor moving around who taps without looking: giant full-width GOT IT button,
//      separated smaller Pass button, 600 ms post-draw guard on new words and pick screens
//      (greyed while guarded, never guarding ready -> acting), busy guard on in-flight taps,
//      and "Oops, not yet" (pick) / 3 s "Undo" (2 players) to reverse a mistaken tap.
//   2. Secret protection on the actor's phone: the word/picture starts covered ("Your turn!
//      Tap to see your word"), tucks itself away after 4 s, and opens again on tap.
//   3. Small children who cannot read: Little actors see a shrinking storybook illustration
//      that keeps both action buttons pinned inside even the smallest viewports.

const NEW_SCREEN_GUARD_MS = 600
const PEEK_VISIBLE_MS = 4_000
const URGENT_MS = 10_000
const BADGE_SHAPES = ['●', '▲', '■', '◆', '★', '✦', '✚', '⬟']

let root = null
let ctx = null
let drawnKey = null
let lastDrawnPhase = null
let lastTurnNumber = null
let parts = null
let clockTimer = null
let revealTimer = null
let undoTimer = null
let guardTimer = null
let peekTimer = null
let shownRevealSeq = 0
let guardUntil = 0
let clockSync = null
let busy = false
let peekState = { cardId: null, revealed: false, hideAt: 0, seenOnce: false }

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
  if (undoTimer !== null) {
    clearTimeout(undoTimer)
    undoTimer = null
  }
  if (guardTimer !== null) {
    clearTimeout(guardTimer)
    guardTimer = null
  }
  if (peekTimer !== null) {
    clearTimeout(peekTimer)
    peekTimer = null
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

function applyGuard(buttons, keyAtDraw, onUnlock) {
  guardUntil = nowMs() + NEW_SCREEN_GUARD_MS
  for (const btn of buttons) {
    btn.disabled = true
    btn.classList.add('is-guarded')
  }
  guardTimer = setTimeout(() => {
    guardTimer = null
    if (drawnKey !== keyAtDraw) return
    guardUntil = 0
    for (const btn of buttons) btn.classList.remove('is-guarded')
    if (!busy) onUnlock()
  }, NEW_SCREEN_GUARD_MS)
}

function setIdleToast(el, isActor) {
  el.className = 'ch-toast is-idle'
  el.replaceChildren()
  el.append(ctx.el('span', 'ch-toast-idle', isActor ? 'Tap GOT IT as soon as someone guesses!' : 'Listen and shout out your guesses!'))
}

function renderUndoBanner(view) {
  if (!parts || !parts.undoSlot) return
  if (undoTimer !== null) {
    clearTimeout(undoTimer)
    undoTimer = null
  }
  const isActor = view.role === 'actor'
  if (!isActor || view.phase !== 'acting' || !view.undo || view.undo.showMs <= 0) {
    parts.undoSlot.hidden = true
    parts.undoSlot.replaceChildren()
    return
  }

  const undo = ctx.act('undo')
  parts.undoSlot.hidden = false
  parts.undoSlot.replaceChildren()

  const summary = ctx.el('span', 'ch-undo-word', `Counted: ${view.undo.word}`)
  const undoBtn = ctx.el('button', 'ch-btn-undo', 'Undo')
  undoBtn.type = 'button'
  undoBtn.setAttribute('aria-label', `Undo counted word ${view.undo.word}`)
  undoBtn.addEventListener('click', async () => {
    if (busy) return
    busy = true
    ctx.buzz(15)
    undoBtn.disabled = true
    undoBtn.textContent = 'Undoing…'
    const answer = await undo({})
    if (!answer.ok) {
      busy = false
      undoBtn.disabled = false
      undoBtn.textContent = 'Undo'
    }
  })
  parts.undoSlot.append(summary, undoBtn)

  const keyAtDraw = drawnKey
  undoTimer = setTimeout(() => {
    undoTimer = null
    if (drawnKey !== keyAtDraw || !parts || !parts.undoSlot) return
    parts.undoSlot.hidden = true
    parts.undoSlot.replaceChildren()
  }, Math.max(50, view.undo.showMs))
}

function renderRevealToast(view) {
  if (!parts || !parts.revealEl) return
  if (revealTimer !== null) {
    clearTimeout(revealTimer)
    revealTimer = null
  }
  const isActor = view.role === 'actor'
  renderUndoBanner(view)

  if (isActor && view.phase === 'acting' && view.undo && view.undo.showMs > 0) {
    setIdleToast(parts.revealEl, true)
    return
  }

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

function makePeekCard(view, autoOpen = false) {
  const card = view.card
  const isLittle = Boolean(view.little && card.picture)
  const cardId = `${view.turnNumber}:${card.index}:${card.word}`
  if (peekState.cardId !== cardId) {
    peekState = autoOpen
      ? { cardId, revealed: true, hideAt: nowMs() + PEEK_VISIBLE_MS, seenOnce: true }
      : { cardId, revealed: false, hideAt: 0, seenOnce: false }
  } else if (autoOpen && !peekState.revealed) {
    peekState = { cardId, revealed: true, hideAt: nowMs() + PEEK_VISIBLE_MS, seenOnce: true }
  } else if (peekState.revealed && nowMs() >= peekState.hideAt) {
    peekState = { ...peekState, revealed: false }
  }

  const frame = ctx.el('button', isLittle ? 'ch-card ch-card-btn is-little' : 'ch-card ch-card-btn')
  frame.type = 'button'
  frame.setAttribute('aria-live', 'polite')

  const meta = ctx.el('div', 'ch-card-meta')
  meta.append(ctx.el('span', 'ch-card-tag', isLittle ? 'Act out this picture!' : 'Act it out · No talking!'))
  meta.append(ctx.el('span', 'ch-card-num', `#${card.index}`))
  frame.append(meta)

  // Face-down cover (keeps secret hidden until tapped, and after 4 s auto-tuck).
  const cover = ctx.el('div', isLittle ? 'ch-card-cover is-little' : 'ch-card-cover')
  if (isLittle) {
    const coverArtWrap = ctx.el('div', 'ch-cover-art-wrap')
    const coverArt = ctx.art('tap-peek.svg', 'Tap to see your picture')
    coverArt.className = 'ch-cover-art'
    coverArtWrap.append(coverArt)
    cover.append(coverArtWrap)
  } else {
    const coverIcon = ctx.el('span', 'ch-cover-icon', '★')
    coverIcon.setAttribute('aria-hidden', 'true')
    cover.append(coverIcon)
  }
  const coverTitle = ctx.el('span', 'ch-cover-title', '')
  const coverSub = ctx.el('span', 'ch-cover-sub', 'Keep your screen hidden from everyone else.')
  cover.append(coverTitle, coverSub)

  // Face-up secret content (hidden via [hidden] whenever tucked).
  const content = ctx.el('div', 'ch-card-body')
  if (isLittle) {
    const artWrap = ctx.el('div', 'ch-card-art')
    const img = ctx.art(card.picture, card.word)
    img.className = 'ch-card-img'
    artWrap.append(img)
    content.append(artWrap)
  }
  const wordEl = ctx.el('h1', isLittle ? 'ch-word is-under-art' : 'ch-word', card.word)
  const hideCue = ctx.el('span', 'ch-hide-cue', 'Tap card to hide')
  content.append(wordEl, hideCue)

  frame.append(cover, content)

  const syncPeekDom = () => {
    if (peekTimer !== null) {
      clearTimeout(peekTimer)
      peekTimer = null
    }
    const open = peekState.cardId === cardId && peekState.revealed && nowMs() < peekState.hideAt
    if (!open && peekState.cardId === cardId) peekState.revealed = false
    cover.hidden = open
    content.hidden = !open
    frame.classList.toggle('is-tucked', !open)
    if (!open) {
      const prompt = !peekState.seenOnce
        ? (isLittle ? 'Your turn! Tap to see your picture' : 'Your turn! Tap to see your word')
        : (isLittle ? 'Tap to see your picture again' : 'Tap to see your word again')
      coverTitle.textContent = prompt
      frame.setAttribute('aria-label', prompt)
    } else {
      frame.setAttribute('aria-label', `Word: ${card.word}. Tap to hide`)
      const remaining = Math.max(50, peekState.hideAt - nowMs())
      peekTimer = setTimeout(() => {
        peekTimer = null
        if (peekState.cardId !== cardId) return
        peekState.revealed = false
        syncPeekDom()
      }, remaining)
    }
  }

  frame.addEventListener('click', () => {
    ctx.buzz(10)
    if (peekState.revealed) {
      peekState = { ...peekState, revealed: false, hideAt: 0 }
    } else {
      peekState = { cardId, revealed: true, hideAt: nowMs() + PEEK_VISIBLE_MS, seenOnce: true }
    }
    syncPeekDom()
  })

  syncPeekDom()
  return frame
}

function drawActorReady(view) {
  const wrap = ctx.el('div', 'ch-layout ch-actor')
  const top = ctx.el('div', 'ch-strip')
  const badge = ctx.el('span', 'ch-role-pill is-ready', 'Your turn · Get ready!')
  const clockEl = ctx.el('span', 'ch-clock-pill', `${secondsText(view.timeLeftMs)}s`)
  top.append(badge, clockEl)

  const card = makePeekCard(view)

  const foot = ctx.el('div', 'ch-actions')
  const previewBtn = ctx.el('button', 'ch-btn-got is-preview', 'Get ready to act…')
  previewBtn.type = 'button'
  previewBtn.disabled = true
  previewBtn.setAttribute('aria-label', 'Waiting for turn to start')
  foot.append(previewBtn)

  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, card, foot, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, clockEl, statusEl, revealEl: null }
}

function drawActorActing(view, keyAtDraw, shouldGuard, autoOpen) {
  const wrap = ctx.el('div', 'ch-layout ch-actor')
  const top = ctx.el('div', 'ch-strip')
  const scoreEl = ctx.el('span', 'ch-count-pill', `This turn: ${view.turnScore}`)
  const clockEl = ctx.el('span', 'ch-clock-pill', `${secondsText(view.clockLeftMs)}s`)
  clockEl.setAttribute('aria-label', 'Time remaining')
  top.append(scoreEl, clockEl)

  // 2-player Undo sits at the top, far away from GOT IT! at the bottom, and is >= 44 px tall.
  const undoSlot = ctx.el('div', 'ch-undo-bar')
  undoSlot.hidden = true

  const card = makePeekCard(view, autoOpen)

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

  // Secondary smaller pass button, clearly separated so blind taps hit GOT IT, not Pass.
  const passBtn = ctx.el('button', 'ch-btn-pass')
  passBtn.type = 'button'
  const passIcon = ctx.el('span', 'ch-pass-icon', '↪')
  passIcon.setAttribute('aria-hidden', 'true')
  const passText = ctx.el('span', 'ch-pass-label', view.passesLeft > 0 ? `Pass (${view.passesLeft} left)` : 'No passes left')
  passBtn.append(passIcon, passText)
  passBtn.disabled = view.passesLeft <= 0
  passBtn.setAttribute('aria-label', view.passesLeft > 0 ? `Pass this word, ${view.passesLeft} left` : 'No passes left')

  const isGuarded = () => nowMs() < guardUntil

  gotBtn.addEventListener('click', async () => {
    if (busy || isGuarded()) return
    busy = true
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
      gotBtn.disabled = isGuarded()
      passBtn.disabled = isGuarded() || view.passesLeft <= 0
      if (answer.code !== 'stale-stage') setStatus('Tap again to count it.', true)
    }
  })

  passBtn.addEventListener('click', async () => {
    if (busy || isGuarded() || passBtn.disabled) return
    busy = true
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
      gotBtn.disabled = isGuarded()
      passBtn.disabled = isGuarded() || view.passesLeft <= 0
      if (answer.code !== 'stale-stage') setStatus('Could not pass. Try again.', true)
    }
  })

  if (shouldGuard) {
    applyGuard([gotBtn, passBtn], keyAtDraw, () => {
      gotBtn.disabled = false
      passBtn.disabled = (parts?.latestPassesLeft ?? view.passesLeft) <= 0
    })
  } else {
    guardUntil = 0
  }

  actionsWrap.append(gotBtn, passBtn)
  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, undoSlot, card, revealEl, actionsWrap, statusEl)
  root.append(wrap)
  parts = { stageWrap: wrap, scoreEl, clockEl, undoSlot, revealEl, gotBtn, passBtn, passText, statusEl, latestPassesLeft: view.passesLeft }
}

function drawActorPick(view, keyAtDraw) {
  const wrap = ctx.el('div', 'ch-layout ch-pick')
  const top = ctx.el('div', 'ch-strip')
  const badge = ctx.el('span', 'ch-role-pill is-got')
  badge.append(ctx.el('span', 'ch-pill-text', `Got it: ${view.doneWord}`))
  const clockEl = ctx.el('span', 'ch-clock-pill is-paused', `${secondsText(view.clockLeftMs)}s paused`)
  top.append(badge, clockEl)

  const heading = ctx.el('h1', 'ch-pick-title', 'Who guessed first?')
  const guesserCount = (view.guessers || []).length
  const gridClass = guesserCount <= 4 ? 'ch-pick-grid is-spacious' : 'ch-pick-grid is-dense'
  const grid = ctx.el('div', gridClass)
  const pick = ctx.act('pick')
  const undo = ctx.act('undo')
  const allButtons = []

  const isGuarded = () => nowMs() < guardUntil

  const sendPick = async (choice, btn) => {
    if (busy || isGuarded()) return
    busy = true
    ctx.buzz(20)
    btn.classList.add('is-picked')
    for (const b of allButtons) b.disabled = true
    setStatus('Counting point…')
    const answer = await pick({ guesser: choice })
    if (!answer.ok) {
      busy = false
      btn.classList.remove('is-picked')
      for (const b of allButtons) b.disabled = isGuarded()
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

  const pickBar = ctx.el('div', 'ch-pick-bar')

  const everyoneBtn = ctx.el('button', 'ch-btn-everyone')
  everyoneBtn.type = 'button'
  everyoneBtn.setAttribute('aria-label', 'Everyone guessed it together')
  const star = ctx.el('span', 'ch-btn-icon', '★')
  star.setAttribute('aria-hidden', 'true')
  everyoneBtn.append(star, ctx.el('span', '', 'Everyone!'))
  everyoneBtn.addEventListener('click', () => sendPick('everyone', everyoneBtn))
  allButtons.push(everyoneBtn)

  const oopsBtn = ctx.el('button', 'ch-btn-oops', 'Oops, not yet')
  oopsBtn.type = 'button'
  oopsBtn.setAttribute('aria-label', 'Oops, not yet — go back to the same word')
  oopsBtn.addEventListener('click', async () => {
    if (busy || isGuarded()) return
    busy = true
    ctx.buzz(12)
    oopsBtn.classList.add('is-pressed')
    for (const b of allButtons) b.disabled = true
    setStatus('Back to your word…')
    const answer = await undo({})
    if (!answer.ok) {
      busy = false
      oopsBtn.classList.remove('is-pressed')
      for (const b of allButtons) b.disabled = isGuarded()
    }
  })
  allButtons.push(oopsBtn)

  pickBar.append(everyoneBtn, oopsBtn)

  // Always guard pick screen buttons for 600 ms so a double-tap on GOT IT cannot hit a guesser or Everyone.
  applyGuard(allButtons, keyAtDraw, () => {
    for (const b of allButtons) b.disabled = false
  })

  const statusEl = ctx.el('p', 'ch-status')
  statusEl.setAttribute('role', 'status')
  wrap.append(top, heading, grid, pickBar, statusEl)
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

  const nextActor = view.nextActorId ? findPlayer(view.players, view.nextActorId) : null
  const nextLine = nextActor ? `Next: ${ctx.name(nextActor)}` : 'Final results next!'
  const nextEl = ctx.el('p', 'ch-family-pill', `${nextLine} · Family: ${view.familyTotal}`)
  wrap.append(title, card, stat, nextEl)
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

function draw(view, keyAtDraw) {
  const sameTurn = view.turnNumber === lastTurnNumber
  const fromReadySameTurn = lastDrawnPhase === 'ready' && sameTurn
  const fromPickOrActingSameTurn = sameTurn && (lastDrawnPhase === 'acting' || lastDrawnPhase === 'pick')
  const shouldGuardActing = view.phase === 'acting' && !fromReadySameTurn && fromPickOrActingSameTurn
  // Next word opens by itself after the actor picked a guesser or passed (they are looking at the phone);
  // still starts covered on turn start (`ready`) and after a reload (`lastDrawnPhase === null`).
  const autoOpenActing = view.phase === 'acting' && fromPickOrActingSameTurn

  clearTimers()
  busy = false
  guardUntil = 0
  root.replaceChildren()

  if (view.role === 'actor') {
    if (view.phase === 'ready') drawActorReady(view)
    else if (view.phase === 'acting') drawActorActing(view, keyAtDraw, shouldGuardActing, autoOpenActing)
    else if (view.phase === 'pick') drawActorPick(view, keyAtDraw)
    else drawTurnReveal(view)
  } else if (view.phase === 'turn-reveal') {
    drawTurnReveal(view)
  } else {
    drawGuesser(view)
  }

  lastDrawnPhase = view.phase
  lastTurnNumber = view.turnNumber
}

function refresh(view) {
  syncClock(view)
  if (view.role === 'actor') {
    if (view.phase === 'acting') {
      if (parts.scoreEl) parts.scoreEl.textContent = `This turn: ${view.turnScore}`
      parts.latestPassesLeft = view.passesLeft
      if (parts.passBtn && !busy && nowMs() >= guardUntil) {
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
    lastDrawnPhase = null
    lastTurnNumber = null
    parts = null
    shownRevealSeq = 0
    guardUntil = 0
    busy = false
    peekState = { cardId: null, revealed: false, hideAt: 0, seenOnce: false }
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
      drawnKey = key
      draw(view, key)
    }
    refresh(view)
  },
  unmount() {
    clearTimers()
    root = null
    ctx = null
    parts = null
    drawnKey = null
    lastDrawnPhase = null
    lastTurnNumber = null
    clockSync = null
    guardUntil = 0
    peekState = { cardId: null, revealed: false, hideAt: 0, seenOnce: false }
  },
}
