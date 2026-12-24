// The phone's part of Imposter. The game is played by talking, so the phone says little: a card to hold,
// and one button when there's something to do. `draw` runs once for each stage, `refresh` with every view.
//
// The card looks the same held or not, and the same for the imposter and everyone else: three short lines
// in the same places. The word is on the page only while the thumb is down.

const HOLD_MS = 350 // shorter than this is a tap, and nobody has read anything
const PEEK_MS = 4_000 // for a screen reader or a switch, which press without holding
// All of games/packs/kids.json, fetched together: asking for one picture would tell the network which word it is.
const PICTURES = ['ball', 'banana', 'boat', 'butterfly', 'car', 'cat', 'chicken', 'coconut', 'crab', 'dog', 'egg', 'fish',
  'flower', 'house', 'mango', 'moon', 'pig', 'rainbow', 'shoe', 'star', 'sun', 'tree', 'turtle', 'umbrella', 'plain.svg']

let root, ctx, view, drawnStage, parts, pictures, card

const playerOf = id => view.players.find(player => player.id === id)
const nameOf = id => (playerOf(id) ? ctx.name(playerOf(id)) : 'Someone')
const mine = id => id === view.you.id

function add(to, element, className, text) {
  const node = ctx.el(element, className, text)
  to.append(node)
  return node
}

function button(to, className, text, onPress) {
  const btn = add(to, 'button', className, text)
  btn.type = 'button'
  btn.addEventListener('click', onPress)
  return btn
}

function face(to, id, masked) {
  const wrap = add(to, 'div', 'imp-face')
  const player = playerOf(id)
  if (player) wrap.append(ctx.art(player.avatar))
  if (masked) {
    const mask = ctx.art('mask.svg')
    mask.classList.add('imp-mask')
    wrap.append(mask)
  }
  return wrap
}

// One button that tells at once it was pressed, and comes back when it didn't reach the TV.
function once(to, className, text, after, send) {
  const btn = button(to, className, text, async () => {
    ctx.buzz()
    btn.disabled = true
    btn.textContent = after
    const answer = await send({})
    if (answer.ok || answer.code === 'already') return
    btn.disabled = false
    btn.textContent = text
  })
  return btn
}

function makeCard(to) {
  const el = add(to, 'button', 'imp-card')
  el.type = 'button'
  const back = add(el, 'span', 'imp-back')
  back.append(ctx.art('thumb.svg'))
  add(back, 'span', 'imp-hold', 'Hold to look')
  const front = add(el, 'span', 'imp-front')
  front.hidden = true
  const top = add(front, 'span', 'imp-small')
  const middle = add(front, 'span', 'imp-middle')
  const low = add(front, 'span', 'imp-small')
  const send = view.stage === 'look' ? ctx.act('look') : null
  let looked = false
  let pointer = null
  let timer = null
  let pressedAt = 0

  function show() {
    const { card: said } = view
    if (!said) return
    top.textContent = said.top
    low.textContent = said.low
    middle.replaceChildren()
    if (said.picture) {
      loadPictures()
      const picture = pictures.get(said.picture) ?? pictures.get('plain.svg')
      picture.classList.add('imp-picture')
      middle.append(picture)
    }
    add(middle, 'span', 'imp-word', said.big)
    back.hidden = true
    front.hidden = false
  }
  function hide() {
    clearTimeout(timer)
    pointer = null
    front.hidden = true
    back.hidden = false
    top.textContent = low.textContent = ''
    middle.replaceChildren()
  }
  // Sent while they're still reading, so how long anyone looks never shows on the TV.
  function tell() {
    if (looked || !send) return
    looked = true
    send({}).then(answer => { if (!answer.ok && answer.code !== 'already') looked = false })
  }

  el.addEventListener('pointerdown', event => {
    if (pointer !== null || event.button > 0) return
    pointer = event.pointerId
    pressedAt = event.timeStamp
    try { el.setPointerCapture(pointer) } catch { /* the finger is already up */ }
    ctx.buzz(8)
    show()
    timer = setTimeout(tell, HOLD_MS)
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    el.addEventListener(type, event => {
      if (event.pointerId !== pointer) return
      const short = event.timeStamp - pressedAt < HOLD_MS
      hide()
      if (parts.note && type === 'pointerup') parts.note.textContent = short ? 'Keep your thumb down to read it.' : after()
    })
  }
  el.addEventListener('keydown', event => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    if (!event.repeat) { show(); tell() }
  })
  el.addEventListener('keyup', event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); hide() } })
  el.addEventListener('blur', hide)
  el.addEventListener('contextmenu', event => event.preventDefault())
  el.addEventListener('click', event => {
    if (event.detail !== 0 || pressedAt > 0) return // a thumb or a mouse has been here
    show()
    tell()
    clearTimeout(timer)
    timer = setTimeout(hide, PEEK_MS)
  })
  return { el, hide }
}

const after = () => (view.stage === 'look' ? 'Look at the TV now.' : '')

function loadPictures() {
  pictures ??= new Map(PICTURES.map(key => [key, ctx.art(key)]))
}

const hideCard = () => card?.hide()

const draws = {
  look() {
    ctx.buzz(30)
    add(root, 'h1', 'imp-title', 'Keep this secret')
    add(root, 'p', 'imp-sub', `The word is from: ${view.group}`)
    card = makeCard(root)
    parts.note = add(root, 'p', 'imp-note', 'Hold it close, so nobody sees.')
  },

  clue() {
    const top = add(root, 'div', 'imp-stage')
    if (mine(view.at)) {
      ctx.buzz(60)
      add(top, 'h1', 'imp-title is-you', 'Your turn!')
      add(top, 'p', 'imp-sub', 'Say one word about it, out loud.')
      once(top, 'btn btn-primary imp-main', 'Done', 'Done!', ctx.act('done'))
    } else {
      face(top, view.at)
      add(top, 'h1', 'imp-title', `Listen to ${nameOf(view.at)}`)
      parts.next = add(top, 'p', 'imp-sub')
    }
    card = makeCard(root)
  },

  talk() {
    const top = add(root, 'div', 'imp-stage')
    add(top, 'h1', 'imp-title', 'Phones down. Talk!')
    add(top, 'p', 'imp-sub', 'Who doesn’t know the word?')
    parts.ready = once(top, 'btn btn-primary imp-main', 'Ready to vote', 'Ready ✓', ctx.act('ready'))
    parts.count = add(top, 'p', 'imp-note')
    card = makeCard(root)
  },

  vote() {
    add(root, 'h1', 'imp-title', 'Who is the imposter?')
    parts.note = add(root, 'p', 'imp-note')
    parts.note.setAttribute('role', 'status')
    const grid = add(root, 'div', view.entries.length > 4 ? 'imp-votes' : 'imp-votes is-few')
    const vote = ctx.act('vote')
    parts.pick = null
    parts.votes = view.entries.map(({ entry, id }) => {
      const btn = button(grid, 'imp-vote', '', async () => {
        ctx.buzz()
        parts.pick = entry
        refresh()
        const answer = await vote({ entry })
        if (answer.ok || parts.pick !== entry) return
        parts.pick = null
        refresh()
        parts.note.textContent = 'That didn’t work. Try again.'
      })
      face(btn, id)
      add(btn, 'span', 'imp-name', nameOf(id))
      add(btn, 'span', 'imp-tick', '✓').setAttribute('aria-hidden', 'true')
      return { btn, entry }
    })
  },

  count() {
    say('Look at the TV!')
  },

  // A moment after the TV, so nobody hears it from a phone first.
  reveal() {
    const { imposter, caught } = view
    const box = say(mine(imposter)
      ? (caught ? 'They caught you!' : 'You got away!')
      : (caught ? 'You caught the imposter!' : `${nameOf(imposter)} fooled you!`), imposter)
    box.classList.add('is-late')
  },

  guess() {
    if (!mine(view.imposter)) {
      say(`${nameOf(view.imposter)} is guessing the word`, view.imposter, 'Don’t say it!')
      return
    }
    ctx.buzz(60)
    add(root, 'h1', 'imp-title', 'Name the word for 1 point')
    const grid = add(root, 'div', view.words.length > 8 ? 'imp-words' : 'imp-words is-short')
    const name = ctx.act('name')
    const all = view.words.map((word, entry) => button(grid, 'imp-choice', word, async () => {
      ctx.buzz()
      for (const btn of all) btn.disabled = true
      all[entry].classList.add('is-picked')
      const answer = await name({ entry })
      if (answer.ok) return
      for (const btn of all) btn.disabled = false
      all[entry].classList.remove('is-picked')
    }))
  },

  result() {
    const box = add(root, 'div', 'imp-say')
    add(box, 'p', 'imp-sub', 'The word was')
    add(box, 'h1', 'imp-big', view.word)
    const points = view.gained[view.you.id] ?? 0
    add(box, 'p', points ? 'imp-points' : 'imp-points is-none', points ? `+${points}` : 'No points')
    add(box, 'p', 'imp-sub', why(points))
  },

  dropped() {
    const box = say(view.why === 'imposter' ? 'The imposter had to go' : 'Not enough players for this word')
    add(box, 'p', 'imp-sub', `The word was ${view.word}. No points.`)
  },

  wait() {
    say(`Waiting for ${view.missing} more`, null, 'Three can play.')
  },
}

function why(points) {
  if (mine(view.imposter)) return view.caught ? (points ? 'You named the word!' : 'They caught you.') : 'Nobody caught you!'
  return points ? 'You caught the imposter!' : 'The imposter got away.'
}

function say(text, id = null, more = '') {
  const box = add(root, 'div', 'imp-say')
  if (id && playerOf(id)) face(box, id, true)
  add(box, 'h1', 'imp-title', text)
  if (more) add(box, 'p', 'imp-sub', more)
  return box
}

function refresh() {
  if (view.stage === 'clue' && parts.next) parts.next.textContent = mine(view.next) ? 'You’re next!' : ''
  if (view.stage === 'talk') {
    if (view.said) {
      parts.ready.disabled = true
      parts.ready.textContent = 'Ready ✓'
    }
    parts.count.textContent = `${view.ready} of ${view.need} ready`
  }
  if (view.stage === 'vote') {
    const chosen = parts.pick ?? view.chosen
    for (const { btn, entry } of parts.votes) {
      btn.classList.toggle('is-picked', entry === chosen)
      btn.setAttribute('aria-pressed', String(entry === chosen))
    }
    parts.note.textContent = chosen === -1 ? 'Tap one.' : 'You can still change it.'
  }
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
    pictures = undefined
    card = null
    if (ctx.little) loadPictures()
    document.addEventListener('visibilitychange', hideCard)
    window.addEventListener('blur', hideCard)
  },
  update(next) {
    const before = view
    view = next
    // Somebody left, so the animals to vote for are others now.
    const fewer = drawnStage !== null && view.stage === 'vote' && before.entries?.length !== view.entries.length
    if (view.stageNumber !== drawnStage || fewer) {
      hideCard()
      card = null
      parts = {}
      root.replaceChildren()
      root.dataset.stage = view.stage
      draws[view.stage]()
    }
    drawnStage = view.stageNumber
    refresh()
  },
  unmount() {
    hideCard()
    document.removeEventListener('visibilitychange', hideCard)
    window.removeEventListener('blur', hideCard)
  },
}
