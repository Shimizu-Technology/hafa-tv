import { box, button, initial, listCard, listRow, node, switchRow } from './parts.js'
import { can } from './rights.js'

// The people of the house: who's in tonight, over the games on Play, and the sheets where somebody is written down,
// changed or taken off the list. The games service keeps the list (games/people.mjs). With an older one it's `off`, and
// nothing of this shows.
//
//   place            goes above the games
//   isIn(player)     whether that player of the room is one of those who play here, by name and animal
//   refresh(), stop()

const PEOPLE_POLL_MS = 3_000
const PEOPLE_OFF_MS = 5 * 60_000
const PEOPLE_MOST = 12
const PEOPLE_SEATS = 8
const PEOPLE_SURE_MS = 4_000

export function housePeople({ api, awake, viewer, openModal, closeModal, onAccessLost, toast, onChange }) {
  const place = node('section', '', 'games-people')
  place.hidden = true
  place.setAttribute('aria-label', 'Who’s playing?')
  const title = node('h2', 'Who’s playing?')
  const change = button('Change the list', event => openList(event.currentTarget), 'games-people-change')
  change.dataset.control = 'people-list'
  const head = node('div', '', 'games-people-head')
  head.append(title, change)
  const words = node('p', '', 'details')
  const chips = node('div', '', 'games-people-chips')
  const guest = button('+ Guest', () => void send('guest', {}), 'games-person is-new')
  guest.dataset.control = 'people-guest'
  const add = button('+ Person', event => openPerson(event.currentTarget), 'games-person is-new')
  add.dataset.control = 'people-add'
  place.append(head, words, chips)

  let people = null // { off } or { off, people, guests }
  let failed = false
  let timer = null
  let looking = false
  let stopped = false
  let turn = 0 // What was asked before or during a change says nothing any more.
  let sends = 0
  let clock = 0
  const made = new Map() // What a change that went through has made true, by person: { isIn, at }.
  const going = new Set() // People whose change is on its way.
  let sheet = null
  const tapped = new Map() // What was tapped and nobody has answered yet, by person.
  const nodes = new Map()

  function hear(answer) {
    people = answer
    failed = false
    draw()
  }

  // Two changes on their way can reach the games the other way round, or be answered so. Then an answer may not know of the
  // other one: what has gone through since it was asked for (`at`) is put into it.
  function withMade(all, at) {
    const now = person => { const one = made.get(person); return one && one.at > at ? one.isIn : null }
    return { ...all, people: all.people.map(one => ({ ...one, in: now(one.person) ?? one.in })), guests: all.guests.filter(person => now(person) !== false) }
  }

  async function look() {
    clearTimeout(timer)
    if (stopped) return
    if (!looking && awake() && can(viewer, 'games')) {
      looking = true
      const mine = turn
      try {
        const answer = await api('/api/games/people')
        if (!stopped && mine === turn) hear(answer)
      } catch (error) {
        if (!stopped && error.message === 'access-denied') await onAccessLost()
        else if (!stopped && !people) failed = true
      } finally {
        looking = false
      }
      if (stopped) return
    }
    clearTimeout(timer)
    timer = setTimeout(look, people?.off && !failed ? PEOPLE_OFF_MS : PEOPLE_POLL_MS)
  }

  // Answered. A newer tap on the same person still waits for its own answer.
  const settle = (person, tap) => { if (tapped.get(person) === tap) tapped.delete(person) }

  // True when it went through. `says` is where a sheet puts why not. Without one it's the toast.
  async function send(what, body, says = null) {
    turn += 1
    sends += 1
    const mine = sends
    const at = ++clock
    const tap = tapped.get(body.person)
    try {
      const answer = await api('/api/games/people/' + what, body)
      if (stopped) return true
      turn += 1
      if (what === 'in' || what === 'out') made.set(body.person, { isIn: what === 'in', at: ++clock })
      const isLast = mine === sends
      settle(body.person, tap)
      hear(withMade(isLast || !people ? answer : people, at))
      if (!isLast) void look() // And then what's true, from the house itself.
      return true
    } catch (error) {
      if (stopped) return false
      turn += 1
      settle(body.person, tap)
      draw()
      if (error.message === 'access-denied') await onAccessLost()
      else if (says) says.textContent = whyNot(error)
      else toast({ text: whyNot(error), tone: 'bad' })
      void look()
      return false
    }
  }

  function whyNot(error) {
    if (error.status === undefined) return 'Can’t reach Hafa TV. Try again.'
    switch (error.message) {
      case 'room-full': return 'Eight can play. Somebody has to sit out first.'
      case 'house-full': return 'Twelve are on the list. Take somebody off it first.'
      case 'bad-person': return 'Use up to 12 letters or numbers.'
      case 'name-taken': return 'Somebody has that name already.'
      case 'not-saved': return 'Hafa TV couldn’t save that, so nothing changed. Try again in a moment.'
      case 'unknown-person': return 'They aren’t on the list any more.'
      case 'slow-down': return 'Wait a minute and try again.'
      default: return 'The games service isn’t answering. Try again in a moment.'
    }
  }

  // In, or out again. It shows at once what was tapped, and then what Hafa TV says.
  function toggle(person, isIn) {
    const wanted = !(tapped.get(person)?.wanted ?? isIn)
    tapped.set(person, { wanted })
    draw()
    void follow(person)
  }

  // One after the other: an Out on its way is answered before the In after it goes out, so the last tap is what counts.
  async function follow(person) {
    if (going.has(person)) return
    going.add(person)
    while (!stopped && tapped.has(person)) await send(tapped.get(person).wanted ? 'in' : 'out', { person })
    going.delete(person)
  }

  function chipOf(key, name, onTap) {
    if (nodes.get(key)?.name === name) return nodes.get(key).element
    const element = button('', onTap, 'games-person')
    element.dataset.control = 'person:' + key
    element.append(initial(name), node('span', name, 'games-person-name'))
    nodes.set(key, { name, element })
    return element
  }

  function draw() {
    drawChips()
    onChange()
  }

  function drawChips() {
    place.hidden = !people || people.off
    if (place.hidden) return
    const house = [...people.people].sort((a, b) => Number(b.last) - Number(a.last))
    const list = [
      ...house.map(({ person, name, in: isIn, last }) => {
        const element = chipOf(person, name, () => toggle(person, people.people.find(one => one.person === person)?.in))
        const on = tapped.get(person)?.wanted ?? isIn
        element.setAttribute('aria-pressed', String(on))
        element.setAttribute('aria-label', name + (on ? ', plays' : last ? ', played last time' : ''))
        return element
      }),
      ...people.guests.map((person, i) => {
        const element = chipOf(person, people.guests.length > 1 ? 'Guest ' + (i + 1) : 'Guest', () => toggle(person, true))
        element.setAttribute('aria-pressed', String(tapped.get(person)?.wanted ?? true))
        return element
      })
    ]
    const count = house.filter(one => one.in).length + people.guests.length
    guest.hidden = count >= PEOPLE_SEATS || house.length === 0
    add.hidden = house.length >= PEOPLE_MOST
    change.hidden = house.length === 0
    words.textContent = house.length === 0 ? 'Write down who lives here, once. Then one tap says who plays, and the TV keeps score by name.' : ''
    const all = [...list, guest, add]
    if (all.length !== chips.children.length || all.some((element, i) => chips.children[i] !== element)) {
      const focused = document.activeElement
      chips.replaceChildren(...all)
      if (focused !== document.activeElement && chips.contains(focused)) focused.focus({ preventScroll: true })
    }
  }

  // ---- The sheets

  function open(opener, content, focus) {
    sheet = content
    openModal(opener, content, { needs: 'games', discard: () => { if (sheet === content) sheet = null }, focus })
  }
  function closeSheet() {
    if (sheet) closeModal(sheet)
    sheet = null
  }
  function heading(text) {
    const element = node('h2', text)
    element.id = 'dialog-title'
    element.tabIndex = -1
    return element
  }

  function openList(opener) {
    const top = heading('Who lives here')
    const rows = people.people.map(one => {
      const row = listRow({
        picture: initial(one.name), title: one.name, details: one.little ? 'Kid. The games help a little.' : '', value: 'Change',
        onTap: () => { closeSheet(); openPerson(change, one) }
      })
      row.dataset.control = 'change:' + one.person
      return row
    })
    const medals = medalsRow()
    const content = box(top, listCard(...rows), ...(medals ? [listCard(medals)] : []), node('p', 'The names stay at home. Family off island never sees them.', 'details'))
    content.classList.add('people-sheet')
    open(opener, content, () => top.focus({ preventScroll: true }))
  }

  // Whether the TV counts who has won tonight. Nothing of it with a game server that doesn't.
  function medalsRow() {
    if (typeof people.medals !== 'boolean') return null
    const row = switchRow({ title: 'Medals for tonight', details: 'The TV shows who has won how many games.', onSwitch: async on => {
      row.update(people.medals, true)
      await send('medals', { on })
      row.update(people.medals)
    } })
    row.element.dataset.control = 'people-medals'
    row.update(people.medals)
    return row.element
  }

  // Somebody new, or `one` of the list.
  function openPerson(opener, one = null) {
    const top = heading(one ? 'Change ' + one.name : 'Who is it?')
    const form = node('form', '', 'stack')
    const label = node('label', 'Name')
    const field = node('input')
    field.maxLength = 12
    field.autocomplete = 'off'
    field.value = one?.name ?? ''
    field.dataset.control = 'person-name'
    label.append(field)
    let little = one?.little ?? false
    const kinds = node('div', '', 'games-values')
    kinds.role = 'group'
    kinds.setAttribute('aria-label', 'Grown-up or kid')
    const buttons = [false, true].map(isLittle => button(isLittle ? 'Kid' : 'Grown-up', () => { little = isLittle; sync() }, 'games-value'))
    const sync = () => buttons.forEach((element, i) => element.setAttribute('aria-pressed', String(Boolean(i) === little)))
    sync()
    kinds.append(...buttons)
    const says = node('p', '', 'details')
    says.role = 'status'
    const save = button(one ? 'Save' : 'Add', () => {}, 'primary')
    save.type = 'submit'
    save.dataset.control = 'person-save'
    form.append(label, kinds, node('p', 'The games help a kid a little.', 'details'), says, save)
    if (one) form.append(removeButton(one, says))
    const content = box(top, form)
    content.classList.add('people-sheet')
    form.addEventListener('submit', async event => {
      event.preventDefault()
      const name = field.value.trim()
      if (!name) return field.focus()
      save.disabled = true
      const done = await send(one ? 'change' : 'add', one ? { person: one.person, name, avatar: one.avatar, little } : { name, little }, says)
      save.disabled = false
      if (done && sheet === content) closeSheet()
    })
    open(opener, content, () => (one ? top : field).focus({ preventScroll: true }))
  }

  function removeButton({ person, name }, says) {
    const text = 'Take ' + name + ' off the list'
    let sure = null
    const remove = button(text, async () => {
      if (sure === null) {
        remove.textContent = 'Tap again to do it'
        sure = setTimeout(() => { sure = null; remove.textContent = text }, PEOPLE_SURE_MS)
        return
      }
      clearTimeout(sure)
      sure = null
      remove.disabled = true
      const mine = sheet
      if (await send('remove', { person }, says)) return void (sheet === mine && closeSheet())
      remove.disabled = false
      remove.textContent = text
    }, 'danger')
    remove.dataset.control = 'person-remove'
    return remove
  }

  void look()
  return {
    place,
    isIn: ({ name, avatar }) => Boolean(name) && !place.hidden && people.people.some(one => one.in && one.name === name && one.avatar === avatar),
    refresh: () => void look(),
    stop() {
      stopped = true
      clearTimeout(timer)
      closeSheet()
    }
  }
}
