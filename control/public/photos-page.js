import { monthNames, shortDate } from './dates.js'
import { gamePhotosPanel } from './game-photos.js'
import { emptyState, icon, listCard, listRow, segments } from './parts.js'
import { daysLeftText, photoChanges, photoDownload, photoImagePath } from './photo-changes.js'
import { photoGrid } from './photo-grid.js'
import { photoList, photoMessages, showingAlbumsText, slowText } from './photo-list.js'
import { photoSelectBar } from './photo-select.js'
import { reviewScreen } from './review.js'
import { can } from './rights.js'
import { openPlayed } from './played-page.js'
import { photoViewerWithTv } from './show-now.js'
import { uploadPanel } from './upload-page.js'

const GUAM_MS = 10 * 3_600_000 // Always ten hours ahead, with no summer time.
const PHOTO_DAY_MS = 86_400_000
const photoDay = time => Math.floor((time + GUAM_MS) / PHOTO_DAY_MS)

const SAME_GOING_MS = 30 * 60_000 // Sending many takes a while, and somebody may choose a few more.
const NEW_FOR_MS = 7 * PHOTO_DAY_MS

// What came in last: the newest photo somebody sent, and the ones they sent with it. Two people may send at once.
export function lastAdded(photos, now) {
  const sender = photo => photo.mine ? 'mine' : photo.addedBy ?? ''
  const sent = photos.filter(photo => !photo.fromLibrary).sort((a, b) => b.added - a.added)
  if (!sent.length || now - sent[0].added > NEW_FOR_MS) return null
  const batch = []
  for (const photo of sent) {
    if (sender(photo) !== sender(sent[0])) continue
    if (batch.length && batch.at(-1).added - photo.added > SAME_GOING_MS) break
    batch.push(photo)
  }
  return { photos: batch, mine: Boolean(sent[0].mine), by: sent[0].addedBy }
}

// Photos under Today, Yesterday, This week, Last week, and then by month.
export function photoGroups(photos, now) {
  const today = photoDay(now)
  const monday = today - (today + 3) % 7 // Day 0 was a Thursday.
  const groups = []
  for (const photo of photos) {
    const day = photoDay(photo.added ?? 0)
    let key = day >= today ? 'today' : day === today - 1 ? 'yesterday' : day >= monday ? 'week' : day >= monday - 7 ? 'last-week' : null
    const date = key ? null : new Date(day * PHOTO_DAY_MS)
    key ??= date.getUTCFullYear() + '-' + (date.getUTCMonth() + 1)
    if (groups.at(-1)?.key !== key) {
      const title = { today: 'Today', yesterday: 'Yesterday', week: 'This week', 'last-week': 'Last week' }[key] ??
        monthNames[date.getUTCMonth()] + (date.getUTCFullYear() === new Date(today * PHOTO_DAY_MS).getUTCFullYear() ? '' : ' ' + date.getUTCFullYear())
      groups.push({ key, title, photos: [] })
    }
    groups.at(-1).photos.push(photo)
  }
  return groups
}

const FILTERS = {
  all: 'All photos', added: 'Just added', unassigned: 'Not in an album', hidden: 'Hidden', skipped: 'Skipped', deleted: 'Recently deleted'
}

// The library: every photo on the TV and the hidden ones, one photo over the whole screen (photo-viewer.js), choosing
// many (photo-select.js), and sending photos (upload-page.js), which goes on while another tab is open.
export function photosScreen({
  main, viewer, isShown, awake, node, box, panel, button, status, api, sendOnce, read, run, changeNumber, problem, rowButton,
  readDraft, saveDraft, notify, toast, strip, enterScreen, openModal, openAnywhere, closeModal, dropDialog, leaveDialog, setDialogBusy, dismissDialog, dialog,
  confirmEmptyTv, focusNearestControl, isVisible, onAccessLost, photoSections, tell, visit, news
}) {
  const mayEdit = () => can(viewer, 'photos')
  const mayRemoveForGood = () => can(viewer, 'owner')
  const key = 'photos:' + viewer.id + ':'
  const savedFilter = readDraft(key + 'filter')
  let filter = mayEdit() && savedFilter !== 'added' && Object.hasOwn(FILTERS, savedFilter ?? '') ? savedFilter : 'all'
  let order = mayEdit() && readDraft(key + 'order') === 'oldest' ? 'oldest' : 'newest'
  let wasEditing = mayEdit()
  let stopped = false
  let offline = false
  let settle = true // The next time it's drawn, photos that left the list go.
  let openedAt = Date.now() // "Today" stays what it was while somebody looks at the list.
  let startAt = Number(readDraft(key + 'scroll')) || 0
  let review = null
  let gamesFor = null // { section, id } in the "…" of a photo
  const seen = new Set() // Sent photos that have been in the list.
  const heard = new Map() // What Hafa TV said about a sent photo itself, and the last list that was asked for by then.
  let bringing = false

  const isCurrent = () => !stopped
  const isOnTV = photo => Boolean(photo.onTV && !offline && !list.isOld()) // Without an answer nobody knows.
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const grid = photoGrid({
    node, button, look, onOpen: id => viewing.open(id), onChoosing: choosing, mayChoose: () => mayEdit() && filter !== 'skipped',
    mayPick: id => filter !== 'added' || list.find(id)?.state !== 'deleted', // Those are only there to see what went.
    covered: () => bar.bar.offsetHeight ?? 0
  })
  const messages = photoMessages({
    toast, strip, isCurrent, paused: () => grid.isChoosing(),
    trouble: () => offline ? slowText(problem, uploads?.sendingSlow())
      : games.isBehind() ? 'The games couldn’t be updated. A photo you just changed may still show in a game for up to 10 minutes.' : ''
  })
  const { say } = messages
  const many = photoChanges({
    node, button, status, box, api, run, notify, problem, changeNumber, openModal, closeModal, mayEdit, mayRemoveForGood,
    now: () => ({ list: list.data, photos: list.all(), albums: list.data?.albums, showing: showingAlbumsText(list.data) }),
    isCurrent: () => !stopped && mayEdit(),
    confirmEmptyTv, applied, onAccessLost, onBusy, readDraft, saveDraft, draftKey: key + 'date:',
    say: (text, action) => say(text, { action }),
    reload: () => list.refresh('change')
  })
  const bar = photoSelectBar({ node, button, grid, chosen: chosenPhotos, actions: chosenActions, start: startMany })
  const viewing = photoViewerWithTv({
    node, button, path: '/photos', order: () => grid.ids(), find: findForViewer, actions: viewerActions, onClose: closedPhoto, isOnTV, leaveSheet: leaveDialog,
    tv: { viewer, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast }
  })
  const games = gamePhotosPanel({
    node, box, button, api, notify, openModal, closeModal, setDialogBusy, onAccessLost,
    isCurrent: () => isCurrent() && isShown(), // An answer that comes late opens nothing on another tab.
    photos: () => list.all(), find: id => list.find(id), refresh: () => list.refresh('change'), onBehind: () => messages.render()
  })
  const sentIds = new Set() // Waiting for somebody's check.
  const uploads = uploadPanel({
    node, button, api, readDraft, saveDraft, key: key + 'uploads', onAccessLost,
    refresh: () => list.refresh('after'), canEdit: mayEdit, onSendingChange: () => messages.render(),
    async known() {
      // Dropped on another screen before there was a list. Without an answer it goes on all the same.
      if (!list.data) await Promise.race([list.refresh('change'), new Promise(resolve => setTimeout(resolve, 5_000))])
      return new Set(list.all().map(({ id }) => id))
    },
    albums: () => list.data?.albums ?? [],
    describe: describeSent,
    onHeard({ id, state }) {
      heard.set(id, { state, asked: list.asked })
      if (state === 'waiting') sentIds.add(id)
      else sentIds.delete(id)
      if (!mayEdit()) tell({ sent: [...sentIds] }) // TV says that it was sent.
    },
    onChosen(album) {
      if (!album) showNewest()
    },
    async seeThem() {
      if (!isShown()) visit('/photos')
      await list.refresh('change') // With the last one in it.
      if (!stopped && !showAdded(photo => photo.mine)) showNewest()
    },
    async bringBack(photos, opener) {
      if (bringing) return
      bringing = true
      try {
        await newerList() // Somebody may have brought it back or deleted it for good since.
        if (stopped || !mayEdit()) return
        const current = theirs(photos).filter(photo => photo?.state === 'deleted')
        if (current.length) {
          if (!isShown()) visit('/photos') // There it can say what didn't work.
          await many.start('undelete', current, opener)
        } else if (offline) say(problem['try-again'])
        else return 'nothing-to-do'
      } finally { bringing = false }
    },
    say: (text, action, tone) => say(text, { action, tone }),
    async chooseAlbum(photos, opener) {
      if (!isShown()) visit('/photos')
      if (theirs(photos).includes(undefined)) await newerList() // The last ones may not be in the list yet.
      if (stopped || !mayEdit()) return
      const all = theirs(photos)
      const current = all.filter(Boolean)
      const missing = all.length - current.length
      if (missing && offline) return say(problem['try-again']) // Never some of them without a word.
      if (current.length && list.data?.albums) many.pickAlbum(current, false, opener)
      if (missing) say(number(missing) + (missing === 1 ? ' isn’t' : ' aren’t') + ' there any more.')
    },
    onAlbums({ choice, albums }) {
      if (list.data) Object.assign(list.data, { choice, albums })
      void list.refresh('change')
    },
    isFree: () => !dialog.open && !viewing.isOpen(),
    openList(content, opener) {
      openAnywhere(opener, content, { needs: 'member', focus: () => content.firstChild.focus({ preventScroll: true }) })
    },
    closeList: closeModal,
    async openPhoto({ id }) {
      dismissDialog()
      if (!isShown()) visit('/photos')
      await list.refresh('change')
      if (stopped) return
      if (findForViewer(list.find(id)?.id)) viewing.open(id)
      else say('This photo is no longer available.')
    }
  })

  // The list's lines and pictures go when the sheet does: there may be hundreds.
  const sheetClosed = () => { if (!dialog.open) uploads.close() }
  dialog.addEventListener('close', sheetClosed)

  // --- The page ---

  const heading = node('h1', 'Photos')
  const select = rowButton('select-photos', 'Select', () => {
    grid.begin()
    bar.cancel.focus({ preventScroll: true })
  }, 'photo-quiet')
  const add = button('', () => uploads.choose(), 'primary photo-add')
  add.dataset.control = 'add-photos'
  add.dataset.singleTap = ''
  add.append(icon('plus'), node('span', 'Add photos'))
  const headerActions = node('div', '', 'actions')
  headerActions.append(select, add)
  const header = node('div', '', 'heading photo-header')
  header.append(heading, headerActions)
  const about = node('p', '', 'photo-count')
  const empties = rowButton('empty-deleted', 'Delete all for good', opener => many.start('remove', list.data.deleted, opener), 'danger')
  const filterWords = node('span')
  const filterButton = rowButton('photo-filter', '', openFilter, 'photo-filter')
  filterButton.setAttribute('aria-haspopup', 'dialog')
  filterButton.append(icon('filter'), filterWords)
  const tools = node('div', '', 'photo-tools')
  const everything = rowButton('all-photos', 'All photos', () => filterPhotos('all'))
  const takeOut = rowButton('delete-added', 'Delete all', opener => many.start('delete', listed().filter(({ state }) => state !== 'deleted'), opener), 'danger')
  tools.append(about, empties, everything, takeOut, filterButton)
  tools.hidden = true
  // The first thing in the library: what came in last, so anybody can look, and take some out again.
  const latest = rowButton('just-added', '', () => showAdded(), 'photo-latest')
  const latestPicture = node('img')
  latestPicture.alt = ''
  const latestWords = node('span', '', 'photo-latest-words')
  const latestLine = node('span')
  latestWords.append(node('strong', 'Just added'), latestLine)
  latest.append(latestWords, icon('right'))
  latest.hidden = true
  // And back to one that was on the TV a moment ago.
  const lastPlayed = rowButton('just-played', '', () => openPlayed(visit), 'photo-latest photo-played')
  const playedWords = node('span', '', 'photo-latest-words')
  playedWords.append(node('strong', 'Just played'), node('span', 'What was on the TV'))
  const playedPicture = node('span', '', 'photo-played-picture')
  playedPicture.append(icon('tv'))
  lastPlayed.append(playedPicture, playedWords, icon('right'))
  lastPlayed.hidden = true
  let addedIds = [] // The ones that are being looked at. They stay, whatever comes in or goes meanwhile.
  const goesSoon = node('p', 'Each photo is deleted for good when its days run out.', 'photo-note details')
  goesSoon.hidden = true
  const loading = node('p', 'Loading photos…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')
  const nothing = node('div', '', 'photo-nothing')
  main.replaceChildren(header, photoSections(), loading, recovery, latest, lastPlayed, tools, goesSoon, grid.element, nothing, bar.bar)
  enterScreen(heading)
  void list.refresh()
  const poll = setInterval(() => { if (awake()) void list.refresh() }, 3000)

  // --- The list ---

  function onData() {
    offline = false
    loading.hidden = true
    recovery.replaceChildren()
    messages.settle()
    games.follow(list.data.gamesBehind)
    render()
    uploads.sync()
    review?.render()
    followGames()
  }

  function onFailed(error) {
    loading.hidden = true
    if (list.data) {
      offline = true
      render()
      return messages.render()
    }
    const line = node('p', 'Couldn’t load photos.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
    line.role = 'status'
    recovery.replaceChildren(line, button('Try again', () => void list.refresh('manual')))
  }

  const newestFirst = (a, b) => b.added - a.added || b.id.localeCompare(a.id)
  const inAlbum = photo => Array.isArray(photo.albums) && photo.albums.length > 0

  function listed() {
    const { data } = list
    if (!data) return []
    if (filter === 'added') return addedIds.map(id => list.find(id)).filter(photo => photo && ['shown', 'hidden', 'deleted'].includes(photo.state))
    const photos = filter === 'unassigned' ? data.shown.filter(photo => !inAlbum(photo))
      : filter !== 'all' ? data[filter] ?? []
        : data.hidden?.length ? [...data.shown, ...data.hidden].sort(newestFirst) : data.shown
    return order === 'oldest' && filter !== 'deleted' && filter !== 'skipped' ? photos.toReversed() : photos
  }

  function look(photo, { number, moved }) {
    const { state } = photo
    const filed = filter === 'unassigned' && state === 'shown' && inAlbum(photo)
    const away = state === 'hidden' && filter !== 'hidden' ? 'hide' : state === 'deleted' && filter !== 'deleted' ? 'delete'
      : filed ? 'album' : moved ? (filter === 'hidden' ? 'show' : 'restore') : null
    const left = state === 'deleted' && daysLeftText(photo.daysLeft)
    return {
      src: photo.fileMissing ? null : photoImagePath(photo, 'thumb'),
      icon: away ?? (photo.fileMissing ? 'missing' : null), dim: Boolean(away),
      tag: isOnTV(photo) ? 'On the TV' : filter === 'deleted' && left ? left : null,
      label: 'Photo ' + number + ', added ' + shortDate.format(photo.added ?? 0) + (photo.fileMissing ? ', file missing' : '') +
        (state !== 'shown' ? ', ' + { hidden: 'hidden', deleted: left ? left.toLowerCase() : 'deleted', skipped: 'skipped', waiting: 'waiting to be checked' }[state]
          : isOnTV(photo) ? ', on the TV now' : photo.plays === false ? ', isn’t playing' : '') + (filed ? ', in an album' : '') + (photo.sentAgain ? ', sent again' : '')
    }
  }

  // Nothing is drawn while another tab is open: the scroll position is that one's.
  function render() {
    if (!list.data || !isShown()) return
    const photos = listed()
    if (settle) openedAt = Date.now()
    grid.update(filter === 'deleted' ? [{ key: 'deleted', title: '', photos }] : photoGroups(photos, openedAt), { settle, find: list.find })
    settle = false
    renderTools(photos)
    renderNothing()
    bar.render()
    viewing.update()
    if (gamesFor?.section.isConnected && dialog.open) games.render(gamesFor.section, list.find(gamesFor.id))
    if (startAt !== null) {
      window.scrollTo(0, startAt)
      startAt = null
      viewing.follow()
    }
  }

  const number = count => count === 1 ? '1 photo' : count.toLocaleString('en') + ' photos'

  const latestBatch = (which = () => true) => lastAdded([...list.data.shown, ...(list.data.hidden ?? [])].filter(which), Date.now())

  function addedWords({ photos, mine, by }) {
    const day = photoDay(photos[0].added)
    const today = photoDay(Date.now())
    const when = day === today ? 'Today' : day === today - 1 ? 'Yesterday' : shortDate.format(photos[0].added)
    return when + ', ' + number(photos.length) + (mine ? ' from you' : by ? ' from ' + by : '')
  }

  function renderLatest() {
    const batch = filter === 'all' && !grid.isChoosing() ? latestBatch() : null
    latest.hidden = !batch
    const older = news().now && !news().now.played // An older server doesn't know what played.
    lastPlayed.hidden = filter !== 'all' || grid.isChoosing() || !list.data.shown.length || Boolean(older)
    if (!batch) return
    const text = addedWords(batch)
    if (latestLine.textContent !== text) latestLine.textContent = text
    const first = batch.photos.find(photo => !photo.fileMissing)
    const src = first ? photoImagePath(first, 'thumb') : ''
    if (!src) return latestPicture.remove()
    if (latestPicture.dataset.src !== src) latestPicture.src = latestPicture.dataset.src = src
    if (!latestPicture.isConnected) latest.insertBefore(latestPicture, latest.firstChild)
  }

  function showAdded(which) {
    const batch = list.data && latestBatch(which)
    if (!batch) return false
    addedIds = batch.photos.map(({ id }) => id)
    filterPhotos('added')
    return true
  }

  function renderTools(photos) {
    renderLatest()
    everything.hidden = filter !== 'added'
    takeOut.hidden = filter !== 'added' || !mayEdit() || !photos.some(({ state }) => state !== 'deleted')
    const { shown, hidden, deleted } = list.data
    tools.hidden = false
    select.hidden = !mayEdit() || filter === 'skipped' || !photos.some(({ state }) => filter !== 'added' || state !== 'deleted')
    select.classList.toggle('photo-away', grid.isChoosing())
    empties.hidden = filter !== 'deleted' || !mayRemoveForGood() || !deleted?.length
    goesSoon.hidden = filter !== 'deleted' || !photos.length
    filterButton.hidden = filter === 'added' || !hidden // Without hidden photos in the list there's nothing to filter.
    filterWords.textContent = filter === 'all' ? 'Filter' : FILTERS[filter]
    filterButton.setAttribute('aria-pressed', String(filter !== 'all'))
    filterButton.setAttribute('aria-label', filter === 'all' ? 'Filter' : 'Filter: ' + FILTERS[filter])
    const [text, link] = countWords(photos, shown)
    const drawn = text + (link ? '|' : '')
    if (about.dataset.drawn === drawn) return
    about.dataset.drawn = drawn
    about.replaceChildren(node('span', text))
    if (link) {
      const choose = node('a', 'Choose albums', 'text-link')
      choose.href = '/albums'
      about.append(choose)
    }
  }

  // How many there are, and how many of them the TV plays.
  function countWords(photos, shown) {
    if (!photos.length) return ['']
    if (filter === 'added') {
      const there = photos.filter(({ state }) => state !== 'deleted')
      return [there.length ? addedWords({ photos: there, mine: there[0].mine, by: there[0].addedBy }) : 'They’re in Recently deleted now.']
    }
    if (filter !== 'all') return [number(photos.length)]
    const hidden = photos.length - shown.length
    const all = number(photos.length) + (hidden ? ', ' + hidden.toLocaleString('en') + ' hidden' : '')
    const today = shown.filter(photo => photo.inRotation).length
    if (mayEdit() && list.data.choice?.mode === 'albums') {
      const playing = shown.filter(photo => photo.plays).length
      if (!playing) return [all + '. No photos are playing. ', true]
      return [all + '. The TV plays ' + showingAlbumsText(list.data) + ': ' + number(playing) + (today < playing ? ', ' + today.toLocaleString('en') + ' of them today.' : '.')]
    }
    return [all + (today < shown.length ? '. ' + today.toLocaleString('en') + ' of them take their turn on the TV today.' : '')]
  }

  function renderNothing() {
    const show = grid.isEmpty() && !(filter === 'skipped' && review?.hasSkippedItems())
    nothing.hidden = !show
    if (!show || nothing.dataset.filter === filter + mayEdit()) return
    nothing.dataset.filter = filter + mayEdit()
    nothing.replaceChildren({
      all: () => emptyState('photos', 'No photos yet', mayEdit() ? 'Photos you add here show on the TV.' : 'Photos you add show here once they’re on the TV.'),
      added: () => emptyState('photos', 'Nothing here any more'),
      unassigned: () => emptyState('album', 'Every photo is in an album'),
      hidden: () => emptyState('hidden', 'No hidden photos', 'A photo you hide stays here and leaves the TV.'),
      skipped: () => emptyState('check', 'No skipped photos'),
      deleted: () => emptyState('clock', 'Nothing here', 'Photos you delete stay here for 30 days, in case you want them back.')
    }[filter]())
  }

  // --- The filter ---

  function openFilter(opener) {
    const title = node('h2', 'Show')
    title.id = 'dialog-title'
    const { data } = list
    const content = box(title)
    if (data.hidden) {
      const counts = {
        all: data.shown.length + data.hidden.length, unassigned: data.shown.filter(photo => !inAlbum(photo)).length,
        hidden: data.hidden.length, skipped: data.skipped?.length, deleted: data.deleted?.length
      }
      const offered = Object.keys(FILTERS).filter(name => name !== 'added' && (name !== 'unassigned' || Array.isArray(data.albums)) && (name !== 'deleted' || data.deleted))
      content.append(listCard(...offered.map(name => {
        const row = listRow({
          title: FILTERS[name], value: counts[name] ? counts[name].toLocaleString('en') : '', arrow: false,
          onTap() {
            closeModal(content)
            filterPhotos(name)
          }
        })
        row.dataset.control = 'photo-filter:' + name
        row.setAttribute('aria-pressed', String(name === filter))
        return row
      })))
    }
    if (filter !== 'deleted' && filter !== 'skipped') {
      const orders = segments('Order', [{ key: 'newest', label: 'Newest first' }, { key: 'oldest', label: 'Oldest first' }], {
        onPick(picked) {
          closeModal(content)
          if (picked === order) return
          order = picked
          saveDraft(key + 'order', order)
          startOver()
        }
      })
      orders.update({}, order)
      content.append(orders.element)
    }
    if (mayEdit() && games.isAvailable()) {
      const row = listRow({ picture: 'games', title: 'Photos for games', details: 'Which photos the games ask about', onTap: () => games.open(opener) })
      row.dataset.control = 'game-photos'
      content.append(listCard(row))
    }
    title.tabIndex = -1
    openModal(opener, content, { needs: 'photos', focus: () => title.focus({ preventScroll: true }) })
  }

  function startOver() {
    settle = true
    startAt = 0
    grid.clear()
    render()
  }

  // What somebody is sending comes into the whole library, at its top.
  // Also for who has the oldest first, until the page opens again.
  function showNewest() {
    order = 'newest'
    if (filter !== 'all') return filterPhotos('all')
    startAt = 0
    render()
  }

  function filterPhotos(name) {
    if (name === filter && name !== 'added') return
    grid.stop()
    filter = name
    saveDraft(key + 'filter', filter === 'all' || filter === 'added' ? null : filter)
    say('')
    if (filter === 'skipped') openSkipped()
    else review?.setMode('hidden')
    startOver()
  }

  // Photos from the library that were skipped in To check (review.js) stand under the ones people sent.
  // They keep their place, and how many were asked for, while another filter is on.
  function openSkipped() {
    if (!mayEdit()) return
    if (review) {
      review.setMode('skipped')
      return review.onVisibilityChange()
    }
    review = reviewScreen({
      node, box, panel, button, api, notify, viewer, onAccessLost,
      awake: () => awake() && filter === 'skipped',
      showingAlbums: () => showingAlbumsText(list.data), addToAlbum() {}, openTab() {},
      onWaitingCount: () => { if (!stopped && list.data) renderNothing() },
      onPhotoMutated: () => void list.refresh('change')
    })
    nothing.after(review.skippedWrapper)
    review.setMode('skipped')
  }

  function endSkipped() {
    review?.stop()
    review?.skippedWrapper.remove()
    review = null
  }

  // --- Changing photos ---

  function chosenPhotos() {
    return grid.isChoosing() ? grid.chosen().map(id => list.find(id)).filter(Boolean) : []
  }

  function chosenActions(photos) {
    if (filter === 'deleted') {
      return [{ key: 'undelete', icon: 'restore', label: 'Bring back' }, ...(mayRemoveForGood() ? [{ key: 'remove', icon: 'delete', label: 'Delete for good', danger: true }] : [])]
    }
    const allHidden = filter === 'hidden' || (photos.length > 0 && photos.every(({ state }) => state === 'hidden'))
    return [
      allHidden ? { key: 'restore', icon: 'show', label: 'Bring back' } : { key: 'hide', icon: 'hide', label: 'Hide' },
      ...(list.data?.albums ? [{ key: 'add-to-album', icon: 'album', label: 'Add to album' }] : []),
      ...(list.data?.albums && filter !== 'unassigned' ? [{ key: 'remove-from-album', icon: 'leave', label: 'Take out of album', disabled: !photos.some(inAlbum) }] : []),
      { key: 'delete', icon: 'delete', label: 'Delete', danger: true }
    ]
  }

  function startMany(action, photos, opener) {
    if (action === 'add-to-album' || action === 'remove-from-album') many.pickAlbum(photos, action === 'remove-from-album', opener)
    else many.start(action, action === 'hide' ? photos.filter(({ state }) => state === 'shown') : photos, opener)
  }

  function choosing() {
    bar.render()
    select.classList.toggle('photo-away', grid.isChoosing())
    if (list.data) renderLatest()
    messages.render()
    if (!grid.isChoosing() && !dialog.open && !viewing.isOpen() && isVisible(select)) select.focus({ preventScroll: true })
  }

  function onBusy(text) {
    if (grid.isChoosing()) bar.setWorking(text)
    else if (text && !dialog.open && !viewing.isOpen()) say(text)
    viewing.update()
  }

  const LEAVES = ['hide', 'restore', 'delete', 'undelete', 'remove', 'reconsider']
  function applied(results, { settle: done = false, ids = [], albums, action, undoing } = {}) {
    list.update(results)
    for (const { id, state } of results) if (heard.has(id)) heard.set(id, { state: state === 'gone' ? 'deleted' : state, gone: state === 'gone', asked: list.asked })
    if (albums) list.updateAlbums(albums)
    if (done && ids.some(id => grid.chosen().includes(id))) {
      settle = true
      bar.setWorking(null)
      grid.stop()
    }
    const looked = viewing.current()
    render()
    if (!looked) return
    if (undoing && results.length === 1) viewing.goTo(results[0].id)
    else if (done && LEAVES.includes(action) && results.some(({ id }) => id === looked)) viewing.leave(looked)
  }

  async function moveToCheck(photo) {
    try {
      const done = await many.inTurn({ text: '', photos: [photo], action: 'reconsider' },
        ([{ id, version }]) => api('/api/photos/' + id + '/reconsider', { version }),
        result => applied([result], { settle: true, action: 'reconsider' }))
      if (!done || stopped || !mayEdit()) return
      say('Moved to To check.')
    } catch (error) {
      if (stopped || !mayEdit()) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.current) applied([error.current])
      say(error.status === 409 ? 'This photo has changed.' : problem[error.message] ?? problem['try-again'])
    }
    await list.refresh('change')
  }

  // --- One photo ---

  function findForViewer(id) {
    const photo = list.find(id)
    if (!photo || (photo.state === 'deleted') !== (filter === 'deleted')) return null
    return filter === 'skipped' && photo.state !== 'skipped' ? null : photo
  }

  function viewerActions(photo, showable) {
    const download = { key: 'download', icon: 'download', text: 'Download', link: () => photoDownload(node, photo) }
    if (!mayEdit()) return photo.fileMissing ? [] : [download]
    const waits = many.doing(photo.id)
    const change = (key, icon, text, doing, extra) => ({
      key: 'change', icon, text: waits === key ? doing : text, busy: Boolean(waits), onTap: (current, control) => many.start(key, [current], control), ...extra
    })
    const remove = { key: 'delete', icon: 'delete', text: 'Delete', busy: Boolean(waits), onTap: (current, control) => many.start('delete', [current], control) }
    if (photo.state === 'deleted') {
      return [
        change('undelete', 'restore', 'Bring back', 'Bringing back…'), ...(photo.fileMissing ? [] : [download]),
        ...(mayRemoveForGood() ? [change('remove', 'delete', 'Delete for good', 'Deleting…', { key: 'remove' })] : [])
      ]
    }
    const more = { key: 'photo-menu', icon: 'more', text: 'More', label: 'More for this photo', busy: Boolean(waits), onTap: openMore }
    if (photo.state === 'waiting') return [{ key: 'check', icon: 'restore', text: 'Check it', onTap: () => visit('/check') }, ...(photo.fileMissing ? [] : [download]), remove]
    if (photo.state === 'skipped') {
      return [change('reconsider', 'restore', 'Move to check', 'Moving…', { onTap: current => void moveToCheck(current) }), ...(photo.fileMissing ? [remove] : [more])]
    }
    const album = { key: 'album', icon: 'album', text: 'Album', busy: Boolean(waits), onTap: (current, control) => many.pickAlbum([current], false, control, { stay: true }) }
    return [
      ...(photo.fileMissing ? [] : [photo.state === 'hidden'
        ? change('restore', 'show', 'Bring back', 'Bringing back…') : change('hide', 'hide', 'Hide', 'Hiding…')]),
      ...(list.data.albums ? [album] : []),
      ...(photo.fileMissing ? [remove, ...(photo.game ? [more] : [])] : [
        { key: 'turn', icon: 'right', text: waits === 'turn' ? 'Turning…' : 'Turn', label: 'Turn right', busy: Boolean(waits), onTap: current => many.turn(current, 'right'), wide: showable }, // Then it's in More on a phone.
        more
      ])
    ]
  }

  function openMore(photo, opener) {
    const section = node('section', '', 'stack photo-menu-games')
    gamesFor = { section, id: photo.id }
    games.render(section, photo)
    many.menu(photo, opener, { more: section, turnRight: viewing.showable(photo) })
  }

  function closedPhoto(id) {
    settle = true
    render()
    if (isShown() && !dialog.open && !grid.focus(id)) heading.focus({ preventScroll: true })
  }

  // --- Sending ---

  // What a photo that was sent is by now, also when somebody hid or deleted it since.
  // The same photo may have been sent twice, under two names.
  async function newerList() {
    const { asked } = list
    offline = false
    for (let left = 3; left && !stopped && !offline && list.answered <= asked; left--) await list.refresh('change')
  }

  const theirs = photos => [...new Set(photos.map(({ id }) => id))].map(id => list.find(id))

  function describeSent({ id, state: was }) {
    const listed = list.find(id)
    if (listed) seen.add(id)
    // A list that was asked for before Hafa TV said something about this photo doesn't know better.
    const told = heard.get(id)
    const isOlder = Boolean(told) && list.answered <= told.asked
    const live = isOlder && listed?.state !== told.state ? undefined : listed
    const isMissing = !live && !isOlder && Array.isArray(list.data?.deleted) // Not in Recently deleted either.
    const state = live?.state ?? (isOlder ? told.state : (seen.has(id) && list.data) || (told && isMissing) ? 'deleted' : was)
    const gone = state === 'deleted' && (isMissing || Boolean(isOlder && told.gone))
    const albums = state === 'shown' && mayEdit() && list.data?.choice?.mode === 'albums'
    const notPlaying = albums && (live ? live.plays === false : true)
    return { state, gone, notPlaying, albums: live?.albums, showing: notPlaying ? showingAlbumsText(list.data) : null }
  }

  // --- The frame ---

  // The rights changed while Photos is open. Sending carries on either way.
  function followAccess() {
    if (wasEditing !== mayEdit()) {
      wasEditing = mayEdit()
      if (!wasEditing) {
        bar.setWorking(null)
        grid.stop()
        viewing.onHide()
        endSkipped()
        if (isShown()) dropDialog()
        saveDraft(key + 'filter', null)
        filter = 'all'
        order = 'newest'
        list.forgetPrivate()
        say('')
        settle = true
      }
      render()
      void list.refresh('change')
    } else render() // Only owners may delete for good.
    uploads.render()
  }

  if (location.hash === '#skipped') {
    history.replaceState(null, '', location.pathname)
    if (mayEdit()) filter = 'skipped'
  }
  if (filter === 'skipped') openSkipped()

  // The play page sends people here when a game needs photos: straight to where they are chosen.
  let toGames = false
  function followGames() {
    if (location.hash === '#games') {
      history.replaceState(null, '', location.pathname)
      toGames = true
    }
    if (!toGames || !list.data || !isShown()) return
    toGames = false
    if (!mayEdit()) return
    if (games.isAvailable()) games.open(heading)
    else say(list.all().length ? 'Photos for games aren’t working right now. Everything else in Photos works.' : 'There are no photos yet. Add some first, then choose some for the games.')
  }

  return {
    refresh() {
      viewing.update() // What was heard about the TV may be old by now.
      void list.refresh()
      review?.onVisibilityChange()
    },
    onShow() {
      viewing.onShow()
      if (location.hash === '#skipped') {
        history.replaceState(null, '', location.pathname)
        if (mayEdit()) filterPhotos('skipped')
      }
      settle = true
      render()
      followGames()
      review?.retryPictures()
      if (list.data) viewing.follow()
    },
    // Photos that moved out of this list are gone from it when somebody comes back.
    onHide() {
      saveDraft(key + 'scroll', String(window.scrollY))
      grid.stop()
      viewing.onHide()
      review?.onVisibilityChange()
      if (filter === 'all') return
      // Whoever comes back later looks for their photos, not for the hidden ones.
      filter = 'all'
      saveDraft(key + 'filter', null)
      review?.setMode('hidden')
      settle = true
      startAt = 0
      grid.clear()
    },
    onHashChange() {
      followGames()
      if (!viewing.onHashChange() && list.data) viewing.follow()
    },
    // Nobody answers. It says so at once, before the next list fails.
    onNews({ failed }) { if (failed?.reason && list.data && !offline) onFailed(failed) },
    onVisibilityChange() {
      if (!awake()) {
        list.growOld()
        render()
      }
      viewing.onVisibilityChange()
      if (!awake()) review?.onVisibilityChange() // Coming back is refresh().
    },
    onDialogChange: () => review?.onDialogChange?.(),
    onOnline: () => review?.onOnline(),
    onBack: () => void uploads.resume(),
    wouldLose: () => uploads.wouldLose() || (review?.wouldLose() && 'You won’t be able to undo your last choices in To check.'),
    accessChanged: followAccess,
    addPhotos: album => uploads.choose(album),
    dropPhotos: data => void uploads.drop(data),
    // A photo that changed has other buttons now. Stay on it, or on Select after changing many.
    returnFocus(from) {
      if (viewing.isOpen()) return viewing.focus(from)
      if (!focusNearestControl(main, from, select)) heading.focus({ preventScroll: true })
    },
    stop() {
      if (isShown()) saveDraft(key + 'scroll', String(window.scrollY))
      stopped = true
      clearInterval(poll)
      messages.stop()
      uploads.stop()
      dialog.removeEventListener('close', sheetClosed)
      review?.stop()
      viewing.stop()
      grid.remove()
    }
  }
}
