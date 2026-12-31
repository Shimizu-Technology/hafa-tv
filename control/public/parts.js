// The parts every screen is built from. How they look is in base.css. README.md lists them.

// --- Plain elements ---

export function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}

export function box(...children) {
  const element = node('div', '', 'stack')
  element.append(...children)
  return element
}

// A card.
export function panel(...children) {
  const element = node('section', '', 'panel stack')
  element.append(...children)
  return element
}

export function button(text, action, className) {
  const element = node('button', text, className)
  element.type = 'button'
  element.addEventListener('click', action)
  return element
}

// --- icon(name): one of our own strokes, as big as the words around it ask for (CSS: .icon) ---

export const ICONS = {
  photos: 'M6.5 4.5h11a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3zM9 8.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2zM4 17l4.8-4.2 3.7 3.2 3-2.6 4.5 3.9',
  remote: 'M11 2.5h2a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4v-11a4 4 0 0 1 4-4zM12 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM10.5 14.5h.01M13.5 14.5h.01M10.5 17.5h.01M13.5 17.5h.01',
  games: 'M7.5 7h9a5 5 0 0 1 4.9 4l.9 4.6a2.5 2.5 0 0 1-4.4 2L16 15.5H8l-1.9 2.1a2.5 2.5 0 0 1-4.4-2L2.6 11a5 5 0 0 1 4.9-4zM8 9.5v3M6.5 11h3M15.5 10h.01M17.5 12h.01',
  people: 'M9 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
  quieter: 'M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 12h5',
  louder: 'M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16 12h5M18.5 9.5v5',
  camera: 'M5.5 7h7A2.5 2.5 0 0 1 15 9.5v5a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 3 14.5v-5A2.5 2.5 0 0 1 5.5 7zM15 11l6-3.5v9L15 13z',
  phone: 'M9.5 2.5h5A2.5 2.5 0 0 1 17 5v14a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 19V5a2.5 2.5 0 0 1 2.5-2.5zM11 18.5h2',
  tv: 'M5.5 4h13A2.5 2.5 0 0 1 21 6.5V14a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 14V6.5A2.5 2.5 0 0 1 5.5 4zM8 20.5h8',
  camera: 'M5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5zM12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z',
  album: 'M6 7.5h12a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V10A2.5 2.5 0 0 1 6 7.5zM6 4.5h12',
  apps: 'M5.8 4h2.9a1.8 1.8 0 0 1 1.8 1.8v2.9a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 8.7V5.8A1.8 1.8 0 0 1 5.8 4zM15.3 4h2.9A1.8 1.8 0 0 1 20 5.8v2.9a1.8 1.8 0 0 1-1.8 1.8h-2.9a1.8 1.8 0 0 1-1.8-1.8V5.8A1.8 1.8 0 0 1 15.3 4zM5.8 13.5h2.9a1.8 1.8 0 0 1 1.8 1.8v2.9A1.8 1.8 0 0 1 8.7 20H5.8A1.8 1.8 0 0 1 4 18.2v-2.9a1.8 1.8 0 0 1 1.8-1.8zM15.3 13.5h2.9a1.8 1.8 0 0 1 1.8 1.8v2.9a1.8 1.8 0 0 1-1.8 1.8h-2.9a1.8 1.8 0 0 1-1.8-1.8v-2.9a1.8 1.8 0 0 1 1.8-1.8z',
  message: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  power: 'M12 3.5V12M7 6.3a8 8 0 1 0 10 0',
  menu: 'M4 5h7v6H4zM13 5h7v6h-7zM4 13h7v6H4zM13 13h7v6h-7z',
  input: 'M10 4h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-8M3 12h11M10.5 8.5 14 12l-3.5 3.5',
  mute: 'M4 9.5h3.5L12 6v12l-4.5-3.5H4zM16.5 10l4 4M20.5 10l-4 4',
  back: 'M9 7 4.5 11.5 9 16M5 11.5h9.5a5 5 0 0 1 0 10H12',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  left: 'M15 5.5 8.5 12l6.5 6.5',
  right: 'm9 5.5 6.5 6.5L9 18.5',
  up: 'm5.5 15 6.5-6.5 6.5 6.5',
  down: 'm5.5 9 6.5 6.5L18.5 9',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z',
  hidden: 'M4 4l16 16M9.5 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.3 7.5A15.5 15.5 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9M10 10a2.8 2.8 0 0 0 4 4',
  calendar: 'M6.5 5.5h11a2.5 2.5 0 0 1 2.5 2.5v9.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5V8a2.5 2.5 0 0 1 2.5-2.5zM4 10.5h16M8.5 3.5v4M15.5 3.5v4',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7v5l3.5 2',
  settings: 'M16 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4 7h9.5M18.5 7H20M4 17h1.5M10.5 17H20',
  theme: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9',
  search: 'M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM16 16l4.5 4.5',
  filter: 'M4 7h16M7 12h10M10 17h4',
  away: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5M12 8h.01',
  alert: 'M12 4 2.8 19.5h18.4zM12 10v4.5M12 17h.01'
}

export function icon(name) {
  const drawing = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  drawing.setAttribute('viewBox', '0 0 24 24')
  drawing.setAttribute('class', 'icon')
  drawing.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', ICONS[name])
  drawing.append(line)
  return drawing
}

// --- Small parts ---

// Two to four choices side by side. An item is { key, label, href } or, without an address, onPick(key) is called.
// update({ key: count }, current) sets the numbers and which one is on. A choice with `null` as its number is gone.
export function segments(label, items, { onPick } = {}) {
  const leads = items.some(item => item.href)
  const element = node(leads ? 'nav' : 'div', '', 'segments')
  element.setAttribute('aria-label', label)
  if (!leads) element.setAttribute('role', 'group')
  const parts = new Map(items.map(item => {
    const control = item.href ? node('a') : button('', () => onPick(item.key))
    if (item.href) control.href = item.href
    else control.dataset.control = 'segment:' + item.key
    const count = node('span', '', 'count')
    count.hidden = true
    control.append(node('span', item.label), count)
    element.append(control)
    return [item.key, { control, count, href: item.href }]
  }))
  return {
    element,
    update(counts, current) {
      for (const [key, { control, count, href }] of parts) {
        control.hidden = counts[key] === null
        count.hidden = !counts[key]
        count.textContent = counts[key] ? String(counts[key]) : ''
        if (!href) control.setAttribute('aria-pressed', String(key === current))
        else if (key === current) control.setAttribute('aria-current', 'page')
        else control.removeAttribute('aria-current')
      }
    }
  }
}

// One line in a card: picture, words, a smaller line, what it's set to, and an arrow when it leads somewhere.
// `picture` can also be an element, such as somebody's initial or a photo.
export function listRow({ picture, title, details, value, href, onTap, danger = false, arrow = Boolean(href || onTap) }) {
  const element = href ? node('a') : onTap ? button('', onTap) : node('div')
  if (href) element.href = href
  element.className = 'list-row' + (danger ? ' danger' : '')
  if (picture) {
    const slot = node('span', '', 'list-row-picture')
    slot.append(typeof picture === 'string' ? icon(picture) : picture)
    element.append(slot)
  }
  const words = node('span', '', 'list-row-words')
  words.append(node('strong', title))
  if (details) words.append(node('span', details, 'details'))
  element.append(words)
  if (value) element.append(node('span', value, 'list-row-value'))
  if (arrow) {
    const end = icon('right')
    end.setAttribute('class', 'icon list-row-arrow')
    element.append(end)
  }
  return element
}

// A card of listRow()s.
export function listCard(...rows) {
  const element = node('div', '', 'list-card')
  element.append(...rows)
  return element
}

// A line with a switch. onSwitch(on) is called with what was asked for. The switch moves when update(on) says so,
// so it never shows something the server hasn't agreed to. update(null, busy) is for when nobody knows yet: it says
// neither on nor off. While it's busy a tap does nothing, and otherwise onSwitch(null) can ask again.
export function switchRow({ picture, title, details, onSwitch }) {
  let on = false
  let waits = false
  const element = listRow({ picture, title, details, onTap: () => { if (!waits) onSwitch(on === null ? null : !on) }, arrow: false })
  element.append(node('span', '', 'switch'))
  function update(next, busy = false) {
    on = next
    waits = on === null && busy
    for (const [name, value] of [['role', on !== null && 'switch'], ['aria-checked', on !== null && String(on)], ['aria-disabled', waits && 'true']]) {
      if (value) element.setAttribute(name, value)
      else element.removeAttribute(name)
    }
    element.setAttribute('aria-busy', String(busy))
  }
  update(false)
  return { element, update }
}

// Nothing here yet: a picture, a line, and what to do about it.
export function emptyState(name, title, text, ...actions) {
  const element = node('div', '', 'empty-state')
  element.append(icon(name), node('strong', title))
  if (text) element.append(node('p', text))
  element.append(...actions)
  return element
}

// The way to this phone, People and Settings, in the title row of TV and Play. A laptop has it in the bar.
export function meButton(viewer, onTap) {
  const me = button('', event => onTap(event.currentTarget), 'home-me')
  me.dataset.control = 'this-phone'
  me.setAttribute('aria-label', 'This phone' + (viewer.role === 'owner' ? ', people and settings' : ''))
  me.append(initial(viewer.name ?? 'Me'))
  return me
}

// Somebody's round initial. The colour comes from the name, so it stays the same everywhere.
export function initial(name) {
  const letters = [...name.trim()]
  const element = node('span', (letters[0] ?? '?').toUpperCase(), 'initial')
  element.dataset.tint = String(letters.reduce((sum, letter) => sum + letter.codePointAt(0), 0) % 6)
  return element
}

// --- One place for messages ---

// The toast above the tabs. Whatever is said last is what shows. `host` is a live region, so it's read out too.
// show({ text, tone, picture, action, stays, onClose }) gives { close, element }. close() only closes that one.
//   text    words, or a list of words and { name }, for a name somebody else wrote (its direction stays its own)
//   tone    'info', 'good' or 'bad'
//   picture the address of a small picture instead of the sign, when it's about one photo
//   action  { label, onClick }, one button such as Undo
//   stays   until close() or a tap. Otherwise it goes by itself, later when there's more to read.
//   quiet   only read out, not shown
// A tap on it closes it. It never pushes the page, and for a moment after it's gone a tap there does nothing,
// so the second tap of a double tap can't land on what it covered.
const TOAST_SHADE_MS = 600
const TOAST_ICONS = { info: 'info', good: 'check', bad: 'alert' }

//   place()   where it goes now: the page, or a place in the sheet that's open
export function toaster({ host, place: whereNow }) {
  const shade = node('div', '', 'toast-shade')
  shade.hidden = true
  host.after(shade)
  let current = null
  let timer
  let shadeTimer

  function clear(tapped = false) {
    const closed = current
    clearTimeout(timer)
    current = null
    if (host.textContent && !closed?.quiet) leaveShade()
    host.replaceChildren()
    host.textContent = ''
    closed?.onClose?.(tapped)
  }

  function leaveShade() {
    const place = host.getBoundingClientRect?.()
    if (!place?.width) return
    Object.assign(shade.style, { left: place.left + 'px', top: place.top + 'px', width: place.width + 'px', height: place.height + 'px' })
    host.after(shade)
    shade.hidden = false
    clearTimeout(shadeTimer)
    shadeTimer = setTimeout(() => { shade.hidden = true }, TOAST_SHADE_MS)
  }

  function show({ text, tone = 'info', picture: src, action, stays = false, quiet = false, onClose }) {
    clear()
    const parts = [text].flat()
    const length = parts.map(part => part.name ?? part).join('').length
    const message = current = { onClose, quiet }
    place()
    host.classList.toggle('sr-only', quiet)
    if (quiet) host.textContent = text
    else {
      host.dataset.tone = tone
      const words = node('span', '', 'toast-words')
      if (parts.length === 1 && !parts[0].name) words.textContent = parts[0]
      else words.append(...parts.map(part => part.name === undefined ? node('span', part) : node('bdi', part.name)))
      const picture = node('span', '', 'toast-picture')
      const sign = icon(TOAST_ICONS[tone])
      if (src) { // Which photo it's about.
        const photo = node('img')
        photo.alt = ''
        photo.addEventListener('error', () => picture.replaceChildren(sign))
        photo.src = src
        picture.append(photo)
      } else picture.append(sign)
      host.replaceChildren(picture, words)
      if (action) {
        host.append(button(action.label, event => {
          event.stopPropagation?.() // The tap is for the button, not for closing.
          action.onClick(event.currentTarget)
        }, 'toast-action'))
      }
    }
    if (!stays) timer = setTimeout(() => { if (current === message) clear() }, Math.max(action ? 10_000 : 4000, length * 90))
    return { element: host, close: () => { if (current === message) clear() } }
  }

  // Behind an open dialog nobody could hear it or tap it, so there it goes into the dialog.
  function place() {
    const parent = whereNow()
    if (host.parentElement !== parent) parent.append(host)
  }

  host.addEventListener('click', () => { if (current && !current.quiet) clear(true) })

  return { show, clear, place, isShowing: () => Boolean(current && !current.quiet) }
}

// --- One sheet ---

// Everything that opens over the page is in the one <dialog>: a sheet from the bottom on phones, in the middle on
// laptops. It has a close button, and Escape and a tap beside it close it as well. While something is being sent
// (setBusy) nothing closes it.
//   open(opener, content, { focus, discard })   content starts with its <h2 id="dialog-title">. `discard` is called
//                                               when somebody leaves without choosing.
//   close(content)   closes it if that's still what's open, and gives the focus back to the opener
//   returnFocus(key) is asked for a place when the opener is gone. onChange() hears of every opening and closing.
const SHEET_SETTLE_MS = 400 // The second tap of the double tap that opened it lands beside it.

export function sheets({ dialog, returnFocus, onChange }) {
  let opener = null
  let openerKey = null
  let busy = false
  let about = {} // The options of the sheet that's open.
  let touched = false
  let openedAt = 0
  let downBeside = false

  const x = button('', dismiss, 'sheet-close')
  x.setAttribute('aria-label', 'Close')
  x.append(icon('close'))

  function setOpener(next) {
    if (dialog.open && next && dialog.contains(next)) return // One question leads to another: still the same way back.
    opener = next
    openerKey = next?.dataset?.control ?? null
  }

  function show(content, options = {}) {
    busy = false
    touched = false
    about = options
    dialog.replaceChildren(content, x)
    if (!dialog.open) {
      openedAt = performance.now()
      dialog.showModal()
    }
    onChange()
    options.focus?.()
  }

  function open(next, content, options) {
    setOpener(next)
    show(content, options)
  }

  // Shuts it without choosing where the focus goes, for when the page under it goes too.
  function drop() {
    if (!dialog.open) return
    busy = false
    dialog.close()
    onChange()
  }

  // The page under it changes. Nobody chose anything.
  function leave() {
    if (dialog.open && !busy) about.discard?.()
    drop()
  }

  // Somebody may do more here now, or less. A sheet whose right (`needs`) is gone closes. One that doesn't say which
  // right it takes closes as soon as anything was taken away, so nobody has to think of it. One that's about the
  // person themselves draws itself again (`accessChanged`).
  function followAccess(may, lost) {
    if (!dialog.open) return
    if (about.accessChanged) return about.accessChanged()
    if (about.needs ? may(about.needs) : !lost) return
    if (!busy) about.discard?.()
    close()
  }

  function close(content) {
    if (!dialog.open || (content && dialog.firstChild !== content)) return
    drop()
    if (opener?.isConnected && !opener.disabled && isVisible(opener)) opener.focus({ preventScroll: true })
    else returnFocus(openerKey ?? opener?.dataset?.control ?? null)
  }

  function dismiss() {
    if (busy) return
    about.discard?.()
    close()
  }

  function blockBusyEscape(event) {
    if (dialog.open && busy && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation?.()
    }
  }

  dialog.addEventListener('keydown', blockBusyEscape)
  document.addEventListener('keydown', blockBusyEscape, true)
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    dismiss()
  })
  dialog.addEventListener('close', onChange)
  dialog.addEventListener('input', () => { touched = true })
  // A tap beside the sheet closes it, but not with something typed in it.
  dialog.addEventListener('pointerdown', event => { downBeside = event.target === dialog && beside(event) })
  dialog.addEventListener('click', event => {
    if (event.target !== dialog || !downBeside || touched || !beside(event) || performance.now() - openedAt < SHEET_SETTLE_MS) return
    dismiss()
  })
  function beside({ clientX, clientY }) {
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    return clientX < left || clientX > right || clientY < top || clientY > bottom
  }

  return {
    open, close, drop, leave, dismiss, followAccess,
    setBusy(next, content) { if (!content || dialog.firstChild === content) busy = next }
  }
}

export function isVisible(element) {
  for (let cur = element; cur; cur = cur.parentElement) if (cur.hidden) return false
  return true
}
