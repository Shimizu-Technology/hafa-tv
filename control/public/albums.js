import { TV_CONFIRM_HASH, setTextIfChanged } from './tv-shared.js'
import { emptyState, icon, listCard, listRow, segments, switchRow } from './parts.js'
import { photoChanges, photoImagePath } from './photo-changes.js'
import { photoGrid } from './photo-grid.js'
import { photoIcon } from './photo-icons.js'
import { formatAlbumNameList, photoList, photoMessages, slowText } from './photo-list.js'
import { photoSelectBar } from './photo-select.js'
import { photoGroups } from './photos-page.js'
import { photoViewerWithTv } from './show-now.js'

const ALBUM_MAX_COUNT = 50
const ALBUM_MAX_NAME = 40
const ALBUM_VISIBLE_NAME = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}\p{C}\p{M}\u2800]/u
const ALBUM_FORBIDDEN_NAME = /[\p{Cc}\p{Bidi_Control}]/u
const PICK_FILTERS = { all: 'All', shown: 'Shown', hidden: 'Hidden', chosen: 'Chosen' }

export const albumCountText = count => count === 0 ? 'No photos' : count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos'
const albumNameIsFine = name => ALBUM_VISIBLE_NAME.test(name) && name.length <= ALBUM_MAX_NAME && !ALBUM_FORBIDDEN_NAME.test(name)

const sameAlbumChoice = (a, b) => a.mode === b.mode && (a.mode === 'all' ||
  (a.albums.length === b.albums.length && b.albums.every(id => a.albums.includes(id))))

// What the address says: all albums, one of them, choosing photos for it, or one photo of it (photo-viewer.js).
export function albumAddress() {
  const [, album = null, pick, photo = null] = /^#album=([0-9a-f]{32})(?:&(pick)=1|&photo=([0-9a-f]{32}))?$/.exec(location.hash) ?? []
  return { album, picking: Boolean(pick), photo }
}

// An album among the others: up to three of its photos, its name, and how many it has.
export function albumCover({ node, rowButton }, id, onOpen) {
  const item = node('li', '', 'album-cover')
  const open = rowButton('open:' + id, '', onOpen, 'album-open-cover')
  const picture = node('span', '', 'album-picture')
  const name = node('strong')
  const count = node('span', '', 'details')
  open.append(picture, name, count)
  item.append(open)
  let drawn = null
  return {
    item, open,
    draw(title, words, photos) {
      const pictures = photos.filter(photo => !photo.fileMissing).slice(0, 3).map(photo => photoImagePath(photo, 'thumb'))
      if (drawn !== pictures.join()) {
        drawn = pictures.join()
        picture.dataset.count = String(pictures.length)
        picture.replaceChildren(...(pictures.length ? pictures.map(src => {
          const image = node('img')
          image.alt = ''
          image.loading = 'lazy'
          image.decoding = 'async'
          image.src = src
          return image
        }) : [icon('album')]))
      }
      setTextIfChanged(name, title)
      setTextIfChanged(count, words)
    }
  }
}

// Albums, for whoever may change them. Whoever may only look has albums-look.js. "Play everything" and the tick on a cover change what the TV plays: one tap is one change, with Undo.
// Opening one shows its photos. Adding is choosing them from the library, in the same grid.
export function albumsScreen({
  main, node, box, button, status, api, sendOnce, read, run, changeNumber, problem, rowButton, notify, toast, strip, enterScreen, readDraft, saveDraft,
  isShown, awake, viewer, onAccessLost, openModal, closeModal, leaveDialog, dialog, photoSections, tell, confirmEmptyTv, focusNearestControl, addPhotos
}) {
  const key = 'albums:' + viewer.id + ':'
  let stopped = false
  let offline = false
  let at = { album: null, picking: false } // What the page shows. It follows the address.
  let drawn = false
  let counted = true // Whether the photos say what plays now. After a change that comes with the next list.
  let scroll = Number(readDraft(key + 'scroll')) || 0 // Of all the albums.
  let settle = true // The next time an album is drawn, photos that left it go.
  let wanted = null // What was tapped for the TV and the server hasn't agreed to yet: { mode, albums }
  let sending = false
  let undoing = false // The latest tap was an Undo.
  let menu = null // The sheet of an album's "…", the last one that was open.
  let base = 0 // The version of the choice somebody saw when they tapped.
  let picked = new Set()
  let filter = 'all'

  const isCurrent = () => !stopped
  const isOnTV = photo => Boolean(photo.onTV && !offline && !list.isOld()) // Without an answer nobody knows.
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const albums = () => list.data?.albums ?? []
  const findAlbum = id => albums().find(album => album.id === id) ?? null
  const messages = photoMessages({
    toast, strip, isCurrent, paused: () => grid.isChoosing() || library.isChoosing(), trouble: () => offline ? slowText(problem, false) : ''
  })
  const { say } = messages
  const problemText = error => error.reason ? error.reason + ' This may not have gone through. Try again.'
    : { 'album-changed': 'Someone else updated this album. Try again.', 'not-found': 'That album is no longer there.' }[error.message] ??
      problem[error.message] ?? problem['try-again']

  const grid = photoGrid({
    node, button, look, onOpen: id => viewing.open(id), onChoosing: choosing, mayChoose: () => true, covered: () => bar.bar.offsetHeight ?? 0
  })
  const library = photoGrid({
    node, button, look: lookInLibrary, onOpen() {}, onChoosing: picking, covered: () => pickBar.bar.offsetHeight ?? 0
  })
  const many = photoChanges({
    node, button, status, box, api, run, notify, problem, changeNumber, openModal, closeModal, isCurrent, mayRemoveForGood: () => false,
    now: () => ({ list: list.data, photos: list.all(), albums: list.data?.albums, showing: null }),
    confirmEmptyTv, applied, onAccessLost, onBusy, readDraft, saveDraft, draftKey: key + 'date:', say: (text, action) => say(text, { action }), reload: () => list.refresh('change')
  })
  const bar = photoSelectBar({
    node, button, grid, chosen: () => grid.isChoosing() ? grid.chosen().map(list.find).filter(Boolean) : [],
    actions(photos) {
      const allHidden = photos.length > 0 && photos.every(({ state }) => state === 'hidden')
      return [
        { key: 'take-out', icon: 'leave', label: 'Take out' }, { key: 'add-to-album', icon: 'album', label: 'Add to album' },
        allHidden ? { key: 'restore', icon: 'show', label: 'Bring back' } : { key: 'hide', icon: 'hide', label: 'Hide' }
      ]
    },
    start(action, photos, opener) {
      if (action === 'take-out') many.file(findAlbum(at.album), photos, true, opener)
      else if (action === 'add-to-album') many.pickAlbum(photos, false, opener, { stay: photos.length === 1 })
      else many.start(action, action === 'hide' ? photos.filter(({ state }) => state === 'shown') : photos, opener)
    }
  })
  const pickBar = photoSelectBar({
    node, button, grid: library, chosen: () => [...picked].map(list.find).filter(Boolean),
    actions: () => [{ key: 'add', icon: 'album', label: 'Add to ' + (findAlbum(at.album)?.name ?? 'album') }],
    start(action, photos, opener) {
      if (many.isBusy()) say('Still busy with the last change. Try again in a moment.')
      else many.file(findAlbum(at.album), photos, false, opener)
    }
  })
  const viewing = photoViewerWithTv({
    node, button, path: '/albums', order: () => grid.ids(), find: findInAlbum, onClose: closedPhoto, isOnTV, leaveSheet: leaveDialog,
    tv: { viewer, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast },
    address: id => '#album=' + at.album + (id ? '&photo=' + id : ''), addressed: () => albumAddress().photo,
    actions(photo, showable) {
      const waits = many.doing(photo.id)
      const [away, name, text, doing] = photo.state === 'hidden' ? ['restore', 'show', 'Bring back', 'Bringing back…'] : ['hide', 'hide', 'Hide', 'Hiding…']
      const action = (key, icon, text, onTap, label, wide = false) => ({ key, icon, text, label, busy: Boolean(waits), onTap, wide })
      return [
        action('take-out', 'leave', waits === 'album' ? 'Taking out…' : 'Take out',
          (current, control) => many.file(findAlbum(at.album), [current], true, control), 'Take out of this album'),
        ...(photo.fileMissing ? [] : [
          action('change', name, waits === away ? doing : text, (current, control) => many.start(away, [current], control)),
          action('turn', 'right', waits === 'turn' ? 'Turning…' : 'Turn', current => many.turn(current, 'right'), 'Turn right', showable) // Then it's in More on a phone.
        ]),
        action('photo-menu', 'more', 'More', (current, control) => many.menu(current, control, { turnRight: viewing.showable(current) }), 'More for this photo')
      ]
    }
  })

  // --- The page ---

  const heading = node('h1', 'Albums')
  const back = rowButton('album-back', '', () => at.picking ? closePicker(false) : leaveAlbum(), 'album-back')
  back.append(icon('left'))
  const create = iconButton('album-create', 'plus', 'New album', openCreate, 'primary pill')
  const select = rowButton('album-select', 'Select', () => {
    grid.begin()
    bar.cancel.focus({ preventScroll: true })
  }, 'photo-quiet')
  const add = iconButton('album-add-photos', 'plus', 'Add photos', openPicker, 'primary pill')
  const more = rowButton('album-more', '', openMore, 'album-back')
  more.setAttribute('aria-haspopup', 'dialog')
  more.append(icon('more'))
  // New photos from this phone, straight into the open album.
  function sendHere() {
    const album = findAlbum(at.album)
    if (album) addPhotos({ album: { id: album.id, name: album.name } }) // Not in the moment its "…" slides away.
  }
  const sendNew = rowButton('album-send-new', '', sendHere, 'pill album-send')
  sendNew.append(photoIcon('send'), node('span', 'Send new photos'))
  const headerActions = node('div', '', 'actions')
  headerActions.append(create, select, sendNew, add, more)
  const header = node('div', '', 'heading album-header')
  header.append(back, heading, headerActions)

  const loading = node('p', 'Loading albums…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')

  const everything = switchRow({ picture: 'tv', title: 'Play everything', details: ' ', onSwitch: switchEverything })
  everything.element.dataset.control = 'play-everything'
  const everythingWords = Array.from(everything.element.querySelectorAll('span')).find(({ className }) => className === 'details')
  const covers = node('ul', '', 'album-covers')
  const noAlbums = emptyState('album', 'No albums yet', 'Put photos together in an album, and choose which albums the TV plays.')
  const overview = node('div', '', 'album-overview')
  overview.append(listCard(everything.element), covers, noAlbums)

  const about = node('p', '', 'album-about')
  about.role = 'status'
  const nothing = node('div')
  const detail = node('section', '', 'album-detail')
  detail.append(about, grid.element, nothing)

  const pickAbout = node('p', '', 'album-about')
  const filters = segments('Photos', Object.entries(PICK_FILTERS).map(([key, label]) => ({ key, label })), { onPick: filterLibrary })
  const noneToPick = node('div')
  const picker = node('section', '', 'album-picker')
  picker.append(pickAbout, filters.element, library.element, noneToPick)

  for (const part of [overview, detail, picker]) part.hidden = true
  create.hidden = select.hidden = add.hidden = more.hidden = sendNew.hidden = back.hidden = true
  main.replaceChildren(header, photoSections(), loading, recovery, overview, detail, picker, bar.bar, pickBar.bar)
  enterScreen(heading)
  void list.refresh()
  const poll = setInterval(() => { if (awake()) void list.refresh() }, 3000)

  function iconButton(key, name, text, action, className) {
    const control = rowButton(key, '', action, className)
    control.append(icon(name), node('span', text))
    return control
  }

  // --- The list ---

  function onData() {
    if (!list.data.albums || !list.data.choice) return void onAccessLost()
    offline = false
    counted = true
    loading.hidden = true
    recovery.replaceChildren()
    messages.settle()
    render()
  }

  function onFailed(error) {
    loading.hidden = true
    if (list.data) {
      offline = true
      messages.render()
      return render()
    }
    const line = node('p', error.message === 'photo-checking' ? problem['photo-checking']
      : 'Couldn’t load albums.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
    line.role = 'status'
    const again = button('Try again', () => void list.refresh('manual'))
    again.dataset.control = 'albums-try-again'
    recovery.replaceChildren(line, again)
  }

  // The server's answer to a change of the albums or of what the TV plays. A list that was asked for before it doesn't count.
  function take({ choice, albums }) {
    Object.assign(list.data, { choice, albums })
    counted = false
    render()
    void list.refresh('change')
  }

  // Nothing is drawn while another tab is open: the place and the focus are that one's.
  function render() {
    if (!list.data?.albums || !isShown()) return
    const asking = location.hash === TV_CONFIRM_HASH // The question about the TV has the address for a moment. All stays.
    const { album, picking } = asking ? at : albumAddress()
    const from = at.album
    const moved = !drawn || album !== from || picking !== at.picking
    if (album && !findAlbum(album)) return asking ? undefined : tellGone(album)
    if (moved) move(album, picking)
    renderHeading()
    if (picking) renderPicker()
    else if (album) renderAlbum()
    else renderOverview()
    if (moved) arrive(from)
    viewing.update()
    if (album) viewing.follow()
  }

  function tellGone(album) {
    history.replaceState(null, '', location.pathname)
    if (menu) closeModal(menu) // Rename and Remove say it themselves.
    dropPicked(album)
    say('That album is no longer there.')
    render()
  }

  function move(album, picking) {
    if (drawn && !at.album) saveScroll()
    grid.stop()
    endPicking()
    if (album !== at.album) grid.clear()
    at = { album, picking }
    drawn = settle = true
    viewing.hide()
    overview.hidden = Boolean(album)
    detail.hidden = !album || picking
    picker.hidden = !picking
    back.hidden = !album
    create.hidden = Boolean(album)
    select.hidden = add.hidden = more.hidden = !album || picking
    sendNew.hidden = !album
    header.classList.toggle('album-open', Boolean(album))
    header.classList.toggle('album-choosing', picking)
    if (picking) startPicking()
    messages.render()
  }

  // Back at all albums, everything is where it was.
  function arrive(from) {
    enterScreen(heading)
    window.scrollTo(0, at.album ? 0 : scroll)
    if (!at.album && from) covered.get(from)?.open.focus({ preventScroll: true })
  }

  function renderHeading() {
    const album = findAlbum(at.album)
    const text = !album ? 'Albums' : at.picking ? 'Add to ' + album.name : album.name
    if (heading.textContent !== text) {
      heading.textContent = text
      document.title = text + ' · Hafa TV'
    }
    if (!album) return
    back.setAttribute('aria-label', at.picking ? 'Back to ' + album.name : 'Back to all albums')
    more.setAttribute('aria-label', 'More for ' + album.name)
  }

  // --- What the TV plays ---

  const served = () => ({ mode: list.data.choice.mode, albums: albums().filter(({ onTv }) => onTv).map(({ id }) => id) })
  const asked = () => wanted ?? served()
  const playable = photo => photo.state === 'shown' && !photo.fileMissing
  const inThis = id => photo => photo.albums?.includes(id)
  const hasPlayable = id => list.data.shown.some(photo => playable(photo) && inThis(id)(photo))

  function playsText({ mode, albums: ids } = served()) {
    if (mode === 'all') return 'The TV plays every photo.'
    const names = ids.map(id => findAlbum(id)?.name).filter(Boolean)
    return names.length && ids.some(hasPlayable) ? 'The TV plays only ' + formatAlbumNameList(names) + '.' : 'Nothing plays. The TV shows the plain background.'
  }

  // Every photo plays, so Play on a cover means: only this one from now on.
  function tick(id) {
    const { mode, albums: ids } = asked()
    choose({ mode: 'albums', albums: mode === 'all' ? [id] : ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id] },
      covered.get(id)?.tick)
  }

  function switchEverything(on) {
    if (on) return choose({ mode: 'all', albums: asked().albums }, everything.element)
    const { albums: ids } = asked()
    // Nothing is chosen yet, or nothing in it can play. Which one then?
    if (!ids.some(hasPlayable) && albums().some(({ id }) => hasPlayable(id))) return askWhich()
    choose({ mode: 'albums', albums: ids }, everything.element)
  }

  function askWhich() {
    const title = node('h2', 'Which album should play?')
    title.id = 'dialog-title'
    title.tabIndex = -1
    const rows = node('div', '', 'album-tick-list')
    rows.append(...albums().filter(({ id }) => hasPlayable(id)).map(({ id, name, photos }) => {
      const row = rowButton('play-only:' + id, '', () => {
        closeModal(content)
        choose({ mode: 'albums', albums: [id] }, everything.element)
      }, 'album-tick')
      row.append(node('span', name, 'album-tick-name'), node('span', albumCountText(photos), 'album-tick-meta'))
      return row
    }))
    const content = box(title, node('p', 'You can add more after this.'), rows, button('Cancel', () => closeModal(content)))
    openModal(everything.element, content, { focus: () => title.focus({ preventScroll: true }) })
  }

  function choose(next, opener, { undo = false } = {}) {
    if (!wanted) base = list.data.choice.version
    wanted = next
    undoing = undo
    renderOverview()
    void sendWanted(opener)
  }

  // Taps that follow quickly go together, after the one that's on its way.
  async function sendWanted(opener) {
    if (sending) return
    sending = true
    const before = served()
    let version = null
    say('')
    try {
      while (wanted && !sameAlbumChoice(wanted, served())) {
        const target = wanted
        const reply = await orAskEmpty(opener, {
          send: ({ allowEmpty } = {}) => api('/api/tv-choice', {
            version: base, mode: target.mode, albums: target.mode === 'albums' ? target.albums : [], ...(allowEmpty && { allowEmpty })
          }),
          done: () => sameAlbumChoice(target, served()),
          changed(current) {
            base = current.choice.version
            take(current)
          }
        })
        if (stopped) return
        if (!reply) {
          wanted = null
          break
        }
        version = base = reply.choice.version
        if (wanted === target) wanted = null
        take(reply)
      }
      wanted = null
      if (version !== null) {
        const words = playsText()
        say(words, {
          valid: () => list.data.choice.version === version && playsText() === words,
          // Not after an Undo: its message comes up in the same place, and a second quick tap would take the Undo back.
          action: undoing ? null : { label: 'Undo', onClick: () => choose(before, everything.element, { undo: true }) }
        })
      }
    } catch (error) {
      if (stopped) return
      const target = wanted
      wanted = null
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.current) take(error.current)
      if (error.message === 'choice-changed') {
        const words = 'Someone else just changed this. ' + playsText()
        say(target && sameAlbumChoice(target, served()) ? playsText() : words + ' Tap again if you want something else.')
      } else if (error.status === undefined) say('Couldn’t confirm whether this was saved. Checking what plays…', { checking: true })
      else say(problemText(error))
    } finally {
      sending = false
      if (!stopped) render()
    }
  }

  // Some changes leave the TV with nothing to play. The server refuses those until somebody says it's fine.
  //   send({ allowEmpty, choiceVersion })   asks for the change
  //   done()      whether the list says it went through, for when no answer came
  //   changed(current)   somebody else changed something, and this is how it is now
  // It gives the answer, or nothing when they thought better of it.
  async function orAskEmpty(opener, { send, done, changed = () => {}, workingLabel }) {
    async function attempt(options) {
      try { return await send(options) } catch (error) {
        if (error.status !== undefined) throw error
        await list.refresh('change')
        if (stopped || !done()) throw error
        return list.data
      }
    }
    try { return await attempt() } catch (error) {
      if (error.message !== 'nothing-to-show' || !error.current || stopped) throw error
      changed(error.current)
      return new Promise((resolve, reject) => ask(error.current, false, resolve, reject))
    }
    function ask(current, stale, resolve, reject) {
      confirmEmptyTv(opener, {
        stale, workingLabel, formatError: problemText, onAccessLost, onCancel: () => resolve(null),
        async onConfirm(content) {
          try {
            let reply
            try { reply = await attempt({ allowEmpty: true, choiceVersion: current.choice.version }) } catch (error) {
              if (!error.current || error.message === 'nothing-to-show') throw error
              changed(error.current)
              reply = await attempt() // It may not leave the TV empty any more, so that's tried first.
            }
            closeModal(content)
            resolve(reply)
          } catch (error) {
            if (stopped) return
            if (error.message === 'nothing-to-show' && error.current && isShown()) {
              changed(error.current)
              return ask(error.current, true, resolve, reject)
            }
            if (isShown() && error.message !== 'not-found') throw error // The question says it, and they can try again.
            closeModal(content)
            reject(error)
          }
        }
      })
    }
  }

  // --- All the albums ---

  const covered = new Map() // By album: { item, open, draw, tick }

  function makeCover(id) {
    const cover = albumCover({ node, rowButton }, id, () => openAlbum(id))
    const mark = rowButton('tick:' + id, '', () => tick(id), 'album-mark')
    mark.dataset.singleTap = ''
    const pill = node('span', 'Play', 'album-plays-mark')
    mark.append(pill)
    cover.item.append(mark)
    cover.tick = mark
    covered.set(id, cover)
    return cover
  }

  function renderOverview() {
    if (at.album) return
    renderEverything()
    const { mode, albums: ids } = asked()
    const wantedIds = new Set(mode === 'albums' ? ids : [])
    const photos = [...list.data.shown, ...list.data.hidden ?? []]
    noAlbums.hidden = albums().length > 0
    covers.hidden = !noAlbums.hidden
    for (const [id, { item }] of covered) {
      if (findAlbum(id)) continue
      item.remove()
      covered.delete(id)
    }
    albums().forEach(({ id, name, photos: count }, index) => {
      const cover = covered.get(id) ?? makeCover(id)
      const inside = photos.filter(inThis(id))
      const on = wantedIds.has(id)
      const words = albumCountText(count) + (inside.length && !inside.some(playable) ? inside.every(({ state }) => state === 'hidden') ? ', all hidden' : ', none can play' : '')
      cover.draw(name, words, inside)
      cover.open.setAttribute('aria-label', 'Open ' + name + ', ' + words + (mode === 'albums' && on ? ', plays on the TV' : ''))
      cover.tick.setAttribute('aria-label', (on ? 'Playing ' : mode === 'all' ? 'Play only ' : 'Play ') + name + ' on the TV')
      setTextIfChanged(cover.tick.firstChild, on ? 'Playing' : 'Play')
      cover.tick.setAttribute('aria-pressed', String(on))
      cover.tick.setAttribute('aria-busy', String(Boolean(wanted)))
      if (covers.children[index] !== cover.item) covers.insertBefore(cover.item, covers.children[index] ?? null)
    })
  }

  function renderEverything() {
    if (!list.data?.choice) return
    const { mode } = asked()
    const playing = list.data.shown.filter(({ plays }) => plays).length
    everything.element.parentElement.hidden = mode === 'all' && !albums().length
    everything.update(mode === 'all', Boolean(wanted))
    // Without a connection nobody knows what plays by now.
    const known = counted && !offline && !wanted
    const empty = known && !playing
    const words = empty ? 'Nothing plays. The TV shows the plain background.' : (mode === 'all' ? 'Or tap Play on an album to play only that one' : 'Only these albums play' + (known ? ': ' + albumCountText(playing) : ''))
    if (everythingWords.textContent !== words) everythingWords.textContent = words
    everythingWords.classList.toggle('album-nothing', empty)
  }

  // --- One album ---

  const newestFirst = (a, b) => b.added - a.added || b.id.localeCompare(a.id)
  const libraryPhotos = () => [...list.data.shown, ...list.data.hidden ?? []].sort(newestFirst)

  function findInAlbum(id) {
    const photo = list.find(id)
    return photo && ['shown', 'hidden'].includes(photo.state) && inThis(at.album)(photo) ? photo : null
  }

  function look(photo, { number, moved }) {
    const inside = findInAlbum(photo.id)
    return {
      src: photo.fileMissing ? null : photoImagePath(photo, 'thumb'), dim: !inside,
      icon: !inside ? photo.state === 'deleted' ? 'delete' : 'leave' : photo.fileMissing ? 'missing' : null,
      tag: photo.state === 'hidden' ? 'Hidden' : isOnTV(photo) ? 'On the TV' : null,
      label: 'Photo ' + number + (photo.fileMissing ? ', file missing' : '') + (photo.state === 'hidden' ? ', hidden' : isOnTV(photo) ? ', on the TV now' : '') + (inside && !moved ? '' : ', not in this album any more')
    }
  }

  function openAlbum(id) {
    history.pushState({ album: id }, '', '/albums#album=' + id)
    render()
  }

  function leaveAlbum() {
    if (history.state?.album === at.album) return history.back()
    history.replaceState(null, '', location.pathname)
    render()
  }

  function saveScroll() {
    if (at.album || !drawn) return
    scroll = Math.max(0, Math.round(window.scrollY || 0))
    saveDraft(key + 'scroll', String(scroll))
  }

  function renderAlbum() {
    const album = findAlbum(at.album)
    const photos = libraryPhotos().filter(inThis(album.id))
    grid.update([{ key: 'album', title: '', photos }], { settle, find: list.find })
    settle = false
    const plays = list.data.choice.mode === 'albums' && album.onTv && photos.some(({ plays }) => plays)
    const hidden = photos.filter(({ state }) => state === 'hidden').length
    const words = !photos.length ? '' : albumCountText(photos.length) + (hidden ? ', ' + hidden.toLocaleString('en') + ' hidden' : '') + (plays ? ' · Plays on the TV' : '')
    if (about.textContent !== words) about.textContent = words
    select.hidden = !photos.length
    select.classList.toggle('photo-away', grid.isChoosing())
    const empty = grid.isEmpty()
    add.hidden = sendNew.hidden = empty // The ones in the middle of the page are enough.
    if (nothing.hidden === empty || !nothing.childElementCount) {
      nothing.hidden = !empty
      if (empty) {
        const addSome = rowButton('album-empty-add', 'Add photos', openPicker, 'primary')
        const sendSome = rowButton('album-empty-send', 'Send new photos', sendHere)
        nothing.replaceChildren(emptyState('album', 'No photos in this album yet', 'Choose from the photos that are here, or send new ones.', addSome, sendSome))
      }
    }
    bar.render()
  }

  function choosing() {
    bar.render()
    select.classList.toggle('photo-away', grid.isChoosing())
    messages.render()
    if (!grid.isChoosing() && isShown() && !dialog.open && !viewing.isOpen() && !select.hidden && at.album && !at.picking) select.focus({ preventScroll: true })
  }

  function onBusy(text) {
    if (library.isChoosing()) pickBar.setWorking(text)
    else if (grid.isChoosing()) bar.setWorking(text)
    else if (text && !dialog.open && !viewing.isOpen()) say(text)
    viewing.update()
  }

  function applied(results, { settle: done = false, ids = [], albums: filed, undoing } = {}) {
    list.update(results)
    if (filed) list.updateAlbums(filed)
    if (done && ids.some(id => grid.chosen().includes(id))) grid.stop()
    if (done) settle = true
    if (filed && !filed.removing) {
      if (at.picking && filed.album === at.album) closePicker(true)
      else saveDraft(pickKey(filed.album), null)
    }
    render()
    if (undoing && viewing.isOpen() && filed?.changed.length === 1) viewing.goTo(filed.changed[0])
  }

  function closedPhoto(id) {
    if (!isShown() || !at.album || albumAddress().album !== at.album) return
    settle = true
    renderAlbum()
    if (!dialog.open && !grid.focus(id)) heading.focus({ preventScroll: true })
  }

  // --- Adding from the library ---

  const pickKey = id => key + 'pick:' + id

  function openPicker() {
    filter = 'all'
    history.pushState({ album: at.album, pick: true }, '', '/albums#album=' + at.album + '&pick=1')
    render()
  }

  // Going back keeps what was chosen for next time. Cancel doesn't, and neither does having added it.
  function closePicker(forget) {
    if (forget) dropPicked(at.album)
    if (!isShown() || !at.picking) return
    if (history.state?.pick) return history.back()
    history.replaceState(null, '', '/albums#album=' + at.album)
    render()
  }

  function dropPicked(id) {
    if (id === at.album) picked = new Set()
    saveDraft(pickKey(id), null)
  }

  function startPicking() {
    let saved = []
    try { saved = JSON.parse(readDraft(pickKey(at.album))) ?? [] } catch { /* Then it starts with none. */ }
    picked = new Set(Array.isArray(saved) ? saved : [])
    renderPicker()
    library.begin({ stays: true, chosen: [...picked] })
  }

  let ending = false
  function endPicking() {
    if (!library.isChoosing()) return
    ending = true
    pickBar.setWorking(null)
    library.stop()
    ending = false
    pickBar.render()
    library.clear()
  }

  function picking() {
    if (ending) return
    if (!library.isChoosing()) return closePicker(true) // Cancel, in the bar.
    const now = new Set(library.chosen())
    for (const id of library.ids()) {
      if (now.has(id)) picked.add(id)
      else picked.delete(id)
    }
    savePicked()
    renderFilters()
    pickBar.render()
  }

  function savePicked() { saveDraft(pickKey(at.album), picked.size ? JSON.stringify([...picked]) : null) }

  const mayAdd = photo => !inThis(at.album)(photo)
  function renderPicker() {
    const all = libraryPhotos()
    const free = all.filter(mayAdd)
    const ids = new Set(free.map(({ id }) => id))
    for (const id of picked) if (!ids.has(id)) picked.delete(id) // Somebody else added or deleted it meanwhile.
    const photos = filter === 'chosen' ? free.filter(({ id }) => picked.has(id)) : filter === 'all' ? free : free.filter(({ state }) => state === filter)
    library.update(photoGroups(photos, Date.now()), { settle: settle || !library.isChoosing(), find: list.find })
    settle = false
    const inside = all.length - free.length
    const words = inside ? albumCountText(inside) + (inside === 1 ? ' is' : ' are') + ' already in it.' : ''
    if (pickAbout.textContent !== words) pickAbout.textContent = words
    pickAbout.hidden = !words
    renderFilters(free)
    const none = !library.isEmpty() ? '' : filter === 'chosen' ? 'Nothing chosen yet' : !all.length ? 'No photos yet' : !free.length ? 'Every photo is already in it' : 'No photos here'
    if (noneToPick.dataset.words !== none) {
      noneToPick.dataset.words = none
      noneToPick.replaceChildren(...(none ? [emptyState('photos', none)] : []))
    }
    pickBar.render()
  }

  function renderFilters(free = libraryPhotos().filter(mayAdd)) {
    const hidden = free.filter(({ state }) => state === 'hidden').length
    filters.element.hidden = !free.length
    filters.update({ shown: hidden ? undefined : null, hidden: hidden || null, chosen: picked.size }, filter)
  }

  function lookInLibrary(photo, { number }) {
    const taken = !mayAdd(photo)
    const gone = !['shown', 'hidden'].includes(photo.state)
    return {
      src: photo.fileMissing ? null : photoImagePath(photo, 'thumb'), dim: taken || gone, icon: gone ? 'delete' : taken ? 'album' : photo.fileMissing ? 'missing' : null,
      tag: photo.state === 'hidden' ? 'Hidden' : null,
      label: 'Photo ' + number + (photo.fileMissing ? ', file missing' : '') + (photo.state === 'hidden' ? ', hidden' : '') + (taken ? ', already in this album' : gone ? ', deleted' : '')
    }
  }

  function filterLibrary(name) {
    if (filter === name) return
    filter = name
    settle = true
    window.scrollTo(0, 0)
    const chosen = [...picked]
    renderPicker()
    library.choose(chosen) // The ones another filter had left out.
  }

  // --- New, rename and remove ---

  // Asking for a name. Closing it doesn't stop what's on its way: the page still says how it ended.
  function askName(opener, { title, value, draft, label, busyLabel, send, done, arrived, failed, lost }) {
    const heading = node('h2', title)
    heading.id = 'dialog-title'
    const form = node('form')
    const field = node('label', 'Name')
    const input = node('input')
    input.maxLength = ALBUM_MAX_NAME
    input.autocomplete = 'off'
    input.enterKeyHint = 'done'
    input.placeholder = 'Holiday photos'
    input.value = readDraft(draft) ?? value
    input.addEventListener('input', () => saveDraft(draft, input.value))
    field.append(input)
    const error = status()
    const save = node('button', label, 'primary')
    save.type = 'submit'
    save.dataset.singleTap = ''
    let closed = false
    let before = null // Tapping again after no answer came asks for the same change, so it's never done twice.
    const discard = () => {
      closed = true
      saveDraft(draft, null)
    }
    const cancel = button('Cancel', () => {
      discard()
      closeModal(form)
    })
    const actions = node('div', '', 'actions')
    actions.append(cancel, save)
    form.append(heading, field, error, actions)
    function tellHere(text) {
      error.textContent = text
      error.hidden = false
      if (closed) notify(text)
    }
    function finish(text) {
      discard()
      closeModal(form)
      if (text) say(text)
    }
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (save.disabled) return
      const name = input.value.trim()
      if (!albumNameIsFine(name)) {
        tellHere(problem['invalid-album-name'])
        return input.focus()
      }
      save.disabled = true
      save.textContent = busyLabel
      error.hidden = true
      if (before?.name !== name) before = { name, number: changeNumber() }
      try {
        const reply = await send(name, before.number)
        if (stopped) return
        const wasClosed = closed
        finish()
        done(reply, wasClosed)
      } catch (failure) {
        if (stopped) return
        if (failure.message === 'access-denied') {
          closeModal(form)
          return void await onAccessLost()
        }
        if (failure.status !== undefined) before = null
        else {
          await list.refresh('change')
          if (stopped) return
          if (arrived(name)) {
            const wasClosed = closed
            finish()
            return done(null, wasClosed)
          }
        }
        if (failure.current) take(failure.current)
        const text = failed?.(failure, name, finish)
        if (text !== null) tellHere(text ?? (failure.status === undefined ? lost : problemText(failure)))
      } finally {
        save.disabled = false
        save.textContent = label
      }
    })
    openModal(opener, form, { needs: 'photos', focus: () => input.focus(), discard })
  }

  function openCreate(opener) {
    if (albums().length >= ALBUM_MAX_COUNT) return say(problem['too-many-albums'])
    const had = new Set(albums().map(({ id }) => id))
    askName(opener, {
      title: 'New album', value: '', draft: key + 'create', label: 'Create album', busyLabel: 'Creating…',
      lost: 'Couldn’t confirm whether this album was created. Try again.',
      send: (name, number) => api('/api/albums/create', { name }, number),
      // Straight into it, because photos come next.
      arrived: name => albums().some(album => !had.has(album.id) && album.name === name),
      done(reply, closed) {
        if (reply) take(reply)
        say('Album created.')
        if (findAlbum(reply?.created) && !closed && isShown() && !at.album) openAlbum(reply.created)
      }
    })
  }

  function openMore(opener) {
    const album = findAlbum(at.album)
    const title = node('h2', album.name)
    title.id = 'dialog-title'
    title.tabIndex = -1
    const send = listRow({ picture: photoIcon('send'), title: 'Send new photos', details: 'From this phone, straight into the album', onTap() {
      closeModal(content)
      sendHere()
    }, arrow: false })
    send.dataset.control = 'album-send-here'
    const rename = listRow({ picture: photoIcon('rename'), title: 'Rename', onTap: () => openRename(opener, album), arrow: false })
    rename.dataset.control = 'album-rename'
    const remove = listRow({ picture: photoIcon('delete'), title: 'Remove album', details: 'The photos stay', danger: true, onTap: () => openRemove(opener, album), arrow: false })
    remove.dataset.control = 'album-remove'
    const content = menu = box(title, listCard(send, rename, remove))
    openModal(opener, content, { focus: () => title.focus({ preventScroll: true }) })
  }

  function openRename(opener, album) {
    let { version } = album
    askName(opener, {
      title: 'Rename album', value: album.name, draft: key + 'rename:' + album.id, label: 'Save name', busyLabel: 'Saving…',
      lost: 'Couldn’t confirm whether this name was saved. Try again.',
      send: (name, number) => api('/api/albums/' + album.id + '/rename', { version, name }, number),
      arrived: name => findAlbum(album.id)?.name === name,
      done(reply) {
        if (reply) take(reply)
        say('Album renamed.')
      },
      failed(error, name, finish) {
        const latest = error.current?.albums.find(({ id }) => id === album.id)
        if (error.message === 'not-found' || (error.current ? !latest : !findAlbum(album.id))) {
          finish('That album was already removed.')
          void list.refresh('change')
          return null
        }
        if (error.message !== 'album-changed' || !latest) return
        version = latest.version
        if (latest.name === name) {
          finish('Album renamed.')
          return null
        }
        return 'Someone else renamed this album to “' + latest.name + '”. Tap Save name again to use your name.'
      }
    })
  }

  function openRemove(opener, album) {
    let { version } = album
    let gone = false
    const title = node('h2')
    title.id = 'dialog-title'
    const words = node('p')
    function describe({ name, photos, leaves }) {
      title.textContent = 'Remove ' + name + '?'
      words.textContent = (!photos ? 'It has no photos.' : photos === 1 ? 'Its photo stays in the library.' : 'Its ' + photos.toLocaleString('en') + ' photos stay in the library.') +
        (leaves ? ' ' + (leaves === 1 ? '1 photo stops' : leaves.toLocaleString('en') + ' photos stop') + ' playing on the TV.' : '')
    }
    describe(album)
    const error = status()
    const cancel = button('Cancel', () => closeModal(content))
    const confirm = button('Remove album', async () => {
      if (confirm.disabled) return
      confirm.disabled = true
      confirm.textContent = 'Removing…'
      cancel.textContent = 'Close'
      error.hidden = true
      const open = () => dialog.open && content.isConnected
      try {
        const reply = await orAskEmpty(opener, {
          workingLabel: 'Removing…',
          send: ({ allowEmpty, choiceVersion } = {}) => api('/api/albums/' + album.id + '/remove', { version, ...(allowEmpty && { allowEmpty, choiceVersion }) }),
          done: () => !findAlbum(album.id),
          changed(current) {
            take(current)
            version = current.albums.find(({ id }) => id === album.id)?.version ?? version
          }
        })
        if (stopped || !reply) return
        gone = true
        if (open()) closeModal(content)
        removed(reply, album, 'Album removed.' + (album.photos ? ' The photos stay in the library.' : ''))
      } catch (failure) {
        if (stopped) return
        if (failure.message === 'access-denied') {
          closeModal(content)
          return void await onAccessLost()
        }
        const latest = failure.current?.albums.find(({ id }) => id === album.id)
        if (failure.message === 'not-found' || (failure.current && !latest)) {
          closeModal(content)
          if (failure.current) removed(failure.current, album, 'That album was already removed.')
          else {
            say('That album was already removed.')
            void list.refresh('change')
          }
          return
        }
        if (latest) {
          take(failure.current)
          version = latest.version
          describe(latest)
          error.textContent = 'Someone else updated this album. Look again, then tap Remove album.'
        } else error.textContent = failure.status === undefined ? 'Couldn’t confirm whether this album was removed. Try again.' : problemText(failure)
        error.hidden = false
        if (!open()) notify(error.textContent)
      } finally {
        if (!gone) {
          confirm.disabled = false
          confirm.textContent = 'Remove album'
          cancel.textContent = 'Cancel'
        }
      }
    }, 'danger')
    const actions = node('div', '', 'actions')
    actions.append(cancel, confirm)
    const content = box(title, words, error, actions)
    openModal(opener, content, { focus: () => cancel.focus() })
  }

  function removed(reply, album, text) {
    dropPicked(album.id)
    if (at.album === album.id && isShown()) {
      viewing.hide()
      history.replaceState(null, '', location.pathname)
    }
    take(reply)
    say(text)
  }

  // --- The frame ---

  return {
    refresh() {
      viewing.update() // What was heard about the TV may be old by now.
      void list.refresh('manual') // Somebody came back, so a look from before that doesn't count.
    },
    onHashChange() {
      viewing.onHashChange()
      render()
    },
    // Nobody answers. It says so at once, before the next list fails.
    onNews({ failed }) { if (failed?.reason && list.data && !offline) onFailed(failed) },
    onVisibilityChange() {
      if (!awake()) {
        list.growOld()
        render()
      }
      viewing.onVisibilityChange()
    },
    accessChanged: render, // The button goes with the right to control the TV.
    onShow() {
      viewing.onShow()
      settle = true
      render()
    },
    onHide() {
      saveScroll()
      grid.stop()
      viewing.onHide()
    },
    returnFocus(from) {
      if (viewing.isOpen()) return viewing.focus(from)
      const near = at.picking ? pickBar.cancel : at.album ? more : covered.get(albums()[0]?.id)?.open ?? create
      if (!focusNearestControl(main, from, near)) heading.focus({ preventScroll: true })
    },
    stop() {
      if (isShown()) saveScroll()
      stopped = true
      clearInterval(poll)
      messages.stop()
      viewing.stop()
      grid.remove()
      library.remove()
    }
  }
}
