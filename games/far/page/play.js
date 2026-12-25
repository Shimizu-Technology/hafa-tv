// A game on a guest's page: the picture, the question that others read on the TV, and what a phone at home has.
//
// The games' own phone panels are used as they are, and the picture is the TV's own (picture.html). Only the two
// older games, which have no panels, are drawn here, and the few moments when a panel says "Look at the TV!".

const App = window.HafaGameApp
const Tv = window.HafaGameScreen
const OLDER = ['match', 'draw']
const GOALS = { match: 'Find the same picture!' } // Where the goal says something about the TV.
const LIVE_PICTURE = ['scene', 'frame', 'drawing', 'draw', 'clear']
const TRIES = 4
const NO_ANSWER = 'That didn’t get through. Tap again.'

export const el = (tag, className = '', text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = text
  return node
}
export const add = (to, ...parts) => { to.append(...parts.filter(Boolean)); return to }
export const art = (key, alt = '') => {
  const img = el('img')
  img.src = App.safeArtSrc(key)
  img.alt = alt
  img.draggable = false
  return img
}
export const nameOf = player => player.name || App.avatarLabel(player.avatar)
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

const pause = ms => new Promise(done => setTimeout(done, ms))
const listOf = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const people = n => (n === 1 ? '1 person' : `${n} people`)
const buzz = (ms = 15) => navigator.vibrate?.(ms)

// ---- What only the TV shows, as words for a small screen. `null`: the panel says enough by itself.
// { title, faces: [player, note], more, instead }   instead: it takes the panel's place

const TOLD = {
  fake(tv, me, who) {
    const { step } = tv
    if (tv.phase !== 'show' || !step || me.step.mine || step.fell.includes(me.you.id)) return null
    const fell = step.fell.length + (step.gone ?? 0)
    const faces = ids => ids.map(who).filter(Boolean).map(player => [player])
    if (step.beat === 'fell') {
      return { instead: true, big: step.text, title: fell > 3 || step.gone ? `${people(fell)} believe it…` : `${listOf(faces(step.fell).map(([one]) => nameOf(one)))} ${fell === 1 ? 'believes' : 'believe'} it…`, faces: faces(step.fell) }
    }
    if (step.beat !== 'writer') return null
    const writers = faces(step.by)
    const names = listOf(writers.map(([one]) => nameOf(one)))
    const title = step.ours ? 'We made that one up!' : !names ? 'It was a fake!'
      : fell > 0 ? `${names} fooled ${people(fell)}!` : `A fake from ${names}. Nice try!`
    return { instead: true, big: step.text, title, faces: writers }
  },
  imposter(tv, me, who, part) {
    if (tv.stage === 'talk' && tv.lines.length > 0) {
      const line = tv.lines[Math.min(tv.lines.length - 1, Math.floor(part * tv.lines.length))]
      const asked = who(line.id)
      return asked && { title: `${nameOf(asked)}, ${line.text}`, faces: [[asked]] }
    }
    if (tv.stage !== 'count') return null
    const accused = tv.accused && who(tv.accused)
    return {
      instead: true,
      title: accused ? `Most votes: ${nameOf(accused)}` : tv.level ? 'It’s a tie!' : 'The votes are in',
      faces: tv.votes.filter(({ id }) => who(id)).map(({ id, n }) => [who(id), n === 1 ? '1 vote' : `${n} votes`]),
    }
  },
}

export function createPlay({ root, head, time, pictureBox, frame, talk, ask, isWide }) {
  let screen = null
  let me = null
  let mounted = null // { key, update, stop }
  let isOn = false
  const fill = time.firstElementChild
  const model = Tv.createDrawingModel()

  // ---- The picture. What comes before its page is there waits, in order.

  let toPicture = []
  let picture = null
  function show(what, data) {
    if (picture) return picture.take(what, data)
    if (what === 'screen') toPicture = []
    if (toPicture.length < 2_000) toPicture.push([what, data])
    return undefined
  }
  function found() {
    const its = frame.contentWindow?.HafaFarPicture
    if (!its || picture) return
    picture = its
    picture.onBehind = () => talk().again()
    for (const [what, data] of toPicture.splice(0)) picture.take(what, data)
  }
  frame.addEventListener('load', found)
  found()

  const isLive = () => Boolean(me?.thumb && me.panel !== undefined)
  let has = false
  function syncPicture(isNew = false) {
    const had = has
    has = isOn && me.status === 'playing' && me.stage !== 'how-to' && (isLive() || isWide())
    pictureBox.hidden = !has
    document.getElementById('far').classList.toggle('has-picture', has)
    document.getElementById('far').classList.toggle('is-live', has && isLive())
    if (has ? isNew || !had : had) show('screen', has ? { ...screen, you: me.you } : null)
  }

  // ---- What a guest says. Again by itself when no answer came: the room takes the same thing only once.

  let before = Promise.resolve()
  async function insist(command) {
    for (let tries = 1; ; tries++) {
      const answer = await talk().ask(command)
      if (answer.ok || tries === TRIES || !['no-answer', 'slow-down', 'not-now'].includes(answer.code)) return answer
      await pause(400 * tries)
      if (command.stage !== undefined && me?.stageNumber !== command.stage) return { ok: false, code: 'stale-stage' }
    }
  }
  const act = (stage, action, fields = {}) => (before = before.then(() => insist({ type: 'act', stage, action, fields })))

  // ---- The thumb

  let storage = null
  try { storage = localStorage } catch {}
  const input = window.HafaInput.createInput({
    feel: window.HafaInput.createFeel(storage), now: () => performance.now(), buzz,
    aim: () => (isOn && me.panel ? { connection: talk(), round: me.stageNumber } : null),
    // Nobody waits for an answer: a line from far away would make every step late.
    post: ({ round, n, x, y, button }) => Promise.resolve(talk().steer({ round, n, x, y, button }) ? { ok: true, status: 200 } : { ok: false, status: 0 }),
  })

  // ---- The games' own panels

  const panels = new Map()
  function loadPanel(id) {
    if (!panels.has(id)) {
      const css = el('link')
      css.rel = 'stylesheet'
      const styled = new Promise((done, fail) => { css.onload = done; css.onerror = fail })
      css.href = `/games/${id}/phone.css`
      document.head.append(css)
      const ready = Promise.all([import(`/games/${id}/phone.js`), styled]).then(([{ default: panel }]) => {
        const own = Object.create(panel)
        own.unmount = () => { input.stop(); panel.unmount.call(own) }
        return own
      })
      ready.catch(() => { panels.delete(id); css.remove() })
      panels.set(id, ready)
    }
    return panels.get(id)
  }
  const host = window.HafaPanels.createPanelHost({
    load: loadPanel,
    again: () => pause(1_500),
    makeCtx: (id, viewNow) => ({
      far: true, // There is no TV here.
      keys: matchMedia('(hover: hover) and (pointer: fine)').matches, // A computer: they steer with the arrow keys.
      little: false,
      act(action) {
        const stage = viewNow().stageNumber
        return fields => act(stage, action, fields)
      },
      ask: (question, yes = 'Yes', more = '') => ask({ title: question, yes, more, stage: me.stageNumber }),
      art(key, alt = '') {
        const img = art(key, alt)
        if (/^[a-z0-9-]+(\/[a-z0-9-]+)?\.svg$/.test(key)) img.src = `/games/${id}/${key}`
        return img
      },
      el: (tag, className, text) => el(tag, className, text),
      name: nameOf,
      buzz,
      input,
      get reducedMotion() { return calm() },
    }),
    problem: () => add(el('section', 'far-card'), el('h1', 'far-title', 'This game had a problem'),
      el('p', 'far-copy', 'Stay here. You’re in the next one.')),
  })

  function mountPanel() {
    const box = el('div', 'far-panel')
    const told = el('div', 'far-told')
    const slot = el('div', 'panel-slot')
    const waiting = add(el('section', 'far-card'), el('h1', 'far-title', 'You’re in next!'), el('p', 'far-copy', 'It goes on in a moment.'))
    const keys = me.thumb && el('p', 'far-keys', me.thumb === 'slide' ? 'Move with the arrow keys, or with A and D.' : 'Steer with the arrow keys, or with W A S D.')
    add(box, keys, told, slot, waiting)
    root.replaceChildren(box)
    let shown = null
    let timer = null
    const id = me.game

    function tell() {
      clearTimeout(timer)
      const left = screen.timeLeftMs === null ? 0 : endsAt - performance.now()
      const part = screen.durationMs || screen.panel?.durationMs ? 1 - Math.max(0, left) / (screen.panel?.durationMs || screen.durationMs) : 0
      const who = player => screen.players.find(({ id: one }) => one === player)
      const words = !isWide() && me.panel ? TOLD[id]?.(screen.panel, { ...me.panel, you: me.you }, who, Math.max(0, part)) ?? null : null
      const key = JSON.stringify(words)
      slot.hidden = !me.panel || Boolean(words?.instead)
      waiting.hidden = Boolean(me.panel)
      if (words && !words.instead) timer = setTimeout(tell, 500)
      if (key === shown) return
      shown = key
      told.replaceChildren()
      told.className = words?.instead ? 'far-told is-all' : 'far-told'
      if (!words) return
      const faces = el('div', 'far-faces')
      for (const [player, note] of words.faces) add(faces, add(el('div', 'far-face'), art(player.avatar), words.instead && el('span', '', note ?? nameOf(player))))
      add(told, words.big && el('p', 'far-slip', words.big), faces, el('p', words.instead ? 'far-title' : 'far-asked', words.title))
    }
    return {
      update() {
        if (me.panel) {
          host.show(slot, id, window.HafaPanels.panelView({ ...me, players: screen.players }))
          input.refresh()
        } else host.hide()
        tell()
        setHead(me.panel?.pill || screen.panel?.pill || me.title)
        setTime(me.timeLeftMs, me.panel?.durationMs)
      },
      stop() {
        clearTimeout(timer)
        host.hide()
      },
    }
  }

  // ---- Before a game

  // Once, and only before anything moves. Not on a computer, and not when it's on its side already.
  let saidTurn = false
  function turnHint() {
    if (saidTurn || !me.thumb || isWide() || !matchMedia('(orientation: portrait) and (pointer: coarse)').matches) return null
    saidTurn = true
    const phone = el('span', 'far-turn')
    phone.setAttribute('aria-hidden', 'true')
    return add(el('p', 'far-tip'), phone, 'Turn your phone on its side for a bigger picture.')
  }

  function mountHowTo() {
    const card = el('section', 'far-card is-howto')
    const drawing = el('div', 'howto-stage')
    drawing.setAttribute('aria-hidden', 'true')
    if (me.pictures ?? screen.pictures) {
      const scene = el('div', 'howto-pictures')
      for (const { src, size, x, y, move, later } of screen.pictures) {
        const place = el('div', 'howto-picture')
        Object.assign(place.style, { width: `${size}%`, height: `${size}%`, left: `${x - size / 2}%`, top: `${y - size / 2}%` })
        const img = el('img', `howto-move-${move}${later ? ' is-later' : ''}`)
        if (!App.safeIconSrc(src) && !/^\/art\/[a-z0-9-]+\.svg$/.test(src)) continue
        img.src = src
        img.alt = ''
        scene.append(add(place, img))
      }
      drawing.append(scene)
    } else {
      const pair = el('div', 'howto-scene')
      for (const late of [false, true]) {
        const one = el('div', `howto-match-card howto-move-bob${late ? ' is-accent is-later' : ''}`)
        const img = art(me.game === 'draw' ? ['pencil', 'crab'][Number(late)] : 'chicken')
        img.className = 'howto-sprite-lg'
        pair.append(add(one, img))
      }
      drawing.append(pair)
    }
    root.replaceChildren(add(card, drawing, el('h1', 'far-title', me.title), el('p', 'far-goal', GOALS[me.game] ?? screen.goal), turnHint() ?? el('p', 'far-copy', 'Starting soon!')))
    if (!OLDER.includes(me.game)) loadPanel(me.game).catch(() => {})
    return {
      update() {
        setHead('How to play')
        setTime(me.timeLeftMs, me.durationMs)
      },
      stop() {},
    }
  }

  // ---- Picture Match-Up, and guessing in Draw and Guess

  const words = () => (me.game === 'draw' ? `Turn ${me.turnNumber} of ${me.totalTurns}` : `Picture ${me.questionNumber} of ${me.totalQuestions}`)

  function mountQuiz() {
    const box = el('div', 'far-quiz')
    const asked = el('div', 'far-asked-box')
    const side = el('div', 'far-side')
    const say = el('p', 'far-say')
    say.setAttribute('role', 'status')
    const grid = el('div', 'choice-grid')
    grid.setAttribute('role', 'group')
    grid.setAttribute('aria-label', 'Answers')
    root.replaceChildren(add(box, asked, add(side, say, grid)))
    const isDraw = me.game === 'draw'
    const canvas = isDraw ? newCanvas('The drawing') : null
    if (canvas) asked.append(canvas)
    let promptKey = null
    let gridKey = null
    let tapped = null
    let trouble = false
    let buttons = []

    function build() {
      buttons = me.choices.map(({ index, key, word }) => {
        const label = word || App.artLabel(key)
        const button = el('button', 'choice-card')
        button.type = 'button'
        const mark = el('span', 'choice-badge', '✓')
        mark.setAttribute('aria-hidden', 'true')
        button.append(key ? art(key) : el('span', 'choice-word', word), mark)
        button.addEventListener('click', async () => {
          buzz()
          tapped = index
          trouble = false
          draw()
          const answer = await insist({ type: 'answer', stage: me.stageNumber, choice: index })
          if (tapped === index) tapped = null
          trouble = answer.code === 'no-answer'
          draw()
        })
        return { button, index, label, mark }
      })
      grid.replaceChildren(...buttons.map(({ button }) => button))
    }

    function draw() {
      if (mounted?.key !== keyNow()) return
      const isEnd = me.stage === 'reveal'
      const faded = me.fadedChoices ?? []
      for (const { button, index, label, mark } of buttons) {
        const isRight = isEnd && index === me.answerIndex
        const isMine = tapped === index || (me.selectedChoice === index && !faded.includes(index))
        button.className = `choice-card${isRight ? ' is-correct' : (isEnd || faded.includes(index)) ? ' is-faded' : isMine ? ' is-selected' : ''}`
        button.disabled = isEnd || Boolean(me.finished) || faded.includes(index) || tapped !== null
        button.setAttribute('aria-label', isRight ? `${label}, right answer` : label)
        mark.hidden = !isRight && !(isMine && me.finished)
      }
      const drawer = me.drawer && nameOf(me.drawer)
      say.textContent = trouble ? NO_ANSWER
        : isEnd ? (me.skipped ? 'Skipped' : `${screen.word ? `${screen.word}! ` : ''}${me.ownPoints > 0 ? `+${me.ownPoints} for you!` : ''}`)
        : me.role === 'late-joiner' ? 'You’re in next!'
        : me.finished ? 'Got it. Wait for the others.'
        : faded.length > 0 ? 'Not that one. Try again!'
        : !buttons.length && isDraw ? `${drawer} is drawing…`
        : isDraw ? 'What is it?' : 'Tap what you see!'
    }

    return {
      canvas,
      update() {
        setHead(words())
        setTime(me.drawTimeLeftMs ?? me.timeLeftMs, me.drawDurationMs ?? me.durationMs)
        const key = me.choices?.length ? App.choicesQuestionKey(me) : null
        if (key !== gridKey) {
          gridKey = key
          tapped = null
          trouble = false
          if (key) build()
          else { buttons = []; grid.replaceChildren() }
        }
        grid.hidden = !key
        if (!isDraw && screen.promptKey && screen.promptKey !== promptKey) {
          promptKey = screen.promptKey
          asked.replaceChildren(add(el('div', 'far-prompt'), art(promptKey, 'The picture')))
        }
        draw()
      },
      stop() {},
    }
  }

  function mountCount() {
    const number = el('p', 'countdown-big')
    root.replaceChildren(add(el('section', 'far-card is-bare'), number, el('p', 'far-copy', 'Get ready!')))
    let timer = null
    const preload = screen.preloadKey && art(screen.preloadKey)
    function tick() {
      clearTimeout(timer)
      number.textContent = Math.max(1, Math.ceil((endsAt - performance.now()) / 1_000))
      timer = setTimeout(tick, 100)
    }
    return {
      preload,
      update() {
        setHead(words())
        setTime(me.timeLeftMs, me.durationMs)
        tick()
      },
      stop: () => clearTimeout(timer),
    }
  }

  // ---- Drawing

  function newCanvas(label) {
    const canvas = el('canvas', 'far-canvas')
    canvas.width = canvas.height = 800
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', label)
    Tv.renderFullModel(canvas, model)
    return canvas
  }

  function mountTurn() {
    const mine = me.role === 'drawer'
    const card = el('section', 'far-card')
    const drawer = screen.players.find(({ id }) => id === screen.drawerId)
    if (mine) add(card, el('p', 'far-copy', 'Your turn to draw!'), me.prompt.key && add(el('div', 'far-prompt'), art(me.prompt.key)), el('h1', 'far-title', me.prompt.word || App.artLabel(me.prompt.key)))
    else add(card, drawer && add(el('div', 'far-hero'), art(drawer.avatar)), el('h1', 'far-title', drawer ? `${nameOf(drawer)} draws next` : 'The next drawing'), el('p', 'far-copy', 'You’ll see it right here.'))
    root.replaceChildren(card)
    return {
      update() {
        setHead(words())
        setTime(me.timeLeftMs, me.durationMs)
      },
      stop() {},
    }
  }

  function mountDrawer() {
    const canvas = newCanvas('Draw here')
    const paint = canvas.getContext('2d')
    const notice = el('p', 'far-say')
    notice.setAttribute('role', 'status')
    let color = 0
    let isFull = false
    let from = null
    let pointer = null

    const send = async command => {
      const answer = await talk().ask(command)
      const status = answer.ok ? 200 : answer.code.startsWith('invalid') ? 400 : ['no-answer', 'slow-down', 'not-now'].includes(answer.code) ? 0 : 409
      return { ok: answer.ok, status, data: { ...answer.reply, error: answer.code, ...(answer.code === 'batch-gap' ? { expectedSeq: me.canvas?.expectedSeq } : {}) } }
    }
    const batcher = App.createDrawBatcher({
      nowFn: () => performance.now(),
      onSendBatch: ({ seq, ops }) => send({ type: 'draw-batch', stage: me.stageNumber, seq, ops }),
      onSendClear: () => send({ type: 'draw-clear', stage: me.stageNumber }),
      onPageFull: () => { isFull = true; tell() },
      onCleared: () => { isFull = false; tell() },
    })
    batcher.resetTurn(me.canvas?.expectedSeq ?? 1)
    const tell = () => { notice.textContent = isFull ? 'The page is full. Clear it to keep drawing.' : 'Draw it with your finger!' }

    const place = ev => {
      const box = canvas.getBoundingClientRect()
      return [(ev.clientX - box.left) / box.width * 1_000, (ev.clientY - box.top) / box.height * 1_000]
    }
    function line(to) {
      if (!to) return
      Tv.renderSegments(canvas, [{ color, points: from ? [from, to] : [to] }])
      from = to
    }
    canvas.addEventListener('pointerdown', ev => {
      if (pointer !== null) return
      ev.preventDefault()
      pointer = ev.pointerId
      try { canvas.setPointerCapture(pointer) } catch {}
      from = null
      line(batcher.startStroke(color, ...place(ev), performance.now()))
    })
    canvas.addEventListener('pointermove', ev => { if (ev.pointerId === pointer) line(batcher.moveStroke(...place(ev), performance.now())) })
    for (const type of ['pointerup', 'pointercancel']) {
      canvas.addEventListener(type, ev => {
        if (ev.pointerId !== pointer) return
        pointer = null
        batcher.endStroke()
      })
    }

    const colors = el('div', 'color-row')
    colors.setAttribute('role', 'group')
    colors.setAttribute('aria-label', 'Colors')
    const swatches = App.DRAW_COLOR_NAMES.map((name, n) => {
      const swatch = add(el('button', `color-swatch swatch-${n}`), el('span', 'color-swatch-mark'))
      swatch.type = 'button'
      swatch.setAttribute('aria-label', name)
      swatch.addEventListener('click', () => {
        color = n
        swatches.forEach((one, i) => one.setAttribute('aria-pressed', String(i === n)))
      })
      swatch.setAttribute('aria-pressed', String(n === 0))
      return swatch
    })
    const clear = el('button', 'clear-btn', 'Clear')
    clear.type = 'button'
    clear.addEventListener('click', () => {
      batcher.requestClear()
      paint.fillStyle = '#ffffff'
      paint.fillRect(0, 0, canvas.width, canvas.height)
    })
    const word = add(el('div', 'far-word'), me.prompt.key && art(me.prompt.key), el('span', '', me.prompt.word || App.artLabel(me.prompt.key)))
    const box = add(el('div', 'far-quiz is-drawing'), add(el('div', 'far-asked-box'), canvas), add(el('div', 'far-side'), word, add(el('div', 'far-tools'), add(colors, ...swatches), clear), notice))
    root.replaceChildren(box)
    tell()
    const flush = setInterval(() => batcher.flush(), App.BATCH_INTERVAL_MS)
    return {
      canvas: null, // What comes back from the TV is on it already.
      update() {
        batcher.syncCanvasStatus(me.canvas)
        setHead(words())
        setTime(me.drawTimeLeftMs, me.drawDurationMs)
      },
      whole: () => Tv.renderFullModel(canvas, model),
      stop: () => clearInterval(flush),
    }
  }

  // ---- The top of the page

  let endsAt = 0
  function setTime(left, whole) {
    const has = typeof left === 'number' && whole > 0
    endsAt = performance.now() + (has ? left : 0)
    time.classList.toggle('is-off', !has)
    if (!has) return
    const part = Math.max(0, Math.min(1, left / whole))
    fill.style.transition = 'none'
    fill.style.transform = `scaleX(${part.toFixed(4)})`
    fill.classList.toggle('is-low', part <= 0.2)
    void fill.offsetWidth
    fill.style.transition = `transform ${Math.max(0, Math.round(left))}ms linear`
    fill.style.transform = 'scaleX(0)'
  }
  const setHead = pill => head.set({ you: me.you, pill })

  // ---- What's on

  function keyNow() {
    if (me.status !== 'playing') return 'away'
    const { game, stage, stageNumber } = me
    if (stage === 'how-to') return `how-to ${game}`
    if (Object.hasOwn(me, 'panel')) return `panel ${game}`
    if (game === 'match') return stage === 'get-ready' ? `count ${stageNumber}` : `quiz ${me.questionNumber}`
    if (stage === 'ready') return `turn ${me.turnNumber}`
    return `${me.role === 'drawer' && stage !== 'reveal' ? 'drawer' : 'quiz'} ${me.turnNumber}`
  }
  const MOUNT = { 'how-to': mountHowTo, panel: mountPanel, count: mountCount, quiz: mountQuiz, turn: mountTurn, drawer: mountDrawer }

  function update(nextScreen, nextMe, isNew) {
    screen = nextScreen
    me = nextMe
    isOn = true
    if (me.game === 'draw' && me.stage === 'ready') Tv.clearDrawingModel(model, 0)
    const key = keyNow()
    if (mounted?.key !== key) {
      mounted?.stop()
      mounted = null
      input.lift()
      mounted = { key, ...MOUNT[key.split(' ')[0]]() }
    }
    syncPicture(isNew)
    mounted.update()
  }

  return {
    update,
    hide() {
      if (!isOn) return
      isOn = false
      mounted?.stop()
      mounted = null
      time.classList.add('is-off')
      syncPicture()
    },
    // Lines of a drawing, and the numbers of a live round.
    take(what, data) {
      if (what === 'note') host.note(data.r, data.n)
      if (!LIVE_PICTURE.includes(what)) return
      if (what === 'drawing') Tv.applySnapshotToModel(model, data)
      const lines = what === 'draw' ? Tv.applyBatchToModel(model, data) : null
      if (what === 'clear') Tv.clearDrawingModel(model, data.revision)
      if (mounted?.canvas) {
        if (lines) Tv.renderSegments(mounted.canvas, lines)
        else if (what === 'drawing' || what === 'clear') Tv.renderFullModel(mounted.canvas, model)
      } else if (what === 'drawing') mounted?.whole?.()
      show(what, data)
    },
    pad: () => (isOn ? root.querySelector('.live-pad') : null),
    thumb: () => (isOn && me.panel ? me.thumb : null),
    resize() { if (isOn) { syncPicture(); mounted?.update() } },
    keep: id => { if (id && !OLDER.includes(id)) loadPanel(id).catch(() => {}) },
  }
}
