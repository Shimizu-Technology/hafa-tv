import { screenByTap } from './tap-guard.js'
import { albumsScreen } from './albums.js'
import { albumsLookScreen } from './albums-look.js'
import { awayScreens } from './away.js'
import { checkScreen } from './check-page.js'
import { entryScreens } from './entry.js'
import { farEvening } from './far-evening.js'
import { gamesScreen, joinScreen } from './games-page.js'
import { liveNews } from './live.js'
import { box, button, icon, initial, isVisible, listCard, listRow, node, panel, segments, sheets, toaster } from './parts.js'
import { peopleScreen } from './people-page.js'
import { accessChange, mayDo } from './people.js'
import { formatAlbumNameList } from './photo-list.js'
import { photosScreen } from './photos-page.js'
import { playedScreen } from './played-page.js'
import { accessLine, can, earlierTv, readAccessLine, rightNames } from './rights.js'
import { keepScreenHeight } from './screen-height.js'
import { settingsScreen } from './settings-page.js'
import { signBack } from './sign-back.js'
import { tvAnswerForPicture } from './tv-now.js'
import { tvScreen } from './tv-page.js'
import { pageUpdates } from './updates.js'

// The frame around every screen: who is signed in and what they may do, the tabs, talking to the server,
// the sheet, the toast, and the guard against double taps. README.md says how a screen fits in.

const main = document.querySelector('main')
const nav = document.querySelector('nav')
const dialog = document.querySelector('dialog')
const draftPrefix = 'hafa-control:'
history.scrollRestoration = 'manual' // Every screen keeps its own place.
keepScreenHeight() // Before any screen is made.
let viewer
let changesTrying = 0
let screenGeneration = 0
let following = false // Whether a page is up that can follow a change of rights.
let blocked = false // Whether that page only says it isn't allowed.
let signedIn = false // What the last answer said about this device.
let asked = 0 // Requests so far, so that
let answered = 0 // an answer that was overtaken by a later one doesn't bring back old rights.
let cameFar = false // The last answer came over Tailscale. A phone can change its way at any time.

// Every address, the tab it's under, and what it needs. A screen without the right for it says who can turn it on, and a
// `quietly` one leads to TV. So does every address that isn't here, such as /tv, which was Remote.
// `by` is a right that makes it another screen.
const places = {
  '/': { make: tvScreen },
  '/photos': { make: photosScreen },
  '/played': { make: playedScreen, tab: '/photos' },
  '/check': { make: checkScreen, tab: '/photos', need: 'photos', title: 'To check', right: 'photos' },
  '/albums': { make: options => can(viewer, 'photos') ? albumsScreen(options) : albumsLookScreen(options), tab: '/photos', by: 'photos' },
  '/games': { make: options => can(viewer, 'games') ? gamesScreen(options) : joinScreen(options), need: 'member', by: 'games' },
  '/devices': { make: peopleScreen, tab: '/', need: 'owner', quietly: true }, // These two are behind the initial.
  '/settings': { make: settingsScreen, tab: '/', need: 'tv', quietly: true }
}
const tabs = [
  { path: '/', name: 'TV', picture: 'tv' },
  { path: '/photos', name: 'Photos', picture: 'photos' },
  { path: '/games', name: 'Play', picture: 'games' }
]
const allowed = path => !places[path]?.need || can(viewer, places[path].need)

const problem = {
  'invalid-name': 'Enter a device name with up to 64 characters.',
  'invalid-invite': 'This invite link doesn’t work. Ask for a new link.',
  expired: 'This invite expired. Ask for a new link.',
  used: 'Someone already used this invite. Ask for a new link for this device.',
  cancelled: 'This invite was cancelled. Ask for a new link.',
  declined: 'This request was declined. Ask for a new invite if you still need access.',
  removed: 'This device’s access ended. Ask somebody who can manage for a new invite.',
  'last-owner': 'This is the only one who can manage. Let somebody else manage first.',
  'only-owner-here': 'This is the only phone or computer that can manage. If it switched, nobody could manage people any more. Let somebody else manage first.',
  'code-mismatch': 'The codes don’t match. Check the code on the other device.',
  'already-approved': 'This device already has access.',
  'join-unavailable': 'This request has changed. The list shows who is waiting now.',
  'device-unavailable': 'This device was already removed. The list is up to date.',
  'invite-unavailable': 'This invite is gone. The list is up to date.',
  'already-waiting': 'This device is already waiting for approval. Reload to see its code.',
  'fresh-cookie-required': 'Open a new invite to ask to join again.',
  'cookie-required': 'Allow cookies for Hafa TV and try again.',
  'invite-full': 'This invite has too many requests. Ask for a new link.',
  'slow-down': 'Wait a minute and try again.',
  'access-denied': 'Access changed. Reload the page to continue.',
  'link-finished': 'This link was already used or is more than 2 minutes old.',
  'away-off': 'Hafa TV isn’t connected to Tailscale right now, so the away page can’t open. Try again later.',
  'photo-checking': 'Still updating the TV from an earlier change. Try again in a moment.',
  'converter-unavailable': 'Photos can’t be turned right now.',
  'invalid-album-name': 'Enter a name with 1 to 40 characters.',
  'album-name-taken': 'An album with that name already exists.',
  'too-many-albums': 'You can have up to 50 albums. Remove one before creating another.',
  'not-found': 'That’s no longer there.',
  'page-outdated': 'Hafa TV changed while this page was open. Reload the page and try again.',
  // No answer came. Every page shows these two through error.reason.
  get offline() { return away.noAnswer('offline') },
  get unreachable() { return away.noAnswer('unreachable') },
  'invalid-taken': 'Hafa TV can’t use that date. Choose another one.',
  'try-again': 'Something went wrong on Hafa TV. Try again.'
}

const away = awayScreens({
  node, box, panel, button, api, run, status, showDialog, showEntry: (...parts) => entry.show(...parts),
  newNumber: () => changeNumber(), reload: () => void load(),
  place: () => viewer?.place, address: () => viewer?.address, unsent: unsentPhotos,
  remember: key => { try { localStorage.setItem(draftPrefix + key, '1') } catch { /* The hint just shows again. */ } },
  recall: key => { try { return localStorage.getItem(draftPrefix + key) !== null } catch { return false } }
})

function status() {
  const line = node('p', '', 'inline-error')
  line.role = 'status'
  line.hidden = true
  return line
}

function setStatus(line, error) {
  line.hidden = !error
  line.classList.toggle('inline-error', true)
  line.textContent = error ? (problem[error.message] ?? problem['try-again']) : ''
}

// --- What's said ---

// Behind an open dialog nobody would see or hear it, so there it goes into the dialog: all of it in one column, so nothing
// lies on top of something else.
const sheetSays = node('div', '', 'sheet-says')
function sayingPlace() {
  if (!dialog.open) return document.body
  if (sheetSays.parentElement !== dialog) dialog.append(sheetSays)
  return sheetSays
}
const toasts = toaster({ host: document.querySelector('#notice'), place: sayingPlace })

// One line above the tabs. `announceOnly` is only read out, for what somebody can see for themselves.
function notify(message, announceOnly = false) {
  if (!message) return toasts.clear()
  if (announceOnly && toasts.isShowing()) return whisper(message) // It must not take away an Undo.
  toasts.show({ text: message, quiet: announceOnly })
}

const whispered = node('p', '', 'sr-only')
whispered.role = 'status'
document.body.append(whispered)
function whisper(message) { whispered.textContent = message }

// A problem that stays, such as no connection: one quiet line right above the tabs, in room every page leaves free.
const strip = node('p', '', 'strip')
strip.role = 'status'
document.body.append(strip)
const UPDATED = 'Hafa TV was updated.'
const reloadNow = button('Reload', () => {
  const lost = atStake()
  if (!lost.length) return location.reload()
  showDialog(reloadNow, 'Reload now?', node('p', lost.join(' ')), 'Reload', () => location.reload())
}, 'strip-reload')
reloadNow.dataset.control = 'strip-reload'
function renderStrip() {
  const problemNow = noConnection && following ? problem[noConnection] : current?.strip ?? ''
  const offers = !problemNow && following && updates.isOther && !dialog.open // It waits for the sheet, which would lie over it.
  strip.classList.toggle('strip-offers', offers)
  if (offers) {
    if (!strip.contains(reloadNow)) strip.replaceChildren(node('span', UPDATED), reloadNow)
  } else if (strip.textContent !== problemNow) strip.textContent = problemNow
  const parent = noConnection ? sayingPlace() : document.body
  if (strip.parentElement !== parent) parent.append(strip)
}

// Nobody answers: said at once, on every screen, and gone with the next answer.
let noConnection = '' // 'offline' or 'unreachable'
function connectionLost(code) {
  if (!following) return
  noConnection = code
  renderStrip()
  tell({ failed: Object.assign(Error(code), { reason: problem[code] }) })
}
function checkOffline() {
  if (navigator.onLine !== false) return
  connectionLost('offline')
  evening.offline()
  for (const { screen } of up()) screen.refresh?.() // So its own buttons know it too.
}

// The page itself is from another version than the server.
const updates = pageUpdates({
  mine: document.querySelector('meta[name="hafa-page"]')?.content,
  recall: () => readDraft('reloads'), remember: text => saveDraft('reloads', text),
  reload: () => location.reload(), onChange: () => renderStrip(), wouldLose
})
for (const name of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(name, () => updates.touch(), true)

// What would be gone, in words for whoever taps Reload: what a screen keeps, such as photos on their way, chosen
// photos, and words in a field.
const isUp = part => !part.hidden
function atStake() {
  return [
    changesTrying > 0 && 'Something is still being saved.',
    ...[...opened.values()].map(({ screen }) => screen?.wouldLose?.()),
    [...document.querySelectorAll('.photo-select-bar')].some(isUp) && 'The photos you selected won’t be selected any more.',
    [...main.querySelectorAll('input, textarea')].some(field => /^(?:text|search)?$/.test(field.type) && field.value) && 'The words you typed will be gone.'
  ].filter(Boolean)
}
// By itself the page also waits for a sheet, a photo that's open, and an Undo that's still there.
function wouldLose() {
  return dialog.open || toasts.isShowing() || [...document.querySelectorAll('.viewer')].some(isUp) || atStake().length > 0
}

const trying = node('p', '', 'strip trying')
trying.role = 'alert' // It appears together with its text, which a status line wouldn't announce.

function placeTrying() {
  if (trying.parentElement) trying.remove()
  if (!changesTrying) return
  sayingPlace().append(trying)
  trying.textContent = 'Trying again…'
}

// --- Talking to the server ---

// An error without a status means no answer came, so a change may or may not have happened.
async function ask(path, options, patience = 10_000, readReply = reply => reply.json(), isAgain = false) {
  const request = ++asked
  let reply, value
  try {
    reply = await fetch(path, { ...options, signal: AbortSignal.timeout(patience) })
    value = reply.status === 204 ? {} : await readReply(reply)
    if (reply.status === 408) throw Error('request-timeout')
  } catch (error) {
    const code = navigator.onLine === false ? 'offline' : 'unreachable'
    throw Object.assign(Error(code), { reason: problem[code], dropped: error.name === 'TypeError' })
  }
  connectionWorks()
  if (request > answered) {
    answered = request
    cameFar = reply.headers.get('Hafa-Way') === 'tailscale'
    if (viewer) viewer.far = cameFar
    followAccess(reply.headers.get('Hafa-Access'))
    if (following && reply.headers.get('Hafa-Access')) updates.hear(reply.headers.get('Hafa-Page'))
  }
  // Asked before somebody's rights changed, and answered after. What it says may not be for them any more.
  const madeFor = reply.headers.get('Hafa-Access')
  if (!options?.method && following && madeFor && madeFor !== accessLine(viewer)) throw Object.assign(Error('try-again'), { status: 503, outdated: true })
  // It did nothing, because the browser sent no sign-in. Once this phone is in again, the same request can go.
  if (reply.status === 403 && !madeFor && following && !isAgain && path !== '/api/come-back' && await backQuietly()) return ask(path, options, patience, readReply, true)
  if (!reply.ok && reply.status !== 304) throw Object.assign(Error(value.error), { status: reply.status, current: value.current, gamesBehind: value.gamesBehind, retryAfter: Number(reply.headers.get('Retry-After')) || 0 })
  return value
}

// The list of photos is large, and an open page asks for it every few seconds. The server gives it a mark. Whoever asks
// again with that mark hears whether anything changed, and only then gets a new list. The text is kept, not the list
// itself, because screens put changes in theirs: so an unchanged list is exactly what a whole answer would have been.
// What's on the TV changes with every photo, so that comes along each time.
const LIST = '/api/photos'
let keptList = null // { mark, text }

function askList() {
  const had = keptList
  return ask(LIST, had && { headers: { 'If-None-Match': had.mark } }, undefined, async reply => {
    if (!reply.ok && reply.status !== 304) return reply.json()
    const text = reply.status === 304 ? had.text : await reply.text()
    const list = JSON.parse(text)
    const mark = reply.headers.get('ETag')
    if (reply.status !== 304) keptList = mark ? { mark, text } : null
    const onTV = reply.headers.get('Hafa-On-TV')?.split(' ')
    if (onTV) for (const photo of list.shown) photo.onTV = onTV.includes(photo.id)
    return list
  })
}

function connectionBack(ms) {
  return new Promise(resolve => {
    if (navigator.onLine !== false) return setTimeout(resolve, ms)
    window.addEventListener('online', resolve, { once: true })
    setTimeout(resolve, 8000)
  })
}

const changeNumber = () => crypto.randomUUID().replaceAll('-', '')

// Every request goes through here, except sending a photo, which has its own recovery.
// With data it's a change. A phone can lose the connection without noticing, and then nobody knows
// whether the change arrived. So each change has a number: the page sends it again with the same number,
// and the server does it once and gives the same answer.
async function api(path, data, number = changeNumber()) {
  if (data !== undefined) return updates.change(() => sendChange(path, data, number))
  for (let left = 2; ; left--) {
    try { return await (path === LIST ? askList() : ask(path)) } catch (error) {
      if (!error.outdated || !left) throw error
      keptList = null
    }
  }
}

async function sendChange(path, data, number) {
  const change = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Hafa-Change': number },
    body: JSON.stringify(data)
  }
  const waits = [600, 2500, 7000] // Together long enough for a restart of Hafa TV.
  let again = false
  try {
    for (;;) {
      try { return await ask(path, change) } catch (error) {
        const wait = waits.shift()
        // Only a server that was put back to an older version doesn't know this address.
        if (error.status === 404 && path.startsWith('/api/photos/many/')) error.message = 'page-outdated'
        if (error.status !== undefined || !wait) throw error
        if (!again) {
          again = true
          changesTrying++
          placeTrying()
        }
        await connectionBack(wait)
      }
    }
  } finally {
    if (again) {
      changesTrying--
      placeTrying()
    }
  }
}

// For a key of the TV's remote: one request, and never again when its answer gets lost. The number still goes
// along, because a browser may repeat a request by itself when an old connection turns out to be gone.
// It also asks for the link to an evening off island. That changes nothing, so it's no reason to wait with a Reload.
const askOnce = (path, data) => ask(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Hafa-Change': changeNumber() },
  body: JSON.stringify(data)
}, 8_000)
const sendOnce = (path, data) => updates.change(() => askOnce(path, data))

// Every answer says what this device may do now. When an owner changes that, the open page
// follows: it keeps what was typed, shows only what's allowed, and says once what changed.
function followAccess(line) {
  signedIn = Boolean(line)
  if (!line || !following || line === accessLine(viewer)) return
  const before = { role: viewer.role, rights: viewer.rights }
  Object.assign(viewer, readAccessLine(line))
  const text = accessChange(before, viewer)
  clearDrafts(viewer)
  news = mayKnow(news)
  evening.followAccess()
  for (const [path, slot] of opened) {
    const { by } = places[path]
    if (allowed(path) && !(by && can(before, by) !== can(viewer, by))) slot.screen.accessChanged?.()
    else closeScreen(slot)
  }
  if (allowed(location.pathname) === blocked || (!current && !blocked)) openPlace()
  else renderNav()
  sheet.followAccess(need => can(viewer, need), ['owner', ...rightNames].some(need => can(before, need) && !can(viewer, need)))
  notify(text)
}

// The browser can stop sending the sign-in while the page is open (sign-back.js). When this phone comes back as who it was,
// everything on the page stays: photos on their way, words in a field, the place. Whoever asks meanwhile waits for the same.
let comingBack = null
function backQuietly() {
  const generation = screenGeneration
  const isBack = session => session?.state === 'active' && session.id === viewer.id
  return comingBack ??= (async () => {
    const session = await ask('/api/session')
    return isBack(session) || isBack(await signedInBefore.comeBack(session, { startOver: false }))
  })().catch(() => false).then(back => back && following && generation === screenGeneration).finally(() => { comingBack = null })
}

// A refusal means the device was removed, unless the answer says it's still signed in. Then only
// a right was taken away, and the page has followed that already.
async function accessLost() {
  if (signedIn || (following && await backQuietly())) return
  if (opened.size) {
    closeScreens() // Nothing private stays while the server is asked who this is now.
    entry.say('Checking access…')
  }
  await load()
}

// Opening a page or its list: a request that drops is tried twice more before the page says so.
async function read(path, wanted, patience) {
  const look = () => patience ? ask(path, undefined, patience) : api(path)
  for (const wait of [300, 1000]) {
    try { return await look() } catch (error) {
      if (!error.dropped) throw error
      await new Promise(resolve => setTimeout(resolve, wait))
      if (!wanted()) throw error
    }
  }
  return look()
}

const unanswered = new Map()

// This line says there's no connection. It changes by itself once that's no longer true.
function untilBack(line) {
  unanswered.set(line, line.textContent)
}

function connectionWorks() {
  if (noConnection) {
    noConnection = ''
    renderStrip()
  }
  // Whoever comes to TV next doesn't read that nobody answers. What's on is asked for again.
  if (following && news.failed?.reason) tell({ failed: null })
  for (const [line, text] of unanswered) {
    if (line.textContent !== text) continue // It says something else by now.
    line.textContent = 'Hafa TV is back. Check what’s shown here first, then try again.'
    line.classList.toggle('inline-error', false)
  }
  unanswered.clear()
}

async function run(control, errorLine, action) {
  if (control.disabled) return
  control.disabled = true
  unanswered.delete(errorLine)
  setStatus(errorLine)
  try { await action() } catch (error) {
    if (error.message === 'access-denied' && errorLine.isConnected) await accessLost()
    else {
      setStatus(errorLine, error)
      if (error.reason) {
        errorLine.textContent += ' This may not have gone through.'
        untilBack(errorLine)
      }
      // Somebody closed the question meanwhile. A closed dialog keeps its content.
      if (!errorLine.isConnected || (dialog.contains(errorLine) && !dialog.open)) notify(errorLine.textContent)
    }
  } finally {
    control.disabled = false
  }
}

function submit(form, text, errorLine, action, look = 'primary') {
  const control = node('button', text, look)
  control.type = 'submit'
  control.dataset.singleTap = ''
  form.append(control, errorLine)
  form.addEventListener('submit', event => {
    event.preventDefault()
    void run(control, errorLine, action)
  })
}

function inputWithDraft(label, key, initial = '') {
  const wrapper = node('label', label)
  const input = node('input')
  input.required = true
  input.maxLength = 64
  input.autocomplete = 'off'
  input.value = readDraft(key) ?? initial
  input.addEventListener('input', () => saveDraft(key, input.value))
  wrapper.append(input)
  return { wrapper, input }
}

function readDraft(key) {
  try { return sessionStorage.getItem(draftPrefix + key) } catch { return null }
}

function saveDraft(key, value) {
  try {
    if (value == null) sessionStorage.removeItem(draftPrefix + key)
    else sessionStorage.setItem(draftPrefix + key, value)
  } catch {
    // The page still works if the browser disables tab storage.
  }
}

// An owner's drafts go when they stop being one. The rest goes with the device's access.
function clearDrafts(person = null) {
  keptList = null // It was for who this was, and what they could do.
  const kept = person ? ['albums:' + person.id + ':', ...(person.role === 'owner' ? ['owner:' + person.id + ':'] : [])] : []
  try {
    for (const key of Object.keys(sessionStorage)) {
      const name = key.startsWith(draftPrefix) ? key.slice(draftPrefix.length) : ''
      if (/^(?:owner|albums):/.test(name) && !kept.some(prefix => name.startsWith(prefix))) sessionStorage.removeItem(key)
    }
  } catch {
    // Tab storage is optional.
  }
}

// --- The screens ---

// A screen is made the first time somebody opens it. Then it stays: leaving it only hides it, so it keeps its place,
// and what it was sending goes on.
const opened = new Map() // By address: { root, screen, heading, scroll, strip }
let current = null
let beside = null // TV, while it stands beside another screen on a laptop.
const up = () => [current, beside].filter(Boolean) // What somebody can see.
let shownPath = null
let movedTo = null // Where Back has just led to another screen. The hashchange that may follow says nothing new.

const entry = entryScreens({
  main, node, box, panel, button, status, setStatus, submit, inputWithDraft, readDraft, saveDraft, api, notify, problem, focusHeading,
  load, place: () => viewer?.place, address: () => viewer?.address, isBlocked: () => blocked,
  // A page from before an update may not know how to come back, so it gets the new one first.
  comeBack: async (session, byHand) => updates.startOver(session.page) ? 'reloading' : signedInBefore.comeBack(session, { byHand }),
  wasIn: () => signedInBefore.wasIn(), isSure: () => signedInBefore.isSure(), startedOver: () => signedInBefore.startedOver()
})
const signedInBefore = signBack({ ask: path => ask(path), send: askOnce, mayReload: () => !unsentPhotos() })

function enterScreen(heading) {
  document.title = heading.textContent + ' · Hafa TV'
  main.setAttribute('aria-busy', 'false')
  focusHeading(heading)
}

function focusHeading(heading) {
  heading.tabIndex = -1
  heading.focus({ preventScroll: true })
}

// What every screen gets. README.md has the list.
function context(slot, path) {
  const isShown = () => up().includes(slot)
  const isMain = () => current === slot
  return {
    main: slot.root, path, viewer, isShown, isBeside: () => beside === slot,
    awake: () => isShown() && document.visibilityState === 'visible',
    enterScreen(heading) {
      slot.heading = heading
      if (isMain()) enterScreen(heading)
    },
    strip(text) {
      slot.strip = text
      if (isMain()) renderStrip()
    },
    // A question about a screen nobody is looking at any more is answered with no.
    openModal(opener, content, options = {}) {
      if (isShown()) sheet.open(opener, content, options)
      else options.discard?.()
    },
    // For what goes on whatever screen somebody is on.
    openAnywhere: sheet.open,
    photoSections() {
      slot.sections = segments('Photos', [
        { key: '/photos', label: 'Library', href: '/photos' },
        { key: '/albums', label: 'Albums', href: '/albums' },
        { key: '/check', label: 'To check', href: '/check' }
      ])
      return slot.sections.element
    },
    node, box, panel, button, status, setStatus, run, submit, inputWithDraft, readDraft, saveDraft, rowButton,
    api, sendOnce, read, changeNumber, problem, untilBack, isSignedIn: () => signedIn, onAccessLost: accessLost,
    notify, toast: toasts.show, showDialog, closeModal: sheet.close, dismissDialog: sheet.dismiss, dropDialog: sheet.drop, leaveDialog: sheet.leave,
    setDialogBusy: sheet.setBusy, dialog,
    confirmEmptyTv: (opener, options) => isShown() ? confirmEmptyTvAction(opener, options) : options.onCancel?.(), formatAlbumNames: formatAlbumNameList,
    findControl, focusNearestControl, isVisible, away, reload: load,
    openEvening: opener => evening.open(opener),
    visit, renderNav, news: () => ({ ...news, toCheck: photosToCheck() }), tell, addPhotos, openThisPhone
  }
}

// Shows what the address says.
function openPlace() {
  if (location.pathname === '/' && location.hash.startsWith('#photo=')) history.replaceState(null, '', '/photos' + location.hash)
  if (!places[location.pathname] || (places[location.pathname].quietly && !allowed(location.pathname))) history.replaceState(null, '', '/')
  const path = location.pathname
  const place = places[path]
  const key = place.screen ?? path
  if (path === '/') endBeside()
  blocked = !allowed(path)
  if (blocked || current !== opened.get(key)) leaveScreen()
  if (blocked) {
    entry.blocked(place.title, place.right)
    placeTv()
    renderNav()
    renderStrip()
    return
  }
  entry.clear()
  let slot = opened.get(key)
  if (slot) {
    if (current !== slot) {
      current = slot
      slot.root.hidden = false
      window.scrollTo(0, slot.scroll)
      if (slot.heading) enterScreen(slot.heading)
      slot.screen.refresh?.()
      if (path === '/') void pulse(true) // Nobody asked for the picture meanwhile.
    }
    screenByTap(() => slot.screen.onShow?.(path))
  } else {
    current = slot = { root: node('div', '', 'screen'), scroll: 0, strip: '' }
    main.append(slot.root)
    opened.set(key, slot)
    window.scrollTo(0, 0)
    slot.screen = places[key].make(context(slot, path))
  }
  placeTv()
  renderNav()
  renderStrip()
  evening.comeBack()
}

// On a laptop with room for it the TV stands on the left of every other screen: the same screen as TV, not a second one.
function placeTv() {
  if (!following || !roomy?.matches || location.pathname === '/') return endBeside()
  if (beside) return
  const kept = opened.get('/')
  const slot = beside = kept ?? { root: node('div', '', 'screen'), scroll: 0, strip: '' }
  slot.root.classList.toggle('is-beside', true)
  slot.root.setAttribute('role', 'complementary')
  slot.root.setAttribute('aria-label', 'Living room TV')
  document.body.classList.toggle('has-tv-beside', true)
  if (kept) {
    slot.root.hidden = false
    slot.screen.refresh?.()
    slot.screen.onNews?.(news)
  } else {
    main.append(slot.root)
    opened.set('/', slot)
    slot.screen = tvScreen(context(slot, '/'))
  }
}

function endBeside() {
  const slot = beside
  if (!slot) return
  slot.screen.onHide?.()
  beside = null
  slot.root.hidden = true
  slot.root.classList.toggle('is-beside', false)
  slot.root.removeAttribute('role')
  slot.root.removeAttribute('aria-label')
  document.body.classList.toggle('has-tv-beside', false)
}

function leaveScreen() {
  if (!current) return
  const slot = current
  slot.scroll = window.scrollY
  current = null
  slot.screen.onHide?.()
  sheet.leave()
  slot.root.hidden = true
}

function closeScreen(slot) {
  if (slot === beside) endBeside()
  if (slot === current) sheet.drop()
  slot.screen.stop()
  if (slot === current) current = null
  slot.root.replaceChildren()
  slot.root.remove()
  for (const [path, other] of opened) if (other === slot) opened.delete(path)
}

function closeScreens() {
  evening.stop()
  for (const slot of [...opened.values()]) closeScreen(slot)
  sheet.drop()
  renderStrip()
}

// Goes to another address the way a link does.
function visit(address) {
  const from = location.pathname + location.hash
  if (address === from) return window.scrollTo({ top: 0, behavior: calm?.matches ? 'auto' : 'smooth' })
  history.pushState(null, '', address)
  arrive()
}

// The address changed: another screen, or another place on the same one.
function arrive() {
  const path = location.pathname
  const same = current && opened.get(places[path]?.screen ?? path) === current
  if (!same || blocked) return openPlace()
  if (path === '/' && location.hash.startsWith('#photo=')) return openPlace() // An old link to a photo.
  current.screen.onHashChange?.()
  current.screen.onShow?.(path)
  renderNav()
}

// Straight to choosing photos, from wherever somebody is. It has to happen within the tap, or the phone won't ask.
// With an album ({ id, name }) they go straight into it, and nobody leaves the page.
function addPhotos({ album } = {}) {
  if (!album) visit('/photos')
  photosBehind().addPhotos(album)
}

// The Photos screen sends the photos, so it's there behind any other screen while there are some.
function photosBehind() {
  let slot = opened.get('/photos')
  if (!slot) {
    slot = { root: node('div', '', 'screen'), scroll: 0, strip: '' }
    slot.root.hidden = true
    main.append(slot.root)
    opened.set('/photos', slot)
    slot.screen = photosScreen(context(slot, '/photos'))
  }
  return slot.screen
}

// The page was gone while photos were being sent. Every screen says how far it got.
function keptPhotos() {
  const key = 'photos:' + viewer.id + ':uploads'
  try { return Boolean(readDraft(key) || localStorage.getItem(draftPrefix + key)) } catch { return false }
}

// Photos that still wait here, whoever chose them. Another address of this page has its own storage and wouldn't know.
function unsentPhotos() {
  try {
    return [sessionStorage, localStorage].some(storage => Object.keys(storage).some(key => key.startsWith(draftPrefix + 'photos:') && key.endsWith(':uploads') &&
      JSON.parse(storage.getItem(key))?.some(row => row.phase !== 'received')))
  } catch { return false }
}

// --- The tabs, and what they know ---

const roomy = window.matchMedia?.('(min-width: 60em) and (min-height: 32em)') // As in base.css.
roomy?.addEventListener('change', () => {
  if (!following) return
  if (!dialog.open) placeTv() // What was asked there stays until it's answered.
  startPulse()
})
const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const tabLinks = new Map(tabs.map(({ path, name, picture }) => {
  const link = node('a')
  link.href = path
  const count = node('span', '', 'count')
  count.hidden = true
  link.append(icon(picture), node('span', name, 'tab-name'), count)
  return [path, { link, count, name }]
}))
const thisPhone = button('', () => openThisPhone(thisPhone), 'bar-me')
{
  const brand = node('div', '', 'brand')
  brand.append(icon('tv'), node('strong', 'Hafa TV'))
  const links = node('div', '', 'tab-links')
  links.append(...[...tabLinks.values()].map(({ link }) => link))
  nav.append(brand, links, thisPhone)
}

function setCount({ link, count, name }, number, words) {
  count.hidden = !number
  count.textContent = number ? String(number) : ''
  if (number) link.setAttribute('aria-label', name + ', ' + number + ' ' + words)
  else link.removeAttribute('aria-label')
}

function renderNav() {
  nav.hidden = false
  const path = shownPath = location.pathname
  for (const [tab, { link }] of tabLinks) {
    link.hidden = !allowed(tab) || (tab === '/games' && !viewer.games)
    if (tab === (places[path]?.tab ?? path)) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  const editing = can(viewer, 'photos')
  const toCheck = photosToCheck() ?? 0
  setCount(tabLinks.get('/photos'), toCheck, 'to check')
  const knocks = news.far?.knocks?.length ?? 0
  setCount(tabLinks.get('/games'), knocks, knocks === 1 ? 'wants to play' : 'want to play')
  if (thisPhone.dataset.name !== viewer.name) {
    thisPhone.dataset.name = viewer.name
    thisPhone.replaceChildren(initial(viewer.name ?? 'Me'), node('span', viewer.name ?? 'This phone', 'bar-me-name'))
    thisPhone.setAttribute('aria-label', 'This device, ' + viewer.name)
  }
  for (const { sections } of opened.values()) {
    if (!sections) continue
    sections.update({ '/check': editing ? toCheck : null }, path)
  }
}

// What the frame knows about the rest, for the numbers on the tabs, the live picture and TV:
// `list` is the last answer of /api/photos, `review` how many photos from the library wait, `joining` how many people.
// `far` is the evening with family off island (far-evening.js).
// `failed` is why there's nothing newer for the live picture. The screens tell what they hear, and the frame asks for
// what nobody else asks.
let news = {}

// What only some may know, and the right for it. It's left out of whatever a screen tells, and goes when the right goes.
const newsNeeds = { list: 'photos', review: 'photos', joining: 'owner', tv: earlierTv, far: 'games' }

function mayKnow(facts) {
  const known = Object.fromEntries(Object.entries(facts).filter(([name]) => !newsNeeds[name] || can(viewer, newsNeeds[name])))
  if (known.now?.plays?.albums && !can(viewer, 'photos')) {
    const { albums, ...plays } = known.now.plays
    known.now = { ...known.now, plays }
  }
  // Who knocks and who's in off island is for whoever can manage.
  if (known.far && !can(viewer, 'owner')) known.far = { phase: known.far.phase, endsAt: known.far.endsAt }
  return known
}

// Family off island: what's known about it, and its sheet, which opens over TV and Play.
const evening = farEvening({
  api, askOnce, viewer: () => viewer, tell: far => tell({ far }), notify, onAccessLost: accessLost, dialog,
  isUp: () => following && document.visibilityState === 'visible',
  isNear: () => ['/', '/games'].includes(location.pathname) || Boolean(beside),
  openSheet: (...options) => sheet.open(...options), closeSheet: content => sheet.close(content), setSheetBusy: (on, content) => sheet.setBusy(on, content)
})

// Sent photos and photos from the library together. Half of it would be a wrong number, so until both are known
// there's none (undefined).
function photosToCheck() {
  if (!can(viewer, 'photos')) return 0
  return news.list && news.review !== undefined ? (news.list.waiting?.length ?? 0) + news.review : undefined
}
const PULSE_MS = 2000 // The answer is small, and what it says about the TV should be true.
const FAR_BEATS = 3 // Over Tailscale the picture is looked for every 6 seconds.
const SLOW_BEATS = 15 // Numbers matter less than the picture.
const PULSE_PATIENCE_MS = 5000 // Away from the home Wi-Fi a request can hang. By then nobody can say what's on.
const FORGET_MS = 8_000 // After such a gap without a look, such as while a laptop slept, nobody knows what's on.
let pulseTimer
let lookedAt = 0 // By the clock on the wall, because the other one may stand still while a laptop sleeps.
let beats = 0
let pulsing = false
let pulseAgain = false

function tell(more) {
  // TV and Settings each ask about the TV. A late answer to the one doesn't take the place of what the other heard since.
  if (more.tv?.heard < news.tv?.heard) more = { ...more, tv: news.tv }
  Object.assign(news, mayKnow(more))
  if (!following) return
  renderNav()
  for (const { screen } of up()) screen?.onNews?.(news)
}

// What was known before a long gap is no longer said about now. The picture stays until the answer comes.
function forgetOld() {
  const gap = Date.now() - lookedAt
  lookedAt = Date.now()
  if (gap >= 0 && gap < FORGET_MS) return
  evening.comeBack()
  if (news.now) tell({ now: { ...news.now, heard: -Infinity }, tv: { checking: true } })
}

async function pulse(now = false) {
  if (!following || document.visibilityState !== 'visible') return
  forgetOld()
  if (pulsing) {
    if (now) pulseAgain = true // Somebody has just come to look. The look on its way may not ask for that.
    return
  }
  const generation = screenGeneration
  const slow = now || beats % SLOW_BEATS === 0
  // Over Tailscale it may be mobile data.
  const picture = (['/', '/settings', '/played'].includes(location.pathname) || beside) && (now || !viewer.far || beats % FAR_BEATS === 0)
  beats++
  const showing = path => up().includes(opened.get(path))
  async function hear(path, wanted, learn) {
    const current = () => generation === screenGeneration && following
    if (!wanted || !current()) return
    try {
      const answer = path === liveNews.path ? await read(path, current, PULSE_PATIENCE_MS) : await api(path)
      if (generation === screenGeneration && following) tell(learn(answer))
    } catch (error) {
      if (generation !== screenGeneration || !following) return
      if (error.message === 'access-denied') await accessLost()
      else if (path === liveNews.path) error.reason ? connectionLost(error.message) : tell({ failed: error })
      else if (path === '/api/review' && news.review === undefined) tell({ review: 0 }) // At least the rest counts.
    }
  }
  pulsing = true
  try {
    const listShows = showing('/photos') || showing('/check') || showing('/albums') || showing('/played') // They ask for it themselves.
    const numbers = slow && can(viewer, 'photos')
    const askedAt = performance.now()
    await hear(liveNews.path, (picture || (numbers && liveNews.path === LIST)) && !(listShows && liveNews.path === LIST), answer => {
      const { now } = liveNews.hear(answer, viewer.far)
      // TV and Settings ask about the TV themselves, and know it better once they've heard.
      const theirs = (showing('/') || showing('/settings')) && news.tv && !news.tv.checking
      const tv = answer.tv && !theirs && { ...tvAnswerForPicture(answer.tv, askedAt, viewer), ...(viewer.far && { holds: now.holds }) }
      return { now, failed: null, ...(tv && { tv }) }
    })
    // Whoever sent photos hears when somebody has checked them.
    await hear(LIST, (numbers || (slow && news.sent?.length)) && !listShows && liveNews.path !== LIST, list => ({
      list, ...(news.sent && { sent: news.sent.filter(id => !list.shown.some(photo => photo.id === id)) })
    }))
    await hear('/api/review', slow && can(viewer, 'photos') && !showing('/check'),
      ({ immich, waiting }) => ({ review: immich === 'not-set-up' ? 0 : waiting ?? 0 }))
    await hear('/api/devices', slow && viewer.role === 'owner' && !showing('/devices'), ({ waiting }) => ({ joining: waiting.length }))
  } finally {
    pulsing = false
    if (pulseAgain) {
      pulseAgain = false
      void pulse(true)
    }
  }
}

function startPulse() {
  clearInterval(pulseTimer)
  beats = 0
  pulseTimer = setInterval(() => void pulse(), PULSE_MS)
  if (location.pathname === '/' || beside || can(viewer, 'photos')) void pulse(true)
}

// Behind the initial: who this browser is for Hafa TV, what they may do, the way to its other address, and for whoever
// can manage People and Settings.
function openThisPhone(opener) {
  const title = node('h2', viewer.name ?? 'This phone')
  title.id = 'dialog-title'
  const content = box()
  function draw() {
    const joining = news.joining ?? 0
    content.replaceChildren(title, ...mayDo({ node }, viewer))
    const leads = (picture, title, address, value = '') => listRow({ picture, title, value, onTap() {
      sheet.dismiss()
      visit(address)
    } })
    const rows = [allowed('/devices') && leads('people', 'People and invites', '/devices', joining ? joining + ' waiting' : ''),
      allowed('/settings') && leads('settings', 'Settings', '/settings')].filter(Boolean)
    if (rows.length) content.append(listCard(...rows))
    const cross = away.button()
    if (cross) content.append(cross)
    if (viewer.role !== 'owner') content.append(node('p', 'Somebody who can manage can change this under People.', 'details'))
  }
  draw()
  sheet.open(opener, content, {
    focus: () => focusHeading(title),
    accessChanged() {
      const lost = content.contains(document.activeElement)
      draw()
      if (lost && !content.contains(document.activeElement)) focusHeading(title)
    }
  })
}

// --- The sheet ---

const sheet = sheets({
  dialog,
  onChange() {
    toasts.place()
    renderStrip()
    if (!dialog.open) placeTv() // The window changed its size meanwhile.
    placeTrying() // After the strip: the page gives it the line above.
    for (const { screen } of up()) screen?.onDialogChange?.()
  },
  // The button that opened it is gone. The screen knows what's nearest.
  returnFocus(key) {
    if (beside && findControl(beside.root, key)) return void focusNearestControl(beside.root, key)
    const screen = current?.screen
    if (screen?.returnFocus) return screen.returnFocus(key)
    const root = current?.root ?? main
    if (!focusNearestControl(root, key, screen?.fallbackFocus?.(key))) root.querySelector('h1')?.focus({ preventScroll: true })
  }
})

function showDialog(opener, title, description, label, action, { field, explicit = false, danger = false, discard } = {}) {
  const heading = node('h2', title)
  heading.id = 'dialog-title'
  const form = node('form')
  const error = status()
  const back = button('Back', sheet.dismiss)
  const generation = screenGeneration
  async function finish() {
    const message = await action()
    if (generation !== screenGeneration) return
    if (dialog.open && dialog.firstChild === form) sheet.close()
    if (message) notify(message)
    await current?.screen.refresh?.({ changed: true })
  }
  form.append(heading, description)
  if (field) form.append(field.wrapper)
  if (explicit) {
    const confirm = button(label, () => void run(confirm, error, finish), 'primary')
    form.append(confirm, error)
    form.addEventListener('submit', event => event.preventDefault())
  } else submit(form, label, error, finish, danger ? 'danger' : 'primary')
  form.append(back)
  sheet.open(opener, form, {
    discard,
    focus() {
      if (explicit) focusHeading(heading)
      else if (field) field.input.focus()
      else back.focus()
    }
  })
}

function confirmEmptyTvAction(opener, {
  stale = false,
  onConfirm,
  onCancel,
  formatError = error => problem[error.message] ?? 'Couldn’t save this change. Try again.',
  onAccessLost = accessLost,
  workingLabel = 'Applying…'
} = {}) {
  const heading = node('h2', 'Show plain background?')
  heading.id = 'dialog-title'
  const text = stale
    ? 'Someone else changed what the TV shows. No photos would play. The TV will show the plain background. Do it anyway?'
    : 'No photos would play. The TV will show the plain background. Do it anyway?'
  const err = node('p', '', 'inline-error')
  err.role = 'status'
  err.hidden = true
  const actions = node('div', '', 'actions')
  const content = box(heading, node('p', text), err, actions)
  const cancel = button('Cancel', () => {
    if (cancel.disabled) return
    sheet.close(content)
    onCancel?.()
  })
  const proceed = button('Do it anyway', async () => {
    if (proceed.disabled) return
    sheet.setBusy(true, content)
    cancel.disabled = true
    proceed.disabled = true
    proceed.textContent = workingLabel
    err.hidden = true
    try {
      await onConfirm(content)
    } catch (error) {
      if (error.message === 'access-denied') {
        sheet.setBusy(false, content)
        sheet.close(content)
        await onAccessLost()
        return
      }
      err.textContent = formatError(error)
      err.hidden = false
      if (!dialog.open || dialog.firstChild !== content) notify(err.textContent) // It closed meanwhile.
    } finally {
      sheet.setBusy(false, content)
      cancel.disabled = false
      proceed.disabled = false
      proceed.textContent = 'Do it anyway'
    }
  }, 'danger')
  actions.append(cancel, proceed)
  sheet.open(opener, content, { focus: () => cancel.focus(), discard: () => onCancel?.() })
}

function findControl(root, key) {
  if (!root || !key) return null
  return Array.from(root.querySelectorAll('[data-control]'))
    .find(control => control.dataset.control === key && isVisible(control)) ?? null
}

function focusNearestControl(root, key, fallback) {
  const exact = findControl(root, key)
  if (exact && !exact.disabled) {
    exact.focus({ preventScroll: true })
    return true
  }
  if (fallback && fallback.isConnected && !fallback.disabled && isVisible(fallback)) {
    fallback.focus({ preventScroll: true })
    return true
  }
  if (key) {
    const colon = key.indexOf(':')
    if (colon > 0) {
      const prefix = key.slice(0, colon + 1)
      const sibling = Array.from(root.querySelectorAll('[data-control]'))
        .find(control => control.dataset.control.startsWith(prefix) && !control.disabled && isVisible(control))
      if (sibling) {
        sibling.focus({ preventScroll: true })
        return true
      }
    }
  }
  return false
}

function rowButton(key, label, action, className) {
  const control = button(label, event => action(event.currentTarget), className)
  control.dataset.control = key
  return control
}

// --- Opening the page ---

async function load(message) {
  const generation = ++screenGeneration
  const wanted = () => generation === screenGeneration
  following = blocked = false
  const inviteSecret = location.pathname === '/join' ? location.hash.slice(1) : ''
  entry.stop()
  clearInterval(pulseTimer)
  closeScreens()
  news = {}
  nav.hidden = true
  main.setAttribute('aria-busy', 'true')
  try {
    if (location.pathname === '/across' && !await away.arrive(wanted)) return
    const session = await read('/api/session', wanted)
    if (!wanted()) return
    viewer = { ...session, far: cameFar }
    if (await away.moved() || !wanted()) return
    away.signedIn()
    if (viewer.state === 'signed-out') {
      const back = await signedInBefore.comeBack(viewer)
      if (back === 'reloading' || !wanted()) return
      if (back) viewer = { ...back, far: cameFar }
    }
    if (viewer.state === 'removed') signedInBefore.removed()
    if (viewer.state === 'active') {
      void signedInBefore.signedIn(viewer)
      clearDrafts(viewer)
      if (location.pathname === '/join') {
        history.replaceState(null, '', '/')
        message ??= viewer.role === 'owner' ? 'This device can already manage.'
          : 'This device is already in. Somebody who can manage can change what it may do, under People.'
      }
      openPlace()
      if (keptPhotos()) photosBehind()
      following = true
      placeTv()
      startPulse()
      evening.start()
      if (message) notify(message)
      return
    }
    clearDrafts()
    notify('') // It was about what this device could do until now.
    entry.open(viewer, inviteSecret, wanted)
    if (message) notify(message)
  } catch (error) {
    if (wanted()) entry.failed(error, wanted)
  }
}

// A link to another screen changes the page without loading it again. Only plain taps: a new tab stays a new tab.
// The guard below comes first, so the second tap of a double tap never gets here.
document.addEventListener('click', event => {
  const link = event.target?.closest?.('a')
  if (!link || !following || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  if (link.target || link.download) return
  const address = new URL(link.href, location.href)
  if (address.origin !== location.origin || !places[address.pathname]) return
  event.preventDefault()
  visit(address.pathname + address.hash)
})

// On a laptop photos can be dropped on any screen. Without this the browser would leave Hafa TV and show the file.
const carriesFiles = event => following && Boolean(event.dataTransfer?.types?.includes('Files'))
document.addEventListener('dragover', event => { if (carriesFiles(event)) event.preventDefault() })
document.addEventListener('drop', event => {
  if (!carriesFiles(event)) return
  event.preventDefault()
  photosBehind().dropPhotos(event.dataTransfer)
})

// Back and Forward. Inside one screen the browser says so with hashchange.
window.addEventListener('popstate', () => {
  movedTo = null
  if (!following) return
  const path = location.pathname
  const same = !blocked && current && opened.get(places[path]?.screen ?? path) === current
  if (!same) {
    openPlace()
    movedTo = location.href
  } else if (path !== shownPath) { // From Library to To check, which hashchange doesn't tell.
    arrive()
    movedTo = location.href
  }
})
window.addEventListener('hashchange', event => {
  if (location.pathname === '/join') return void load()
  if (!following || (event?.newURL && event.newURL === movedTo)) return
  if (location.pathname === '/' && location.hash.startsWith('#photo=')) return openPlace()
  if (!blocked) current?.screen.onHashChange?.()
})
window.addEventListener('visibilitychange', () => {
  current?.screen.onVisibilityChange?.()
  if (document.visibilityState !== 'visible') return signedInBefore.keepInTab()
  entry.recheck()
  comeBack()
})
window.addEventListener('offline', checkOffline)
window.addEventListener('online', () => {
  entry.recheck()
  comeBack()
  current?.screen.onOnline?.()
})
function comeBack() {
  updates.comeBack()
  for (const { screen } of up()) screen.refresh?.()
  for (const { screen } of opened.values()) screen.onBack?.()
  checkOffline() // A phone can lose it in somebody's pocket.
  void pulse(true)
  evening.comeBack()
}
window.addEventListener('pagehide', () => {
  closeScreens()
  ++screenGeneration
  following = false
  entry.stop()
  clearInterval(pulseTimer)
  news = {}
  main.hidden = true
  nav.hidden = true
  signedInBefore.keepInTab() // Closing a screen may have changed the address, and that forgets it.
})
window.addEventListener('pageshow', event => {
  main.hidden = false
  updates.comeBack()
  if (event.persisted) void load()
})

// The second tap of a double tap can land on a button that has just appeared there. Ignore it.
let lastTap = { time: -Infinity, recent: -Infinity }
let pressed = null
function eventTime(event) {
  return typeof event?.timeStamp === 'number' && Number.isFinite(event.timeStamp)
    ? event.timeStamp
    : performance.now()
}
function controlSnapshot(control) {
  if (!control) return null
  return {
    control,
    key: control.dataset?.control || '',
    label: (control.textContent ?? '').trim()
  }
}
function sameControl(a, b) {
  if (!a || !b) return false
  if (a.control === b.control) return true
  return Boolean(a.key) && a.key === b.key && a.label === b.label
}
// What a finger could have reached around the last tap, and where it stood. A button that was there already isn't one that
// came up under the finger, so a tap on it counts, unless it's quick enough for a double tap that slipped.
const NEAR_PX = 40
const DOUBLE_TAP_MS = 300
function controlsAround({ clientX, clientY }) {
  const found = new Map()
  if (typeof document.elementFromPoint !== 'function' || typeof clientX !== 'number') return found
  for (let x = -NEAR_PX; x <= NEAR_PX; x += NEAR_PX / 2) {
    for (let y = -NEAR_PX; y <= NEAR_PX; y += NEAR_PX / 2) {
      const control = document.elementFromPoint(clientX + x, clientY + y)?.closest?.('button, a')
      if (!control || found.has(control)) continue
      const { left, top } = control.getBoundingClientRect()
      found.set(control, { ...controlSnapshot(control), left, top })
    }
  }
  return found
}
function stoodThere(now) {
  const then = lastTap.around?.get(now.control)
  if (!then || then.key !== now.key || then.label !== now.label) return false
  const { left, top } = now.control.getBoundingClientRect()
  return Math.abs(left - then.left) <= 1 && Math.abs(top - then.top) <= 1
}
// A tap that doesn't count shows that it didn't.
function notYet(control) {
  control.animate?.([{ opacity: '.4' }, { opacity: '.55', offset: .6 }, { opacity: '1' }], { duration: 400 })
}
function isDisabledControl(control) {
  return Boolean(control?.disabled || control?.getAttribute?.('aria-disabled') === 'true')
}
function findControlAt(event) {
  const direct = event.target?.closest?.('button, a') ?? null
  if (direct) return direct
  if (typeof event.clientX === 'number' && typeof event.clientY === 'number' &&
      typeof document.elementsFromPoint === 'function') {
    for (const el of document.elementsFromPoint(event.clientX, event.clientY)) {
      const btn = el?.closest?.('button, a')
      if (btn) return btn
    }
  }
  return null
}
document.addEventListener('pointerdown', event => {
  if (event.isPrimary === false) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  const control = findControlAt(event)
  pressed = controlSnapshot(control) ?? { control: null, key: '', label: '' }
  if (control && isDisabledControl(control)) {
    const time = eventTime(event)
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, around: controlsAround(event), ...pressed }
  }
}, true)
document.addEventListener('pointerup', event => {
  if (event.isPrimary === false) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  const control = findControlAt(event)
  if (control && isDisabledControl(control)) {
    const time = eventTime(event)
    const current = controlSnapshot(control)
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, around: controlsAround(event), ...current }
  }
}, true)
document.addEventListener('pointercancel', event => {
  if (event.isPrimary === false) return
  pressed = null
}, true)
document.addEventListener('click', event => {
  const control = event.target?.closest?.('button, a')
  if (!event.detail) return // Keyboards and screen readers have no detail.
  const down = pressed
  pressed = null
  if (!control) return
  const current = controlSnapshot(control)
  const time = eventTime(event)
  if (isDisabledControl(control)) {
    lastTap = { time, recent: time, x: event.clientX, y: event.clientY, around: controlsAround(event), ...current }
    return
  }
  if (down && !sameControl(down, current)) {
    notYet(control)
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  const near = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 40
  // Two keys of the remote, or two choices in a sheet, are never swapped under a finger, so quick taps on both count.
  const steady = control.dataset?.steady !== undefined && lastTap.control?.dataset?.steady !== undefined
  const repeatBlocked = sameControl(current, lastTap) ? control.dataset?.singleTap !== undefined
    : !steady && !(time - lastTap.time >= DOUBLE_TAP_MS && stoodThere(current))
  // A choice in a sheet is easily undone, so only a real double tap on what opened the sheet passes it by.
  const wait = control.dataset?.quick !== undefined ? 400 : 700
  if (near && repeatBlocked && (time - lastTap.time < wait || time - lastTap.recent < 400)) {
    lastTap.recent = time
    notYet(control)
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  lastTap = { time, recent: time, x: event.clientX, y: event.clientY, around: controlsAround(event), ...current }
}, true)
document.addEventListener('keydown', event => {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target?.closest?.('button')) {
    event.preventDefault()
  }
}, true)
document.querySelector('#reload').addEventListener('click', () => location.reload())
focusHeading(main.querySelector('h1'))
void load()
