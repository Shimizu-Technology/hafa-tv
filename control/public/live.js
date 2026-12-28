import { icon } from './parts.js'
import { photoImagePath } from './photo-changes.js'

// Where the live picture gets its news. The frame asks this address again and again while the picture shows (`pulse`
// in control.js), and keeps what `hear` makes of the answer for all screens.
export const liveNews = {
  path: '/api/now',
  hear: ({ tv: _tv, ...answer }, far) => ({ now: { ...answer, heard: performance.now(), holds: far ? NEWS_IS_NEW_FAR_MS : NEWS_IS_NEW_MS } })
}

const REPORT_IS_NEW_MS = 15_000 // The TV tells which photo it shows with every photo, or every few seconds.
const TOLD_IS_NEW_MS = 6_000
const NEWS_IS_NEW_MS = 8_000
const NEWS_IS_NEW_FAR_MS = 15_000 // Over Tailscale the frame asks only every 6 seconds, and an answer may take 5.
const LIVE_FADE_MS = 240
const LIVE_RETRY_MS = 5_000

export const TV_WAIT_MS = 1_500 // Until then a card says nothing instead of guessing what the TV itself says.

export const CANT_SEE_TV = 'Can’t see the TV right now'
const COMES_BACK = 'It shows here again by itself.'

export function whatPlays(plays) {
  if (!plays) return ''
  if (plays.mode !== 'albums') return 'All photos'
  const names = plays.albums ?? []
  return names.length > 2 ? names.length + ' albums' : names.join(' and ') || 'Chosen albums'
}

export const howFast = seconds => seconds === 60 ? 'every minute' : 'every ' + seconds + ' seconds'

function agoText(ms) {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'a moment ago'
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : minutes + ' minutes ago'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? 'an hour ago' : hours + ' hours ago'
  const days = Math.floor(hours / 24)
  return days === 1 ? 'yesterday' : days + ' days ago'
}

// What the page may say about the TV. The TV's own report (`now`) names photos and gets old. Whoever may control the TV
// also hears what the TV itself says (`tv`), and for everybody else the server says whether that's the photos
// (`now.showing`). "On the TV now" takes both: a new report, and a TV that says so.
// `expectsTv` waits until the TV itself was heard once.
//   kind   'waiting' nothing is known yet · 'photo' on the TV now · 'seen' the last one it told us · 'other' an app, a
//          game or a TV that's off · 'none' nothing plays · 'gone' nobody answers
//   next   the photo that comes after this one, or null while that isn't known. Without it there's no place for one
export function liveState({ now, failed, tv }, { expectsTv = false } = {}) {
  const time = performance.now()
  const said = tv && !tv.checking && time - tv.at < (tv.holds ?? TOLD_IS_NEW_MS) ? tv : null
  const told = said?.title ? { kind: said.down ? 'gone' : 'other', title: said.title, line: said.line } : null
  const photos = now?.photos ?? []
  const heard = now ? time - now.heard : Infinity
  const isHeard = heard < (now?.holds ?? NEWS_IS_NEW_MS)
  const age = now && now.age !== null ? now.age + heard : Infinity
  // Whether the TV's report was new is about when the page heard it. That grows old only when asking doesn't work.
  const isNew = failed ? age < REPORT_IS_NEW_MS && isHeard : now?.age < REPORT_IS_NEW_MS && isHeard
  const showing = now?.showing === undefined ? true : now.showing // An older server doesn't say. Null: nobody can tell.
  const photosAreOn = said ? said.on === 'hafaTV' : showing
  if (failed && failed.status === undefined) return { kind: 'gone', title: CANT_SEE_TV, photos, line: failed.reason ?? COMES_BACK }
  if (told && said.sure) return { ...told, photos }
  if (expectsTv && (!tv || tv.checking) && !failed) return { kind: 'waiting', photos: [], next: null }
  if (photos.length && now.age !== null && isNew && photosAreOn) {
    return { kind: 'photo', title: 'Family photos', line: whatPlays(now.plays) + ', ' + howFast(now.seconds), photos, ...(now.plays.count > 1 && { next: now.next ?? null }) }
  }
  if (failed) {
    const outdated = failed.status === 404 // Hafa TV was put back to a version that doesn't know this address.
    return {
      kind: 'gone', title: CANT_SEE_TV, outdated, photos,
      line: outdated ? 'Hafa TV changed. Reload the page.' : COMES_BACK
    }
  }
  if (told) return { ...told, photos }
  if (!now) return { kind: 'waiting', photos: [], next: null }
  // Nobody asked for a while, such as from another screen. The answer is on its way.
  if (!isHeard) return { kind: 'waiting', title: 'Family photos', line: 'Looking at the TV…', photos, ...(now.plays.count > 1 && { next: null }) }
  if (!said && showing === null) return { kind: 'gone', title: CANT_SEE_TV, photos, line: COMES_BACK }
  if (!now.plays.count) return { kind: 'none', title: 'No photos are playing', line: 'The TV shows a plain background.', photos: [] }
  if (photos.length) return { kind: 'seen', title: 'Family photos', line: 'This was on last. Something else may be on now.', badge: 'Seen ' + agoText(age), photos }
  if (said?.on === 'hafaTV') return { kind: 'waiting', title: 'Family photos', line: 'The photo shows here in a moment.', photos: [], ...(now.plays.count > 1 && { next: null }) }
  return { kind: 'gone', title: 'No photo from the TV yet', line: 'It shows here when Hafa TV is on.', photos: [] }
}

// One photo in its place, all of it: nothing is cut off, and what's left beside it is the same photo out of focus. The old
// one stays until the whole new one is here, so it never flashes. `shown()` is what's really there to see.
function photoPlace({ node, alt, small, over, onShown }) {
  const element = node('div', '', 'live-picture')
  const empty = node('span', '', 'live-empty')
  empty.append(icon('tv'))
  element.append(empty, ...over)
  let wanted = ''
  let layer = null
  let coming = null
  let shown = null
  let failedAt = 0

  function draw(photo) {
    const path = photo ? photoImagePath(photo, small() ? 'thumb' : 'full') : ''
    if (path === wanted) {
      if (layer && !coming) shown = photo // The same photo, perhaps hidden meanwhile.
      if (layer || coming || !path || performance.now() - failedAt < LIVE_RETRY_MS) return
    }
    wanted = path
    coming?.remove()
    coming = null
    if (!photo) {
      layer?.remove()
      layer = shown = null
      return
    }
    const next = coming = node('div', '', 'live-layer')
    function settle(failed) {
      if (coming !== next) return
      coming = null
      const before = layer
      shown = failed ? null : photo
      layer = failed ? null : next
      if (failed) {
        failedAt = performance.now()
        next.remove()
        before?.remove()
      } else {
        next.classList.add('is-here')
        if (before) setTimeout(() => before.remove(), LIVE_FADE_MS)
      }
      onShown?.()
    }
    const behind = node('div', '', 'live-behind')
    behind.style.backgroundImage = 'url("' + photoImagePath(photo, 'thumb') + '")'
    const image = node('img')
    image.alt = alt
    image.addEventListener('load', () => settle(false))
    image.addEventListener('error', () => settle(true))
    image.src = path
    next.append(behind, image)
    empty.after(next)
  }
  return { element, draw, shown: () => shown }
}

// The picture of the TV: the photo that's on (`element`), what's said about it (`badge`), and small the one that comes next
// (`next`). The screen puts each in its place. Their room is there from the start, so nothing moves when the answer comes.
// Nothing is ever said on a face.
// `thumb()` says whether the small file is enough, such as over mobile data. `over` and `overNext` lie on the two pictures.
// `shown()` is what the picture really shows: a new photo counts once it has come.
export function liveCard({ node, thumb = () => false, over = [], overNext = [], onShown }) {
  const element = node('figure', '', 'live')
  const badge = node('span', '', 'live-badge')
  const now = photoPlace({ node, alt: 'The photo from the TV', small: thumb, over, onShown })
  const next = photoPlace({ node, alt: 'The photo that comes next', small: () => true, over: overNext, onShown })
  const nowPart = node('div', '', 'live-now')
  nowPart.append(now.element)
  const nextPart = node('div', '', 'live-next')
  nextPart.append(node('span', 'Next', 'live-next-word'), next.element)
  element.append(nowPart)

  const write = (item, text) => { if (item.textContent !== text) item.textContent = text }

  return {
    element, badge, next: nextPart,
    shown: () => now.shown() ? [now.shown()] : [],
    shownNext: () => next.shown(),
    // What the frame knows, or what a screen made of that with liveState().
    update(known) {
      const state = known.kind ? known : liveState(known)
      element.dataset.state = badge.dataset.state = state.kind
      element.setAttribute('aria-busy', String(state.kind === 'waiting'))
      now.draw(state.photos[0] ?? null)
      nextPart.hidden = state.next === undefined
      next.draw(state.next?.state === 'shown' ? state.next : null)
      write(badge, state.kind === 'photo' ? 'On the TV now' : state.badge ?? '')
    }
  }
}
