import { TV_CONFIRM_HASH } from './tv-shared.js'
import { albumAddress, albumCountText, albumCover } from './albums.js'
import { emptyState, icon } from './parts.js'
import { photoDownload, photoImagePath } from './photo-changes.js'
import { photoGrid } from './photo-grid.js'
import { photoList, photoMessages, slowText } from './photo-list.js'
import { photoViewerWithTv } from './show-now.js'

// Albums for whoever may look at them and not change them: every album, one of them, and one photo of it, with Show on
// TV for whoever controls the TV. It's a screen of its own, so nothing here has to be switched off. The server only
// sends the albums and the photos this person may see.
export function albumsLookScreen({
  main, node, box, button, api, sendOnce, read, problem, rowButton, toast, strip, enterScreen, isShown, awake, viewer,
  onAccessLost, openModal, closeModal, leaveDialog, dialog, photoSections, tell, focusNearestControl
}) {
  let stopped = false
  let offline = false
  let at = null // The album that's open.
  let drawn = false
  let scroll = 0 // Of all the albums.
  let settle = true // The next time an album is drawn, photos that left it go.

  const isCurrent = () => !stopped
  const isOnTV = photo => Boolean(photo.onTV && !offline && !list.isOld()) // Without an answer nobody knows.
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const albums = () => list.data?.albums ?? []
  const findAlbum = id => albums().find(album => album.id === id) ?? null
  const photosOf = id => list.data.shown.filter(photo => photo.albums?.includes(id))
  const messages = photoMessages({ toast, strip, isCurrent, trouble: () => offline ? slowText(problem, false) : '' })

  const grid = photoGrid({ node, button, look, onOpen: id => viewing.open(id) })
  const viewing = photoViewerWithTv({
    node, button, path: '/albums', order: () => grid.ids(), find: findInAlbum, onClose: closedPhoto, isOnTV, leaveSheet: leaveDialog,
    tv: { viewer, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast },
    address: id => '#album=' + at + (id ? '&photo=' + id : ''), addressed: () => albumAddress().photo,
    actions: photo => [{ key: 'download', icon: 'download', text: 'Download', link: () => photoDownload(node, photo) }]
  })

  const heading = node('h1', 'Albums')
  const back = rowButton('album-back', '', leaveAlbum, 'album-back')
  back.append(icon('left'))
  back.setAttribute('aria-label', 'Back to all albums')
  const header = node('div', '', 'heading album-header')
  header.append(back, heading)
  const loading = node('p', 'Loading albums…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')
  const covers = node('ul', '', 'album-covers')
  const nothing = node('div')
  const overview = node('div', '', 'album-overview')
  overview.append(covers, nothing)
  const about = node('p', '', 'album-about')
  about.role = 'status'
  const detail = node('section', '', 'album-detail')
  detail.append(about, grid.element)
  overview.hidden = detail.hidden = back.hidden = true
  main.replaceChildren(header, photoSections(), loading, recovery, overview, detail)
  enterScreen(heading)
  void list.refresh()
  const poll = setInterval(() => { if (awake()) void list.refresh() }, 3000)

  // --- The list ---

  function onData() {
    offline = false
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

  // Nothing is drawn while another tab is open: the place and the focus are that one's.
  function render() {
    if (!list.data || !isShown()) return
    const album = location.hash === TV_CONFIRM_HASH ? at : albumAddress().album // The question about the TV has the address for a moment.
    if (album && !findAlbum(album)) {
      if (location.hash === TV_CONFIRM_HASH) return
      history.replaceState(null, '', location.pathname)
      messages.say('That album is no longer there.')
      return render()
    }
    const from = at
    const moved = !drawn || album !== from
    if (moved) move(album)
    if (album) renderAlbum(findAlbum(album))
    else renderOverview()
    if (moved) arrive(from)
    viewing.update()
    if (album) viewing.follow()
  }

  function move(album) {
    if (drawn && !at) scroll = window.scrollY || 0
    at = album
    drawn = settle = true
    grid.clear()
    viewing.hide()
    overview.hidden = Boolean(album)
    detail.hidden = back.hidden = !album
    header.classList.toggle('album-open', Boolean(album))
  }

  // Back at all albums, everything is where it was.
  function arrive(from) {
    heading.textContent = at ? findAlbum(at).name : 'Albums'
    enterScreen(heading)
    window.scrollTo(0, at ? 0 : scroll)
    if (!at && from) covered.get(from)?.open.focus({ preventScroll: true })
  }

  // --- All the albums ---

  const covered = new Map() // By album: { item, open, draw, playing }

  function makeCover(id) {
    const cover = albumCover({ node, rowButton }, id, () => {
      history.pushState({ album: id }, '', '/albums#album=' + id)
      render()
    })
    cover.playing = node('span', 'Playing', 'album-plays-mark album-is-playing')
    cover.item.append(cover.playing)
    covered.set(id, cover)
    return cover
  }

  function renderOverview() {
    renderNothing()
    for (const [id, { item }] of covered) {
      if (findAlbum(id)) continue
      item.remove()
      covered.delete(id)
    }
    albums().forEach(({ id, name, photos, onTv }, index) => {
      const cover = covered.get(id) ?? makeCover(id)
      const words = albumCountText(photos)
      cover.draw(name, words, photosOf(id))
      cover.playing.hidden = !onTv || offline
      cover.open.setAttribute('aria-label', 'Open ' + name + ', ' + words + (cover.playing.hidden ? '' : ', plays on the TV'))
      if (covers.children[index] !== cover.item) covers.insertBefore(cover.item, covers.children[index] ?? null)
    })
  }

  function renderNothing() {
    const why = albums().length ? '' : list.data.albums ? 'none' : 'unknown'
    covers.hidden = Boolean(why)
    if (nothing.dataset.why === why) return
    nothing.dataset.why = why
    nothing.replaceChildren(...(!why ? [] : [why === 'none'
      ? emptyState('album', 'No albums yet', 'Somebody who can edit photos can put them together in albums.')
      : emptyState('album', 'Albums aren’t working right now', 'Every photo is still in Library.')])) // An older server doesn't send any.
  }

  // --- One album ---

  function findInAlbum(id) {
    const photo = list.find(id)
    return photo?.state === 'shown' && photo.albums?.includes(at) ? photo : null
  }

  function look(photo, { number }) {
    const inside = findInAlbum(photo.id)
    const onTV = inside && isOnTV(photo)
    return {
      src: photoImagePath(photo, 'thumb'), dim: !inside, icon: inside ? null : 'leave', tag: onTV ? 'On the TV' : null,
      label: 'Photo ' + number + (onTV ? ', on the TV now' : '') + (inside ? '' : ', not in this album any more')
    }
  }

  function renderAlbum(album) {
    const photos = photosOf(album.id).sort((a, b) => b.added - a.added || b.id.localeCompare(a.id))
    if (heading.textContent !== album.name) {
      heading.textContent = album.name
      document.title = album.name + ' · Hafa TV'
    }
    grid.update([{ key: 'album', title: '', photos }], { settle, find: list.find })
    settle = false
    const words = albumCountText(photos.length) + (album.onTv && !offline ? ' · Plays on the TV' : '')
    if (about.textContent !== words) about.textContent = words
  }

  function leaveAlbum() {
    if (history.state?.album === at) return history.back()
    history.replaceState(null, '', location.pathname)
    render()
  }

  function closedPhoto(id) {
    if (!isShown() || !at || albumAddress().album !== at) return
    settle = true
    renderAlbum(findAlbum(at))
    if (!dialog.open && !grid.focus(id)) heading.focus({ preventScroll: true })
  }

  return {
    refresh() {
      viewing.update() // What was heard about the TV may be old by now.
      void list.refresh('manual')
    },
    onHashChange() {
      viewing.onHashChange()
      render()
    },
    onNews({ failed }) { if (failed?.reason && list.data && !offline) onFailed(failed) },
    onVisibilityChange() {
      if (!awake()) {
        list.growOld()
        render()
      }
      viewing.onVisibilityChange()
    },
    accessChanged: render, // Show on TV goes with the right to control the TV.
    onShow() {
      viewing.onShow()
      settle = true
      render()
    },
    onHide() {
      if (!at) scroll = window.scrollY || 0
      viewing.onHide()
    },
    returnFocus(from) {
      if (viewing.isOpen()) return viewing.focus(from)
      if (!focusNearestControl(main, from, at ? back : covered.get(albums()[0]?.id)?.open)) heading.focus({ preventScroll: true })
    },
    stop() {
      stopped = true
      clearInterval(poll)
      messages.stop()
      viewing.stop()
      grid.remove()
    }
  }
}
