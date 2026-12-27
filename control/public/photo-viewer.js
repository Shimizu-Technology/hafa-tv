import { icon } from './parts.js'
import { photoIcon } from './photo-icons.js'

const SWIPE_STARTS = 8
const SWIPE_FAR = .28 // This much of the width, or a flick, goes on to the next photo.
const SWIPE_FLICK = .35 // Pixels in a millisecond.
const PULL_FAR = 110
const SLIDE_MS = 240 // As --slide in base.css.
const NEIGHBOURS_AFTER_MS = 700
const FULL_AGAIN_MS = 2500

// One photo over the whole screen, and the way to the ones beside it: a swipe, the arrows, or the keys. Pinching
// zooms, as anywhere in the browser. It has an address, so Back closes it. README.md shows how to use it.
//   order()          the ids to walk through, asked when it opens
//   find(id)         the photo as it is now, or nothing when it shouldn't show (any more)
//   picture(photo, size)  its address, for 'thumb' and 'full', or nothing when the file is missing
//   words(photo)     { state, details, label }: two lines at the top, and what a screen reader hears
//   actions(photo)   [{ key, icon, text, label, onTap(photo, control), danger, busy }], at most five on a phone. With `link()`
//                    it's the link that gives, such as a download. `wide` leaves it out on a phone, `lit` says it's on now,
//                    and `room` is the longest text it will have, so nothing moves when it changes.
//   address(id)      the part after # for a photo, or '' for none. addressed() reads it back.
//   borrowed()       something over the photo has the address for a moment, such as a question. It's left alone meanwhile,
//                    and follow() puts it right afterwards.
//   leaveSheet()     closes the sheet over the photo. It's asked for when the address takes the photo away under it.
//   onClose(id)      it closed, and this one was last
//   backWords        what its Back is called, when that doesn't lead to the photos
export function photoViewer({
  node, button, order, find, picture, words, actions, onClose = () => {}, onMove = () => {}, borrowed = () => false, leaveSheet = () => {}, backWords = 'Back to photos',
  address = id => id ? '#photo=' + id : '',
  addressed = () => /^#photo=([0-9a-f]{32})$/.exec(location.hash)?.[1] ?? null
}) {
  const element = node('section', '', 'viewer')
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-modal', 'true')
  element.tabIndex = -1
  const track = node('div', '', 'viewer-track')
  const stage = node('div', '', 'viewer-stage')
  stage.append(track)
  const back = iconButton('viewer-back', 'left', backWords, close)
  const state = node('strong')
  const details = node('span', '', 'details')
  const lines = node('div', '', 'viewer-words')
  lines.append(state, details)
  const count = node('span', '', 'viewer-count')
  const top = node('div', '', 'viewer-top')
  top.append(back, lines, count)
  const before = iconButton('viewer-before', 'left', 'Previous photo', () => go(-1), 'viewer-arrow viewer-before')
  const after = iconButton('viewer-after', 'right', 'Next photo', () => go(1), 'viewer-arrow viewer-after')
  const row = node('div', '', 'viewer-actions')
  const said = node('p', '', 'sr-only')
  said.setAttribute('role', 'status')
  element.append(stage, top, before, after, row, said)

  let current = null
  let ids = []
  let slides = [] // Before, this one, after: { id, src, element, full }
  let drawn = ''
  let buttons = new Map() // Of the photo that shows, by what they do.
  let swipe = null
  let settling = null
  let covered = []
  let behind = false // The photo changed while the address was borrowed.
  let goingBack = false // Until the browser says so, the address is still this photo's.
  let neighboursTimer

  function iconButton(key, name, label, onTap, className = '') {
    const control = button('', onTap, ('viewer-round ' + className).trim())
    control.dataset.control = key
    control.setAttribute('aria-label', label)
    control.append(icon(name))
    return control
  }

  // --- The pictures ---

  function makeSlide(id) {
    const photo = find(id)
    const slide = { id, src: picture(photo, 'full'), element: node('div', '', 'viewer-slide'), full: null, timer: null }
    if (!slide.src) {
      slide.element.append(node('p', 'The file of this photo is missing.', 'viewer-missing'))
      return slide
    }
    const small = node('img', '', 'viewer-small')
    small.alt = ''
    small.draggable = false
    small.src = picture(photo, 'thumb')
    small.addEventListener('error', () => { small.hidden = true }) // No broken-picture sign on the black.
    slide.element.append(small)
    return slide
  }

  function loadFull(slide) {
    if (!slide?.src || slide.full) return
    let tries = 0
    const full = slide.full = node('img', '', 'viewer-full')
    full.alt = words(find(slide.id) ?? {}).label ?? 'Photo'
    full.decoding = 'async'
    full.draggable = false
    const again = button('Couldn’t load it. Try again', () => {
      again.remove()
      tries = 0
      full.src = slide.src
      element.focus({ preventScroll: true })
    }, 'viewer-again')
    again.dataset.control = 'viewer-again'
    full.addEventListener('load', () => {
      again.remove()
      slide.element.classList.toggle('viewer-loaded', true)
      if (slide.id === current) loadNeighbours()
    })
    full.addEventListener('error', () => {
      if (!slides.includes(slide)) return
      if (tries++ < 1) slide.timer = setTimeout(() => { if (slides.includes(slide)) full.src = slide.src }, FULL_AGAIN_MS)
      else slide.element.append(again)
    })
    slide.element.append(full)
    full.src = slide.src
  }

  function loadNeighbours() {
    clearTimeout(neighboursTimer)
    for (const slide of slides) loadFull(slide)
  }

  // Keeps the pictures that are still wanted, so nothing flickers.
  function place() {
    const wanted = [beside(-1), current, beside(1)]
    const old = slides
    slides = wanted.map(id => {
      if (!id) return null
      const same = old.find(slide => slide?.id === id && slide.src === picture(find(id), 'full'))
      return same ?? makeSlide(id)
    })
    for (const slide of old) if (slide && !slides.includes(slide)) clearTimeout(slide.timer)
    slides.forEach((slide, index) => { if (slide) slide.element.dataset.place = String(index - 1) })
    slides.forEach((slide, index) => slide?.element.setAttribute('aria-hidden', String(index !== 1)))
    const elements = slides.filter(Boolean).map(slide => slide.element)
    if (elements.length !== track.childElementCount || elements.some((item, index) => track.children[index] !== item)) track.replaceChildren(...elements)
    loadFull(slides[1])
    clearTimeout(neighboursTimer)
    neighboursTimer = setTimeout(loadNeighbours, NEIGHBOURS_AFTER_MS)
  }

  // --- Which one ---

  function beside(step, from = current) {
    for (let index = ids.indexOf(from) + step; index >= 0 && index < ids.length; index += step) if (find(ids[index])) return ids[index]
    return null
  }

  function setAddress(id) {
    if (borrowed()) return void (behind = true)
    history.replaceState(history.state?.photo ? { photo: id } : null, '', location.pathname + address(id))
  }

  function show(id) {
    current = id
    drawn = ''
    place()
    render()
    onMove(id)
  }

  function render() {
    const photo = find(current)
    const about = words(photo)
    const shown = ids.filter(id => find(id))
    const offered = actions(photo)
    const next = JSON.stringify([about, photo.turned, shown.indexOf(current), shown.length, offered.map(({ onTap, link, ...rest }) => rest)])
    if (drawn === next) return
    const moved = drawn === ''
    drawn = next
    state.textContent = about.state ?? ''
    details.textContent = about.details ?? ''
    count.textContent = shown.length > 1 ? (shown.indexOf(current) + 1).toLocaleString('en') + ' of ' + shown.length.toLocaleString('en') : ''
    before.disabled = !beside(-1)
    after.disabled = !beside(1)
    before.hidden = after.hidden = shown.length < 2
    element.setAttribute('aria-label', about.label)
    // Said when it comes up. What changes after that, the toast says.
    said.textContent = moved ? about.label + (count.textContent ? ', ' + count.textContent : '') : ''
    const active = row.contains(document.activeElement) && document.activeElement.dataset.control?.split(':')[0]
    // Made anew for every photo, so the second tap of a double tap never reaches the next one. For the same photo they
    // stay the same ones, so a finger that's on one still taps it.
    const earlier = moved ? new Map() : buttons
    buttons = new Map()
    const controls = offered.map(item => {
      const name = item.key + ' ' + item.icon // Hide and Bring back are two.
      const control = item.link ? linkFor(item, earlier.get(name)) : actionButton(item, photo.id, earlier.get(name))
      buttons.set(name, control)
      return control
    })
    // One that stays is never taken out, not even for a moment: that would end the tap as well.
    for (const control of Array.from(row.children)) if (!controls.includes(control)) control.remove()
    controls.forEach((control, index) => { if (row.children[index] !== control) row.insertBefore(control, row.children[index] ?? null) })
    if (active) {
      const controls = Array.from(row.children)
      ;(controls.find(control => control.dataset.control.split(':')[0] === active) ?? element).focus({ preventScroll: true })
    }
  }

  function linkFor({ link }, old) {
    const control = link()
    if (old?.href === control.href) return old
    control.classList.toggle('viewer-action', true)
    return control
  }

  function actionButton({ key, icon: name, text, label, danger, busy, lit, wide, room }, id, old) {
    const control = old ?? button('', () => {
      const latest = find(id)
      const item = latest && actions(latest).find(item => item.key === key)
      if (item && !item.busy) item.onTap(latest, control)
    }, 'viewer-action')
    if (!old) {
      control.dataset.control = key + ':' + id
      control.append(photoIcon(name), node('span'))
    }
    const look = 'viewer-action' + (danger ? ' danger' : '') + (lit ? ' viewer-lit' : '') + (wide ? ' viewer-wide' : '')
    if (control.className !== look) control.className = look
    for (const [name, value] of [['aria-label', label], ['aria-disabled', busy && 'true']]) {
      if (value) control.setAttribute(name, value)
      else control.removeAttribute(name)
    }
    let words = control.children[1]
    words.classList.toggle('viewer-room', Boolean(room))
    if (room) {
      words.dataset.room = room
      if (!words.childElementCount) words.append(node('span'))
      words = words.children[0]
    }
    if (words.textContent !== text) words.textContent = text
    return control
  }

  // The list or a photo changed. When the one that shows is gone, the next one takes its place.
  function update() {
    if (current === null) return
    if (!find(current)) return leave(current)
    if (settling) return
    place()
    render()
  }

  // Done with this photo: on to the next one, or the one before it at the end.
  function leave(id) {
    if (id !== current) return
    finishSlide()
    if (id !== current) return
    if (beside(1)) go(1)
    else if (beside(-1)) go(-1)
    else if (!find(id)) close()
  }

  const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches

  function go(step) {
    finishSlide()
    const id = beside(step)
    if (!id) return moveTrack(0, true)
    const done = () => {
      clearTimeout(settling?.timer)
      settling = null
      moveTrack(0, false)
      const to = find(id) ? id : beside(step) // It may have gone while it slid in.
      if (!to) return update()
      setAddress(to)
      show(to)
    }
    if (calm() || !slides[step + 1]) return done()
    settling = { done, timer: setTimeout(done, SLIDE_MS) }
    moveTrack(-step * 100, true, '%')
  }

  // A tap or a swipe while the last one still moves: that one is there at once.
  function finishSlide() { settling?.done() }

  function moveTrack(across, smooth, unit = 'px') {
    track.classList.toggle('viewer-moving', smooth)
    track.style.transform = across ? 'translate3d(' + across + unit + ', 0, 0)' : ''
  }

  // --- Swiping. Down closes. ---

  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.01
  function followZoom() { stage.classList.toggle('viewer-zoomed', zoomed()) }

  stage.addEventListener('pointerdown', event => {
    if (event.isPrimary === false) return endSwipe(false)
    if (event.pointerType === 'mouse' || zoomed() || event.target?.closest?.('button')) return
    finishSlide()
    swipe = { pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, way: null, trail: [[performance.now(), 0, 0]] }
  })
  function moved(event) {
    if (!swipe || event.pointerId !== swipe.pointer) return
    swipe.dx = event.clientX - swipe.x
    swipe.dy = event.clientY - swipe.y
    if (!swipe.way) {
      if (Math.max(Math.abs(swipe.dx), Math.abs(swipe.dy)) < SWIPE_STARTS) return
      swipe.way = Math.abs(swipe.dx) > Math.abs(swipe.dy) ? 'across' : swipe.dy > 0 ? 'down' : 'none'
    }
    swipe.trail = [...swipe.trail.slice(-4), [performance.now(), swipe.dx, swipe.dy]]
    if (swipe.way === 'across') {
      const end = !beside(swipe.dx > 0 ? -1 : 1)
      moveTrack(end ? swipe.dx / 3 : swipe.dx, false)
    } else if (swipe.way === 'down') {
      const down = Math.max(0, swipe.dy)
      track.classList.toggle('viewer-moving', false)
      track.style.transform = 'translate3d(' + swipe.dx + 'px, ' + down + 'px, 0) scale(' + Math.max(.7, 1 - down / 1400) + ')'
      element.style.background = 'color-mix(in srgb, var(--shade) ' + Math.max(20, 100 - down / 4) + '%, transparent)'
    }
  }
  function speed([time, across, down]) {
    const ms = Math.max(1, performance.now() - time)
    return { across: (swipe.dx - across) / ms, down: (swipe.dy - down) / ms }
  }
  function endSwipe(counts) {
    if (!swipe) return
    const { way, dx, dy, trail } = swipe
    const fast = speed(trail[0])
    swipe = null
    element.style.background = ''
    if (way === 'across') {
      const far = counts && (Math.abs(dx) > stage.clientWidth * SWIPE_FAR || (Math.abs(fast.across) > SWIPE_FLICK && fast.across * dx > 0))
      if (far) go(dx > 0 ? -1 : 1)
      else moveTrack(0, true)
    } else if (way === 'down') {
      if (counts && (dy > PULL_FAR || (fast.down > SWIPE_FLICK * 1.5 && dy > 30))) {
        close()
        track.style.transform = ''
      } else moveTrack(0, true)
    }
  }
  const released = event => { if (event.pointerId === swipe?.pointer) endSwipe(event.type !== 'pointercancel') }

  function key(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog')?.open) return
    if (event.key === 'Escape') close()
    else if (event.key === 'ArrowLeft') go(-1)
    else if (event.key === 'ArrowRight') go(1)
    // These would scroll the page behind it.
    else if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key) && !(event.key === ' ' && !event.target?.closest?.('button, a'))) return
    event.preventDefault()
  }
  element.addEventListener('wheel', event => { if (!event.ctrlKey) event.preventDefault() }, { passive: false })

  // --- Opening and closing ---

  const listeners = [['pointermove', moved], ['pointerup', released], ['pointercancel', released], ['keydown', key]]

  function raise(id) {
    const fresh = order()
    ids = fresh.includes(id) ? fresh : [id]
    goingBack = false
    if (current === null) {
      document.body.append(element)
      covered = [document.querySelector('main'), document.querySelector('nav')].filter(Boolean)
      for (const other of covered) other.inert = true
      for (const [name, listener] of listeners) document.addEventListener(name, listener)
      window.visualViewport?.addEventListener('resize', followZoom)
    }
    show(id)
    element.focus({ preventScroll: true })
  }

  function open(id) {
    if (!find(id)) return
    history.pushState({ photo: id }, '', location.pathname + address(id))
    raise(id)
  }

  function lower() {
    if (current === null) return
    const last = current
    goingBack = false
    clearTimeout(settling?.timer)
    clearTimeout(neighboursTimer)
    for (const slide of slides) clearTimeout(slide?.timer)
    current = settling = swipe = null
    slides = []
    track.replaceChildren()
    moveTrack(0, false)
    element.style.background = ''
    for (const other of covered) other.inert = false
    for (const [name, listener] of listeners) document.removeEventListener(name, listener)
    window.visualViewport?.removeEventListener('resize', followZoom)
    element.remove()
    onClose(last)
  }

  function close() {
    if (current === null || goingBack) return
    if (borrowed()) {
      lower()
      return void (behind = true)
    }
    if (history.state?.photo && addressed()) {
      goingBack = true
      return history.back() // follow() does the rest.
    }
    history.replaceState(null, '', location.pathname + address(null))
    lower()
  }

  // Makes it fit the address: after Back, a link to a photo, or a reload. Call it once there are photos to find.
  function follow() {
    if (borrowed()) return
    const id = addressed()
    const late = behind
    behind = false
    if (id === current) return
    if (late && current !== null) return setAddress(current)
    if (!goingBack && (current !== null || (id && find(id)))) leaveSheet()
    if (late && id && !find(id) && history.state?.photo) { // It closed, and this was its address.
      onClose(id) // The page has its own address again.
      return history.back()
    }
    if (!id) return lower()
    if (find(id)) return raise(id)
    history.replaceState(null, '', location.pathname + address(null))
    lower()
  }

  // The screen shows something else.
  function hide() {
    if (current !== null && !borrowed()) leaveSheet()
    lower()
  }

  return {
    element, open, close, follow, update, leave, hide, isOpen: () => current !== null, current: () => current,
    goTo(id) {
      if (current === null || id === current || !find(id)) return
      finishSlide()
      setAddress(id)
      show(id)
    },
    // order() knows more now, such as when a list that was still loading has come. The photo that's open stays.
    reorder() {
      const fresh = current === null ? [] : order()
      if (!fresh.includes(current)) return
      finishSlide()
      ids = order()
      drawn = drawn && 'reorder'
      place()
      render()
    },
    // For a screen reader, about something a button already says.
    tell(text) { said.textContent = text },
    // After a sheet over it closes: the same button, or the photo.
    focus(key) {
      const controls = Array.from(row.children)
      ;(controls.find(control => control.dataset.control === key) ?? element).focus({ preventScroll: true })
    }
  }
}
