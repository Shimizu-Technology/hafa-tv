// What people can do with their photos: the "…" menu, the questions before a big step,
// and changing many photos in one go, with Undo and a list of what didn't work.

const PHOTO_CHANGES = {
  hide: { busy: 'Hiding', done: 'hidden', verb: 'hide', undo: 'restore', from: ['shown'] },
  restore: { busy: 'Restoring', done: 'restored', verb: 'restore', undo: 'hide', from: ['hidden'] },
  delete: { busy: 'Deleting', done: 'moved to Recently deleted', verb: 'delete', undo: 'undelete', from: ['shown', 'hidden', 'waiting', 'skipped'] },
  undelete: { busy: 'Restoring', done: 'restored', verb: 'restore', undo: 'delete', from: ['deleted'] },
  remove: { busy: 'Deleting', done: 'deleted for good', verb: 'delete for good', from: ['deleted'] }
}
const HIDE_WITHOUT_ASKING = 20
const SECOND_TAP = 1000 // For this long after a "for good" question opens, its last button does nothing.
const PLAIN_BACKGROUND = 'No other photo is playing, so the TV will show the plain background.'
const STAYS_IN_LIBRARY = 'This only removes it from Hafa TV. It stays in your photo library.'

const PHOTO_ICONS = {
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  hide: 'M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 8.5 4 10 7a15 15 0 0 1-3 4M6.5 6.6A15 15 0 0 0 2 12c1.5 3 5 7 10 7a9.5 9.5 0 0 0 4.5-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  restore: 'M4 9h10a6 6 0 0 1 0 12H9M4 9l4-4M4 9l4 4',
  album: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6M9 13h6',
  left: 'M4 5v5h5M4.5 10a8 8 0 1 1-.3 5',
  right: 'M20 5v5h-5M19.5 10a8 8 0 1 0 .3 5',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5'
}

export function photoIcon(name) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('class', 'photo-icon')
  icon.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', PHOTO_ICONS[name])
  icon.append(line)
  return icon
}

const thesePhotos = count => count === 1 ? 'this photo' : photosText(count)
const photosText = count => count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos'
export const daysLeftText = days => days < 1 ? 'Goes today' : days === 1 ? '1 day left' : days + ' days left'

// For the question before deleting. A photo only has `game` while it's chosen for the games.
export function leavesGamesText(photos) {
  const chosen = photos.filter(photo => photo.game).length
  if (!chosen) return null
  if (photos.length === 1) return 'It leaves the games too, and has to be chosen for them again if you restore it.'
  const [which, leave, have, it] = chosen === 1 ? ['The photo', 'leaves', 'has', 'it'] : ['The ' + chosen + ' photos', 'leave', 'have', 'them']
  return which + ' chosen for the games ' + leave + ' those too, and ' + have + ' to be chosen again if you restore ' + it + '.'
}

const photoFullDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Pacific/Guam'
})

export function photoOrigin(photo) {
  return 'Added' + (photo.addedBy ? ' by ' + photo.addedBy : '') + (photo.fromLibrary ? ' from your photo library' : '') +
    ' on ' + photoFullDate.format(photo.added ?? 0)
}

export const photoImagePath = (photo, size) => '/api/photos/' + photo.id + '/' + size + (photo.turned ? '?turned=' + photo.turned : '')

export function photoDownload(node, photo) {
  const link = node('a', '', 'button-link')
  link.href = photoImagePath(photo, 'full')
  link.download = 'hafa-tv-' + new Date(photo.added ?? 0).toISOString().slice(0, 10) + '-' + photo.id.slice(0, 4) + '.jpg'
  link.dataset.control = 'download:' + photo.id
  link.append(photoIcon('download'), node('span', 'Download'))
  return link
}

// `now()` gives the page's current photos and album choice, `applied` puts an answer on the page,
// `say` shows a line at the bottom with an optional button.
export function photoChanges({
  node, button, status, box, api, run, notify, problem, changeNumber, now, isCurrent, mayRemoveForGood, openModal, closeModal,
  confirmEmptyTv, applied, say, reload, onAccessLost, onBusy, changeOne, askDeleteOne, addOneToAlbum
}) {
  let busy = false
  const find = id => now().photos.find(photo => photo.id === id)
  const playing = photo => photo.state === 'shown' && photo.plays !== false && !photo.fileMissing

  function leavesNothingPlaying(photos) {
    const leaving = new Set(photos.map(({ id }) => id))
    const playingNow = now().photos.filter(playing)
    return playingNow.length > 0 && playingNow.every(({ id }) => leaving.has(id))
  }

  const problemText = error => error.reason ? error.reason + ' This may not have gone through. Try again.'
    : problem[error.message] ?? problem['try-again']

  // Tapping again after no answer came asks for the same change, so the answer still says what it
  // changed, for Undo. Once a newer list is here, that shows what happened, and it's a new change.
  let lost = null
  async function change(path, data) {
    const content = path + JSON.stringify(data)
    const { list } = now()
    if (lost?.content !== content || lost.list !== list) lost = { content, list, number: changeNumber() }
    try {
      const reply = await api(path, data, lost.number)
      lost = null
      return reply
    } catch (error) {
      if (error.status !== undefined) lost = null
      throw error
    }
  }

  // Without a question on the screen the problem is said at the bottom, also when the page has changed meanwhile.
  function tellProblem(error) {
    if (isCurrent()) say(problemText(error))
    else if (error.reason) notify(problemText(error))
  }

  function setBusy(text) {
    busy = text !== null
    onBusy(text)
  }

  // Runs a change from an open question. Closing it meanwhile is fine: the change goes on, and `run` still says a problem.
  function runFrom(content, { control, label = control, busyLabel, cancel, others = [], error }, step) {
    if (busy) return
    const before = label.textContent
    void run(control, error, async () => {
      label.textContent = busyLabel
      cancel.textContent = 'Close'
      for (const other of others) other.disabled = true
      try { await step(() => closeModal(content)) } catch (failure) {
        if (failure.message !== 'access-denied') throw failure
        closeModal(content) // The page has already said what changed.
        if (isCurrent()) await onAccessLost()
      } finally {
        label.textContent = before
        cancel.textContent = 'Cancel'
        for (const other of others) other.disabled = other.dataset.full !== undefined
      }
    })
  }

  // The button that deletes for good is never where the finger just was: Cancel takes that place,
  // and if that's not enough, some space above or below the buttons moves them away.
  function keepClear(tapped, confirm, cancel, actions) {
    const near = 8
    const inTheWay = () => {
      const place = confirm.getBoundingClientRect?.()
      return place && place.left < tapped.right + near && place.right > tapped.left - near &&
        place.top < tapped.bottom + near && place.bottom > tapped.top - near
    }
    for (let space = 0; space <= 160; space += 16) {
      for (const order of [[cancel, confirm], [confirm, cancel]]) {
        actions.replaceChildren(...order)
        for (const [above, below] of space ? [[space, 0], [0, space]] : [[0, 0]]) {
          if (space) {
            actions.style.marginTop = above + 'px'
            actions.style.marginBottom = below + 'px'
          }
          if (!inTheWay()) return
        }
      }
    }
  }

  // Every question looks the same: what happens, a way back, and the button that does it.
  // With `tapped`, where the button was that opened it, it's a question about "for good".
  function ask(opener, { title, lines, label, busyLabel, danger = true, tapped, act }) {
    const heading = node('h2', title)
    heading.id = 'dialog-title'
    const error = status()
    const cancel = button('Cancel', () => closeModal(content))
    const confirm = button(label, () => runFrom(content, { control: confirm, busyLabel, cancel, error }, act), danger ? 'danger' : 'primary')
    const actions = node('div', '', 'actions')
    actions.append(cancel, confirm)
    const content = box(heading, ...lines.filter(Boolean).map(line => node('p', line)), error, actions)
    openModal(opener, content, { focus() {
      if (tapped) keepClear(tapped, confirm, cancel, actions)
      cancel.focus()
    } })
    if (!tapped) return
    confirm.disabled = true
    setTimeout(() => { confirm.disabled = false }, SECOND_TAP)
  }

  function askEmptyTv(opener, act) {
    confirmEmptyTv(opener, {
      formatError: problemText,
      onAccessLost,
      onConfirm: content => act(() => closeModal(content))
    })
  }

  function reasonLeftOut(photo, action) {
    if (!photo.state) return 'Someone deleted it for good.'
    if (PHOTO_CHANGES[action].from.includes(photo.state)) return 'Someone else changed it just now.'
    return {
      shown: 'Someone put it back. It’s shown now.', hidden: 'It’s hidden now.', deleted: 'Someone deleted it. It’s in Recently deleted.',
      waiting: 'It’s waiting to be checked now.', skipped: 'It was skipped.'
    }[photo.state]
  }

  function showLeftOut(opener, action, failed, done) {
    const words = PHOTO_CHANGES[action]
    const heading = node('h2', 'Couldn’t ' + words.verb + ' ' + photosText(failed.length))
    heading.id = 'dialog-title'
    const list = node('ul', '', 'rows photo-left-out')
    const most = 60
    for (const photo of failed.slice(0, most)) {
      const entry = node('li')
      const frame = node('span', '', 'photo-small')
      if (photo.state) {
        const image = node('img')
        image.alt = ''
        image.loading = 'lazy'
        image.src = photoImagePath(find(photo.id) ?? photo, 'thumb')
        frame.append(image)
      }
      entry.append(frame, node('span', reasonLeftOut(photo, action)))
      list.append(entry)
    }
    const again = failed.filter(photo => words.from.includes(photo.state))
    const actions = node('div', '', 'actions')
    const close = button('Close', () => closeModal(content))
    actions.append(close)
    if (again.length) {
      actions.append(button('Try again', () => {
        closeModal(content)
        void changeMany(action, again, opener)
      }, 'primary'))
    }
    const content = box(heading,
      ...(done ? [node('p', (done === 1 ? 'The other photo was ' : 'The other ' + photosText(done) + ' were ') + words.done + '.')] : []),
      list, ...(failed.length > most ? [node('p', 'And ' + (failed.length - most) + ' more.')] : []), actions)
    openModal(opener, content, { focus: () => close.focus() })
  }

  // Restored doesn't always mean on the TV: some go back to Hidden, and some have no album that's playing.
  function whereRestored(changed) {
    const { photos, showing } = now()
    const ids = new Set(changed.map(({ id }) => id))
    const hidden = photos.filter(photo => ids.has(photo.id) && photo.state === 'hidden').length
    const all = hidden === changed.length
    const back = !hidden ? '' : ' ' + (all ? (hidden === 1 ? 'It’s' : 'They’re') : hidden + ' of them ' + (hidden === 1 ? 'is' : 'are')) +
      ' in Hidden, as before.'
    const out = photos.filter(photo => ids.has(photo.id) && photo.state === 'shown' && photo.plays === false && !photo.fileMissing).length
    if (!out) return back
    return back + ' ' + (out === changed.length ? (out === 1 ? 'It isn’t' : 'They aren’t') : out + ' of them ' + (out === 1 ? 'isn’t' : 'aren’t')) +
      ' playing, because ' + (showing ? 'the TV is showing ' + showing + '.' : 'no chosen album is playing.')
  }

  // Sends one request for all of them. Sending it again is safe: what's already done counts as done.
  async function send(action, photos, opener, { allowEmpty = false, undoing = false, close } = {}) {
    const words = PHOTO_CHANGES[action]
    setBusy(words.busy + ' ' + photosText(photos.length) + '…')
    let reply
    try {
      reply = await change('/api/photos/many/' + action, {
        photos: photos.map(({ id, version }) => ({ id, version })), ...(allowEmpty && { allowEmpty: true })
      })
    } finally { setBusy(null) }
    if (!isCurrent()) return
    const { changed, already, failed } = reply
    const done = changed.length + already.length
    applied([...changed, ...already, ...failed].map(photo => photo.state ? photo : { ...photo, state: 'gone' }), done > 0)
    close?.()
    const undo = words.undo && changed.length && !undoing && {
      label: 'Undo', onClick: () => void changeMany(words.undo, changed, null, { allowEmpty: true, undoing: true })
    }
    const text = done ? photosText(done) + ' ' + words.done + '.' : ''
    if (text) say(text, undo || null)
    if (failed.length) showLeftOut(opener, action, failed, done)
    await reload()
    if (isCurrent() && done && ['restore', 'undelete'].includes(action)) {
      const more = whereRestored(changed)
      if (more) say(text + more, undo || null)
    }
  }

  async function changeMany(action, photos, opener, options = {}) {
    if (busy || !photos.length) return
    try { await send(action, photos, opener, options) } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      if (error.message === 'nothing-to-show') return askEmptyTv(opener, close => send(action, photos, opener, { ...options, allowEmpty: true, close }))
      tellProblem(error)
    }
  }

  // Asks first when it matters, and does the rest at once.
  function start(action, photos, opener, tapped = opener.getBoundingClientRect?.() ?? {}) {
    if (busy || !photos.length) return
    const count = photos.length
    const empties = ['hide', 'delete'].includes(action) && leavesNothingPlaying(photos)
    const library = photos.filter(photo => photo.fromLibrary).length
    const questions = {
      hide: (count > HIDE_WITHOUT_ASKING || empties) && {
        title: 'Hide ' + thesePhotos(count) + '?', label: 'Hide', danger: false,
        lines: [(count === 1 ? 'It leaves' : 'They leave') + ' the TV now. You can restore ' + (count === 1 ? 'it' : 'them') + ' from Hidden.', empties && PLAIN_BACKGROUND]
      },
      delete: {
        title: 'Delete ' + thesePhotos(count) + '?', label: 'Delete',
        lines: [
          (count === 1 ? 'It leaves' : 'They leave') + ' the TV and albums now, and ' + (count === 1 ? 'stays' : 'stay') + ' in Recently deleted for 30 days. Until then you can restore ' + (count === 1 ? 'it.' : 'them.'),
          library && (count === 1 ? STAYS_IN_LIBRARY
            : library === count ? 'This only removes them from Hafa TV. They stay in your photo library.'
              : library + (library === 1 ? ' of them stays' : ' of them stay') + ' in your photo library. This only removes ' + (library === 1 ? 'it' : 'them') + ' from Hafa TV.'),
          leavesGamesText(photos),
          empties && PLAIN_BACKGROUND
        ]
      },
      remove: {
        title: 'Delete ' + thesePhotos(count) + ' for good?', label: 'Delete for good',
        tapped, lines: ['This can’t be undone.', library && (count === 1 ? STAYS_IN_LIBRARY : 'Photos from your photo library stay there.')]
      }
    }
    const question = questions[action]
    if (!question) return void changeMany(action, photos, opener)
    ask(opener, {
      ...question, busyLabel: PHOTO_CHANGES[action].busy + '…',
      async act(close) {
        try { await send(action, photos, opener, { allowEmpty: empties, close }) } catch (error) {
          if (error.message !== 'nothing-to-show' || !isCurrent()) throw error
          askEmptyTv(opener, close => send(action, photos, opener, { allowEmpty: true, close }))
        }
      }
    })
  }

  async function changeAlbum(album, photos, removing, opener, { allowEmpty, choiceVersion, undoing = false, close } = {}) {
    const ids = photos.map(({ id }) => id)
    setBusy((removing ? 'Removing ' : 'Adding ') + photosText(ids.length) + '…')
    let reply
    try {
      reply = await change('/api/albums/' + album.id + '/photos', {
        add: removing ? [] : ids, remove: removing ? ids : [], ...(allowEmpty && { allowEmpty, choiceVersion })
      })
    } finally { setBusy(null) }
    if (!isCurrent()) return
    const changed = (reply.changed ?? ids).map(id => ({ id }))
    const there = ids.length - changed.length - reply.ignored
    applied([], true, { ...reply, album: album.id, removing, changed: changed.map(({ id }) => id) })
    close?.()
    const parts = []
    if (changed.length) parts.push(photosText(changed.length) + (removing ? ' removed from ' : ' added to ') + album.name + '.')
    if (there > 0 && !undoing && !removing) parts.push(there + (there === 1 ? ' was' : ' were') + ' already there.')
    if (reply.ignored) parts.push(photosText(reply.ignored) + (reply.ignored === 1 ? ' isn’t' : ' aren’t') + ' there any more.')
    say(parts.join(' ') || 'Nothing to change.', changed.length && !undoing ? {
      label: 'Undo',
      onClick: () => void tryAlbum(album, changed, !removing, null, { undoing: true })
    } : null)
    await reload()
  }

  async function tryAlbum(album, photos, removing, opener, options) {
    if (busy) return
    try { await albumStep(album, photos, removing, opener, options) } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      tellProblem(error)
    }
  }

  // Taking the last playing photo out of an album asks first, like everywhere else.
  async function albumStep(album, photos, removing, opener, options) {
    try { await changeAlbum(album, photos, removing, opener, options) } catch (error) {
      if (error.message !== 'nothing-to-show' || !error.current || !isCurrent()) throw error
      askEmptyTv(opener, close => changeAlbum(album, photos, removing, opener,
        { ...options, allowEmpty: true, choiceVersion: error.current.choice.version, close }))
    }
  }

  function pickAlbum(photos, removing, opener) {
    if (busy || !photos.length) return
    const heading = node('h2', removing ? 'Remove ' + photosText(photos.length) + ' from…' : 'Add ' + photosText(photos.length) + ' to…')
    heading.id = 'dialog-title'
    const error = status()
    const list = node('div', '', 'album-tick-list')
    const cancel = button('Cancel', () => closeModal(content))
    const controls = []
    const act = (control, label, step) => runFrom(content, {
      control, label, busyLabel: removing ? 'Removing…' : 'Adding…', cancel, others: controls.filter(other => other !== control), error
    }, step)
    for (const album of now().albums) {
      const inside = photos.filter(photo => photo.albums?.includes(album.id)).length
      if (removing && !inside) continue
      const meta = node('span', '', 'album-tick-meta')
      const control = button('', () => act(control, meta, close => albumStep(album, photos, removing, opener, { close })), 'album-tick')
      control.dataset.control = 'pick-album:' + album.id
      const full = !removing && inside === photos.length
      if (full) control.dataset.full = ''
      control.disabled = full
      meta.textContent = removing ? photosText(inside) : full ? 'Already there' : inside ? inside + ' already there' : ''
      control.append(node('span', album.name, 'album-tick-name'), meta)
      controls.push(control)
      list.append(control)
    }
    const parts = [heading]
    if (list.childElementCount) parts.push(list)
    if (!removing) {
      const name = node('input')
      name.maxLength = 40
      name.placeholder = 'New album'
      name.setAttribute('aria-label', 'Name for a new album')
      name.enterKeyHint = 'done'
      // Somebody who tries again after a lost answer gets the same album, not "already exists".
      let made = null
      let asked = null
      const add = button('Create and add', () => create())
      const create = () => {
        if (!name.value.trim()) return name.focus()
        act(add, add, async close => {
          if (asked?.name !== name.value) {
            made = null
            asked = { name: name.value, number: changeNumber() }
          }
          try {
            if (!made) {
              const reply = await api('/api/albums/create', { name: asked.name }, asked.number)
              if (!isCurrent()) return
              made = reply.albums.find(({ id }) => id === reply.created)
            }
            await albumStep(made, photos, false, opener, { close })
          } catch (failure) {
            if (failure.message === 'not-found') asked = null // Somebody removed it. The next try makes a new one.
            throw failure
          }
        })
      }
      name.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        create()
      })
      controls.push(add)
      const row = node('div', '', 'photo-new-album')
      row.append(name, add)
      parts.push(row)
    }
    const actions = node('div', '', 'actions')
    actions.append(cancel)
    const content = box(...parts, error, actions)
    openModal(opener, content, { focus: () => cancel.focus() })
  }

  async function turn(photo, to) {
    if (busy) return
    setBusy('')
    say('Turning the photo…')
    try {
      const result = await change('/api/photos/' + photo.id + '/turn', { version: photo.version, to })
      if (!isCurrent()) return
      const turned = ((photo.turned ?? 0) + (to === 'right' ? 1 : 3)) % 4 || undefined
      applied([{ ...result, turned }], false)
      await reload()
      if (isCurrent()) say(photo.state === 'shown' ? 'Photo turned. The TV shows it this way too.' : 'Photo turned.')
    } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      if (error.current) applied([error.current], false)
      if (error.status === 409) {
        say('Someone else changed this photo just now. Try again.')
        await reload()
      } else tellProblem(error)
    } finally { setBusy(null) }
  }

  function turnButtons(photo) {
    return ['left', 'right'].map(to => {
      const control = button('', () => {
        const current = find(photo.id)
        if (current) void turn(current, to)
      })
      control.dataset.control = 'turn-' + to + ':' + photo.id
      control.append(photoIcon(to), node('span', 'Turn ' + to))
      return control
    })
  }

  function menu(photo, description, opener) {
    const heading = node('h2', description[0].toUpperCase() + description.slice(1).split(',')[0])
    heading.id = 'dialog-title'
    const info = node('div', '', 'photo-menu-info')
    info.append(heading, node('p', photoOrigin(photo) + '.', 'details'))
    const top = node('div', '', 'photo-menu-top')
    if (!photo.fileMissing) {
      const frame = node('span', '', 'photo-small')
      const image = node('img')
      image.alt = ''
      image.src = photoImagePath(photo, 'thumb')
      frame.append(image)
      top.append(frame)
    }
    top.append(info)
    const list = node('div', '', 'photo-menu-list')
    function item(key, icon, label, act, className) {
      const control = button('', () => {
        const current = find(photo.id)
        const tapped = control.getBoundingClientRect?.()
        closeModal(content)
        if (current) act(current, tapped)
        else say('This photo is no longer available.')
      }, className)
      control.dataset.control = 'menu-' + key + ':' + photo.id
      control.append(photoIcon(icon), node('span', label))
      list.append(control)
    }
    const { state } = photo
    if (state === 'shown' && !photo.fileMissing) item('hide', 'hide', 'Hide', current => changeOne(current, 'hide'))
    if (state === 'hidden' && !photo.fileMissing) item('restore', 'restore', 'Restore', current => changeOne(current, 'restore'))
    if (state === 'deleted') item('restore', 'restore', 'Restore', current => changeOne(current, 'undelete'))
    if ((state === 'shown' || state === 'hidden') && now().albums) {
      item('album', 'album', 'Add to album', current => now().albums.length ? addOneToAlbum(current, opener) : pickAlbum([current], false, opener))
    }
    if (!photo.fileMissing) {
      if (state !== 'deleted') {
        item('left', 'left', 'Turn left', current => void turn(current, 'left'))
        item('right', 'right', 'Turn right', current => void turn(current, 'right'))
      }
      const download = photoDownload(node, photo)
      download.addEventListener('click', () => closeModal(content))
      list.append(download)
    }
    if (state !== 'deleted') item('delete', 'delete', 'Delete', current => askDeleteOne(current, opener), 'danger')
    else if (mayRemoveForGood()) item('remove', 'delete', 'Delete now', (current, tapped) => start('remove', [current], opener, tapped), 'danger')
    const close = button('Close', () => closeModal(content), 'photo-menu-close')
    const content = node('div', '', 'photo-menu')
    content.append(top, list, close)
    openModal(opener, content, { focus: () => close.focus() })
  }

  return { start, pickAlbum, menu, turnButtons, leavesNothingPlaying, isBusy: () => busy }
}
