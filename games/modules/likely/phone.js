// Phone panel for Who's Most Likely To (`likely`).
// Draws anew only when `view.stageNumber` changes; updates in place on every view.

const PREFIX_RE = /^who['’]s most likely to\s+/i
const HURRY_MS = 5_000
const FADE_MS = 2_000

let root = null
let ctx = null
let drawnStage = null
let state = null
let hurryTimer = null
let fadeTimer = null
let scrollCleanup = null

function clearTimers() {
  if (hurryTimer !== null) {
    clearTimeout(hurryTimer)
    hurryTimer = null
  }
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
  if (scrollCleanup) {
    scrollCleanup()
    scrollCleanup = null
  }
}

function splitQuestion(text) {
  if (typeof text !== 'string') return { lead: "Who's most likely to…", body: '' }
  const match = PREFIX_RE.exec(text)
  if (!match) return { lead: "Who's most likely to…", body: text }
  const rest = text.slice(match[0].length)
  return {
    lead: "Who's most likely to…",
    body: rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : text,
  }
}

function findPlayer(players, id) {
  return players.find(p => p.id === id) || null
}

function slotIndex(players, id) {
  const idx = players.findIndex(p => p.id === id)
  return idx >= 0 ? idx % 8 : 0
}

function makeAvatarImg(player) {
  const img = ctx.art(player.avatar, ctx.name(player))
  img.className = 'lk-avatar'
  return img
}

function voteLabel(n) {
  return n === 1 ? '1 vote' : `${n} votes`
}

function introSubtitle(view) {
  const secretOk = Array.isArray(view.players) && view.players.length >= 5
  return secretOk
    ? `${view.total} questions · Votes stay secret`
    : `${view.total} questions · Tap who fits best`
}

function drawIntro(view) {
  const card = ctx.el('section', 'lk-hero')
  const icon = ctx.art('icon.svg', "Who's Most Likely To")
  icon.className = 'lk-hero-icon'
  const sub = ctx.el('p', 'lk-hero-sub', introSubtitle(view))
  card.append(
    icon,
    ctx.el('p', 'lk-eyebrow', "Who's most likely to…"),
    ctx.el('h1', 'lk-hero-title', 'Tap who!'),
    sub,
    ctx.el('p', 'lk-status', 'Get ready — question 1 starts in a moment.'),
  )
  root.append(card)
  state.introSub = sub
}

function drawPrompt(view) {
  const { lead, body } = splitQuestion(view.question)
  const card = ctx.el('section', 'lk-prompt-card')
  card.append(
    ctx.el('p', 'lk-eyebrow', lead),
    ctx.el('h1', 'lk-question-big', body),
    ctx.el('p', 'lk-prompt-hint', 'Voting opens in a moment…'),
  )
  root.append(card)
}

function watchScrollCue(cue) {
  const scroller = root && root.closest ? root.closest('.panel-slot') : null
  if (!scroller) return
  const check = () => {
    const more = scroller.scrollHeight > scroller.clientHeight + 4 &&
      scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 6
    cue.hidden = !more
  }
  scroller.addEventListener('scroll', check, { passive: true })
  window.addEventListener('resize', check)
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(check) : null
  check()
  scrollCleanup = () => {
    scroller.removeEventListener('scroll', check)
    window.removeEventListener('resize', check)
    if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
  }
}

function drawVote(view) {
  const { lead, body } = splitQuestion(view.question)
  const header = ctx.el('header', 'lk-vote-head')
  header.append(
    ctx.el('p', 'lk-eyebrow', lead),
    ctx.el('h1', 'lk-question', body),
  )

  const status = ctx.el('p', 'lk-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')

  const grid = ctx.el('div', 'lk-grid')
  grid.setAttribute('role', 'group')
  grid.setAttribute('aria-label', 'Choose a player')

  const sendVote = ctx.act('vote')
  const buttons = []

  view.candidates.forEach((candidateId, pickIndex) => {
    if (candidateId === null) return
    const player = findPlayer(view.players, candidateId)
    if (!player) return

    const slot = slotIndex(view.players, candidateId)
    const isSelf = candidateId === view.you.id
    const displayName = ctx.name(player)

    const btn = ctx.el('button', `lk-card lk-slot-${slot}`)
    btn.type = 'button'
    btn.dataset.pick = String(pickIndex)
    btn.setAttribute('aria-label', isSelf ? `Vote for ${displayName} (You)` : `Vote for ${displayName}`)
    btn.setAttribute('aria-pressed', 'false')

    const band = ctx.el('span', 'lk-card-band')
    band.setAttribute('aria-hidden', 'true')

    const badge = ctx.el('span', 'lk-card-check', '✓')
    badge.setAttribute('aria-hidden', 'true')

    const avatarWrap = ctx.el('span', 'lk-avatar-wrap')
    avatarWrap.append(makeAvatarImg(player))

    const labelWrap = ctx.el('span', 'lk-card-label')
    const nameEl = ctx.el('span', 'lk-card-name', displayName)
    labelWrap.append(nameEl)
    if (isSelf) {
      labelWrap.append(ctx.el('span', 'lk-self-tag', 'You'))
    }

    btn.append(band, badge, avatarWrap, labelWrap)

    btn.addEventListener('click', () => {
      if (!state || state.pending || state.locked) return
      state.pending = true
      state.choiceLeft = false
      state.faded = false
      state.pickedIndex = pickIndex
      if (hurryTimer !== null) {
        clearTimeout(hurryTimer)
        hurryTimer = null
      }
      if (fadeTimer !== null) {
        clearTimeout(fadeTimer)
        fadeTimer = null
      }
      ctx.buzz(18)

      // Immediate feedback within <100 ms before the server answers.
      for (const item of buttons) {
        const picked = item.pickIndex === pickIndex
        item.btn.classList.toggle('is-picked', picked)
        item.btn.classList.toggle('is-dimmed', !picked)
        item.btn.setAttribute('aria-pressed', picked ? 'true' : 'false')
        item.btn.disabled = true
      }
      status.classList.remove('is-urgent')
      status.classList.add('is-locked')
      status.textContent = 'Locked in! Waiting for others…'

      sendVote({ pick: pickIndex }).then(answer => {
        if (!state || state.stage !== view.stageNumber) return
        if (answer.ok) {
          state.locked = true
          state.pending = false
          scheduleFade()
          return
        }
        state.pending = false
        state.pickedIndex = null
        state.faded = false
        if (fadeTimer !== null) {
          clearTimeout(fadeTimer)
          fadeTimer = null
        }
        for (const item of buttons) {
          item.btn.classList.remove('is-picked', 'is-dimmed')
          item.btn.setAttribute('aria-pressed', 'false')
          item.btn.disabled = false
        }
        status.classList.remove('is-locked')
        status.textContent = answer.code === 'stale-stage'
          ? (ctx.far ? 'Time is up!' : 'Time is up — look at the TV!')
          : 'Tap again to send your vote.'
      })
    })

    grid.append(btn)
    buttons.push({ btn, candidateId, pickIndex, nameEl })
  })

  if (buttons.length >= 5) grid.classList.add('is-compact')
  if (buttons.length >= 7) grid.classList.add('is-dense')

  const cue = ctx.el('div', 'lk-scroll-cue', 'More players below ↓')
  cue.setAttribute('aria-hidden', 'true')
  cue.hidden = true

  root.append(header, status, grid, cue)
  state.status = status
  state.buttons = buttons
  watchScrollCue(cue)
}

function drawTally(view) {
  const { body } = splitQuestion(view.question)
  const card = ctx.el('section', 'lk-hero lk-tally-card')
  const crown = ctx.art('crown.svg', 'Crown')
  crown.className = 'lk-crown-rock'
  card.append(
    crown,
    ctx.el('p', 'lk-eyebrow', 'Votes are in!'),
    ctx.el('h1', 'lk-hero-title', ctx.far ? 'Counting them…' : 'Look at the TV!'),
    ctx.el('p', 'lk-hero-sub', body),
  )
  root.append(card)
}

function drawShow(view) {
  const winners = Array.isArray(view.winners) ? view.winners : []
  const counts = Array.isArray(view.counts) ? view.counts : []
  const iWon = winners.includes(view.you.id)
  const { body } = splitQuestion(view.question)
  const wrap = ctx.el('section', iWon ? 'lk-show is-mine' : 'lk-show')

  if (winners.length === 0) {
    wrap.append(
      ctx.el('p', 'lk-show-q', body),
      ctx.el('p', 'lk-eyebrow', view.hadVotes ? 'Moving on' : 'No votes this round'),
      ctx.el('h1', 'lk-hero-title', view.hadVotes ? 'Next question coming up!' : 'Everyone stayed quiet!'),
      ctx.el('p', 'lk-hero-sub', view.hadVotes ? 'Someone left mid-reveal — on to the next one.' : 'Next question coming right up…'),
    )
    root.append(wrap)
    return
  }

  const topCount = counts.reduce((max, item) => Math.max(max, item.count), 0)
  const crown = ctx.art('crown.svg', 'Winner crown')
  crown.className = 'lk-show-crown'

  const winnerRow = ctx.el('div', 'lk-winner-avatars')
  const winnerNames = []
  for (const id of winners) {
    const p = findPlayer(view.players, id)
    if (!p) continue
    winnerNames.push(ctx.name(p))
    const chip = ctx.el('div', `lk-winner-chip lk-slot-${slotIndex(view.players, id)}`)
    chip.append(makeAvatarImg(p), ctx.el('span', 'lk-winner-name', ctx.name(p)))
    winnerRow.append(chip)
  }

  const headline = iWon
    ? (winners.length > 1 ? 'You share the crown!' : 'You got the crown!')
    : (winners.length > 1 ? 'It’s a tie!' : `${winnerNames[0] || 'Winner'} got the crown!`)

  const sub = winners.length > 1
    ? `${voteLabel(topCount)} each`
    : voteLabel(topCount)

  const lead = ctx.el('div', 'lk-show-lead')
  lead.append(
    crown,
    ctx.el('p', 'lk-title-badge', view.title),
    ctx.el('h1', 'lk-show-head', headline),
  )

  const detail = ctx.el('div', 'lk-show-detail')
  detail.append(winnerRow, ctx.el('p', 'lk-show-sub', sub))

  // Keep seat order and omit zeros so nobody is ranked or singled out with a "0".
  const nonZero = counts.filter(item => item.count > 0)
  if (nonZero.length > 0) {
    const tallyList = ctx.el('div', 'lk-tally-pills')
    tallyList.setAttribute('aria-label', 'Vote totals')
    for (const item of nonZero) {
      const p = findPlayer(view.players, item.id)
      if (!p) continue
      const pill = ctx.el('span', winners.includes(item.id) ? 'lk-tally-pill is-winner' : 'lk-tally-pill')
      pill.append(
        ctx.el('span', 'lk-tally-pill-name', ctx.name(p)),
        ctx.el('span', 'lk-tally-pill-num', String(item.count)),
      )
      tallyList.append(pill)
    }
    detail.append(tallyList)
  }

  const bodyWrap = ctx.el('div', 'lk-show-body')
  bodyWrap.append(lead, detail)

  wrap.append(ctx.el('p', 'lk-show-q', body), bodyWrap)
  const cue = ctx.el('div', 'lk-scroll-cue', 'More below ↓')
  cue.setAttribute('aria-hidden', 'true')
  cue.hidden = true
  root.append(wrap, cue)
  watchScrollCue(cue)
}

function fadePickedCard() {
  if (!state || state.phase !== 'vote' || !state.locked) return
  state.faded = true
  for (const item of state.buttons) {
    item.btn.classList.remove('is-picked')
    item.btn.classList.add('is-dimmed')
    item.btn.setAttribute('aria-pressed', 'false')
  }
}

function scheduleFade() {
  if (fadeTimer !== null || (state && state.faded)) return
  fadeTimer = setTimeout(() => {
    fadeTimer = null
    fadePickedCard()
  }, FADE_MS)
}

function draw(view) {
  const prev = state
  const choiceLeft = Boolean(
    prev &&
    prev.phase === 'vote' &&
    view.phase === 'vote' &&
    prev.round === view.round &&
    (prev.locked || prev.pending) &&
    !view.voted,
  )
  clearTimers()
  state = {
    stage: view.stageNumber,
    phase: view.phase,
    round: view.round ?? null,
    winnersKey: Array.isArray(view.winners) ? view.winners.join(',') : '',
    pending: false,
    locked: Boolean(view.voted),
    faded: false,
    choiceLeft,
    pickedIndex: null,
    status: null,
    introSub: null,
    buttons: [],
  }
  root.replaceChildren()
  if (view.phase === 'intro') drawIntro(view)
  else if (view.phase === 'prompt') drawPrompt(view)
  else if (view.phase === 'vote') drawVote(view)
  else if (view.phase === 'tally') drawTally(view)
  else drawShow(view)
}

function applyHurryNow() {
  if (!state || state.phase !== 'vote' || state.locked || state.pending || !state.status) return
  state.status.classList.add('is-urgent')
  state.status.classList.remove('is-locked')
  state.status.textContent = 'Hurry — tap someone now!'
}

function scheduleHurry(timeLeftMs) {
  if (hurryTimer !== null) {
    clearTimeout(hurryTimer)
    hurryTimer = null
  }
  if (typeof timeLeftMs !== 'number' || !Number.isFinite(timeLeftMs)) return
  if (timeLeftMs <= HURRY_MS) {
    applyHurryNow()
    return
  }
  hurryTimer = setTimeout(() => {
    hurryTimer = null
    applyHurryNow()
  }, timeLeftMs - HURRY_MS)
}

function refresh(view) {
  if (!state) return
  if (view.phase === 'intro' && state.introSub) {
    state.introSub.textContent = introSubtitle(view)
    return
  }
  if (view.phase !== 'vote') return

  // Keep player display names synced if someone changes their name.
  for (const item of state.buttons) {
    const player = findPlayer(view.players, item.candidateId)
    if (player) item.nameEl.textContent = ctx.name(player)
  }

  if (view.voted) {
    state.locked = true
    state.pending = false
    if (hurryTimer !== null) {
      clearTimeout(hurryTimer)
      hurryTimer = null
    }
    for (const item of state.buttons) {
      item.btn.disabled = true
      if (state.pickedIndex !== null && !state.faded) {
        const picked = item.pickIndex === state.pickedIndex
        item.btn.classList.toggle('is-picked', picked)
        item.btn.classList.toggle('is-dimmed', !picked)
        item.btn.setAttribute('aria-pressed', picked ? 'true' : 'false')
      } else {
        item.btn.classList.remove('is-picked')
        item.btn.classList.add('is-dimmed')
        item.btn.setAttribute('aria-pressed', 'false')
      }
    }
    if (state.pickedIndex !== null && !state.faded) scheduleFade()
    state.status.classList.remove('is-urgent')
    state.status.classList.add('is-locked')
    state.status.textContent = `Vote locked in! (${view.votedCount} of ${view.voterCount} voted)`
    return
  }

  if (state.pending) return

  const urgent = typeof view.timeLeftMs === 'number' && view.timeLeftMs <= HURRY_MS
  state.status.classList.toggle('is-urgent', urgent)
  state.status.classList.remove('is-locked')
  if (urgent) {
    state.status.textContent = state.choiceLeft
      ? 'They left — hurry, pick again!'
      : 'Hurry — tap someone now!'
  } else {
    state.status.textContent = state.choiceLeft
      ? 'They left, pick again'
      : `Tap who fits best · ${view.votedCount} of ${view.voterCount} voted`
  }
  scheduleHurry(view.timeLeftMs)
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
    state = null
    clearTimers()
  },
  update(view) {
    const winnersKey = Array.isArray(view.winners) ? view.winners.join(',') : ''
    if (
      view.stageNumber !== drawnStage ||
      !state ||
      state.phase !== view.phase ||
      (view.phase === 'show' && state.winnersKey !== winnersKey)
    ) {
      draw(view)
      drawnStage = view.stageNumber
    }
    refresh(view)
  },
  unmount() {
    clearTimers()
    root = null
    ctx = null
    drawnStage = null
    state = null
  },
}
