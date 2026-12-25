import { icon } from './parts.js'
import { photoChanges, photoImagePath } from './photo-changes.js'
import { photoGrid } from './photo-grid.js'
import { photoList, photoMessages, showingAlbumsText, slowText } from './photo-list.js'
import { photoSelectBar } from './photo-select.js'
import { reviewScreen } from './review.js'
import { can } from './rights.js'

const CHECK_DAY_MS = 24 * 60 * 60 * 1000
const checkFormat = options => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'Pacific/Guam' })
const checkTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Pacific/Guam' })
const checkDay = checkFormat({ day: 'numeric', month: 'long', year: 'numeric' })
const checkDayShort = checkFormat({ day: 'numeric', month: 'long' })
const checkYear = checkFormat({ year: 'numeric' })

// Who sent a photo, and when.
export function sentWords(photo, now) {
  const day = checkDay.format(photo.added)
  const when = day === checkDay.format(now) ? 'Today' : day === checkDay.format(now - CHECK_DAY_MS) ? 'Yesterday'
    : checkYear.format(photo.added) === checkYear.format(now) ? checkDayShort.format(photo.added) : day
  return ['Sent by ' + (photo.addedBy || 'family'), when + ', ' + checkTime.format(photo.added) + (photo.sentAgain ? ' · Sent again' : '')]
}

// To check, at /check: photos that people sent and new ones from the photo library, in one line. review.js shows them
// one at a time. This is the page around that: the title with "3 of 14" and Undo, the messages, and choosing many
// from a grid (#many).
export function checkScreen({
  main, viewer, isShown, awake, node, box, panel, button, status, api, read, run, changeNumber, problem, rowButton,
  notify, toast, strip, enterScreen, openModal, closeModal, dialog, confirmEmptyTv, focusNearestControl, onAccessLost, photoSections, tell, visit
}) {
  let stopped = false
  let offline = false
  let failed = false // The list of what people sent couldn't be read yet.

  const isCurrent = () => !stopped && can(viewer, 'photos')
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const messages = photoMessages({ toast, strip, isCurrent, trouble: () => offline ? slowText(problem, false) : review.trouble() })
  const { say } = messages
  let offAgain = false
  let arrived = 0 // How many lists have come.
  const changes = photoChanges({
    node, button, status, box, api, run, notify, problem, changeNumber, openModal, closeModal, mayRemoveForGood: () => false,
    now: () => ({ list: list.data, photos: list.all(), albums: list.data?.albums, showing: showingAlbumsText(list.data) }),
    isCurrent, confirmEmptyTv,
    applied(results, { albums } = {}) {
      list.update(results)
      if (albums) list.updateAlbums(albums)
      render()
    },
    say(text, action) {
      // Undo of "Put on the TV" says where the photo is, and has no Undo of its own.
      if (offAgain && action) say('Off the TV again. You’ll find it under Hidden.')
      else say(text, { action })
      offAgain = false
    },
    async reload() {
      await list.refresh('change')
      void review.refresh('change')
    },
    onAccessLost,
    onBusy() { if (isShown()) renderAround() } // Undo waits while a photo is on its way off the TV.
  })
  const addToAlbum = (photo, opener) => {
    const current = list.find(photo.id)
    offAgain = false
    if (current && list.data.albums) changes.pickAlbum([current], false, opener)
  }

  // --- One at a time ---

  const review = reviewScreen({
    node, box, panel, button, icon, api, notify, viewer, awake,
    toast: message => toast({ ...message, tone: message.tone === 'error' ? 'bad' : message.tone }),
    sent: {
      waiting: () => list.data ? list.data.waiting ?? [] : null,
      failed: () => failed,
      find: list.find,
      src: photoImagePath,
      words: photo => sentWords(photo, Date.now()),
      decided: list.update,
      arrived: () => arrived,
      busy: id => changes.doing(id) !== null,
      refresh: () => list.refresh('change')
    },
    hideShown(photo, opener) {
      offAgain = true
      changes.start('hide', [photo], opener)
    },
    onSaved: sayIfItWaits,
    showingAlbums: () => showingAlbumsText(list.data), addToAlbum,
    openTab: () => visit('/photos#skipped'),
    onWaitingCount() {
      if (stopped) return
      tell({ review: review.waitingCount() ?? 0 })
      renderAround()
    },
    onPhotoMutated: () => void list.refresh('change'),
    onAccessLost
  })

  // A photo that's on the TV now, but that nobody will see today.
  function sayIfItWaits({ id, version }) {
    const photo = list.find(id)
    if (photo?.version !== version || photo.state !== 'shown') return
    if (photo.plays === false) {
      const showing = showingAlbumsText(list.data)
      say('Added. Not playing' + (showing ? ', because the TV is showing ' + showing + '.' : ', because no chosen album is playing.'), {
        valid: () => list.find(id)?.plays === false,
        action: { label: 'Add to album', onClick: opener => addToAlbum(photo, opener) }
      })
    } else if (!photo.inRotation) say('Photo added. It takes its turn on the TV another day.')
  }

  // --- Choosing many ---

  const choosing = () => location.hash === '#many'
  let drawnMany = false
  let working = false
  let ending = false
  let settle = true
  let drawnKinds = []
  const pictures = new Map() // id -> { image, loaded, seen }
  const inView = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const picture = pictures.get(target.dataset.photo)
      if (picture && isIntersecting) picture.seen = true
    }
  }, { threshold: 0.6 }) : null

  const isSent = id => Boolean(list.find(id))
  const sentNow = () => list.data?.waiting ?? []
  const findOne = id => list.find(id) ?? review.libraryPhotos().find(item => item.id === id)
  const grid = photoGrid({
    node, button, onOpen() {}, onChoosing: chose, covered: () => bar.bar.offsetHeight ?? 0,
    look(photo) {
      if (!isSent(photo.id)) return { src: '/api/review/' + photo.id + '/thumb#' + photo.version, label: 'Photo from the photo library' }
      const words = sentWords(photo, Date.now()).join('. ')
      return photo.fileMissing ? { label: 'File missing. ' + words, tag: 'File missing', icon: 'missing' } : { src: photoImagePath(photo, 'thumb'), label: words }
    }
  })
  const bar = photoSelectBar({
    node, button, grid, chosen: () => grid.isChoosing() ? grid.chosen().map(findOne).filter(Boolean) : [],
    actions: photos => [
      { key: 'skip', icon: 'skip', label: 'Skip' },
      { key: 'show', icon: 'tv', label: 'Put on the TV', disabled: photos.length > 0 && photos.every(({ fileMissing }) => fileMissing) }
    ],
    start: decideMany
  })

  // Nothing is decided unseen: its picture has loaded, and was on the screen.
  function watchPictures() {
    for (const id of grid.ids()) {
      const tile = grid.tile(id)
      const image = tile.querySelectorAll('img')[0] ?? null
      if (pictures.get(id)?.image === image) continue
      const picture = { image, loaded: !image || Boolean(image.complete && image.naturalWidth), seen: !inView }
      pictures.set(id, picture)
      image?.addEventListener('load', () => { picture.loaded = true })
      inView?.unobserve(tile)
      inView?.observe(tile)
    }
  }

  function openMany() {
    history.pushState({ many: true }, '', '/check#many')
    render()
    bar.cancel.focus({ preventScroll: true })
  }

  function closeMany() {
    if (!isShown() || !choosing()) return
    if (history.state?.many) return history.back()
    history.replaceState(null, '', '/check')
    render()
  }

  function chose() {
    if (ending) return
    if (!grid.isChoosing()) return closeMany()
    bar.render()
  }

  function renderMany() {
    const library = review.libraryPhotos()
    const all = review.waitingCount() ?? 0
    const kinds = [
      { key: 'sent', title: 'Sent by family', photos: sentNow() },
      { key: 'library', title: all > library.length ? 'Newest in the photo library' : 'From the photo library', photos: library }
    ].filter(({ photos }) => photos.length)
    // Nothing moves under a finger while somebody chooses. A whole kind that only now could be read still comes in.
    const more = kinds.some(({ key }) => !drawnKinds.includes(key)) && !grid.chosen().length
    if (settle || more || !grid.isChoosing()) drawnKinds = kinds.map(({ key }) => key)
    grid.update(kinds, { settle: settle || more || !grid.isChoosing(), find: findOne })
    settle = false
    const words = all > library.length ? 'More from the photo library come as you go: ' + (all - library.length).toLocaleString('en') + ' after these.' : ''
    if (moreLine.textContent !== words) moreLine.textContent = words
    moreLine.hidden = !words
    watchPictures()
    if (!grid.isChoosing()) grid.begin({ stays: true })
    bar.render()
  }

  const send = (item, action) => isSent(item.id) ? api('/api/photos/' + item.id + '/' + action, { version: item.version })
    : api('/api/review/' + item.id + '/' + (action === 'show' ? 'approve' : action), { version: item.version })

  // One request for each photo, in turn. It stops at the first that gets no answer.
  async function decideMany(action, photos) {
    const ready = photos.filter(photo => {
      const { image, loaded, seen } = pictures.get(photo.id) ?? {}
      return loaded && seen && (image || action === 'skip')
    })
    if (!ready.length) return say('Wait until the pictures have loaded.')
    const about = action === 'show' ? 'Putting on the TV' : 'Skipping'
    const done = []
    const left = photos.length - ready.length
    let others = 0
    let failed = null
    let unsure = null // The one that got no answer.
    working = true
    say('')
    for (const [index, item] of ready.entries()) {
      bar.setWorking(about + ': ' + (index + 1) + ' of ' + ready.length + '…')
      const sent = isSent(item.id)
      try {
        done.push({ item, sent, result: await send(item, action) })
      } catch (error) {
        if (!isCurrent()) {
          if (error.reason) notify(error.reason + ' This may not have gone through.')
          return
        }
        if (error.message === 'access-denied') return void await onAccessLost()
        if (error.status !== 409 && error.message !== 'not-found') {
          failed = error
          if (error.status === undefined) unsure = { sent }
          break
        }
        others++
        if (sent) list.update([error.current ?? { id: item.id, state: 'gone' }])
      }
      if (!isCurrent()) return
    }
    const [people, library] = await applyMany(done)
    if (unsure && (unsure.sent ? people : library)) unsure = null // A new list says what became of it.
    working = false
    bar.setWorking(null)
    if (!isCurrent()) return
    render()
    const count = done.length === 1 ? '1 photo' : done.length.toLocaleString('en') + ' photos'
    const some = done.length + others > 0
    say([
      done.length > 0 && (action === 'show' ? 'Put on the TV: ' + count + '.' : 'Skipped ' + count + '.'),
      others && (others === 1 ? '1 was already chosen by someone else.' : others + ' were already chosen by someone else.'),
      left > 0 && (left === 1 ? '1 is still here, because you haven’t seen it yet.' : left + ' are still here, because you haven’t seen them yet.'),
      failed && (failed.status === 429 ? (some ? 'Wait a minute, then go on with the rest.' : 'Wait a minute, then try again.')
        : failed.status === undefined ? (some ? 'Then the connection was cut.' : 'The connection was cut.') +
          (unsure ? ' One photo may have been saved anyway. Look again once you’re connected.' : ' What’s still here wasn’t chosen.')
          : some ? 'The rest wasn’t saved. Try again.' : 'Nothing was saved. Try again.')
    ].filter(Boolean).join(' '), {
      tone: failed ? 'bad' : undefined, action: done.length ? { label: 'Undo', onClick: () => void undoMany(done) } : null
    })
  }

  // Gives whether a new list came, of what people sent and of the photo library.
  async function applyMany(done) {
    list.update(done.filter(({ sent }) => sent).map(({ result }) => result))
    review.chosen(done.filter(({ sent }) => !sent))
    settle = true
    const came = await Promise.all([list.refresh('change'), review.refresh('change')])
    settle = true
    return came
  }

  // What's on the TV already goes off it again. The rest waits to be checked once more.
  async function undoMany(done) {
    if (working) return
    working = true
    say('')
    bar.setWorking('Undoing…')
    let back = 0
    let hidden = 0
    let failed = 0
    const back1 = async ({ sent, result }) => {
      if (sent) {
        const photo = await api('/api/photos/' + result.id + '/' + (result.state === 'shown' ? 'hide' : 'reconsider'), { version: result.version })
        list.update([photo])
        return photo.state === 'hidden'
      }
      try {
        await api('/api/review/' + result.id + '/back', { version: result.version })
        return false
      } catch (error) {
        const photo = error.current?.photo
        if (error.current?.state !== 'approved' || photo?.state !== 'shown' || error.current.reason === 'already-had') throw error
        await api('/api/photos/' + photo.id + '/hide', { version: photo.version })
        return true
      }
    }
    for (const change of done) {
      try {
        if (await back1(change)) hidden++
        else back++
      } catch (error) {
        if (!isCurrent()) return
        if (error.message === 'access-denied') return void await onAccessLost()
        failed++
      }
    }
    review.broughtBack(done.map(({ item }) => item.id))
    await applyMany([])
    working = false
    bar.setWorking(null)
    if (!isCurrent()) return
    render()
    say([
      back && 'Back in To check: ' + back + '.', hidden && 'Off the TV again: ' + hidden + '. You’ll find ' + (hidden === 1 ? 'it' : 'them') + ' under Hidden.',
      failed && 'Couldn’t undo ' + failed + '.'
    ].filter(Boolean).join(' '), { tone: failed ? 'bad' : undefined })
  }

  // --- The page ---

  const heading = node('h1', 'To check')
  const place = node('p', '', 'check-place')
  const undo = rowButton('check-undo', '', () => void review.undo(undo), 'photo-quiet')
  const undoPicture = node('span', '', 'check-undo-picture') // Which photo comes back.
  undo.append(undoPicture, node('span', 'Undo'))
  let undoes = null
  const back = rowButton('check-back', '', closeMany, 'check-back')
  back.setAttribute('aria-label', 'Back to one at a time')
  back.append(icon('left'))
  const seeAll = rowButton('check-many', 'See all', openMany, 'photo-quiet check-many')
  const header = node('div', '', 'heading check-header')
  header.append(back, heading, place, undo)
  const loading = node('p', 'Loading photos…')
  loading.role = 'status'
  loading.hidden = true
  const recovery = node('div', '', 'photo-recovery stack')
  const moreLine = node('p', '', 'details check-more')
  const manyPart = node('section', '', 'check-grid')
  manyPart.append(grid.element, moreLine)
  manyPart.hidden = back.hidden = undo.hidden = true
  review.nextRow.append(seeAll)
  main.replaceChildren(header, photoSections(), loading, recovery, review.wrapper, manyPart, bar.bar)
  enterScreen(heading)
  void list.refresh()
  const poll = setInterval(() => { if (awake() && !working) void list.refresh() }, 3000)
  render()

  function onData() {
    offline = failed = false
    arrived++
    recovery.replaceChildren()
    messages.settle()
    render()
  }

  function onFailed(error) {
    if (list.data) {
      offline = true
      return messages.render()
    }
    const line = node('p', (review.place()?.left || review.waitingCount() ? 'Couldn’t load what people sent.' : 'Couldn’t load photos.') + (error.reason ? ' ' + error.reason : ''), 'inline-error')
    line.role = 'status'
    recovery.replaceChildren(line, button('Try again', () => void list.refresh('manual')))
    failed = true
    render()
  }

  function render() {
    if (!isShown()) return
    const many = choosing()
    if (many !== drawnMany) {
      drawnMany = many
      heading.textContent = many ? 'Choose photos' : 'To check'
      window.scrollTo(0, 0)
      if (!many) {
        ending = true
        bar.setWorking(null)
        grid.stop()
        ending = false
        grid.clear()
        pictures.clear()
        bar.render()
      }
      settle = true
    }
    review.setMode(many ? 'hidden' : 'immich')
    review.sentChanged()
    renderAround()
  }

  function renderUndo() {
    const { id, action, src } = review.lastChoice()
    undo.setAttribute('aria-label', 'Undo the last choice: ' + (action === 'approve' ? 'put on the TV' : 'skipped'))
    if (undoes === id) return
    undoes = id
    undoPicture.replaceChildren()
    if (!src) return
    const image = node('img')
    image.alt = ''
    image.addEventListener('error', () => image.remove())
    image.src = src
    undoPicture.append(image)
  }

  // The title and the grid, which also change with what the photo library says.
  function renderAround() {
    messages.render()
    const now = review.place()
    const many = drawnMany
    const words = many || !now?.left ? '' : now.total === 1 ? '1 photo' : now.number.toLocaleString('en') + ' of ' + now.total.toLocaleString('en')
    if (place.textContent !== words) place.textContent = words
    const canUndo = !many && review.canUndo()
    if (!canUndo && !undo.hidden && undo === document.activeElement) focusNearestControl(main, 'review-skip') || heading.focus({ preventScroll: true })
    undo.hidden = !canUndo
    if (canUndo) renderUndo()
    if (review.isUndoing()) undo.setAttribute('aria-disabled', 'true')
    else undo.removeAttribute('aria-disabled')
    back.hidden = manyPart.hidden = !many
    seeAll.hidden = !(now?.left > 1)
    main.classList?.toggle('check-choosing', many)
    loading.hidden = !many || now !== null
    if (!many || working) return
    if (!now) return // Both lists first, so what people sent isn't left out.
    if (!now.left) return closeMany()
    renderMany()
  }

  return {
    refresh() {
      void list.refresh()
      review.onVisibilityChange()
    },
    onHashChange: render,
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
      messages.stop()
      review.stop()
      grid.remove()
      inView?.disconnect()
    }
  }
}
