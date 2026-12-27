import { guamTime } from './dates.js'
import { liveState } from './live.js'
import { emptyState, icon } from './parts.js'
import { photoDownload, photoImagePath, photoOrigin } from './photo-changes.js'
import { photoGrid } from './photo-grid.js'
import { photoList, photoMessages, slowText } from './photo-list.js'
import { photoViewerWithTv } from './show-now.js'

// Just played: back to a photo that was on the TV a moment ago. Here is the row under the picture on TV, and the page
// with all of them (/played), which also opens one over the whole screen (/played#photo=<id>).
// The server says which ones and how long ago. No clock on the phone is compared with one on the server.

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const ROW_PHOTOS = 12
const ROW_HOLDS_MS = 8_000 // After a touch the row stays as it is, so nobody taps what has just moved there.
const ROW_HOLDS_SCROLLED_MS = 30_000 // Longer for somebody who went looking further back.
const ROW_STILL_THERE_MS = 60_000 // Back this soon after opening a photo, the row is as it was.
const ROW_SLIDE_MS = 240 // As --slide in base.css.
const ROW_MOVED_MS = 600
const PAGE_SETTLES_MS = 60_000

const guamDay = time => Math.floor((time + 10 * HOUR_MS) / (24 * HOUR_MS))
// Morning until noon, afternoon until six.
function partOfDay(time) {
  const [, hour, half] = /^(\d+):\d+\s(AM|PM)$/.exec(guamTime.format(time)) ?? []
  return half === 'AM' ? 'this morning' : hour % 12 < 6 ? 'this afternoon' : 'this evening'
}

// "just now", "2 minutes ago", "this morning". Never a clock time to work out.
export function playedAgo(ago, now = Date.now()) {
  if (ago < 1.5 * MINUTE_MS) return 'just now'
  const minutes = Math.round(ago / MINUTE_MS)
  if (minutes < 55) return minutes + ' minutes ago'
  const hours = Math.round(ago / HOUR_MS)
  const days = guamDay(now) - guamDay(now - ago)
  if (hours <= 1) return 'an hour ago'
  if (days ? hours < 6 : partOfDay(now) === partOfDay(now - ago)) return hours + ' hours ago'
  return !days ? partOfDay(now - ago) : days === 1 ? 'yesterday' : days + ' days ago'
}

// `played` is [{ id, ago }], newest first.
export function playedGroups(played, now = Date.now()) {
  const groups = []
  for (const { id, ago } of played) {
    const days = guamDay(now) - guamDay(now - ago)
    const title = ago < 15 * MINUTE_MS ? 'The last few minutes' : ago < 45 * MINUTE_MS ? 'Half an hour ago' : ago < 90 * MINUTE_MS ? 'An hour ago'
      : !days ? 'Earlier today' : days === 1 ? 'Yesterday' : 'Before that'
    if (groups.at(-1)?.title !== title) groups.push({ key: title, title, photos: [] })
    groups.at(-1).photos.push({ id })
  }
  return groups
}

// Opens the page, or one photo on it. Its own Back then leads to where somebody was.
export function openPlayed(visit, id) {
  visit('/played' + (id ? '#photo=' + id : ''))
  history.replaceState(id ? { photo: id } : { fromHere: true }, '')
}

// The row on TV. It's there while an app, a game or nothing is on, too.
//   onOpen(id), onAll()   a photo, or the page with all of them
//   thumb is always enough: they're small.
export function playedRow({ node, button, onOpen, onAll }) {
  const element = node('section', '', 'tv-played')
  const title = node('h2', 'Just played')
  const line = node('div', '', 'tv-played-line')
  title.id = 'tv-played-title'
  element.setAttribute('aria-labelledby', title.id)
  const list = node('div', '', 'tv-played-list')
  const nothing = node('p', 'Photos that play from now on show here.', 'tv-played-nothing') // Also right after a restart.
  const all = button('', onAll, 'tv-played-all')
  all.dataset.control = 'played-all'
  all.append(node('span', 'See all'))
  all.setAttribute('aria-label', 'See all photos that just played')
  line.append(title, all)
  element.append(line, list, nothing)
  list.hidden = nothing.hidden = all.hidden = true // Until the first answer there's only the room for it.

  const tiles = new Map() // By photo: { entry, image, src, at }
  let ids = []
  let before = [] // What stood where a moment ago.
  let movedAt = -Infinity
  let movedFrom = 0 // How far it was scrolled then.
  let touchedAt = -Infinity
  let touching = false
  let opened = null // The photo that was just tapped. WebKit gives a tapped button no focus.
  let kept = null // { at, left, entry } of whoever opened something from here.

  const touch = () => { touchedAt = performance.now() }
  list.addEventListener('pointerdown', () => { touching = true; touch() })
  for (const name of ['pointerup', 'pointercancel']) document.addEventListener(name, letGo)
  function letGo() {
    if (touching) touch()
    touching = false
  }
  list.addEventListener('scroll', touch, { passive: true })
  list.addEventListener('keydown', touch)
  const isAway = () => Boolean(kept?.entry) && performance.now() - kept.at < ROW_STILL_THERE_MS // Somebody looks at a photo from here.
  const holds = () => ids.length > 0 && (touching || isAway() || performance.now() - touchedAt < (list.scrollLeft > 4 ? ROW_HOLDS_SCROLLED_MS : ROW_HOLDS_MS))

  // A tap right after the row moved was for the photo that stood there before. The place of the finger says which one that
  // is: while the row slides, the photo under it may be the one before or the one after. A key (no `detail`) is for the
  // one in focus.
  function stoodAt(x) {
    const place = x - list.getBoundingClientRect().left + list.offsetLeft + movedFrom
    return before[Array.from(list.children).findIndex(({ offsetLeft, offsetWidth }) => place >= offsetLeft && place < offsetLeft + offsetWidth)]
  }
  function tapped(id, { detail, clientX }) {
    const meant = detail !== 0 && performance.now() - movedAt < ROW_MOVED_MS ? stoodAt(clientX) ?? id : id
    if (tiles.get(id)?.entry.getAttribute('aria-hidden')) return
    const target = tiles.has(meant) ? meant : id
    opened = tiles.get(target).entry
    onOpen(target)
  }

  function tileFor(photo) {
    let tile = tiles.get(photo.id)
    if (!tile) {
      const entry = button('', event => tapped(photo.id, event), 'tv-played-photo')
      entry.dataset.control = 'played:' + photo.id
      const image = node('img')
      image.alt = ''
      image.draggable = false
      image.addEventListener('error', () => image.classList.toggle('is-broken', true))
      image.addEventListener('load', () => image.classList.toggle('is-broken', false))
      entry.append(image)
      tiles.set(photo.id, tile = { entry, image, src: '', at: 0 })
    }
    const src = photoImagePath(photo, 'thumb')
    if (tile.src !== src) tile.image.src = tile.src = src
    return tile
  }

  function arrange(next) {
    const first = ids[0]
    const focused = list.contains(document.activeElement) ? document.activeElement : null
    before = ids
    ids = next
    movedAt = performance.now()
    movedFrom = list.scrollLeft
    const wanted = ids.map(id => tiles.get(id).entry)
    for (const child of Array.from(list.children)) if (!wanted.includes(child)) child.remove()
    wanted.forEach((child, index) => { if (list.children[index] !== child) list.insertBefore(child, list.children[index] ?? null) })
    for (const id of [...tiles.keys()]) if (!ids.includes(id)) tiles.delete(id)
    if (focused) (wanted.includes(focused) ? focused : wanted[0] ?? all).focus({ preventScroll: true })
    list.scrollLeft = 0
    const steps = ids.indexOf(first)
    if (steps > 0 && before.length && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      const way = (tiles.get(ids[steps]).entry.offsetLeft ?? 0) - (tiles.get(ids[0]).entry.offsetLeft ?? 0)
      for (const child of wanted) child.animate?.([{ transform: 'translateX(' + -way + 'px)' }, { transform: 'none' }], { duration: ROW_SLIDE_MS, easing: 'cubic-bezier(.23, 1, .32, 1)' })
    }
  }

  return {
    element,
    // `now` is what the frame knows from /api/now. An older server says nothing about this, and then there's no row.
    update(now) {
      const played = now?.played
      if (!played) {
        if (now) element.hidden = true
        return
      }
      element.hidden = false
      const there = new Map(played.photos.map(photo => [photo.id, photo]))
      if (!holds()) {
        const newest = played.photos.slice(0, ROW_PHOTOS)
        for (const photo of newest) tileFor(photo)
        if (newest.map(({ id }) => id).join() !== ids.join()) arrange(newest.map(({ id }) => id))
      }
      for (const id of ids) {
        const tile = tiles.get(id)
        const photo = there.get(id)
        // Hidden or deleted while the row is held: it goes at once, and its place stays empty.
        const gone = !photo && id !== played.on
        if (gone) tile.entry.setAttribute('aria-hidden', 'true')
        else tile.entry.removeAttribute('aria-hidden')
        tile.entry.disabled = gone
        if (photo) {
          tileFor(photo)
          tile.at = now.heard - photo.ago
        } else if (!gone) tile.at = now.heard
        const words = 'Played ' + playedAgo(performance.now() - tile.at)
        if (!gone && tile.entry.getAttribute('aria-label') !== words) tile.entry.setAttribute('aria-label', words)
      }
      nothing.hidden = ids.length > 0
      list.hidden = all.hidden = !ids.length
    },
    // Somebody leaves the screen. Whoever only looked at a photo comes back to the row as it was.
    leave() {
      kept = { at: performance.now(), left: list.scrollLeft, entry: opened }
      opened = null
    },
    comeBack() {
      if (isAway() && kept.entry.isConnected) {
        touch()
        list.scrollLeft = kept.left
        kept.entry.focus({ preventScroll: true })
      } else touchedAt = -Infinity
      kept = null
    },
    stop() { for (const name of ['pointerup', 'pointercancel']) document.removeEventListener(name, letGo) }
  }
}

// Every photo that played, by time. It's put in order when somebody comes to it. After that nothing moves, and only a
// photo that's hidden or deleted goes. A page nobody has touched for a minute is put in order again.
export function playedScreen({
  main, node, box, button, api, sendOnce, read, problem, rowButton, toast, strip, enterScreen, isShown, awake, viewer, visit, news,
  onAccessLost, openModal, closeModal, leaveDialog, dialog, tell, focusNearestControl
}) {
  let stopped = false
  let offline = false
  let loaded = false // Whether the whole list has come.
  let asks = 0
  let touchedAt = -Infinity
  let settledAt = -Infinity
  let settles = true // The next time it's drawn, what left the list goes and what's new comes in.
  let order = [] // What's drawn: [{ id, ago }], as it was when it was put in order.
  let orderedAt = 0
  const times = new Map() // By photo: when it was last in front, by this page's own clock.
  const known = new Map() // What the server said about it here. The library's list says more, and comes a little later.

  let missedAt = null // Since then an answer is missing. /api/now has only the last few, so the whole list is asked for again.
  let failedLast = null

  const isCurrent = () => !stopped
  const list = photoList({ read, isCurrent, tell, onData, onFailed, onAccessLost })
  const messages = photoMessages({ toast, strip, isCurrent, trouble: () => offline ? slowText(problem, false) : '' })

  // As the live picture: only when the TV itself says the photos are on.
  const onNow = () => liveState(news()).kind === 'photo' ? news().now.played?.on ?? null : null
  function find(id) {
    const photo = list.data ? list.find(id) : known.get(id)
    return photo?.state === 'shown' && !photo.fileMissing ? { ...photo, onTV: id === onNow() } : null
  }
  const ago = id => times.has(id) ? performance.now() - times.get(id) : null
  const wasOn = id => ago(id) === null ? null : 'Played ' + playedAgo(ago(id))

  const grid = photoGrid({ node, button, look, onOpen: id => viewing.open(id) })
  const viewing = photoViewerWithTv({
    node, button, path: '/played', backWords: 'Back', order: () => order.map(({ id }) => id), find, onClose: closedPhoto, isOnTV: ({ onTV }) => onTV, leaveSheet: leaveDialog,
    tv: { viewer, box, api, sendOnce, awake, openModal, closeModal, onAccessLost, toast },
    about: photo => ({ state: wasOn(photo.id), details: photo.added ? photoOrigin(photo) : '' }),
    actions: photo => [{ key: 'download', icon: 'download', text: 'Download', link: () => photoDownload(node, photo) }]
  })

  const heading = node('h1', 'Just played')
  const back = rowButton('played-back', '', () => history.state?.fromHere ? history.back() : visit('/'), 'album-back')
  back.append(icon('left'))
  back.setAttribute('aria-label', 'Back')
  const header = node('div', '', 'heading played-header')
  header.append(back, heading)
  const loading = node('p', 'Loading photos…')
  loading.role = 'status'
  const recovery = node('div', '', 'photo-recovery stack')
  const nothing = emptyState('tv', 'Nothing here yet', 'Photos that play from now on show here. When Hafa TV restarts, this starts again.')
  nothing.hidden = true
  const wall = node('div', '', 'played-wall')
  wall.append(grid.element)
  main.replaceChildren(header, loading, recovery, nothing, wall)
  enterScreen(heading)

  const touch = () => { touchedAt = performance.now() }
  const touches = ['pointerdown', 'keydown', 'wheel', 'touchmove']
  for (const name of touches) main.addEventListener(name, touch, { passive: true })

  // --- What played ---

  function learn({ on, photos }, heard) {
    for (const photo of photos) {
      const at = heard - photo.ago
      if (!(times.get(photo.id) >= at)) times.set(photo.id, at)
      known.set(photo.id, { ...photo, state: 'shown' })
    }
    if (on && !(times.get(on) >= heard)) times.set(on, heard)
    if (on && !known.has(on)) known.set(on, { id: on, state: 'shown' })
  }

  async function load() {
    const mine = ++asks
    missedAt = null
    const latest = () => !stopped && mine === asks
    try {
      const played = await read('/api/played', latest)
      if (!latest()) return
      times.clear() // It's whole, and after a restart of Hafa TV it's another one.
      learn(played, performance.now())
      loaded = true
      loading.hidden = true
      recovery.replaceChildren()
      if (viewing.isOpen() || touchedAt > settledAt) addOlder()
      else arrange()
      render()
      viewing.reorder()
    } catch (error) {
      if (!latest()) return
      if (error.message === 'access-denied') return void await onAccessLost()
      if (loaded) missedAt = performance.now()
      else sayFailed(error)
    }
  }

  function sayFailed(error) {
    loading.hidden = true
    const line = node('p', 'Couldn’t load the photos.' + (error.reason ? ' ' + error.reason : ''), 'inline-error')
    line.role = 'status'
    recovery.replaceChildren(line, button('Try again', () => void load()))
  }

  const newest = () => [...times.keys()].map(id => ({ id, ago: ago(id) })).sort((a, b) => a.ago - b.ago)
  function arrange() {
    order = newest()
    orderedAt = Date.now()
    settledAt = performance.now()
    settles = true
  }
  // Somebody is looking already. What's further back comes in at the end, and nothing above it moves.
  function addOlder() {
    const there = new Set(order.map(({ id }) => id))
    const last = order.at(-1)?.ago ?? 0
    order.push(...newest().filter(({ id, ago }) => !there.has(id) && ago >= last))
  }

  function onData() {
    offline = false
    messages.settle()
    render()
  }
  function onFailed() {
    offline = true
    messages.render()
    render()
  }

  // --- Drawing ---

  function look(photo) {
    const onTV = photo.id === onNow()
    return {
      src: photoImagePath(photo, 'thumb'), tag: onTV ? 'On the TV' : null, label: onTV ? 'Photo, on the TV now' : 'Photo, ' + (wasOn(photo.id) ?? '').toLowerCase()
    }
  }

  function render() {
    if (!isShown()) return
    const now = news().now
    if (now?.played) learn(now.played, now.heard)
    if (!order.length && times.size) arrange()
    const groups = playedGroups(order, orderedAt)
      .map(group => ({ ...group, photos: group.photos.map(({ id }) => find(id)).filter(Boolean) })).filter(({ photos }) => photos.length)
    if (groups.length) loading.hidden = true
    grid.update(groups, { settle: settles, find })
    settles = false
    nothing.hidden = !loaded || groups.length > 0
    viewing.update()
    follow()
  }

  // The address may name a photo that only the library's list knows, such as after a reload.
  function follow() {
    const id = /^#photo=([0-9a-f]{32})$/.exec(location.hash)?.[1]
    if (id && !find(id) && !list.data) return
    viewing.follow()
  }

  function closedPhoto(id) {
    if (isShown() && !dialog.open && !grid.focus(id)) heading.focus({ preventScroll: true })
  }

  const poll = setInterval(() => {
    if (!awake()) return
    void list.refresh()
    const time = performance.now()
    if (!viewing.isOpen() && time - Math.max(touchedAt, settledAt) > PAGE_SETTLES_MS) arrange()
    render()
  }, 3000)

  render()
  void list.refresh()
  void load()

  function comeIn() {
    if (!viewing.isOpen()) {
      touchedAt = -Infinity
      arrange()
    }
    render()
    void list.refresh()
    void load()
  }

  return {
    refresh: comeIn,
    onHashChange() { if (!viewing.onHashChange()) follow() },
    onNews({ failed, now }) {
      if (missedAt !== null && now?.heard > missedAt) void load()
      else if (failed && failed !== failedLast) missedAt = performance.now()
      failedLast = failed
      if (failed?.reason && !offline) return onFailed()
      render()
    },
    onVisibilityChange() {
      if (!awake()) list.growOld()
      viewing.onVisibilityChange()
    },
    accessChanged: render, // Show on TV goes with the right to control the TV.
    onShow() {
      viewing.onShow()
      render()
    },
    onHide: viewing.onHide,
    returnFocus(from) {
      if (viewing.isOpen()) return viewing.focus(from)
      if (!focusNearestControl(main, from, back)) heading.focus({ preventScroll: true })
    },
    stop() {
      stopped = true
      clearInterval(poll)
      for (const name of touches) main.removeEventListener(name, touch)
      messages.stop()
      viewing.stop()
      grid.remove()
    }
  }
}
