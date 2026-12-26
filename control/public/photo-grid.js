import { photoIcon } from './photo-icons.js'

const DRAG_STARTS = 10
const LONG_PRESS_MS = 450
const EDGE = 70 // Dragging this close to the top or the bar scrolls the list.
const JUST_TOUCHED_MS = 1000
const PICTURE_AGAIN_MS = [2000, 8000, 30_000]

// The grid of photos, edge to edge, in groups with a line above each. Also for choosing many: a tap, a drag sideways,
// Shift with a click, or a whole group. README.md shows how to use it.
//   look(photo, { number, moved })  what a tile shows: { src, label, tag, icon, dim }. No `src` when the file is missing.
//                 `moved` is true for a photo that has left the list since it opened.
//   onOpen(id)    a tap, while nobody is choosing
//   onChoosing()  choosing began, ended, or another photo was chosen
//   mayChoose()   whether a long press begins choosing
//   mayPick(id)   whether that photo can be chosen at all
//   covered()     how many pixels at the bottom of the screen lie under a bar, for scrolling while dragging
export function photoGrid({ node, button, look, onOpen, onChoosing = () => {}, mayChoose = () => false, mayPick = () => true, covered = () => 0 }) {
  const element = node('div', '', 'photo-wall')
  const groups = new Map() // By key: { section, title, count, all, tiles, ids }
  const tiles = new Map() // By photo: { entry, image, number, listed, ... }
  const chosen = new Set()
  let on = false
  let stays = false
  let still = false // While a change is on its way nothing can be chosen.
  let anchor = null
  let drag = null
  let press = null
  let skipClick = false
  let touchedAt = -Infinity
  let nextNumber = 1
  let current = null // The one tile the Tab key stops at. The arrows go on from there.

  // --- The tiles ---

  function makeTile(id) {
    const entry = button('', event => tapped(id, event), 'photo-square')
    entry.dataset.photo = id
    entry.tabIndex = -1
    const tile = { entry, image: null, number: nextNumber++, listed: true, picks: true, drawn: null, tries: 0, timer: null, words: null, sign: null }
    tiles.set(id, tile)
    return tile
  }

  function draw(id, tile, photo) {
    const { src, label, tag, icon, dim } = photo ? look(photo, { number: tile.number, moved: !tile.listed }) : {}
    const drawn = [src, label, tag, icon, dim, on && tile.picks].join('|')
    if (tile.drawn === drawn) return
    tile.drawn = drawn
    const { entry } = tile
    entry.dataset.control = (on && tile.picks ? 'pick:' : 'open-photo:') + id
    if (!photo) { // It's gone. Its place stays empty, so nothing moves under a finger.
      if (entry.contains(document.activeElement)) element.focus({ preventScroll: true })
      clearTimeout(tile.timer)
      tile.image = tile.words = tile.sign = tile.src = null
      entry.replaceChildren()
      entry.setAttribute('aria-hidden', 'true')
      return
    }
    entry.removeAttribute('aria-hidden')
    entry.setAttribute('aria-label', label)
    entry.classList.toggle('photo-dim', Boolean(dim))
    if (tile.src !== src) {
      tile.src = src
      tile.tries = 0
      clearTimeout(tile.timer)
      tile.image?.remove()
      tile.image = src ? picture(tile, src) : null
      if (tile.image) entry.append(tile.image)
    }
    entry.classList.toggle('photo-no-file', !src)
    tile.words = part(entry, tile.words, tag, () => node('span', tag, 'photo-tag'))
    tile.sign = part(entry, tile.sign, icon, () => {
      const sign = node('span', '', 'photo-sign')
      sign.append(photoIcon(icon))
      return sign
    })
  }

  function part(entry, old, value, make) {
    if (old?.dataset.value === value) return old
    old?.remove()
    if (!value) return null
    const made = make()
    made.dataset.value = value
    entry.append(made)
    return made
  }

  // A picture that doesn't load tries again by itself. Tapping its place still opens the photo.
  function picture(tile, src) {
    const image = node('img')
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.draggable = false
    image.addEventListener('load', () => tile.entry.classList.toggle('photo-broken', false))
    image.addEventListener('error', () => {
      if (tile.image !== image) return
      tile.entry.classList.toggle('photo-broken', true)
      const wait = PICTURE_AGAIN_MS[tile.tries++]
      clearTimeout(tile.timer)
      if (wait) tile.timer = setTimeout(() => { if (tile.image === image) image.src = src }, wait)
    })
    image.src = src
    return image
  }

  function picturesAgain() {
    for (const tile of tiles.values()) {
      if (!tile.image || !tile.tries) continue
      tile.tries = 0
      tile.image.src = tile.src
    }
  }

  // --- The groups ---

  function makeGroup(key) {
    const section = node('section', '', 'photo-group')
    const title = node('h2')
    const count = node('span', '', 'photo-group-count')
    const all = button('', () => chooseGroup(groups.get(key)), 'photo-group-all')
    all.dataset.control = 'pick-group:' + key
    all.hidden = true
    const line = node('div', '', 'photo-group-line')
    line.append(title, count, all)
    const list = node('div', '', 'photo-squares')
    section.append(line, list)
    const group = { key, section, line, title, count, all, list, ids: [] }
    groups.set(key, group)
    return group
  }

  // What was there keeps its place among what's there now.
  function merged(before, now, keep) {
    const known = new Set(before)
    const wanted = new Set(now)
    const order = []
    let next = 0
    for (const item of now) {
      if (known.has(item)) {
        while (next < before.length && before[next] !== item) {
          if (!wanted.has(before[next]) && keep(before[next])) order.push(before[next])
          next++
        }
        if (next === before.length) next = before.indexOf(item) // The order changed.
        next++
      }
      order.push(item)
    }
    const placed = new Set(order)
    for (const item of before) if (!placed.has(item) && !wanted.has(item) && keep(item)) order.push(item)
    return order
  }

  function arrange(parent, wanted) {
    wanted.forEach((child, index) => {
      if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null)
    })
    while (parent.childElementCount > wanted.length) parent.lastChild.remove()
  }

  // `list` is [{ key, title, photos }]. A photo that has left the list since the last time keeps its place until
  // `settle`: `find(id)` says how it is now, or nothing when it's gone.
  function update(list, { settle = false, find = () => null } = {}) {
    const listed = new Map(list.flatMap(({ photos }) => photos.map(photo => [photo.id, photo])))
    const nothingLeft = ![...tiles.keys()].some(id => listed.has(id) || find(id))
    settle ||= nothingLeft
    // Photos that arrive wait while somebody chooses, or has a finger on the grid.
    const waits = !settle && (on || performance.now() - touchedAt < JUST_TOUCHED_MS)
    const place = settle || [...listed.keys()].some(id => !tiles.has(id)) ? firstInView() : null

    const homes = new Map() // A photo that's still in another group stays there until the list settles.
    if (!settle) for (const group of groups.values()) for (const id of group.ids) homes.set(id, group.key)
    const next = new Map(list.map(({ key, title, photos }) => [key, {
      title, ids: photos.map(({ id }) => id).filter(id => tiles.has(id) ? (homes.get(id) ?? key) === key : !waits)
    }]))
    const keys = settle ? [...next.keys()] : merged([...groups.keys()], [...next.keys()], () => true)
    const kept = new Set()
    const sections = []
    for (const key of keys) {
      const group = groups.get(key) ?? makeGroup(key)
      const wanted = next.get(key)
      group.ids = settle ? wanted.ids : merged(group.ids, wanted?.ids ?? [], () => true)
      if (!group.ids.length) {
        groups.delete(key)
        continue
      }
      for (const id of group.ids) {
        kept.add(id)
        if (!tiles.has(id)) makeTile(id)
      }
      if (wanted && group.title.textContent !== wanted.title) group.title.textContent = wanted.title
      group.line.hidden = !group.title.textContent
      arrange(group.list, group.ids.map(id => tiles.get(id).entry))
      sections.push(group.section)
    }
    for (const key of [...groups.keys()]) if (!keys.includes(key)) groups.delete(key)
    for (const key of keys) { // In the order they're shown in, for ids().
      const group = groups.get(key)
      if (group && groups.delete(key)) groups.set(key, group)
    }
    arrange(element, sections)
    for (const [id, tile] of tiles) {
      if (kept.has(id)) continue
      clearTimeout(tile.timer)
      tiles.delete(id)
    }
    for (const [id, tile] of tiles) {
      tile.listed = listed.has(id)
      tile.picks = tile.listed && mayPick(id)
      draw(id, tile, listed.get(id) ?? find(id))
    }
    if (!tiles.has(current)) setCurrent(ids()[0] ?? null)
    else if (tiles.get(current).entry.getAttribute('aria-hidden')) {
      const all = [...groups.values()].flatMap(group => group.ids)
      const at = all.indexOf(current)
      const listedNow = id => tiles.get(id).listed
      setCurrent(all.slice(at).find(listedNow) ?? all.slice(0, at).findLast(listedNow) ?? null)
      if (document.activeElement === element) tiles.get(current)?.entry.focus({ preventScroll: true }) // draw() left it there.
    }
    keepInView(place)
    renderChosen()
  }

  // What somebody is looking at stays where it is when photos come in above it.
  function firstInView() {
    if (!window.scrollY) return null
    for (const { entry } of tiles.values()) {
      const top = entry.getBoundingClientRect?.()
      if (top && top.bottom > 0) return { entry, top: top.top }
    }
    return null
  }
  function keepInView(place) {
    if (!place?.entry.isConnected) return
    const moved = place.entry.getBoundingClientRect().top - place.top
    if (Math.abs(moved) > 1) window.scrollBy(0, moved)
  }

  const ids = () => [...groups.values()].flatMap(group => group.ids).filter(id => tiles.get(id)?.listed)
  const pickable = () => ids().filter(id => tiles.get(id).picks)

  // --- One tile at a time, with the keyboard ---

  function setCurrent(id) {
    const before = tiles.get(current)
    if (before) before.entry.tabIndex = -1
    current = id
    const tile = tiles.get(id)
    if (tile) tile.entry.tabIndex = 0
  }

  function columns() {
    const list = groups.values().next().value?.list
    return Math.max(1, (list && window.getComputedStyle?.(list).gridTemplateColumns.split(' ').length) || 1)
  }

  element.tabIndex = -1
  element.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns(), Home: -Infinity, End: Infinity }[event.key]
    if (!step) return
    const all = ids()
    const at = all.indexOf(document.activeElement?.dataset.photo)
    if (at < 0) return
    event.preventDefault()
    focus(all[Math.max(0, Math.min(all.length - 1, at + step))])
  })

  function focus(id) {
    const tile = tiles.get(id)
    if (!tile) return false
    setCurrent(id)
    tile.entry.focus({ preventScroll: true })
    reveal(id)
    return true
  }

  // Brings a photo into view if it isn't, and moves nothing otherwise.
  function reveal(id) {
    const { entry } = tiles.get(id) ?? {}
    const place = entry?.getBoundingClientRect?.()
    if (place?.height && (place.top < 0 || place.bottom > window.innerHeight - covered())) entry.scrollIntoView({ block: 'center' })
  }

  // --- Choosing ---

  function tapped(id, event) {
    if (skipClick) return
    setCurrent(id)
    if (!on) {
      if (!tiles.get(id).entry.getAttribute('aria-hidden')) onOpen(id)
      return
    }
    if (still || !tiles.get(id).picks) return
    const all = pickable()
    if (event?.shiftKey && all.includes(anchor)) range(all, anchor, id, chosen.has(anchor), new Set(chosen))
    else if (chosen.has(id)) chosen.delete(id)
    else chosen.add(id)
    if (!event?.shiftKey) anchor = id
    changed()
  }

  function range(all, from, to, picked, before) {
    const [first, last] = [all.indexOf(from), all.indexOf(to)].sort((a, b) => a - b)
    chosen.clear()
    for (const id of before) chosen.add(id)
    for (const id of all.slice(first, last + 1)) {
      if (picked) chosen.add(id)
      else chosen.delete(id)
    }
  }

  function chooseGroup(group) {
    const listed = group.ids.filter(id => tiles.get(id).picks)
    choose(listed, !listed.every(id => chosen.has(id)))
  }

  function choose(some, picked = true) {
    if (!on || still) return
    for (const id of some) {
      if (picked && tiles.get(id)?.picks) chosen.add(id)
      else chosen.delete(id)
    }
    anchor = null
    changed()
  }

  function changed() {
    renderChosen()
    onChoosing()
  }

  function renderChosen() {
    for (const id of chosen) if (!tiles.get(id)?.picks) chosen.delete(id)
    for (const [id, { entry, picks }] of tiles) {
      const picked = on && picks ? String(chosen.has(id)) : null
      if (entry.getAttribute('aria-pressed') === picked) continue
      if (picked === null) entry.removeAttribute('aria-pressed')
      else entry.setAttribute('aria-pressed', picked)
    }
    for (const group of groups.values()) {
      const listed = group.ids.filter(id => tiles.get(id).listed)
      const count = listed.length === 1 ? '1 photo' : listed.length.toLocaleString('en') + ' photos'
      if (group.count.textContent !== count) group.count.textContent = count
      group.count.hidden = on
      group.line.classList.toggle('photo-group-gone', !listed.length) // Its photos stay in place until somebody comes back.
      const picks = listed.filter(id => tiles.get(id).picks)
      group.all.hidden = !on || !picks.length
      group.all.disabled = still
      const words = picks.every(id => chosen.has(id)) ? 'Select none' : 'Select all'
      if (group.all.textContent !== words) group.all.textContent = words
      group.all.setAttribute('aria-label', words + ', ' + group.title.textContent)
    }
  }

  function redraw() {
    element.classList.toggle('photo-choosing', on)
    for (const [id, { entry, picks }] of tiles) entry.dataset.control = (on && picks ? 'pick:' : 'open-photo:') + id
    changed()
  }

  // `stays` for a place where choosing is all there is, such as adding to an album. `chosen` is where it starts.
  function begin(options = {}) {
    if (on) return
    on = true
    stays = Boolean(options.stays)
    chosen.clear()
    for (const id of options.chosen ?? []) chosen.add(id)
    anchor = null
    redraw()
  }

  function stop() {
    if (!on || still) return
    on = false
    endDrag()
    chosen.clear()
    redraw()
  }

  // --- Dragging. Sideways chooses. Up and down stays scrolling, until the drag has begun. ---

  function tileAt(x, y) {
    const id = document.elementFromPoint(x, y)?.closest('.photo-square')?.dataset.photo
    return tiles.get(id)?.picks ? id : null
  }

  function dragTo(x, y) {
    const id = tileAt(x, y)
    if (!id || id === drag.at || !drag.ids.includes(id)) return // It may have come after the drag began.
    drag.at = id
    range(drag.ids, drag.from, id, drag.picked, drag.before)
    changed()
  }

  function scrollAtEdge() {
    if (!drag?.active) return
    const bottom = window.innerHeight - covered()
    const past = drag.y < EDGE ? drag.y - EDGE : drag.y > bottom - EDGE ? drag.y - (bottom - EDGE) : 0
    if (past) {
      window.scrollBy(0, Math.max(-14, Math.min(14, past / 4)))
      dragTo(drag.x, Math.max(1, Math.min(drag.y, bottom - 8)))
    }
    drag.frame = requestAnimationFrame(scrollAtEdge)
  }

  function ignoreClick(ms = 0) {
    skipClick = true // Letting go is not a tap.
    setTimeout(() => { skipClick = false }, ms)
  }

  function endDrag() {
    if (!drag) return
    if (drag.active) {
      cancelAnimationFrame(drag.frame)
      anchor = drag.at
      ignoreClick()
    }
    drag = null
  }

  function startDrag(id, event, picked) {
    drag = {
      from: id, at: id, pointer: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      picked, before: new Set(chosen), ids: pickable(), active: false
    }
  }

  function endPress() {
    clearTimeout(press?.timer)
    press = null
  }

  element.addEventListener('pointerdown', event => {
    touchedAt = performance.now()
    if (still || event.isPrimary === false || event.shiftKey || (event.pointerType === 'mouse' && event.button !== 0)) return
    if (!on && (event.pointerType === 'mouse' || !mayChoose())) return
    const id = tileAt(event.clientX, event.clientY)
    if (!id) return
    skipClick = false
    if (on) return startDrag(id, event, !chosen.has(id))
    endPress()
    press = { x: event.clientX, y: event.clientY, pointer: event.pointerId, held: false }
    press.timer = setTimeout(() => {
      press.held = true
      begin({ chosen: [id] })
      startDrag(id, event, true)
    }, LONG_PRESS_MS)
  })
  // The phone's own menu for a picture would come up over the first photo that's chosen.
  element.addEventListener('contextmenu', event => { if (press) event.preventDefault() })

  function moved(event) {
    if (press && event.pointerId === press.pointer && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_STARTS && !press.held) endPress()
    if (!drag || event.pointerId !== drag.pointer) return
    drag.x = event.clientX
    drag.y = event.clientY
    if (!drag.active) {
      const [across, along] = [Math.abs(drag.x - drag.startX), Math.abs(drag.y - drag.startY)]
      if (Math.max(across, along) < DRAG_STARTS || (event.pointerType !== 'mouse' && along > across)) return
      drag.active = true
      range(drag.ids, drag.from, drag.from, drag.picked, drag.before)
      changed()
      drag.frame = requestAnimationFrame(scrollAtEdge)
    }
    dragTo(drag.x, drag.y)
  }
  function released(event) {
    touchedAt = performance.now()
    if (press?.pointer === event.pointerId) {
      if (press.held) ignoreClick(350) // An iPhone may send its tap a little later.
      endPress()
    }
    if (event.pointerId === drag?.pointer) endDrag()
  }
  function escape(event) {
    if (on && !stays && event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog').open) stop()
  }
  const listeners = [['pointermove', moved], ['pointerup', released], ['pointercancel', released], ['keydown', escape]]
  for (const [name, listener] of listeners) document.addEventListener(name, listener)
  window.addEventListener('online', picturesAgain)

  return {
    element, update, ids, pickable, focus, reveal, begin, stop, choose,
    has: id => tiles.has(id),
    tile: id => tiles.get(id)?.entry,
    isEmpty: () => !tiles.size,
    isChoosing: () => on,
    chosen: () => ids().filter(id => chosen.has(id)),
    // While a change is on its way nothing can be chosen.
    hold(value) {
      still = value
      renderChosen()
    },
    clear() { update([], { settle: true }) },
    remove() {
      endDrag()
      endPress()
      for (const tile of tiles.values()) clearTimeout(tile.timer)
      for (const [name, listener] of listeners) document.removeEventListener(name, listener)
      window.removeEventListener('online', picturesAgain)
    }
  }
}
