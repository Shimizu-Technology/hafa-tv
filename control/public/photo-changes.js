// What people can do with their photos, one or many in one go: the questions before a big step, Undo, a list of what
// didn't work, the albums they go into, and the "…" of a photo.

import { fullDate, takenText } from './dates.js'
import { photoDateSheet } from './photo-date.js'
import { photoIcon } from './photo-icons.js'

const PHOTO_CHANGES = {
  hide: { busy: 'Hiding', done: 'hidden', verb: 'hide', undo: 'restore', from: ['shown'] },
  restore: { busy: 'Bringing back', done: 'brought back', verb: 'bring back', undo: 'hide', from: ['hidden'] },
  delete: { busy: 'Deleting', done: 'moved to Recently deleted', verb: 'delete', undo: 'undelete', from: ['shown', 'hidden', 'waiting', 'skipped'] },
  undelete: { busy: 'Bringing back', done: 'brought back', verb: 'bring back', undo: 'delete', from: ['deleted'] },
  remove: { busy: 'Deleting', done: 'deleted for good', verb: 'delete for good', from: ['deleted'] }
}
const HIDE_WITHOUT_ASKING = 20
const SECOND_TAP = 1000 // For this long after a "for good" question opens, its last button does nothing.
const PLAIN_BACKGROUND = 'No other photo is playing, so the TV will show the plain background.'
const STAYS_IN_LIBRARY = 'This only removes it from Hafa TV. It stays in your photo library.'

const thesePhotos = count => count === 1 ? 'this photo' : photosText(count)
const photosText = count => count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos'
const photosDone = count => count === 1 ? 'Photo' : photosText(count)
export const daysLeftText = days => days < 1 ? 'Goes today' : days === 1 ? '1 day left' : days + ' days left'

// For the question before deleting. A photo only has `game` while it's chosen for the games.
export function leavesGamesText(photos) {
  const chosen = photos.filter(photo => photo.game).length
  if (!chosen) return null
  if (photos.length === 1) return 'It leaves the games too, and has to be chosen for them again if you bring it back.'
  const [which, leave, have, it] = chosen === 1 ? ['The photo', 'leaves', 'has', 'it'] : ['The ' + chosen + ' photos', 'leave', 'have', 'them']
  return which + ' chosen for the games ' + leave + ' those too, and ' + have + ' to be chosen again if you bring ' + it + ' back.'
}

const photoAdded = photo => 'Added' + (photo.addedBy ? ' by ' + photo.addedBy : '') + (photo.fromLibrary ? ' from your photo library' : '') +
  ' on ' + fullDate.format(photo.added ?? 0)

// When a photo is from. Who added it and when is in its "…" then, or here too for a photo that has none.
export function photoOrigin(photo) {
  const taken = takenText(photo)
  return !taken ? photoAdded(photo) : photo.fileMissing || ['waiting', 'deleted'].includes(photo.state) ? taken + ' · ' + photoAdded(photo) : taken
}

// What a photo is for the TV, in a few words.
export function photoState(photo) {
  const state = photo.state === 'waiting' ? 'Waiting to be checked' : photo.state === 'skipped' ? 'Skipped' : photo.state === 'hidden' ? 'Hidden from the TV'
    : photo.state === 'deleted' ? 'Recently deleted · ' + daysLeftText(photo.daysLeft).toLowerCase() : photo.fileMissing ? 'File missing' : photo.onTV ? 'On the TV now'
      : photo.plays === false ? 'Isn’t playing now' : photo.inRotation ? 'Plays on the TV' : 'Plays on another day'
  return photo.sentAgain ? state + ' · Sent again' : state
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

// `now()` gives the page's current photos and album choice, and `say` shows a line at the bottom with an optional button.
// `applied(results, { settle, albums, action, undoing })` puts an answer on the page. With `settle` something was done, so
// choosing is over, for the photos with those `ids`. `onBusy(text)` hears what's on its way, and null when all is done.
// `doing(id)` says what's on its way for one photo. A date that isn't saved yet is kept under `draftKey`.
export function photoChanges({
  node, button, status, box, api, run, notify, problem, changeNumber, now, isCurrent, mayEdit = isCurrent, mayRemoveForGood, openModal, closeModal,
  confirmEmptyTv, applied, say: sayLine, reload, onAccessLost, onBusy, readDraft = () => null, saveDraft = () => {}, draftKey = ''
}) {
  let lines = 0 // How many were said. A late one never takes the place of a newer one, which may have an Undo.
  const say = (text, action) => { lines++; sayLine(text, action) }
  const jobs = [] // What was tapped and isn't done yet, in that order: { text, ids, action }
  let last = null // Resolves when the last of them is done.
  const ownVersions = new Map() // Of a photo that was changed here: { from, to }. All between them are changes from here.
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
  function tellProblem(error, about = '') {
    if (isCurrent()) say(about + problemText(error))
    else if (error.reason) notify(about + problemText(error))
  }

  // One change at a time goes to the server. What's tapped meanwhile waits for its turn, and its buttons say so at once.
  // `went(photo)` says whether a newer list shows the change, for when its answer got lost.
  // `ask(photos)` sends it and `take(reply, photos)` puts the answer on the page, before the next one starts.
  async function inTurn({ text, photos, action, went }, ask, take) {
    const job = { text, ids: photos.map(({ id }) => id), action }
    const before = last
    let next
    const mine = last = new Promise(resolve => { next = resolve })
    jobs.push(job)
    onBusy(text)
    let reply, sent
    try {
      if (before) await before
      if (before && !isCurrent()) return // The page went, or the right to change photos.
      try {
        // A photo that was changed here while this waited isn't somebody else's change.
        sent = photos.map(photo => {
          const own = ownVersions.get(photo.id)
          return own && photo.version >= own.from && photo.version < own.to ? { ...photo, version: own.to } : photo
        })
        reply = await ask(sent)
      } catch (error) {
        if (error.status === undefined && went && jobs.length > 1) await keepLost(sent, went)
        throw error
      } finally {
        jobs.splice(jobs.indexOf(job), 1)
        onBusy(jobs.at(-1)?.text ?? null)
      }
      if (isCurrent()) take(reply, sent)
    } finally {
      if (jobs.includes(job)) jobs.splice(jobs.indexOf(job), 1)
      if (last === mine) last = null
      next()
    }
    return reply
  }

  // The answer got lost and others wait: what did go through is no surprise for them.
  async function keepLost(sent, went) {
    await reload()
    keepVersions(sent, sent.map(({ id, version }) => {
      const photo = find(id)
      return photo?.version === version + 1 && went(photo) ? photo : { id }
    }))
  }

  function keepVersions(sent, results) {
    for (const { id, version } of sent) {
      const now = results.find(result => result.id === id)?.version
      const own = ownVersions.get(id)
      if (now > version) ownVersions.set(id, { from: own?.to === version ? own.from : version, to: now })
    }
  }

  // Runs a change from an open question. Closing it meanwhile is fine: the change goes on, and `run` still says a problem.
  function runFrom(content, { control, label = control, busyLabel, cancel, others = [], error }, step) {
    const before = label.textContent
    const way = cancel.textContent
    const used = others.find(other => other === document.activeElement) // Some browsers take the focus from what's disabled.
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
        cancel.textContent = way
        for (const other of others) other.disabled = other.dataset.full !== undefined
        if (document.activeElement === document.body) used?.focus({ preventScroll: true })
        repaintAlbums?.()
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
    openModal(opener, content, { needs: tapped ? 'owner' : 'photos', focus() {
      if (tapped) keepClear(tapped, confirm, cancel, actions)
      cancel.focus()
    } })
    if (!tapped) return
    confirm.disabled = true
    setTimeout(() => { confirm.disabled = false }, SECOND_TAP)
  }

  function askEmptyTv(opener, act, stale = false) {
    confirmEmptyTv(opener, {
      stale,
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
    openModal(opener, content, { needs: 'photos', focus: () => close.focus() })
  }

  // Restored doesn't always mean on the TV: some go back to Hidden, and some have no album that's playing.
  function whereRestored(changed) {
    const { photos, showing } = now()
    const ids = new Set(changed.map(({ id }) => id))
    const hidden = photos.filter(photo => ids.has(photo.id) && photo.state === 'hidden').length
    const all = hidden === changed.length
    const back = !hidden ? '' : ' ' + (all ? (hidden === 1 ? 'It’s' : 'They’re') : hidden + ' of them ' + (hidden === 1 ? 'is' : 'are')) +
      ' in Hidden, as before.'
    const there = photos.filter(photo => ids.has(photo.id) && photo.state === 'shown' && !photo.fileMissing)
    const out = there.filter(photo => photo.plays === false).length
    if (!out) return back + (there.length === 1 && changed.length === 1 && !there[0].inRotation ? ' It takes its turn on the TV another day.' : '')
    return back + ' ' + (out === changed.length ? (out === 1 ? 'It isn’t' : 'They aren’t') : out + ' of them ' + (out === 1 ? 'isn’t' : 'aren’t')) +
      ' playing, because ' + (showing ? 'the TV is showing ' + showing + '.' : 'no chosen album is playing.')
  }

  // Sends one request for all of them. Sending it again is safe: what's already done counts as done.
  async function send(action, photos, opener, { allowEmpty = false, undoing = false, close } = {}) {
    const words = PHOTO_CHANGES[action]
    const reply = await inTurn({ text: words.busy + ' ' + photosText(photos.length) + '…', photos, action, went: photo => !words.from.includes(photo.state) }, photos =>
      change('/api/photos/many/' + action, {
        photos: photos.map(({ id, version }) => ({ id, version })), ...(allowEmpty && { allowEmpty: true })
      }), ({ changed, already, failed }, sent) => {
      keepVersions(sent, changed)
      applied([...changed, ...already, ...failed].map(photo => photo.state ? photo : { ...photo, state: 'gone' }),
        { settle: changed.length + already.length > 0, ids: photos.map(({ id }) => id), action, undoing })
      close?.()
    })
    if (!reply || !isCurrent()) return
    const { changed, already, failed } = reply
    const done = changed.length + already.length
    const undo = words.undo && changed.length && !undoing && {
      label: 'Undo',
      onClick() {
        say('')
        void changeMany(words.undo, changed, null, { allowEmpty: true, undoing: true })
      }
    }
    const text = done ? photosDone(done) + ' ' + words.done + '.' : ''
    if (text) say(text, undo || null)
    const mine = lines
    if (photos.length === 1 && failed.length) say('Couldn’t ' + words.verb + ' the photo. ' + reasonLeftOut(failed[0], action))
    else if (failed.length) showLeftOut(opener, action, failed, done)
    await reload()
    if (isCurrent() && done && ['restore', 'undelete'].includes(action)) {
      const more = whereRestored(changed)
      const [one] = changed.length === 1 && now().albums ? changed.map(({ id }) => find(id)) : []
      if (more && lines === mine) {
        say(text + more, one?.state === 'shown' && one.plays === false
          ? { label: 'Add to album', onClick: opener => pickAlbum([find(one.id) ?? one], false, opener) } : undo || null)
      }
    }
  }

  async function changeMany(action, photos, opener, options = {}) {
    if (!photos.length) return
    try { await send(action, photos, opener, options) } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      if (error.message === 'nothing-to-show') return askEmptyTv(opener, close => send(action, photos, opener, { ...options, allowEmpty: true, close }))
      tellProblem(error)
    }
  }

  // Asks first when it matters, and does the rest at once.
  function start(action, photos, opener, tapped = opener.getBoundingClientRect?.() ?? {}) {
    if (!photos.length) return
    const count = photos.length
    const empties = ['hide', 'delete'].includes(action) && leavesNothingPlaying(photos)
    const library = photos.filter(photo => photo.fromLibrary).length
    const questions = {
      hide: (count > HIDE_WITHOUT_ASKING || empties) && {
        title: 'Hide ' + thesePhotos(count) + '?', label: 'Hide', danger: false,
        lines: [(count === 1 ? 'It leaves' : 'They leave') + ' the TV now. You can bring ' + (count === 1 ? 'it' : 'them') + ' back any time.', empties && PLAIN_BACKGROUND]
      },
      delete: {
        title: 'Delete ' + thesePhotos(count) + '?', label: 'Delete',
        lines: [
          (count === 1 ? 'It leaves' : 'They leave') + ' the TV and albums now, and ' + (count === 1 ? 'stays' : 'stay') + ' in Recently deleted for 30 days. Until then you can bring ' + (count === 1 ? 'it' : 'them') + ' back.',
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
    if (!question) return changeMany(action, photos, opener) // Done when this is.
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
    const reply = await inTurn({ text: (removing ? 'Removing ' : 'Adding ') + photosText(ids.length) + '…', photos, action: 'album' }, () =>
      change('/api/albums/' + album.id + '/photos', {
        add: removing ? [] : ids, remove: removing ? ids : [], ...(allowEmpty && { allowEmpty, choiceVersion })
      }), reply => {
      applied([], { settle: true, ids, undoing, albums: { ...reply, album: album.id, removing, changed: reply.changed ?? ids } })
      close?.()
    })
    if (!reply || !isCurrent()) return
    const changed = (reply.changed ?? ids).map(id => ({ id }))
    const there = ids.length - changed.length - reply.ignored
    const parts = []
    if (changed.length) parts.push(photosDone(changed.length) + (removing ? ' removed from ' : ' added to ') + album.name + '.')
    if (there > 0 && !undoing && !removing) parts.push(there + (there === 1 ? ' was' : ' were') + ' already there.')
    if (reply.ignored) parts.push(photosText(reply.ignored) + (reply.ignored === 1 ? ' isn’t' : ' aren’t') + ' there any more.')
    say(parts.join(' ') || 'Nothing to change.', changed.length && !undoing ? {
      label: 'Undo',
      onClick() {
        say('')
        void tryAlbum(album, changed, !removing, null, { undoing: true })
      }
    } : null)
    await reload()
    if (undoing) repaintAlbums?.()
  }

  async function tryAlbum(album, photos, removing, opener, options) {
    try { await albumStep(album, photos, removing, opener, options) } catch (error) {
      if (!isCurrent()) return tellProblem(error, album.name + ': ')
      if (error.message === 'access-denied') return onAccessLost()
      tellProblem(error, album.name + ': ') // Somebody may be looking at another album by now.
    }
  }

  // Taking the last playing photo out of an album asks first, like everywhere else.
  async function albumStep(album, photos, removing, opener, options = {}) {
    try { await changeAlbum(album, photos, removing, opener, options) } catch (error) {
      if (error.message !== 'nothing-to-show' || !error.current || !isCurrent()) throw error
      askEmptyTv(opener, async close => {
        try {
          await changeAlbum(album, photos, removing, opener, { ...options, allowEmpty: true, choiceVersion: error.current.choice.version, close })
        } catch (again) {
          if (again.message !== 'choice-changed') throw again
          // Somebody else changed what plays meanwhile. If it's still the last one, it's asked again.
          await albumStep(album, photos, removing, opener, { ...options, close, stale: true })
        }
      }, options.stale)
    }
  }

  // With `stay` it's a list of ticks for one photo: it stays open, for a photo that goes into more than one.
  let repaintAlbums = null
  function pickAlbum(photos, removing, opener, { stay = false } = {}) {
    if (!photos.length) return
    const one = photos.length === 1 // For one photo it also shows where it is, and takes it out again.
    const heading = node('h2', one ? 'Albums for this photo' : removing ? 'Remove ' + photosText(photos.length) + ' from…' : 'Add ' + photosText(photos.length) + ' to…')
    heading.id = 'dialog-title'
    const error = status()
    const list = node('div', '', 'album-tick-list')
    const cancel = button(stay ? 'Done' : 'Cancel', () => closeModal(content))
    const controls = []
    const closing = close => stay ? undefined : close
    let tapped = null
    const act = (control, label, step, leaving = removing) => {
      tapped = control.dataset.control
      runFrom(content, {
        control, label, busyLabel: leaving ? 'Removing…' : 'Adding…', cancel, others: controls.filter(other => other !== control), error
      }, step)
    }
    function fill() {
      const active = document.activeElement
      const key = active === document.body ? tapped : active?.dataset?.control
      photos = photos.map(photo => find(photo.id) ?? photo)
      controls.length = 0
      list.replaceChildren()
      for (const album of now().albums) {
        const inside = photos.filter(photo => photo.albums?.includes(album.id)).length
        if (removing && !inside) continue
        const meta = node('span', '', 'album-tick-meta')
        const leaves = one ? inside === 1 : removing
        const control = button('', () => act(control, meta, close => albumStep(album, photos, leaves, opener, { close: closing(close) }), leaves), 'album-tick')
        control.dataset.control = 'pick-album:' + album.id
        const full = !leaves && inside === photos.length
        if (full) control.dataset.full = ''
        control.disabled = full
        if (one) control.setAttribute('aria-pressed', String(leaves))
        meta.textContent = one ? (leaves ? 'In this album' : '') : removing ? photosText(inside) : full ? 'Already there' : inside ? inside + ' already there' : ''
        control.append(node('span', album.name, 'album-tick-name'), meta)
        controls.push(control)
        list.append(control)
        if (key === control.dataset.control) control.focus({ preventScroll: true })
      }
      list.hidden = !list.childElementCount
    }
    fill()
    let add = null
    const parts = [heading]
    if (stay || !list.hidden) parts.push(list)
    if (!removing) {
      const name = node('input')
      name.maxLength = 40
      name.placeholder = 'New album'
      name.setAttribute('aria-label', 'Name for a new album')
      name.enterKeyHint = 'done'
      // Somebody who tries again after a lost answer gets the same album, not "already exists".
      let made = null
      let asked = null
      add = button('Create and add', () => create())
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
            await albumStep(made, photos, false, opener, { close: closing(close) })
            if (stay) {
              name.value = ''
              asked = null
            }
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
    repaintAlbums = stay ? () => {
      if (!content.isConnected) return
      fill()
      controls.push(add)
    } : null
    openModal(opener, content, { needs: 'photos', focus: () => cancel.focus() })
  }

  async function turn(photo, to) {
    if (!last) say('Turning the photo…')
    const turned = ((photo.turned ?? 0) + (to === 'right' ? 1 : 3)) % 4
    try {
      const done = await inTurn({ text: '', photos: [photo], action: 'turn', went: now => (now.turned ?? 0) === turned }, ([{ version }]) =>
        change('/api/photos/' + photo.id + '/turn', { version, to }), (result, sent) => {
        keepVersions(sent, [result])
        applied([{ ...result, turned: turned || undefined }])
      })
      if (!done || !isCurrent()) return
      say(photo.state === 'shown' ? 'Photo turned. The TV shows it this way too.' : 'Photo turned.')
      await reload()
    } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      if (error.current) applied([error.current])
      if (error.status === 409) {
        say('Someone else changed this photo just now. Try again.')
        await reload()
      } else tellProblem(error)
    }
  }

  // --- When a photo is from ---

  const openDate = photoDateSheet({ node, button, status, box, openModal, closeModal, runFrom, say, readDraft, saveDraft, draftKey })

  // The answer says how it is now. Without a date these two aren't in it.
  const dated = result => ({ taken: undefined, takenHow: undefined, ...result })

  async function sendDate(photo, what, close) {
    const result = await inTurn({ text: '', photos: [photo], action: 'date' }, ([{ version }]) =>
      change('/api/photos/' + photo.id + '/taken', { version, ...what }), result => {
      keepVersions([photo], [result])
      applied([dated(result)])
      close?.()
    })
    return result && isCurrent() ? result : null
  }

  async function saveDate(photo, taken, close) {
    let done
    try { done = await sendDate(photo, { taken }, close) } catch (error) {
      const { current } = error
      if (error.status !== 409 || !current || !isCurrent()) throw error
      applied([dated(current)])
      if (current.state === 'deleted') {
        close()
        say('Someone deleted this photo. It’s in Recently deleted.')
        return void await reload()
      }
      const same = current.taken === photo.taken && current.takenHow === photo.takenHow
      if (same && current.version > photo.version) return saveDate({ ...photo, ...current }, taken, close) // They changed something else.
      // The answer to our own change got lost.
      if ((current.taken ?? null) !== taken || (taken && current.takenHow !== 'person')) return { ...photo, ...dated(current) }
      close()
      done = current
    }
    if (!done) return
    say(taken ? 'Date saved: ' + takenText(done) + '.' : 'Date taken away.', { label: 'Undo', onClick: () => void undoDate(photo, done) })
    await reload()
  }

  // The server knows what was there, also the time of day and that it's only about right.
  async function undoDate(photo, { version }) {
    say('')
    try {
      const done = await sendDate({ ...photo, version }, { undo: true })
      if (!done) return
      say(takenText(done) ? 'Undone. It says ' + takenText(done) + ' again.' : 'Undone. It has no date again.')
    } catch (error) {
      if (!isCurrent()) return tellProblem(error)
      if (error.message === 'access-denied') return onAccessLost()
      if (error.current) applied([dated(error.current)])
      if (error.status === 409) say('Someone else changed this photo just now, so its date stays as it is.')
      else tellProblem(error)
    }
    await reload()
  }

  function smallPicture(photo) {
    if (photo.fileMissing) return null
    const frame = node('span', '', 'photo-small')
    const image = node('img')
    image.alt = ''
    image.src = photoImagePath(photo, 'thumb')
    frame.append(image)
    return frame
  }

  // The "…" of a photo: when it's from, who added it, and what isn't needed every day. `more` are parts for its end.
  function menu(photo, opener, { more, turnRight = false } = {}) {
    const heading = node('h2', photoState(photo))
    heading.id = 'dialog-title'
    heading.tabIndex = -1
    const info = node('div', '', 'photo-menu-info')
    info.append(heading, node('p', photoAdded(photo) + '.', 'details'))
    const top = node('div', '', 'photo-menu-top')
    const frame = smallPicture(photo)
    if (frame) top.append(frame)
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
    if (mayEdit() && state !== 'deleted') {
      item('date', 'date', 'Date', current => openDate(current, opener, {
        picture: smallPicture(current), save: (taken, seen, close) => saveDate(seen, taken, close)
      }))
      list.lastChild.append(node('span', takenText(photo) || 'Add', 'photo-menu-value'))
    }
    if (!photo.fileMissing) {
      if (mayEdit() && state !== 'deleted') {
        const alone = state === 'waiting' || state === 'skipped'
        if (alone || turnRight) item('right', 'right', 'Turn right', current => void turn(current, 'right'), alone ? '' : 'photo-narrow')
        item('left', 'left', 'Turn left', current => void turn(current, 'left'))
      }
      const download = photoDownload(node, photo)
      download.addEventListener('click', () => closeModal(content))
      list.append(download)
    }
    if (mayEdit() && state !== 'deleted') item('delete', 'delete', 'Delete', current => start('delete', [current], opener), 'danger')
    else if (state === 'deleted' && mayRemoveForGood()) item('remove', 'delete', 'Delete for good', (current, tapped) => start('remove', [current], opener, tapped), 'danger')
    const content = node('div', '', 'photo-menu')
    content.append(top, list, ...(more ? [more] : []))
    openModal(opener, content, { needs: 'photos', focus: () => heading.focus({ preventScroll: true }) })
  }

  return {
    start, pickAlbum, file: (album, photos, removing, opener) => void tryAlbum(album, photos, removing, opener), menu, turn: (photo, to) => void turn(photo, to), leavesNothingPlaying,
    inTurn, isBusy: () => jobs.length > 0, doing: id => jobs.findLast(({ ids }) => ids.includes(id))?.action ?? null
  }
}
