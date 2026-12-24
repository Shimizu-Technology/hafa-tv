// The phone's part of Secret Clue. `draw` runs once for each stage, `refresh` with every view.
// Redrawing everything each time would lose what someone is typing.

let root, ctx, drawnStage, parts

function button(text, className, onPress) {
  const btn = ctx.el('button', className, text)
  btn.type = 'button'
  btn.addEventListener('click', onPress)
  return btn
}

function draw(view) {
  parts = { entries: [] }
  root.replaceChildren()
  if (view.step === 'write') drawWrite(view)
  else drawEntries(view)
  parts.note = ctx.el('p', 'secret-note')
  parts.note.setAttribute('role', 'status')
  root.append(parts.note)
}

function drawWrite(view) {
  root.append(ctx.el('p', 'secret-label', view.secret ? 'Only you see this word' : 'You don’t know the word. Bluff!'))
  if (view.secret) root.append(ctx.el('h1', 'secret-word', view.secret))

  const write = ctx.act('write') // Taken now, so a late press can't land in the next round.
  const form = ctx.el('form', 'secret-form')
  const input = ctx.el('input', 'name-input')
  input.maxLength = 30
  input.placeholder = 'Type a clue'
  input.setAttribute('aria-label', 'Your clue')
  const send = ctx.el('button', 'btn btn-primary', 'Send')
  send.type = 'submit'
  form.append(input, send)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    ctx.buzz()
    send.disabled = true // Something happens at once, before the TV answers.
    const answer = await write({ text: input.value })
    if (answer.ok) return
    send.disabled = false
    parts.note.textContent = answer.code === 'bad-fields' ? 'Use 1 to 30 letters.' : 'That didn’t work. Try again.'
  })
  parts.form = form
  root.append(form)
}

function drawEntries(view) {
  const voting = view.step === 'vote'
  root.append(ctx.el('h1', 'secret-title', voting ? 'Which clue is true?' : `The word was ${view.word}`))
  const vote = ctx.act('vote')
  const hide = ctx.act('hide')
  view.entries.forEach((_, i) => {
    const row = ctx.el('div', 'secret-row')
    const pick = button('', 'secret-entry', () => {
      ctx.buzz()
      pick.classList.add('is-picked')
      vote({ entry: i }).then(answer => { if (!answer.ok) pick.classList.remove('is-picked') })
    })
    const gone = button('Hide', 'chip-btn', async () => {
      if (await ctx.ask('Hide this clue?', 'Hide', 'It goes off every screen.')) hide({ entry: i })
    })
    row.append(pick, gone)
    root.append(row)
    parts.entries.push({ pick, gone })
  })
}

function refresh(view) {
  if (view.step === 'write') {
    parts.form.hidden = view.clue !== null
    if (view.clue !== null) parts.note.textContent = 'Sent! Watch the TV.'
    return
  }
  view.entries.forEach((entry, i) => {
    const { pick, gone } = parts.entries[i]
    pick.textContent = entry.text ?? 'Hidden'
    pick.disabled = view.step !== 'vote' || view.vote !== null || entry.text === null || view.mine === i
    pick.classList.toggle('is-right', Boolean(entry.right))
    if (view.vote === i) pick.classList.add('is-picked')
    gone.hidden = !view.you.isHost || entry.text === null
  })
  if (view.step === 'vote' && view.vote !== null) parts.note.textContent = 'Vote sent! Watch the TV.'
}

export default {
  mount(to, tools) {
    root = to
    ctx = tools
    drawnStage = null
  },
  update(view) {
    if (view.stageNumber !== drawnStage) draw(view)
    drawnStage = view.stageNumber
    refresh(view)
  },
  unmount() {},
}
