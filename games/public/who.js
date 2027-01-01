// Who plays, on the play page (games/who.mjs has the rules): the screen before a game with the people on it, whose phone
// this is, and who somebody is when they come in. Everything here sends a wish; what's true is what the server's next
// view says.
(function (root) {
  'use strict'

  const MINE = 'hafa-person' // Whose phone this was last time, by their place in the list. No name.
  const TAP_GUARD_MS = 500

  const listed = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1)
  const hasPhone = player => player.phone !== false
  const kept = () => { try { return root.localStorage.getItem(MINE) } catch { return null } }

  // Whoever played last time comes first, and a guest or a phone without a name from the list after the house.
  function everybody(view) {
    const seats = view.players || []
    const house = view.people || []
    const last = [...house].sort((a, b) => Number(Boolean(b.last)) - Number(Boolean(a.last)))
    return [
      ...last.map(who => ({ key: who.person, person: who.person, who, seat: seats.find(({ person }) => person === who.person) })),
      ...seats.filter(seat => !house.some(({ person }) => person === seat.person))
        .map(seat => ({ key: seat.id, person: seat.person ?? null, who: seat, seat })),
    ]
  }

  // `page` is app.js: el, art, nameOf, colorOf, drawing, icon, openSheet, openMenu, send, setUp, start, thumb, cameraRow, view, say.
  function create(page) {
    const { el } = page
    let shown = null
    const waiting = new Map() // What was tapped and the server hasn't answered yet, by person.

    function button(text, className, tap) {
      const node = el('button', className, text)
      node.type = 'button'
      node.addEventListener('click', () => tap(node))
      return node
    }

    function remember({ person, remote }) {
      if (remote) return
      try {
        if (/^h\d+$/.test(person || '')) root.localStorage.setItem(MINE, person)
        else root.localStorage.removeItem(MINE)
      } catch {} // Some browsers keep nothing.
    }

    // ---- Whose phone this is

    const REFUSED = { 'person-taken': ' already has a phone.', 'room-full': 'Eight can play. Somebody has to sit out first.', 'not-now': 'Not during a game.' }
    let said = Promise.resolve() // One after the other, so the last wish counts, also when the server asks an older one to wait.
    async function be(person, name) {
      const res = await (said = said.then(() => page.send({ type: 'be', person })))
      if (res.ok) return
      const code = res.data && res.data.error
      page.say(code === 'person-taken' ? name + REFUSED[code] : REFUSED[code] || 'That didn’t work. Try again.')
    }

    function openWhose(opener) {
      const view = page.view()
      const { you, people = [], players = [] } = view
      const face = one => page.art(one.avatar, '')
      const theirs = players.filter(one => hasPhone(one) && one.connected && one.id !== you.id).map(({ person }) => person)
      // Whoever is in and has none comes first: they're why this was opened.
      const needs = ({ person }) => players.some(one => one.person === person && !hasPhone(one))
      // A guest who's in front of the TV may have a phone after all.
      const guests = players.filter(one => one.person && !hasPhone(one) && !people.some(({ person }) => person === one.person))
      const list = [...guests, ...people].sort((a, b) => Number(needs(b)) - Number(needs(a)))
      page.openMenu(opener, {
        title: 'Whose phone is this?',
        className: 'whose-card',
        items: [
          ...list.filter(({ person }) => person !== you.person).map(one => ({
            text: page.nameOf(one), more: theirs.includes(one.person) ? 'Has a phone already' : !needs(one) ? '' : view.before && view.before.camera ? 'Is in' : 'Is in, and needs a phone',
            off: theirs.includes(one.person), art: face(one), onTap: () => be(one.person, page.nameOf(one)),
          })),
          ...(you.remote ? [{ text: guests.length > 0 ? 'Another guest' : 'A guest', more: 'Plays tonight.', art: page.art('star', ''), onTap: () => be('guest') }] : []),
          ...(you.remote ? [] : [{ text: 'Nobody’s', more: 'It’s the remote then, and plays nothing.', art: remoteMark(), onTap: () => be(null) }]),
        ],
        closeText: 'Close',
        still: () => Boolean(page.view() && page.view().you && page.view().you.person === you.person && page.view().you.remote === you.remote),
      })
    }

    function remoteMark(className = 'remote-mark') {
      const mark = el('span', className)
      mark.setAttribute('aria-hidden', 'true')
      mark.appendChild(el('span', 'remote-mark-dots'))
      return mark
    }

    // The line under the games: whose phone this is, and how to change it.
    function whoseRow(view) {
      const { you, people } = view
      if (!people && !you.remote) return null
      const row = button('', 'disclosure-btn whose-btn', openWhose)
      row.setAttribute('aria-haspopup', 'dialog')
      row.append(el('span', '', you.remote ? 'This phone is nobody’s. It’s the remote.' : 'This is ' + page.nameOf(you) + '’s phone.'), el('span', 'whose-change', 'Change'))
      return row
    }

    // ---- Coming in while somebody is in who has no phone. `choose` is called with { person }, { remote: true } or
    // null for an animal of their own.
    function askWho(parent, { noPhone, canPick, isFull, busy, note, choose }) {
      const card = el('section', 'center-card ask-who')
      card.append(el('h1', 'screen-title', 'Whose phone is this?'))
      if (note) card.append(el('div', 'alert-pill', note))
      const grid = el('div', 'who-chips')
      for (const one of noPhone) {
        const chip = button('', 'who-chip', () => choose({ person: one.person }))
        chip.append(page.art(one.avatar, ''), el('span', 'who-name', page.nameOf(one)))
        chip.disabled = busy
        grid.append(chip)
      }
      const other = button('Somebody else', 'btn btn-secondary', () => choose(canPick ? null : { person: 'guest' }))
      const remote = button('', 'btn btn-quiet', () => choose({ remote: true }))
      remote.append(el('span', '', 'Nobody’s. Just the remote'))
      for (const node of [other, remote]) node.disabled = busy
      card.append(grid, ...(isFull ? [] : [other]), remote)
      parent.replaceChildren(card)
    }

    // ---- One more of the house

    const ADDING = {
      'bad-person': 'Use up to 12 letters or numbers.', 'name-taken': 'Somebody has that name already.', 'house-full': 'Twelve are on the list. Remove one in Hafa TV, under Games.',
      'room-full': ' ',
    }
    function openAdd(opener) {
      const card = el('div', 'dialog-card menu-card')
      const title = el('h2', 'dialog-title', 'Who is it?')
      title.id = 'add-title'
      card.setAttribute('aria-labelledby', title.id)
      const form = el('form', 'add-person')
      const input = el('input', 'name-input')
      input.maxLength = 12
      input.autocomplete = 'off'
      input.placeholder = 'Their name'
      input.setAttribute('aria-label', 'Their name')
      let little = false
      const kinds = [false, true].map(isLittle => button(isLittle ? 'Kid \u2605' : 'Grown-up', 'setting-seg-btn', () => { little = isLittle; sync() }))
      const sync = () => kinds.forEach((node, i) => {
        const on = Boolean(i) === little
        node.className = 'setting-seg-btn' + (on ? ' is-on' : '')
        node.setAttribute('aria-pressed', String(on))
      })
      sync()
      const seg = el('div', 'setting-seg')
      seg.append(...kinds)
      const problem = el('div', 'start-status is-error', '')
      problem.setAttribute('role', 'status')
      const add = el('button', 'btn btn-primary', 'Add')
      add.type = 'submit'
      const no = button('Cancel', 'btn btn-secondary', () => close())
      form.append(input, seg, problem, add, no)
      form.addEventListener('submit', async event => {
        event.preventDefault()
        const name = input.value.trim()
        if (!name) return input.focus()
        add.disabled = true
        const res = await page.send({ type: 'person-add', name, little })
        add.disabled = false
        if (res.ok) return close()
        const code = res.data && res.data.error
        problem.textContent = ADDING[code] || 'That didn’t work. Try again.'
        if (code === 'room-full') { // They're on the list now, and eight are in.
          close()
          page.say(REFUSED[code])
        }
      })
      card.append(title, el('p', 'menu-body', 'Hafa TV remembers them. The name stays at home.'), form)
      const close = page.openSheet(opener, card, {
        stops: () => [input, ...kinds, add, no], still: () => Boolean(page.view() && page.view().before), focus: input,
      })
    }

    // ---- The screen before a game

    function mount(parent, before) {
      const wrap = el('div', 'before')
      const bar = el('div', 'player-bar-slot')
      const about = el('section', 'before-about')
      const art = el('div', 'before-art')
      art.append(page.drawing(before.game, before.pictures))
      const words = el('div', 'before-words')
      words.append(el('h1', 'before-title', before.title), el('p', 'before-goal', before.goal))
      about.append(art, words)
      const camera = el('div', 'before-camera')
      const who = el('section', 'before-who')
      const ask = el('h2', 'before-ask', '')
      const chips = el('div', 'who-chips')
      const turns = el('p', 'before-turns', '')
      const phones = el('div', 'before-phones')
      const phonesSay = el('p', 'before-phones-say', '')
      const mine = button('Play on this phone', 'btn btn-secondary', openWhose)
      phones.append(phonesSay, mine)
      who.append(ask, chips, turns, phones)
      const choices = el('div', 'before-choices')
      const starter = el('p', 'before-starter', '')
      const thumb = before.thumb ? page.thumb() : null
      wrap.append(bar, about, camera, who, choices, starter, ...(thumb ? [thumb] : []))

      const dock = el('div', 'start-dock')
      const status = el('div', 'start-status', '')
      status.setAttribute('role', 'status')
      const row = el('div', 'start-dock-row')
      const start = button('', 'kids-hero-btn before-start', () => { if (performance.now() - shown.at >= TAP_GUARD_MS) page.start(shown.game) })
      const label = el('span', 'kids-hero-label', 'Start')
      start.append(label, page.playMark())
      const back = button('Other games', 'dock-settings-btn before-back', () => page.setUp({ type: 'close-game', stage: page.view().stageNumber }))
      row.append(back, start)
      dock.append(status, row)
      parent.replaceChildren(wrap, el('div', 'secondary-stack name-editor-slot'), el('div', 'dock-slot'))
      shown = {
        id: before.game, parent, wrap, bar, camera, ask, chips, nodes: new Map(), turns, phones, phonesSay, mine, choices, choicesKey: '', choiceNodes: [],
        starter, dock, status, start, label, slot: parent.lastChild, whose: parent.children[1], barKey: '', game: null, at: performance.now(),
      }
      waiting.clear()
    }

    async function toggle(person, isIn) {
      const tap = { wanted: !(waiting.get(person)?.wanted ?? isIn), isHeard: false }
      waiting.set(person, tap)
      render()
      const res = await page.setUp({ type: tap.wanted ? 'person-in' : 'person-out', person })
      const isLast = waiting.get(person) === tap
      if (res.ok && !res.forgotten) {
        // The view that shows it is on its way. Without one for so long it's as the server says.
        tap.isHeard = true
        if (isLast) setTimeout(() => { if (waiting.get(person) === tap) { waiting.delete(person); render() } }, 1_500)
      } else {
        if (isLast) waiting.delete(person)
        const code = res.data && res.data.error
        if (!res.ok) page.say(REFUSED[code] || 'That didn’t work. Try again.')
        render()
      }
    }

    function syncChips(view, before) {
      const { you } = view
      const seats = view.players || []
      const list = you.isHost ? everybody(view) : everybody(view).filter(({ seat }) => seat)
      const nodes = new Map()
      for (const { key, person, who, seat } of list) {
        const isIn = Boolean(seat)
        const tap = waiting.get(person)
        if (tap && tap.isHeard && tap.wanted === isIn) waiting.delete(person)
        const looksIn = waiting.get(person)?.wanted ?? isIn
        const canTap = you.isHost && person
        let node = shown.nodes.get(key)
        if (!node || (node.nodeName === 'BUTTON') !== Boolean(canTap)) {
          const isNow = () => (page.view().players || []).some(one => one.person === person)
          node = canTap ? button('', '', () => toggle(person, isNow())) : el('div')
          node.append(page.art(who.avatar, ''), el('span', 'who-in', '\u2713'), el('span', 'who-name', ''))
          node.children[1].setAttribute('aria-hidden', 'true')
        }
        page.face(node.firstChild, (seat || who).avatar)
        node.className = 'who-chip' + (looksIn ? ' is-in' : '') + (seat && seat.away ? ' is-away' : '')
        node.style.borderColor = looksIn ? page.colorOf(seat || who) : ''
        const name = page.nameOf(who) + (seat && seat.id === you.id ? ' (You)' : '')
        if (node.lastChild.textContent !== name) node.lastChild.textContent = name
        if (canTap) {
          node.setAttribute('aria-pressed', String(looksIn))
          node.setAttribute('aria-label', name + (looksIn ? ', plays' : who.last ? ', played last time' : ''))
        }
        nodes.set(key, node)
      }
      if (you.isHost && seats.length < 8 && (before.camera || view.people)) {
        nodes.set('+guest', shown.nodes.get('+guest') || button('+ Guest', 'who-chip who-add', async () => {
          const res = await page.setUp({ type: 'guest-in' })
          if (!res.ok) page.say(REFUSED[res.data && res.data.error] || 'That didn’t work. Try again.')
        }))
      }
      if (before.canAdd) nodes.set('+person', shown.nodes.get('+person') || button('+ Person', 'who-chip who-add', openAdd))
      if ([...nodes.values()].some((node, i) => shown.chips.children[i] !== node) || shown.chips.children.length !== nodes.size) {
        const focused = document.activeElement
        shown.chips.replaceChildren(...nodes.values())
        if (focused && focused !== document.activeElement && shown.chips.contains(focused)) focused.focus({ preventScroll: true })
      }
      shown.nodes = nodes
      shown.ask.textContent = you.isHost ? 'Who’s playing?' : list.length > 0 ? 'Playing' : ''
    }

    function syncWords(view, before) {
      const { you } = view
      const byId = new Map((view.players || []).map(one => [one.id, one]))
      const names = ids => listed(ids.filter(id => byId.has(id)).map(id => page.nameOf(byId.get(id))))
      const [first, next, ...later] = before.turns
      shown.turns.hidden = !next
      shown.turns.replaceChildren(...(next ? [el('b', '', 'First '), names(first), el('b', '', ' Next '), names(next),
        ...(later.length > 0 ? [el('b', '', ' Then '), names(later.flat())] : []),
        ...(before.watch ? [el('b', '', ' ' + before.most + ' can play. '), names(before.watch) + (before.watch.length === 1 ? ' watches this one.' : ' watch this one.')] : [])] : []))

      const without = before.noPhone || []
      const asks = !before.camera && (without.length > 0 || (you.remote && Boolean(view.people)))
      shown.phones.hidden = !asks
      if (asks) {
        const many = without.length > 1
        shown.phonesSay.textContent = without.length === 0 ? 'This one is played on phones, and this phone is the remote.'
          : names(without) + (many ? ' need a phone each. They point the cameras at the TV.' : ' needs a phone. Point its camera at the TV.')
        shown.mine.hidden = !you.remote
      }
      shown.starter.hidden = you.isHost
      shown.starter.textContent = you.isHost ? '' : page.crownLine(view) + '. Watch the TV when it starts.'
    }

    function syncChoices(view, before, setup) {
      const rows = view.you.isHost && setup.chosen.id === before.game
        ? before.choices.map(key => setup.options.find(row => row.key === key)).filter(Boolean) : []
      const key = JSON.stringify(rows.map(row => [row.key, row.values]))
      if (shown.choicesKey !== key) {
        shown.choicesKey = key
        shown.choiceNodes = []
        shown.choices.replaceChildren(...rows.map(row => {
          const card = el('div', 'setting-row-card')
          const seg = el('div', 'setting-seg')
          for (const { value, label } of row.values) {
            const node = button(label, 'setting-seg-btn', () => page.setOption(before.game, row.key, value))
            shown.choiceNodes.push({ node, key: row.key, value })
            seg.append(node)
          }
          card.append(el('span', 'setting-row-label', row.key === 'people' ? 'Play' : row.label), seg)
          return card
        }))
      }
      for (const { node, key, value } of shown.choiceNodes) {
        const on = rows.find(row => row.key === key).value === value
        node.className = 'setting-seg-btn' + (on ? ' is-on' : page.isPending(before.game, key, value) ? ' is-pending' : '')
        node.setAttribute('aria-pressed', String(on))
      }
    }

    function syncDock(view, before, setup) {
      const { isHost } = view.you
      if (isHost !== (shown.dock.parentNode === shown.slot)) isHost ? shown.slot.append(shown.dock) : shown.dock.remove()
      if (!isHost) return
      const game = setup.games.find(one => one.id === before.game) || setup.chosen
      shown.game = game
      const { text, isError, isStarting, isFresh } = page.feedback()
      const without = (before.noPhone || []).length
      const canStart = game.ok && !isStarting && isFresh
      shown.start.disabled = !canStart
      shown.label.textContent = isStarting ? 'Starting\u2026' : isFresh ? 'Start' : 'One moment\u2026'
      shown.start.setAttribute('aria-label', shown.label.textContent + (isStarting || !isFresh ? '' : ' ' + before.title))
      const line = text || (game.ok ? (without > 0 ? 'Start now, and whoever has no phone sits out.' : '') : page.howToFix(game, view))
      shown.status.textContent = line
      shown.status.className = 'start-status' + (text && isError ? ' is-error' : '') + (line ? ' has-text' : '')
    }

    function render(parent = shown && shown.parent) {
      const view = page.view()
      if (!parent || !view || !view.before) return
      const { before, you } = view
      if (!shown || shown.id !== before.game || !parent.contains(shown.wrap)) mount(parent, before)
      const barKey = JSON.stringify([you, view.people ? 1 : 0])
      if (shown.barKey !== barKey) {
        shown.barKey = barKey
        shown.bar.replaceChildren(page.bar(view))
        const row = whoseRow(view)
        shown.whose.replaceChildren(...(row ? [row] : []))
      }
      if (before.camera) page.cameraRow(shown.camera, view)
      // What's fine stands last, and what somebody has to do first.
      const isFine = Boolean(view.house && ['ready', 'on'].includes(view.house.doing))
      shown.camera.className = 'before-camera' + (isFine ? ' is-fine' : '')
      const setup = page.setup(view)
      syncChips(view, before)
      syncWords(view, before)
      syncChoices(view, before, setup)
      syncDock(view, before, setup)
    }

    return { render, gone() { shown = null }, kept, remember, openWhose, whoseRow, askWho, remoteMark, sync: () => { if (shown) render() } }
  }

  root.HafaWho = { create }
}(typeof window !== 'undefined' ? window : globalThis))
