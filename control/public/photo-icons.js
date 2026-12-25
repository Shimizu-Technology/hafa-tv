import { ICONS } from './parts.js'

// The strokes only photos need, on top of the shared ones in parts.js.
const PHOTO_ICONS = {
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  date: ICONS.calendar,
  hide: ICONS.hidden, // The slashed eye takes a photo off the TV, the open one shows it there again.
  show: ICONS.eye,
  restore: 'M4 9h10a6 6 0 0 1 0 12H9M4 9l4-4M4 9l4 4',
  album: 'M6 7.5h12a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V10A2.5 2.5 0 0 1 6 7.5zM6 4.5h12M12 10.5v6M9 13.5h6',
  leave: 'M6 7.5h12a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V10A2.5 2.5 0 0 1 6 7.5zM6 4.5h12M9 13.5h6',
  left: 'M4 5v5h5M4.5 10a8 8 0 1 1-.3 5',
  right: 'M20 5v5h-5M19.5 10a8 8 0 1 0 .3 5',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  send: 'M12 20V8.5M7.5 13 12 8.5l4.5 4.5M5 4.5h14',
  rename: 'M4 20l.8-4L16 4.8a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8 19.2zM14 6.8l3.2 3.2',
  skip: 'M6 6l12 12M18 6 6 18',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  missing: 'M6.5 4.5h11a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3zM12 8.5v4M12 15.5h.01',
  tv: 'M5.5 4h13A2.5 2.5 0 0 1 21 6.5V14a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 14V6.5A2.5 2.5 0 0 1 5.5 4zM8 20.5h8'
}

export function photoIcon(name) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('class', 'photo-icon')
  icon.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', PHOTO_ICONS[name])
  icon.append(line)
  return icon
}
