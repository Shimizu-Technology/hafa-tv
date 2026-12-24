import { photoChanges, photoImagePath } from './photo-changes.js'
import { photoList, photoMessages, showingAlbumsText, slowText } from './photo-list.js'
import { reviewScreen } from './review.js'
import { can } from './rights.js'

const LOOKED_AT_MS = 700

// To check: photos people sent (`waiting`), one at a time, and photos from the library (review.js, `immich`).
export function checkScreen({
  main, viewer, isShown, awake, node, box, panel, button, status, api, read, run, changeNumber, problem, rowButton,
  readDraft, saveDraft, notify, toast, strip, enterScreen, openModal, closeModal, dialog,
  confirmEmptyTv, focusNearestControl, onAccessLost, photoSections, tell, visit
}) {
  const key = 'photos:' + viewer.id + ':check'
  const heading = node('h1', 'To check')
  const loading = node('p', 'Loading photos…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')
  const tabs = node('div', '', 'actions photo-tabs')
  const grid = node('div', '', 'photo-grid')
  grid.classList.toggle('photo-review-grid', true)
  const count = node('p', '', 'photo-count')
  const collection = box(count, grid)
  const tabButtons = new Map([['immich', 'From Immich'], ['waiting', 'Waiting']].map(([name, label]) => {
    const tab = button(label, () => choose(name))
    tab.dataset.control = 'check:' + name
    tabs.append(tab)
    return [name, tab]
  }))
  const saved = readDraft(key)
  let open = saved === 'waiting' ? 'waiting' : 'immich'
  let undecided = !saved // Until it's known where something waits.
  let stopped = false
  let offline = false
  let tile = null // The photo that's being looked at: { id, entry, media, controls, image, ready }
  let ownAction = null
  let pending = null
  let empty = null

  const isCurrent = () => !stopped && can(viewer, 'photos')
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const messages = photoMessages({ toast, strip, isCurrent, trouble: () => offline ? slowText(problem, false) : '' })
  const { say } = messages
  const many = photoChanges({
    node, button, status, box, api, run, notify, problem, changeNumber, openModal, closeModal, mayRemoveForGood: () => false,
    now: () => ({ list: list.data, photos: list.all(), albums: list.data?.albums, showing: showingAlbumsText(list.data) }),
    isCurrent, confirmEmptyTv,
    applied(results, { albums } = {}) {
      list.update(results)
      if (albums) list.updateAlbums(albums)
      render()
    },
    say: (text, action) => say(text, { action }),
    async reload() {
      await list.refresh('change')
      void review.refresh('change')
    },
    onAccessLost, onBusy() {}
  })
  const addToAlbum = (photo, opener) => {
    const current = list.find(photo.id)
    if (current && list.data.albums) many.pickAlbum([current], false, opener)
  }
  const review = reviewScreen({
    node, box, panel, button, api, notify, viewer, awake,
    showingAlbums: () => showingAlbumsText(list.data), addToAlbum,
    openTab: name => name === 'skipped' ? visit('/photos#skipped') : choose(name),
    onWaitingCount() {
      if (stopped) return
      tell({ review: review.waitingCount() ?? 0 })
      render()
    },
    onPhotoMutated: () => void list.refresh('change'),
    onAccessLost
  })

  const header = node('div', '', 'heading photo-header')
  header.append(heading)
  collection.hidden = true
  main.replaceChildren(header, photoSections(), tabs, loading, recovery, review.wrapper, collection)
  enterScreen(heading)
  void list.refresh()
  const poll = setInterval(() => { if (awake()) void list.refresh() }, 3000)

  function onData() {
    offline = false
    loading.hidden = true
    recovery.replaceChildren()
    messages.settle()
    render()
    review.render()
  }

  function onFailed(error) {
    loading.hidden = true
    if (list.data) {
      offline = true
      return messages.render()
    }
    const line = node('p', 'Couldn’t load photos.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
    line.role = 'status'
    recovery.replaceChildren(line, button('Try again', () => void list.refresh('manual')))
  }

  function choose(name) {
    if (!tabButtons.has(name)) return
    undecided = false
    if (open === name) return
    open = name
    saveDraft(key, name)
    window.scrollTo(0, 0)
    dropTile()
    render()
  }

  function dropTile() {
    clearTimeout(tile?.timer)
    tile?.entry.remove()
    tile = null
  }

  function render() {
    if (!list.data || !isShown()) return
    const { waiting = [] } = list.data
    const fromLibrary = review.waitingCount()
    if (undecided && !review.isLoading()) {
      undecided = false
      if (waiting.length && !fromLibrary) open = 'waiting'
    }
    tabButtons.get('waiting').textContent = 'Waiting (' + waiting.length + ')'
    tabButtons.get('immich').textContent = fromLibrary ? 'From Immich (' + fromLibrary + ')' : 'From Immich'
    for (const [name, tab] of tabButtons) tab.setAttribute('aria-pressed', String(name === open))
    collection.hidden = open !== 'waiting'
    review.setMode(open === 'immich' ? 'immich' : 'hidden')
    if (open !== 'waiting') return dropTile()

    count.textContent = !waiting.length ? '' : waiting.length === 1 ? '1 photo waiting' : waiting.length + ' photos waiting'
    const photo = waiting[0]
    if (tile && tile.id !== photo?.id) {
      if (ownAction !== tile.id) {
        say(waiting.some(({ id }) => id === tile.id) ? 'Someone else updated the waiting list. Showing a different photo.'
          : photo ? 'Someone else already acted on the previous photo. Showing the next one.' : 'Someone else already acted on that photo.')
      }
      ownAction = null
      if (tile.entry.contains(document.activeElement) && !dialog.open) tabButtons.get('waiting').focus({ preventScroll: true })
      dropTile()
    }
    if (photo && !tile) makeTile(photo)
    if (photo) renderTile(photo)
    if (!photo && !empty) {
      empty = panel(node('p', 'No photos are waiting to be reviewed.'))
      grid.append(empty)
    } else if (photo && empty) {
      empty.remove()
      empty = null
    }
  }

  function makeTile({ id }) {
    const entry = node('article', '', 'photo-tile')
    entry.tabIndex = -1
    entry.dataset.photo = id
    const media = node('div')
    const controls = node('div')
    entry.append(media, controls)
    tile = { id, entry, media, controls, image: null, ready: false }
    grid.append(entry)
  }

  function renderTile(photo) {
    const picture = JSON.stringify([photo.fileMissing, photo.turned])
    if (tile.media.dataset.image !== picture) {
      tile.media.dataset.image = picture
      showPicture(photo)
    }
    const drawn = [photo.version, pending, tile.ready, photo.fileMissing].join()
    if (tile.controls.dataset.actions === drawn) return
    tile.controls.dataset.actions = drawn
    const active = tile.controls.contains(document.activeElement) && document.activeElement.dataset.control
    const actions = node('div', '', 'actions photo-actions')
    for (const [action, label] of [['show', 'Show'], ['skip', 'Skip']]) {
      const control = rowButton('review:' + action + ':' + photo.id, label, () => void decide(photo, action), action === 'show' ? 'primary' : undefined)
      control.setAttribute('aria-label', label + ' this photo')
      control.disabled = Boolean(pending) || (action === 'show' && (photo.fileMissing || !tile.ready))
      actions.append(control)
    }
    tile.controls.replaceChildren(actions)
    if (active && !dialog.open) (Array.from(actions.children).find(item => item.dataset.control === active) ?? tile.entry).focus({ preventScroll: true })
  }

  // Show works once the picture has been on the screen for a moment.
  function showPicture(photo) {
    const looked = tile
    const frame = node('div', '', 'photo-image')
    looked.media.replaceChildren(frame)
    clearTimeout(looked.timer)
    looked.ready = false
    if (photo.fileMissing) return frame.append(node('p', 'File missing'))
    const image = node('img')
    image.alt = 'Photo'
    image.decoding = 'async'
    image.addEventListener('load', () => {
      if (tile !== looked || !image.isConnected) return
      clearTimeout(looked.timer)
      looked.timer = setTimeout(() => {
        if (tile !== looked || !image.isConnected) return
        looked.ready = true
        render()
      }, LOOKED_AT_MS)
    })
    image.addEventListener('error', () => {
      if (tile !== looked || !image.isConnected) return
      clearTimeout(looked.timer)
      looked.ready = false
      const retry = button('Retry image', () => {
        showPicture(photo)
        render()
      }, 'photo-retry')
      retry.dataset.control = 'retry-photo:' + photo.id
      frame.replaceChildren(retry)
      render()
    })
    frame.append(image)
    image.src = photoImagePath(photo, 'full')
  }

  async function decide(photo, action) {
    if (!isCurrent() || pending || (action === 'show' && !tile?.ready)) return
    pending = action
    say('')
    render()
    let result
    try {
      result = await api('/api/photos/' + photo.id + '/' + action, { version: photo.version })
      if (!isCurrent()) return
      ownAction = photo.id
      list.update([result])
    } catch (error) {
      if (!isCurrent()) {
        if (error.reason) notify(error.reason + ' This may not have gone through.')
        return
      }
      if (error.message === 'access-denied') return void await onAccessLost()
      if (error.status === 409 && error.current) {
        ownAction = photo.id
        list.update([error.current])
        const version = list.find(photo.id)?.version
        say(error.current.state === 'deleted' ? 'Someone already deleted this photo.' : 'This photo has changed.',
          { valid: () => list.find(photo.id)?.version === version })
      } else if (error.status === 429) say('Wait a moment and try again.')
      else if (error.message === 'not-found') {
        ownAction = photo.id
        list.update([{ id: photo.id, state: 'gone' }])
        say('This photo is no longer available.')
      } else if (error.message === 'photo-change-failed') say('Couldn’t update this photo. Try again.')
      else say('The change couldn’t be confirmed. Checking the list…', { checking: true })
    } finally {
      pending = null
      if (!stopped) render()
    }
    const data = await list.refresh('change')
    if (!data || !isCurrent() || result?.state !== 'shown') return
    const now = list.find(photo.id)
    if (now?.version !== result.version) return
    if (now.plays === false) {
      const showing = showingAlbumsText(data)
      say('Added. Not playing' + (showing ? ', because the TV is showing ' + showing + '.' : ', because no chosen album is playing.'), {
        valid: () => list.find(photo.id)?.plays === false,
        action: { label: 'Add to album', onClick: opener => addToAlbum(now, opener) }
      })
    } else if (!now.inRotation) say('Photo added. It takes its turn on the TV another day.')
  }

  return {
    refresh() {
      void list.refresh()
      review.onVisibilityChange()
    },
    onShow() {
      render()
      review.retryPictures()
    },
    onHide() {
      review.onVisibilityChange()
      document.body.classList?.toggle('review-immich-active', false)
    },
    onVisibilityChange: () => { if (!awake()) review.onVisibilityChange() }, // Coming back is refresh().
    onDialogChange: () => review.onDialogChange?.(),
    onOnline: () => review.onOnline(),
    returnFocus(key) { if (!focusNearestControl(main, key)) heading.focus({ preventScroll: true }) },
    stop() {
      stopped = true
      clearInterval(poll)
      clearTimeout(tile?.timer)
      messages.stop()
      review.stop()
    }
  }
}
