// The phone's part of Fake Answer. A screen is drawn once, and after that only what changes is touched:
// drawing it again would lose what somebody is typing.

const LAST_CHANCE_MS = 1500 // What's in the box is sent by itself this long before the time is up.

let root, ctx, drawn, refresh, timer, ticker, endsAt, look

function button(text, className, onPress) {
  const btn = ctx.el('button', className, text)
  btn.type = 'button'
  btn.addEventListener('click', onPress)
  return btn
}

// `update` draws what changes on this screen, and the function that comes back does it again after a tap.
// An answer can take so long that the next screen is there: then there is nothing left to draw.
function screen(view, update) {
  let latest = view
  refresh = next => { latest = next; update(next) }
  const mine = refresh
  return () => { if (refresh === mine) update(latest) }
}

const add = (to, ...parts) => { to.append(...parts.filter(Boolean)); return to }
const find = (view, id) => view.players.find(player => player.id === id)
const times = (view, n) => (view.double ? 2 * n : n)
const people = n => (n === 1 ? '1 person' : `${n} people`)

function question(view, answer) {
  const [before, after] = view.question.split('___')
  const gap = ctx.el('span', answer ? 'fake-slip' : 'fake-gap', answer ?? '')
  if (!answer) {
    gap.setAttribute('role', 'img')
    gap.setAttribute('aria-label', 'blank')
  }
  return add(ctx.el('h1', 'fake-question'), before, gap, after)
}

// Said out loud by VoiceOver as well.
function note() {
  const line = ctx.el('p', 'fake-note')
  line.setAttribute('role', 'status')
  return line
}
function say(line, text, isBad = false) {
  if (line.textContent !== text) line.textContent = text
  line.classList.toggle('is-bad', isBad)
}

// The last ten seconds, in the place of the line that says what to do, or behind it.
function lastSeconds(line, words, stays = false) {
  clearTimeout(ticker)
  const tick = () => {
    const left = Math.ceil((endsAt - Date.now()) / 1000)
    line.textContent = left > 10 ? words : left <= 0 ? 'Time’s up!' : stays ? `${words}: ${left}` : `Hurry! ${left}`
    line.classList.toggle('is-late', left <= 10)
    if (left > 0) ticker = setTimeout(tick, 100)
  }
  tick()
}

function waitingRow() {
  const row = ctx.el('div', 'fake-waiting')
  let shown = ''
  return {
    row,
    update(view, isDone) {
      const others = view.waiting.filter(id => id !== view.you.id)
      const key = isDone ? others.join() : 'not yet'
      if (key === shown) return
      shown = key
      row.replaceChildren()
      if (!isDone || others.length === 0) return
      add(row, ctx.el('span', '', 'Waiting for'), ...others.map(id => {
        const player = find(view, id)
        return player && ctx.art(player.avatar, ctx.name(player))
      }))
    },
  }
}

// ---- Write

// Keyboards add signs that nobody sees, and the room refuses them.
const typed = input => input.value.replace(/[\u200B-\u200F\u2060-\u206F\uFE00-\uFE0F\uFEFF]/gu, '').trim()

function drawWrite(view) {
  const write = ctx.act('write') // Taken now, so a late press can't land in the next question.
  const idea = ctx.act('idea')
  const line = note()
  const waiting = waitingRow()

  const form = ctx.el('form', 'fake-form')
  const input = ctx.el('input', 'fake-input')
  input.maxLength = 60 // The room counts 30 letters. Some take two places here.
  input.placeholder = 'Your fake answer'
  input.autocomplete = 'off'
  input.enterKeyHint = 'send'
  input.setAttribute('aria-label', 'Your fake answer')
  const left = ctx.el('span', 'fake-left')
  left.setAttribute('aria-hidden', 'true')
  const send = ctx.el('button', 'btn btn-primary fake-send', 'Send')
  send.type = 'submit'
  // One idea for each question, and it never takes the place of what somebody typed.
  let asking = false
  let hadIdea = false
  const give = button('Give me one', 'btn btn-secondary fake-give', async () => {
    ctx.buzz()
    asking = true
    count()
    say(line, 'Looking for one…')
    const answer = await idea({})
    asking = false
    if (answer.ok) {
      hadIdea = true
      give.textContent = 'Show it again'
    }
    const isFree = typed(input) === ''
    if (answer.ok && isFree && !form.hidden) input.value = answer.reply.idea
    count()
    if (form.hidden || sending) return
    if (!answer.ok) say(line, 'That didn’t work. Try again.', true)
    else if (isFree) say(line, 'That’s your one idea for this question. Change it, or send it.')
    else say(line, `Your one idea for this question: “${answer.reply.idea}”. What you typed is still here.`)
  })
  add(form, add(ctx.el('div', 'fake-box'), input, left), add(ctx.el('div', 'fake-buttons'), give, send))

  const sent = ctx.el('div', 'fake-sent')
  const slip = ctx.el('p', 'fake-slip is-big')
  let changing = false
  let sending = false
  const change = button('Change it', 'btn btn-secondary', () => {
    changing = true
    again()
    input.focus()
    input.select()
  })
  add(sent, ctx.el('p', 'fake-label', 'Your fake answer'), slip, change)

  function count() {
    const n = [...typed(input)].length
    left.textContent = n > 15 ? String(30 - n) : ''
    left.classList.toggle('is-bad', n > 30)
    send.disabled = sending || n === 0 || n > 30
    give.disabled = asking || (hadIdea && n > 0)
  }
  input.addEventListener('input', () => { count(); say(line, '') })

  async function submit() {
    const text = typed(input)
    if (sending || text === '' || [...text].length > 30) return
    ctx.buzz()
    sending = true
    count()
    say(line, 'Sending…')
    const answer = await write({ text })
    sending = false
    count()
    if (answer.ok && !answer.reply.close) {
      changing = false
      input.blur()
      return again()
    }
    if (answer.ok) {
      if (typed(input) === text) input.value = ''
      count()
      say(line, 'Too close to the real one! Try another.', true)
      form.classList.remove('is-shaking')
      void form.offsetWidth
      form.classList.add('is-shaking')
      ctx.buzz(60)
    } else if (answer.code === 'bad-fields') say(line, 'Use letters or numbers.', true)
    else if (answer.code !== 'stale-stage') say(line, 'That didn’t work. Try again.', true)
  }
  form.addEventListener('submit', event => { event.preventDefault(); submit() })

  const goal = ctx.el('p', 'fake-label')
  add(root, view.double && ctx.el('p', 'fake-double', 'Last question: double points!'),
    question(view), goal, form, sent, line, waiting.row)
  count()

  const again = screen(view, next => {
    const isDone = next.mine !== null && !changing
    form.hidden = isDone
    sent.hidden = !isDone
    goal.hidden = isDone
    lastSeconds(goal, 'Make up one that sounds real')
    if (isDone) {
      slip.textContent = next.mine
      say(line, next.waiting.length > 0 ? '' : 'Here we go!')
    }
    waiting.update(next, isDone)
    clearTimeout(timer)
    // Somebody who opens "Change it" later than that has an answer in already, and gets to type.
    const left = endsAt - Date.now() - LAST_CHANCE_MS
    if (left <= 0 && next.mine !== null) return
    timer = setTimeout(() => { if (!form.hidden && typed(input) !== '') submit() }, Math.max(0, left))
  })
}

// A little player taps one of three.
function drawPick(view) {
  const pick = ctx.act('pick')
  const line = note()
  const waiting = waitingRow()
  const slips = view.ready.map((text, n) => button('', 'fake-card', async () => {
    ctx.buzz()
    mark(n)
    say(line, '')
    const answer = await pick({ n })
    if (!answer.ok && answer.code !== 'stale-stage') {
      mark(-1)
      say(line, 'That didn’t work. Try again.', true)
    }
  }))
  const tags = slips.map((slip, n) => {
    const tag = ctx.el('span', 'fake-tag')
    add(slip, ctx.el('span', 'fake-text', view.ready[n]), tag)
    return tag
  })
  const mark = n => slips.forEach((slip, i) => {
    tags[i].textContent = i === n ? '✓' : ''
    slip.classList.toggle('is-picked', i === n)
    slip.setAttribute('aria-pressed', String(i === n))
  })
  const goal = ctx.el('p', 'fake-label')
  add(root, view.double && ctx.el('p', 'fake-double', 'Last question: double points!'),
    question(view), goal,
    add(ctx.el('div', 'fake-cards'), ...slips), line, waiting.row)
  screen(view, next => {
    if (next.mine !== null) mark(next.ready.indexOf(next.mine))
    lastSeconds(goal, next.mine === null ? 'Tap one to fool the others!' : 'Good choice!')
    waiting.update(next, next.mine !== null)
  })
}

// ---- Choose

const GONE = 'That answer was taken away. Pick another one!'

function drawChoose(view) {
  const choose = ctx.act('choose')
  const hide = ctx.act('hide')
  const line = note()
  const waiting = waitingRow()
  let hiding = false
  let tapped = null
  let cards = view.cards
  let choice = view.choice

  const slips = view.cards.map((_, n) => {
    const text = ctx.el('span', 'fake-text')
    const tag = ctx.el('span', 'fake-tag')
    const slip = button('', 'fake-card', async () => {
      const { text: words, hidden } = cards[n]
      if (hidden) return
      ctx.buzz()
      if (hiding) {
        if (!await ctx.ask(`Take “${words}” away?`, 'Take it away', 'It goes off every screen. Votes for it can be cast again.')) return
        hiding = false
        const done = await hide({ card: n })
        if (!done.ok && done.code !== 'stale-stage' && !cards[n].hidden) say(line, 'That didn’t work. Try again.', true)
        return again()
      }
      tapped = n
      say(line, '')
      again()
      const answer = await choose({ card: n })
      if (tapped === n) tapped = null
      if (!answer.ok && answer.code !== 'stale-stage') say(line, cards[n].hidden ? GONE : 'That didn’t work. Try again.', true)
      again()
    })
    // The TV has the same numbers, so somebody can say "tap number 4".
    return { slip: add(slip, ctx.el('span', 'fake-number', String(n + 1)), text, tag), text, tag }
  })
  const title = ctx.el('p', 'fake-label')
  const bin = button('', 'chip-btn fake-bin', () => { hiding = !hiding; again() })
  // At the lower edge as long as there are answers below it. It says how many, and brings them up.
  const more = button('', 'fake-down', () => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    waiting.row.scrollIntoView({ block: 'end', behavior: calm ? 'auto' : 'smooth' })
  })
  const foot = add(ctx.el('div', 'fake-foot'), line, more)
  look = () => {
    const edge = foot.getBoundingClientRect().top
    const below = slips.filter(({ slip }) => {
      const { top, bottom } = slip.getBoundingClientRect()
      return (top + bottom) / 2 > edge
    }).length
    more.hidden = below === 0
    if (below > 0) more.textContent = `↓ ${below} more`
  }

  add(root, question(view), title, add(ctx.el('div', 'fake-cards'), ...slips.map(({ slip }) => slip)), foot, waiting.row, bin)

  const again = screen(view, next => {
    cards = next.cards
    // The crown can move on to somebody else while this is open.
    if (!next.you.isHost) hiding = false
    if (tapped === null && next.choice === null && choice !== null && cards[choice].hidden) {
      ctx.buzz(60)
      say(line, GONE, true)
    }
    choice = tapped ?? next.choice
    lastSeconds(title, hiding ? 'Tap the one to take away' : 'Which one is real?', hiding)
    root.classList.toggle('is-hiding', hiding)
    slips.forEach(({ slip, text, tag }, n) => {
      const { text: words, hidden } = next.cards[n]
      const isOwn = next.own === n
      text.textContent = hidden ? 'Taken away' : words
      tag.textContent = hidden ? '' : isOwn ? 'Yours' : choice === n ? '✓' : ''
      slip.disabled = Boolean(hidden) || (isOwn && !hiding)
      slip.classList.toggle('is-hidden', Boolean(hidden))
      slip.classList.toggle('is-own', isOwn)
      slip.classList.toggle('is-picked', choice === n)
      slip.setAttribute('aria-pressed', String(choice === n))
    })
    bin.hidden = !next.you.isHost
    bin.textContent = hiding ? 'Never mind' : 'Take one away'
    waiting.update(next, next.choice !== null)
    look()
  })
}

// ---- Show

function big(view, { art, title, more, points, look = '' }) {
  const card = ctx.el('div', `fake-news ${look}`)
  add(card, art, ctx.el('h1', 'fake-title', title), more && ctx.el('p', 'fake-more', more),
    points > 0 && ctx.el('p', 'fake-points', `+${points}`))
  return card
}

function drawShow(view) {
  const { beat, text, fell, gone = 0, by = [], ours, mine, gain, counts } = view.step
  const all = fell.length + gone // The ones who have left still count.
  const me = view.you.id
  const fooled = fell.includes(me)
  const face = id => { const player = find(view, id); return player && ctx.art(player.avatar) }
  let news
  if (beat === 'fell') {
    news = mine ? { art: face(me), title: `${people(all)} chose yours!`, more: 'Keep a straight face…', look: 'is-good' }
      : fooled ? { title: 'You chose this one…', more: text }
      : { art: face(me), title: ctx.far ? 'Who fell for it?' : 'Look at the TV!' }
  } else if (beat === 'writer') {
    const writer = by.map(id => find(view, id)).filter(Boolean)
    news = mine && all > 0 ? { art: face(me), title: `You fooled ${people(all)}!`, points: times(view, all), look: 'is-good' }
      : mine ? { art: face(me), title: 'Nobody fell for yours', more: 'Next time!' }
      : fooled ? { art: writer[0] && face(writer[0].id), title: ours ? 'We fooled you!' : writer[0] ? `${writer.map(ctx.name).join(' and ')} fooled you!` : 'It was a fake!', more: text, look: 'is-bad' }
      : { art: face(me), title: ctx.far ? 'Who fell for it?' : 'Look at the TV!' }
  } else if (beat === 'drum') {
    news = { title: 'And the real answer is…' }
  } else {
    news = !counts ? { title: text, more: 'No points for this one.' }
      : fooled ? { art: face(me), title: 'You found it!', more: text, points: gain, look: 'is-good' }
      : { title: `It was ${text}`, more: gain > 0 ? 'But you fooled people!' : 'Next time!', points: gain }
  }
  if (beat === 'real' || news.look) ctx.buzz(beat === 'real' ? 30 : 60)
  add(root, big(view, news))
  if (view.canHide !== undefined) {
    const hide = ctx.act('hide')
    const card = view.canHide
    add(root, button('Take this answer away', 'chip-btn fake-bin', async () => {
      if (await ctx.ask(`Take “${text}” away?`, 'Take it away', 'It goes off every screen and gets no points.')) hide({ card })
    }))
  }
  refresh = () => {}
}

function drawBoard(view) {
  const place = 1 + view.players.filter(player => player.score > view.you.score).length
  const level = view.players.filter(player => player.score === view.you.score).length > 1
  add(root, big(view, {
    art: ctx.art(view.you.avatar),
    title: place === 1 ? (level ? 'You’re level in first place!' : 'You’re ahead!') : `You’re number ${place}`,
    more: view.nextDouble ? 'The last question counts double. Anybody can win!' : 'Next question coming up.',
    points: view.gain,
  }))
  refresh = () => {}
}

const onMove = () => look?.()

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawn = null
    look = null
    addEventListener('scroll', onMove, { capture: true, passive: true }) // Whatever it is that scrolls.
    addEventListener('resize', onMove)
  },
  update(view) {
    endsAt = Date.now() + view.timeLeftMs
    const key = JSON.stringify([view.stageNumber, view.phase, view.step, view.canHide])
    if (key !== drawn) {
      drawn = key
      clearTimeout(timer)
      clearTimeout(ticker)
      look = null
      root.classList.remove('is-hiding')
      root.replaceChildren()
      if (view.phase === 'write') (view.ready ? drawPick : drawWrite)(view)
      else if (view.phase === 'choose') drawChoose(view)
      else if (view.phase === 'show') drawShow(view)
      else drawBoard(view)
      root.parentNode.scrollTop = 0
    }
    refresh(view)
  },
  unmount() {
    removeEventListener('scroll', onMove, { capture: true })
    removeEventListener('resize', onMove)
    clearTimeout(timer)
    clearTimeout(ticker)
  },
}
