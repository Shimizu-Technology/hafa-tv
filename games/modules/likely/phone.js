// Phone panel for Who's Most Likely To (`likely`).
// Draws anew only when `view.stageNumber` changes; updates in place on every view.

const PREFIX_RE = /^who['’]s most likely to\s+/i

let root = null
let ctx = null
let drawnStage = null
let state = null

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

function drawIntro(view) {
  const card = ctx.el('section', 'lk-hero')
  const icon = ctx.art('icon.svg', "Who's Most Likely To")
  icon.className = 'lk-hero-icon'
  card.append(
    icon,
    ctx.el('p', 'lk-eyebrow', "Who's most likely to…"),
    ctx.el('h1', 'lk-hero-title', 'Point your phone!'),
    ctx.el('p', 'lk-hero-sub', `${view.total} questions · Secret votes`),
    ctx.el('p', 'lk-status', 'Get ready — question 1 starts in a moment.'),
  )
  root.append(card)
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
    btn.setAttribute('aria-label', isSelf ? `Vote for ${displayName} (You)` : `Vote for ${displayName}`)
    btn.setAttribute('aria-pressed', 'false')

    const band = ctx.el('span', 'lk-card-band')
    band.setAttribute('aria-hidden', 'true')

    const badge = ctx.el('span', 'lk-card-check', '✓')
    badge.setAttribute('aria-hidden', 'true')

    const avatarWrap = ctx.el('span', 'lk-avatar-wrap')
    avatarWrap.append(makeAvatarImg(player))

    const nameEl = ctx.el('span', 'lk-card-name', displayName)
    btn.append(band, badge, avatarWrap, nameEl)

    if (isSelf) {
      btn.append(ctx.el('span', 'lk-self-tag', 'You'))
    }

    btn.addEventListener('click', () => {
      if (state.pending || state.locked) return
      state.pending = true
      state.pickedIndex = pickIndex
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
          return
        }
        state.pending = false
        state.pickedIndex = null
        for (const item of buttons) {
          item.btn.classList.remove('is-picked', 'is-dimmed')
          item.btn.setAttribute('aria-pressed', 'false')
          item.btn.disabled = false
        }
        status.classList.remove('is-locked')
        status.textContent = answer.code === 'stale-stage'
          ? 'Time is up — look at the TV!'
          : 'Tap again to send your vote.'
      })
    })

    grid.append(btn)
    buttons.push({ btn, candidateId, pickIndex, nameEl })
  })

  if (buttons.length >= 7) grid.classList.add('is-dense')

  root.append(header, status, grid)
  state.status = status
  state.buttons = buttons
}

function drawTally(view) {
  const { body } = splitQuestion(view.question)
  const card = ctx.el('section', 'lk-hero lk-tally-card')
  const crown = ctx.art('crown.svg', 'Crown')
  crown.className = 'lk-crown-rock'
  card.append(
    crown,
    ctx.el('p', 'lk-eyebrow', 'Votes are in!'),
    ctx.el('h1', 'lk-hero-title', 'Look at the TV!'),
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
      ctx.el('p', 'lk-eyebrow', 'No votes this round'),
      ctx.el('h1', 'lk-hero-title', 'Everyone stayed quiet!'),
      ctx.el('p', 'lk-hero-sub', 'Next question coming right up…'),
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

  wrap.append(
    ctx.el('p', 'lk-show-q', body),
    crown,
    ctx.el('p', 'lk-title-badge', view.title),
    ctx.el('h1', 'lk-show-head', headline),
    winnerRow,
    ctx.el('p', 'lk-show-sub', sub),
  )

  // Compact anonymous vote count strip (numbers only, never who voted for whom).
  const sorted = [...counts].sort((a, b) => b.count - a.count)
  const tallyList = ctx.el('div', 'lk-tally-pills')
  tallyList.setAttribute('aria-label', 'Vote totals')
  for (const item of sorted) {
    const p = findPlayer(view.players, item.id)
    if (!p) continue
    const pill = ctx.el('span', winners.includes(item.id) ? 'lk-tally-pill is-winner' : 'lk-tally-pill')
    pill.append(
      ctx.el('span', 'lk-tally-pill-name', ctx.name(p)),
      ctx.el('span', 'lk-tally-pill-num', String(item.count)),
    )
    tallyList.append(pill)
  }
  wrap.append(tallyList)
  root.append(wrap)
}

function drawWrap() {
  const card = ctx.el('section', 'lk-hero')
  const crown = ctx.art('crown.svg', 'Final titles')
  crown.className = 'lk-crown-rock'
  card.append(
    crown,
    ctx.el('h1', 'lk-hero-title', 'Counting up your titles…'),
    ctx.el('p', 'lk-hero-sub', 'Look at the TV for the final awards!'),
  )
  root.append(card)
}

function draw(view) {
  state = {
    stage: view.stageNumber,
    phase: view.phase,
    pending: false,
    locked: Boolean(view.voted),
    pickedIndex: null,
    status: null,
    buttons: [],
  }
  root.replaceChildren()
  if (view.phase === 'intro') drawIntro(view)
  else if (view.phase === 'prompt') drawPrompt(view)
  else if (view.phase === 'vote') drawVote(view)
  else if (view.phase === 'tally') drawTally(view)
  else if (view.phase === 'show') drawShow(view)
  else drawWrap()
}

function refresh(view) {
  if (view.phase !== 'vote' || !state) return

  // Keep player display names synced if someone changes their name.
  for (const item of state.buttons) {
    const player = findPlayer(view.players, item.candidateId)
    if (player) item.nameEl.textContent = ctx.name(player)
  }

  if (view.voted) {
    state.locked = true
    state.pending = false
    for (const item of state.buttons) {
      item.btn.disabled = true
      if (state.pickedIndex !== null) {
        const picked = item.pickIndex === state.pickedIndex
        item.btn.classList.toggle('is-picked', picked)
        item.btn.classList.toggle('is-dimmed', !picked)
        item.btn.setAttribute('aria-pressed', picked ? 'true' : 'false')
      } else {
        item.btn.classList.add('is-dimmed')
      }
    }
    state.status.classList.remove('is-urgent')
    state.status.classList.add('is-locked')
    state.status.textContent = `Vote locked in! (${view.votedCount} of ${view.voterCount} voted)`
    return
  }

  if (state.pending) return

  const urgent = typeof view.timeLeftMs === 'number' && view.timeLeftMs <= 5_000
  state.status.classList.toggle('is-urgent', urgent)
  state.status.classList.remove('is-locked')
  state.status.textContent = urgent
    ? 'Hurry — tap someone now!'
    : `Tap who fits best · ${view.votedCount} of ${view.voterCount} voted`
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
    state = null
  },
  update(view) {
    if (view.stageNumber !== drawnStage || !state || state.phase !== view.phase) {
      draw(view)
      drawnStage = view.stageNumber
    }
    refresh(view)
  },
  unmount() {
    root = null
    ctx = null
    drawnStage = null
    state = null
  },
}
