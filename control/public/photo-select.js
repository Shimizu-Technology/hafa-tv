// Choosing many photos: tap them, drag over them, or take the whole list. The bar at the bottom
// keeps the count and the actions in reach.

const DRAG_STARTS = 10
const EDGE = 70 // Dragging this close to the top or the bar scrolls the list.

export function photoSelection({ node, button, grid, tiles, listed, actions, getAlbums, onChange, start }) {
  const chosen = new Set()
  let on = false
  let anchor = null
  let drag = null
  let skipClick = false
  let working = null

  const count = node('p', '', 'photo-select-count')
  count.role = 'status'
  const cancel = button('Cancel', () => stop())
  cancel.dataset.control = 'select-cancel'
  const all = button('Select all', () => {
    const photos = listed()
    if (chosen.size === photos.length) chosen.clear()
    else for (const { id } of photos) chosen.add(id)
    anchor = null
    render()
  })
  all.dataset.control = 'select-all'
  const top = node('div', '', 'photo-select-top')
  top.append(cancel, count, all)
  const row = node('div', '', 'photo-select-actions')
  const bar = node('section', '', 'photo-select-bar')
  bar.setAttribute('aria-label', 'Selected photos')
  bar.append(top, row)
  bar.hidden = true
  let shownActions = null

  const photosChosen = () => listed().filter(({ id }) => chosen.has(id))

  function renderActions() {
    const wanted = actions()
    const key = wanted.map(({ key }) => key).join()
    if (shownActions?.key !== key) {
      const controls = wanted.map(({ key, label, className }) => {
        const control = button(label, event => {
          const photos = photosChosen()
          const opener = event.currentTarget
          if (photos.length && !working) start(key, photos, opener)
        }, className)
        control.dataset.control = 'selected:' + key
        return control
      })
      row.replaceChildren(...controls)
      shownActions = { key, controls }
    }
    const inAlbum = chosen.size > 0 && getAlbums().length > 0 && photosChosen().some(photo => photo.albums?.length)
    wanted.forEach(({ key }, index) => {
      shownActions.controls[index].disabled = working !== null || !chosen.size || (key === 'remove-from-album' && !inAlbum)
    })
  }

  // What's under the tick can't be opened meanwhile, by a finger, a keyboard or VoiceOver.
  function cover(tile, covered) {
    tile.media.inert = tile.controls.inert = covered
  }

  function mark(id, tile) {
    const picked = chosen.has(id)
    tile.pick.setAttribute('aria-pressed', String(picked))
    tile.entry.classList.toggle('photo-picked', picked)
  }

  // Fits the ticks to the photos in the list. Somebody else may have taken some away.
  function render() {
    if (!on) return
    const photos = new Map(listed().map(photo => [photo.id, photo]))
    for (const id of chosen) if (!photos.has(id)) chosen.delete(id)
    for (const [id, tile] of tiles) {
      if (!photos.has(id)) {
        tile.pick?.remove()
        tile.pick = null
        tile.entry.classList.toggle('photo-picked', false)
        continue
      }
      if (!tile.pick) {
        tile.pick = button('', event => pick(id, event), 'photo-pick')
        tile.pick.dataset.control = 'pick:' + id
        const check = node('span', '', 'photo-pick-check')
        check.setAttribute('aria-hidden', 'true')
        tile.pick.append(check)
        tile.entry.append(tile.pick)
      }
      cover(tile, true)
      if (tile.pick.dataset.label !== tile.label) {
        tile.pick.dataset.label = tile.label
        tile.pick.setAttribute('aria-label', tile.label[0].toUpperCase() + tile.label.slice(1))
      }
      mark(id, tile)
    }
    const text = working || (chosen.size ? chosen.size.toLocaleString('en') + ' selected' : 'Tap photos to select them')
    if (count.textContent !== text) count.textContent = text
    all.textContent = photos.size > 0 && chosen.size === photos.size ? 'Select none' : 'Select all'
    all.disabled = cancel.disabled = working !== null
    all.disabled ||= !photos.size
    renderActions()
  }

  function pick(id, event) {
    if (skipClick || working !== null) return
    const ids = listed().map(photo => photo.id)
    if (event?.shiftKey && ids.includes(anchor)) range(ids, anchor, id, chosen.has(anchor), new Set(chosen))
    else if (chosen.has(id)) chosen.delete(id)
    else chosen.add(id)
    if (!event?.shiftKey) anchor = id
    render()
  }

  function range(ids, from, to, picked, before) {
    const [first, last] = [ids.indexOf(from), ids.indexOf(to)].sort((a, b) => a - b)
    chosen.clear()
    for (const id of before) chosen.add(id)
    for (const id of ids.slice(first, last + 1)) {
      if (picked) chosen.add(id)
      else chosen.delete(id)
    }
  }

  function begin() {
    if (on) return
    on = true
    chosen.clear()
    anchor = null
    grid.classList.toggle('photo-selecting', true)
    bar.hidden = false
    render()
    onChange()
    cancel.focus({ preventScroll: true })
  }

  function stop() {
    if (!on || working !== null) return
    on = false
    endDrag()
    chosen.clear()
    grid.classList.toggle('photo-selecting', false)
    bar.hidden = true
    for (const tile of tiles.values()) {
      tile.pick?.remove()
      tile.pick = null
      cover(tile, false)
      tile.entry.classList.toggle('photo-picked', false)
    }
    onChange()
  }

  // Dragging sideways chooses. Up and down stays scrolling, until the drag has begun.
  function tileAt(x, y) {
    const entry = document.elementFromPoint(x, y)?.closest('.photo-tile')
    const id = entry?.dataset.photo
    return id && tiles.get(id)?.pick ? id : null
  }

  function dragTo(x, y) {
    const id = tileAt(x, y)
    if (!id || id === drag.at || !drag.ids.includes(id)) return // It may have come after the drag began.
    drag.at = id
    range(drag.ids, drag.from, id, drag.picked, drag.before)
    render()
  }

  function scrollAtEdge() {
    if (!drag?.active) return
    const bottom = window.innerHeight - bar.offsetHeight
    const past = drag.y < EDGE ? drag.y - EDGE : drag.y > bottom - EDGE ? drag.y - (bottom - EDGE) : 0
    if (past) {
      window.scrollBy(0, Math.max(-14, Math.min(14, past / 4)))
      dragTo(drag.x, Math.max(1, Math.min(drag.y, bottom - 8)))
    }
    drag.frame = requestAnimationFrame(scrollAtEdge)
  }

  function endDrag() {
    if (!drag) return
    if (drag.active) {
      cancelAnimationFrame(drag.frame)
      anchor = drag.at
      skipClick = true // Letting go is not a tap.
      setTimeout(() => { skipClick = false }, 0)
    }
    drag = null
  }

  grid.addEventListener('pointerdown', event => {
    if (!on || working !== null || event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return
    const from = tileAt(event.clientX, event.clientY)
    if (!from || event.shiftKey) return
    skipClick = false
    drag = {
      from, at: from, pointer: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      picked: !chosen.has(from), before: new Set(chosen), ids: listed().map(({ id }) => id), active: false
    }
  })
  function moved(event) {
    if (!drag || event.pointerId !== drag.pointer) return
    drag.x = event.clientX
    drag.y = event.clientY
    if (!drag.active) {
      const [across, along] = [Math.abs(drag.x - drag.startX), Math.abs(drag.y - drag.startY)]
      if (Math.max(across, along) < DRAG_STARTS || (event.pointerType !== 'mouse' && along > across)) return
      drag.active = true
      range(drag.ids, drag.from, drag.from, drag.picked, drag.before)
      render()
      drag.frame = requestAnimationFrame(scrollAtEdge)
    }
    dragTo(drag.x, drag.y)
  }
  function released(event) {
    if (event.pointerId === drag?.pointer) endDrag()
  }
  function escape(event) {
    if (on && event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog').open) stop()
  }
  const listeners = [['pointermove', moved], ['pointerup', released], ['pointercancel', released], ['keydown', escape]]
  for (const [name, listener] of listeners) document.addEventListener(name, listener)

  return {
    bar, begin, render, stop,
    isOn: () => on,
    // While a change is on its way the bar says so, and nothing else can be tapped.
    setWorking(text) {
      working = text
      render()
    },
    finish() {
      working = null
      stop()
    },
    remove() {
      endDrag()
      for (const [name, listener] of listeners) document.removeEventListener(name, listener)
    }
  }
}
