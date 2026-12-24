import { photoImagePath } from './photo-changes.js'

const GAME_KIND_CHOICES = [
  ['person', 'Person', 'Who is it?'],
  ['place', 'Place', 'Where is it?'],
  ['event', 'Event', 'What was it?']
]
const GAME_NAME_LIMIT = 30
const GAME_NAMES_NEEDED = 4
const GAME_NAME_CHIPS = 12
const GAME_ERRORS = {
  'invalid-game-kind': 'Choose Person, Place or Event.',
  'invalid-game-name': 'Enter a name with 1 to 30 characters. If you pasted it, type it instead.',
  'invalid-game-year': 'Enter a year like 1998, or choose Not sure.',
  'photo-not-shown': 'This photo was hidden or deleted, so the games can’t use it.',
  'too-many-game-photos': 'The games can hold 300 photos. Take one out before adding another.',
  'game-photos-unavailable': 'Photos for games aren’t set up on this Hafa TV.',
  'not-found': 'This photo was deleted.',
  'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
  'slow-down': 'Wait a minute and try again.'
}

const gameNameLength = name => [...name].length
const gameMarkText = ({ name, year }) => name + ' · ' + (year ?? 'year not sure')
const gameSameMark = (a, b) => Boolean(a && b) && a.kind === b.kind && a.name === b.name && a.year === b.year
const gameTidyName = name => name.normalize('NFC').trim().replace(/\s+/g, ' ')
const gameCanBeUsed = photo => photo?.state === 'shown' && !photo.fileMissing

function gameStateText(photo) {
  if (photo.state === 'hidden') return 'Not in the games while it’s hidden.'
  return {
    ready: 'In the games.',
    preparing: 'Getting it ready for the games…',
    stuck: 'Couldn’t get this photo ready for the games. Trying again by itself.',
    resting: 'Not in the games while it isn’t playing on the TV.'
  }[photo.game.state]
}

// "3 people, 5 places": a game asks who or where, and needs other answers of the same kind.
function gameNameCounts(marks) {
  const words = { person: ['person', 'people'], place: ['place', 'places'], event: ['event', 'events'] }
  return GAME_KIND_CHOICES.map(([kind]) => {
    const count = new Set(marks.filter(mark => mark.kind === kind).map(mark => mark.name)).size
    return count + ' ' + words[kind][count === 1 ? 0 : 1]
  }).join(', ')
}

/**
 * "Use in games", for whoever may edit photos and albums: a panel under one photo, and a dialog that goes through several in a row.
 * `photos()` gives the latest list, `find(id)` one photo in it, and `refresh()` reads the list again.
 */
export function gamePhotosPanel({
  node, box, button, api, notify, photos, find, refresh, openModal, closeModal, setDialogBusy, onAccessLost
}) {
  const skipped = new Set()
  let lastKind = null

  const start = button('Photos for games', () => openOverview(start))
  start.dataset.control = 'game-photos'
  start.hidden = true

  const warning = node('p', 'The games couldn’t be updated. A photo or name you just changed, hid or took out may still show in a game for up to 10 minutes.', 'inline-error')
  warning.setAttribute('role', 'status')
  warning.hidden = true

  const marked = () => photos().filter(photo => photo.game)
  const next = () => photos().filter(photo =>
    gameCanBeUsed(photo) && photo.plays && !photo.game && !skipped.has(photo.id))

  function actionRow(...controls) {
    const row = node('div', '', 'actions')
    row.append(...controls)
    return row
  }

  function dialogTitle(text) {
    const title = node('h2', text)
    title.id = 'dialog-title'
    return title
  }

  function picture(photo, size) {
    const image = node('img', '', size === 'thumb' ? 'game-photo-thumb' : 'game-photo-picture')
    image.alt = ''
    image.decoding = 'async'
    if (size === 'thumb') image.loading = 'lazy'
    image.src = photoImagePath(photo, size)
    return image
  }

  // A reply that says what was asked for is already true counts as done: the first one got lost.
  async function send(id, action, data, done) {
    const saved = (game, behind) => {
      if (behind) warning.hidden = false
      return { game, behind }
    }
    try {
      const { game, gamesBehind } = await api('/api/photos/' + id + '/' + action, data)
      if (!start.isConnected) return { gone: true } // The page went on to something else meanwhile.
      return saved(game, gamesBehind)
    } catch (error) {
      if (!start.isConnected) return { gone: true }
      if (error.message === 'game-photo-changed' && done(error.current)) return saved(error.current, error.gamesBehind)
      if (error.message === 'access-denied') {
        await onAccessLost()
        return { gone: true }
      }
      return { error }
    }
  }

  function keep(id, game) {
    const photo = find(id)
    if (photo) photo.game = game
    refresh()
  }

  function errorText(error) {
    if (error.status === undefined) return 'Couldn’t confirm whether this was saved. Try again.'
    return GAME_ERRORS[error.message] ?? 'Couldn’t save this change. Try again.'
  }

  function openOverview(opener) {
    const marks = marked()
    const left = next().length
    const close = button('Close', () => closeModal(content))
    const add = button(left === 1 ? 'Add 1 photo' : 'Go through ' + left + ' photos', () => openForm(opener), 'primary')
    const again = button('Go through skipped photos again', () => {
      skipped.clear()
      openForm(opener)
    })
    const list = node('div', '', 'game-photo-list stack')
    for (const photo of marks) {
      const row = button('', () => openForm(opener, photo), 'game-photo-row')
      const words = node('span', '', 'game-photo-words')
      words.append(node('span', gameMarkText(photo.game)))
      if (photo.game.state !== 'ready') words.append(node('span', gameStateText(photo), 'details'))
      row.append(picture(photo, 'thumb'), words)
      list.append(row)
    }
    const actions = actionRow(close)
    if (left) actions.append(add)
    else if (skipped.size) actions.append(again)
    const content = box(dialogTitle('Photos for games'),
      node('p', 'Some games ask who or where a photo is, or what year it was. They only use the photos you choose here.'))
    if (marks.length) {
      content.append(node('p', gameNameCounts(marks.map(photo => photo.game)) +
        '. A game needs at least ' + GAME_NAMES_NEEDED + ' different names of one kind.', 'details'), list)
    }
    if (!left) content.append(node('p', skipped.size ? 'You’ve gone through every photo on the TV.'
      : marks.length ? 'Every photo on the TV is already in the games.' : 'No photos are playing on the TV yet.', 'details'))
    content.append(actions)
    openModal(opener, content, { focus: () => (left ? add : close).focus() })
  }

  // With a photo: that one, and if the games can't use it now, only to take it out. Without: the next
  // one that isn't in the games yet, until there are none.
  function openForm(opener, only = null) {
    const several = !only
    const editing = Boolean(only?.game)
    const fixed = editing && !gameCanBeUsed(only)
    let photo = null
    let version = 0
    let kind = null
    let busy = false
    let sending = null // What was typed when Save was tapped. It stays as it is until the reply.
    let added = 0

    const title = dialogTitle('')
    const progress = node('p', '', 'details')
    progress.hidden = !several
    const frame = node('div', '', 'game-photo-frame')
    const kinds = node('div', '', 'actions tv-choices')
    kinds.setAttribute('role', 'group')
    kinds.setAttribute('aria-label', 'Person, place or event')
    const kindButtons = GAME_KIND_CHOICES.map(([value, label]) => {
      const control = button(label, () => {
        if (busy) return
        choose(value)
        say('')
      })
      control.dataset.control = 'game-kind:' + value
      return control
    })
    kinds.append(...kindButtons)
    const nameWords = node('span')
    const name = node('input')
    name.autocomplete = 'off'
    name.enterKeyHint = 'done'
    name.addEventListener('input', () => {
      if (busy) name.value = sending.name
      else say('')
    })
    name.maxLength = GAME_NAME_LIMIT * 2 // Letters are counted when saving. Some take two places here.
    const nameLabel = node('label')
    nameLabel.append(nameWords, name)
    const chips = node('div', '', 'actions tv-choices')
    chips.setAttribute('role', 'group')
    chips.setAttribute('aria-label', 'Names used before')
    const year = node('input')
    year.autocomplete = 'off'
    year.inputMode = 'numeric'
    year.maxLength = 4
    const yearLabel = node('label')
    yearLabel.append(node('span', 'What year was it?'), year)
    const unsure = button('Not sure', () => {
      if (busy) return
      year.value = ''
      drawYear()
    })
    const yearRow = node('div', '', 'game-photo-year tv-choices')
    yearRow.append(yearLabel, unsure)
    const yearHint = node('p', '', 'details')
    const message = node('p', '', 'inline-error')
    message.setAttribute('role', 'status')
    message.hidden = true
    const save = node('button', '', 'primary')
    save.type = 'submit'
    save.dataset.singleTap = ''
    const back = button(several ? 'Done' : 'Cancel', () => {
      if (busy) return
      if (several && added) notify(added === 1 ? '1 photo added to the games.' : added + ' photos added to the games.')
      closeModal(form)
    })
    const skip = button('Skip', () => {
      if (busy) return
      skipped.add(photo.id)
      advance()
    })
    const actions = fixed ? actionRow() : actionRow(save)
    if (several) actions.append(skip)
    actions.append(back)
    if (editing) actions.append(button('Take out of games', () => void remove(), 'danger'))
    const form = node('form')
    if (fixed) form.append(title, frame, node('p', gameMarkText(only.game)), node('p', gameStateText(only), 'details'), message, actions)
    else form.append(title, progress, frame, kinds, nameLabel, chips, yearRow, yearHint, message, actions)
    form.addEventListener('submit', event => {
      event.preventDefault()
      void submit()
    })
    year.addEventListener('input', () => {
      if (busy) year.value = sending.year
      drawYear()
    })

    function say(text) {
      message.textContent = text
      message.hidden = !text
    }

    function drawYear() {
      unsure.setAttribute('aria-pressed', String(!year.value.trim()))
    }

    function drawSave() {
      save.textContent = busy ? 'Saving…' : several ? 'Save and next' : 'Save'
      save.setAttribute('aria-disabled', String(busy))
    }

    function choose(value) {
      kind = value
      for (const [index, [choice]] of GAME_KIND_CHOICES.entries()) {
        kindButtons[index].setAttribute('aria-pressed', String(choice === kind))
      }
      nameWords.textContent = GAME_KIND_CHOICES.find(([choice]) => choice === kind)?.[2] ?? 'Name'
      const uses = new Map()
      for (const { game } of marked()) if (game.kind === kind) uses.set(game.name, (uses.get(game.name) ?? 0) + 1)
      const names = [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, GAME_NAME_CHIPS)
      chips.replaceChildren(...names.map(([used]) => button(used, () => {
        if (busy) return
        name.value = used
        say('')
      })))
      chips.hidden = !names.length
    }

    function fill(game) {
      version = game?.version ?? 0
      choose(game?.kind ?? lastKind)
      name.value = game?.name ?? ''
      year.value = String((game ? game.year : photo.takenYear) ?? '')
      yearHint.textContent = !game && photo.takenYear !== null
        ? 'From the photo’s date. Change it if this is a picture of an older photo.' : ''
      yearHint.hidden = !yearHint.textContent
      drawYear()
    }

    function show(value) {
      photo = value
      title.textContent = fixed ? 'Photo for games' : photo.game ? 'Edit for games' : 'Use in games'
      frame.replaceChildren(picture(photo, 'full'))
      say('')
      drawSave()
      fill(photo.game)
    }

    function advance() {
      const waiting = next()
      if (!waiting.length) {
        openOverview(opener)
        return false
      }
      progress.textContent = (added ? added + ' added. ' : '') + (waiting.length === 1 ? 'Last one.' : waiting.length + ' to go.')
      show(waiting[0])
      return true
    }

    function working(value) {
      busy = value
      sending = { name: name.value, year: year.value }
      setDialogBusy(value, form)
      drawSave()
    }

    // Someone else got there first. Show what they saved and let this person decide.
    function conflict(current) {
      version = current?.version ?? 0
      say(current ? 'Someone else just saved “' + gameMarkText(current) + '”. Save again to replace it.'
        : 'Someone else just took this photo out of the games. Save again to put it back.')
    }

    async function submit() {
      if (busy) return
      const wanted = { kind, name: gameTidyName(name.value), year: year.value.trim() === '' ? null : Number(year.value) }
      if (!kind) return say(GAME_ERRORS['invalid-game-kind'])
      if (!wanted.name || gameNameLength(wanted.name) > GAME_NAME_LIMIT) {
        say(GAME_ERRORS['invalid-game-name'])
        name.focus()
        return
      }
      if (wanted.year !== null && !/^\d{4}$/.test(year.value.trim())) {
        say(GAME_ERRORS['invalid-game-year'])
        year.focus()
        return
      }
      say('')
      working(true)
      const { id } = photo
      const { game, behind, error, gone } = await send(id, 'games', { version, ...wanted }, current => gameSameMark(current, wanted))
      working(false)
      if (gone) return
      if (error) {
        if (error.message === 'game-photo-changed') conflict(error.current)
        else say(errorText(error))
        if (error.status !== undefined) refresh()
        return
      }
      lastKind = kind
      keep(id, game)
      if (several) {
        added++
        const typing = [name, year].includes(document.activeElement)
        if (advance() && typing) name.focus() // The phone's keyboard stays up only if it already was.
        return
      }
      closeModal(form)
      notify(!editing ? 'Added to the games.' : behind
        ? 'Saved, but the games couldn’t be updated. A game may still show the old name or year for up to 10 minutes.' : 'Saved.')
    }

    async function remove() {
      if (busy) return
      say('')
      working(true)
      const { error, gone } = await takeOut(photo.id, version)
      working(false)
      if (gone) return
      if (error?.message === 'game-photo-changed') {
        version = error.current.version
        say('Someone else just saved “' + gameMarkText(error.current) + '”. Tap Take out again to remove it.')
      } else if (error) say(errorText(error))
      else closeModal(form)
    }

    if (several ? advance() : (show(only), true)) {
      openModal(opener, form, { focus: () => (fixed ? back : several || kind ? name : kindButtons[0]).focus() })
    }
  }

  async function takeOut(id, version) {
    const result = await send(id, 'games-remove', { version }, current => !current)
    if (!result.error && !result.gone) {
      keep(id, null)
      notify(result.behind ? 'Taken out, but the games couldn’t be updated. A game may still show it for up to 10 minutes.'
        : 'Taken out of the games.')
    }
    return result
  }

  function render(section, photo) {
    const useful = photo && photo.game !== undefined && (photo.game || gameCanBeUsed(photo))
    section.hidden = !useful
    const key = useful ? JSON.stringify([photo.id, photo.state, photo.game]) : ''
    if (section.dataset.game === key) return
    section.dataset.game = key
    const active = section.contains(document.activeElement) && document.activeElement.dataset.control
    section.replaceChildren()
    if (!useful) return
    const id = photo.id
    const control = (key, label, action, className) => {
      const made = button(label, action, className)
      made.dataset.control = key
      return made
    }
    section.append(node('h2', 'Games'))
    if (!photo.game) {
      section.append(node('p', 'Let the games ask who or where this is, or what year it was.', 'details'),
        actionRow(control('game-use', 'Use in games', event => openForm(event.currentTarget, find(id) ?? photo))))
    } else {
      const { version } = photo.game
      const error = node('p', '', 'inline-error')
      error.setAttribute('role', 'status')
      error.hidden = true
      let busy = false
      const edit = control('game-use', 'Edit', event => openForm(event.currentTarget, find(id) ?? photo))
      const remove = control('game-remove', 'Take out of games', async () => {
        if (busy) return
        busy = true
        error.hidden = true
        const result = await takeOut(id, version)
        busy = false
        if (!result.error) return
        error.textContent = result.error.message === 'game-photo-changed'
          ? 'Someone else just changed this. Check it and try again.' : errorText(result.error)
        error.hidden = false
        if (result.error.status !== undefined) refresh()
      }, 'danger')
      section.append(node('p', gameMarkText(photo.game)), node('p', gameStateText(photo), 'details'), error,
        gameCanBeUsed(photo) ? actionRow(edit, remove) : actionRow(remove))
    }
    if (active) {
      const controls = Array.from(section.querySelectorAll('[data-control]'))
      const same = controls.find(item => item.dataset.control === active) ?? controls[0]
      same?.focus({ preventScroll: true })
    }
  }

  return {
    start,
    warning,
    render,
    renderStart(behind) {
      start.hidden = !photos().some(photo => photo.game !== undefined)
      warning.hidden = !behind
    }
  }
}
